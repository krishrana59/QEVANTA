begin;
set local lock_timeout='5s';

alter table queue_private.whatsapp_pilots
 add column attempt_reservation_paise integer not null default 100
 check (attempt_reservation_paise between 1 and 1000000);

-- Keep both the worker and the dashboard on the same India calendar. Read
-- actual reservations for the month, so changing the rate never reprices history.
create function queue_private.whatsapp_pilot_budget(shop uuid, as_of timestamptz)
returns table(local_day date,daily_attempts integer,daily_limited integer,monthly_reserved_paise bigint)
language sql stable set search_path='' as $$
 with period as (select (as_of at time zone 'Asia/Kolkata')::date as day)
 select p.day,
   coalesce(max(u.attempts) filter(where u.local_day=p.day),0),
   coalesce(max(u.limited) filter(where u.local_day=p.day),0),
   coalesce(sum(u.reserved_paise),0)
 from period p left join queue_private.whatsapp_pilot_usage u on u.business_id=shop
  and u.local_day between date_trunc('month',p.day::timestamp)::date and p.day
 group by p.day
$$;
revoke all on function queue_private.whatsapp_pilot_budget(uuid,timestamptz) from public,anon,authenticated,service_role;

create or replace function public.prepare_boutique_pilot_notification(job uuid, claim uuid, shop uuid, activated_after timestamptz)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
 policy queue_private.whatsapp_pilots;
 payload jsonb;
 budget record;
begin
 perform 1 from queue_private.notify_deliveries d
 where d.id=job and d.lease=claim and d.status='claimed' for update;
 if not found then return null; end if;
 -- Serialize reservations and rate updates on the same business row.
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
   select * into strict budget from queue_private.whatsapp_pilot_budget(shop,clock_timestamp());
   if budget.daily_attempts>=policy.daily_attempt_limit
     or budget.monthly_reserved_paise+policy.attempt_reservation_paise>policy.monthly_reservation_limit_paise then
     raise sqlstate 'QV002';
   end if;
   insert into queue_private.whatsapp_pilot_usage as u(business_id,local_day,attempts,reserved_paise)
   values(shop,budget.local_day,1,policy.attempt_reservation_paise)
   on conflict(business_id,local_day) do update
   set attempts=u.attempts+1,reserved_paise=u.reserved_paise+excluded.reserved_paise;
   return payload;
 exception
   -- Roll back preparation and its attempt increment when the gate blocks.
   when sqlstate 'QV001' then
     update queue_private.notify_deliveries set status='suppressed',lease=null,
       last_error='Pilot requires an Indian mobile number' where id=job;
   when sqlstate 'QV002' then
     insert into queue_private.whatsapp_pilot_usage as u(business_id,local_day,limited)
     values(shop,budget.local_day,1)
     on conflict(business_id,local_day) do update set limited=u.limited+1;
     update queue_private.notify_deliveries set status='suppressed',lease=null,
       last_error='WhatsApp pilot spending or daily message limit reached' where id=job;
 end;
 return null;
end $$;

create or replace function public.whatsapp_pilot_dashboard(shop uuid)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
 d jsonb;
 policy queue_private.whatsapp_pilots;
 usage jsonb;
begin
 d:=queue_private.whatsapp_pilot_dashboard(shop);
 if d is null then return null; end if;
 select * into strict policy from queue_private.whatsapp_pilots p where p.business_id=shop;
 if policy.daily_attempt_limit is null then return d; end if;
 select jsonb_build_object('attempts',b.daily_attempts,'daily_limit',policy.daily_attempt_limit,
   'limited',b.daily_limited,'reserved_paise',b.monthly_reserved_paise,'monthly_limit_paise',policy.monthly_reservation_limit_paise)
 into strict usage from queue_private.whatsapp_pilot_budget(shop,now()) b;
 return d||jsonb_build_object('limits',usage);
end $$;

commit;
