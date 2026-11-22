begin;
create function public.order_workspaces() returns jsonb language sql stable security definer set search_path='' as $$
 select coalesce(jsonb_agg(to_jsonb(s)||jsonb_build_object('name',b.name,'workflows',(
 select jsonb_object_agg(cat,(select jsonb_agg(st.label order by st.position) from queue_private.order_stages st
 where st.workflow_id=queue_private.order_workflow(s.business_id,cat))) from unnest(enum_range(null::queue_private.order_category)) cat
 )) order by b.name,b.id),'[]') from queue_private.order_settings s join public.businesses b on b.id=s.business_id
 join public.business_owners m on m.business_id=b.id where m.owner_id=auth.uid()
$$;
create view queue_private.order_overview as select o.id,o.order_no,o.business_id,b.name business_name,
 o.customer_name,o.customer_phone,o.customer_fingerprint,o.description,w.category,o.workflow_id,o.stage,st.label status,st.kind,
 o.promised_date,o.promised_time,o.timezone,o.created_at,o.completed_at,o.estimate_paise,o.advance_paise,o.balance_paise,o.revision,
 (st.kind='working' and o.due_at<=now()) overdue from queue_private.service_orders o
 join queue_private.order_workflows w on w.id=o.workflow_id join public.businesses b on b.id=o.business_id
 join queue_private.order_stages st on (st.workflow_id,st.position)=(o.workflow_id,o.stage);
revoke all on queue_private.order_overview from public,anon,authenticated;

create function public.list_service_orders(shop uuid,search_text text,bucket text,stage_name text,due_date date,page integer)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare fp bytea; result jsonb;
begin
 if shop is null then
  fp:=queue_private.verified_phone_fingerprint();
 else perform queue_private.require_owner(shop);end if;
 if page is null or page<0 or bucket not in ('all','pending','ready','completed','overdue') then raise exception 'Invalid order filter';end if;
 with scoped as materialized (
 select * from queue_private.order_overview v where case when shop is null then v.customer_fingerprint=fp else v.business_id=shop end
 ), filtered as (
 select * from scoped v where (due_date is null or promised_date=due_date) and (stage_name='' or status=stage_name)
 and (search_text='' or strpos(lower('SO-'||order_no||' '||id::text),lower(trim(search_text)))>0
 or (shop is not null and (strpos(lower(customer_name),lower(trim(search_text)))>0 or strpos(customer_phone,trim(search_text))>0)))
 and case bucket when 'pending' then kind<>'complete' when 'ready' then kind='ready' when 'completed' then kind='complete' when 'overdue' then overdue else true end
 ), visible as (select * from filtered order by order_no desc limit 25 offset (page::bigint*25))
 select jsonb_build_object('total',(select count(*) from filtered),
 'counts',(select jsonb_build_object('pending',count(*) filter(where kind<>'complete'),'completed',count(*) filter(where kind='complete'),
 'ready',count(*) filter(where kind='ready'),'overdue',count(*) filter(where overdue)) from scoped),
 'statuses',coalesce((select jsonb_agg(distinct status order by status) from scoped),'[]'),
 'orders',coalesce((select jsonb_agg((to_jsonb(v)-'customer_fingerprint'-'customer_phone'-'workflow_id') order by order_no desc) from visible v),'[]'))
 into result;return result;
end $$;
create function public.service_order_detail(shop uuid,ticket uuid) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare v queue_private.order_overview; fp bytea; settings queue_private.order_settings;
begin
 if shop is null then
  fp:=queue_private.verified_phone_fingerprint();
 else perform queue_private.require_owner(shop);end if;
 select * into v from queue_private.order_overview s where s.id=ticket and case when shop is null then s.customer_fingerprint=fp else s.business_id=shop end;
 if not found then raise exception 'Order unavailable' using errcode='42501';end if;
 select * into strict settings from queue_private.order_settings where business_id=v.business_id;
 return (to_jsonb(v)-'customer_fingerprint'-'customer_phone'-'workflow_id')||jsonb_build_object(
 'phone',case when shop is not null then v.customer_phone end,'contact',settings.contact,'pickup',settings.pickup,
 'items',coalesce((select jsonb_agg(jsonb_build_object('label',label,'detail',detail) order by id) from queue_private.order_items where order_id=ticket),'[]'),
 'steps',(select jsonb_agg(jsonb_build_object('label',st.label,'kind',st.kind,'position',st.position,'at',h.recorded_at) order by st.position)
 from queue_private.order_stages st left join queue_private.order_status_history h on h.order_id=ticket and h.stage=st.position where st.workflow_id=v.workflow_id),
 'notes',coalesce((select jsonb_agg(jsonb_build_object('body',body,'visibility',visibility,'at',created_at) order by id)
 from queue_private.order_notes where order_id=ticket and (shop is not null or visibility='customer')),'[]'),
 'promises',(select jsonb_agg(jsonb_build_object('date',promised_date,'time',promised_time,'at',recorded_at) order by revision)
 from queue_private.order_promises where order_id=ticket));
end $$;
revoke all on function public.order_workspaces(),public.list_service_orders(uuid,text,text,text,date,int),public.service_order_detail(uuid,uuid) from public,anon,authenticated;
grant execute on function public.order_workspaces(),public.list_service_orders(uuid,text,text,text,date,int),public.service_order_detail(uuid,uuid) to authenticated;
commit;
