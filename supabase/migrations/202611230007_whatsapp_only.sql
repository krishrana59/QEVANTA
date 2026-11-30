begin;
-- Keep historical receipts, but never transfer consent between channels.
lock table queue_private.notify_settings, queue_private.notify_contacts, queue_private.notify_deliveries in share row exclusive mode;
update queue_private.notify_settings set channels=array_remove(array_remove(channels,'sms'),'push');
update queue_private.notify_contacts set channels=array_remove(array_remove(channels,'sms'),'push'),subscription=null;
alter table queue_private.notify_settings add constraint whatsapp_settings_only check(channels <@ array['whatsapp']::queue_private.notify_channel[]);
alter table queue_private.notify_contacts add constraint whatsapp_consent_only check(channels <@ array['whatsapp']::queue_private.notify_channel[]);
update queue_private.notify_deliveries set status='suppressed',lease=null,last_error='Notification channel retired'
where channel<>'whatsapp' and status in ('pending','retry','claimed');
update queue_private.notify_deliveries set status='dead_letter',lease=null,last_error='Submission unconfirmed at channel retirement'
where channel<>'whatsapp' and status='sending';
alter table queue_private.notify_deliveries add constraint whatsapp_dispatch_only
check(channel='whatsapp' or status not in ('pending','claimed','retry','sending'));

-- The operator test leases exactly one already-consented order confirmation.
create function public.claim_whatsapp_confirmation(target_order uuid, authorized_phone text)
returns table(job uuid,claim uuid) language sql security definer set search_path='' as $$
 update queue_private.notify_deliveries d set status='claimed',lease=gen_random_uuid(),locked_at=now()
 from queue_private.notify_contacts c where d.business_id=c.business_id and d.fingerprint=c.fingerprint
 and c.phone=authorized_phone and d.order_id=target_order and d.channel='whatsapp'
 and d.event_type='order_created' and d.status='pending' and d.scheduled_at<=now()
 returning d.id,d.lease
$$;
revoke all on function public.claim_whatsapp_confirmation(uuid,text) from public,anon,authenticated;
grant execute on function public.claim_whatsapp_confirmation(uuid,text) to service_role;
commit;
