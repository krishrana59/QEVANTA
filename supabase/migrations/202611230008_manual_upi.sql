begin;
create table queue_private.upi_settings (
 business_id uuid primary key references public.businesses, png bytea not null
);
create table queue_private.upi_payments (
 id uuid primary key, business_id uuid not null, order_id uuid not null,
 amount bigint not null check(amount between 1 and 99999999999), reference text,
 status text not null default 'pending' check(status in ('pending','confirmed','rejected')),
 submitted_by uuid not null, submitted_at timestamptz not null default now(),
 verified_by uuid, verified_at timestamptz,
 check ((status='pending')=(verified_by is null) and (verified_by is null)=(verified_at is null)),
 foreign key(order_id,business_id) references queue_private.service_orders(id,business_id)
);
create unique index upi_pending_order on queue_private.upi_payments(order_id) where status='pending';
create unique index upi_confirmed_reference on queue_private.upi_payments(business_id,upper(reference)) where status='confirmed';
create index upi_order_history on queue_private.upi_payments(order_id,submitted_at);
create index upi_collections on queue_private.upi_payments(business_id,status,verified_at);
alter table queue_private.upi_payments enable row level security;
alter table queue_private.upi_settings enable row level security;
revoke all on queue_private.upi_payments,queue_private.upi_settings from public,anon,authenticated;

create function public.save_upi_qr(shop uuid, image_data text) returns void
language plpgsql security definer set search_path='' as $$
declare img bytea;
begin
 perform queue_private.require_owner(shop);
 if image_data is null or length(image_data)>700000 then raise exception 'Choose a PNG under 512 KiB'; end if;
 img:=decode(image_data,'base64');
 if length(img) not between 45 and 524288 or substring(img from 1 for 16)<>decode('89504e470d0a1a0a0000000d49484452','hex')
 or right(encode(substring(img from length(img)-11),'hex'),24)<>'0000000049454e44ae426082'
 then raise exception 'Invalid QR image'; end if;
 insert into queue_private.upi_settings values(shop,img)
 on conflict(business_id) do update set png=excluded.png;
end $$;

create function queue_private.upi_balance(o queue_private.service_orders) returns bigint language sql stable set search_path='' as $$
 select o.balance_paise-coalesce((select sum(amount)::bigint from queue_private.upi_payments where order_id=o.id and status='confirmed'),0)
$$;
create or replace view queue_private.order_overview as select o.id,o.order_no,o.business_id,b.name business_name,
 o.customer_name,o.customer_phone,o.customer_fingerprint,o.description,w.category,o.workflow_id,o.stage,st.label status,st.kind,
 o.promised_date,o.promised_time,o.timezone,o.created_at,o.completed_at,o.estimate_paise,o.advance_paise,queue_private.upi_balance(o) balance_paise,o.revision,
 (st.kind='working' and o.due_at<=now()) overdue from queue_private.service_orders o
 join public.businesses b on b.id=o.business_id join queue_private.order_workflows w on w.id=o.workflow_id
 join queue_private.order_stages st on (st.workflow_id,st.position)=(o.workflow_id,o.stage);

create function public.report_upi_payment(ticket uuid, request_key uuid, amount_paise bigint, txn_ref text)
returns void language plpgsql security definer set search_path='' as $$
declare o queue_private.service_orders; prior queue_private.upi_payments; fp bytea:=queue_private.verified_phone_fingerprint();
begin
 select * into o from queue_private.service_orders where id=ticket and customer_fingerprint=fp for update;
 if not found then raise exception 'Order unavailable'; end if;
 txn_ref:=nullif(trim(txn_ref),'');
 select * into prior from queue_private.upi_payments where id=request_key;
 if found then
  if prior.order_id=ticket and prior.submitted_by=auth.uid() and prior.amount=amount_paise and prior.reference is not distinct from txn_ref then return; end if;
  raise exception 'Payment request unavailable';
 end if;
 if not exists(select from queue_private.upi_settings where business_id=o.business_id) then raise exception 'Payment QR unavailable'; end if;
 if amount_paise is null or amount_paise not between 1 and queue_private.upi_balance(o) or length(txn_ref)>80 then raise exception 'Check the amount and reference'; end if;
 if exists(select from queue_private.upi_payments where order_id=ticket and status='pending') then raise exception 'A payment is awaiting verification'; end if;
 insert into queue_private.upi_payments(id,business_id,order_id,amount,reference,submitted_by)
 values(request_key,o.business_id,ticket,amount_paise,txn_ref,auth.uid());
end $$;

create function public.review_upi_payment(shop uuid, payment uuid, approve boolean) returns void
language plpgsql security definer set search_path='' as $$
declare p queue_private.upi_payments; o queue_private.service_orders; decision text;
begin
 perform queue_private.require_owner(shop);
 if approve is null then raise exception 'Choose a decision'; end if;
 decision:=case when approve then 'confirmed' else 'rejected' end;
 select ord.* into o from queue_private.service_orders ord join queue_private.upi_payments t on t.order_id=ord.id
 where t.id=payment and t.business_id=shop for update of ord;
 if not found then raise exception 'Payment unavailable'; end if;
 select * into strict p from queue_private.upi_payments where id=payment for update;
 if p.status=decision then return; end if;
 if p.status<>'pending' then raise exception 'Payment already reviewed'; end if;
 if approve and p.amount>queue_private.upi_balance(o) then raise exception 'Payment exceeds remaining balance'; end if;
 update queue_private.upi_payments set status=decision,verified_by=auth.uid(),verified_at=now() where id=p.id;
end $$;

create function public.order_payments(ticket uuid, owner_view boolean) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare o queue_private.service_orders;
begin
 select * into o from queue_private.service_orders where id=ticket;
 if not found then raise exception 'Order unavailable'; end if;
 if owner_view then perform queue_private.require_owner(o.business_id);
 elsif o.customer_fingerprint is distinct from queue_private.verified_phone_fingerprint() then raise exception 'Order unavailable'; end if;
 return jsonb_build_object('qr',(select replace(encode(png,'base64'),chr(10),'') from queue_private.upi_settings where business_id=o.business_id),
 'balance',queue_private.upi_balance(o),'received',o.estimate_paise-queue_private.upi_balance(o),'advance',o.advance_paise,
 'history',coalesce((select jsonb_agg(jsonb_build_object('id',id,'amount',amount,'status',status,'reference',reference,
 'at',submitted_at,'verified_at',verified_at,'verifier',case when owner_view then verified_by end) order by submitted_at desc)
 from queue_private.upi_payments where order_id=ticket),'[]'));
end $$;

create function public.upi_dashboard(shop uuid) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare zone text;
begin
 perform queue_private.require_owner(shop);
 select timezone into strict zone from queue_private.order_settings where business_id=shop;
 return (with collections as (
 select advance_paise amount,created_at at time zone zone as local_time from queue_private.service_orders where business_id=shop
 union all select amount,verified_at at time zone zone from queue_private.upi_payments where business_id=shop and status='confirmed')
 select jsonb_build_object('qr',(select replace(encode(png,'base64'),chr(10),'') from queue_private.upi_settings where business_id=shop),
 'today',coalesce(sum(amount) filter(where local_time::date=(now() at time zone zone)::date),0),
 'month',coalesce(sum(amount) filter(where date_trunc('month',local_time)=date_trunc('month',now() at time zone zone)),0),
 'total',coalesce(sum(amount),0),'pending',coalesce((select jsonb_agg(jsonb_build_object('id',p.id,'order_no',o.order_no,
 'name',o.customer_name,'amount',p.amount,'reference',p.reference) order by p.submitted_at)
 from queue_private.upi_payments p join queue_private.service_orders o on o.id=p.order_id where p.business_id=shop and p.status='pending'),'[]')) from collections);
end $$;
revoke all on function public.save_upi_qr(uuid,text),public.report_upi_payment(uuid,uuid,bigint,text),public.review_upi_payment(uuid,uuid,boolean),public.order_payments(uuid,boolean),public.upi_dashboard(uuid) from public,anon,authenticated;
grant execute on function public.save_upi_qr(uuid,text),public.report_upi_payment(uuid,uuid,bigint,text),public.review_upi_payment(uuid,uuid,boolean),public.order_payments(uuid,boolean),public.upi_dashboard(uuid) to authenticated;
commit;
