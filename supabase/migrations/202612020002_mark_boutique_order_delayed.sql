begin;
create or replace function public.change_service_order(shop uuid,order_id uuid,request_key uuid,expected_revision integer,action text,details jsonb)
returns uuid language plpgsql security definer set search_path='' as $$
declare o queue_private.service_orders; current_kind text; target queue_private.order_stages; prior uuid; old_due timestamptz; revised_date date; revised_time time; revised_due timestamptz; reason text; boutique boolean;
 digest bytea:=sha256(convert_to(jsonb_build_array(order_id,expected_revision,action,details)::text,'UTF8'));
begin
 if action='delay' then perform queue_private.require_owner(shop);
 else perform queue_private.require_access(shop,array['owner','operator']);end if;
 prior:=queue_private.order_retry(shop,request_key,digest);if prior is not null then return prior;end if;
 select * into o from queue_private.service_orders where id=order_id and business_id=shop for update;
 if not found then raise exception 'Order unavailable';end if;
 if o.revision is distinct from expected_revision then raise exception 'Order has changed. Refresh before updating';end if;
 select kind into current_kind from queue_private.order_stages where workflow_id=o.workflow_id and position=o.stage;
 boutique:=queue_private.is_boutique_order(o);
 if not boutique and current_kind='working' and o.due_at<=now() then perform queue_private.emit_order_event(o,'order_delayed',o.promise_revision);end if;
 if action in ('next','ready') then
  select * into target from queue_private.order_stages where workflow_id=o.workflow_id and position>o.stage and
  (case when action='ready' then kind='ready' else position=o.stage+1 end);
  if not found then raise exception 'No eligible next stage';end if;
  update queue_private.service_orders set stage=target.position,revision=revision+1,
  completed_at=case when target.kind='complete' then now() end where id=o.id returning * into o;
  insert into queue_private.order_status_history(order_id,workflow_id,stage) values(o.id,o.workflow_id,o.stage);
  if target.kind='ready' then perform queue_private.emit_order_event(o,'order_ready',o.stage);
  elsif target.kind='complete' then perform queue_private.emit_order_event(o,'order_completed',o.stage);end if;
 elsif action in ('delay','promise') and current_kind<>'complete' then
  revised_date:=(details->>'date')::date;
  revised_time:=nullif(details->>'time','')::time;
  if action='delay' then
   if not boutique then raise exception 'Delay confirmation requires a boutique order'; end if;
   if revised_date is null or not isfinite(revised_date)
      or queue_private.order_deadline(revised_date,revised_time,o.timezone)<=o.due_at then
    raise exception 'Choose a delivery date and time later than the current estimate';
   end if;
   reason:=nullif(trim(details->>'reason'),'');
   if length(reason)>1000 then raise exception 'Delay reason exceeds 1000 characters';end if;
   if reason is not null then
    insert into queue_private.order_notes(order_id,visibility,body) values(o.id,'internal','Delay reason: '||reason);
   end if;
  end if;
  old_due:=o.due_at;
  o.promised_date:=revised_date;o.promised_time:=revised_time;
  if exists(select from queue_private.service_orders s where s.id=o.id and s.promised_date=o.promised_date and s.promised_time is not distinct from o.promised_time)
   then raise exception 'Choose a different completion date or time';end if;
  revised_due:=queue_private.order_deadline(o.promised_date,o.promised_time,o.timezone);
  update queue_private.service_orders set promised_date=o.promised_date,promised_time=o.promised_time,
  due_at=revised_due,revision=revision+1,promise_revision=promise_revision+1 where id=o.id returning * into o;
  perform queue_private.record_promise(o);
  if action='delay' then
   insert into queue_private.order_notification_outbox(order_id,event_type,event_key,payload)
   values(o.id,'order_delayed',o.promise_revision,jsonb_build_object(
     'business_id',o.business_id,'boutique',true,'owner_confirmed_delay',true,
     'order_no',o.order_no,'stage',o.stage,'expected_date',o.promised_date,
     'expected_time',o.promised_time,'timezone',o.timezone,'completed_at',o.completed_at));
  else
   perform queue_private.emit_order_event(o,'expected_completion_changed',o.promise_revision);
   if not boutique and o.due_at>old_due and current_kind='working' then
    perform queue_private.emit_order_event(o,'order_delayed',o.promise_revision);
   end if;
  end if;
 elsif action='note' then
  insert into queue_private.order_notes(order_id,visibility,body) values(o.id,details->>'visibility',trim(details->>'body'));
  update queue_private.service_orders set revision=revision+1 where id=o.id;
 else raise exception 'Action unavailable for this order';end if;
 insert into queue_private.order_requests values(shop,request_key,digest,o.id);return o.id;
end $$;
create or replace function queue_private.enqueue_due_order_delays() returns integer language plpgsql set search_path='' as $$
declare o queue_private.service_orders; n integer:=0;
begin
 for o in select s.* from queue_private.service_orders s join queue_private.order_stages st on (st.workflow_id,st.position)=(s.workflow_id,s.stage)
 where s.due_at<=now() and st.kind='working' and not queue_private.is_boutique_order(s) and not exists(select from queue_private.order_notification_outbox e where e.order_id=s.id and e.event_type='order_delayed' and e.event_key=s.promise_revision)
 order by s.due_at limit 500 for update of s skip locked loop
 perform queue_private.emit_order_event(o,'order_delayed',o.promise_revision);n:=n+1;
 end loop;return n;
end $$;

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
 perform queue_private.enqueue_notice(o.business_id,o.customer_fingerprint,null,o.id,new.id,new.event_type,new.event_key,'SO-'||o.order_no,
 case when new.event_type in ('expected_completion_changed','order_delayed') then
 concat_ws(' ',o.promised_date,to_char(o.promised_time,'HH24:MI'),o.timezone) else label end);
 return new;
end $$;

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
 or d.event_type='order_delayed' and stage_kind<>'working' and not exists(
   select from queue_private.order_notification_outbox e where e.id=d.outbox_id and e.order_id=o.id
     and e.event_type='order_delayed' and e.payload @> '{"owner_confirmed_delay":true}'::jsonb)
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

create or replace function public.prepare_notification(job uuid,claim uuid) returns jsonb language plpgsql security definer set search_path='' as $$
declare disabled boolean; payload jsonb; d queue_private.notify_deliveries;
 o queue_private.service_orders; source queue_private.order_notification_outbox; template_key text;
 previous_date date; revised_date date; stage_label text; expected_date text;
begin
 select s.suspended into disabled from queue_private.notify_deliveries delivery join queue_private.subscriptions s using(business_id)
 where delivery.id=job and delivery.lease=claim for share of s;
 if disabled then
 update queue_private.notify_deliveries set status='suppressed',last_error='Business suspended' where id=job and lease=claim and status='claimed';
 return null;
 end if;
 -- The existing preparation enforces consent, verified destination, lease and current order state.
 payload:=queue_private.prepare_notification(job,claim);
 if payload is null then return null; end if;
 select * into strict d from queue_private.notify_deliveries where id=job and lease=claim;
 if d.order_id is null then return payload; end if;
 select * into strict o from queue_private.service_orders where id=d.order_id and business_id=d.business_id;
 select * into strict source from queue_private.order_notification_outbox where id=d.outbox_id and order_id=o.id;
 if not coalesce((source.payload->>'boutique')::boolean,queue_private.is_boutique_order(o)) then return payload; end if;
 expected_date:=source.payload->>'expected_date';
 select lower(trim(label)) into stage_label from queue_private.order_stages where workflow_id=o.workflow_id and position=o.stage;
 case
 when d.event_type='order_created' and expected_date is not null then template_key:='order_created';
 when d.event_type='service_progress' and stage_label in ('stitching','stitching started') and expected_date is not null
   then template_key:='stitching_started';
 when d.event_type='order_ready' then template_key:='order_ready';
 when d.event_type='order_completed' and stage_label='collected' then template_key:='order_collected';
 when d.event_type='expected_completion_changed' or
   d.event_type='order_delayed' and source.payload @> '{"owner_confirmed_delay":true}'::jsonb then
   select prev.promised_date,curr.promised_date into previous_date,revised_date
   from queue_private.order_promises curr join queue_private.order_promises prev
     on prev.order_id=curr.order_id and prev.revision=curr.revision-1
   where curr.order_id=o.id and curr.revision=d.event_key and case when d.event_type='expected_completion_changed' then curr.promised_date>prev.promised_date
     else curr.due_at>prev.due_at end;
   if found then template_key:='order_delayed'; end if;
 else null;
 end case;
 if template_key is null then
   update queue_private.notify_deliveries set status='suppressed',lease=null,last_error='No matching boutique template event' where id=job;
   return null;
 end if;
 template_key:='boutique.'||template_key;
 update queue_private.notify_deliveries set template=template_key where id=job;
 return payload || jsonb_build_object('template',template_key,'event',template_key,'boutique',
   jsonb_build_object('customer',o.customer_name,'expected',expected_date,'previous',previous_date,'revised',revised_date));
end $$;
commit;
