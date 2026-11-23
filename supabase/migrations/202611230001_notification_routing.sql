begin;
create type queue_private.notify_channel as enum ('whatsapp','sms','push');
create table queue_private.notify_settings (
 business_id uuid primary key references public.businesses,
 channels queue_private.notify_channel[] not null default '{}',
 buffer_minutes int not null default 10 check(buffer_minutes between 0 and 180),
 approach_ahead int not null default 2 check(approach_ahead between 0 and 20),
 delay_minutes int not null default 15 check(delay_minutes between 1 and 180),
 profile text not null default 'standard' check(profile in ('standard','compact')),
 last_scan timestamptz
);
create table queue_private.notify_contacts (
 business_id uuid not null references public.businesses,
 fingerprint bytea not null, customer_id uuid not null references auth.users,
 phone text not null check(phone ~ '^\+[1-9][0-9]{6,14}$'),
 channels queue_private.notify_channel[] not null default '{}',
 subscription jsonb, travel_minutes int check(travel_minutes between 0 and 360),
 primary key(business_id,fingerprint)
);
create table queue_private.notify_consent_history (
 id bigint generated always as identity primary key, business_id uuid not null, fingerprint bytea not null,
 customer_id uuid not null references auth.users, channel queue_private.notify_channel not null,
 enabled boolean not null, evidence text not null, recorded_at timestamptz not null default clock_timestamp(),
 foreign key(business_id,fingerprint) references queue_private.notify_contacts
);
create index notify_consent_lookup on queue_private.notify_consent_history(business_id,fingerprint,recorded_at desc);
create table queue_private.notify_deliveries (
 id uuid primary key default gen_random_uuid(), business_id uuid not null, fingerprint bytea not null,
 token_id uuid, order_id uuid, outbox_id bigint references queue_private.order_notification_outbox,
 event_type text not null, event_key bigint not null, channel queue_private.notify_channel not null,
 template text not null, reference text not null, detail text not null default '',
 scheduled_at timestamptz not null default now(), created_at timestamptz not null default now(),
 attempts int not null default 0, lease uuid, locked_at timestamptz,
 status text not null default 'pending' check(status in
 ('pending','claimed','sending','retry','accepted','sent','delivered','failed','dead_letter','suppressed','sandbox')),
 provider_id text, last_error text, sent_at timestamptz, delivered_at timestamptz, failed_at timestamptz,
 foreign key(business_id,fingerprint) references queue_private.notify_contacts,
 foreign key(business_id,token_id) references public.queue_tokens(business_id,id),
 foreign key(order_id,business_id) references queue_private.service_orders(id,business_id),
 check(num_nonnulls(token_id,order_id)=1), unique(channel,provider_id)
);
create unique index notify_one_event on queue_private.notify_deliveries(coalesce(token_id,order_id),event_type,event_key,channel);
create index notify_due on queue_private.notify_deliveries(scheduled_at,id) where status in ('pending','retry');
create index notify_leases on queue_private.notify_deliveries(locked_at) where status in ('sending','claimed');
create index notify_history on queue_private.notify_deliveries(business_id,created_at desc);
create index notify_customer_history on queue_private.notify_deliveries(business_id,fingerprint,created_at desc);
create table queue_private.notify_wait_baselines (
 token_id uuid primary key references public.queue_tokens, earliest_turn timestamptz not null
);
create table queue_private.notify_limits (
 user_id uuid primary key references auth.users, minute timestamptz not null, changes int not null
);
create function queue_private.limit_notification_changes() returns void language plpgsql set search_path='' as $$
declare changes int;
begin
 insert into queue_private.notify_limits as l values(auth.uid(),date_trunc('minute',now()),1)
 on conflict(user_id) do update set minute=excluded.minute,changes=case when l.minute=excluded.minute then l.changes+1 else 1 end
 returning l.changes into changes;
 if changes>30 then raise exception 'Too many preference changes. Retry in one minute';end if;
end $$;
do $$ declare n text; begin
 foreach n in array array['notify_settings','notify_contacts','notify_consent_history','notify_deliveries','notify_wait_baselines','notify_limits'] loop
 execute format('alter table queue_private.%I enable row level security',n);
 execute format('revoke all on queue_private.%I from public, anon, authenticated',n);
 end loop;
end $$;

create function public.configure_notifications(shop uuid, enabled text[], arrival_buffer int, approaching int, significant_delay int, template_profile text)
returns void language plpgsql security definer set search_path='' as $$
begin
 perform queue_private.require_owner(shop);
 perform queue_private.limit_notification_changes();
 insert into queue_private.notify_settings(business_id,channels,buffer_minutes,approach_ahead,delay_minutes,profile)
 values(shop,enabled::queue_private.notify_channel[],arrival_buffer,approaching,significant_delay,template_profile)
 on conflict(business_id) do update set channels=excluded.channels,buffer_minutes=excluded.buffer_minutes,
 approach_ahead=excluded.approach_ahead,delay_minutes=excluded.delay_minutes,profile=excluded.profile,last_scan=null;
 update queue_private.notify_deliveries set status='suppressed',last_error='Business disabled channel'
 where business_id=shop and not(channel=any(enabled::queue_private.notify_channel[])) and status in ('pending','claimed','retry');
end $$;
create function public.save_notification_preferences(shop uuid, enabled text[], travel int, device jsonb)
returns void language plpgsql security definer set search_path='' as $$
declare fp bytea:=queue_private.verified_phone_fingerprint(); chosen queue_private.notify_channel[]:=enabled;
 previous queue_private.notify_contacts; ch queue_private.notify_channel; number text;
begin
 if chosen is null or array_position(chosen,null) is not null then raise exception 'Invalid channels'; end if;
 select '+'||ltrim(phone,'+') into strict number from auth.users where id=auth.uid();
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

create function queue_private.enqueue_notice(shop uuid, fp bytea, ticket uuid, ord uuid, source_id bigint,
 kind text, key bigint, label text, info text default '') returns void language sql set search_path='' as $$
 insert into queue_private.notify_deliveries(business_id,fingerprint,token_id,order_id,outbox_id,event_type,event_key,channel,template,reference,detail)
 select shop,fp,ticket,ord,source_id,kind,key,ch,s.profile||'.'||kind,label,info
 from queue_private.notify_contacts c join queue_private.notify_settings s using(business_id)
 cross join lateral unnest(s.channels) ch
 where c.business_id=shop and c.fingerprint=fp and ch=any(c.channels)
 on conflict do nothing
$$;

create function queue_private.route_order_notice() returns trigger language plpgsql set search_path='' as $$
declare o queue_private.service_orders; label text;
begin
 select * into strict o from queue_private.service_orders where id=new.order_id;
 select st.label into label from queue_private.order_stages st where st.workflow_id=o.workflow_id and st.position=o.stage;
 perform queue_private.enqueue_notice(o.business_id,o.customer_fingerprint,null,o.id,new.id,new.event_type,new.event_key,'SO-'||o.order_no,
 case when new.event_type in ('expected_completion_changed','order_delayed') then
 concat_ws(' ',o.promised_date,to_char(o.promised_time,'HH24:MI'),o.timezone) else label end);
 return new;
end $$;
create trigger route_order_notice after insert on queue_private.order_notification_outbox for each row execute function queue_private.route_order_notice();
-- Working stages carry the business's actual stage label, including custom repair workflows.
alter table queue_private.order_notification_outbox drop constraint order_notification_outbox_event_type_check;
alter table queue_private.order_notification_outbox add check(event_type in ('order_created','expected_completion_changed','order_ready',
 'order_delayed','order_completed','service_progress','repair_started','repair_completed'));
-- Keep historical orders on their immutable workflow version.
drop index queue_private.one_default_order_workflow;
create unique index default_order_workflow_versions on queue_private.order_workflows(category,version) where business_id is null;
with versions as (
 insert into queue_private.order_workflows(category,version)
 select category,2 from queue_private.order_workflows where business_id is null and category in ('Bike & Motorcycle Repair','Appliance Repair')
 returning id,category
)
insert into queue_private.order_stages(workflow_id,position,label,kind)
 select v.id,pos,label,case pos when 7 then 'complete' when 6 then 'ready' else 'working' end
 from versions v cross join lateral unnest(array[
 case when v.category='Appliance Repair' then 'Service Request Received' else 'Vehicle Received' end,
 'Inspection','Repair In Progress','Testing','Repair Completed','Ready for Pickup',
 case when v.category='Appliance Repair' then 'Completed' else 'Delivered' end
 ]) with ordinality as stages(label,pos);
create function queue_private.route_work_stage() returns trigger language plpgsql set search_path='' as $$
declare o queue_private.service_orders; notice_kind text;
begin
 if new.stage>1 and exists(select from queue_private.order_stages where workflow_id=new.workflow_id and position=new.stage and kind='working')
 and exists(select from queue_private.order_workflows where id=new.workflow_id and category<>'Boutique & Tailoring') then
 select * into strict o from queue_private.service_orders where id=new.order_id;
 select case lower(label) when 'repair in progress' then 'repair_started' when 'repair completed' then 'repair_completed'
 else 'service_progress' end into notice_kind from queue_private.order_stages where workflow_id=new.workflow_id and position=new.stage;
 perform queue_private.emit_order_event(o,notice_kind,new.stage);
 end if;
 return new;
end $$;
create trigger route_work_stage after insert on queue_private.order_status_history for each row execute function queue_private.route_work_stage();

create function queue_private.route_queue_notice() returns trigger language plpgsql set search_path='' as $$
declare kind text;
begin
 kind:=case new.kind when 'joined' then 'token_created' when 'called' then 'token_called'
 when 'skip' then 'token_skipped' when 'cancel' then 'token_cancelled' when 'paused' then 'queue_paused' end;
 if kind is not null then
 perform queue_private.enqueue_notice(t.business_id,v.fingerprint,t.id,null,null,kind,new.id,'#'||t.number)
 from public.queue_tokens t join queue_private.customer_verifications v on v.id=t.verification_id
 where t.business_id=new.business_id and (t.id=new.token_id or (new.kind='paused' and t.status in ('waiting','called')));
 end if;
 return new;
end $$;
create trigger route_queue_notice after insert on public.queue_events for each row execute function queue_private.route_queue_notice();

create function public.notification_dashboard(shop uuid, owner_view boolean) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare fp bytea; s queue_private.notify_settings; c queue_private.notify_contacts;
begin
 if owner_view then perform queue_private.require_owner(shop);
 else fp:=queue_private.verified_phone_fingerprint();
 select * into c from queue_private.notify_contacts where business_id=shop and fingerprint=fp;end if;
 select * into s from queue_private.notify_settings where business_id=shop;
 return jsonb_build_object('channels',coalesce(s.channels,'{}'),'buffer',coalesce(s.buffer_minutes,10),
 'approaching',coalesce(s.approach_ahead,2),'delay',coalesce(s.delay_minutes,15),'profile',coalesce(s.profile,'standard'),
 'consent',coalesce(c.channels,'{}'),'travel',c.travel_minutes,
 'history',coalesce((select jsonb_agg(to_jsonb(h) order by h.created_at desc) from (
 select reference,event_type,channel,status,attempts,last_error,created_at,scheduled_at,sent_at,delivered_at from queue_private.notify_deliveries
 where business_id=shop and (owner_view or fingerprint=fp) order by created_at desc,id limit 100) h),'[]'));
end $$;
revoke all on all functions in schema queue_private from public,anon,authenticated;
revoke all on function public.configure_notifications(uuid,text[],int,int,int,text),public.save_notification_preferences(uuid,text[],int,jsonb),
 public.notification_dashboard(uuid,boolean) from public,anon,authenticated;
grant execute on function public.configure_notifications(uuid,text[],int,int,int,text),public.save_notification_preferences(uuid,text[],int,jsonb),
 public.notification_dashboard(uuid,boolean) to authenticated;
commit;
