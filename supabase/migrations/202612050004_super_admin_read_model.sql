begin;
set local lock_timeout='5s';

create index admin_onboarded_dates on queue_private.platform_audit(at,business_id) where kind='onboarded';
create index admin_registered_dates on public.queue_events(created_at,business_id) where kind='registered';
create index admin_order_dates on queue_private.service_orders(created_at);
create index admin_token_dates on public.queue_tokens(created_at);
create index admin_business_name on public.businesses(lower(name),id);
create index admin_whatsapp_recent on queue_private.notify_deliveries
 (greatest(created_at,sent_at,delivered_at,failed_at)) where channel='whatsapp';

-- Use recorded registration events. Legacy rows without a record keep a null date.
create view queue_private.admin_registrations as
 select business_id,min(at) as registered_at from (
  select a.business_id,a.at from queue_private.platform_audit a where a.kind='onboarded'
  union all
  select e.business_id,e.created_at from public.queue_events e where e.kind='registered'
 ) registrations where business_id is not null group by business_id;
revoke all on queue_private.admin_registrations from public,anon,authenticated,service_role;

create view queue_private.admin_delivered_utility as
 select d.business_id,d.delivered_at,
   d.template in ('boutique.order_created','boutique.stitching_started','boutique.order_ready','boutique.order_collected','boutique.order_delayed')
   and c.phone ~ '^\+91[6-9][0-9]{9}$' as rate_eligible
 from queue_private.notify_deliveries d
 left join queue_private.notify_contacts c on c.business_id=d.business_id and c.fingerprint=d.fingerprint
 where d.channel='whatsapp' and d.delivered_at is not null;
revoke all on queue_private.admin_delivered_utility from public,anon,authenticated,service_role;

create function queue_private.admin_scheduler_health() returns jsonb
language plpgsql stable set search_path='' as $$
declare result jsonb;
begin
 if to_regclass('cron.job') is null or to_regclass('cron.job_run_details') is null then
   return jsonb_build_object('state','unavailable','last_dispatch',null);
 end if;
 execute $q$
  select jsonb_build_object('state',case
    when not j.active then 'disabled'
    when r.status='failed' or r.start_time<now()-interval '3 minutes' then 'unhealthy'
    when r.start_time is null or s.completed is null then 'unavailable'
    when s.completed<now()-interval '3 minutes' then 'unhealthy'
    else 'dispatching' end,'last_dispatch',s.completed)
  from cron.job j
  left join lateral (select d.status,d.start_time from cron.job_run_details d
    where d.jobid=j.jobid order by d.runid desc limit 1) r on true
  left join lateral (select max(d.end_time) completed from cron.job_run_details d
    where d.jobid=j.jobid and d.status='succeeded' and d.start_time>=now()-interval '24 hours') s on true
  where j.jobname='qevanta-notification-tick' $q$ into result;
 return coalesce(result,jsonb_build_object('state','unavailable','last_dispatch',null));
exception when insufficient_privilege or undefined_table then
 return jsonb_build_object('state','unavailable','last_dispatch',null);
end $$;

create function queue_private.admin_health_summary() returns jsonb
language sql stable set search_path='' as $$
 select jsonb_build_object(
 'observed_at',now(),
 'scheduler',queue_private.admin_scheduler_health(),
 'admitted_at',(select started_at from queue_private.notification_tick),
 'worker_checked_at',(select checked_at from queue_private.notify_runtime),
 'business_workers',coalesce((select jsonb_agg(jsonb_build_object('name',b.name,'paused',p.paused,
   'mode',p.worker_mode,'checked_at',p.worker_checked_at) order by b.name,b.id)
   from queue_private.whatsapp_pilots p join public.businesses b on b.id=p.business_id),'[]'),
 'pending',(select count(*) from queue_private.notify_deliveries where channel='whatsapp' and status in ('pending','retry','claimed','sending')),
 'due',(select count(*) from queue_private.notify_deliveries where channel='whatsapp' and status in ('pending','retry') and scheduled_at<=now()),
 'oldest_due',(select min(scheduled_at) from queue_private.notify_deliveries where channel='whatsapp' and status in ('pending','retry') and scheduled_at<=now()),
 'failed_day',(select count(*) from queue_private.notify_deliveries where channel='whatsapp' and failed_at>=now()-interval '24 hours')
 )
$$;

-- Count outcomes at their recorded timestamps. Pending and blocked use creation
-- time because the outbox does not store a timestamp for suppression.
create function queue_private.admin_whatsapp_totals(from_time timestamptz) returns jsonb
language sql stable set search_path='' as $$
 select jsonb_build_object(
  'sent',count(*) filter(where sent_at>=from_time),
  'delivered',count(*) filter(where delivered_at>=from_time),
  'pending',count(*) filter(where created_at>=from_time and status in ('pending','retry','claimed','sending')),
  'failed',count(*) filter(where failed_at>=from_time and status in ('failed','dead_letter')),
  'blocked',count(*) filter(where created_at>=from_time and status='suppressed')
 ) from queue_private.notify_deliveries where channel='whatsapp'
 and greatest(created_at,sent_at,delivered_at,failed_at)>=from_time
$$;

revoke all on function queue_private.admin_health_summary(),queue_private.admin_scheduler_health(),
 queue_private.admin_whatsapp_totals(timestamptz) from public,anon,authenticated,service_role;

create function public.platform_admin_read(section text, search_term text default '', page_no integer default 0, shop uuid default null,
 category_filter text default '', status_filter text default '')
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
 term text:=lower(trim(coalesce(search_term,'')));
 today date:=(now() at time zone 'Asia/Kolkata')::date;
 day_start timestamptz:=today::timestamp at time zone 'Asia/Kolkata';
 month_start timestamptz:=date_trunc('month',today::timestamp) at time zone 'Asia/Kolkata';
 trend_start timestamptz:=(today-13)::timestamp at time zone 'Asia/Kolkata';
 result jsonb;
begin
 -- The legacy admin helper requires a verified SMS number.
 -- This read model binds the same private allowlist to confirmed email accounts.
 if not exists(select from queue_private.platform_admins a where a.user_id=auth.uid())
   or coalesce(auth.jwt()->>'is_anonymous','false')<>'false'
   or not exists(select from auth.users u where u.id=auth.uid() and nullif(u.email,'') is not null and u.email_confirmed_at is not null)
 then raise exception 'Verified platform administrator required' using errcode='42501'; end if;
 if length(term)>80 or length(category_filter)>80 or status_filter not in ('','active','suspended')
   or page_no is null or page_no not between 0 and 10000 then
   raise exception 'Invalid directory request' using errcode='22023';
 end if;

 case section
 when 'access' then
   return 'true'::jsonb;
 when 'overview' then
   return jsonb_build_object(
    'businesses',(select count(*) from public.businesses),
    'active',(select count(*) from queue_private.subscriptions where not suspended),
    'suspended',(select count(*) from queue_private.subscriptions where suspended),
    'owners',(select count(distinct owner_id) from public.business_owners),
    'orders',(select count(*) from queue_private.service_orders),
    'tokens',(select count(*) from public.queue_tokens),
    'categories',coalesce((select jsonb_agg(to_jsonb(c) order by c.total desc,c.category)
     from (select coalesce(queue_private.shop_category(b.category,s.category::text),'Uncategorized') as category,count(*) total
       from public.businesses b left join queue_private.order_settings s on s.business_id=b.id group by 1) c),'[]'),
    'trend',(with events as (
       select registered_at at time zone 'Asia/Kolkata' as at,'registrations' as kind from queue_private.admin_registrations where registered_at>=trend_start
       union all select created_at at time zone 'Asia/Kolkata','orders' from queue_private.service_orders where created_at>=trend_start
       union all select created_at at time zone 'Asia/Kolkata','tokens' from public.queue_tokens where created_at>=trend_start
     ), dates as (
       select today-i as day from generate_series(0,13) i
     )
     select jsonb_agg(to_jsonb(t) order by t.day) from (
       select d.day,count(*) filter(where e.kind='registrations') as registrations,
        count(*) filter(where e.kind='orders') as orders,count(*) filter(where e.kind='tokens') as tokens
       from dates d left join events e on e.at::date=d.day group by d.day
     ) t),
    'health',queue_private.admin_health_summary());
 when 'businesses' then
   with directory as materialized (
     select b.id,b.name,coalesce(queue_private.shop_category(b.category,o.category::text),'Uncategorized') as category,s.suspended
     from public.businesses b left join queue_private.subscriptions s on s.business_id=b.id
     left join queue_private.order_settings o on o.business_id=b.id
     where strpos(lower(b.name),term)>0 and (status_filter='' or s.suspended=(status_filter='suspended'))
   ), matching as (
     select * from directory where category_filter='' or category=category_filter
   )
   select jsonb_build_object('observed_at',now(),'total',(select count(*) from matching),
     'rows',coalesce((select jsonb_agg(to_jsonb(x) order by lower(x.name),x.id)
       from (
        select b.id,b.name,b.category,r.registered_at,b.suspended,coalesce(u.orders,0) as active_orders,coalesce(u.tokens,0) as active_tokens
        from (select * from matching order by lower(name),id limit 25 offset page_no*25) b
        left join queue_private.tenant_usage u on u.business_id=b.id
        left join lateral (select registered_at from queue_private.admin_registrations r where r.business_id=b.id) r on true
       ) x),'[]')) into result;
   return result;
 when 'business' then
   select jsonb_build_object('observed_at',now(),'name',b.name,'category',coalesce(queue_private.shop_category(b.category,o.category::text),'Uncategorized'),
     'registered_at',r.registered_at,'suspended',s.suspended,
     'orders',(select count(*) from queue_private.service_orders o where o.business_id=b.id),
     'tokens',(select count(*) from public.queue_tokens t where t.business_id=b.id),
     'active_orders',coalesce(u.orders,0),'active_tokens',coalesce(u.tokens,0))
   into result from public.businesses b
   left join queue_private.admin_registrations r on r.business_id=b.id
   left join queue_private.subscriptions s on s.business_id=b.id
   left join queue_private.order_settings o on o.business_id=b.id
   left join queue_private.tenant_usage u on u.business_id=b.id where b.id=shop;
   return result;
 when 'health' then
   return queue_private.admin_health_summary();
 when 'whatsapp','billing' then
   with eligible as materialized (
     select b.id,b.name,p.business_id is not null as provisioned
     from public.businesses b left join queue_private.whatsapp_pilots p on p.business_id=b.id
     where section='whatsapp' or p.business_id is not null
      or exists(select from queue_private.notify_deliveries d where d.business_id=b.id and d.channel='whatsapp')
   ), businesses as (select * from eligible order by (section='whatsapp' and provisioned) desc,lower(name),id limit 25 offset page_no*25)
   select jsonb_build_object('observed_at',now(),'total',(select count(*) from eligible),
    'rows',coalesce((select jsonb_agg(to_jsonb(x) order by (section='whatsapp' and x.provisioned) desc,lower(x.name),x.id) from (
      select b.id,b.name,b.provisioned,p.paused,p.automatic_enrollment,p.worker_mode,p.worker_checked_at,
       p.daily_attempt_limit,p.monthly_reservation_limit_paise,p.attempt_reservation_paise,
       u.daily_attempts,u.daily_limited,u.monthly_reserved_paise,m.delivered,m.eligible_utility,m.eligible_today
      from businesses b left join queue_private.whatsapp_pilots p on p.business_id=b.id
      cross join lateral queue_private.whatsapp_pilot_budget(b.id,now()) u
      cross join lateral (select count(*) as delivered,count(*) filter(where rate_eligible) as eligible_utility,
        count(*) filter(where rate_eligible and delivered_at>=day_start) as eligible_today
        from queue_private.admin_delivered_utility d where d.business_id=b.id and d.delivered_at>=month_start) m
    ) x),'[]')) into result;
   if section='billing' then
    return result||(select jsonb_build_object('eligible_today',count(*) filter(where delivered_at>=day_start),
       'eligible_month',count(*),'monthly_reserved_paise',(select coalesce(sum(u.reserved_paise),0)
        from queue_private.whatsapp_pilot_usage u where u.local_day>=date_trunc('month',today::timestamp)::date and u.local_day<=today))
     from queue_private.admin_delivered_utility where rate_eligible and delivered_at>=month_start);
   end if;
   return result||jsonb_build_object(
    'observed_at',now(),
    'today',queue_private.admin_whatsapp_totals(today::timestamp at time zone 'Asia/Kolkata'),
    'month',queue_private.admin_whatsapp_totals(month_start),
    'errors',coalesce((select jsonb_agg(to_jsonb(e) order by e.at desc) from (
      select b.name,d.failed_at as at,d.status,case
       when d.last_error like 'Provider code %' then 'Provider reported a delivery error'
       when d.last_error ilike '%unconfirmed%' then 'Submission needs reconciliation'
       when d.last_error ilike '%configuration%' then 'Sender configuration error'
       else 'Delivery failed' end as issue
      from queue_private.notify_deliveries d join public.businesses b on b.id=d.business_id
      where d.channel='whatsapp' and d.status in ('failed','dead_letter') and d.failed_at is not null
      order by d.failed_at desc,d.id limit 15
    ) e),'[]'));
 else raise exception 'Unknown admin section' using errcode='22023';
 end case;
end $$;

revoke all on function public.platform_admin_read(text,text,integer,uuid,text,text) from public,anon,authenticated,service_role;
grant execute on function public.platform_admin_read(text,text,integer,uuid,text,text) to authenticated;

commit;
