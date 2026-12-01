begin;

-- Permanent account binding and short-lived proof of possession are separate from consent.
create table queue_private.customer_whatsapp_links (
  user_id uuid primary key references auth.users on delete cascade,
  phone text unique not null check (phone ~ '^[+][1-9][0-9]{6,14}$'),
  verified_at timestamptz not null default now()
);
create table queue_private.customer_whatsapp_challenges (
  user_id uuid primary key references auth.users on delete cascade,
  digest bytea unique not null,
  phone text not null,
  email text not null,
  issued_at timestamptz not null default now()
);
alter table queue_private.customer_whatsapp_links enable row level security;
alter table queue_private.customer_whatsapp_challenges enable row level security;
revoke all on queue_private.customer_whatsapp_links,queue_private.customer_whatsapp_challenges from public,anon,authenticated;

create function queue_private.order_customer_number(account uuid) returns text
language sql stable set search_path='' as $$
  select coalesce(l.phone, case when u.phone_confirmed_at is not null and ltrim(u.phone,'+') ~ '^[1-9][0-9]{6,14}$'
    and not exists(select from queue_private.customer_whatsapp_links used where used.phone='+'||ltrim(u.phone,'+'))
    then '+'||ltrim(u.phone,'+') end)
  from auth.users u left join queue_private.customer_whatsapp_links l on l.user_id=u.id and u.email_confirmed_at is not null
  where u.id=account
$$;

create function public.customer_contact_verified() returns boolean language sql stable security definer set search_path='' as $$
  select coalesce(auth.jwt()->>'is_anonymous','false') <> 'true'
    and exists(select from jsonb_array_elements(coalesce(auth.jwt()->'amr','[]')) m where m->>'method'='otp')
    and queue_private.order_customer_number(auth.uid()) is not null
$$;
create function queue_private.order_customer_fingerprint() returns bytea language plpgsql stable set search_path='' as $$
begin
  if not public.customer_contact_verified() then raise exception 'Verify your customer contact first' using errcode='42501'; end if;
  return queue_private.phone_fingerprint(substr(queue_private.order_customer_number(auth.uid()),2));
end $$;

create function public.begin_whatsapp_verification(mobile text) returns text language plpgsql security definer set search_path='' as $$
declare digits text:=regexp_replace(mobile,'[ ()-]','','g'); address text; message text;
begin
  perform queue_private.require_registration_session();
  if digits ~ '^[6-9][0-9]{9}$' then digits:='91'||digits; end if;
  digits:=regexp_replace(digits,'^[+]','');
  if digits is null or digits !~ '^[1-9][0-9]{6,14}$' then raise exception 'Enter a mobile number with country code'; end if;
  perform pg_advisory_xact_lock(hashtextextended(auth.uid()::text,1));
  if public.customer_contact_verified() then raise exception 'This account already has a verified contact'; end if;
  select email into strict address from auth.users where id=auth.uid();
  message:='Link my WhatsApp to Qevanta account '||address||' '||gen_random_uuid()::text;
  insert into queue_private.customer_whatsapp_challenges as c(user_id,digest,phone,email)
  values(auth.uid(),sha256(convert_to(message,'UTF8')),'+'||digits,address)
  on conflict(user_id) do update set digest=excluded.digest,phone=excluded.phone,email=excluded.email,issued_at=now()
  where c.issued_at <= now()-interval '1 minute';
  if not found then raise exception 'Wait one minute before requesting another verification'; end if;
  return message;
end $$;

-- Called only by the service role after the Meta signature and receiving phone ID pass.
create function public.complete_whatsapp_verification(sender text, message text) returns void language plpgsql security definer set search_path='' as $$
declare challenge queue_private.customer_whatsapp_challenges; fp bytea;
begin
  if sender !~ '^[1-9][0-9]{6,14}$' or length(message)>512 then return; end if;
  delete from queue_private.customer_whatsapp_challenges c
  where c.digest=sha256(convert_to(message,'UTF8')) and c.phone='+'||sender
    and c.issued_at>now()-interval '10 minutes'
    and exists(select from auth.users u where u.id=c.user_id and u.email=c.email and u.email_confirmed_at is not null)
  returning c.* into challenge;
  if not found then return; end if;
  insert into queue_private.customer_whatsapp_links(user_id,phone) values(challenge.user_id,challenge.phone) on conflict do nothing;
  if not found then return; end if;
  fp:=queue_private.phone_fingerprint(sender);
  -- A new principal must give fresh consent per business, even for a historical number.
  insert into queue_private.notify_consent_history(business_id,fingerprint,customer_id,channel,enabled,evidence)
    select business_id,fingerprint,customer_id,'whatsapp',false,'Contact linked to a different account'
    from queue_private.notify_contacts where fingerprint=fp and customer_id<>challenge.user_id and 'whatsapp'=any(channels);
  update queue_private.notify_deliveries d set status='suppressed',last_error='Contact identity changed'
    from queue_private.notify_contacts c where d.business_id=c.business_id and d.fingerprint=c.fingerprint and c.fingerprint=fp
    and c.customer_id<>challenge.user_id and d.status in ('claimed','pending','retry');
  update queue_private.notify_contacts set channels='{}' where fingerprint=fp and customer_id<>challenge.user_id;
end $$;

revoke all on function queue_private.order_customer_number(uuid), queue_private.order_customer_fingerprint(),
 public.customer_contact_verified(), public.begin_whatsapp_verification(text),public.complete_whatsapp_verification(text,text) from public,anon,authenticated;
grant execute on function public.customer_contact_verified(), public.begin_whatsapp_verification(text) to authenticated;
grant execute on function public.complete_whatsapp_verification(text,text) to service_role;

create or replace function public.list_service_orders(shop uuid,search_text text,bucket text,stage_name text,due_date date,page integer)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare fp bytea; result jsonb;
begin
 if shop is null then
  fp:=queue_private.order_customer_fingerprint();
 else perform queue_private.require_access(shop,array['owner','operator']);end if;
 if page is null or page<0 or bucket not in ('all','pending','ready','completed','overdue') then raise exception 'Invalid order filter';end if;
 with scoped as materialized (
 select * from queue_private.order_overview v where case when shop is null then v.customer_fingerprint=fp else v.business_id=shop end
 ), filtered as (
 select * from scoped v where (due_date is null or promised_date=due_date) and (stage_name='' or status=stage_name)
 and (search_text='' or strpos(lower('SO-'||order_no||' '||id::text),lower(trim(search_text)))>0
 or (shop is not null and (strpos(lower(customer_name),lower(trim(search_text)))>0 or strpos(customer_phone,trim(search_text))>0)))
 and case bucket when 'pending' then kind<>'complete' when 'ready' then kind='ready' when 'completed' then kind='complete' when 'overdue' then overdue else true end
 ), visible as (select * from filtered order by order_no desc limit 25 offset (page::bigint*25))
 select jsonb_build_object('total',(select count(*) from filtered),
 'counts',(select jsonb_build_object('pending',count(*) filter(where kind<>'complete'),'completed',count(*) filter(where kind='complete'),
 'ready',count(*) filter(where kind='ready'),'overdue',count(*) filter(where overdue)) from scoped),
 'statuses',coalesce((select jsonb_agg(distinct status order by status) from scoped),'[]'),
 'orders',coalesce((select jsonb_agg((to_jsonb(v)-'customer_fingerprint'-'customer_phone'-'workflow_id') order by order_no desc) from visible v),'[]'))
 into result;return result;
end $$;

create or replace function public.service_order_detail(shop uuid,ticket uuid) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare v queue_private.order_overview; fp bytea; settings queue_private.order_settings;
begin
 if shop is null then
  fp:=queue_private.order_customer_fingerprint();
 else perform queue_private.require_access(shop,array['owner','operator']);end if;
 select * into v from queue_private.order_overview s where s.id=ticket and case when shop is null then s.customer_fingerprint=fp else s.business_id=shop end;
 if not found then raise exception 'Order unavailable' using errcode='42501';end if;
 select * into strict settings from queue_private.order_settings where business_id=v.business_id;
 return (to_jsonb(v)-'customer_fingerprint'-'customer_phone'-'workflow_id')||jsonb_build_object(
 'phone',case when shop is not null then v.customer_phone end,'contact',settings.contact,'pickup',settings.pickup,
 'items',coalesce((select jsonb_agg(jsonb_build_object('label',label,'detail',detail) order by id) from queue_private.order_items where order_id=ticket),'[]'),
 'steps',(select jsonb_agg(jsonb_build_object('label',st.label,'kind',st.kind,'position',st.position,'at',h.recorded_at) order by st.position)
 from queue_private.order_stages st left join queue_private.order_status_history h on h.order_id=ticket and h.stage=st.position where st.workflow_id=v.workflow_id),
 'notes',coalesce((select jsonb_agg(jsonb_build_object('body',body,'visibility',visibility,'at',created_at) order by id)
 from queue_private.order_notes where order_id=ticket and (shop is not null or visibility='customer')),'[]'),
 'promises',(select jsonb_agg(jsonb_build_object('date',promised_date,'time',promised_time,'at',recorded_at) order by revision)
 from queue_private.order_promises where order_id=ticket));
end $$;

create or replace function public.report_upi_payment(ticket uuid, request_key uuid, amount_paise bigint, txn_ref text)
returns void language plpgsql security definer set search_path='' as $$
declare o queue_private.service_orders; prior queue_private.upi_payments; fp bytea:=queue_private.order_customer_fingerprint();
begin
 select * into o from queue_private.service_orders where id=ticket and customer_fingerprint=fp for update;
 if not found then raise exception 'Order unavailable'; end if;
 txn_ref:=nullif(trim(txn_ref),'');
 select * into prior from queue_private.upi_payments where id=request_key;
 if found then
  if prior.order_id=ticket and prior.submitted_by=auth.uid() and prior.amount=amount_paise and prior.reference is not distinct from txn_ref then return; end if;
  raise exception 'Payment request unavailable';
 end if;
 if not exists(select from queue_private.upi_settings where business_id=o.business_id) then raise exception 'Payment QR unavailable'; end if;
 if amount_paise is null or amount_paise not between 1 and queue_private.upi_balance(o) or length(txn_ref)>80 then raise exception 'Check the amount and reference'; end if;
 if exists(select from queue_private.upi_payments where order_id=ticket and status='pending') then raise exception 'A payment is awaiting verification'; end if;
 insert into queue_private.upi_payments(id,business_id,order_id,amount,reference,submitted_by)
 values(request_key,o.business_id,ticket,amount_paise,txn_ref,auth.uid());
end $$;

create or replace function public.order_payments(ticket uuid, owner_view boolean) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare o queue_private.service_orders;
begin
 select * into o from queue_private.service_orders where id=ticket;
 if not found then raise exception 'Order unavailable'; end if;
 if owner_view then perform queue_private.require_owner(o.business_id);
 elsif o.customer_fingerprint is distinct from queue_private.order_customer_fingerprint() then raise exception 'Order unavailable'; end if;
 return jsonb_build_object('qr',(select replace(encode(png,'base64'),chr(10),'') from queue_private.upi_settings where business_id=o.business_id),
 'balance',queue_private.upi_balance(o),'received',o.estimate_paise-queue_private.upi_balance(o),'advance',o.advance_paise,
 'history',coalesce((select jsonb_agg(jsonb_build_object('id',id,'amount',amount,'status',status,'reference',reference,
 'at',submitted_at,'verified_at',verified_at,'verifier',case when owner_view then verified_by end) order by submitted_at desc)
 from queue_private.upi_payments where order_id=ticket),'[]'));
end $$;

create or replace function public.notification_dashboard(shop uuid, owner_view boolean) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare fp bytea; s queue_private.notify_settings; c queue_private.notify_contacts;
begin
 if owner_view then perform queue_private.require_owner(shop);
 else fp:=queue_private.order_customer_fingerprint();
 select * into c from queue_private.notify_contacts where business_id=shop and fingerprint=fp;end if;
 select * into s from queue_private.notify_settings where business_id=shop;
 return jsonb_build_object('channels',coalesce(s.channels,'{}'),'buffer',coalesce(s.buffer_minutes,10),
 'approaching',coalesce(s.approach_ahead,2),'delay',coalesce(s.delay_minutes,15),'profile',coalesce(s.profile,'standard'),
 'consent',coalesce(c.channels,'{}'),'travel',c.travel_minutes,
 'history',coalesce((select jsonb_agg(to_jsonb(h) order by h.created_at desc) from (
 select reference,event_type,channel,status,attempts,last_error,created_at,scheduled_at,sent_at,delivered_at from queue_private.notify_deliveries
 where business_id=shop and (owner_view or fingerprint=fp) order by created_at desc,id limit 100) h),'[]'));
end $$;

create or replace function public.save_notification_preferences(shop uuid, enabled text[], travel int, device jsonb)
returns void language plpgsql security definer set search_path='' as $$
declare fp bytea:=queue_private.order_customer_fingerprint(); chosen queue_private.notify_channel[]:=enabled;
 previous queue_private.notify_contacts; ch queue_private.notify_channel; number text;
begin
 if chosen is null or array_position(chosen,null) is not null then raise exception 'Invalid channels'; end if;
 number:=queue_private.order_customer_number(auth.uid());
 insert into queue_private.notify_contacts(business_id,fingerprint,customer_id,phone) values(shop,fp,auth.uid(),number)
 on conflict do nothing;
 select * into strict previous from queue_private.notify_contacts where business_id=shop and fingerprint=fp for update;
 if not(chosen <@ previous.channels and cardinality(chosen)<cardinality(previous.channels)) then
 perform queue_private.limit_notification_changes();end if;
 if 'push'=any(chosen) and device is null then device:=previous.subscription; end if;
 if 'push'=any(chosen) and (device is null or coalesce(device->>'endpoint','') !~ '^https://' or length(device::text)>4096 or
 coalesce(device#>>'{keys,auth}','') !~ '^[A-Za-z0-9_-]{22}$' or coalesce(device#>>'{keys,p256dh}','') !~ '^[A-Za-z0-9_-]{87}$')
 then raise exception 'Register a supported push device';end if;
 foreach ch in array enum_range(null::queue_private.notify_channel) loop
 if (ch=any(chosen))<>(ch=any(previous.channels)) then
 insert into queue_private.notify_consent_history(business_id,fingerprint,customer_id,channel,enabled,evidence)
 values(shop,fp,auth.uid(),ch,ch=any(chosen),'otp / customer preferences / transactional queue and order updates v1');
 end if;
 end loop;
 update queue_private.notify_contacts set channels=chosen,customer_id=auth.uid(),phone=number,travel_minutes=travel,
 subscription=case when 'push'=any(chosen) then device end where business_id=shop and fingerprint=fp;
 update queue_private.notify_deliveries set status='suppressed',last_error='Customer opted out'
 where business_id=shop and fingerprint=fp and not(channel=any(chosen)) and status in ('pending','retry','claimed');
end $$;

create or replace function public.notification_reminder(shop uuid) returns text language plpgsql stable security definer set search_path='' as $$
declare fp bytea:=queue_private.order_customer_fingerprint(); t public.queue_tokens; label text; threshold int; eta int;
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

create or replace function queue_private.prepare_notification(job uuid,claim uuid) returns jsonb language plpgsql security definer set search_path='' as $$
declare d queue_private.notify_deliveries; c queue_private.notify_contacts; s queue_private.notify_settings;
 t public.queue_tokens; o queue_private.service_orders; stage_kind text; qstate text; w record; why text; defer_job boolean:=false; business text;
begin
 select * into d from queue_private.notify_deliveries where id=job and lease=claim and status='claimed' for update;
 if not found then return null;end if;
 select * into strict c from queue_private.notify_contacts where business_id=d.business_id and fingerprint=d.fingerprint;
 select * into strict s from queue_private.notify_settings where business_id=d.business_id;
 if not(d.channel=any(c.channels) and d.channel=any(s.channels)) or queue_private.order_customer_number(c.customer_id) is distinct from c.phone then why:='Consent or verified destination unavailable';
 elsif d.token_id is not null then
 select * into strict t from public.queue_tokens where id=d.token_id;
 select state into qstate from public.queues where business_id=d.business_id;
 if d.event_type in ('token_created','arrival_reminder','queue_approaching','queue_delayed') and t.status<>'waiting'
 or d.event_type='token_called' and t.status<>'called'
 or d.event_type='queue_paused' and (qstate<>'paused' or t.status not in ('waiting','called') or exists(
 select from public.queue_events where business_id=d.business_id and id>d.event_key and kind in ('open','closed')))
 or d.event_type='arrival_reminder' and t.arrival<>'remote' then why:='Visit has changed';
 elsif d.event_type in ('arrival_reminder','queue_approaching','queue_delayed') then
 select * into w from queue_private.wait_projection(d.business_id) where ticket=t.id;
 defer_job:=qstate<>'open' or case d.event_type
 when 'arrival_reminder' then w.wait_minutes>coalesce(c.travel_minutes,0)+s.buffer_minutes
 when 'queue_approaching' then w.ahead>s.approach_ahead
 else now()+make_interval(mins=>w.wait_minutes)<(select earliest_turn from queue_private.notify_wait_baselines where token_id=t.id)+make_interval(mins=>s.delay_minutes) end;
 end if;
 else
 select * into strict o from queue_private.service_orders where id=d.order_id;
 select kind into stage_kind from queue_private.order_stages where workflow_id=o.workflow_id and position=o.stage;
 if d.event_type='order_ready' and stage_kind<>'ready'
 or d.event_type in ('order_delayed','expected_completion_changed') and (o.promise_revision<>d.event_key or stage_kind='complete')
 or d.event_type='order_delayed' and stage_kind<>'working'
 or d.event_type in ('repair_started','repair_completed','service_progress') and d.event_key<>o.stage
 or d.event_type='order_created' and stage_kind='complete' then why:='Order has changed';end if;
 end if;
 if why is not null then update queue_private.notify_deliveries set status='suppressed',last_error=why where id=job;return null;end if;
 if defer_job then update queue_private.notify_deliveries set status='pending',scheduled_at=now()+interval '30 seconds' where id=job;return null;end if;
 update queue_private.notify_deliveries set status='sending',locked_at=now(),attempts=attempts+1,template=s.profile||'.'||d.event_type where id=job;
 select name into strict business from public.businesses where id=d.business_id;
 return jsonb_build_object('id',job,'channel',d.channel,'phone',c.phone,'subscription',c.subscription,'business',business,
 'reference',d.reference,'event',d.event_type,'template',s.profile||'.'||d.event_type,'detail',d.detail);
end $$;

commit;
