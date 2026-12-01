-- Execute once as project administrator AFTER sandbox deployment and review.
-- The named job is updated in place on repeated execution by the same role.
begin;
do $$
begin
  if not exists (select from vault.decrypted_secrets where name = 'notification_cron_secret'
                 and length(decrypted_secret) >= 32) then
    raise exception 'Set notification_cron_secret in Vault first';
  end if;
end $$;
select cron.schedule('qevanta-notification-tick', '* * * * *', $job$
  with tick as (select floor(extract(epoch from now()))::bigint::text as stamp)
  select net.http_post(
    url := 'https://xwaomlggrhfsvqjfldlt.supabase.co/functions/v1/notification-tick',
    headers := jsonb_build_object('Content-Type','application/json','x-qevanta-timestamp',stamp,
      'x-qevanta-signature',encode(extensions.hmac('notification-tick:' || stamp,
        (select decrypted_secret from vault.decrypted_secrets where name='notification_cron_secret'), 'sha256'),'hex')),
    body := '{}'::jsonb, timeout_milliseconds := 110000
  ) from tick;
$job$);
commit;
