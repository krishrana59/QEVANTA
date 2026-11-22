begin;
create schema if not exists queue_private;
revoke all on schema queue_private from public, anon, authenticated;

create table public.businesses (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(trim(name)) between 1 and 80),
  area text not null check (length(trim(area)) between 1 and 80),
  category text not null check (category in ('Barbershops','Salons','Boutiques','Tailors','Bike repair','Appliance repair','Clinics','Restaurants'))
);
create table public.business_owners (
  business_id uuid primary key references public.businesses,
  owner_id uuid not null references auth.users,
  registration_key uuid not null, unique(owner_id,registration_key)
);
create index business_owners_by_user on public.business_owners(owner_id);
create table public.services (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses,
  name text not null check (length(trim(name)) between 1 and 80),
  minutes integer not null check (minutes between 1 and 1440),
  price integer not null default 0 check (price between 0 and 1000000),
  available boolean not null default true,
  unique(business_id,id)
);
create table public.queues (
  business_id uuid primary key references public.businesses,
  state text not null default 'closed' check (state in ('open','paused','closed')),
  capacity integer not null default 30 check (capacity between 1 and 500),
  providers integer not null default 1 check (providers between 1 and 50),
  grace_minutes integer not null default 5 check (grace_minutes between 0 and 120),
  opens time not null default '09:00', closes time not null default '19:00',
  timezone text not null default 'Asia/Kolkata',
  last_number bigint not null default 0, revision bigint not null default 0
);
-- Supabase Auth retains the verified phone. The application stores only a
-- privately salted fingerprint and an opaque identity to enforce phone uniqueness.
create table queue_private.identity_salt (singleton boolean primary key check(singleton), secret uuid not null);
insert into queue_private.identity_salt values(true,gen_random_uuid());
create table queue_private.customer_verifications (
  id uuid primary key default gen_random_uuid(), fingerprint bytea not null unique,
  verified_at timestamptz not null default now()
);
create table public.notification_preferences (
  customer_id uuid primary key references auth.users,
  sms_updates boolean not null default false
);
create table public.queue_tokens (
  id uuid primary key default gen_random_uuid(), business_id uuid not null references public.queues,
  customer_id uuid not null references auth.users, verification_id uuid not null references queue_private.customer_verifications,
  request_id uuid not null, number bigint not null check(number>0), service_id uuid not null,
  service_name text not null, minutes integer not null check(minutes>0),
  status text not null default 'waiting' check(status in ('waiting','called','serving','completed','cancelled','skipped')),
  arrival text not null default 'remote' check(arrival in ('remote','on_way','arrived')),
  created_at timestamptz not null default now(), called_at timestamptz, skip_after timestamptz,
  started_at timestamptz, ended_at timestamptz,
  foreign key (business_id,service_id) references public.services(business_id,id),
  unique(business_id,number), unique(customer_id,request_id), unique(business_id,id)
);
create unique index queue_one_active_phone on public.queue_tokens(business_id,verification_id)
  where status in ('waiting','called','serving');
create unique index queue_one_active_user on public.queue_tokens(business_id,customer_id)
  where status in ('waiting','called','serving');
create index queue_fifo on public.queue_tokens(business_id,status,number);
create index queue_customer_activity on public.queue_tokens(customer_id,created_at desc);
create table public.queue_events (
  id bigint generated always as identity primary key,
  business_id uuid not null references public.queues, token_id uuid, kind text not null,
  created_at timestamptz not null default now(),
  foreign key (business_id,token_id) references public.queue_tokens(business_id,id)
);
create index queue_event_history on public.queue_events(business_id,id desc);

alter table public.businesses enable row level security;
alter table queue_private.customer_verifications enable row level security;
alter table queue_private.identity_salt enable row level security;
alter table public.business_owners enable row level security;
alter table public.services enable row level security;
alter table public.queues enable row level security;
alter table public.queue_tokens enable row level security;
alter table public.queue_events enable row level security;
alter table public.notification_preferences enable row level security;
create policy browse_businesses on public.businesses for select using (true);
create policy browse_services on public.services for select using (true);
create policy browse_queue on public.queues for select using (true);
create policy own_memberships on public.business_owners for select to authenticated using(owner_id=(select auth.uid()));
create policy authorized_tokens on public.queue_tokens for select to authenticated using(
  customer_id=(select auth.uid()) or exists(select 1 from public.business_owners o where o.business_id=queue_tokens.business_id)
);
create policy owner_events on public.queue_events for select to authenticated using(
  exists(select 1 from public.business_owners o where o.business_id=queue_events.business_id)
);
create policy own_preferences on public.notification_preferences for all to authenticated
 using(customer_id=(select auth.uid())) with check(customer_id=(select auth.uid()));
revoke all on public.businesses,public.business_owners,public.services,public.queues,public.queue_tokens,
 public.queue_events,public.notification_preferences from public,anon,authenticated;
grant select on public.businesses,public.services,public.queues to anon,authenticated;
grant select on public.business_owners,public.queue_events to authenticated;
grant select(id,business_id,customer_id,number,service_id,service_name,minutes,status,arrival,created_at,
 called_at,skip_after,started_at,ended_at) on public.queue_tokens to authenticated;
grant select,insert,update(sms_updates) on public.notification_preferences to authenticated;
-- Only non-personal queue revisions/configuration are streamed.
alter publication supabase_realtime add table public.queues;
commit;

