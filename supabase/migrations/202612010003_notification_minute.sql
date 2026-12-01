begin;
create table queue_private.notification_tick (
  singleton boolean primary key check (singleton),
  started_at timestamptz not null
);
alter table queue_private.notification_tick enable row level security;
revoke all on queue_private.notification_tick from public, anon, authenticated;

-- Atomically admit one scheduled invocation per minute across Edge isolates.
create function public.reserve_notification_minute() returns boolean
language sql security definer set search_path = '' as $$
  with admitted as (
    insert into queue_private.notification_tick values (true, date_trunc('minute', now()))
    on conflict (singleton) do update set started_at = excluded.started_at
    where queue_private.notification_tick.started_at < excluded.started_at
    returning 1
  ) select exists(select from admitted)
$$;
revoke all on function public.reserve_notification_minute() from public, anon, authenticated;
grant execute on function public.reserve_notification_minute() to service_role;
commit;
