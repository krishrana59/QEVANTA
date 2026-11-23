begin;
-- Keep operational staff on the same transactional APIs as owners. Configuration keeps its owner check.

create or replace function public.serve_queue(shop uuid,action text,ticket uuid) returns void language plpgsql security definer set search_path='' as $$
declare t public.queue_tokens;
begin
  perform queue_private.require_access(shop,array['owner','operator']);
  perform 1 from public.queues where business_id=shop for update;
  select * into t from public.queue_tokens where id=ticket and business_id=shop;
  if not found then raise exception 'Unknown token'; end if;
  if action='next' then
    if t.status<>'waiting' or t.id is distinct from
      (select id from public.queue_tokens where business_id=shop and status='waiting' order by number limit 1)
     then raise exception 'Queue changed. Refresh the waiting list'; end if;
    if queue_private.call_next(shop) is null then raise exception 'No available provider or queue is not open'; end if;
    return;
  elsif action='start' and t.status='called' then
    update public.queue_tokens set status='serving',arrival='arrived',started_at=now() where id=t.id;
    perform queue_private.changed(shop,'serving',t.id);
    return;
  elsif action='complete' and t.status='serving' then
    update public.queue_tokens set status='completed',ended_at=now() where id=t.id;
  elsif action='skip' and t.status='called' and t.arrival<>'arrived' and clock_timestamp()>=t.skip_after then
    update public.queue_tokens set status='skipped',ended_at=now() where id=t.id;
  else raise exception 'Action unavailable for this token or grace period'; end if;
  perform queue_private.changed(shop,action,t.id);
  perform queue_private.call_next(shop);
end $$;

create or replace function public.set_queue_state(shop uuid,desired text,expected text) returns void language plpgsql security definer set search_path='' as $$
begin
  perform queue_private.require_access(shop,array['owner','operator']);
  if (expected,desired) not in (('closed','open'),('open','paused'),('paused','open'),('paused','closed'),('open','closed'))
    then raise exception 'Invalid queue transition'; end if;
  update public.queues set state=desired where business_id=shop and state=expected;
  if not found then raise exception 'Queue changed. Refresh and try again'; end if;
  perform queue_private.changed(shop,desired);
  if expected='paused' and desired='open' then
    while queue_private.call_next(shop) is not null loop
      -- Fill each newly available provider slot in FIFO order.
    end loop;
  end if;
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

create or replace function public.change_service_order(shop uuid,order_id uuid,request_key uuid,expected_revision integer,action text,details jsonb)
returns uuid language plpgsql security definer set search_path='' as $$
declare o queue_private.service_orders; current_kind text; target queue_private.order_stages; prior uuid; old_due timestamptz;
 digest bytea:=sha256(convert_to(jsonb_build_array(order_id,expected_revision,action,details)::text,'UTF8'));
begin
 perform queue_private.require_access(shop,array['owner','operator']);
 prior:=queue_private.order_retry(shop,request_key,digest);if prior is not null then return prior;end if;
 select * into o from queue_private.service_orders where id=order_id and business_id=shop for update;
 if not found then raise exception 'Order unavailable';end if;
 if o.revision is distinct from expected_revision then raise exception 'Order has changed. Refresh before updating';end if;
 select kind into current_kind from queue_private.order_stages where workflow_id=o.workflow_id and position=o.stage;
 if current_kind='working' and o.due_at<=now() then perform queue_private.emit_order_event(o,'order_delayed',o.promise_revision);end if;
 if action in ('next','ready') then
  select * into target from queue_private.order_stages where workflow_id=o.workflow_id and position>o.stage and
  (case when action='ready' then kind='ready' else position=o.stage+1 end);
  if not found then raise exception 'No eligible next stage';end if;
  update queue_private.service_orders set stage=target.position,revision=revision+1,
  completed_at=case when target.kind='complete' then now() end where id=o.id returning * into o;
  insert into queue_private.order_status_history(order_id,workflow_id,stage) values(o.id,o.workflow_id,o.stage);
  if target.kind='ready' then perform queue_private.emit_order_event(o,'order_ready',o.stage);
  elsif target.kind='complete' then perform queue_private.emit_order_event(o,'order_completed',o.stage);end if;
 elsif action='promise' and current_kind<>'complete' then
  old_due:=o.due_at;
  o.promised_date:=(details->>'date')::date;o.promised_time:=nullif(details->>'time','')::time;
  if exists(select from queue_private.service_orders s where s.id=o.id and s.promised_date=o.promised_date and s.promised_time is not distinct from o.promised_time)
   then raise exception 'Choose a different completion date or time';end if;
  update queue_private.service_orders set promised_date=o.promised_date,promised_time=o.promised_time,
  due_at=queue_private.order_deadline(o.promised_date,o.promised_time,o.timezone),revision=revision+1,promise_revision=promise_revision+1 where id=o.id returning * into o;
  perform queue_private.record_promise(o);perform queue_private.emit_order_event(o,'expected_completion_changed',o.promise_revision);
  if o.due_at>old_due and current_kind='working' then perform queue_private.emit_order_event(o,'order_delayed',o.promise_revision);end if;
 elsif action='note' then
  insert into queue_private.order_notes(order_id,visibility,body) values(o.id,details->>'visibility',trim(details->>'body'));
  update queue_private.service_orders set revision=revision+1 where id=o.id;
 else raise exception 'Action unavailable for this order';end if;
 insert into queue_private.order_requests values(shop,request_key,digest,o.id);return o.id;
end $$;

create or replace function public.list_service_orders(shop uuid,search_text text,bucket text,stage_name text,due_date date,page integer)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare fp bytea; result jsonb;
begin
 if shop is null then
  fp:=queue_private.verified_phone_fingerprint();
 else perform queue_private.require_access(shop,array['owner','operator']);end if;
 if page is null or page<0 or bucket not in ('all','pending','ready','completed','overdue') then raise exception 'Invalid order filter';end if;
 with scoped as materialized (
 select * from queue_private.order_overview v where case when shop is null then v.customer_fingerprint=fp else v.business_id=shop end
 ), filtered as (
 select * from scoped v where (due_date is null or promised_date=due_date) and (stage_name='' or status=stage_name)
 and (search_text='' or strpos(lower('SO-'||order_no||' '||id::text),lower(trim(search_text)))>0
 or (shop is not null and (strpos(lower(customer_name),lower(trim(search_text)))>0 or strpos(customer_phone,trim(search_text))>0)))
 and case bucket when 'pending' then kind<>'complete' when 'ready' then kind='ready' when 'completed' then kind='complete' when 'overdue' then overdue else true end
 ), visible as (select * from filtered order by order_no desc limit 25 offset (page::bigint*25))
 select jsonb_build_object('total',(select count(*) from filtered),
 'counts',(select jsonb_build_object('pending',count(*) filter(where kind<>'complete'),'completed',count(*) filter(where kind='complete'),
 'ready',count(*) filter(where kind='ready'),'overdue',count(*) filter(where overdue)) from scoped),
 'statuses',coalesce((select jsonb_agg(distinct status order by status) from scoped),'[]'),
 'orders',coalesce((select jsonb_agg((to_jsonb(v)-'customer_fingerprint'-'customer_phone'-'workflow_id') order by order_no desc) from visible v),'[]'))
 into result;return result;
end $$;

create or replace function public.service_order_detail(shop uuid,ticket uuid) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare v queue_private.order_overview; fp bytea; settings queue_private.order_settings;
begin
 if shop is null then
  fp:=queue_private.verified_phone_fingerprint();
 else perform queue_private.require_access(shop,array['owner','operator']);end if;
 select * into v from queue_private.order_overview s where s.id=ticket and case when shop is null then s.customer_fingerprint=fp else s.business_id=shop end;
 if not found then raise exception 'Order unavailable' using errcode='42501';end if;
 select * into strict settings from queue_private.order_settings where business_id=v.business_id;
 return (to_jsonb(v)-'customer_fingerprint'-'customer_phone'-'workflow_id')||jsonb_build_object(
 'phone',case when shop is not null then v.customer_phone end,'contact',settings.contact,'pickup',settings.pickup,
 'items',coalesce((select jsonb_agg(jsonb_build_object('label',label,'detail',detail) order by id) from queue_private.order_items where order_id=ticket),'[]'),
 'steps',(select jsonb_agg(jsonb_build_object('label',st.label,'kind',st.kind,'position',st.position,'at',h.recorded_at) order by st.position)
 from queue_private.order_stages st left join queue_private.order_status_history h on h.order_id=ticket and h.stage=st.position where st.workflow_id=v.workflow_id),
 'notes',coalesce((select jsonb_agg(jsonb_build_object('body',body,'visibility',visibility,'at',created_at) order by id)
 from queue_private.order_notes where order_id=ticket and (shop is not null or visibility='customer')),'[]'),
 'promises',(select jsonb_agg(jsonb_build_object('date',promised_date,'time',promised_time,'at',recorded_at) order by revision)
 from queue_private.order_promises where order_id=ticket));
end $$;

create or replace function public.queue_directory() returns jsonb language sql stable security definer set search_path='' as $$
 select coalesce(jsonb_agg(to_jsonb(b) || jsonb_build_object(
   'state',q.state,'owned',coalesce(queue_private.tenant_role(b.id) in ('owner','operator'),false),
   'visited',exists(select from public.queue_tokens t where t.customer_id=auth.uid() and t.business_id=b.id),
   'active_visit',exists(select from public.queue_tokens t where t.customer_id=auth.uid() and t.business_id=b.id and t.ended_at is null),
   'services',coalesce((select jsonb_agg(to_jsonb(s) order by s.name) from public.services s where s.business_id=b.id and s.available),'[]'::jsonb)
 ) order by b.name,b.id),'[]'::jsonb) from public.businesses b join public.queues q on q.business_id=b.id
 join public.business_owners o on o.business_id=b.id
$$;

create or replace function public.queue_snapshot(shop uuid,history_page int default 0) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare q public.queues; owner_access boolean; result jsonb;
begin
 select * into q from public.queues where business_id=shop;
 if not found then raise exception 'Business queue not found'; end if;
 owner_access:=coalesce(queue_private.tenant_role(shop) in ('owner','operator'),false);
 with visible as (
   select id,number,service_name,minutes,status,arrival,started_at,skip_after,ended_at,customer_id=auth.uid() as mine
    from public.queue_tokens where business_id=shop and (owner_access or customer_id=auth.uid())
 ), past as (
   select * from visible where ended_at is not null order by ended_at desc,number desc
   limit 25 offset (greatest(0,history_page)::bigint*25)
 )
 select jsonb_build_object(
  'business',(select to_jsonb(b) from public.businesses b where b.id=shop),
  'queue',to_jsonb(q),'owner',owner_access,'manager',queue_private.tenant_role(shop)='owner','within_hours',queue_private.within_hours(q),'server_time',now(),
  'services',coalesce((select jsonb_agg(to_jsonb(s) order by s.name,s.id) from public.services s where s.business_id=shop and (owner_access or available)),'[]'::jsonb),
  'workload',coalesce((select jsonb_agg(jsonb_build_object('number',number,'minutes',minutes,'status',status,'started_at',started_at,'skip_after',skip_after) order by number)
    from public.queue_tokens where business_id=shop and status in ('waiting','called','serving')),'[]'::jsonb),
  'tokens',coalesce((select jsonb_agg(to_jsonb(v) order by number) from visible v where ended_at is null),'[]'::jsonb),
  'history',coalesce((select jsonb_agg(to_jsonb(p) order by ended_at desc,number desc) from past p),'[]'::jsonb),
  'history_count',(select count(*) from visible where ended_at is not null)
 ) into result;
 return result;
end $$;

create or replace function public.order_workspaces() returns jsonb language sql stable security definer set search_path='' as $$
 select coalesce(jsonb_agg(to_jsonb(s)||jsonb_build_object('manager',m.owner_id=auth.uid(),'name',b.name,'workflows',(
 select jsonb_object_agg(cat,(select jsonb_agg(st.label order by st.position) from queue_private.order_stages st
 where st.workflow_id=queue_private.order_workflow(s.business_id,cat))) from unnest(enum_range(null::queue_private.order_category)) cat
 )) order by b.name,b.id),'[]') from queue_private.order_settings s join public.businesses b on b.id=s.business_id
 join public.business_owners m on m.business_id=b.id where queue_private.tenant_role(b.id) in ('owner','operator')
$$;

alter function public.prepare_notification(uuid,uuid) set schema queue_private;
revoke all on function queue_private.prepare_notification(uuid,uuid) from public,anon,authenticated,service_role;
create function public.prepare_notification(job uuid,claim uuid) returns jsonb language plpgsql security definer set search_path='' as $$
declare disabled boolean;
begin
 select s.suspended into disabled from queue_private.notify_deliveries d join queue_private.subscriptions s using(business_id)
 where d.id=job and d.lease=claim for share of s;
 if disabled then
 update queue_private.notify_deliveries set status='suppressed',last_error='Business suspended' where id=job and lease=claim and status='claimed';
 return null;
 end if;
 return queue_private.prepare_notification(job,claim);
end $$;
revoke all on function public.prepare_notification(uuid,uuid) from public,anon,authenticated;
grant execute on function public.prepare_notification(uuid,uuid) to service_role;
-- Check the locked row's new state even when an open request overlapped suspension.
create function queue_private.check_queue_open() returns trigger language plpgsql set search_path='' as $$
begin
 if new.state='open' and exists(select from queue_private.subscriptions where business_id=new.business_id and suspended)
 then raise exception 'Business suspended';end if;
 return new;
end $$;
create trigger active_business_queue before update of state on public.queues for each row execute function queue_private.check_queue_open();
revoke all on function queue_private.check_queue_open() from public,anon,authenticated;
alter policy browse_services on public.services using(available);
create policy owner_service_catalog on public.services for select to authenticated using(exists(select from public.business_owners o where o.business_id=services.business_id and o.owner_id=auth.uid()));
commit;
