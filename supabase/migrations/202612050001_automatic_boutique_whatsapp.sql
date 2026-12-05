begin;

alter table queue_private.whatsapp_pilots
 add column automatic_enrollment boolean not null default false,
 add column worker_mode text check (worker_mode in ('live','sandbox','unhealthy')),
 add column worker_checked_at timestamptz;
alter table queue_private.service_orders
 add column automatic_whatsapp_pilot boolean not null default false;
alter table queue_private.order_whatsapp_consent
 drop constraint order_whatsapp_consent_source_check,
 add constraint order_whatsapp_consent_source_check
   check(source in ('In person','Phone call','Written message','Owner attestation')),
 add column scope text not null default 'order' check(scope in ('order','order_and_future')),
 add column inherited_from uuid,
 add foreign key(inherited_from,business_id) references queue_private.service_orders(id,business_id);
create index whatsapp_future_order_consent on queue_private.order_whatsapp_consent(business_id,consented_at desc)
 where scope='order_and_future';
create index whatsapp_order_matching on queue_private.service_orders(business_id,customer_fingerprint);

create function queue_private.lock_whatsapp_recipient(shop uuid, fingerprint bytea)
returns void language sql set search_path='' as $$
 select pg_advisory_xact_lock(hashtextextended(shop::text||encode(fingerprint,'hex'),291413))
$$;
revoke all on function queue_private.lock_whatsapp_recipient(uuid,bytea) from public,anon,authenticated,service_role;

-- Reuse actual owner-recorded future-order consent for this tenant and number only.
create function queue_private.future_whatsapp_consent(o queue_private.service_orders)
returns queue_private.order_whatsapp_consent language sql stable set search_path='' as $$
 select g from queue_private.order_whatsapp_consent g
 join queue_private.service_orders prior on prior.id=g.order_id and prior.business_id=g.business_id
 where g.business_id=o.business_id and g.scope='order_and_future'
 and prior.customer_fingerprint=o.customer_fingerprint and prior.customer_phone=o.customer_phone
 and not exists(select from queue_private.notify_consent_history h where h.business_id=o.business_id
   and h.fingerprint=o.customer_fingerprint and h.channel='whatsapp' and not h.enabled and h.recorded_at>=g.consented_at)
 and coalesce((select h.enabled from queue_private.notify_consent_history h where h.business_id=o.business_id
   and h.fingerprint=o.customer_fingerprint and h.channel='whatsapp' order by h.recorded_at desc,h.id desc limit 1),true)
 and not exists(select from queue_private.notify_stops s where s.fingerprint=o.customer_fingerprint)
 and not exists(select from queue_private.notify_consent_history h where h.fingerprint=o.customer_fingerprint
   and h.channel='whatsapp' and h.evidence='Signed provider STOP')
 order by g.consented_at desc,g.order_id limit 1
$$;

create function queue_private.record_order_whatsapp_consent(o queue_private.service_orders, details jsonb)
returns void language plpgsql set search_path='' as $$
declare g queue_private.order_whatsapp_consent; c queue_private.notify_contacts;
 fresh boolean:=coalesce(details->'whatsapp_consent'='true'::jsonb,false);
 legacy boolean:=details ? 'whatsapp_consent_source';
begin
 if o.automatic_whatsapp_pilot then
   perform queue_private.lock_whatsapp_recipient(o.business_id,o.customer_fingerprint);
 end if;
 if fresh or legacy then
   perform queue_private.require_owner(o.business_id);
   if not queue_private.is_boutique_order(o) then raise exception 'WhatsApp order consent requires a boutique order'; end if;
   insert into queue_private.order_whatsapp_consent(order_id,business_id,recorded_by,source,consented_at,scope)
   values(o.id,o.business_id,auth.uid(),case when fresh then 'Owner attestation' else details->>'whatsapp_consent_source' end,
     case when fresh then statement_timestamp() else coalesce((details->>'whatsapp_consented_at')::timestamptz,statement_timestamp()) end,
     case when fresh and o.automatic_whatsapp_pilot then 'order_and_future' else 'order' end)
   returning * into g;
 elsif o.automatic_whatsapp_pilot then
   g:=queue_private.future_whatsapp_consent(o);
   if g.order_id is not null then
     insert into queue_private.order_whatsapp_consent(order_id,business_id,recorded_by,source,consented_at,inherited_from)
     values(o.id,o.business_id,g.recorded_by,g.source,g.consented_at,g.order_id);
   end if;
 end if;
 if g.order_id is null then return; end if;
 insert into queue_private.notify_contacts(business_id,fingerprint,phone)
 values(o.business_id,o.customer_fingerprint,o.customer_phone) on conflict do nothing;

 if not o.automatic_whatsapp_pilot then return; end if;
 select * into strict c from queue_private.notify_contacts n
 where n.business_id=o.business_id and n.fingerprint=o.customer_fingerprint;
 if queue_private.pilot_whatsapp_consent(o,c) and not exists(
   select from queue_private.whatsapp_pilot_recipients r where r.business_id=o.business_id
     and r.fingerprint=o.customer_fingerprint and r.revoked_at is not null
 ) then
   insert into queue_private.whatsapp_pilot_recipients(business_id,fingerprint,source_order,authorized_by)
   values(o.business_id,o.customer_fingerprint,o.id,g.recorded_by)
   on conflict(business_id,fingerprint) where revoked_at is null do nothing;
 end if;
end $$;

create or replace function public.revoke_whatsapp_pilot_recipient(shop uuid, recipient uuid)
returns void language plpgsql security definer set search_path='' as $$
declare fingerprint bytea;
begin
 perform queue_private.require_owner(shop);
 select r.fingerprint into fingerprint from queue_private.whatsapp_pilot_recipients r
 where r.business_id=shop and r.id=recipient and r.revoked_at is null;
 if not found then return; end if;
 perform queue_private.lock_whatsapp_recipient(shop,fingerprint);
 update queue_private.whatsapp_pilot_recipients r set revoked_at=clock_timestamp(),revoked_by=auth.uid()
 where r.business_id=shop and r.id=recipient and r.revoked_at is null;
end $$;

revoke all on function queue_private.future_whatsapp_consent(queue_private.service_orders),
 queue_private.record_order_whatsapp_consent(queue_private.service_orders,jsonb) from public,anon,authenticated,service_role;

create or replace function queue_private.pilot_whatsapp_consent(o queue_private.service_orders, c queue_private.notify_contacts)
returns boolean language sql stable set search_path='' as $$
 select coalesce(o.business_id=c.business_id and o.customer_fingerprint=c.fingerprint and o.customer_phone=c.phone
 and (queue_private.order_whatsapp_allowed(o.id,c) or
      (not o.automatic_whatsapp_pilot and 'whatsapp'=any(c.channels) and queue_private.order_customer_number(c.customer_id)=c.phone))
 and (not o.automatic_whatsapp_pilot or not exists(
      select from queue_private.order_whatsapp_consent g join queue_private.notify_consent_history h
      on h.business_id=g.business_id and h.fingerprint=c.fingerprint
      where g.order_id=o.id and g.business_id=o.business_id and h.channel='whatsapp'
        and not h.enabled and h.recorded_at>=g.consented_at))
 and coalesce((select h.enabled from queue_private.notify_consent_history h
      where h.business_id=c.business_id and h.fingerprint=c.fingerprint and h.channel='whatsapp'
      order by h.recorded_at desc,h.id desc limit 1),true)
 and not exists(select from queue_private.notify_stops s where s.fingerprint=c.fingerprint)
 and not exists(select from queue_private.notify_consent_history h where h.fingerprint=c.fingerprint
      and h.channel='whatsapp' and h.evidence='Signed provider STOP'),false)
$$;
create or replace function public.create_service_order(shop uuid,request_key uuid,details jsonb) returns uuid
language plpgsql security definer set search_path='' as $$
declare o queue_private.service_orders; settings queue_private.order_settings; prior uuid; item jsonb;
 digest bytea:=sha256(convert_to(jsonb_build_array('create',details)::text,'UTF8'));
 phone text:=trim(details->>'phone'); d date:=(details->>'date')::date; t time:=nullif(details->>'time','')::time;
begin
 perform queue_private.require_access(shop,array['owner','operator']);
 perform queue_private.require_order_module(shop,false);
 prior:=queue_private.order_retry(shop,request_key,digest);if prior is not null then return prior;end if;
 select * into strict settings from queue_private.order_settings where business_id=shop;
 if phone is null or phone !~ '^\+[1-9][0-9]{6,14}$' then raise exception 'Enter a phone number with country code';end if;
 if jsonb_typeof(coalesce(details->'items','[]'))<>'array' or jsonb_array_length(coalesce(details->'items','[]'))>30 then raise exception 'Use up to 30 item details';end if;
 insert into queue_private.service_orders(business_id,customer_name,customer_phone,customer_fingerprint,description,workflow_id,
 promised_date,promised_time,timezone,due_at,estimate_paise,advance_paise)
 values(shop,trim(details->>'name'),phone,queue_private.phone_fingerprint(substring(phone from 2)),trim(details->>'description'),
 queue_private.order_workflow(shop,coalesce((details->>'category')::queue_private.order_category,settings.category)),d,t,settings.timezone,
 queue_private.order_deadline(d,t,settings.timezone),(details->>'estimate')::bigint,(details->>'advance')::bigint) returning * into o;
 if queue_private.is_boutique_order(o) and exists(select from queue_private.whatsapp_pilots p
   where p.business_id=shop and p.automatic_enrollment) then
   update queue_private.service_orders set automatic_whatsapp_pilot=true where id=o.id returning * into o;
 end if;
 perform queue_private.record_order_whatsapp_consent(o,details);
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
create or replace function queue_private.emit_order_event(o queue_private.service_orders,kind text,key integer) returns void language sql set search_path='' as $$
 insert into queue_private.order_notification_outbox(order_id,event_type,event_key,payload,created_at)
 values(o.id,kind,key,jsonb_build_object('business_id',o.business_id,'boutique',queue_private.is_boutique_order(o),'order_no',o.order_no,'stage',o.stage,'expected_date',o.promised_date,
 'expected_time',o.promised_time,'timezone',o.timezone,'completed_at',o.completed_at),
 case when kind='order_created' and o.automatic_whatsapp_pilot then clock_timestamp() else now() end)
 on conflict(order_id,event_type,event_key) do nothing
$$;
create or replace function queue_private.route_order_notice() returns trigger language plpgsql set search_path='' as $$
declare o queue_private.service_orders; label text;
begin
 select * into strict o from queue_private.service_orders where id=new.order_id;
 select st.label into label from queue_private.order_stages st where st.workflow_id=o.workflow_id and st.position=o.stage;
 if (new.payload->>'boutique')::boolean then
   if new.event_type='order_delayed' and not (new.payload @> '{"owner_confirmed_delay":true}'::jsonb)
     then return new; end if;
   if new.event_type='expected_completion_changed' and not exists(
     select from queue_private.order_promises prev join queue_private.order_promises curr
       on curr.order_id=prev.order_id and curr.revision=prev.revision+1
     where curr.order_id=o.id and curr.revision=new.event_key and curr.promised_date>prev.promised_date
   ) then return new; end if;
   if new.event_type='order_completed' and lower(trim(label))<>'collected' then return new; end if;
 end if;
 if o.automatic_whatsapp_pilot and not exists(
   select from queue_private.notify_contacts c join queue_private.whatsapp_pilot_recipients r
   on r.business_id=c.business_id and r.fingerprint=c.fingerprint and r.revoked_at is null
   where c.business_id=o.business_id and c.fingerprint=o.customer_fingerprint
   and queue_private.pilot_whatsapp_consent(o,c)
 ) then return new; end if;
 perform queue_private.enqueue_notice(o.business_id,o.customer_fingerprint,null,o.id,new.id,new.event_type,new.event_key,'SO-'||o.order_no,
 case when new.event_type in ('expected_completion_changed','order_delayed') then
 concat_ws(' ',o.promised_date,to_char(o.promised_time,'HH24:MI'),o.timezone) else label end);
 return new;
end $$;
create or replace function public.order_workspaces() returns jsonb language sql stable security definer set search_path='' as $$
 select coalesce(jsonb_agg(to_jsonb(s)||jsonb_build_object('automatic_whatsapp',exists(
 select from queue_private.whatsapp_pilots p where p.business_id=b.id and p.automatic_enrollment),'can_create',queue_private.order_module(b.id,false),'manager',m.owner_id=auth.uid(),'name',b.name,'workflows',(
 select jsonb_object_agg(cat,(select jsonb_agg(st.label order by st.position) from queue_private.order_stages st
 where st.workflow_id=queue_private.order_workflow(s.business_id,cat))) from unnest(enum_range(null::queue_private.order_category)) cat
 )) order by b.name,b.id),'[]') from queue_private.order_settings s join public.businesses b on b.id=s.business_id
 join public.business_owners m on m.business_id=b.id where queue_private.tenant_role(b.id) in ('owner','operator') and queue_private.order_module(b.id,true)
$$;
create or replace function public.authorize_whatsapp_pilot_recipient(shop uuid, order_number integer)
returns void language plpgsql security definer set search_path='' as $$
declare o queue_private.service_orders; c queue_private.notify_contacts;
begin
 perform queue_private.require_owner(shop);
 if not exists(select from queue_private.whatsapp_pilots p where p.business_id=shop and not p.automatic_enrollment) then
   raise exception 'WhatsApp pilot unavailable';
 end if;
 select * into o from queue_private.service_orders s where s.business_id=shop and s.order_no=order_number;
 if not found or not queue_private.is_boutique_order(o) then raise exception 'Boutique order unavailable'; end if;
 select * into c from queue_private.notify_contacts n where n.business_id=shop and n.fingerprint=o.customer_fingerprint;
 if not found or not queue_private.pilot_whatsapp_consent(o,c) then raise exception 'Current WhatsApp consent is required'; end if;
 insert into queue_private.whatsapp_pilot_recipients(business_id,fingerprint,source_order,authorized_by)
 values(shop,c.fingerprint,o.id,auth.uid()) on conflict(business_id,fingerprint) where revoked_at is null do nothing;
end $$;

create function public.report_boutique_whatsapp_worker(shop uuid, worker_status text)
returns void language sql security definer set search_path='' as $$
 update queue_private.whatsapp_pilots p set worker_mode=worker_status,worker_checked_at=clock_timestamp()
 where p.business_id=shop and worker_status in ('live','sandbox','unhealthy')
$$;
revoke all on function public.report_boutique_whatsapp_worker(uuid,text) from public,anon,authenticated;
grant execute on function public.report_boutique_whatsapp_worker(uuid,text) to service_role;

create or replace function public.whatsapp_pilot_dashboard(shop uuid)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare p queue_private.whatsapp_pilots; day_start timestamptz; counts jsonb;
begin
 if queue_private.tenant_role(shop) is distinct from 'owner' then return null; end if;
 select * into p from queue_private.whatsapp_pilots a where a.business_id=shop;
 if not found then return null; end if;
 select date_trunc('day',now() at time zone s.timezone) at time zone s.timezone
 into strict day_start from queue_private.order_settings s where s.business_id=shop;
 select jsonb_build_object(
   'sent',count(*) filter(where d.sent_at>=day_start),
   'delivered',count(*) filter(where d.delivered_at>=day_start),
   'pending',count(*) filter(where d.created_at>=day_start and d.status in ('pending','retry','claimed','sending')),
   'failed',count(*) filter(where d.failed_at>=day_start and d.status in ('failed','dead_letter'))
 ) into counts from queue_private.notify_deliveries d where d.business_id=shop and d.channel='whatsapp';
 return jsonb_build_object(
   'paused',p.paused,
   'automatic_enrollment',p.automatic_enrollment,
   'status',case when p.paused then 'paused'
     when p.worker_checked_at is null or p.worker_checked_at < now()-interval '3 minutes' then 'unhealthy'
     else coalesce(p.worker_mode,'unhealthy') end,
   'checked_at',p.worker_checked_at,
   'today',counts,
   'recipients',coalesce((select jsonb_agg(jsonb_build_object('id',r.id,'order_number',o.order_no) order by r.authorized_at desc,r.id)
     from queue_private.whatsapp_pilot_recipients r join queue_private.service_orders o on o.id=r.source_order
     where r.business_id=shop and r.revoked_at is null),'[]'),
   -- Retain the response contract for an older frontend during rollout.
   'queued',(select count(*) from queue_private.notify_deliveries d where d.business_id=shop and d.channel='whatsapp' and d.status in ('pending','retry','claimed','sending')),
   'delivered_today',counts->'delivered',
   'problems_today',counts->'failed');
end $$;
commit;
