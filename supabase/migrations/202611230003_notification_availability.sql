begin;
create table queue_private.notify_runtime (
 singleton boolean primary key check(singleton), live text[] not null, checked_at timestamptz not null
);
alter table queue_private.notify_runtime enable row level security;
revoke all on queue_private.notify_runtime from public,anon,authenticated;
create function public.report_notification_worker(live_channels text[]) returns void language sql security definer set search_path='' as $$
 insert into queue_private.notify_runtime values(true,live_channels,now())
 on conflict(singleton) do update set live=excluded.live,checked_at=excluded.checked_at
$$;
create function public.notification_runtime() returns jsonb language sql stable security definer set search_path='' as $$
 select (select jsonb_build_object('live',live,'recent',checked_at>now()-interval '5 minutes') from queue_private.notify_runtime)
$$;
create function public.notification_shops() returns jsonb language sql stable security definer set search_path='' as $$
 select coalesce(jsonb_agg(jsonb_build_object('id',id,'name',name,'area',area) order by name,area,id),'[]') from public.businesses
$$;
create function public.notification_reminder(shop uuid) returns text language plpgsql stable security definer set search_path='' as $$
declare fp bytea:=queue_private.verified_phone_fingerprint(); t public.queue_tokens; label text; threshold int; eta int;
begin
 select * into t from public.queue_tokens where business_id=shop and customer_id=auth.uid() and ended_at is null;
 if not found then return null;end if;
 select string_agg(d.channel::text||' · '||replace(d.status,'_',' '),', ' order by d.channel) into label
 from queue_private.notify_deliveries d where d.token_id=t.id and d.event_type='arrival_reminder' and d.fingerprint=fp;
 if label is not null then return 'Arrival reminder for #'||t.number||' · '||label;end if;
 if t.status<>'waiting' or t.arrival<>'remote' then return 'Travel reminder no longer needed for this visit.';end if;
 select n.buffer_minutes+coalesce(c.travel_minutes,0) into threshold from queue_private.notify_contacts c
 join queue_private.notify_settings n using(business_id) where c.business_id=shop and c.fingerprint=fp and c.channels && n.channels;
 if threshold is null then return 'Arrival reminders are off for this visit.';end if;
 select wait_minutes into eta from queue_private.wait_projection(shop) where ticket=t.id;
 return case when eta is null then 'Reminder waiting for the queue to reopen.'
 when eta<=threshold then 'Arrival reminder eligible for the next scheduler check.'
 else 'Arrival reminder waiting for an estimated wait of '||threshold||' minutes or less.' end;
end $$;
revoke all on function public.report_notification_worker(text[]),public.notification_runtime(),public.notification_shops() from public,anon,authenticated;
grant execute on function public.report_notification_worker(text[]) to service_role;
grant execute on function public.notification_runtime(),public.notification_shops() to authenticated;
revoke all on function public.notification_reminder(uuid) from public,anon,authenticated;
grant execute on function public.notification_reminder(uuid) to authenticated;
commit;
