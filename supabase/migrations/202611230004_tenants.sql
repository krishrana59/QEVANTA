begin;
-- Keep the backfill and trigger installation on the same side of every live write.
lock table public.businesses,public.queue_tokens,queue_private.service_orders in share row exclusive mode;
create table queue_private.plans (
 code text primary key, title text not null, token_limit int not null check(token_limit>=0),
 order_limit int not null check(order_limit>=0), seats int not null check(seats>=0),
 analytics_days int not null check(analytics_days between 0 and 365), custom_reminders boolean not null,
 price_label text
);
insert into queue_private.plans values
 ('free','Free',30,10,0,0,false,null),('pro','Pro',150,200,0,30,true,null),('business','Business',500,2000,20,90,true,null);
create table queue_private.subscriptions (
 business_id uuid primary key references public.businesses, plan text not null default 'free' references queue_private.plans,
 provider text not null default 'test' check(provider='test'), suspended boolean not null default false,
 updated_at timestamptz not null default now()
);
create table queue_private.business_profiles (
 business_id uuid primary key references public.businesses, description text not null default '' check(length(description)<=1000),
 address text not null default '' check(length(address)<=300),
 opens time not null default '09:00', closes time not null default '18:00'
);
create table queue_private.tenant_usage (
 business_id uuid primary key references public.businesses, tokens int not null default 0 check(tokens>=0), orders int not null default 0 check(orders>=0)
);
create table queue_private.staff (
 business_id uuid not null references public.businesses, user_id uuid not null references auth.users,
 role text not null check(role in ('operator','analyst')), primary key(business_id,user_id)
);
create index staff_workspaces on queue_private.staff(user_id,business_id);
create table queue_private.staff_invites (
 id uuid primary key default gen_random_uuid(), business_id uuid not null references public.businesses,
 recipient bytea not null, role text not null check(role in ('operator','analyst')), expires timestamptz not null,
 unique(business_id,recipient)
);
create table queue_private.platform_admins(user_id uuid primary key references auth.users);
create table queue_private.platform_audit (
 id bigint generated always as identity primary key, business_id uuid references public.businesses,
 actor uuid, kind text not null, detail text not null default '', at timestamptz not null default now()
);
create index platform_audit_tenant on queue_private.platform_audit(business_id,id desc);
create index platform_audit_actor on queue_private.platform_audit(actor,kind,at);
create index analytics_token_time on public.queue_tokens(business_id,created_at);
create index analytics_order_time on queue_private.service_orders(business_id,created_at);
insert into queue_private.subscriptions(business_id,plan) select id,'business' from public.businesses;
insert into queue_private.business_profiles(business_id) select id from public.businesses;
insert into queue_private.tenant_usage select b.id,
 (select count(*) from public.queue_tokens where business_id=b.id and ended_at is null),
 (select count(*) from queue_private.service_orders where business_id=b.id and completed_at is null)
 from public.businesses b;
create function queue_private.init_tenant() returns trigger language plpgsql set search_path='' as $$
begin
 insert into queue_private.subscriptions(business_id) values(new.id);
 insert into queue_private.business_profiles(business_id) values(new.id);
 insert into queue_private.tenant_usage(business_id) values(new.id);
 return new;
end $$;
create trigger initialize_tenant after insert on public.businesses for each row execute function queue_private.init_tenant();
create function queue_private.tenant_role(shop uuid) returns text language sql stable set search_path='' as $$
 select case when exists(select from public.business_owners where business_id=shop and owner_id=auth.uid()) then 'owner'
 else (select st.role from queue_private.staff st join queue_private.subscriptions s using(business_id)
 join queue_private.plans p on p.code=s.plan where st.business_id=shop and st.user_id=auth.uid() and p.seats>0 and not s.suspended) end
$$;
create function queue_private.require_access(shop uuid,roles text[]) returns void language plpgsql stable set search_path='' as $$
begin
 if not coalesce(queue_private.tenant_role(shop)=any(roles),false) then raise exception 'Business owner access or authorized staff role required' using errcode='42501';end if;
 if exists(select from queue_private.subscriptions where business_id=shop and suspended) then raise exception 'Business suspended';end if;
end $$;
create or replace function queue_private.require_owner(shop uuid) returns void language sql stable set search_path='' as $$
 select queue_private.require_access(shop,array['owner'])
$$;
create function queue_private.audit_entry(shop uuid,kind text,detail text default '') returns void language sql set search_path='' as $$
 insert into queue_private.platform_audit(business_id,actor,kind,detail) values(shop,auth.uid(),kind,detail)
$$;
-- Take the subscription lock before changing a counter, including on admission through legacy RPCs.
create function queue_private.meter_activity() returns trigger language plpgsql set search_path='' as $$
declare p queue_private.plans; delta int; used int; disabled boolean;
begin
 select s.suspended into strict disabled from queue_private.subscriptions s where business_id=new.business_id for update;
 select pl.* into strict p from queue_private.plans pl join queue_private.subscriptions s on s.plan=pl.code where s.business_id=new.business_id;
 if tg_op='INSERT' and disabled then raise exception 'Business suspended';end if;
 if tg_table_name='queue_tokens' then
 delta:=(new.ended_at is null)::int-case when tg_op='INSERT' then 0 else (old.ended_at is null)::int end;
 update queue_private.tenant_usage set tokens=tokens+delta where business_id=new.business_id returning tokens into used;
 if delta>0 and used>p.token_limit then raise exception 'Active token plan limit reached';end if;
 else
 delta:=(new.completed_at is null)::int-case when tg_op='INSERT' then 0 else (old.completed_at is null)::int end;
 update queue_private.tenant_usage set orders=orders+delta where business_id=new.business_id returning orders into used;
 if delta>0 and used>p.order_limit then raise exception 'Active order plan limit reached';end if;
 end if;
 return new;
end $$;
create trigger meter_tokens after insert or update of ended_at on public.queue_tokens for each row execute function queue_private.meter_activity();
create trigger meter_orders after insert or update of completed_at on queue_private.service_orders for each row execute function queue_private.meter_activity();
create function queue_private.check_notification_plan() returns trigger language plpgsql set search_path='' as $$
begin
 if (new.profile,new.buffer_minutes,new.approach_ahead,new.delay_minutes) is distinct from ('standard'::text,10,2,15)
 and not (select p.custom_reminders from queue_private.plans p join queue_private.subscriptions s on s.plan=p.code where s.business_id=new.business_id)
 then raise exception 'Custom reminders require a higher plan';end if;
 return new;
end $$;
create trigger enforce_reminder_plan before insert or update of profile,buffer_minutes,approach_ahead,delay_minutes on queue_private.notify_settings
 for each row execute function queue_private.check_notification_plan();

create function public.platform_plans() returns jsonb language sql stable security definer set search_path='' as $$
 select jsonb_agg(to_jsonb(p) order by p.token_limit) from queue_private.plans p
$$;
create function public.change_test_plan(shop uuid,chosen text) returns void language plpgsql security definer set search_path='' as $$
declare p queue_private.plans; u queue_private.tenant_usage;
begin
 perform queue_private.require_owner(shop);perform 1 from queue_private.subscriptions where business_id=shop for update;
 perform queue_private.limit_notification_changes();
 select * into strict p from queue_private.plans where code=chosen;
 select * into strict u from queue_private.tenant_usage where business_id=shop;
 if u.tokens>p.token_limit or u.orders>p.order_limit or (select count(*) from queue_private.staff where business_id=shop)>p.seats
 then raise exception 'Reduce active usage or remove staff before changing plans';end if;
 update queue_private.subscriptions set plan=chosen,updated_at=now() where business_id=shop;
 if not p.custom_reminders then update queue_private.notify_settings set profile='standard',buffer_minutes=10,approach_ahead=2,delay_minutes=15 where business_id=shop;end if;
 if p.seats=0 then delete from queue_private.staff_invites where business_id=shop;end if;
 perform queue_private.audit_entry(shop,'test_plan',chosen);
end $$;
create function public.invite_staff(shop uuid,phone text,staff_role text) returns uuid language plpgsql security definer set search_path='' as $$
declare invitation uuid; fp bytea;
begin
 perform queue_private.require_owner(shop);perform queue_private.limit_notification_changes();
 perform 1 from queue_private.subscriptions where business_id=shop for update;
 if not exists(select from queue_private.subscriptions s join queue_private.plans p on p.code=s.plan where s.business_id=shop and p.seats>0)
 then raise exception 'Staff require a business plan';end if;
 if phone !~ '^\+[1-9][0-9]{6,14}$' then raise exception 'Use an international phone number';end if;
 fp:=queue_private.phone_fingerprint(substr(phone,2));
 insert into queue_private.staff_invites(business_id,recipient,role,expires) values(shop,fp,staff_role,now()+interval '48 hours')
 on conflict(business_id,recipient) do update set id=gen_random_uuid(),expires=excluded.expires,role=excluded.role returning id into invitation;
 perform queue_private.audit_entry(shop,'staff_invited',staff_role);return invitation;
end $$;
create function public.accept_staff(invitation uuid) returns boolean language plpgsql security definer set search_path='' as $$
declare fp bytea:=queue_private.verified_phone_fingerprint(); i queue_private.staff_invites; capacity int;
begin
 perform queue_private.limit_notification_changes();
 select * into i from queue_private.staff_invites where id=invitation and recipient=fp and expires>now();
 if not found then perform queue_private.audit_entry(null,'invite_denied');return false;end if;
 select p.seats into capacity from queue_private.subscriptions s join queue_private.plans p on p.code=s.plan
 where s.business_id=i.business_id and not s.suspended for update of s;
 if capacity is null or capacity=0 then raise exception 'Staff unavailable';end if;
 delete from queue_private.staff_invites where id=invitation and expires>now() returning * into i;
 if not found then return false;end if;
 if queue_private.tenant_role(i.business_id)='owner' then raise exception 'Owner already has access';end if;
 insert into queue_private.staff values(i.business_id,auth.uid(),i.role) on conflict(business_id,user_id) do update set role=excluded.role;
 if (select count(*) from queue_private.staff where business_id=i.business_id)>capacity then raise exception 'Staff plan limit reached';end if;
 perform queue_private.audit_entry(i.business_id,'staff_joined',i.role);return true;
end $$;
create function public.remove_staff(shop uuid,member uuid) returns void language plpgsql security definer set search_path='' as $$
begin
 perform queue_private.require_owner(shop);perform queue_private.limit_notification_changes();
 delete from queue_private.staff where business_id=shop and user_id=member;
 delete from queue_private.staff_invites where business_id=shop and recipient=(select queue_private.phone_fingerprint(ltrim(phone,'+')) from auth.users where id=member);
 perform queue_private.audit_entry(shop,'staff_removed');
end $$;
do $$ declare t text; begin
 foreach t in array array['plans','subscriptions','business_profiles','tenant_usage','staff','staff_invites','platform_admins','platform_audit'] loop
 execute format('alter table queue_private.%I enable row level security',t);
 execute format('revoke all on queue_private.%I from public,anon,authenticated',t);
 end loop;
end $$;
revoke all on all functions in schema queue_private from public,anon,authenticated;
revoke all on function public.platform_plans(),public.change_test_plan(uuid,text),public.invite_staff(uuid,text,text),public.accept_staff(uuid),public.remove_staff(uuid,uuid) from public,anon,authenticated;
grant execute on function public.platform_plans() to anon,authenticated;
grant execute on function public.change_test_plan(uuid,text),public.invite_staff(uuid,text,text),public.accept_staff(uuid),public.remove_staff(uuid,uuid) to authenticated;
commit;
