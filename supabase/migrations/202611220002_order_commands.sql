begin;
create function queue_private.phone_fingerprint(digits text) returns bytea
language sql stable strict set search_path='' as $$
 select sha256(convert_to(secret::text||digits,'UTF8')) from queue_private.identity_salt
$$;
-- Match the existing queue identity format. Order reads can authenticate a phone
-- without writing a new verification record on every dashboard refresh.
create function queue_private.verified_phone_fingerprint() returns bytea
language plpgsql stable security definer set search_path='' as $$
declare digits text;
begin
 select regexp_replace(phone,'^\+','') into digits from auth.users
 where id=auth.uid() and phone_confirmed_at is not null;
 if digits is null or digits !~ '^[1-9][0-9]{6,14}$' or not exists(
   select from jsonb_array_elements(coalesce(auth.jwt()->'amr','[]'::jsonb)) m where m->>'method'='otp'
 ) then raise exception 'Verify your phone with SMS OTP first'; end if;
 return queue_private.phone_fingerprint(digits);
end $$;
create or replace function queue_private.verified_identity() returns uuid language plpgsql security definer
set search_path='' as $$
declare identity_id uuid;
begin
 insert into queue_private.customer_verifications(fingerprint) values(queue_private.verified_phone_fingerprint())
 on conflict(fingerprint) do update set verified_at=now() returning id into identity_id;
 insert into public.notification_preferences(customer_id) values(auth.uid()) on conflict do nothing;
 return identity_id;
end $$;
create function queue_private.order_workflow(shop uuid,cat queue_private.order_category) returns uuid
language sql stable set search_path='' as $$
 select id from queue_private.order_workflows where category=cat and (business_id=shop or business_id is null)
 order by (business_id is not null) desc,version desc limit 1
$$;
create function public.register_order_business(shop_name text,area_name text,category_name text,request_key uuid) returns uuid
language plpgsql security definer set search_path='' as $$
declare shop uuid;
begin
 perform queue_private.verified_identity();
 select business_id into shop from public.business_owners where owner_id=auth.uid() and registration_key=request_key;
 if found then return shop; end if;
 insert into public.businesses(name,area,category) values(trim(shop_name),trim(area_name),null) returning id into shop;
 insert into public.business_owners values(shop,auth.uid(),request_key);
 update queue_private.order_settings set category=category_name::queue_private.order_category where business_id=shop;
 return shop;
end $$;
create function public.configure_order_business(shop uuid,category_name text,contact_info text,pickup_info text,zone text)
returns void language plpgsql security definer set search_path='' as $$
begin
 perform queue_private.require_owner(shop);
 if not exists(select from pg_timezone_names where name=zone) then raise exception 'Unknown business timezone'; end if;
 update queue_private.order_settings set category=category_name::queue_private.order_category,contact=trim(contact_info),
 pickup=trim(pickup_info),timezone=zone where business_id=shop;
end $$;
create function public.save_order_workflow(shop uuid,category_name text,labels text[]) returns uuid
language plpgsql security definer set search_path='' as $$
declare cat queue_private.order_category:=category_name; old_id uuid; new_id uuid; size integer:=cardinality(labels);
begin
 perform queue_private.require_owner(shop);
 perform 1 from queue_private.order_settings where business_id=shop for update;
 if size is null or size not between 3 and 20 or array_ndims(labels)<>1 or exists(
 select from unnest(labels) label where label is null or length(trim(label)) not between 1 and 64
 ) or (select count(distinct lower(trim(label))) from unnest(labels) label)<>size then raise exception 'Use 3–20 distinct, nonempty stage names'; end if;
 old_id:=queue_private.order_workflow(shop,cat);
 if (select array_agg(label order by position) from queue_private.order_stages where workflow_id=old_id)=labels then return old_id;end if;
 insert into queue_private.order_workflows(business_id,category,version)
 select shop,cat,coalesce(max(version),0)+1 from queue_private.order_workflows where business_id=shop and category=cat returning id into new_id;
 insert into queue_private.order_stages(workflow_id,position,label,kind)
 select new_id,pos,trim(label),case pos when size then 'complete' when size-1 then 'ready' else 'working' end from unnest(labels) with ordinality as s(label,pos);
 return new_id;
end $$;
create function queue_private.order_deadline(d date,t time,zone text) returns timestamptz language plpgsql stable set search_path='' as $$
begin
 if d is null or not isfinite(d) or d not between date '1900-01-01' and date '9999-12-31' or t=time '24:00' then raise exception 'Invalid expected completion date or time';end if;
 return (case when t is null then (d+1)::timestamp else d+t end) at time zone zone;
end $$;
create function queue_private.order_retry(shop uuid,key uuid,digest bytea) returns uuid language plpgsql set search_path='' as $$
declare r queue_private.order_requests;
begin
 if key is null then raise exception 'Missing request key';end if;
 perform pg_advisory_xact_lock(hashtextextended(shop::text||key::text,0));
 select * into r from queue_private.order_requests where business_id=shop and request_key=key;
 if found and digest<>r.fingerprint then raise exception 'Request key already used for another change';end if;
 return r.order_id;
end $$;
create function queue_private.emit_order_event(o queue_private.service_orders,kind text,key integer) returns void language sql set search_path='' as $$
 insert into queue_private.order_notification_outbox(order_id,event_type,event_key,payload)
 values(o.id,kind,key,jsonb_build_object('business_id',o.business_id,'order_no',o.order_no,'stage',o.stage,'expected_date',o.promised_date,
 'expected_time',o.promised_time,'timezone',o.timezone,'completed_at',o.completed_at))
 on conflict(order_id,event_type,event_key) do nothing
$$;
create function queue_private.record_promise(o queue_private.service_orders) returns void language sql set search_path='' as $$
 insert into queue_private.order_promises(order_id,revision,promised_date,promised_time,due_at)
 values(o.id,o.promise_revision,o.promised_date,o.promised_time,o.due_at)
$$;
create function public.create_service_order(shop uuid,request_key uuid,details jsonb) returns uuid
language plpgsql security definer set search_path='' as $$
declare o queue_private.service_orders; settings queue_private.order_settings; prior uuid; item jsonb;
 digest bytea:=sha256(convert_to(jsonb_build_array('create',details)::text,'UTF8'));
 phone text:=trim(details->>'phone'); d date:=(details->>'date')::date; t time:=nullif(details->>'time','')::time;
begin
 perform queue_private.require_owner(shop);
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
create function public.change_service_order(shop uuid,order_id uuid,request_key uuid,expected_revision integer,action text,details jsonb)
returns uuid language plpgsql security definer set search_path='' as $$
declare o queue_private.service_orders; current_kind text; target queue_private.order_stages; prior uuid; old_due timestamptz;
 digest bytea:=sha256(convert_to(jsonb_build_array(order_id,expected_revision,action,details)::text,'UTF8'));
begin
 perform queue_private.require_owner(shop);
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
-- Safe for overlapping workers. Every promise can produce at most one delay event.
create function queue_private.enqueue_due_order_delays() returns integer language plpgsql set search_path='' as $$
declare o queue_private.service_orders; n integer:=0;
begin
 for o in select s.* from queue_private.service_orders s join queue_private.order_stages st on (st.workflow_id,st.position)=(s.workflow_id,s.stage)
 where s.due_at<=now() and st.kind='working' and not exists(select from queue_private.order_notification_outbox e where e.order_id=s.id and e.event_type='order_delayed' and e.event_key=s.promise_revision)
 order by s.due_at limit 500 for update of s skip locked loop
 perform queue_private.emit_order_event(o,'order_delayed',o.promise_revision);n:=n+1;
 end loop;return n;
end $$;
do $$ begin
 if exists(select from pg_extension where extname='pg_cron') then
 perform cron.schedule('queueless-overdue-orders','* * * * *','select queue_private.enqueue_due_order_delays()');
 end if;
end $$;
revoke all on all functions in schema queue_private from public,anon,authenticated;
do $$ declare f regprocedure;begin
 for f in select oid::regprocedure from pg_proc where pronamespace='public'::regnamespace and proname in
 ('register_order_business','configure_order_business','save_order_workflow','create_service_order','change_service_order') loop
 execute format('revoke all on function %s from public,anon,authenticated',f);
 execute format('grant execute on function %s to authenticated',f);end loop;
end $$;
commit;
