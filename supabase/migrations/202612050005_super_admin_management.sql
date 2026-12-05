begin;
set local lock_timeout='5s';

alter table queue_private.whatsapp_pilots
 add column admin_enabled boolean not null default true,
 add constraint whatsapp_admin_disabled_is_paused check (admin_enabled or (paused and not automatic_enrollment));

create table queue_private.admin_change_log (
 id bigint generated always as identity primary key,
 actor uuid not null,
 actor_email text not null,
 business_id uuid not null,
 business_name text not null,
 action text not null check (action in ('suspend','reactivate','enable','disable','enrollment','limits','pause','resume')),
 previous jsonb not null,
 current_value jsonb not null,
 reason text not null check (length(reason) between 3 and 180),
 recorded_at timestamptz not null default clock_timestamp()
);
create index admin_changes_by_action on queue_private.admin_change_log(action,id desc);
alter table queue_private.admin_change_log enable row level security;
revoke all on queue_private.admin_change_log from public,anon,authenticated,service_role;

create function queue_private.require_confirmed_platform_admin() returns text
language plpgsql stable set search_path='' as $$
declare email_address text;
begin
 if coalesce(auth.jwt()->>'is_anonymous','false')='false' then
   select u.email into email_address from auth.users u join queue_private.platform_admins a on a.user_id=u.id
    where u.id=auth.uid() and u.email_confirmed_at is not null and nullif(u.email,'') is not null;
 end if;
 if email_address is null then raise exception 'Platform administrator access is required' using errcode='42501';end if;
 return email_address;
end $$;

create function queue_private.admin_whatsapp_policy(p queue_private.whatsapp_pilots) returns jsonb
language sql immutable set search_path='' as $$
 select jsonb_build_object('enabled',p.admin_enabled,'paused',p.paused,'automatic_enrollment',p.automatic_enrollment,
 'daily_limit',p.daily_attempt_limit,'monthly_limit_paise',p.monthly_reservation_limit_paise,'event_floor',p.live_event_floor)
$$;
revoke all on function queue_private.require_confirmed_platform_admin(),queue_private.admin_whatsapp_policy(queue_private.whatsapp_pilots)
 from public,anon,authenticated,service_role;

create function public.platform_admin_manage_read(view_name text, shop uuid default null, search_term text default '',
 action_filter text default '', page_no integer default 0) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare result jsonb;
 term text:=lower(trim(coalesce(search_term,'')));
begin
 perform queue_private.require_confirmed_platform_admin();
 if length(term)>80 or page_no is null or page_no not between 0 and 10000 then
  raise exception 'Invalid directory request' using errcode='22023';
 end if;
 case view_name
 when 'business' then
   select public.platform_admin_read('business','',0,shop) || jsonb_build_object(
    'owner_name',nullif(trim(bp.owner_name),''),'owner_email',nullif(trim(u.email),''),
    'owner_phone',nullif(trim(u.phone),''),'business_phone',nullif(trim(os.contact),''))
   into result from public.businesses b
   left join public.business_owners m on m.business_id=b.id left join auth.users u on u.id=m.owner_id
   left join queue_private.business_profiles bp on bp.business_id=b.id
   left join queue_private.order_settings os on os.business_id=b.id where b.id=shop;
   return result;
 when 'whatsapp' then
   select jsonb_build_object('observed_at',now(),'name',b.name,'suspended',s.suspended,
    'owner_enabled',coalesce('whatsapp'=any(n.channels),false),
    'policy',case when p.business_id is not null then queue_private.admin_whatsapp_policy(p) end,
    'daily_attempts',u.daily_attempts,'monthly_reserved_paise',u.monthly_reserved_paise)
   into result from public.businesses b join queue_private.subscriptions s on s.business_id=b.id
   left join queue_private.whatsapp_pilots p on p.business_id=b.id
   left join queue_private.notify_settings n on n.business_id=b.id
   cross join lateral queue_private.whatsapp_pilot_budget(b.id,now()) u where b.id=shop;
   return result;
 when 'audit' then
   with matching as (
    select a.id,a.actor,a.actor_email,a.business_id,a.business_name,a.action,a.previous,a.current_value,a.reason,a.recorded_at
    from queue_private.admin_change_log a
    where (action_filter='' or a.action=action_filter)
      and (term='' or strpos(lower(a.business_name),term)>0 or strpos(lower(a.actor_email),term)>0 or strpos(lower(a.reason),term)>0)
   )
   select jsonb_build_object('observed_at',now(),'total',(select count(*) from matching),
      'rows',coalesce((select jsonb_agg(to_jsonb(r) order by r.id desc)
       from (select * from matching order by id desc limit 25 offset page_no*25) r),'[]')) into result;
   return result;
 else raise exception 'Unknown admin view' using errcode='22023';
 end case;
end $$;

create function public.platform_admin_change(shop uuid, operation text, expected jsonb, changes jsonb, reason text) returns void
language plpgsql security definer set search_path='' as $$
declare
 administrator text:=queue_private.require_confirmed_platform_admin();
 target_name text;
 suspended boolean;
 suspend_now boolean:=operation='suspend';
 p queue_private.whatsapp_pilots;
 prior jsonb;
 next_value jsonb;
 new_daily integer;
 new_monthly integer;
 stamp timestamptz;
begin
 reason:=regexp_replace(reason,'^[[:space:]]+|[[:space:]]+$','','g');
 if reason is null or length(reason) not between 3 and 180 then raise exception 'Enter a reason of 3 to 180 characters' using errcode='22023';end if;
 if operation is null or operation not in ('suspend','reactivate','enable','disable','enrollment','limits','pause','resume') then
  raise exception 'Unknown admin action' using errcode='22023';
 end if;
 -- Use the existing queue -> subscription order for business suspension.
 if operation in ('suspend','reactivate') then perform 1 from public.queues where business_id=shop for update; end if;
 select s.suspended,b.name into suspended,target_name from queue_private.subscriptions s
  join public.businesses b on b.id=s.business_id where s.business_id=shop for update of s;
 if not found then raise exception 'Business unavailable' using errcode='22023';end if;

 select * into p from queue_private.whatsapp_pilots where business_id=shop for update;
 -- Capture the new cutoff after acquiring the same pilot lock as send preparation.
 stamp:=clock_timestamp();
 if operation in ('suspend','reactivate') then
   prior:=jsonb_build_object('suspended',suspended);
   if expected is distinct from prior then raise exception 'Business status changed. Refresh and try again.' using errcode='40001';end if;
   if suspended=suspend_now then return;end if;
   update queue_private.subscriptions set suspended=suspend_now,updated_at=stamp where business_id=shop;
   if suspend_now then
     update public.queues set state='closed',revision=revision+1 where business_id=shop and state<>'closed';
     if p.business_id is not null then
       update queue_private.whatsapp_pilots set paused=true,paused_by=auth.uid(),paused_at=stamp,
        live_event_floor=greatest(live_event_floor,stamp) where business_id=shop returning * into p;
     end if;
     -- A worker holding a delivery lock may finish its current transaction.
     -- Never wait on that lock while holding the pilot or subscription locks.
     update queue_private.notify_deliveries set status='suppressed',lease=null,last_error='Business suspended'
      where id in (select d.id from queue_private.notify_deliveries d where d.business_id=shop
        and d.status in ('pending','retry','claimed') for update skip locked);
   end if;
   perform queue_private.audit_entry(shop,case when suspend_now then 'suspended' else 'reactivated' end,reason);
   next_value:=jsonb_build_object('suspended',suspend_now);
 else
   if p.business_id is null then raise exception 'WhatsApp pilot is not provisioned for this business' using errcode='22023';end if;
   prior:=queue_private.admin_whatsapp_policy(p);
   if expected is distinct from prior then raise exception 'WhatsApp settings changed. Refresh and try again.' using errcode='40001';end if;
   case operation
   when 'disable' then
     update queue_private.whatsapp_pilots set admin_enabled=false,paused=true,automatic_enrollment=false,paused_at=stamp,paused_by=auth.uid()
      where business_id=shop and p.admin_enabled returning * into p;
   when 'enable' then
     update queue_private.whatsapp_pilots set admin_enabled=true,live_event_floor=greatest(live_event_floor,stamp)
      where business_id=shop and not p.admin_enabled returning * into p;
   when 'pause' then
     update queue_private.whatsapp_pilots set paused=true,paused_at=stamp,paused_by=auth.uid()
      where business_id=shop and not p.paused returning * into p;
   when 'resume' then
     if suspended or not p.admin_enabled or p.daily_attempt_limit is null or p.monthly_reservation_limit_paise is null
       or not exists(select from queue_private.notify_settings n where n.business_id=shop and 'whatsapp'=any(n.channels))
     then raise exception 'Resume requires an active business, owner WhatsApp opt-in and configured limits' using errcode='22023';end if;
     update queue_private.whatsapp_pilots set paused=false,paused_by=null,live_event_floor=greatest(live_event_floor,stamp)
      where business_id=shop and p.paused returning * into p;
   when 'enrollment' then
     if jsonb_typeof(changes->'enabled') is distinct from 'boolean' then raise exception 'Choose an enrollment state' using errcode='22023';end if;
     if (changes->>'enabled')::boolean and (not p.admin_enabled or suspended or p.daily_attempt_limit is null
       or p.monthly_reservation_limit_paise is null or p.live_event_floor is null or not isfinite(p.live_event_floor))
     then raise exception 'Configure limits and enable WhatsApp before enabling enrollment' using errcode='22023';end if;
     update queue_private.whatsapp_pilots set automatic_enrollment=(changes->>'enabled')::boolean
      where business_id=shop and p.automatic_enrollment is distinct from (changes->>'enabled')::boolean returning * into p;
   when 'limits' then
     if coalesce(changes->>'daily_limit','') !~ '^[0-9]{1,4}$' or coalesce(changes->>'monthly_limit_paise','') !~ '^[0-9]{1,7}$'
     then raise exception 'Enter valid whole-number limits' using errcode='22023';end if;
     new_daily:=(changes->>'daily_limit')::integer;
     new_monthly:=(changes->>'monthly_limit_paise')::integer;
     if new_daily not between 1 and 1000 or new_monthly not between 100 and 1000000
     then raise exception 'Limits must be 1 to 1,000 attempts and INR 1 to 10,000 monthly' using errcode='22023';end if;
     update queue_private.whatsapp_pilots set daily_attempt_limit=new_daily,monthly_reservation_limit_paise=new_monthly
      where business_id=shop and (p.daily_attempt_limit,p.monthly_reservation_limit_paise) is distinct from (new_daily,new_monthly)
      returning * into p;
   end case;
   if not found then return; end if;
   next_value:=queue_private.admin_whatsapp_policy(p);
 end if;

 insert into queue_private.admin_change_log(actor,actor_email,business_id,business_name,action,previous,current_value,reason)
 values(auth.uid(),administrator,shop,target_name,operation,prior,next_value,reason);
end $$;

-- Keep the existing RPC entry point and route it through the same authorization and audit.
create or replace function public.set_suspension(shop uuid,disabled boolean,reason text) returns void
language plpgsql security definer set search_path='' as $$
declare current_status boolean;
begin
 perform queue_private.require_confirmed_platform_admin();
 if disabled is null then raise exception 'Choose a business status' using errcode='22023';end if;
 select suspended into current_status from queue_private.subscriptions where business_id=shop;
 perform public.platform_admin_change(shop,case when disabled then 'suspend' else 'reactivate' end,
   jsonb_build_object('suspended',current_status),'{}',reason);
end $$;

revoke all on function public.platform_admin_manage_read(text,uuid,text,text,integer),
 public.platform_admin_change(uuid,text,jsonb,jsonb,text) from public,anon,authenticated,service_role;
grant execute on function public.platform_admin_manage_read(text,uuid,text,text,integer),
 public.platform_admin_change(uuid,text,jsonb,jsonb,text) to authenticated;

commit;
