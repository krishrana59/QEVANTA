begin;
create function queue_private.verified_identity() returns uuid language plpgsql security definer
set search_path='' as $$
declare confirmed text; identity_id uuid;
begin
  select regexp_replace(phone,'^\+','') into confirmed from auth.users
   where id=auth.uid() and phone_confirmed_at is not null and phone is not null;
  if confirmed is null or confirmed !~ '^[1-9][0-9]{6,14}$' or not exists(
    select 1 from jsonb_array_elements(coalesce(auth.jwt()->'amr','[]'::jsonb)) m where m->>'method'='otp'
  ) then raise exception 'Verify your phone with SMS OTP first'; end if;
  insert into queue_private.customer_verifications(fingerprint)
    select sha256(convert_to(secret::text || confirmed,'UTF8')) from queue_private.identity_salt
    on conflict(fingerprint) do update set verified_at=now() returning id into identity_id;
  insert into public.notification_preferences(customer_id) values(auth.uid()) on conflict do nothing;
  return identity_id;
end $$;

create function queue_private.require_owner(shop uuid) returns void language plpgsql stable set search_path='' as $$
begin
  if not exists(select from public.business_owners where business_id=shop and owner_id=auth.uid())
  then raise exception 'Business owner access required' using errcode='42501'; end if;
end $$;
create function queue_private.changed(shop uuid,kind text,token uuid default null) returns void language sql set search_path='' as $$
  insert into public.queue_events(business_id,kind,token_id) values(shop,kind,token);
  update public.queues set revision=revision+1 where business_id=shop;
$$;
create function queue_private.within_hours(q public.queues) returns boolean language sql stable set search_path='' as $$
  select case when q.opens=q.closes then true when q.opens<q.closes then t>=q.opens and t<q.closes
    else t>=q.opens or t<q.closes end from (select (now() at time zone q.timezone)::time t) local_clock
$$;
create function public.register_queue_business(shop_name text,area_name text,category_name text,
 service_name text,service_minutes integer,service_price integer,registration_key uuid default gen_random_uuid()) returns uuid language plpgsql security definer set search_path='' as $$
declare shop uuid;
begin
  perform queue_private.verified_identity();
  select o.business_id into shop from public.business_owners o where o.owner_id=auth.uid() and o.registration_key=register_queue_business.registration_key;
  if found then return shop; end if;
  insert into public.businesses(name,area,category) values(trim(shop_name),trim(area_name),category_name) returning id into shop;
  insert into public.business_owners values(shop,auth.uid(),registration_key);
  insert into public.queues(business_id) values(shop);
  insert into public.services(business_id,name,minutes,price) values(shop,trim(service_name),service_minutes,service_price);
  perform queue_private.changed(shop,'registered');
  return shop;
end $$;

create function public.configure_queue(shop uuid,max_capacity integer,provider_count integer,grace integer,
 opens_at time,closes_at time,zone text) returns void language plpgsql security definer set search_path='' as $$
begin
  perform queue_private.require_owner(shop);
  perform 1 from public.queues where business_id=shop for update;
  if not exists(select from pg_timezone_names where name=zone) then raise exception 'Unknown timezone'; end if;
  if max_capacity<(select count(*) from public.queue_tokens where business_id=shop and status in ('waiting','called','serving'))
   or provider_count<(select count(*) from public.queue_tokens where business_id=shop and status in ('called','serving'))
  then raise exception 'Finish active visits before reducing capacity below current use'; end if;
  update public.queues set capacity=max_capacity,providers=provider_count,grace_minutes=grace,opens=opens_at,closes=closes_at,timezone=zone where business_id=shop;
  perform queue_private.changed(shop,'configured');
end $$;
create function public.save_queue_service(shop uuid,service uuid,label text,duration integer,rupees integer,enabled boolean)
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
  perform queue_private.changed(shop,'services_changed');
  return service;
end $$;
create function public.set_queue_state(shop uuid,desired text,expected text) returns void language plpgsql security definer set search_path='' as $$
begin
  perform queue_private.require_owner(shop);
  if (expected,desired) not in (('closed','open'),('open','paused'),('paused','open'),('paused','closed'),('open','closed'))
    then raise exception 'Invalid queue transition'; end if;
  update public.queues set state=desired where business_id=shop and state=expected;
  if not found then raise exception 'Queue changed. Refresh and try again'; end if;
  perform queue_private.changed(shop,desired);
  if expected='paused' and desired='open' then
    while queue_private.call_next(shop) is not null loop
      -- Fill each newly available provider slot in FIFO order.
    end loop;
  end if;
end $$;

create function public.join_queue(shop uuid,service uuid,request_key uuid) returns uuid language plpgsql security definer set search_path='' as $$
declare q public.queues; s public.services; identity_id uuid; ticket uuid; seq bigint;
begin
  select * into strict q from public.queues where business_id=shop for update;
  identity_id:=queue_private.verified_identity();
  select id into ticket from public.queue_tokens where business_id=shop and customer_id=auth.uid() and request_id=request_key;
  if found then return ticket; end if;
  if exists(select from public.queue_tokens where business_id=shop and (verification_id=identity_id or customer_id=auth.uid()) and status in ('waiting','called','serving'))
    then raise exception 'An active token already exists for this phone and shop'; end if;
  if q.state<>'open' or not queue_private.within_hours(q) then raise exception 'Queue is not accepting customers'; end if;
  if (select count(*) from public.queue_tokens where business_id=shop and status in ('waiting','called','serving'))>=q.capacity
    then raise exception 'Queue is full'; end if;
  select * into s from public.services where id=service and business_id=shop and available;
  if not found then raise exception 'Service is unavailable'; end if;
  update public.queues set last_number=last_number+1 where business_id=shop returning last_number into seq;
  insert into public.queue_tokens(business_id,customer_id,verification_id,request_id,number,service_id,service_name,minutes)
    values(shop,auth.uid(),identity_id,request_key,seq,s.id,s.name,s.minutes) returning id into ticket;
  perform queue_private.changed(shop,'joined',ticket);
  return ticket;
end $$;

-- Called only with the business queue row locked. A call reserves one provider.
create function queue_private.call_next(shop uuid) returns uuid language plpgsql set search_path='' as $$
declare q public.queues; t public.queue_tokens;
begin
  select * into strict q from public.queues where business_id=shop;
  if q.state<>'open' or (select count(*) from public.queue_tokens where business_id=shop and status in ('called','serving'))>=q.providers then return null; end if;
  select * into t from public.queue_tokens where business_id=shop and status='waiting' order by number limit 1;
  if not found then return null; end if;
  update public.queue_tokens set called_at=now(),skip_after=now()+make_interval(mins=>q.grace_minutes),
    status=case when arrival='arrived' then 'serving' else 'called' end,
    started_at=case when arrival='arrived' then now() end where id=t.id;
  perform queue_private.changed(shop,case when t.arrival='arrived' then 'serving' else 'called' end,t.id);
  return t.id;
end $$;
create function public.serve_queue(shop uuid,action text,ticket uuid) returns void language plpgsql security definer set search_path='' as $$
declare t public.queue_tokens;
begin
  perform queue_private.require_owner(shop);
  perform 1 from public.queues where business_id=shop for update;
  select * into t from public.queue_tokens where id=ticket and business_id=shop;
  if not found then raise exception 'Unknown token'; end if;
  if action='next' then
    if t.status<>'waiting' or t.id is distinct from
      (select id from public.queue_tokens where business_id=shop and status='waiting' order by number limit 1)
     then raise exception 'Queue changed. Refresh the waiting list'; end if;
    if queue_private.call_next(shop) is null then raise exception 'No available provider or queue is not open'; end if;
    return;
  elsif action='start' and t.status='called' then
    update public.queue_tokens set status='serving',arrival='arrived',started_at=now() where id=t.id;
    perform queue_private.changed(shop,'serving',t.id);
    return;
  elsif action='complete' and t.status='serving' then
    update public.queue_tokens set status='completed',ended_at=now() where id=t.id;
  elsif action='skip' and t.status='called' and t.arrival<>'arrived' and clock_timestamp()>=t.skip_after then
    update public.queue_tokens set status='skipped',ended_at=now() where id=t.id;
  else raise exception 'Action unavailable for this token or grace period'; end if;
  perform queue_private.changed(shop,action,t.id);
  perform queue_private.call_next(shop);
end $$;

create function public.customer_queue_action(shop uuid,ticket uuid,action text) returns void language plpgsql security definer set search_path='' as $$
declare t public.queue_tokens;
begin
  perform 1 from public.queues where business_id=shop for update;
  select * into t from public.queue_tokens where id=ticket and business_id=shop and customer_id=auth.uid();
  if not found then raise exception 'Token unavailable' using errcode='42501'; end if;
  if t.status not in ('waiting','called') then raise exception 'This visit can no longer be changed'; end if;
  if action='cancel' then update public.queue_tokens set status='cancelled',ended_at=now() where id=t.id;
  elsif action='on_way' and t.arrival='remote' then update public.queue_tokens set arrival='on_way' where id=t.id;
  elsif action='arrive' and t.arrival<>'arrived' then
    update public.queue_tokens set arrival='arrived',status=case when t.status='called' then 'serving' else 'waiting' end,
      started_at=case when t.status='called' then now() end where id=t.id;
  else raise exception 'Invalid arrival transition'; end if;
  perform queue_private.changed(shop,action,t.id);
  if action='cancel' and t.status='called' then perform queue_private.call_next(shop); end if;
end $$;

revoke all on all functions in schema queue_private from public,anon,authenticated;
-- Supabase may grant new routines to anon/authenticated explicitly by default.
do $$ declare f regprocedure; begin
  for f in select p.oid::regprocedure from pg_proc p join pg_namespace n on p.pronamespace=n.oid
    where n.nspname='public' and p.proname in ('register_queue_business','configure_queue','save_queue_service','set_queue_state','join_queue','serve_queue','customer_queue_action')
  loop execute format('revoke all on function %s from public,anon,authenticated',f);
       execute format('grant execute on function %s to authenticated',f);
  end loop;
end $$;
commit;

