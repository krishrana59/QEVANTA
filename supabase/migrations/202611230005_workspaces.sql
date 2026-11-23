begin;
create function queue_private.shop_category(category text, orders text) returns text language sql immutable set search_path='' as $$
 select case category when 'Barbershops' then 'Barber & Salon' when 'Salons' then 'Barber & Salon'
 when 'Tailors' then 'Boutique & Tailoring' when 'Boutiques' then 'Boutique & Tailoring' when 'Bike repair' then 'Bike & Motorcycle Repair'
 when 'Appliance repair' then 'Appliance Repair' when 'Clinics' then 'Clinic' when 'Restaurants' then 'Restaurant'
 else case when orders='Other Service Businesses' then 'Other Services' else orders end end
$$;
create function public.save_shop_profile(shop uuid,about text,street text,contact_info text,opens_at time,closes_at time,zone text)
returns void language plpgsql security definer set search_path='' as $$
begin
 perform queue_private.require_owner(shop);perform queue_private.limit_notification_changes();
 if nullif(trim(about),'') is null or nullif(trim(street),'') is null or nullif(trim(contact_info),'') is null
 or not exists(select from pg_timezone_names where name=zone) then raise exception 'Complete all public profile fields and choose a valid timezone';end if;
 update queue_private.business_profiles set description=trim(about),address=trim(street),
 opens=opens_at,closes=closes_at where business_id=shop;
 update public.queues set opens=opens_at,closes=closes_at,timezone=zone,revision=revision+1 where business_id=shop;
 update queue_private.order_settings set timezone=zone,contact=trim(contact_info) where business_id=shop;
end $$;
create or replace function public.save_queue_service(shop uuid,service uuid,label text,duration integer,rupees integer,enabled boolean)
returns uuid language plpgsql security definer set search_path='' as $$
begin
  perform queue_private.require_owner(shop);
  perform 1 from public.queues where business_id=shop for update;
  if service is null then
    insert into public.services(business_id,name,minutes,price,available) values(shop,trim(label),duration,rupees,enabled) returning id into service;
  else
    update public.services set name=trim(label),minutes=duration,price=rupees,available=enabled where id=service and business_id=shop;
    if not found then raise exception 'Unknown service'; end if;
  end if;
  if exists(select from public.queues where business_id=shop) then perform queue_private.changed(shop,'services_changed');end if;
  return service;
end $$;
create function public.onboard_business(request_key uuid,details jsonb) returns uuid language plpgsql security definer set search_path='' as $$
declare id uuid; cat text:=details->>'category'; qcat text; ocat text;
begin
 perform queue_private.verified_identity();
 if request_key is null then raise exception 'Registration key required';end if;
 perform pg_advisory_xact_lock(hashtextextended(auth.uid()::text||request_key::text,0));
 select business_id into id from public.business_owners where owner_id=auth.uid() and registration_key=request_key;
 if found then return id;end if;
 qcat:=case cat when 'Barber & Salon' then 'Barbershops' when 'Clinic' then 'Clinics' when 'Restaurant' then 'Restaurants' end;
 if qcat is not null then
 id:=public.register_queue_business(details->>'name',details->>'area',qcat,details->>'service',(details->>'minutes')::int,0,request_key);
 else
 ocat:=case when cat='Other Services' then 'Other Service Businesses' else cat end;
 id:=public.register_order_business(details->>'name',details->>'area',ocat,request_key);
 perform public.save_queue_service(id,null,details->>'service',(details->>'minutes')::int,0,true);
 end if;
 perform public.save_shop_profile(id,details->>'description',details->>'address',details->>'contact',(details->>'opens')::time,(details->>'closes')::time,details->>'zone');
 perform queue_private.audit_entry(id,'onboarded',cat);return id;
end $$;
create function public.public_business(shop uuid) returns jsonb language sql stable security definer set search_path='' as $$
 select jsonb_build_object('id',b.id,'name',b.name,'area',b.area,'category',queue_private.shop_category(b.category,o.category::text),
 'description',p.description,'address',p.address,'contact',o.contact,'opens',coalesce(q.opens,p.opens),'closes',coalesce(q.closes,p.closes),
 'zone',coalesce(q.timezone,o.timezone),'queue',q.business_id is not null,'suspended',s.suspended,
 'services',coalesce((select jsonb_agg(jsonb_build_object('name',v.name,'minutes',v.minutes) order by v.name) from public.services v where v.business_id=b.id and v.available),'[]'))
 from public.businesses b join queue_private.business_profiles p on p.business_id=b.id join queue_private.subscriptions s on s.business_id=b.id
 join queue_private.order_settings o on o.business_id=b.id left join public.queues q on q.business_id=b.id where b.id=shop
$$;
create function public.tenant_workspaces() returns jsonb language sql stable security definer set search_path='' as $$
 select coalesce(jsonb_agg(jsonb_build_object('id',b.id,'name',b.name,'role',queue_private.tenant_role(b.id)) order by b.name,b.id),'[]')
 from public.businesses b join (
 select business_id from public.business_owners where owner_id=auth.uid()
 union select business_id from queue_private.staff where user_id=auth.uid()
 ) membership on membership.business_id=b.id where queue_private.tenant_role(b.id) is not null
$$;
create function public.tenant_summary(shop uuid) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare r text:=queue_private.tenant_role(shop); profile jsonb:=public.public_business(shop);
begin
 if r is null then raise exception 'Workspace access required' using errcode='42501';end if;
 return (select jsonb_build_object('role',r,'profile',profile,'plan',to_jsonb(p),'usage',jsonb_build_object('tokens',u.tokens,'orders',u.orders),
 'catalog',case when r='owner' then coalesce((select jsonb_agg(to_jsonb(v) order by v.name) from public.services v where v.business_id=shop),'[]'::jsonb) else '[]'::jsonb end,
 'staff',case when r='owner' then coalesce((select jsonb_agg(jsonb_build_object('id',st.user_id,'role',st.role,'suffix',right(u.phone,4)) order by st.user_id)
 from queue_private.staff st join auth.users u on u.id=st.user_id where st.business_id=shop),'[]'::jsonb) else '[]'::jsonb end,
 'checklist',jsonb_build_object('Public profile',profile->>'description'<>'' and profile->>'contact'<>'' and profile->>'address'<>'',
 'Service catalog',jsonb_array_length(profile->'services')>0,'Hours and timezone',profile->>'zone' is not null,
 'Workflow configured',case when (profile->>'queue')::boolean then exists(select from public.queue_events where business_id=shop and kind in ('configured','open'))
 else exists(select from queue_private.order_settings where business_id=shop and length(pickup)>0) end))
 from queue_private.subscriptions s join queue_private.plans p on p.code=s.plan join queue_private.tenant_usage u using(business_id) where s.business_id=shop);
end $$;
create function public.business_analytics(shop uuid,days int) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare allowance int; zone text; since timestamptz;
begin
 perform queue_private.require_access(shop,array['owner','analyst']);
 select p.analytics_days,coalesce(q.timezone,o.timezone) into allowance,zone from queue_private.subscriptions s
 join queue_private.plans p on p.code=s.plan join queue_private.order_settings o using(business_id) left join public.queues q using(business_id) where s.business_id=shop;
 if days is null or days<1 or days>allowance then raise exception 'Analytics range unavailable on this plan';end if;
 since:=(((now() at time zone zone)::date-days+1)::timestamp at time zone zone);
 return (with visits as materialized (select * from public.queue_tokens where business_id=shop and created_at>=since),
 orders as materialized (select * from queue_private.order_overview where business_id=shop and created_at>=since),
 deliveries as materialized (select case when status='dead_letter' and last_error ilike '%unconfirmed%' then 'unknown' else status end status from queue_private.notify_deliveries where business_id=shop and created_at>=since),
 volumes as (select (created_at at time zone zone)::date as day,count(*) n from visits group by 1),
 weeks as (select date_trunc('week',day)::date as week,sum(n) n from volumes group by 1)
 select jsonb_build_object('days',days,'zone',zone,'visits',count(*),'served',count(*) filter(where status='completed'),
 'wait',round(avg(extract(epoch from (called_at-created_at))/60) filter(where called_at is not null),1),
 'duration',round(avg(extract(epoch from (ended_at-started_at))/60) filter(where status='completed'),1),
 'abandonment',round(100.0*count(*) filter(where status='cancelled')/nullif(count(*),0),1),
 'no_show',round(100.0*count(*) filter(where status='skipped')/nullif(count(*),0),1),
 'peak',(select extract(hour from created_at at time zone zone)::int from visits group by 1 order by count(*) desc,1 limit 1),
 'daily',coalesce((select jsonb_object_agg(day,n) from volumes),'{}'),
 'weekly',coalesce((select jsonb_object_agg(week,n) from weeks),'{}'),
 'orders',(select count(*) from orders),'completed',(select count(*) from orders where kind='complete'),
 'overdue',(select count(*) from orders where overdue),'order_hours',(select round(avg(extract(epoch from (completed_at-created_at))/3600),1) from orders),
 'notifications',(select count(*) from deliveries),'unknown',(select count(*) from deliveries where status='unknown'),
 'success',(select round(100.0*count(*) filter(where status='delivered')/nullif(count(*) filter(where status in ('delivered','failed','dead_letter')),0),1) from deliveries),
 'failure',(select round(100.0*count(*) filter(where status in ('failed','dead_letter'))/nullif(count(*) filter(where status in ('delivered','failed','dead_letter')),0),1) from deliveries)) from visits);
end $$;
create function queue_private.admin_access() returns void language plpgsql stable set search_path='' as $$
begin
 if not exists(select from queue_private.platform_admins where user_id=auth.uid()) then raise exception 'Platform administrator required' using errcode='42501';end if;
 perform queue_private.verified_phone_fingerprint();
end $$;
create function public.set_suspension(shop uuid,disabled boolean,reason text) returns void language plpgsql security definer set search_path='' as $$
begin
 perform queue_private.admin_access();perform queue_private.limit_notification_changes();
 if length(trim(reason)) not between 3 and 180 or reason is null then raise exception 'Provide a short operational reason';end if;
 perform 1 from public.queues where business_id=shop for update;
 update queue_private.subscriptions set suspended=disabled,updated_at=now() where business_id=shop and suspended<>disabled;
 if not found then return;end if;
 if disabled then
 update public.queues set state='closed',revision=revision+1 where business_id=shop;
 update queue_private.notify_deliveries set status='suppressed',last_error='Business suspended' where business_id=shop and status in ('pending','retry','claimed');
 end if;
 perform queue_private.audit_entry(shop,case when disabled then 'suspended' else 'reactivated' end,trim(reason));
end $$;
create function queue_private.block_suspended_notice() returns trigger language plpgsql set search_path='' as $$
begin
 if exists(select from queue_private.subscriptions where business_id=new.business_id and suspended) then return null;end if;
 return new;
end $$;
create trigger suspended_notices before insert on queue_private.notify_deliveries for each row execute function queue_private.block_suspended_notice();
create function public.platform_health() returns jsonb language sql stable security definer set search_path='' as $$
 select jsonb_build_object('schema',5,'migrated',to_regprocedure('queue_private.prepare_notification(uuid,uuid)') is not null
 and to_regprocedure('queue_private.check_queue_open()') is not null,'worker',public.notification_runtime(),
 'failed_day',(select count(*) from queue_private.notify_deliveries where failed_at>=now()-interval '24 hours' and status in ('failed','dead_letter')),
 'due',(select count(*) from queue_private.notify_deliveries where scheduled_at<=now() and status in ('pending','retry')))
$$;
create function public.platform_overview(page_no int) returns jsonb language plpgsql stable security definer set search_path='' as $$
begin
 perform queue_private.admin_access();
 if page_no is null or page_no not between 0 and 1000000 then raise exception 'Invalid page';end if;
 return jsonb_build_object('count',(select count(*) from public.businesses),
 'tokens',(select coalesce(sum(tokens),0) from queue_private.tenant_usage),'orders',(select coalesce(sum(orders),0) from queue_private.tenant_usage),
 'denied',(select count(*) from queue_private.platform_audit where kind='invite_denied' and at>=now()-interval '24 hours'),
 'health',public.platform_health(),'businesses',coalesce((select jsonb_agg(to_jsonb(x) order by name,id) from
 (select b.id,b.name,s.plan,s.suspended,(p.address<>'' and o.contact<>'' and p.description<>'') as profiled,u.tokens,u.orders
 from public.businesses b join queue_private.subscriptions s on s.business_id=b.id join queue_private.business_profiles p using(business_id)
 join queue_private.tenant_usage u using(business_id) join queue_private.order_settings o using(business_id) order by b.name,b.id limit 25 offset page_no*25) x),'[]'),
 'failures',coalesce((select jsonb_agg(to_jsonb(f) order by failed_at desc) from (select business_id,reference,status,last_error,failed_at from queue_private.notify_deliveries
 where status in ('failed','dead_letter') order by failed_at desc limit 25) f),'[]'),
 'audit',coalesce((select jsonb_agg(to_jsonb(a) order by id desc) from (select id,business_id,actor,kind,detail,at from queue_private.platform_audit order by id desc limit 50) a),'[]'));
end $$;
create index notification_failure_time on queue_private.notify_deliveries(failed_at desc) where status in ('failed','dead_letter');
revoke all on all functions in schema queue_private from public,anon,authenticated;
do $$ declare f regprocedure;begin
 for f in select oid::regprocedure from pg_proc where pronamespace='public'::regnamespace and proname in ('save_shop_profile','onboard_business',
 'public_business','tenant_workspaces','tenant_summary','business_analytics','set_suspension','platform_health','platform_overview') loop
 execute format('revoke all on function %s from public,anon,authenticated',f);
 if f::oid='public.platform_health()'::regprocedure then execute format('grant execute on function %s to service_role',f);
 else execute format('grant execute on function %s to authenticated',f);end if;
 end loop;
end $$;
grant execute on function public.public_business(uuid) to anon;
commit;
