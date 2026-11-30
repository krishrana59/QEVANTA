begin;
create function queue_private.require_registration_email() returns void
language plpgsql stable security definer set search_path='' as $$
begin
 if not exists(select from auth.users where id=auth.uid() and email_confirmed_at is not null and nullif(email,'') is not null)
 or not exists(select from jsonb_array_elements(coalesce(auth.jwt()->'amr','[]'::jsonb)) method where method->>'method'='otp')
 then raise exception 'Verify your email with a one-time code before registering a business' using errcode='42501'; end if;
end $$;
revoke all on function queue_private.require_registration_email() from public,anon,authenticated;

create or replace function public.register_queue_business(shop_name text,area_name text,category_name text,
 service_name text,service_minutes integer,service_price integer,registration_key uuid default gen_random_uuid()) returns uuid language plpgsql security definer set search_path='' as $$
declare shop uuid;
begin
  perform queue_private.require_registration_email();
  perform pg_advisory_xact_lock(hashtextextended(auth.uid()::text||registration_key::text,0));
  select o.business_id into shop from public.business_owners o where o.owner_id=auth.uid() and o.registration_key=register_queue_business.registration_key;
  if found then return shop; end if;
  insert into public.businesses(name,area,category) values(trim(shop_name),trim(area_name),category_name) returning id into shop;
  insert into public.business_owners values(shop,auth.uid(),registration_key);
  insert into public.queues(business_id) values(shop);
  insert into public.services(business_id,name,minutes,price) values(shop,trim(service_name),service_minutes,service_price);
  perform queue_private.changed(shop,'registered');
  return shop;
end $$;

create or replace function public.register_order_business(shop_name text,area_name text,category_name text,request_key uuid) returns uuid
language plpgsql security definer set search_path='' as $$
declare shop uuid;
begin
 perform queue_private.require_registration_email();
 perform pg_advisory_xact_lock(hashtextextended(auth.uid()::text||request_key::text,0));
 select business_id into shop from public.business_owners where owner_id=auth.uid() and registration_key=request_key;
 if found then return shop; end if;
 insert into public.businesses(name,area,category) values(trim(shop_name),trim(area_name),null) returning id into shop;
 insert into public.business_owners values(shop,auth.uid(),request_key);
 update queue_private.order_settings set category=category_name::queue_private.order_category where business_id=shop;
 return shop;
end $$;

create or replace function public.onboard_business(request_key uuid,details jsonb) returns uuid language plpgsql security definer set search_path='' as $$
declare id uuid; cat text:=details->>'category'; qcat text; ocat text;
begin
 perform queue_private.require_registration_email();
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
commit;
