begin;
set local lock_timeout='5s';

create function queue_private.crm_phone(value text) returns text
language sql immutable set search_path='' as $$
 select case when n ~ '^\+[1-9][0-9]{6,14}$' then n
  when n ~ '^[6-9][0-9]{9}$' then '+91'||n
  when n ~ '^91[6-9][0-9]{9}$' then '+'||n end
 from (select regexp_replace(trim(value),'[[:space:]().-]','','g') n) p
$$;
create function queue_private.crm_name(value text) returns text
language sql immutable set search_path='' as $$
 select regexp_replace(lower(trim(value)), '[[:space:]]+', ' ', 'g')
$$;
create table queue_private.crm_customers (
 id uuid primary key default gen_random_uuid(),
 business_id uuid not null references public.businesses,
 name text not null check(length(trim(name)) between 1 and 100),
 phone text not null check(phone ~ '^\+[1-9][0-9]{6,14}$'),
 email text not null default '' check(length(email)<=254),
 notes text not null default '' check(length(notes)<=4000),
 revision int not null default 1,
 created_at timestamptz not null default now(),
 updated_at timestamptz not null default now(),
 archived_at timestamptz,
 unique (business_id,id)
);
create unique index crm_distinct_contact on queue_private.crm_customers(business_id,phone,queue_private.crm_name(name));
create index crm_recent_contacts on queue_private.crm_customers(business_id,created_at desc,id);

alter table queue_private.service_orders add column crm_customer_id uuid,
 add column crm_managed boolean not null default false,
 add foreign key(business_id,crm_customer_id) references queue_private.crm_customers(business_id,id);
create index crm_order_history on queue_private.service_orders(business_id,crm_customer_id,created_at desc) where crm_customer_id is not null;
create index crm_unlinked_orders on queue_private.service_orders(business_id,created_at desc) where crm_customer_id is null;
create table queue_private.crm_queue_links (
 business_id uuid not null, token_id uuid primary key, customer_id uuid not null,
 foreign key(business_id,token_id) references public.queue_tokens(business_id,id),
 foreign key(business_id,customer_id) references queue_private.crm_customers(business_id,id)
);
create index crm_linked_visits on queue_private.crm_queue_links(business_id,customer_id,token_id);

create table queue_private.crm_measurements (
 id uuid primary key default gen_random_uuid(), business_id uuid not null, customer_id uuid not null,
 version int not null default 1,
 unique(business_id,id),
 foreign key(business_id,customer_id) references queue_private.crm_customers(business_id,id)
);
create index crm_customer_measurements on queue_private.crm_measurements(business_id,customer_id);
create table queue_private.crm_measurement_versions (
 business_id uuid not null, profile_id uuid not null, version int not null,
 label text not null, unit text not null check(unit in ('cm','in')),
 fields jsonb not null, notes text not null, recorded_by uuid not null references auth.users,
 updated_at timestamptz not null default clock_timestamp(),
 primary key(business_id,profile_id,version),
 foreign key(business_id,profile_id) references queue_private.crm_measurements(business_id,id)
);
create table queue_private.crm_order_measurements (
 business_id uuid not null, order_id uuid not null, profile_id uuid not null, version int not null,
 position smallint not null default 1 check(position between 1 and 30),
 primary key(order_id,position),
 unique(order_id,profile_id),
 foreign key(order_id,business_id) references queue_private.service_orders(id,business_id),
 foreign key(business_id,profile_id,version) references queue_private.crm_measurement_versions
);
do $$ declare t text; begin
 foreach t in array array['crm_customers','crm_queue_links','crm_measurements','crm_measurement_versions','crm_order_measurements'] loop
  execute format('alter table queue_private.%I enable row level security',t);
  execute format('revoke all on table queue_private.%I from public,anon,authenticated,service_role',t);
 end loop;
end $$;

create function queue_private.crm_lock_phone(shop uuid, number text) returns void
language sql set search_path='' as $$
 select pg_advisory_xact_lock(hashtextextended(shop::text||number,842107))
$$;

create function public.crm_save_customer(shop uuid,target uuid,expected int,details jsonb) returns uuid
language plpgsql security definer set search_path='' as $$
declare c queue_private.crm_customers; display_name text:=trim(details->>'name');
 number text:=queue_private.crm_phone(details->>'phone'); mail text:=trim(coalesce(details->>'email',''));
 memo text:=trim(coalesce(details->>'notes','')); sharing boolean:=details->'shared_phone'='true'::jsonb;
begin
 perform queue_private.require_owner(shop);
 if number is null or display_name is null or length(display_name) not between 1 and 100 or length(memo)>4000
  or length(mail)>254 or (mail<>'' and mail !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$')
 then raise exception 'Check the customer name, phone, email and notes'; end if;
 perform queue_private.crm_lock_phone(shop,number);
 if target is not null then
   select * into c from queue_private.crm_customers where business_id=shop and id=target for update;
   if not found or c.archived_at is not null or expected is distinct from c.revision then
    raise exception 'Customer changed or is unavailable. Refresh and try again';
   end if;
 end if;
 if exists(select from queue_private.crm_customers x where x.business_id=shop and x.phone=number
    and x.id is distinct from target and queue_private.crm_name(x.name)=queue_private.crm_name(display_name))
 then raise exception 'This name and phone already have a customer profile. Open or restore that profile';end if;
 if (target is null or c.phone<>number) and not coalesce(sharing,false)
  and exists(select from queue_private.crm_customers x where x.business_id=shop and x.phone=number and x.id is distinct from target)
 then raise exception 'That number is already used. Confirm it is shared before saving a separate customer';end if;
 if target is null then
   insert into queue_private.crm_customers(business_id,name,phone,email,notes)
   values(shop,display_name,number,mail,memo) returning id into target;
 else
   update queue_private.crm_customers set name=display_name,phone=number,email=mail,notes=memo,
    revision=revision+1,updated_at=clock_timestamp() where business_id=shop and id=target;
 end if;
 if details ? 'history' then
  if c.id is not null then raise exception 'Link previous records separately';end if;
  perform public.crm_link_history(shop,target,details#>>'{history,kind}',(details#>>'{history,id}')::uuid);
 end if;
 return target;
end $$;

create function public.crm_archive_customer(shop uuid,target uuid,expected int,archive boolean) returns void
language plpgsql security definer set search_path='' as $$
begin
 perform queue_private.require_owner(shop);
 if archive is null then raise exception 'Choose whether to archive this customer'; end if;
 update queue_private.crm_customers set archived_at=case when archive then now() end,
  updated_at=clock_timestamp(),revision=revision+1
  where business_id=shop and id=target and revision=expected and (archived_at is null)=archive;
 if not found then raise exception 'Customer changed or is unavailable. Refresh and try again';end if;
end $$;

create function public.crm_save_measurement(shop uuid,target uuid,profile uuid,expected int,details jsonb) returns uuid
language plpgsql security definer set search_path='' as $$
declare ver int; label text:=trim(details->>'label'); unit text:=details->>'unit';
 fields jsonb:=details->'fields'; memo text:=trim(coalesce(details->>'notes',''));
begin
 perform queue_private.require_owner(shop);
 if queue_private.is_boutique_category(shop) is not true then raise exception 'Measurements require a tailoring business' using errcode='42501';end if;
 perform 1 from queue_private.crm_customers where business_id=shop and id=target and archived_at is null for update;
 if not found then raise exception 'Customer unavailable';end if;
 if label is null or length(label) not between 1 and 100 or unit is null or unit not in ('in','cm')
  or length(memo)>2000 or jsonb_typeof(fields) is distinct from 'object' then raise exception 'Check the measurement profile';end if;
 if (select count(*) from jsonb_each(fields)) not between 1 and 40 or exists(
  select from jsonb_each(fields) f where length(trim(f.key)) not between 1 and 60
   or case when jsonb_typeof(f.value)='number' then (f.value::text)::numeric not between 0.01 and 1000 else true end
 ) then raise exception 'Enter 1 to 40 measurement fields with values between 0.01 and 1,000';end if;
 if profile is null then
  insert into queue_private.crm_measurements(business_id,customer_id) values(shop,target) returning id,version into profile,ver;
 else
  update queue_private.crm_measurements m set version=m.version+1
   where m.business_id=shop and m.id=profile and m.customer_id=target and m.version=expected returning m.version into ver;
  if not found then raise exception 'Measurement profile changed. Refresh and try again';end if;
 end if;
 insert into queue_private.crm_measurement_versions(business_id,profile_id,version,label,unit,fields,notes,recorded_by)
 values(shop,profile,ver,label,unit,fields,memo,auth.uid());
 return profile;
end $$;

create function queue_private.is_boutique_category(shop uuid) returns boolean
language sql stable set search_path='' as $$
 select exists(select from public.businesses b left join queue_private.order_settings s on s.business_id=b.id
  where b.id=shop and queue_private.shop_category(b.category,s.category::text)='Boutique & Tailoring')
$$;

create function public.crm_link_history(shop uuid,target uuid,kind text,activity uuid) returns void
language plpgsql security definer set search_path='' as $$
declare c queue_private.crm_customers; fingerprint bytea;
begin
 perform queue_private.require_owner(shop);
 select * into c from queue_private.crm_customers where business_id=shop and id=target and archived_at is null for update;
 if not found then raise exception 'Customer unavailable';end if;
 fingerprint:=queue_private.phone_fingerprint(substring(c.phone from 2));
 if kind='order' then
  update queue_private.service_orders o set crm_customer_id=target
   where o.business_id=shop and o.id=activity and o.crm_customer_id is null
   and o.customer_fingerprint=fingerprint and o.customer_phone=c.phone
   and queue_private.crm_name(o.customer_name)=queue_private.crm_name(c.name);
 elsif kind='queue' then
  insert into queue_private.crm_queue_links(business_id,token_id,customer_id)
   select shop,t.id,target from public.queue_tokens t where t.business_id=shop and t.id=activity
    and t.contact_fingerprint=fingerprint and queue_private.crm_name(t.customer_name)=queue_private.crm_name(c.name)
    on conflict(token_id) do nothing;
 else raise exception 'Choose order or queue history';end if;
 if not found then raise exception 'Activity is already linked or the recorded name and number do not match';end if;
end $$;

create function public.crm_find_customers(shop uuid,number text) returns jsonb
language plpgsql stable security definer set search_path='' as $$
begin
 perform queue_private.require_owner(shop);
 return (select coalesce(jsonb_agg(to_jsonb(c) order by c.archived,c.name,c.id),'[]') from (
  select id,name,phone,archived_at is not null as archived from queue_private.crm_customers
  where business_id=shop and phone=queue_private.crm_phone(number) order by archived_at nulls first,name,id limit 25
 ) c);
end $$;

create function public.crm_read(shop uuid,view_name text,target uuid default null,search_term text default '',
 bucket text default 'active',page_no int default 0,order_by text default 'recent') returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare c queue_private.crm_customers; fp bytea; term text:=lower(trim(coalesce(search_term,''))); result jsonb; today timestamptz:=now();
begin
 perform queue_private.require_owner(shop);
 if length(term)>120 or page_no is null or page_no not between 0 and 100000
  or bucket is null or (view_name='history' and bucket not in ('active','orders','visits'))
  or (view_name<>'history' and bucket not in ('active','archived','new','returning'))
  or order_by is null or order_by not in ('recent','name','newest') then raise exception 'Invalid customer filters';end if;
 if view_name='directory' then
  with contacts as materialized (
   select x.id,x.name,x.phone,x.email,x.archived_at,x.created_at,
     coalesce(a.first_at,x.created_at) first_at,coalesce(a.last_at,x.created_at) latest_at, a.visits,
     a.queue_visits, a.last_visit_at
   from queue_private.crm_customers x
   cross join lateral (select min(at) first_at,max(at) last_at,count(*) visits,
     count(*) filter(where is_visit) queue_visits,max(at) filter(where is_visit) last_visit_at from (
    select o.created_at at,false is_visit from queue_private.service_orders o where o.business_id=shop and o.crm_customer_id=x.id
    union all select t.created_at,true from queue_private.crm_queue_links l join public.queue_tokens t
      on t.business_id=l.business_id and t.id=l.token_id where l.business_id=shop and l.customer_id=x.id
   ) events) a where x.business_id=shop
  ), matches as materialized (
   select * from contacts contact where (bucket='archived')=(contact.archived_at is not null)
   and (bucket<>'new' or contact.first_at>=today-interval '30 days') and (bucket<>'returning' or contact.visits>1)
   and (term='' or strpos(lower(contact.name),term)>0 or strpos(contact.phone,term)>0
     or contact.phone=queue_private.crm_phone(term) or strpos(lower(contact.email),term)>0)
  ), visible as (
   select *,case when order_by='name' then lower(name) end name_key,
     case when order_by='newest' then created_at else latest_at end time_key
   from matches order by name_key,time_key desc,id limit 25 offset page_no*25
  )
  select jsonb_build_object('total',(select count(*) from matches),
   'rows',coalesce((select jsonb_agg((to_jsonb(v)-'name_key'-'time_key') || to_jsonb(a) order by name_key,time_key desc,id)
   from visible v cross join lateral (
    select count(*) total_orders, max(o.created_at) last_order_at,
     coalesce(sum(queue_private.upi_balance(o)),0) outstanding_paise
    from queue_private.service_orders o where o.business_id=shop and o.crm_customer_id=v.id
   ) a),'[]'),
   'metrics',(select jsonb_build_object('total',count(*),'new',count(*) filter(where first_at>=today-interval '30 days'),
    'returning',count(*) filter(where visits>1)) from contacts where archived_at is null))
  into result;
  return result;
 elsif view_name='history' then
  with history as materialized (
   select 'order' kind,o.id,o.customer_name name,o.customer_phone phone,o.order_no number,o.created_at at
   from queue_private.service_orders o where bucket<>'visits' and o.business_id=shop and o.crm_customer_id is null
   union all
   select 'queue',t.id,t.customer_name,null,t.number,t.created_at from public.queue_tokens t
   where bucket<>'orders' and t.business_id=shop and nullif(trim(t.customer_name),'') is not null
   and not exists(select from queue_private.crm_queue_links l where l.business_id=shop and l.token_id=t.id)
  ), matches as materialized (
   select * from history where term='' or strpos(lower(name),term)>0 or strpos(phone,term)>0 or strpos(number::text,term)>0
  ), visible as (select * from matches order by at desc,id limit 25 offset page_no*25)
  select jsonb_build_object('total',(select count(*) from matches),
   'rows',coalesce((select jsonb_agg(to_jsonb(v) order by at desc,id) from visible v),'[]')) into result;
  return result;
 elsif view_name in ('snapshot','snapshots') then
  select coalesce(jsonb_agg(to_jsonb(v)-'recorded_by'-'business_id' order by m.position),'[]') into result
   from queue_private.crm_order_measurements m
   join queue_private.crm_measurement_versions v using(business_id,profile_id,version)
   where m.business_id=shop and m.order_id=target;
  if view_name='snapshot' then return result->0;end if;
  return result;
 elsif view_name<>'profile' then raise exception 'Unknown customer view';end if;
 select * into c from queue_private.crm_customers where business_id=shop and id=target;
 if not found then raise exception 'Customer unavailable' using errcode='42501';end if;
 fp:=queue_private.phone_fingerprint(substring(c.phone from 2));
 with orders as materialized (
  select o.id,o.order_no,o.created_at,o.description,o.status,o.kind,o.overdue,o.estimate_paise,o.balance_paise
   from queue_private.order_overview o join queue_private.service_orders source on source.id=o.id
   where o.business_id=shop and source.crm_customer_id=target
 ), visits as materialized (
  select t.id,t.number,t.created_at,t.service_name,t.status from queue_private.crm_queue_links l
  join public.queue_tokens t on t.id=l.token_id and t.business_id=l.business_id
  where l.business_id=shop and l.customer_id=target
 ), matches as (
  select 'order' kind,o.id,o.order_no number,o.created_at at from queue_private.service_orders o
   where o.business_id=shop and o.crm_customer_id is null and o.customer_fingerprint=fp and o.customer_phone=c.phone
    and queue_private.crm_name(o.customer_name)=queue_private.crm_name(c.name)
  union all select 'queue',t.id,t.number,t.created_at from public.queue_tokens t
   where t.business_id=shop and t.contact_fingerprint=fp and queue_private.crm_name(t.customer_name)=queue_private.crm_name(c.name)
   and not exists(select from queue_private.crm_queue_links l where l.business_id=shop and l.token_id=t.id)
 )
 select jsonb_build_object('contact',to_jsonb(c)-'business_id',
  'totals',(select jsonb_build_object('orders',count(*),'value',coalesce(sum(estimate_paise),0),
   'received',coalesce(sum(estimate_paise-balance_paise),0),'outstanding',coalesce(sum(balance_paise),0)) from orders),
  'first_at',(select min(at) from (select created_at at from orders union all select created_at from visits) events),
  'latest_at',(select max(at) from (select created_at at from orders union all select created_at from visits) events),
  'queue_count',(select count(*) from visits),
  'orders',coalesce((select jsonb_agg(to_jsonb(x) order by x.created_at desc,x.id)
   from (select * from orders order by created_at desc,id limit 25) x),'[]'),
  'visits',coalesce((select jsonb_agg(to_jsonb(x) order by x.created_at desc,x.id)
   from (select * from visits order by created_at desc,id limit 25) x),'[]'),
  'unlinked',coalesce((select jsonb_agg(to_jsonb(x) order by x.at desc,x.id)
   from (select * from matches order by at desc,id limit 20) x),'[]'),
  'measurements',coalesce((select jsonb_agg(to_jsonb(x) order by x.updated_at desc,x.id) from (
   select m.id,v.version,v.label,v.unit,v.fields,v.notes,v.updated_at,
    (select jsonb_agg(to_jsonb(h)-'business_id'-'profile_id'-'recorded_by' order by h.version desc)
      from (select * from queue_private.crm_measurement_versions q where q.business_id=shop and q.profile_id=m.id
        order by version desc limit 25) h) history
   from queue_private.crm_measurements m join queue_private.crm_measurement_versions v using(business_id,version)
   where m.business_id=shop and m.customer_id=target and v.profile_id=m.id and queue_private.is_boutique_category(shop)
  ) x),'[]'),
  'consent',case when exists(select from queue_private.notify_stops s where s.fingerprint=fp)
    or exists(select from queue_private.notify_consent_history h where h.fingerprint=fp and h.channel='whatsapp' and h.evidence='Signed provider STOP')
    or exists(select from queue_private.whatsapp_pilot_recipients r where r.business_id=shop and r.fingerprint=fp and r.revoked_at is not null)
    or not coalesce((select h.enabled from queue_private.notify_consent_history h where h.business_id=shop and h.fingerprint=fp
      and h.channel='whatsapp' order by h.recorded_at desc,h.id desc limit 1),true)
   then 'opted_out'
   else coalesce((select g.scope from queue_private.order_whatsapp_consent g join queue_private.service_orders o on o.id=g.order_id and o.business_id=g.business_id
    where g.business_id=shop and o.crm_customer_id=target and o.customer_phone=c.phone
    and not exists(select from queue_private.notify_consent_history h where h.business_id=shop and h.fingerprint=fp
     and h.channel='whatsapp' and not h.enabled and h.recorded_at>=g.consented_at)
    order by (g.scope='order_and_future') desc,g.consented_at desc limit 1),'not_recorded') end
 ) into result;
 return result;
end $$;

create function queue_private.crm_order_customer(shop uuid, details jsonb, number text) returns uuid
language plpgsql set search_path='' as $$
declare mode text:=details#>>'{crm,mode}'; target uuid; c queue_private.crm_customers;
begin
 perform queue_private.require_owner(shop);
 if mode='unlinked' then return null;end if;
 perform queue_private.crm_lock_phone(shop,number);
 if mode='existing' then
  target:=(details#>>'{crm,customer}')::uuid;
  select * into c from queue_private.crm_customers where business_id=shop and id=target and archived_at is null for update;
  if not found or c.phone<>number or queue_private.crm_name(c.name)<>queue_private.crm_name(details->>'name')
   then raise exception 'Confirm the existing customer again. The name or phone no longer matches';end if;
  return c.id;
 elsif mode='new' then
  return public.crm_save_customer(shop,null,null,jsonb_build_object('name',details->>'name','phone',number,
   'shared_phone',coalesce(details#>'{crm,shared_phone}','false'::jsonb)));
 end if;
 raise exception 'Choose how to record the customer';
end $$;

revoke all on function queue_private.crm_phone(text),queue_private.crm_name(text),queue_private.crm_lock_phone(uuid,text),
 queue_private.is_boutique_category(uuid),queue_private.crm_order_customer(uuid,jsonb,text),
 public.crm_save_customer(uuid,uuid,int,jsonb),public.crm_archive_customer(uuid,uuid,int,boolean),
 public.crm_save_measurement(uuid,uuid,uuid,int,jsonb),public.crm_link_history(uuid,uuid,text,uuid),
 public.crm_find_customers(uuid,text),public.crm_read(uuid,text,uuid,text,text,int,text)
 from public,anon,authenticated,service_role;
grant execute on function public.crm_save_customer(uuid,uuid,int,jsonb),public.crm_archive_customer(uuid,uuid,int,boolean),
 public.crm_save_measurement(uuid,uuid,uuid,int,jsonb),public.crm_link_history(uuid,uuid,text,uuid),
 public.crm_find_customers(uuid,text),public.crm_read(uuid,text,uuid,text,text,int,text) to authenticated;


create or replace function queue_private.future_whatsapp_consent(o queue_private.service_orders)
returns queue_private.order_whatsapp_consent language sql stable set search_path='' as $$
 select g from queue_private.order_whatsapp_consent g
 join queue_private.service_orders prior on prior.id=g.order_id and prior.business_id=g.business_id
 where g.business_id=o.business_id and g.scope='order_and_future'
 and prior.customer_fingerprint=o.customer_fingerprint and prior.customer_phone=o.customer_phone
 and case when o.crm_managed then o.crm_customer_id is not null and prior.crm_customer_id=o.crm_customer_id
   else not prior.crm_managed end
 and not exists(select from queue_private.notify_consent_history h where h.business_id=o.business_id
   and h.fingerprint=o.customer_fingerprint and h.channel='whatsapp' and not h.enabled and h.recorded_at>=g.consented_at)
 and coalesce((select h.enabled from queue_private.notify_consent_history h where h.business_id=o.business_id
   and h.fingerprint=o.customer_fingerprint and h.channel='whatsapp' order by h.recorded_at desc,h.id desc limit 1),true)
 and not exists(select from queue_private.notify_stops s where s.fingerprint=o.customer_fingerprint)
 and not exists(select from queue_private.notify_consent_history h where h.fingerprint=o.customer_fingerprint
   and h.channel='whatsapp' and h.evidence='Signed provider STOP')
 order by g.consented_at desc,g.order_id limit 1
$$;

create or replace function public.create_service_order(shop uuid,request_key uuid,details jsonb) returns uuid
language plpgsql security definer set search_path='' as $$
declare o queue_private.service_orders; settings queue_private.order_settings; prior uuid; item jsonb; customer uuid;
 selected jsonb:=details#>'{crm,measurements}'; position int:=0;
 snapshot jsonb:=details#>'{crm,measurement}'; draft jsonb:=details#>'{crm,measurement_draft}'; managed boolean:=details ? 'crm';
 digest bytea:=sha256(convert_to(jsonb_build_array('create',details)::text,'UTF8'));
 phone text:=trim(details->>'phone'); d date:=(details->>'date')::date; t time:=nullif(details->>'time','')::time;
begin
 perform queue_private.require_access(shop,array['owner','operator']);
 perform queue_private.require_order_module(shop,false);
 prior:=queue_private.order_retry(shop,request_key,digest);if prior is not null then return prior;end if;
 select * into strict settings from queue_private.order_settings where business_id=shop;
 if managed then phone:=queue_private.crm_phone(phone);end if;
 if phone is null or phone !~ '^\+[1-9][0-9]{6,14}$' then raise exception 'Enter a phone number with country code';end if;
 if jsonb_typeof(coalesce(details->'items','[]'))<>'array' or jsonb_array_length(coalesce(details->'items','[]'))>30 then raise exception 'Use up to 30 item details';end if;
 if managed then customer:=queue_private.crm_order_customer(shop,details,phone);end if;
 insert into queue_private.service_orders(business_id,customer_name,customer_phone,customer_fingerprint,description,workflow_id,crm_customer_id,crm_managed,
 promised_date,promised_time,timezone,due_at,estimate_paise,advance_paise)
 values(shop,trim(details->>'name'),phone,queue_private.phone_fingerprint(substring(phone from 2)),trim(details->>'description'),
 queue_private.order_workflow(shop,coalesce((details->>'category')::queue_private.order_category,settings.category)),customer,managed,d,t,settings.timezone,
 queue_private.order_deadline(d,t,settings.timezone),(details->>'estimate')::bigint,(details->>'advance')::bigint) returning * into o;
 -- Older clients can still attach one saved profile or one new profile.
 if snapshot is not null or draft is not null then
   if selected is not null or (snapshot is not null and draft is not null) then
    raise exception 'Use one measurement selection format';
   end if;
   selected:=jsonb_build_array(case when snapshot is not null then jsonb_build_object('profile',snapshot)
     else jsonb_build_object('draft',draft) end);
 end if;
 if selected is not null then
   if jsonb_typeof(selected) is distinct from 'array' then raise exception 'Choose valid measurement profiles';end if;
   if jsonb_array_length(selected)>30 then raise exception 'Add up to 30 measurement profiles per order';end if;
   if jsonb_array_length(selected)>0 and (customer is null or not queue_private.is_boutique_category(shop)
     or not queue_private.is_boutique_order(o)) then
    raise exception 'Measurements require a boutique order with a linked customer' using errcode='42501';
   end if;
   for item in select value from jsonb_array_elements(selected) loop
    position:=position+1;
    if jsonb_typeof(item) is distinct from 'object' or (item ? 'profile')=(item ? 'draft') then
     raise exception 'Choose a saved profile or enter new measurements';
    end if;
    snapshot:=item->'profile';
    if item ? 'draft' then
     snapshot:=jsonb_build_object('id',public.crm_save_measurement(shop,customer,null,null,item->'draft'),'version',1);
    end if;
    insert into queue_private.crm_order_measurements(business_id,order_id,profile_id,version,position)
     select shop,o.id,m.id,v.version,position from queue_private.crm_measurements m
     join queue_private.crm_measurement_versions v on v.business_id=m.business_id and v.profile_id=m.id
     where m.business_id=shop and m.customer_id=customer and m.id=(snapshot->>'id')::uuid and v.version=(snapshot->>'version')::int
     on conflict(order_id,profile_id) do nothing;
    if not found then raise exception 'Choose distinct measurement profiles belonging to this customer';end if;
   end loop;
 end if;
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

commit;
