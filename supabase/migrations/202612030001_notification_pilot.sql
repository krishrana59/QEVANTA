begin;

-- Attach the authoritative tenant ID only after the existing preparation owns the lease.
create function public.prepare_pilot_notification(job uuid, claim uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  payload jsonb;
  tenant uuid;
  event_created timestamptz;
begin
  payload := public.prepare_notification(job, claim);
  if payload is null then return null; end if;
  -- Scanned reminders originate at first enqueue. For triggered deliveries use the source event.
  select d.business_id, case
      when d.order_id is not null then o.created_at
      when d.event_type in ('queue_approaching','arrival_reminder','queue_delayed') then d.created_at
      else q.created_at end
    into strict tenant, event_created
    from queue_private.notify_deliveries d
    left join queue_private.order_notification_outbox o on o.id=d.outbox_id and o.order_id=d.order_id
    left join public.queue_events q on q.id=d.event_key and q.business_id=d.business_id
    where d.id = job and d.lease = claim and d.status = 'sending';
  return payload || jsonb_build_object('business_id', tenant, 'event_created_at', event_created);
end $$;
revoke all on function public.prepare_pilot_notification(uuid,uuid) from public, anon, authenticated;
grant execute on function public.prepare_pilot_notification(uuid,uuid) to service_role;
commit;
