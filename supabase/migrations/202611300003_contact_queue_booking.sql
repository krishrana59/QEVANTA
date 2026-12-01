begin;
-- Unverified contact details never become a verified identity or notification recipient.
alter table public.queue_tokens alter column verification_id drop not null,
  add column contact_fingerprint bytea, add column customer_name text;
update public.queue_tokens t set contact_fingerprint=v.fingerprint
from queue_private.customer_verifications v where t.verification_id=v.id;
alter table public.queue_tokens alter column contact_fingerprint set not null;
create unique index queue_active_contact on public.queue_tokens(business_id,contact_fingerprint)
  where status in ('waiting','called','serving');
create index queue_recent_contact on public.queue_tokens(business_id,contact_fingerprint,created_at);

create function queue_private.admit_customer(shop uuid, service uuid, request_key uuid, display_name text,
  fp bytea, identity_id uuid) returns uuid language plpgsql set search_path='' as $$
declare q public.queues; s public.services; ticket uuid; seq bigint;
begin
  if auth.uid() is null or request_key is null then raise exception 'A booking session is required'; end if;
  perform pg_advisory_xact_lock(hashtextextended(auth.uid()::text,42));
  select * into strict q from public.queues where business_id=shop for update;
  select id into ticket from public.queue_tokens where business_id=shop and customer_id=auth.uid() and request_id=request_key;
  if found then return ticket; end if;
  if exists(select from public.queue_tokens where business_id=shop and (contact_fingerprint=fp or customer_id=auth.uid())
    and status in ('waiting','called','serving')) then raise exception 'An active token already exists for this phone or session at this shop'; end if;
  if display_name is not null and ((select count(*) from public.queue_tokens where customer_id=auth.uid() and created_at>now()-interval '15 minutes')>=5
    or (select count(*) from public.queue_tokens where business_id=shop and contact_fingerprint=fp and created_at>now()-interval '15 minutes')>=5)
    then raise exception 'Too many bookings. Try again in 15 minutes'; end if;
  if q.state<>'open' or not queue_private.within_hours(q) then raise exception 'Queue is not accepting customers'; end if;
  if (select count(*) from public.queue_tokens where business_id=shop and status in ('waiting','called','serving'))>=q.capacity
    then raise exception 'Queue is full'; end if;
  select * into s from public.services where id=service and business_id=shop and available;
  if not found then raise exception 'Service is unavailable'; end if;
  update public.queues set last_number=last_number+1 where business_id=shop returning last_number into seq;
  insert into public.queue_tokens(business_id,customer_id,verification_id,contact_fingerprint,customer_name,request_id,number,service_id,service_name,minutes)
    values(shop,auth.uid(),identity_id,fp,display_name,request_key,seq,s.id,s.name,s.minutes) returning id into ticket;
  perform queue_private.changed(shop,'joined',ticket);
  return ticket;
end $$;
revoke all on function queue_private.admit_customer(uuid,uuid,uuid,text,bytea,uuid) from public,anon,authenticated;

create or replace function public.join_queue(shop uuid,service uuid,request_key uuid) returns uuid
language sql security definer set search_path='' as $$
  select queue_private.admit_customer(shop,service,request_key,null,queue_private.verified_phone_fingerprint(),queue_private.verified_identity())
$$;

create function public.join_contact_queue(shop uuid,service uuid,request_key uuid,customer_name text,mobile text) returns uuid
language plpgsql security definer set search_path='' as $$
declare digits text:=regexp_replace(trim(mobile),'[ ()-]','','g'); fp bytea; identity_id uuid;
begin
  if nullif(trim(customer_name),'') is null or length(trim(customer_name))>80 then raise exception 'Enter your name (up to 80 characters)'; end if;
  if digits is null or digits !~ '^(\+?91)?[6-9][0-9]{9}$' then raise exception 'Enter a valid Indian mobile number'; end if;
  digits:='91'||right(digits,10);
  fp:=queue_private.phone_fingerprint(digits);
  if exists(select from auth.users where id=auth.uid() and phone_confirmed_at is not null and ltrim(phone,'+')=digits)
    and exists(select from jsonb_array_elements(auth.jwt()->'amr') m where m->>'method'='otp')
    then identity_id:=queue_private.verified_identity(); end if;
  return queue_private.admit_customer(shop,service,request_key,trim(customer_name),fp,identity_id);
end $$;
revoke all on function public.join_contact_queue(uuid,uuid,uuid,text,text) from public,anon;
grant execute on function public.join_contact_queue(uuid,uuid,uuid,text,text) to authenticated;
create or replace function public.queue_snapshot(shop uuid,history_page int default 0) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare q public.queues; owner_access boolean; result jsonb;
begin
 select * into q from public.queues where business_id=shop;
 if not found then raise exception 'Business queue not found'; end if;
 owner_access:=coalesce(queue_private.tenant_role(shop) in ('owner','operator'),false);
 with visible as (
   select id,number,customer_name,service_name,minutes,status,arrival,started_at,skip_after,ended_at,customer_id=auth.uid() as mine
    from public.queue_tokens where business_id=shop and (owner_access or customer_id=auth.uid())
 ), past as (
   select * from visible where ended_at is not null order by ended_at desc,number desc
   limit 25 offset (greatest(0,history_page)::bigint*25)
 )
 select jsonb_build_object(
  'business',(select to_jsonb(b) from public.businesses b where b.id=shop),
  'queue',to_jsonb(q),'owner',owner_access,'manager',queue_private.tenant_role(shop)='owner','within_hours',queue_private.within_hours(q),'server_time',now(),
  'services',coalesce((select jsonb_agg(to_jsonb(s) order by s.name,s.id) from public.services s where s.business_id=shop and (owner_access or available)),'[]'::jsonb),
  'workload',coalesce((select jsonb_agg(jsonb_build_object('number',number,'minutes',minutes,'status',status,'started_at',started_at,'skip_after',skip_after) order by number)
    from public.queue_tokens where business_id=shop and status in ('waiting','called','serving')),'[]'::jsonb),
  'tokens',coalesce((select jsonb_agg(to_jsonb(v) order by number) from visible v where ended_at is null),'[]'::jsonb),
  'history',coalesce((select jsonb_agg(to_jsonb(p) order by ended_at desc,number desc) from past p),'[]'::jsonb),
  'history_count',(select count(*) from visible where ended_at is not null)
 ) into result;
 return result;
end $$;
commit;
