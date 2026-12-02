begin;
-- Contact rows can carry an order delivery address without creating an Auth identity.
alter table queue_private.notify_contacts alter column customer_id drop not null;
alter table queue_private.notify_contacts add check (customer_id is not null or cardinality(channels)=0);

create table queue_private.order_whatsapp_consent (
 order_id uuid primary key,
 business_id uuid not null,
 recorded_by uuid not null references auth.users,
 consented_at timestamptz not null,
 recorded_at timestamptz not null default clock_timestamp(),
 check(isfinite(consented_at) and consented_at<=recorded_at),
 source text not null check(source in ('In person','Phone call','Written message')),
 foreign key(order_id,business_id) references queue_private.service_orders(id,business_id)
);
alter table queue_private.order_whatsapp_consent enable row level security;
revoke all on queue_private.order_whatsapp_consent from public, anon, authenticated;

-- STOP applies to this shared sender even if no order existed when it arrived.
alter table queue_private.notify_stops add column fingerprint bytea;
create index notify_stop_phone on queue_private.notify_stops(fingerprint) where fingerprint is not null;
create index historical_whatsapp_stops on queue_private.notify_consent_history(fingerprint)
 where evidence='Signed provider STOP' and channel='whatsapp';

create function queue_private.order_whatsapp_allowed(ord uuid, c queue_private.notify_contacts)
returns boolean language sql stable set search_path='' as $$
 select ord is not null
 and (c.customer_id is null or queue_private.order_customer_number(c.customer_id) is not distinct from c.phone)
 and coalesce((select h.enabled from queue_private.notify_consent_history h
   where h.business_id=c.business_id and h.fingerprint=c.fingerprint and h.channel='whatsapp'
   order by h.recorded_at desc,h.id desc limit 1),true)
 and exists(
   select from queue_private.order_whatsapp_consent g join queue_private.service_orders o on o.id=g.order_id
   where g.order_id=ord and g.business_id=c.business_id and o.customer_fingerprint=c.fingerprint and o.customer_phone=c.phone)
 and not exists(select from queue_private.notify_stops where fingerprint=c.fingerprint)
 and not exists(select from queue_private.notify_consent_history where fingerprint=c.fingerprint
   and evidence='Signed provider STOP' and channel='whatsapp')
$$;
revoke all on function queue_private.order_whatsapp_allowed(uuid,queue_private.notify_contacts) from public,anon,authenticated;

create or replace function public.save_notification_preferences(shop uuid, enabled text[], travel int, device jsonb)
returns void language plpgsql security definer set search_path='' as $$
declare fp bytea:=queue_private.order_customer_fingerprint(); chosen queue_private.notify_channel[]:=enabled;
 previous queue_private.notify_contacts; ch queue_private.notify_channel; number text;
begin
 if chosen is null or array_position(chosen,null) is not null then raise exception 'Invalid channels'; end if;
 number:=queue_private.order_customer_number(auth.uid());
 insert into queue_private.notify_contacts(business_id,fingerprint,customer_id,phone) values(shop,fp,auth.uid(),number)
 on conflict do nothing;
 select * into strict previous from queue_private.notify_contacts where business_id=shop and fingerprint=fp for update;
 if not(chosen <@ previous.channels and cardinality(chosen)<cardinality(previous.channels)) then
 perform queue_private.limit_notification_changes();end if;
 if 'push'=any(chosen) and device is null then device:=previous.subscription; end if;
 if 'push'=any(chosen) and (device is null or coalesce(device->>'endpoint','') !~ '^https://' or length(device::text)>4096 or
 coalesce(device#>>'{keys,auth}','') !~ '^[A-Za-z0-9_-]{22}$' or coalesce(device#>>'{keys,p256dh}','') !~ '^[A-Za-z0-9_-]{87}$')
 then raise exception 'Register a supported push device';end if;
 foreach ch in array enum_range(null::queue_private.notify_channel) loop
 -- Saving WhatsApp unchecked is an explicit shop-level opt-out, even on the first save.
 if (ch=any(chosen))<>(ch=any(previous.channels)) or
    (ch='whatsapp' and not(ch=any(chosen)) and coalesce((
      select h.enabled from queue_private.notify_consent_history h
      where h.business_id=shop and h.fingerprint=fp and h.channel=ch
      order by h.recorded_at desc,h.id desc limit 1),true)) then
 insert into queue_private.notify_consent_history(business_id,fingerprint,customer_id,channel,enabled,evidence)
 values(shop,fp,auth.uid(),ch,ch=any(chosen),'otp / customer preferences / transactional queue and order updates v1');
 end if;
 end loop;
 update queue_private.notify_contacts set channels=chosen,customer_id=auth.uid(),phone=number,travel_minutes=travel,
 subscription=case when 'push'=any(chosen) then device end where business_id=shop and fingerprint=fp;
 update queue_private.notify_deliveries set status='suppressed',last_error='Customer opted out'
 where business_id=shop and fingerprint=fp and not(channel=any(chosen)) and status in ('pending','retry','claimed');
end $$;

create or replace function public.create_service_order(shop uuid,request_key uuid,details jsonb) returns uuid
language plpgsql security definer set search_path='' as $$
declare o queue_private.service_orders; settings queue_private.order_settings; prior uuid; item jsonb;
 digest bytea:=sha256(convert_to(jsonb_build_array('create',details)::text,'UTF8'));
 phone text:=trim(details->>'phone'); d date:=(details->>'date')::date; t time:=nullif(details->>'time','')::time;
begin
 perform queue_private.require_access(shop,array['owner','operator']);
 prior:=queue_private.order_retry(shop,request_key,digest);if prior is not null then return prior;end if;
 select * into strict settings from queue_private.order_settings where business_id=shop;
 if phone is null or phone !~ '^\+[1-9][0-9]{6,14}$' then raise exception 'Enter a phone number with country code';end if;
 if jsonb_typeof(coalesce(details->'items','[]'))<>'array' or jsonb_array_length(coalesce(details->'items','[]'))>30 then raise exception 'Use up to 30 item details';end if;
 insert into queue_private.service_orders(business_id,customer_name,customer_phone,customer_fingerprint,description,workflow_id,
 promised_date,promised_time,timezone,due_at,estimate_paise,advance_paise)
 values(shop,trim(details->>'name'),phone,queue_private.phone_fingerprint(substring(phone from 2)),trim(details->>'description'),
 queue_private.order_workflow(shop,coalesce((details->>'category')::queue_private.order_category,settings.category)),d,t,settings.timezone,
 queue_private.order_deadline(d,t,settings.timezone),(details->>'estimate')::bigint,(details->>'advance')::bigint) returning * into o;
 if details ? 'whatsapp_consent_source' then
   perform queue_private.require_access(shop,array['owner']);
   if not queue_private.is_boutique_order(o) then raise exception 'WhatsApp order consent requires a boutique order'; end if;
   insert into queue_private.order_whatsapp_consent(order_id,business_id,recorded_by,source,consented_at)
   values(o.id,shop,auth.uid(),details->>'whatsapp_consent_source',coalesce((details->>'whatsapp_consented_at')::timestamptz,statement_timestamp()));
   insert into queue_private.notify_contacts(business_id,fingerprint,phone)
   values(shop,o.customer_fingerprint,o.customer_phone) on conflict do nothing;
 end if;
 for item in select value from jsonb_array_elements(coalesce(details->'items','[]')) loop
 insert into queue_private.order_items(order_id,label,detail) values(o.id,trim(item->>'label'),trim(item->>'detail'));
 end loop;
 insert into queue_private.order_notes(order_id,visibility,body) select o.id,v,trim(body) from
 (values ('internal',details->>'internal_note'),('customer',details->>'customer_note')) as notes(v,body) where nullif(trim(body),'') is not null;
 insert into queue_private.order_status_history(order_id,workflow_id,stage) values(o.id,o.workflow_id,1);
 perform queue_private.record_promise(o);perform queue_private.emit_order_event(o,'order_created',1);
 insert into queue_private.order_requests values(shop,request_key,digest,o.id);
 return o.id;
end $$;

create or replace function queue_private.enqueue_notice(shop uuid, fp bytea, ticket uuid, ord uuid, source_id bigint,
 kind text, key bigint, label text, info text default '') returns void language sql set search_path='' as $$
 insert into queue_private.notify_deliveries(business_id,fingerprint,token_id,order_id,outbox_id,event_type,event_key,channel,template,reference,detail)
 select shop,fp,ticket,ord,source_id,kind,key,ch,s.profile||'.'||kind,label,info
 from queue_private.notify_contacts c join queue_private.notify_settings s using(business_id)
 cross join lateral unnest(s.channels) ch
 where c.business_id=shop and c.fingerprint=fp and (ch=any(c.channels) or (ch='whatsapp' and queue_private.order_whatsapp_allowed(ord,c)))
 on conflict do nothing
$$;

create or replace function queue_private.prepare_notification(job uuid,claim uuid) returns jsonb language plpgsql security definer set search_path='' as $$
declare d queue_private.notify_deliveries; c queue_private.notify_contacts; s queue_private.notify_settings;
 t public.queue_tokens; o queue_private.service_orders; stage_kind text; qstate text; w record; why text; defer_job boolean:=false; business text;
begin
 select * into d from queue_private.notify_deliveries where id=job and lease=claim and status='claimed' for update;
 if not found then return null;end if;
 select * into strict c from queue_private.notify_contacts where business_id=d.business_id and fingerprint=d.fingerprint;
 select * into strict s from queue_private.notify_settings where business_id=d.business_id;
 if not(d.channel=any(s.channels)) or not(
   (d.channel=any(c.channels) and queue_private.order_customer_number(c.customer_id) is not distinct from c.phone)
   or (d.channel='whatsapp' and queue_private.order_whatsapp_allowed(d.order_id,c))
 ) then why:='Consent or verified destination unavailable';
 elsif d.token_id is not null then
 select * into strict t from public.queue_tokens where id=d.token_id;
 select state into qstate from public.queues where business_id=d.business_id;
 if d.event_type in ('token_created','arrival_reminder','queue_approaching','queue_delayed') and t.status<>'waiting'
 or d.event_type='token_called' and t.status<>'called'
 or d.event_type='queue_paused' and (qstate<>'paused' or t.status not in ('waiting','called') or exists(
 select from public.queue_events where business_id=d.business_id and id>d.event_key and kind in ('open','closed')))
 or d.event_type='arrival_reminder' and t.arrival<>'remote' then why:='Visit has changed';
 elsif d.event_type in ('arrival_reminder','queue_approaching','queue_delayed') then
 select * into w from queue_private.wait_projection(d.business_id) where ticket=t.id;
 defer_job:=qstate<>'open' or case d.event_type
 when 'arrival_reminder' then w.wait_minutes>coalesce(c.travel_minutes,0)+s.buffer_minutes
 when 'queue_approaching' then w.ahead>s.approach_ahead
 else now()+make_interval(mins=>w.wait_minutes)<(select earliest_turn from queue_private.notify_wait_baselines where token_id=t.id)+make_interval(mins=>s.delay_minutes) end;
 end if;
 else
 select * into strict o from queue_private.service_orders where id=d.order_id;
 select kind into stage_kind from queue_private.order_stages where workflow_id=o.workflow_id and position=o.stage;
 if d.event_type='order_ready' and stage_kind<>'ready'
 or d.event_type in ('order_delayed','expected_completion_changed') and (o.promise_revision<>d.event_key or stage_kind='complete')
 or d.event_type='order_delayed' and stage_kind<>'working'
 or d.event_type in ('repair_started','repair_completed','service_progress') and d.event_key<>o.stage
 or d.event_type='order_created' and stage_kind='complete' then why:='Order has changed';end if;
 end if;
 if why is not null then update queue_private.notify_deliveries set status='suppressed',last_error=why where id=job;return null;end if;
 if defer_job then update queue_private.notify_deliveries set status='pending',scheduled_at=now()+interval '30 seconds' where id=job;return null;end if;
 update queue_private.notify_deliveries set status='sending',locked_at=now(),attempts=attempts+1,template=s.profile||'.'||d.event_type where id=job;
 select name into strict business from public.businesses where id=d.business_id;
 return jsonb_build_object('id',job,'channel',d.channel,'phone',c.phone,'subscription',c.subscription,'business',business,
 'reference',d.reference,'event',d.event_type,'template',s.profile||'.'||d.event_type,'detail',d.detail);
end $$;

create or replace function public.notification_stop(provider_event text, via text, sender text) returns void language plpgsql security definer set search_path='' as $$
declare fp bytea:=queue_private.phone_fingerprint(ltrim(sender,'+')); ch queue_private.notify_channel:=via;
begin
 if via not in ('whatsapp','sms') then return;end if;
 insert into queue_private.notify_stops(provider_event,fingerprint) values(via||':'||provider_event,case when via='whatsapp' then fp end) on conflict do nothing;
 if not found then return;end if;
 with removed as (update queue_private.notify_contacts set channels=array_remove(channels,ch)
 where fingerprint=fp and ch=any(channels) returning business_id,customer_id)
 insert into queue_private.notify_consent_history(business_id,fingerprint,customer_id,channel,enabled,evidence)
 select business_id,fp,customer_id,ch,false,'Signed provider STOP' from removed;
 update queue_private.notify_deliveries set status='suppressed',last_error='Customer opted out' where fingerprint=fp and channel=ch and status in ('claimed','pending','retry');
end $$;

create or replace function public.service_order_detail(shop uuid,ticket uuid) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare v queue_private.order_overview; fp bytea; settings queue_private.order_settings;
begin
 if shop is null then
  fp:=queue_private.order_customer_fingerprint();
 else perform queue_private.require_access(shop,array['owner','operator']);end if;
 select * into v from queue_private.order_overview s where s.id=ticket and case when shop is null then s.customer_fingerprint=fp else s.business_id=shop end;
 if not found then raise exception 'Order unavailable' using errcode='42501';end if;
 select * into strict settings from queue_private.order_settings where business_id=v.business_id;
 return (to_jsonb(v)-'customer_fingerprint'-'customer_phone'-'workflow_id')||jsonb_build_object(
 'owner_whatsapp_consent',case when shop is not null and queue_private.tenant_role(shop)='owner' then
   (select jsonb_build_object('source',g.source,'at',g.consented_at) from queue_private.order_whatsapp_consent g
    where g.order_id=ticket and g.business_id=shop) end,
 'phone',case when shop is not null then v.customer_phone end,'contact',settings.contact,'pickup',settings.pickup,
 'items',coalesce((select jsonb_agg(jsonb_build_object('label',label,'detail',detail) order by id) from queue_private.order_items where order_id=ticket),'[]'),
 'steps',(select jsonb_agg(jsonb_build_object('label',st.label,'kind',st.kind,'position',st.position,'at',h.recorded_at) order by st.position)
 from queue_private.order_stages st left join queue_private.order_status_history h on h.order_id=ticket and h.stage=st.position where st.workflow_id=v.workflow_id),
 'notes',coalesce((select jsonb_agg(jsonb_build_object('body',body,'visibility',visibility,'at',created_at) order by id)
 from queue_private.order_notes where order_id=ticket and (shop is not null or visibility='customer')),'[]'),
 'promises',(select jsonb_agg(jsonb_build_object('date',promised_date,'time',promised_time,'at',recorded_at) order by revision)
 from queue_private.order_promises where order_id=ticket));
end $$;
commit;
