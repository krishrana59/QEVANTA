-- All three business registration RPCs call this private guard before writing.
create or replace function queue_private.require_registration_session() returns void
language plpgsql stable set search_path='' as $$
begin
  if auth.jwt()->>'is_anonymous' = 'true' then
    raise exception 'Verify your email before registering a business' using errcode='42501';
  end if;
  perform queue_private.require_registration_email();
end $$;
