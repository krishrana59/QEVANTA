begin;
-- Categories for orders are independent of the existing queue directory.
create type queue_private.order_category as enum ('Boutique & Tailoring','Bike & Motorcycle Repair','Appliance Repair','Other Service Businesses');
create table queue_private.order_settings (
  business_id uuid primary key references public.businesses,
  category queue_private.order_category not null,
  contact text not null default '' check(length(contact)<=200),
  pickup text not null check(length(trim(pickup)) between 1 and 500),
  timezone text not null default 'Asia/Kolkata'
);
create function queue_private.order_category_for(label text) returns queue_private.order_category
language sql immutable set search_path='' as $$
 select (case when label in ('Boutiques','Tailors') then 'Boutique & Tailoring'
 when label='Bike repair' then 'Bike & Motorcycle Repair' when label='Appliance repair' then 'Appliance Repair'
 else 'Other Service Businesses' end)::queue_private.order_category
$$;
insert into queue_private.order_settings(business_id,category,pickup,timezone)
 select b.id,queue_private.order_category_for(b.category),b.area,coalesce(q.timezone,'Asia/Kolkata')
 from public.businesses b left join public.queues q on q.business_id=b.id;
create function queue_private.initialize_order_settings() returns trigger language plpgsql security definer set search_path='' as $$
begin
 insert into queue_private.order_settings(business_id,category,pickup)
 values(new.id,queue_private.order_category_for(new.category),new.area);
 return new;
end $$;
create trigger initialize_order_settings after insert on public.businesses
 for each row execute function queue_private.initialize_order_settings();
-- Service-only registrations have no queue category or queue row.
alter table public.businesses alter column category drop not null;
create function queue_private.require_queue_category() returns trigger language plpgsql set search_path='' as $$
begin
 if not exists(select from public.businesses b where b.id=new.business_id and b.category is not null) then
   raise exception 'A queue requires a queue business category';
 end if;
 return new;
end $$;
create trigger require_queue_category before insert or update of business_id on public.queues
 for each row execute function queue_private.require_queue_category();
create function queue_private.keep_queue_category() returns trigger language plpgsql set search_path='' as $$
begin
 if new.category is null and exists(select from public.queues q where q.business_id=new.id) then
   raise exception 'An existing queue requires a queue business category';
 end if;
 return new;
end $$;
create trigger keep_queue_category before update of category on public.businesses
 for each row execute function queue_private.keep_queue_category();

create table queue_private.order_workflows (
 id uuid primary key default gen_random_uuid(), business_id uuid references public.businesses,
 category queue_private.order_category not null, version integer not null check(version>0),
 created_at timestamptz not null default now(), unique(business_id,category,version)
);
create unique index one_default_order_workflow on queue_private.order_workflows(category) where business_id is null;
create table queue_private.order_stages (
 workflow_id uuid not null references queue_private.order_workflows, position integer not null check(position between 1 and 20),
 label text not null check(length(trim(label)) between 1 and 64), kind text not null check(kind in ('working','ready','complete')),
 primary key(workflow_id,position),unique(workflow_id,label)
);
with defaults(category,labels) as (values
 ('Boutique & Tailoring',array['Order Received','Cutting','Stitching','Finishing','Quality Check','Ready for Pickup','Collected']),
 ('Bike & Motorcycle Repair',array['Vehicle Received','Inspection','Repair In Progress','Testing','Ready for Pickup','Delivered']),
 ('Appliance Repair',array['Service Request Received','Inspection','Repair In Progress','Testing','Ready for Pickup','Completed']),
 ('Other Service Businesses',array['Order Received','In Progress','Ready for Pickup','Completed'])
), workflows as (
 insert into queue_private.order_workflows(category,version) select category::queue_private.order_category,1 from defaults returning id,category
)
insert into queue_private.order_stages(workflow_id,position,label,kind)
 select w.id,pos,label,case pos when cardinality(d.labels) then 'complete' when cardinality(d.labels)-1 then 'ready' else 'working' end
 from workflows w join defaults d on d.category=w.category::text cross join lateral unnest(d.labels) with ordinality as stage(label,pos);

create table queue_private.service_orders (
 id uuid primary key default gen_random_uuid(), order_no bigint generated always as identity unique,
 business_id uuid not null references public.businesses, customer_name text not null check(length(trim(customer_name)) between 1 and 100),
 customer_phone text not null check(customer_phone ~ '^\+[1-9][0-9]{6,14}$'), customer_fingerprint bytea not null,
 description text not null check(length(trim(description)) between 1 and 2000),
 workflow_id uuid not null references queue_private.order_workflows, stage integer not null default 1,
 created_at timestamptz not null default now(), completed_at timestamptz,
 promised_date date not null, promised_time time, timezone text not null, due_at timestamptz not null,
 promise_revision integer not null default 1, revision integer not null default 1,
 estimate_paise bigint not null check(estimate_paise between 0 and 99999999999),
 advance_paise bigint not null check(advance_paise between 0 and estimate_paise),
 balance_paise bigint generated always as (estimate_paise-advance_paise) stored,
 foreign key(workflow_id,stage) references queue_private.order_stages,
 unique(id,workflow_id),unique(id,business_id)
);
create index orders_by_customer on queue_private.service_orders(customer_fingerprint,order_no desc);
create index orders_by_business on queue_private.service_orders(business_id,order_no desc);
create index orders_by_promise on queue_private.service_orders(business_id,promised_date);
create index orders_due on queue_private.service_orders(due_at) where completed_at is null;
create index orders_phone on queue_private.service_orders(business_id,customer_phone);
create table queue_private.order_items (
 id bigint generated always as identity primary key, order_id uuid not null references queue_private.service_orders,
 label text not null check(length(trim(label)) between 1 and 80), detail text not null check(length(trim(detail)) between 1 and 500)
);
create table queue_private.order_status_history (
 id bigint generated always as identity primary key, order_id uuid not null, workflow_id uuid not null,
 stage integer not null, recorded_at timestamptz not null default now(),
 foreign key(order_id,workflow_id) references queue_private.service_orders(id,workflow_id),
 foreign key(workflow_id,stage) references queue_private.order_stages, unique(order_id,stage)
);
create table queue_private.order_promises (
 order_id uuid not null references queue_private.service_orders, revision integer not null, promised_date date not null,
 promised_time time, due_at timestamptz not null, recorded_at timestamptz not null default now(),primary key(order_id,revision)
);
create table queue_private.order_notes (
 id bigint generated always as identity primary key, order_id uuid not null references queue_private.service_orders,
 visibility text not null check(visibility in ('customer','internal')), body text not null check(length(trim(body)) between 1 and 2000),
 created_at timestamptz not null default now()
);
create index order_notes_timeline on queue_private.order_notes(order_id,id);
create index order_item_lookup on queue_private.order_items(order_id);
create table queue_private.order_notification_outbox (
 id bigint generated always as identity primary key, order_id uuid not null references queue_private.service_orders,
 event_type text not null check(event_type in ('order_created','expected_completion_changed','order_ready','order_delayed','order_completed')),
 event_key integer not null, payload jsonb not null, created_at timestamptz not null default now(),
 state text not null default 'pending' check(state in ('pending','processing','sent','failed')),
 attempts integer not null default 0 check(attempts>=0), available_at timestamptz not null default now(), locked_at timestamptz,
 provider_reference text, confirmed_at timestamptz, last_error text,
 check(state<>'sent' or (nullif(trim(provider_reference),'') is not null and confirmed_at is not null)),
 unique(order_id,event_type,event_key)
);
create index order_outbox_pending on queue_private.order_notification_outbox(available_at,id) where state in ('pending','failed');
create table queue_private.order_requests (
 business_id uuid not null references public.businesses, request_key uuid not null, fingerprint bytea not null,
 order_id uuid not null, primary key(business_id,request_key),
 foreign key(order_id,business_id) references queue_private.service_orders(id,business_id)
);
-- The Data API offers checked RPCs only. Direct table access defaults to deny.
do $$ declare t text;begin
 foreach t in array array['order_settings','order_workflows','order_stages','service_orders','order_items','order_status_history','order_promises','order_notes','order_notification_outbox','order_requests'] loop
 execute format('alter table queue_private.%I enable row level security',t);
 execute format('revoke all on queue_private.%I from public,anon,authenticated',t);
 end loop;
end $$;
revoke all on function queue_private.initialize_order_settings(),queue_private.order_category_for(text),
 queue_private.require_queue_category(),queue_private.keep_queue_category() from public,anon,authenticated;
commit;
