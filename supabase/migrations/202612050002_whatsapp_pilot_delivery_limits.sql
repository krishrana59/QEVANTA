begin;

alter table queue_private.whatsapp_pilots
 add column live_event_floor timestamptz,
 add column daily_attempt_limit integer check (daily_attempt_limit between 1 and 1000),
 add column monthly_reservation_limit_paise integer check (monthly_reservation_limit_paise between 100 and 1000000),
 add constraint whatsapp_limits_configured_together check (
   (daily_attempt_limit is null) = (monthly_reservation_limit_paise is null)
 ),
 add constraint automatic_whatsapp_requires_limits check (
   not automatic_enrollment or (
     live_event_floor is not null and isfinite(live_event_floor)
     and daily_attempt_limit is not null and monthly_reservation_limit_paise is not null
   )
 );

create table queue_private.whatsapp_pilot_usage (
 business_id uuid not null references queue_private.whatsapp_pilots,
 local_day date not null,
 attempts integer not null default 0 check (attempts>=0),
 reserved_paise integer not null default 0 check (reserved_paise>=0),
 limited integer not null default 0 check (limited>=0),
 primary key(business_id,local_day)
);
alter table queue_private.whatsapp_pilot_usage enable row level security;
revoke all on queue_private.whatsapp_pilot_usage from public,anon,authenticated,service_role;

alter function public.prepare_boutique_pilot_notification(uuid,uuid,uuid,timestamptz)
 set schema queue_private;
revoke all on function queue_private.prepare_boutique_pilot_notification(uuid,uuid,uuid,timestamptz)
 from public,anon,authenticated,service_role;

create function public.prepare_boutique_pilot_notification(job uuid, claim uuid, shop uuid, activated_after timestamptz)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
 policy queue_private.whatsapp_pilots;
 payload jsonb;
 today date;
 used integer;
 reserved bigint;
 -- Reserve one rupee per prepared attempt, including safe retries. This is a
 -- conservative allocation for the approved India Utility templates.
 allocation constant integer:=100;
begin
 -- Match the established lock order. The pilot lock serializes all budget
 -- decisions, including parallel claims and the standalone test utility.
 perform 1 from queue_private.notify_deliveries d
 where d.id=job and d.lease=claim and d.status='claimed' for update;
 if not found then return null; end if;
 select * into policy from queue_private.whatsapp_pilots p where p.business_id=shop for update;

 if policy.live_event_floor is not null and activated_after is not null and isfinite(activated_after) then
   activated_after:=greatest(activated_after,policy.live_event_floor);
 end if;

 begin
   payload:=queue_private.prepare_boutique_pilot_notification(job,claim,shop,activated_after);
   if payload is null or policy.daily_attempt_limit is null then return payload; end if;
   if (payload->>'phone') is null or (payload->>'phone') !~ '^\+91[6-9][0-9]{9}$' then
     raise sqlstate 'QV001';
   end if;
   today:=(clock_timestamp() at time zone 'Asia/Kolkata')::date;
   select coalesce(max(u.attempts) filter(where u.local_day=today),0),coalesce(sum(u.reserved_paise),0)
   into used,reserved from queue_private.whatsapp_pilot_usage u where u.business_id=shop
    and u.local_day between date_trunc('month',today::timestamp)::date and today;
   if used>=policy.daily_attempt_limit
     or reserved+allocation>policy.monthly_reservation_limit_paise then
     raise sqlstate 'QV002';
   end if;
   insert into queue_private.whatsapp_pilot_usage as u(business_id,local_day,attempts,reserved_paise)
   values(shop,today,1,allocation) on conflict(business_id,local_day) do update
   set attempts=u.attempts+1,reserved_paise=u.reserved_paise+excluded.reserved_paise;
   return payload;
 exception
   -- The subtransaction undoes lease consumption and the attempt increment.
   when sqlstate 'QV001' then
     update queue_private.notify_deliveries set status='suppressed',lease=null,
       last_error='Pilot requires an Indian mobile number' where id=job;
   when sqlstate 'QV002' then
     insert into queue_private.whatsapp_pilot_usage as u(business_id,local_day,limited)
     values(shop,today,1)
     on conflict(business_id,local_day) do update set limited=u.limited+1;
     update queue_private.notify_deliveries set status='suppressed',lease=null,
       last_error='WhatsApp pilot spending or daily message limit reached' where id=job;
 end;
 return null;
end $$;
revoke all on function public.prepare_boutique_pilot_notification(uuid,uuid,uuid,timestamptz)
 from public,anon,authenticated;
grant execute on function public.prepare_boutique_pilot_notification(uuid,uuid,uuid,timestamptz) to service_role;

alter function public.whatsapp_pilot_dashboard(uuid) set schema queue_private;
revoke all on function queue_private.whatsapp_pilot_dashboard(uuid) from public,anon,authenticated,service_role;

create function public.whatsapp_pilot_dashboard(shop uuid)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
 d jsonb;
 policy queue_private.whatsapp_pilots;
 today date:=(now() at time zone 'Asia/Kolkata')::date;
 usage jsonb;
begin
 d:=queue_private.whatsapp_pilot_dashboard(shop);
 if d is null then return null; end if;
 select * into strict policy from queue_private.whatsapp_pilots p where p.business_id=shop;
 if policy.daily_attempt_limit is null then return d; end if;
 select jsonb_build_object('attempts',coalesce(max(u.attempts) filter(where u.local_day=today),0),
   'daily_limit',policy.daily_attempt_limit,'limited',coalesce(max(u.limited) filter(where u.local_day=today),0),
   'reserved_paise',coalesce(sum(u.reserved_paise),0),'monthly_limit_paise',policy.monthly_reservation_limit_paise)
 into usage from queue_private.whatsapp_pilot_usage u where u.business_id=shop
   and u.local_day between date_trunc('month',today::timestamp)::date and today;
 return d||jsonb_build_object('limits',usage);
end $$;
revoke all on function public.whatsapp_pilot_dashboard(uuid) from public,anon,authenticated;
grant execute on function public.whatsapp_pilot_dashboard(uuid) to authenticated;

commit;
