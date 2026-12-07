begin;
set local lock_timeout='5s';

-- Existing advances and verified UPI claims remain the source of truth. This journal
-- stores additional cash movements and corrections. Application roles cannot rewrite it.
alter table queue_private.service_orders add column advance_method text check(advance_method in ('cash','upi')),
 add column advance_reference text check(length(advance_reference)<=80),
 add column advance_recorded_by uuid;
create table queue_private.finance_movements (
 id uuid primary key default gen_random_uuid(),
 business_id uuid not null references public.businesses,
 order_id uuid,
 kind text not null check(kind in ('receipt','expense','refund','receipt_reversal','expense_reversal')),
 amount bigint not null check(amount between 1 and 99999999999),
 method text not null check(method in ('cash','upi','bank','card','other')),
 day date not null,
 label text not null check(length(label)<=120),
 category text check(length(category) between 1 and 60),
 notes text not null check(length(notes)<=1000),
 reference text check(length(reference)<=80),
 origin_kind text check(origin_kind in ('advance','upi','receipt','expense')),
 origin_id uuid,
 replaces_expense_id uuid references queue_private.finance_movements,
 actor uuid not null,
 recorded_at timestamptz not null default clock_timestamp(),
 foreign key(order_id,business_id) references queue_private.service_orders(id,business_id),
 check ((origin_kind is null)=(origin_id is null)),
 check ((kind in ('receipt','expense'))=(origin_id is null)),
 check (kind not in ('expense','expense_reversal') or category is not null),
 check ((kind<>'expense' and kind<>'expense_reversal') or order_id is null),
 check (replaces_expense_id is null or kind='expense')
);
create index finance_movements_timeline on queue_private.finance_movements(business_id,day desc,recorded_at desc,id);
create index finance_movements_order on queue_private.finance_movements(business_id,order_id,kind) where order_id is not null;
create index finance_movements_origin on queue_private.finance_movements(business_id,origin_kind,origin_id) where origin_id is not null;
create unique index finance_expense_reversed_once on queue_private.finance_movements(business_id,origin_id) where kind='expense_reversal';
create table queue_private.finance_requests (
 business_id uuid not null references public.businesses,
 request_id uuid not null,
 actor uuid not null,
 digest bytea not null,
 movement_id uuid not null references queue_private.finance_movements,
 primary key(business_id,request_id)
);
create table queue_private.finance_upi_references (
 business_id uuid not null references public.businesses,
 reference text not null,
 source_kind text not null check(source_kind in ('advance','upi','receipt')),
 source_id uuid not null,
 primary key(business_id,reference)
);
alter table queue_private.finance_movements enable row level security;
alter table queue_private.finance_requests enable row level security;
alter table queue_private.finance_upi_references enable row level security;
revoke all on queue_private.finance_movements,queue_private.finance_requests,queue_private.finance_upi_references
 from public,anon,authenticated,service_role;

insert into queue_private.finance_upi_references(business_id,reference,source_kind,source_id)
 select business_id,upper(trim(reference)),'upi',id from queue_private.upi_payments
 where status='confirmed' and nullif(trim(reference),'') is not null
 order by verified_at,id on conflict do nothing;

create function queue_private.finance_reserve_upi(shop uuid,txn text,kind text,source uuid) returns void
language plpgsql set search_path='' as $$
declare normalized text:=upper(nullif(trim(txn),''));
 previous queue_private.finance_upi_references; previous_order uuid; previous_amount bigint; next_order uuid;
begin
 if normalized is null or length(normalized)>80 then raise exception 'Enter the UPI bank reference';end if;
 insert into queue_private.finance_upi_references values(shop,normalized,kind,source) on conflict do nothing;
 if found then return;end if;
 select * into strict previous from queue_private.finance_upi_references r
 where r.business_id=shop and r.reference=normalized for update;
 if previous.source_kind=kind and previous.source_id=source then return;end if;

 -- A fully reversed recording error can be corrected against the same order.
 -- A refund represents money returned and cannot release a bank reference.
 if kind='receipt' then
  if previous.source_kind='advance' then
   select o.id,o.advance_paise into previous_order,previous_amount
   from queue_private.service_orders o where o.business_id=shop and o.id=previous.source_id;
  elsif previous.source_kind='upi' then
   select p.order_id,p.amount into previous_order,previous_amount
   from queue_private.upi_payments p where p.business_id=shop and p.id=previous.source_id and p.status='confirmed';
  else
   select m.order_id,m.amount into previous_order,previous_amount
   from queue_private.finance_movements m where m.business_id=shop and m.id=previous.source_id and m.kind='receipt';
  end if;
  select m.order_id into next_order from queue_private.finance_movements m where m.business_id=shop and m.id=source;
  if found and previous_amount>0 and next_order is not distinct from previous_order and previous_amount=(
    select coalesce(sum(m.amount),0) from queue_private.finance_movements m where m.business_id=shop
      and m.origin_kind=previous.source_kind and m.origin_id=previous.source_id and m.kind='receipt_reversal'
  ) then
   update queue_private.finance_upi_references r set source_kind=kind,source_id=source
   where r.business_id=shop and r.reference=normalized;
   return;
  end if;
 end if;
 raise exception 'This UPI bank reference is already recorded';
end $$;

create function queue_private.finance_confirmed_upi() returns trigger language plpgsql set search_path='' as $$
begin
 if new.status='confirmed' and nullif(trim(new.reference),'') is not null
    and (tg_op='INSERT' or old.status is distinct from new.status) then
  perform queue_private.finance_reserve_upi(new.business_id,new.reference,'upi',new.id);
 end if;
 return new;
end $$;
create trigger finance_confirmed_upi after insert or update of status on queue_private.upi_payments
 for each row execute function queue_private.finance_confirmed_upi();

-- The existing creation command retains its request-key checks, CRM and notification logic.
alter function public.create_service_order(uuid,uuid,jsonb) set schema queue_private;
alter function queue_private.create_service_order(uuid,uuid,jsonb) rename to create_service_order_with_crm;
revoke all on function queue_private.create_service_order_with_crm(uuid,uuid,jsonb) from public,anon,authenticated,service_role;
create function public.create_service_order(shop uuid,request_key uuid,details jsonb) returns uuid
language plpgsql security definer set search_path='' as $$
declare ticket uuid; method text:=nullif(details->>'advance_method',''); txn text:=nullif(trim(details->>'advance_reference'),'');
begin
 if method is not null and (method not in ('cash','upi') or coalesce((details->>'advance')::bigint,0)<=0
   or (method='upi' and (txn is null or length(txn)>80)) or (method='cash' and txn is not null)) then
  raise exception 'Check the advance payment method and UPI reference';
 end if;
 ticket:=queue_private.create_service_order_with_crm(shop,request_key,details);
 if method is not null then
  update queue_private.service_orders set advance_method=method,advance_reference=txn,advance_recorded_by=auth.uid()
   where business_id=shop and id=ticket and advance_method is distinct from method;
  if found and method='upi' then perform queue_private.finance_reserve_upi(shop,txn,'advance',ticket);end if;
 end if;
 return ticket;
end $$;
revoke all on function public.create_service_order(uuid,uuid,jsonb) from public,anon,authenticated,service_role;
grant execute on function public.create_service_order(uuid,uuid,jsonb) to authenticated;

create or replace function queue_private.upi_balance(o queue_private.service_orders) returns bigint
language sql stable set search_path='' as $$
 select o.balance_paise
 - coalesce((select sum(p.amount)::bigint from queue_private.upi_payments p where p.order_id=o.id and p.status='confirmed'),0)
 - coalesce((select sum(case when m.kind='receipt' then m.amount else -m.amount end)::bigint
   from queue_private.finance_movements m where m.business_id=o.business_id and m.order_id=o.id),0)
$$;

create function queue_private.finance_timezone(shop uuid) returns text language sql stable set search_path='' as $$
 select case when queue_private.queue_category(b.category) then coalesce(q.timezone,s.timezone) else s.timezone end
 from public.businesses b join queue_private.order_settings s on s.business_id=b.id
 left join public.queues q on q.business_id=b.id where b.id=shop
$$;

create function queue_private.finance_entries(shop uuid,zone text,start_day date,end_day date,cutoff timestamptz)
returns table(id uuid,kind text,day date,recorded_at timestamptz,amount bigint,method text,label text,category text,
 notes text,reference text,order_id uuid,origin_kind text,origin_id uuid,actor uuid)
language sql stable set search_path='' as $$
 select o.id,'advance',(o.created_at at time zone zone)::date,o.created_at,o.advance_paise,coalesce(o.advance_method,'unspecified'),
  'Order advance','customer_advance',''::text,o.advance_reference,o.id,null::text,null::uuid,o.advance_recorded_by
 from queue_private.service_orders o where o.business_id=shop and o.advance_paise>0
  and (start_day is null or o.created_at>=start_day::timestamp at time zone zone)
  and (end_day is null or o.created_at<(end_day+1)::timestamp at time zone zone) and o.created_at<=cutoff
 union all
 select p.id,'upi',(p.verified_at at time zone zone)::date,p.verified_at,p.amount,'upi','Confirmed UPI payment',
  'order_payment',''::text,p.reference,p.order_id,null::text,null::uuid,p.verified_by
 from queue_private.upi_payments p where p.business_id=shop and p.status='confirmed'
  and (start_day is null or p.verified_at>=start_day::timestamp at time zone zone)
  and (end_day is null or p.verified_at<(end_day+1)::timestamp at time zone zone) and p.verified_at<=cutoff
 union all
 select m.id,m.kind,m.day,m.recorded_at,m.amount,m.method,m.label,m.category,m.notes,m.reference,m.order_id,m.origin_kind,coalesce(m.origin_id,m.replaces_expense_id),m.actor
 from queue_private.finance_movements m where m.business_id=shop
  and (start_day is null or m.day>=start_day) and (end_day is null or m.day<=end_day) and m.recorded_at<=cutoff
$$;

create function public.finance_record(shop uuid,request_key uuid,details jsonb) returns uuid
language plpgsql security definer set search_path='' as $$
declare previous queue_private.finance_requests; digest bytea:=sha256(convert_to(details::text,'UTF8'));
 action text:=details->>'action'; target uuid:=(details->>'target')::uuid; target_kind text:=details->>'target_kind';
 ticket uuid:=(details->>'order')::uuid; o queue_private.service_orders; source record;
 business_zone text; today date; day date:=(details->>'date')::date;
 amount bigint:=(details->>'amount')::bigint; method text:=details->>'method';
 category text:=nullif(trim(details->>'category'),''); label text:=trim(coalesce(details->>'label',''));
 memo text:=trim(coalesce(details->>'notes','')); reason text:=trim(coalesce(details->>'reason',''));
 txn text:=nullif(trim(details->>'reference'),''); previous_total bigint; entry uuid;
begin
 perform queue_private.require_owner(shop);
 if request_key is null or jsonb_typeof(details) is distinct from 'object' then raise exception 'Invalid finance request';end if;
 perform pg_advisory_xact_lock(hashtextextended(shop::text,924231));
 select * into previous from queue_private.finance_requests r where r.business_id=shop and r.request_id=request_key;
 if found then
  if previous.actor=auth.uid() and previous.digest=digest then return previous.movement_id;end if;
  raise exception 'This request was already used';
 end if;
 business_zone:=queue_private.finance_timezone(shop);
 today:=(now() at time zone business_zone)::date;
 if day is null or day>today or day<date '2000-01-01' then raise exception 'Enter a valid business date through today';end if;
 if action is null or action not in ('receipt','expense','edit_expense','reverse_expense','refund','reverse_receipt') then
  raise exception 'Choose a financial action';
 end if;
 if action in ('receipt','expense','edit_expense','refund') and
   (amount is null or amount not between 1 and 99999999999 or method is null or method not in ('cash','upi','bank','card','other')) then
   raise exception 'Check the amount and payment method';
 end if;
 if length(label)>120 or length(memo)>1000 or length(txn)>80 then raise exception 'Shorten the label, notes or reference';end if;
 if action in ('edit_expense','reverse_expense','refund','reverse_receipt') and length(reason) not between 1 and 500 then
  raise exception 'Enter a reason for the change';
 end if;

 if action in ('edit_expense','reverse_expense','refund','reverse_receipt') then
  if action in ('edit_expense','reverse_expense') then target_kind:='expense';end if;
  if target_kind is null or target_kind not in ('advance','upi','receipt','expense')
     or (action in ('refund','reverse_receipt') and target_kind='expense') then raise exception 'Invalid original transaction';end if;

  -- Read the origin by its own indexed ID. The order row lock also coordinates
  -- with existing customer UPI submissions and owner confirmations.
  if target_kind='advance' then
   select x.id order_id,(x.created_at at time zone business_zone)::date as day,x.advance_paise amount,
    coalesce(x.advance_method,'other') method,'Order advance' label,'customer_advance' category into source
   from queue_private.service_orders x where x.business_id=shop and x.id=target and x.advance_paise>0;
  elsif target_kind='upi' then
   select p.order_id,(p.verified_at at time zone business_zone)::date as day,p.amount,'upi'::text method,
    'Confirmed UPI payment' label,'order_payment' category into source
   from queue_private.upi_payments p where p.business_id=shop and p.id=target and p.status='confirmed';
  else
   select m.order_id,m.day,m.amount,m.method,m.label,m.category into source
   from queue_private.finance_movements m where m.business_id=shop and m.kind=target_kind and m.id=target;
  end if;
  if not found then raise exception 'Original transaction unavailable';end if;
  ticket:=source.order_id;
  if action<>'edit_expense' and day<source.day then raise exception 'Use a date on or after the original transaction';end if;
 end if;

 if ticket is not null then
  select * into o from queue_private.service_orders where business_id=shop and id=ticket for update;
  if not found then raise exception 'Order unavailable';end if;
 end if;

 if action in ('expense','edit_expense','reverse_expense') then
  if action<>'reverse_expense' and category is null then raise exception 'Choose an expense category';end if;
  if length(category)>60 then raise exception 'Expense category is too long';end if;
  if action<>'expense' then
   if exists(select from queue_private.finance_movements m where m.business_id=shop and m.origin_kind='expense' and m.origin_id=target) then
    raise exception 'This expense was already corrected or reversed';
   end if;
   insert into queue_private.finance_movements(business_id,kind,amount,method,day,label,category,notes,origin_kind,origin_id,actor)
   values(shop,'expense_reversal',source.amount,source.method,case when action='edit_expense' then source.day else day end,
    source.label,source.category,reason,'expense',target,auth.uid()) returning id into entry;
  end if;
  if action<>'reverse_expense' then
   insert into queue_private.finance_movements(business_id,kind,amount,method,day,label,category,notes,replaces_expense_id,actor)
   values(shop,'expense',amount,method,day,coalesce(nullif(label,''),category),category,memo,case when action='edit_expense' then target end,auth.uid()) returning id into entry;
  end if;
 elsif action='receipt' then
  category:=coalesce(category,case when ticket is null then 'service_income' else 'order_payment' end);
  if category in ('customer_advance','order_payment','remaining_payment') then
   if ticket is null then raise exception 'Choose an order for this income category';end if;
   if amount>queue_private.upi_balance(o) then raise exception 'Payment exceeds the remaining balance';end if;
   if category='remaining_payment' and amount<>queue_private.upi_balance(o) then
    raise exception 'The balance has changed. Review the order before recording the remaining payment';
   end if;
   if day<(o.created_at at time zone business_zone)::date then raise exception 'Payment date precedes the order';end if;
  elsif category in ('product_sale','service_income','other_income') then
   if ticket is not null then raise exception 'Standalone income cannot be applied to an order';end if;
  else
   raise exception 'Choose an income category';
  end if;
  insert into queue_private.finance_movements(business_id,order_id,kind,amount,method,day,label,category,notes,reference,actor)
   values(shop,ticket,'receipt',amount,method,day,coalesce(nullif(label,''),case category
     when 'customer_advance' then 'Customer advance' when 'remaining_payment' then 'Remaining order payment'
     when 'product_sale' then 'Product sale' when 'service_income' then 'Service income'
     when 'other_income' then 'Other income' else 'Order payment' end),
    category,memo,txn,auth.uid()) returning id into entry;
  if method='upi' then perform queue_private.finance_reserve_upi(shop,txn,'receipt',entry);end if;
 else
  select coalesce(sum(m.amount),0) into previous_total from queue_private.finance_movements m
   where m.business_id=shop and m.origin_kind=target_kind and m.origin_id=target;
  if action='reverse_receipt' then amount:=source.amount-previous_total; method:=source.method;end if;
  if amount<=0 or amount>source.amount-previous_total then raise exception 'Amount exceeds what can still be returned';end if;
  insert into queue_private.finance_movements(business_id,order_id,kind,amount,method,day,label,category,notes,origin_kind,origin_id,actor)
   values(shop,ticket,case when action='refund' then 'refund' else 'receipt_reversal' end,amount,method,day,
    source.label,source.category,reason,target_kind,target,auth.uid()) returning id into entry;
 end if;
 insert into queue_private.finance_requests values(shop,request_key,auth.uid(),digest,entry);
 return entry;
end $$;
create function queue_private.finance_range(period text,custom_start date,custom_end date,today date)
returns daterange language plpgsql immutable set search_path='' as $$
declare first_day date; last_day date:=today;
begin
 case period
  when 'today' then first_day:=today;
  when 'yesterday' then first_day:=today-1;last_day:=today-1;
  when 'week' then first_day:=date_trunc('week',today::timestamp)::date;
  when 'month' then first_day:=date_trunc('month',today::timestamp)::date;
  when 'year' then first_day:=date_trunc('year',today::timestamp)::date;
  when 'custom' then first_day:=custom_start;last_day:=custom_end;
  else raise exception 'Choose a reporting period';
 end case;
 if first_day is null or last_day is null or first_day<date '2000-01-01' or last_day>today
    or last_day-first_day not between 0 and 1826 then
  raise exception 'Choose a valid date range of up to five years ending by today';
 end if;
 return daterange(first_day,last_day,'[]');
end $$;

create function public.finance_overview(shop uuid,period text default 'month',from_day date default null,to_day date default null)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare zone text; today date; span daterange; step text; first_day date; last_day date;
begin
 perform queue_private.require_owner(shop);
 zone:=queue_private.finance_timezone(shop);
 today:=(now() at time zone zone)::date;
 span:=queue_private.finance_range(period,from_day,to_day,today);
 first_day:=lower(span);last_day:=upper(span)-1;
 step:=case when last_day-first_day>90 then 'month' when last_day-first_day>31 then 'week' else 'day' end;
 return (with entries as materialized (
  select * from queue_private.finance_entries(shop,zone,first_day,last_day,now())
 ), flows as (
  select coalesce(sum(amount) filter(where kind in ('advance','upi','receipt')),0) received,
   coalesce(sum(amount) filter(where kind in ('refund','receipt_reversal')),0) refunds,
   coalesce(sum(case when kind='expense' then amount when kind='expense_reversal' then -amount end),0) expenses
  from entries
 ), totals as (
  select coalesce(sum(queue_private.upi_balance(o)),0) outstanding,
   coalesce(sum(o.estimate_paise) filter(where o.created_at>=first_day::timestamp at time zone zone
    and o.created_at<(last_day+1)::timestamp at time zone zone),0) estimated
  from queue_private.service_orders o where o.business_id=shop
 ), trends as (
  select date_trunc(step,day::timestamp)::date as date,
   coalesce(sum(amount) filter(where kind in ('advance','upi','receipt')),0) income,
   coalesce(sum(amount) filter(where kind='expense'),0) expense,
   coalesce(sum(amount) filter(where kind in ('refund','receipt_reversal')),0) refund,
   coalesce(sum(amount) filter(where kind='expense_reversal'),0) reversal
  from entries group by 1
 ), buckets as (
  select distinct date_trunc(step,(first_day+i)::timestamp)::date as date from generate_series(0,last_day-first_day) i
 ), groups as (
  select min(category) category,sum(case when kind='expense' then amount else -amount end) amount
  from entries where kind in ('expense','expense_reversal') group by lower(category)
  order by abs(sum(case when kind='expense' then amount else -amount end)) desc,min(category)
 )
 select jsonb_build_object('today',today,'from',first_day,'to',last_day,'zone',zone,'step',step,
  'totals',to_jsonb(f)||to_jsonb(t)||jsonb_build_object('surplus',f.received-f.refunds-f.expenses),
  'trend',(select jsonb_agg(jsonb_build_object('date',b.date,'income',coalesce(v.income,0),'expense',coalesce(v.expense,0),
    'refund',coalesce(v.refund,0),'reversal',coalesce(v.reversal,0)) order by b.date) from buckets b left join trends v using(date)),
  'categories',coalesce((select jsonb_agg(to_jsonb(g) order by abs(g.amount) desc,g.category) from groups g),'[]'))
 from flows f cross join totals t);
end $$;

create function public.finance_list(shop uuid,view_name text,filters jsonb default '{}')
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare zone text; today date; span daterange; page int:=coalesce((filters->>'page')::int,0);
 term text:=lower(trim(coalesce(filters->>'search',''))); phone_digits text; kind_filter text:=coalesce(filters->>'kind','all');
 method_filter text:=coalesce(filters->>'method','all'); chosen_customer uuid:=(filters->>'customer')::uuid;
 cutoff timestamptz:=coalesce((filters->>'cutoff')::timestamptz,now());
begin
 perform queue_private.require_owner(shop);
 zone:=queue_private.finance_timezone(shop);today:=(now() at time zone zone)::date;
 if page not between 0 and 100000 or length(term)>120 then raise exception 'Invalid finance filters';end if;
 if view_name='transactions' then
  span:=queue_private.finance_range(coalesce(filters->>'period','month'),(filters->>'from_day')::date,(filters->>'to_day')::date,today);
  if kind_filter not in ('all','income','expense','refund','correction') or method_filter not in ('all','cash','upi','bank','card','other','unspecified')
    or cutoff>now() then raise exception 'Invalid transaction filters';end if;
  return (with matches as materialized (
   select e.*,o.order_no,o.customer_name
   from queue_private.finance_entries(shop,zone,lower(span),upper(span)-1,cutoff) e
   left join queue_private.service_orders o on o.business_id=shop and o.id=e.order_id
   where (kind_filter='all' or case kind_filter when 'income' then e.kind in ('advance','upi','receipt')
    when 'expense' then e.kind='expense' when 'refund' then e.kind='refund' when 'correction' then e.kind in ('receipt_reversal','expense_reversal') end)
   and (method_filter='all' or e.method=method_filter)
   and (term='' or strpos(lower(concat_ws(' ',e.label,e.category,e.notes,e.reference,o.customer_name,'SO-'||o.order_no)),term)>0)
  ), visible as (
   select * from matches order by day desc,recorded_at desc,kind,id limit 25 offset page*25
  )
  select jsonb_build_object('total',(select count(*) from matches),'cutoff',cutoff,'rows',coalesce((
   select jsonb_agg(to_jsonb(v)||jsonb_build_object(
    'refundable',case when v.kind in ('advance','upi','receipt') then greatest(0,v.amount-a.adjusted) else 0 end,
    'active_expense',v.kind='expense' and a.adjusted=0) order by v.day desc,v.recorded_at desc,v.kind,v.id)
   from visible v cross join lateral (
    select coalesce(sum(m.amount),0) adjusted from queue_private.finance_movements m
    where m.business_id=shop and m.origin_kind=v.kind and m.origin_id=v.id and m.recorded_at<=cutoff
   ) a
  ),'[]')));
 elsif view_name in ('orders','customers') then
  phone_digits:=regexp_replace(term,'[^0-9]','','g');
  return (with balances as materialized (
   select o.id,o.order_no,o.description,o.crm_customer_id customer_id,coalesce(c.name,o.customer_name) name,
    o.created_at,o.estimate_paise order_total,queue_private.upi_balance(o) balance
   from queue_private.service_orders o
   left join queue_private.crm_customers c on c.business_id=o.business_id and c.id=o.crm_customer_id
   where o.business_id=shop and (chosen_customer is null or o.crm_customer_id=chosen_customer)
    and (term='' or strpos(lower(concat_ws(' ',o.customer_name,c.name,o.description,'SO-'||o.order_no)),term)>0
      or (term ~ '^[0-9+() .-]+$' and length(phone_digits)>=4
        and (strpos(o.customer_phone,phone_digits)>0 or strpos(c.phone,phone_digits)>0)))
  ), matched as (
   select id,order_no,description,customer_id,name,created_at,balance,order_total,order_total-balance received,1::bigint orders
    from balances where balance>0 and view_name='orders'
   union all
   select coalesce(customer_id,id),null,null,customer_id,min(name),max(created_at),sum(balance),
    sum(order_total),sum(order_total-balance),count(*)
    from balances where balance>0 and view_name='customers' group by customer_id,coalesce(customer_id,id)
  ), visible as (
   select * from matched order by balance desc,id limit 25 offset page*25
  )
  select jsonb_build_object('total',(select count(*) from matched),'rows',coalesce((
   select jsonb_agg(to_jsonb(v) order by v.balance desc,v.id) from visible v
  ),'[]')));
 end if;
 raise exception 'Unknown finance view';
end $$;

-- Keep the existing customer payment view and its privacy boundary. Only the
-- payment date, method and signed movement kind are added to customer history.
create or replace function public.order_payments(ticket uuid,owner_view boolean) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare o queue_private.service_orders;
begin
 select * into o from queue_private.service_orders where id=ticket;
 if not found then raise exception 'Order unavailable';end if;
 if owner_view then perform queue_private.require_owner(o.business_id);
 elsif o.customer_fingerprint is distinct from queue_private.order_customer_fingerprint() then raise exception 'Order unavailable';end if;
 return jsonb_build_object('qr',(select replace(encode(png,'base64'),chr(10),'') from queue_private.upi_settings where business_id=o.business_id),
 'balance',queue_private.upi_balance(o),'received',o.estimate_paise-queue_private.upi_balance(o),'advance',o.advance_paise,
 'adjustments',coalesce((select jsonb_agg(jsonb_build_object('id',m.id,'kind',m.kind,'amount',m.amount,'day',m.day,'method',m.method)
    order by m.day desc,m.recorded_at desc,m.id) from queue_private.finance_movements m where m.business_id=o.business_id and m.order_id=ticket),'[]'),
 'history',coalesce((select jsonb_agg(jsonb_build_object('id',id,'amount',amount,'status',status,'reference',reference,
 'at',submitted_at,'verified_at',verified_at,'verifier',case when owner_view then verified_by end) order by submitted_at desc)
 from queue_private.upi_payments where order_id=ticket),'[]'));
end $$;

create or replace function public.upi_dashboard(shop uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare zone text; today date;
begin
 perform queue_private.require_owner(shop);
 perform queue_private.require_order_module(shop,true);
 zone:=queue_private.finance_timezone(shop);today:=(now() at time zone zone)::date;
 return (with collections as (
  select day,case when kind in ('refund','receipt_reversal') then -amount else amount end amount
  from queue_private.finance_entries(shop,zone,null,null,now()) where order_id is not null
 )
 select jsonb_build_object('qr',(select replace(encode(png,'base64'),chr(10),'') from queue_private.upi_settings where business_id=shop),
 'today',coalesce(sum(amount) filter(where day=today),0),
 'month',coalesce(sum(amount) filter(where day>=date_trunc('month',today::timestamp)::date),0),'total',coalesce(sum(amount),0),
 'pending',coalesce((select jsonb_agg(jsonb_build_object('id',p.id,'order_no',o.order_no,'name',o.customer_name,'amount',p.amount,'reference',p.reference)
 order by p.submitted_at) from queue_private.upi_payments p join queue_private.service_orders o on o.id=p.order_id
 where p.business_id=shop and p.status='pending'),'[]')) from collections);
end $$;

revoke all on function queue_private.finance_reserve_upi(uuid,text,text,uuid),queue_private.finance_confirmed_upi(),
 queue_private.finance_timezone(uuid),queue_private.finance_entries(uuid,text,date,date,timestamptz),
 queue_private.finance_range(text,date,date,date),public.finance_record(uuid,uuid,jsonb),
 public.finance_overview(uuid,text,date,date),public.finance_list(uuid,text,jsonb)
 from public,anon,authenticated,service_role;
grant execute on function public.finance_record(uuid,uuid,jsonb),public.finance_overview(uuid,text,date,date),
 public.finance_list(uuid,text,jsonb) to authenticated;

commit;
