begin;
create function public.queue_directory() returns jsonb language sql stable security definer set search_path='' as $$
 select coalesce(jsonb_agg(to_jsonb(b) || jsonb_build_object(
   'state',q.state,'owned',o.owner_id=auth.uid() and auth.uid() is not null,
   'visited',exists(select from public.queue_tokens t where t.customer_id=auth.uid() and t.business_id=b.id),
   'active_visit',exists(select from public.queue_tokens t where t.customer_id=auth.uid() and t.business_id=b.id and t.ended_at is null),
   'services',coalesce((select jsonb_agg(to_jsonb(s) order by s.name) from public.services s where s.business_id=b.id and s.available),'[]'::jsonb)
 ) order by b.name,b.id),'[]'::jsonb) from public.businesses b join public.queues q on q.business_id=b.id
 join public.business_owners o on o.business_id=b.id
$$;
create function public.queue_snapshot(shop uuid,history_page int default 0) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare q public.queues; owner_access boolean; result jsonb;
begin
 select * into q from public.queues where business_id=shop;
 if not found then raise exception 'Business queue not found'; end if;
 select exists(select from public.business_owners where business_id=shop and owner_id=auth.uid()) into owner_access;
 with visible as (
   select id,number,service_name,minutes,status,arrival,started_at,skip_after,ended_at,customer_id=auth.uid() as mine
    from public.queue_tokens where business_id=shop and (owner_access or customer_id=auth.uid())
 ), past as (
   select * from visible where ended_at is not null order by ended_at desc,number desc
   limit 25 offset (greatest(0,history_page)::bigint*25)
 )
 select jsonb_build_object(
  'business',(select to_jsonb(b) from public.businesses b where b.id=shop),
  'queue',to_jsonb(q),'owner',owner_access,'within_hours',queue_private.within_hours(q),'server_time',now(),
  'services',coalesce((select jsonb_agg(to_jsonb(s) order by s.name,s.id) from public.services s where s.business_id=shop and (owner_access or available)),'[]'::jsonb),
  'workload',coalesce((select jsonb_agg(jsonb_build_object('number',number,'minutes',minutes,'status',status,'started_at',started_at,'skip_after',skip_after) order by number)
    from public.queue_tokens where business_id=shop and status in ('waiting','called','serving')),'[]'::jsonb),
  'tokens',coalesce((select jsonb_agg(to_jsonb(v) order by number) from visible v where ended_at is null),'[]'::jsonb),
  'history',coalesce((select jsonb_agg(to_jsonb(p) order by ended_at desc,number desc) from past p),'[]'::jsonb),
  'history_count',(select count(*) from visible where ended_at is not null)
 ) into result;
 return result;
end $$;
revoke all on function public.queue_directory(), public.queue_snapshot(uuid,int) from public,anon,authenticated;
grant execute on function public.queue_directory(), public.queue_snapshot(uuid,int) to anon,authenticated;
commit;

