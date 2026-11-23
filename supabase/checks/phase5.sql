-- Run after migration and after a staged restore using a database administrator.
begin transaction read only;
do $$ declare privileged regprocedure;begin
 if not coalesce((public.platform_health()->>'migrated')::boolean,false) then raise exception 'Phase 5 schema incomplete';end if;
 if exists(select from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='queue_private'
 and c.relkind='r' and not c.relrowsecurity) then raise exception 'Private table without RLS';end if;
 if has_schema_privilege('anon','queue_private','usage') or has_schema_privilege('authenticated','queue_private','usage')
 then raise exception 'Private schema accessible to clients';end if;
 foreach privileged in array array['public.platform_health()'::regprocedure,'public.prepare_notification(uuid,uuid)'::regprocedure,
 'public.claim_notifications(integer)'::regprocedure,'public.report_notification_worker(text[])'::regprocedure] loop
 if has_function_privilege('authenticated',privileged,'EXECUTE') or has_function_privilege('anon',privileged,'EXECUTE') then raise exception 'Worker grant drift';end if;
 end loop;
 if exists(select from public.businesses b left join queue_private.tenant_usage u on u.business_id=b.id
 left join queue_private.subscriptions s on s.business_id=b.id left join queue_private.business_profiles p on p.business_id=b.id
 where s.plan is null or p.business_id is null or
 u.tokens is distinct from (select count(*) from public.queue_tokens t where t.business_id=b.id and t.ended_at is null)
 or u.orders is distinct from (select count(*) from queue_private.service_orders o where o.business_id=b.id and o.completed_at is null))
 then raise exception 'Tenant records or metered usage inconsistent';end if;
end $$;
commit;
