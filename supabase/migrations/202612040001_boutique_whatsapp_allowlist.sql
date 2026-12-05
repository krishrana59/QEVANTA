begin;

-- Provision approved businesses explicitly. Owners can stop a pilot, and only an operator can resume it.
create table queue_private.whatsapp_pilots (
  business_id uuid primary key references public.businesses,
  paused boolean not null default true,
  paused_at timestamptz not null default clock_timestamp(),
  paused_by uuid references auth.users
);
create table queue_private.whatsapp_pilot_recipients (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references queue_private.whatsapp_pilots,
  fingerprint bytea not null,
  source_order uuid not null,
  authorized_at timestamptz not null default clock_timestamp(),
  authorized_by uuid not null references auth.users,
  revoked_at timestamptz,
  revoked_by uuid references auth.users,
  foreign key (business_id,fingerprint) references queue_private.notify_contacts,
  foreign key (source_order,business_id) references queue_private.service_orders(id,business_id)
);
create unique index whatsapp_pilot_active_recipient
 on queue_private.whatsapp_pilot_recipients(business_id,fingerprint) where revoked_at is null;
alter table queue_private.whatsapp_pilots enable row level security;
alter table queue_private.whatsapp_pilot_recipients enable row level security;
revoke all on queue_private.whatsapp_pilots,queue_private.whatsapp_pilot_recipients from public,anon,authenticated,service_role;

create function queue_private.pilot_whatsapp_consent(o queue_private.service_orders, c queue_private.notify_contacts)
returns boolean language sql stable set search_path='' as $$
 select coalesce(o.business_id=c.business_id and o.customer_fingerprint=c.fingerprint and o.customer_phone=c.phone
 and (queue_private.order_whatsapp_allowed(o.id,c) or
      ('whatsapp'=any(c.channels) and queue_private.order_customer_number(c.customer_id)=c.phone))
 and coalesce((select h.enabled from queue_private.notify_consent_history h
      where h.business_id=c.business_id and h.fingerprint=c.fingerprint and h.channel='whatsapp'
      order by h.recorded_at desc,h.id desc limit 1),true)
 and not exists(select from queue_private.notify_stops s where s.fingerprint=c.fingerprint)
 and not exists(select from queue_private.notify_consent_history h where h.fingerprint=c.fingerprint
      and h.channel='whatsapp' and h.evidence='Signed provider STOP'),false)
$$;
revoke all on function queue_private.pilot_whatsapp_consent(queue_private.service_orders,queue_private.notify_contacts) from public,anon,authenticated,service_role;

create function public.authorize_whatsapp_pilot_recipient(shop uuid, order_number integer)
returns void language plpgsql security definer set search_path='' as $$
declare o queue_private.service_orders; c queue_private.notify_contacts;
begin
 perform queue_private.require_owner(shop);
 if not exists(select from queue_private.whatsapp_pilots p where p.business_id=shop) then
   raise exception 'WhatsApp pilot unavailable';
 end if;
 select * into o from queue_private.service_orders s where s.business_id=shop and s.order_no=order_number;
 if not found or not queue_private.is_boutique_order(o) then raise exception 'Boutique order unavailable'; end if;
 select * into c from queue_private.notify_contacts n where n.business_id=shop and n.fingerprint=o.customer_fingerprint;
 if not found or not queue_private.pilot_whatsapp_consent(o,c) then raise exception 'Current WhatsApp consent is required'; end if;
 insert into queue_private.whatsapp_pilot_recipients(business_id,fingerprint,source_order,authorized_by)
 values(shop,c.fingerprint,o.id,auth.uid()) on conflict(business_id,fingerprint) where revoked_at is null do nothing;
end $$;

create function public.revoke_whatsapp_pilot_recipient(shop uuid, recipient uuid)
returns void language plpgsql security definer set search_path='' as $$
begin
 perform queue_private.require_owner(shop);
 update queue_private.whatsapp_pilot_recipients r set revoked_at=clock_timestamp(),revoked_by=auth.uid()
 where r.business_id=shop and r.id=recipient and r.revoked_at is null;
end $$;

create function public.pause_whatsapp_pilot(shop uuid)
returns void language plpgsql security definer set search_path='' as $$
begin
 perform queue_private.require_owner(shop);
 update queue_private.whatsapp_pilots p set paused=true,paused_at=clock_timestamp(),paused_by=auth.uid()
 where p.business_id=shop and not p.paused;
end $$;

create function public.whatsapp_pilot_dashboard(shop uuid)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare stopped boolean;
begin
 -- Staff can still use the existing notification dashboard.
 if queue_private.tenant_role(shop) is distinct from 'owner' then return null; end if;
 select p.paused into stopped from queue_private.whatsapp_pilots p where p.business_id=shop;
 if not found then return null; end if;
 return jsonb_build_object(
   'paused',stopped,
   'recipients',coalesce((select jsonb_agg(jsonb_build_object('id',r.id,'order_number',o.order_no) order by r.authorized_at desc,r.id)
     from queue_private.whatsapp_pilot_recipients r join queue_private.service_orders o on o.id=r.source_order
     where r.business_id=shop and r.revoked_at is null),'[]'),
   'queued',(select count(*) from queue_private.notify_deliveries d where d.business_id=shop and d.channel='whatsapp' and d.status in ('pending','retry','claimed','sending')),
   'delivered_today',(select count(*) from queue_private.notify_deliveries d where d.business_id=shop and d.channel='whatsapp' and d.delivered_at>now()-interval '24 hours'),
   'problems_today',(select count(*) from queue_private.notify_deliveries d where d.business_id=shop and d.channel='whatsapp' and d.failed_at>now()-interval '24 hours'));
end $$;
revoke all on function public.authorize_whatsapp_pilot_recipient(uuid,integer),public.revoke_whatsapp_pilot_recipient(uuid,uuid),
 public.pause_whatsapp_pilot(uuid),public.whatsapp_pilot_dashboard(uuid) from public,anon,authenticated;
grant execute on function public.authorize_whatsapp_pilot_recipient(uuid,integer),public.revoke_whatsapp_pilot_recipient(uuid,uuid),
 public.pause_whatsapp_pilot(uuid),public.whatsapp_pilot_dashboard(uuid) to authenticated;

-- Preflight takes the existing claim lock. Keep the emergency gate and recipient row locked
-- until the existing preparation consumes the lease. A submitted request may still finish.
create function public.prepare_boutique_pilot_notification(job uuid, claim uuid, shop uuid, activated_after timestamptz)
returns jsonb language plpgsql security definer set search_path='' as $$
declare d queue_private.notify_deliveries; o queue_private.service_orders; c queue_private.notify_contacts;
 source_time timestamptz; joined_at timestamptz; stopped boolean; why text; payload jsonb;
begin
 select * into d from queue_private.notify_deliveries
 where id=job and lease=claim and status='claimed' for update;
 if not found then return null; end if;
 if d.business_id is distinct from shop or d.channel<>'whatsapp' or d.order_id is null then
   why:='Outside approved WhatsApp pilot';
 else
   select x.created_at into source_time from queue_private.order_notification_outbox x
    where x.id=d.outbox_id and x.order_id=d.order_id;
   if activated_after is null or not isfinite(activated_after) or source_time is null or source_time<=activated_after then
     why:='Event outside approved activation window';
   else
     select p.paused into stopped from queue_private.whatsapp_pilots p where p.business_id=shop for share;
     if coalesce(stopped,true) then
       why:='WhatsApp pilot paused or unavailable';
     else
       select r.authorized_at into joined_at from queue_private.whatsapp_pilot_recipients r
       where r.business_id=shop and r.fingerprint=d.fingerprint and r.revoked_at is null for share;
       if joined_at is null or source_time<=joined_at then why:='Recipient not authorized for this event'; end if;
     end if;
   end if;
 end if;
 if why is not null then
   update queue_private.notify_deliveries set status='sandbox',lease=null,last_error=why where id=job;
   return null;
 end if;

 select * into strict o from queue_private.service_orders where id=d.order_id and business_id=shop;
 select * into strict c from queue_private.notify_contacts where business_id=shop and fingerprint=d.fingerprint;
 if not queue_private.is_boutique_order(o) or not queue_private.pilot_whatsapp_consent(o,c) then
   update queue_private.notify_deliveries set status='suppressed',lease=null,last_error='Boutique consent or destination unavailable' where id=job;
   return null;
 end if;

 payload:=public.prepare_pilot_notification(job,claim);
 if payload is null then return null; end if;
 return payload || jsonb_build_object('pilot_authorized',true);
end $$;

create function public.claim_boutique_pilot_confirmation(target_order uuid, authorized_phone text, shop uuid)
returns table(job uuid,claim uuid) language plpgsql security definer set search_path='' as $$
begin
 if exists(select from queue_private.service_orders o join queue_private.whatsapp_pilots p using(business_id)
     join queue_private.whatsapp_pilot_recipients r on r.business_id=o.business_id and r.fingerprint=o.customer_fingerprint
     where o.id=target_order and o.business_id=shop and o.customer_phone=authorized_phone and not p.paused
     and r.revoked_at is null and queue_private.is_boutique_order(o)) then
   return query select * from public.claim_whatsapp_confirmation(target_order,authorized_phone);
 end if;
end $$;

create function public.whatsapp_pilot_can_run(shop uuid)
returns boolean language sql stable security definer set search_path='' as $$
 select exists(select from queue_private.whatsapp_pilots p
  join queue_private.subscriptions s using(business_id)
  where p.business_id=shop and not p.paused and not s.suspended
    and exists(select from queue_private.whatsapp_pilot_recipients r where r.business_id=shop and r.revoked_at is null))
$$;
revoke all on function public.prepare_boutique_pilot_notification(uuid,uuid,uuid,timestamptz),
 public.claim_boutique_pilot_confirmation(uuid,text,uuid),public.whatsapp_pilot_can_run(uuid) from public,anon,authenticated;
grant execute on function public.prepare_boutique_pilot_notification(uuid,uuid,uuid,timestamptz),
 public.claim_boutique_pilot_confirmation(uuid,text,uuid),public.whatsapp_pilot_can_run(uuid) to service_role;
-- Old live workers and the old manual path must not bypass the database gate.
revoke execute on function public.prepare_pilot_notification(uuid,uuid),public.claim_whatsapp_confirmation(uuid,text) from service_role;

commit;
