begin;
-- Use the same earliest-free-provider calculation as the public queue estimate.
create function queue_private.wait_projection(shop uuid)
returns table(ticket uuid,ahead int,wait_minutes int) language plpgsql stable set search_path='' as $$
declare q public.queues; lanes numeric[]; t public.queue_tokens; slot int:=0; wait numeric;
begin
 select * into q from public.queues where business_id=shop;
 if q.state is distinct from 'open' then return;end if;
 lanes:=array_fill(0::numeric,array[q.providers]);
 for t in select * from public.queue_tokens where business_id=shop and status in ('called','serving') order by number loop
 slot:=slot+1;
 lanes[slot]:=case when t.status='serving' then greatest(1,t.minutes-extract(epoch from (now()-t.started_at))/60)
 else t.minutes+greatest(0,extract(epoch from (t.skip_after-now()))/60) end;
 end loop;
 ahead:=slot;
 for t in select * from public.queue_tokens where business_id=shop and status='waiting' order by number loop
 select min(x) into wait from unnest(lanes) x;
 slot:=array_position(lanes,wait);ticket:=t.id;wait_minutes:=ceil(wait);return next;
 lanes[slot]:=wait+t.minutes;ahead:=ahead+1;
 end loop;
end $$;

create function public.scan_notifications() returns void language plpgsql security definer set search_path='' as $$
declare s queue_private.notify_settings; r record; earliest timestamptz;
begin
 perform queue_private.enqueue_due_order_delays();
 for s in select n.* from queue_private.notify_settings n join public.queues q using(business_id)
 where cardinality(n.channels)>0 and q.state='open' and (n.last_scan is null or n.last_scan<now()-interval '15 seconds')
 order by n.last_scan nulls first,n.business_id limit 200 for update of n skip locked loop
 update queue_private.notify_settings set last_scan=now() where business_id=s.business_id;
 for r in select p.*,c.fingerprint,t.number,t.arrival,c.travel_minutes from queue_private.wait_projection(s.business_id) p
 join public.queue_tokens t on t.id=p.ticket join queue_private.customer_verifications v on v.id=t.verification_id
 join queue_private.notify_contacts c on c.business_id=t.business_id and c.fingerprint=v.fingerprint
 where c.channels && s.channels loop
 insert into queue_private.notify_wait_baselines(token_id,earliest_turn) values(r.ticket,now()+make_interval(mins=>r.wait_minutes))
 on conflict(token_id) do update set earliest_turn=least(excluded.earliest_turn,queue_private.notify_wait_baselines.earliest_turn)
 returning earliest_turn into earliest;
 if r.ahead<=s.approach_ahead then
 perform queue_private.enqueue_notice(s.business_id,r.fingerprint,r.ticket,null,null,'queue_approaching',1,'#'||r.number);
 end if;
 if r.arrival='remote' and r.wait_minutes<=coalesce(r.travel_minutes,0)+s.buffer_minutes then
 perform queue_private.enqueue_notice(s.business_id,r.fingerprint,r.ticket,null,null,'arrival_reminder',1,'#'||r.number);
 end if;
 if now()+make_interval(mins=>r.wait_minutes)>=earliest+make_interval(mins=>s.delay_minutes) then
 perform queue_private.enqueue_notice(s.business_id,r.fingerprint,r.ticket,null,null,'queue_delayed',1,'#'||r.number);
 end if;
 end loop;
 end loop;
 -- A claimed job never reached the network. A lost sending lease might have.
 update queue_private.notify_deliveries set status='pending',lease=null where status='claimed' and locked_at<now()-interval '2 minutes';
 update queue_private.notify_deliveries set status='dead_letter',last_error='Unconfirmed submission; reconcile with provider',
 failed_at=now() where status='sending' and locked_at<now()-interval '2 minutes';
end $$;
create function public.claim_notifications(batch int) returns table(job uuid,claim uuid)
language sql security definer set search_path='' as $$
 with picked as (select id from queue_private.notify_deliveries where status in ('pending','retry') and scheduled_at<=now()
 order by scheduled_at,created_at,id limit least(greatest(batch,0),50) for update skip locked)
 update queue_private.notify_deliveries d set status='claimed',lease=gen_random_uuid(),locked_at=now()
 from picked where d.id=picked.id returning d.id,d.lease
$$;

create function public.prepare_notification(job uuid,claim uuid) returns jsonb language plpgsql security definer set search_path='' as $$
declare d queue_private.notify_deliveries; c queue_private.notify_contacts; s queue_private.notify_settings;
 t public.queue_tokens; o queue_private.service_orders; stage_kind text; qstate text; w record; why text; defer_job boolean:=false; business text;
begin
 select * into d from queue_private.notify_deliveries where id=job and lease=claim and status='claimed' for update;
 if not found then return null;end if;
 select * into strict c from queue_private.notify_contacts where business_id=d.business_id and fingerprint=d.fingerprint;
 select * into strict s from queue_private.notify_settings where business_id=d.business_id;
 if not(d.channel=any(c.channels) and d.channel=any(s.channels)) or not exists(select from auth.users u where u.id=c.customer_id
 and u.phone_confirmed_at is not null and '+'||ltrim(u.phone,'+')=c.phone) then why:='Consent or verified destination unavailable';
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

create function public.finish_notification(job uuid,claim uuid,outcome text,provider_ref text,problem text,retry_seconds int)
returns void language plpgsql security definer set search_path='' as $$
declare d queue_private.notify_deliveries;
begin
 select * into d from queue_private.notify_deliveries where id=job and lease=claim and status='sending' for update;
 if not found then return;end if;
 if outcome not in ('accepted','retry','failed','dead_letter','sandbox') or outcome='accepted' and d.channel<>'push' and nullif(provider_ref,'') is null then raise exception 'Invalid submission outcome';end if;
 if outcome='retry' and d.attempts>=6 then outcome:='dead_letter';end if;
 update queue_private.notify_deliveries set status=outcome,provider_id=provider_ref,last_error=left(problem,160),
 failed_at=case when outcome in ('failed','dead_letter') then now() end,
 scheduled_at=case when outcome='retry' then now()+make_interval(secs=>greatest(5*power(2,d.attempts-1)::int,least(86400,retry_seconds))) else scheduled_at end
 where id=job;
end $$;
-- The signed provider callback includes our correlation ID even if it races the HTTP response.
create function public.notification_receipt(job uuid,via text,provider_ref text,delivery text,problem text)
returns void language plpgsql security definer set search_path='' as $$
declare d queue_private.notify_deliveries;
begin
 if via not in ('sms','whatsapp') or delivery not in ('sent','delivered','failed') or nullif(provider_ref,'') is null then return;end if;
 select * into d from queue_private.notify_deliveries where id=job and channel=via::queue_private.notify_channel for update;
 if not found or (d.provider_id is not null and d.provider_id<>provider_ref) or
 d.status not in ('sending','accepted','dead_letter','sent','delivered','failed') or d.status='delivered'
 or d.status='failed' and delivery<>'delivered' then return;end if;
 update queue_private.notify_deliveries set status=delivery,provider_id=provider_ref,
 sent_at=case when delivery in ('sent','delivered') then coalesce(sent_at,now()) else sent_at end,
 delivered_at=case when delivery='delivered' then now() end,
 failed_at=case when delivery='failed' then coalesce(failed_at,now()) end,
 last_error=case when delivery='failed' then left(problem,160) end where id=job;
end $$;
create table queue_private.notify_stops(provider_event text primary key, received_at timestamptz not null default now());
alter table queue_private.notify_stops enable row level security;
revoke all on queue_private.notify_stops from public,anon,authenticated;
create function public.notification_stop(provider_event text, via text, sender text) returns void language plpgsql security definer set search_path='' as $$
declare fp bytea:=queue_private.phone_fingerprint(ltrim(sender,'+')); ch queue_private.notify_channel:=via;
begin
 if via not in ('whatsapp','sms') then return;end if;
 insert into queue_private.notify_stops values(via||':'||provider_event,now()) on conflict do nothing;
 if not found then return;end if;
 with removed as (update queue_private.notify_contacts set channels=array_remove(channels,ch)
 where fingerprint=fp and ch=any(channels) returning business_id,customer_id)
 insert into queue_private.notify_consent_history(business_id,fingerprint,customer_id,channel,enabled,evidence)
 select business_id,fp,customer_id,ch,false,'Signed provider STOP' from removed;
 update queue_private.notify_deliveries set status='suppressed',last_error='Customer opted out' where fingerprint=fp and channel=ch and status in ('claimed','pending','retry');
end $$;
revoke all on all functions in schema queue_private from public,anon,authenticated;
do $$ declare f regprocedure;begin
 for f in select oid::regprocedure from pg_proc where pronamespace='public'::regnamespace and proname in
 ('scan_notifications','claim_notifications','prepare_notification','finish_notification','notification_receipt','notification_stop') loop
 execute format('revoke all on function %s from public,anon,authenticated',f);
 execute format('grant execute on function %s to service_role',f);
 end loop;
end $$;
commit;
