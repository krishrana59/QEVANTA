begin;

-- Membership persists through suspension. Operational roles only exist for active tenants.
create or replace function queue_private.tenant_role(shop uuid) returns text
language sql stable set search_path='' as $$
 select case when o.owner_id=auth.uid() then 'owner' when p.seats>0 then st.role end
 from queue_private.subscriptions s join queue_private.plans p on p.code=s.plan
 left join public.business_owners o using(business_id)
 left join queue_private.staff st on st.business_id=s.business_id and st.user_id=auth.uid()
 where s.business_id=shop and not s.suspended
$$;

create or replace function queue_private.require_access(shop uuid,roles text[]) returns void
language plpgsql stable set search_path='' as $$
begin
 if not coalesce(queue_private.tenant_role(shop)=any(roles),false) then
   if exists(select from public.business_owners o join queue_private.subscriptions s using(business_id)
             where o.business_id=shop and o.owner_id=auth.uid() and s.suspended) then
     raise exception 'Workspace access denied: business suspended' using errcode='42501';
   end if;
   raise exception 'Business owner access or authorized staff role required' using errcode='42501';
 end if;
end $$;

-- RLS invokes this bound function without granting clients access to the private schema.
create function queue_private.active_owner(shop uuid) returns boolean
language sql stable security definer set search_path='' as $$
 select coalesce(queue_private.tenant_role(shop)='owner',false)
$$;
revoke all on function queue_private.active_owner(uuid) from public,anon,authenticated;
grant execute on function queue_private.active_owner(uuid) to authenticated;

alter policy own_memberships on public.business_owners using
 (owner_id=(select auth.uid()) and queue_private.active_owner(business_id));
alter policy authorized_tokens on public.queue_tokens using
 (customer_id=(select auth.uid()) or queue_private.active_owner(business_id));
alter policy owner_events on public.queue_events using (queue_private.active_owner(business_id));
alter policy owner_service_catalog on public.services using (queue_private.active_owner(business_id));

-- The selector may show an owner's own suspended shop and its public name.
-- tenant_summary, queue_snapshot and order_workspaces still require an active role for private data.
create or replace function public.tenant_workspaces() returns jsonb
language sql stable security definer set search_path='' as $$
 select coalesce(jsonb_agg(to_jsonb(w) order by w.suspended,w.name,w.id),'[]')
 from (
   select b.id,b.name,'owner'::text as role,s.suspended from public.business_owners o
   join public.businesses b on b.id=o.business_id join queue_private.subscriptions s using(business_id)
   where o.owner_id=auth.uid()
   union all
   select b.id,b.name,st.role,false from queue_private.staff st join public.businesses b on b.id=st.business_id
   where st.user_id=auth.uid() and queue_private.tenant_role(b.id)=st.role
 ) w
$$;

create function queue_private.order_module(shop uuid, allow_history boolean) returns boolean
language sql stable set search_path='' as $$
 select exists(select from public.businesses b where b.id=shop and
   (not queue_private.queue_category(b.category) or (allow_history and exists
     (select from queue_private.service_orders o where o.business_id=shop))))
$$;
create function queue_private.require_order_module(shop uuid, allow_history boolean) returns void
language plpgsql stable set search_path='' as $$
begin
 if not queue_private.order_module(shop,allow_history) then
   raise exception 'Order module unavailable for this business' using errcode='42501';
 end if;
end $$;
revoke all on function queue_private.order_module(uuid,boolean),queue_private.require_order_module(uuid,boolean)
 from public,anon,authenticated;

create or replace function public.order_workspaces() returns jsonb language sql stable security definer set search_path='' as $$
 select coalesce(jsonb_agg(to_jsonb(s)||jsonb_build_object('can_create',queue_private.order_module(b.id,false),'manager',m.owner_id=auth.uid(),'name',b.name,'workflows',(
 select jsonb_object_agg(cat,(select jsonb_agg(st.label order by st.position) from queue_private.order_stages st
 where st.workflow_id=queue_private.order_workflow(s.business_id,cat))) from unnest(enum_range(null::queue_private.order_category)) cat
 )) order by b.name,b.id),'[]') from queue_private.order_settings s join public.businesses b on b.id=s.business_id
 join public.business_owners m on m.business_id=b.id where queue_private.tenant_role(b.id) in ('owner','operator') and queue_private.order_module(b.id,true)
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

create or replace function public.configure_order_business(shop uuid,category_name text,contact_info text,pickup_info text,zone text)
returns void language plpgsql security definer set search_path='' as $$
begin
 perform queue_private.require_owner(shop);
 perform queue_private.require_order_module(shop,false);
 if not exists(select from pg_timezone_names where name=zone) then raise exception 'Unknown business timezone'; end if;
 update queue_private.order_settings set category=category_name::queue_private.order_category,contact=trim(contact_info),
 pickup=trim(pickup_info),timezone=zone where business_id=shop;
end $$;

create or replace function public.save_order_workflow(shop uuid,category_name text,labels text[]) returns uuid
language plpgsql security definer set search_path='' as $$
declare cat queue_private.order_category:=category_name; old_id uuid; new_id uuid; size integer:=cardinality(labels);
begin
 perform queue_private.require_owner(shop);
 perform queue_private.require_order_module(shop,false);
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

create or replace function public.save_upi_qr(shop uuid, image_data text) returns void
language plpgsql security definer set search_path='' as $$
declare img bytea;
begin
 perform queue_private.require_owner(shop);
 perform queue_private.require_order_module(shop,true);
 if image_data is null or length(image_data)>700000 then raise exception 'Choose a PNG under 512 KiB'; end if;
 img:=decode(image_data,'base64');
 if length(img) not between 45 and 524288 or substring(img from 1 for 16)<>decode('89504e470d0a1a0a0000000d49484452','hex')
 or right(encode(substring(img from length(img)-11),'hex'),24)<>'0000000049454e44ae426082'
 then raise exception 'Invalid QR image'; end if;
 insert into queue_private.upi_settings values(shop,img)
 on conflict(business_id) do update set png=excluded.png;
end $$;

create or replace function public.upi_dashboard(shop uuid) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare zone text;
begin
 perform queue_private.require_owner(shop);
 perform queue_private.require_order_module(shop,true);
 select timezone into strict zone from queue_private.order_settings where business_id=shop;
 return (with collections as (
 select advance_paise amount,created_at at time zone zone as local_time from queue_private.service_orders where business_id=shop
 union all select amount,verified_at at time zone zone from queue_private.upi_payments where business_id=shop and status='confirmed')
 select jsonb_build_object('qr',(select replace(encode(png,'base64'),chr(10),'') from queue_private.upi_settings where business_id=shop),
 'today',coalesce(sum(amount) filter(where local_time::date=(now() at time zone zone)::date),0),
 'month',coalesce(sum(amount) filter(where date_trunc('month',local_time)=date_trunc('month',now() at time zone zone)),0),
 'total',coalesce(sum(amount),0),'pending',coalesce((select jsonb_agg(jsonb_build_object('id',p.id,'order_no',o.order_no,
 'name',o.customer_name,'amount',p.amount,'reference',p.reference) order by p.submitted_at)
 from queue_private.upi_payments p join queue_private.service_orders o on o.id=p.order_id where p.business_id=shop and p.status='pending'),'[]')) from collections);
end $$;

create or replace function public.list_service_orders(shop uuid,search_text text,bucket text,stage_name text,due_date date,page integer)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare fp bytea; result jsonb;
begin
 if shop is null then
  fp:=queue_private.order_customer_fingerprint();
 else perform queue_private.require_access(shop,array['owner','operator']);
 perform queue_private.require_order_module(shop,true);end if;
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

create or replace function public.configure_queue(shop uuid,max_capacity integer,provider_count integer,grace integer,
 opens_at time,closes_at time,zone text) returns void language plpgsql security definer set search_path='' as $$
begin
  perform queue_private.require_owner(shop);
  perform 1 from public.queues where business_id=shop for update;
  if not found then raise exception 'Queue module unavailable for this business' using errcode='42501'; end if;
  if not exists(select from pg_timezone_names where name=zone) then raise exception 'Unknown timezone'; end if;
  if max_capacity<(select count(*) from public.queue_tokens where business_id=shop and status in ('waiting','called','serving'))
   or provider_count<(select count(*) from public.queue_tokens where business_id=shop and status in ('called','serving'))
  then raise exception 'Finish active visits before reducing capacity below current use'; end if;
  update public.queues set capacity=max_capacity,providers=provider_count,grace_minutes=grace,opens=opens_at,closes=closes_at,timezone=zone where business_id=shop;
  perform queue_private.changed(shop,'configured');
end $$;

create or replace function public.save_queue_service(shop uuid,service uuid,label text,duration integer,rupees integer,enabled boolean)
returns uuid language plpgsql security definer set search_path='' as $$
begin
  perform queue_private.require_owner(shop);
  perform 1 from public.queues where business_id=shop for update;
  if not found then raise exception 'Queue module unavailable for this business' using errcode='42501'; end if;
  if service is null then
    insert into public.services(business_id,name,minutes,price,available) values(shop,trim(label),duration,rupees,enabled) returning id into service;
  else
    update public.services set name=trim(label),minutes=duration,price=rupees,available=enabled where id=service and business_id=shop;
    if not found then raise exception 'Unknown service'; end if;
  end if;
  if exists(select from public.queues where business_id=shop) then perform queue_private.changed(shop,'services_changed');end if;
  return service;
end $$;

commit;
