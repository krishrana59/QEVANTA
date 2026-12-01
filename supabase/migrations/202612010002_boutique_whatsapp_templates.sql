begin;
create function queue_private.is_boutique_order(o queue_private.service_orders) returns boolean
language sql stable set search_path='' as $$
 select exists(select from queue_private.order_workflows w join public.businesses b on b.id=o.business_id
   join queue_private.order_settings s on s.business_id=b.id where w.id=o.workflow_id and w.category='Boutique & Tailoring'
     and queue_private.shop_category(b.category,s.category::text)='Boutique & Tailoring')
$$;
revoke all on function queue_private.is_boutique_order(queue_private.service_orders) from public,anon,authenticated;
create or replace function queue_private.emit_order_event(o queue_private.service_orders,kind text,key integer) returns void language sql set search_path='' as $$
 insert into queue_private.order_notification_outbox(order_id,event_type,event_key,payload)
 values(o.id,kind,key,jsonb_build_object('business_id',o.business_id,'boutique',queue_private.is_boutique_order(o),'order_no',o.order_no,'stage',o.stage,'expected_date',o.promised_date,
 'expected_time',o.promised_time,'timezone',o.timezone,'completed_at',o.completed_at))
 on conflict(order_id,event_type,event_key) do nothing
$$;
create or replace function queue_private.route_order_notice() returns trigger language plpgsql set search_path='' as $$
declare o queue_private.service_orders; label text;
begin
 select * into strict o from queue_private.service_orders where id=new.order_id;
 select st.label into label from queue_private.order_stages st where st.workflow_id=o.workflow_id and st.position=o.stage;
 if (new.payload->>'boutique')::boolean then
   -- Overdue scans and the companion delay event have no independent revised date.
   if new.event_type='order_delayed' then return new; end if;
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
create or replace function queue_private.route_work_stage() returns trigger language plpgsql set search_path='' as $$
declare o queue_private.service_orders; notice_kind text;
begin
 if new.stage>1 and exists(select from queue_private.order_workflows w
   join queue_private.order_stages st on st.workflow_id=w.id
   where w.id=new.workflow_id and w.category='Boutique & Tailoring' and st.position=new.stage
     and st.kind='working' and lower(trim(st.label)) in ('stitching','stitching started'))
   and not exists(select from queue_private.order_notification_outbox where order_id=new.order_id and event_type='service_progress') then
   select * into strict o from queue_private.service_orders where id=new.order_id;
   if queue_private.is_boutique_order(o) then perform queue_private.emit_order_event(o,'service_progress',new.stage); end if;
 elsif new.stage>1 and exists(select from queue_private.order_stages where workflow_id=new.workflow_id and position=new.stage and kind='working')
 and exists(select from queue_private.order_workflows where id=new.workflow_id and category<>'Boutique & Tailoring') then
 select * into strict o from queue_private.service_orders where id=new.order_id;
 select case lower(label) when 'repair in progress' then 'repair_started' when 'repair completed' then 'repair_completed'
 else 'service_progress' end into notice_kind from queue_private.order_stages where workflow_id=new.workflow_id and position=new.stage;
 perform queue_private.emit_order_event(o,notice_kind,new.stage);
 end if;
 return new;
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
 when d.event_type='expected_completion_changed' then
   select prev.promised_date,curr.promised_date into previous_date,revised_date
   from queue_private.order_promises curr join queue_private.order_promises prev
     on prev.order_id=curr.order_id and prev.revision=curr.revision-1
   where curr.order_id=o.id and curr.revision=d.event_key and curr.promised_date>prev.promised_date;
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
