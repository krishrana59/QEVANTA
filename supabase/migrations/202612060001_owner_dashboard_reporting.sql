begin;
set local lock_timeout='5s';

create index owner_order_upcoming on queue_private.service_orders(business_id,due_at,order_no)
 where completed_at is null;
create index owner_order_received on queue_private.service_orders(business_id,created_at);
create index owner_order_completed on queue_private.service_orders(business_id,completed_at) where completed_at is not null;
create index owner_whatsapp_outcome_time on queue_private.notify_deliveries
 (business_id,greatest(sent_at,delivered_at,failed_at)) where channel='whatsapp';

create function public.owner_service_orders(shop uuid,search_text text,bucket text,stage_name text,due_date date,page integer,sort_key text)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare result jsonb;
 term text:=lower(trim(coalesce(search_text,'')));
begin
 perform queue_private.require_access(shop,array['owner','operator']);
 perform queue_private.require_order_module(shop,true);
 if page is null or page<0 or bucket is null or bucket not in ('all','pending','ready','completed','overdue')
    or sort_key is null or sort_key not in ('newest','delivery','customer')
    or length(term)>120 or length(stage_name)>120 then
  raise exception 'Invalid order filters or sorting' using errcode='22023';
 end if;

 with scoped as materialized (
  select v.id,v.order_no,v.customer_name,v.customer_phone,v.promised_date,v.status,v.kind,v.overdue,o.due_at
   from queue_private.order_overview v join queue_private.service_orders o on o.id=v.id
   where v.business_id=shop
 ), filtered as materialized (
  select id,order_no,case when sort_key='delivery' then due_at end as delivery_sort,
         case when sort_key='customer' then lower(customer_name) end as name_sort
  from scoped v
  where (due_date is null or promised_date=due_date) and (nullif(stage_name,'') is null or status=stage_name)
   and (term='' or strpos(lower('SO-'||order_no||' '||id::text),term)>0
     or strpos(lower(customer_name),term)>0 or strpos(customer_phone,term)>0)
   and case bucket when 'pending' then kind<>'complete' when 'ready' then kind='ready'
     when 'completed' then kind='complete' when 'overdue' then overdue else true end
 ), visible as (
  select * from filtered order by delivery_sort,name_sort,order_no desc limit 25 offset (page::bigint*25)
 )
 select jsonb_build_object('total',(select count(*) from filtered),
  'counts',(select jsonb_build_object('pending',count(*) filter(where kind<>'complete'),'completed',count(*) filter(where kind='complete'),
   'ready',count(*) filter(where kind='ready'),'overdue',count(*) filter(where overdue)) from scoped),
  'statuses',coalesce((select jsonb_agg(distinct status order by status) from scoped),'[]'),
  'orders',coalesce((select jsonb_agg(to_jsonb(v)-'customer_fingerprint'-'customer_phone'-'workflow_id'
   order by x.delivery_sort,x.name_sort,x.order_no desc)
   from visible x join queue_private.order_overview v on v.id=x.id and v.business_id=shop),'[]'))
 into result;
 return result;
end $$;

create function queue_private.owner_order_activity(shop uuid,days integer,zone text) returns jsonb
language sql stable set search_path='' as $$
 with bounds as (
  select (now() at time zone zone)::date as last_day, (now() at time zone zone)::date-days+1 as first_day
 ), period as (
  select *, first_day::timestamp at time zone zone as since from bounds
 ), received as materialized (
  select (o.created_at at time zone zone)::date as day,s.kind,o.due_at
   from queue_private.service_orders o join queue_private.order_stages s
    on s.workflow_id=o.workflow_id and s.position=o.stage
   where o.business_id=shop and o.created_at between (select since from period) and now()
 ), completed as materialized (
  select (o.completed_at at time zone zone)::date as day,extract(epoch from o.completed_at-o.created_at)/3600 duration
   from queue_private.service_orders o
   where o.business_id=shop and o.completed_at between (select since from period) and now()
 ), incoming as (select day,count(*) n from received group by day),
 outgoing as (select day,count(*) n from completed group by day),
 history as (
  select first_day+i as date,coalesce(a.n,0) as received,coalesce(b.n,0) as completed
  from period cross join generate_series(0,days-1) i
  left join incoming a on a.day=first_day+i left join outgoing b on b.day=first_day+i
 )
 select jsonb_build_object(
  'trend',(select jsonb_agg(to_jsonb(h) order by date) from history h),
  'received',(select count(*) from received),'completed',(select count(*) from completed),
  'average_hours',(select round(avg(duration),1) from completed),
  'status',(select jsonb_build_object('working',count(*) filter(where kind='working' and due_at>now()),
   'ready',count(*) filter(where kind='ready'),'complete',count(*) filter(where kind='complete'),
   'overdue',count(*) filter(where kind='working' and due_at<=now())) from received))
$$;

create function public.owner_order_overview(shop uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare orders jsonb; deliveries jsonb; activity jsonb; allowance integer; zone text;
begin
 -- This entry point also enforces membership, suspension and the order module.
 orders:=public.owner_service_orders(shop,'','all','',null,0,'newest');
 select coalesce(jsonb_agg(to_jsonb(v)-'customer_fingerprint'-'customer_phone'-'workflow_id'
   order by soon.due_at,soon.order_no),'[]') into deliveries
 from (
  select o.id,o.due_at,o.order_no from queue_private.service_orders o
  join queue_private.order_stages s on s.workflow_id=o.workflow_id and s.position=o.stage
  where o.business_id=shop and o.completed_at is null and s.kind<>'complete' and o.due_at>now()
  order by o.due_at,o.order_no limit 5
 ) soon join queue_private.order_overview v on v.id=soon.id and v.business_id=shop;

 if queue_private.tenant_role(shop)='owner' then
  select p.analytics_days,o.timezone into allowance,zone
   from queue_private.subscriptions s join queue_private.plans p on p.code=s.plan
    join queue_private.order_settings o using(business_id) where s.business_id=shop;
  if allowance>0 then
   activity:=queue_private.owner_order_activity(shop,least(allowance,7),zone)->'trend';
  end if;
 end if;
 return jsonb_build_object('counts',orders->'counts','recent',coalesce((select jsonb_agg(t.item order by t.position)
    from jsonb_array_elements(orders->'orders') with ordinality as t(item,position) where t.position<=5),'[]'),
   'upcoming',deliveries,'activity',activity,'observed_at',now());
end $$;

create function public.owner_business_reports(shop uuid,days integer) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare base jsonb; activity jsonb; notifications jsonb; zone text; start_day date; since timestamptz;
begin
 -- Reuse the existing role and plan range checks and the queue metrics.
 base:=public.business_analytics(shop,days);
 zone:=base->>'zone';
 start_day:=(now() at time zone zone)::date-days+1;
 since:=start_day::timestamp at time zone zone;
 if queue_private.order_module(shop,true) then
  activity:=queue_private.owner_order_activity(shop,days,zone);
 end if;
 with jobs as (
  select d.sent_at,d.delivered_at,d.failed_at,
   d.status='dead_letter' and coalesce(d.last_error,'') ilike '%unconfirmed%' as ambiguous
  from queue_private.notify_deliveries d
  where d.business_id=shop and d.channel='whatsapp' and greatest(d.sent_at,d.delivered_at,d.failed_at)>=since
 ), events as (
  select (e.at at time zone zone)::date as date,e.kind
  from jobs j cross join lateral (values
   (j.sent_at,'sent'),(j.delivered_at,'delivered'),
   (j.failed_at,case when j.ambiguous then 'unknown' else 'failed' end)
  ) e(at,kind)
  where e.at between since and now()
 ), totals as (
  select date,count(*) filter(where kind='sent') sent,count(*) filter(where kind='delivered') delivered,
   count(*) filter(where kind='failed') failed,count(*) filter(where kind='unknown') unknown
  from events group by date
 )
 select jsonb_agg(jsonb_build_object('date',start_day+i,'sent',coalesce(t.sent,0),'delivered',coalesce(t.delivered,0),
  'failed',coalesce(t.failed,0),'unknown',coalesce(t.unknown,0)) order by i)
 into notifications from generate_series(0,days-1) i left join totals t on t.date=start_day+i;

 return base||jsonb_build_object('order_activity',activity,'notification_trend',notifications);
end $$;

revoke all on function queue_private.owner_order_activity(uuid,integer,text),
 public.owner_service_orders(uuid,text,text,text,date,integer,text),public.owner_order_overview(uuid),
 public.owner_business_reports(uuid,integer) from public,anon,authenticated,service_role;
grant execute on function public.owner_service_orders(uuid,text,text,text,date,integer,text),
 public.owner_order_overview(uuid),public.owner_business_reports(uuid,integer) to authenticated;
commit;
