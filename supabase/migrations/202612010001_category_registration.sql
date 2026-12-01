begin;
update queue_private.order_settings o set category='Boutique & Tailoring'
from public.businesses b where b.id=o.business_id and b.category in ('Boutiques','Tailors');
alter table public.businesses drop constraint businesses_category_check;
update public.businesses set category='Boutique & Tailoring' where category in ('Boutiques','Tailors');
alter table public.businesses add constraint businesses_category_check check
  (category in ('Barbershops','Salons','Boutique & Tailoring','Bike repair','Appliance repair','Clinics','Restaurants'));
alter table queue_private.business_profiles add column owner_name text check(length(trim(owner_name)) between 1 and 80),
  alter column opens drop not null, alter column closes drop not null;


create function queue_private.queue_category(label text) returns boolean language sql immutable set search_path='' as $$
 select coalesce(label in ('Barbershops','Salons','Clinics','Restaurants'),false)
$$;
revoke all on function queue_private.queue_category(text) from public,anon,authenticated;

create or replace function queue_private.shop_category(category text, orders text) returns text language sql immutable set search_path='' as $$
 select case category when 'Barbershops' then 'Barber' when 'Salons' then 'Salon'
 when 'Boutique & Tailoring' then 'Boutique & Tailoring' when 'Bike repair' then 'Bike & Motorcycle Repair'
 when 'Appliance repair' then 'Appliance Repair' when 'Clinics' then 'Clinic' when 'Restaurants' then 'Restaurant'
 else case when orders='Other Service Businesses' then 'Other Services' else orders end end
$$;
create or replace function public.save_shop_profile(shop uuid,about text,street text,contact_info text,opens_at time,closes_at time,zone text)
returns void language plpgsql security definer set search_path='' as $$
begin
 perform queue_private.require_owner(shop);perform queue_private.limit_notification_changes();
 if nullif(trim(street),'') is null or nullif(trim(contact_info),'') is null
 or not exists(select from pg_timezone_names where name=zone) then raise exception 'Complete all public profile fields and choose a valid timezone';end if;
 if (opens_at is null)<>(closes_at is null) or (opens_at is null and exists(select from public.businesses where id=shop and queue_private.queue_category(category))) then raise exception 'Supply both opening and closing times'; end if;
 update queue_private.business_profiles set description=trim(coalesce(about,'')),address=trim(street),
 opens=opens_at,closes=closes_at where business_id=shop;
 update public.queues set opens=opens_at,closes=closes_at,timezone=zone,revision=revision+1 where business_id=shop and exists(select from public.businesses where id=shop and queue_private.queue_category(category));
 update queue_private.order_settings set timezone=zone,contact=trim(contact_info) where business_id=shop;
end $$;
create or replace function public.onboard_business(request_key uuid,details jsonb) returns uuid language plpgsql security definer set search_path='' as $$
declare id uuid; cat text:=details->>'category'; qcat text; ocat text;
begin
 perform queue_private.require_registration_session();
 if request_key is null then raise exception 'Registration key required';end if;
 perform pg_advisory_xact_lock(hashtextextended(auth.uid()::text||request_key::text,0));
 select business_id into id from public.business_owners where owner_id=auth.uid() and registration_key=request_key;
 if found then return id;end if;
 if coalesce(length(trim(details->>'owner_name')),0) not between 1 and 80 then raise exception 'Enter the owner name'; end if;
 if coalesce(regexp_replace(details->>'contact','[ ()-]','','g'),'') !~ '^\+?[1-9][0-9]{6,14}$' then raise exception 'Enter a valid contact phone'; end if;
 qcat:=case cat when 'Barber' then 'Barbershops' when 'Salon' then 'Salons' when 'Barber & Salon' then 'Barbershops' when 'Clinic' then 'Clinics' when 'Restaurant' then 'Restaurants' end;
 if qcat is not null then
 id:=public.register_queue_business(details->>'name',coalesce(nullif(trim(details->>'area'),''),left(trim(details->>'address'),80)),qcat,details->>'service',(details->>'minutes')::int,0,request_key);
 else
 ocat:=case when cat='Other Services' then 'Other Service Businesses' else cat end;
 id:=public.register_order_business(details->>'name',coalesce(nullif(trim(details->>'area'),''),left(trim(details->>'address'),80)),ocat,request_key);

 end if;
 update queue_private.business_profiles set owner_name=trim(details->>'owner_name') where business_id=id;
 perform public.save_shop_profile(id,details->>'description',details->>'address',details->>'contact',case when qcat is not null then (details->>'opens')::time end,case when qcat is not null then (details->>'closes')::time end,coalesce(details->>'zone','Asia/Kolkata'));
 perform queue_private.audit_entry(id,'onboarded',cat);return id;
end $$;
revoke execute on function public.register_queue_business(text,text,text,text,integer,integer,uuid),public.register_order_business(text,text,text,uuid) from public,anon,authenticated;

create or replace function public.public_business(shop uuid) returns jsonb language sql stable security definer set search_path='' as $$
 select jsonb_build_object('id',b.id,'name',b.name,'area',b.area,'category',queue_private.shop_category(b.category,o.category::text),
 'description',p.description,'address',p.address,'contact',o.contact,'opens',case when queue_private.queue_category(b.category) and q.business_id is not null then q.opens else p.opens end,'closes',case when queue_private.queue_category(b.category) and q.business_id is not null then q.closes else p.closes end,
 'zone',case when queue_private.queue_category(b.category) then coalesce(q.timezone,o.timezone) else o.timezone end,'queue',queue_private.queue_category(b.category) and q.business_id is not null,'has_queue',q.business_id is not null,'suspended',s.suspended,
 'services',coalesce((select jsonb_agg(jsonb_build_object('name',v.name,'minutes',v.minutes) order by v.name) from public.services v where v.business_id=b.id and v.available),'[]'))
 from public.businesses b join queue_private.business_profiles p on p.business_id=b.id join queue_private.subscriptions s on s.business_id=b.id
 join queue_private.order_settings o on o.business_id=b.id left join public.queues q on q.business_id=b.id where b.id=shop
$$;
create or replace function public.tenant_summary(shop uuid) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare r text:=queue_private.tenant_role(shop); profile jsonb:=public.public_business(shop);
begin
 if r is null then raise exception 'Workspace access required' using errcode='42501';end if;
 return (select jsonb_build_object('role',r,'profile',profile,'plan',to_jsonb(p),'usage',jsonb_build_object('tokens',u.tokens,'orders',u.orders),
 'catalog',case when r='owner' then coalesce((select jsonb_agg(to_jsonb(v) order by v.name) from public.services v where v.business_id=shop),'[]'::jsonb) else '[]'::jsonb end,
 'staff',case when r='owner' then coalesce((select jsonb_agg(jsonb_build_object('id',st.user_id,'role',st.role,'suffix',right(u.phone,4)) order by st.user_id)
 from queue_private.staff st join auth.users u on u.id=st.user_id where st.business_id=shop),'[]'::jsonb) else '[]'::jsonb end,
 'has_orders',exists(select from queue_private.service_orders where business_id=shop),
 'checklist',jsonb_build_object('Public profile',profile->>'contact'<>'' and profile->>'address'<>'',

 'Workflow configured',case when (profile->>'queue')::boolean then exists(select from public.queue_events where business_id=shop and kind in ('configured','open'))
 else exists(select from queue_private.order_settings where business_id=shop and length(pickup)>0) end) || case when (profile->>'queue')::boolean then jsonb_build_object('Service catalog',jsonb_array_length(profile->'services')>0,'Hours and timezone',profile->>'opens' is not null) else '{}'::jsonb end)
 from queue_private.subscriptions s join queue_private.plans p on p.code=s.plan join queue_private.tenant_usage u using(business_id) where s.business_id=shop);
end $$;
create or replace function public.queue_directory() returns jsonb language sql stable security definer set search_path='' as $$
 select coalesce(jsonb_agg(to_jsonb(b) || jsonb_build_object(
   'category',coalesce(b.category,case settings.category::text when 'Bike & Motorcycle Repair' then 'Bike repair' when 'Appliance Repair' then 'Appliance repair' when 'Boutique & Tailoring' then 'Boutique & Tailoring' else 'Other Services' end),
   'queue_primary',queue_private.queue_category(b.category),'state',q.state,'owned',coalesce(queue_private.tenant_role(b.id) in ('owner','operator'),false),
   'visited',exists(select from public.queue_tokens t where t.customer_id=auth.uid() and t.business_id=b.id),
   'active_visit',exists(select from public.queue_tokens t where t.customer_id=auth.uid() and t.business_id=b.id and t.ended_at is null),
   'services',coalesce((select jsonb_agg(to_jsonb(s) order by s.name) from public.services s where s.business_id=b.id and s.available),'[]'::jsonb)
 ) order by b.name,b.id),'[]'::jsonb) from public.businesses b join queue_private.order_settings settings on settings.business_id=b.id left join public.queues q on q.business_id=b.id
 join public.business_owners o on o.business_id=b.id
$$;

create or replace function public.order_workspaces() returns jsonb language sql stable security definer set search_path='' as $$
 select coalesce(jsonb_agg(to_jsonb(s)||jsonb_build_object('manager',m.owner_id=auth.uid(),'name',b.name,'workflows',(
 select jsonb_object_agg(cat,(select jsonb_agg(st.label order by st.position) from queue_private.order_stages st
 where st.workflow_id=queue_private.order_workflow(s.business_id,cat))) from unnest(enum_range(null::queue_private.order_category)) cat
 )) order by b.name,b.id),'[]') from queue_private.order_settings s join public.businesses b on b.id=s.business_id
 join public.business_owners m on m.business_id=b.id where queue_private.tenant_role(b.id) in ('owner','operator') and (not queue_private.queue_category(b.category) or exists(select from queue_private.service_orders so where so.business_id=b.id))
$$;

create or replace function queue_private.order_category_for(label text) returns queue_private.order_category
language sql immutable set search_path='' as $$
 select (case when label='Boutique & Tailoring' then 'Boutique & Tailoring'
 when label='Bike repair' then 'Bike & Motorcycle Repair' when label='Appliance repair' then 'Appliance Repair'
 else 'Other Service Businesses' end)::queue_private.order_category
$$;
commit;
