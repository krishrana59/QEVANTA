"use client";
import Link from "next/link";
import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { ArrowDownLeft, ArrowUpRight, ClipboardList, Download, Hourglass, Plus, Wallet, X } from "lucide-react";
import {
  financeCsv, financeReportCsv, financeMethods, financeOutstanding, financeOverview, financeTransactions, formatFinanceDay,
  financeCategoryLabel, incomeCategories, kindLabel, methodLabel, signedFinanceAmount,
  type FinanceAction, type FinanceFilters, type FinanceMethod, type IncomeCategory,
  type FinanceOutstandingRow, type FinancePeriod, type FinanceTransaction, type FinanceWrite,
} from "@/lib/finance";
import { currency, toPaise } from "@/lib/orders/model";
import { platform } from "@/lib/platform";
import { LoadProblem } from "../live/queue-ui";
import { ResultMessage, useOrderAction } from "../orders/use-order-action";
import { dashboardUrl } from "./dashboard-modules";
import { OwnerTrend } from "./owner-trend";
import { OwnerEmpty, OwnerLoading, OwnerMetrics, OwnerStatus } from "./owner-ui";
import { usePlatformRead } from "./shared";

type Range = { period:FinancePeriod; from_day?:string; to_day?:string };
type Edit = { action:FinanceAction; transaction?:FinanceTransaction; order?:FinanceOutstandingRow };
const rangeOptions: Record<FinancePeriod,string> = {
  today:"Today",yesterday:"Yesterday",week:"This week",month:"This month",year:"This year",custom:"Custom range",
};
const expenseCategories = ["Rent","Electricity","Materials","Worker wages","Transport","Maintenance"];

function downloadCsv(name:string,contents:string) {
  const href=URL.createObjectURL(new Blob([contents],{type:"text/csv;charset=utf-8"}));
  const link=document.createElement("a");
  link.href=href;link.download=name;link.click();
  window.setTimeout(()=>URL.revokeObjectURL(href),1000);
}

export function Finance({shop,orders}: {shop:string;orders:boolean}) {
  const [range,setRange]=useState<Range>({period:"month"});
  const [preset,setPreset]=useState<FinancePeriod>("month");
  const [tab,setTab]=useState<"overview" | "transactions" | "outstanding">("overview");
  const [edit,setEdit]=useState<Edit | null>(null);
  const [notice,setNotice]=useState<{message:string} | null>(null);
  const [version,setVersion]=useState(0);
  const [rangeError,setRangeError]=useState("");
  const r=usePlatformRead("finance_overview",{shop,...range},financeOverview);
  useEffect(()=>{
    if(!notice) return;
    const timeout=window.setTimeout(()=>setNotice(null),4500);
    return ()=>window.clearTimeout(timeout);
  },[notice]);
  if (r.error) return <LoadProblem message={r.error} retry={()=>{
    if (range.period==="custom") {setPreset("month");setRange({period:"month"});}
    else r.refresh();
  }} />;
  const d=r.data;
  const largestExpense=Math.max(1,...(d?.categories.map(group=>Math.abs(group.amount)) ?? []));
  return <div className="stack owner-finance">
    <div className="owner-section-heading">
      <div className="owner-order-quick-filters" role="group" aria-label="Finance sections">
        <button type="button" aria-pressed={tab==="overview"} onClick={()=>setTab("overview")}>Overview</button>
        <button type="button" aria-pressed={tab==="transactions"} onClick={()=>setTab("transactions")}>Transactions</button>
        {orders && <button type="button" aria-pressed={tab==="outstanding"} onClick={()=>setTab("outstanding")}>Outstanding</button>}
      </div>
      <div className="inline-actions owner-finance-actions">
        <button type="button" className="button owner-finance-income" disabled={!d} onClick={()=>setEdit({action:"receipt"})}>
          <Plus size={17} aria-hidden /> Add income
        </button>
        <button type="button" className="button primary" disabled={!d} onClick={()=>setEdit({action:"expense"})}>Add expense</button>
      </div>
    </div>
    {tab!=="outstanding" && <form className="owner-finance-period" onSubmit={e=>{
      e.preventDefault();
      const values=new FormData(e.currentTarget);
      const from_day=String(values.get("from") ?? ""), to_day=String(values.get("to") ?? "");
      if (preset==="custom" && (from_day>to_day || (Date.parse(to_day)-Date.parse(from_day))/86400000>1826)) {
        setRangeError("Choose a start and end date within five years.");return;
      }
      setRangeError("");setRange({period:preset,from_day,to_day});
    }}>
      <label>Reporting period<select value={preset} onChange={e=>{
        const period=e.target.value as FinancePeriod;
        setPreset(period);setRangeError("");
        if (period!=="custom") setRange({period});
      }}>{Object.entries(rangeOptions).map(([value,label])=><option key={value} value={value}>{label}</option>)}</select></label>
      {preset==="custom" && <>
        <label>From date<input name="from" type="date" required max={d?.today} defaultValue={d?.from} /></label>
        <label>To date<input name="to" type="date" required max={d?.today} defaultValue={d?.to} /></label>
        <button className="button secondary">Apply dates</button>
      </>}
      {d && preset!=="custom" && <small>{formatFinanceDay(d.from)} – {formatFinanceDay(d.to)} · {d.zone}</small>}
    </form>}
    {rangeError && <p role="alert" className="error-message">{rangeError}</p>}
    <div className="owner-finance-toast" role="status" aria-atomic="true">
      {notice && <p className="confirmation">{notice.message}</p>}
    </div>
    {!d ? <OwnerLoading label="Loading finances…" /> : <>
      {tab==="overview" && <>
        <div className="owner-section-heading">
          <p className="owner-muted">Recorded cash movements for {formatFinanceDay(d.from)} – {formatFinanceDay(d.to)}</p>
          <button type="button" className="button secondary" onClick={()=>{
            downloadCsv("qevanta-finance-report.csv",financeReportCsv(d));
            setNotice({message:"Report CSV exported."});
          }}>
            <Download size={16} aria-hidden /> Export report CSV
          </button>
        </div>
        <div className="owner-finance-metrics"><OwnerMetrics items={[
          {label:"Payments received", value:currency(d.totals.received),icon:ArrowDownLeft,tone:"green",
            note:d.totals.refunds ? currency(d.totals.refunds)+" refunded or reversed" : "Recorded receipts and advances"},
          {label:"Recorded expenses",value:currency(d.totals.expenses),icon:ArrowUpRight,tone:"red",note:"After expense reversals"},
          {label:"Net cash surplus",value:currency(d.totals.surplus),icon:Wallet,tone:"yellow",note:"Receipts less refunds, reversals and expenses"},
          ...(orders ? [
            {label:"Outstanding payments",value:currency(d.totals.outstanding),icon:Hourglass,tone:"blue",note:"Current balance across orders"},
            {label:"Estimated order value",value:currency(d.totals.estimated),icon:ClipboardList,tone:"blue",note:"Orders created in this period"},
          ] : []),
        ]} /></div>
        <div className="owner-report-grid">
          <OwnerTrend title="Income and expenses" description={d.step==="day" ? "Daily cash movements" : d.step==="week" ? "Weekly cash movements" : "Monthly cash movements"}
            data={d.trend} series={[
              { label:"Payments received",tone:"green",value:day=>day.income/100 },
              { label:"Expenses recorded",tone:"red",value:day=>day.expense/100 },
              { label:"Refunds and receipt reversals",tone:"gold",value:day=>day.refund/100 },
              { label:"Expense reversals",tone:"blue",value:day=>day.reversal/100 },
            ]} formatValue={value=>currency(Math.round(value*100))} valuesLabel="View chart values" />
          <section className="panel stack">
            <div><h2>Expense breakdown</h2><p className="owner-muted">Net amount after reversals</p></div>
            {d.categories.length ? <ul className="owner-finance-breakdown">{d.categories.map(group=><li key={group.category}>
              <div><span>{group.category}</span><strong>{currency(group.amount)}</strong></div>
              <meter min={0} max={largestExpense} value={Math.abs(group.amount)}
                aria-label={group.category+" relative to the largest expense category"} />
            </li>)}</ul> : <OwnerEmpty>No expenses in this period.</OwnerEmpty>}
          </section>
        </div>
      </>}
      {tab==="transactions" && <Transactions key={JSON.stringify(range)} shop={shop} range={range} onEdit={setEdit} version={version}
        onNotice={message=>setNotice({message})} />}
      {tab==="outstanding" && <Outstanding shop={shop} onEdit={setEdit} version={version} />}
      {edit && <FinanceEditor shop={shop} today={d.today} change={edit} orders={orders} onCancel={()=>{
        if(edit.order) setVersion(value=>value+1);
        setEdit(null);
      }} onSaved={()=>{
        setNotice({message:edit.action==="refund" ? "Refund recorded." : edit.action.includes("reverse") ? "Reversal recorded." : "Transaction saved."});
        setVersion(value=>value+1);r.refresh();setEdit(null);
      }} />}
    </>}
    {orders && <p className="owner-muted">Review customer UPI claims in <Link className="owner-inline-link"
      href={dashboardUrl(shop,"payments")}>Payment Settings</Link>.</p>}
  </div>;
}

function Pages({page,total,onChange}: {page:number;total:number;onChange:(page:number)=>void}) {
  const pages=Math.max(1,Math.ceil(total/25));
  if (pages===1 && page===0) return null;
  return <nav className="owner-pagination" aria-label="Finance pages">
    <p aria-live="polite">Page {page+1} of {pages} · {total} results</p>
    <div className="inline-actions">
      <button type="button" className="button secondary" disabled={page===0} onClick={()=>onChange(Math.min(page-1,pages-1))}>Previous</button>
      <button type="button" className="button secondary" disabled={page+1>=pages} onClick={()=>onChange(page+1)}>Next page</button>
    </div>
  </nav>;
}

function Transactions({ shop,range,onEdit,version,onNotice }: {
  shop:string;range:Range;onEdit:(edit:Edit)=>void;version:number;onNotice:(message:string)=>void;
}) {
  const [page,setPage]=useState(0);
  const [filters,setFilters]=useState<FinanceFilters>({});
  const download=useOrderAction();
  const r=usePlatformRead("finance_list",{shop,view_name:"transactions",filters:{...range,...filters,page}},financeTransactions);
  const {refresh}=r;
  useEffect(()=>{if(version) refresh();},[version,refresh]);
  function search(e:FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const values=new FormData(e.currentTarget);
    setFilters({ search:String(values.get("search") ?? ""),kind:String(values.get("kind")),method:String(values.get("method")) });
    setPage(0);
  }
  function exportCsv() {
    void download.run(filters,async()=>{
      const load=async(page:number,cutoff?:string)=>financeTransactions.parse(await platform("finance_list",{
        shop,view_name:"transactions",filters:{...range,...filters,page,cutoff},
      }));
      const first=await load(0);
      const rows=[...first.rows];
      for (let page=1;page<Math.ceil(first.total/25);page++) {
        rows.push(...(await load(page,first.cutoff)).rows);
      }
      downloadCsv("qevanta-transactions.csv",financeCsv(rows));
      onNotice("CSV exported.");
    },"");
  }
  return <div className="stack">
    <form className="panel form-panel owner-finance-filters" onSubmit={search}>
      <label>Search transactions<input type="search" name="search" maxLength={120} placeholder="Order, reference or description" /></label>
      <label>Type<select name="kind">
        <option value="all">All types</option><option value="income">Income</option><option value="expense">Expenses</option>
        <option value="refund">Refunds</option><option value="correction">Reversals</option>
      </select></label>
      <label>Payment method<select name="method"><option value="all">All methods</option>
        {Object.entries(methodLabel).map(([id,label])=><option key={id} value={id}>{label}</option>)}
      </select></label>
      <button className="button secondary">Apply filters</button>
    </form>
    <section className="panel owner-table-card">
      <div className="owner-section-heading"><h2>Transaction history</h2>
        <button type="button" className="button secondary" disabled={!r.data?.total || download.busy} onClick={exportCsv}>
          <Download size={16} aria-hidden /> {download.busy ? "Exporting…" : "Export CSV"}
        </button>
      </div>
      {r.error ? <LoadProblem message={r.error} retry={r.refresh} /> : !r.data ? <OwnerLoading label="Loading transactions…" />
        : r.data.rows.length ? <table className="owner-table owner-finance-table" role="table" aria-label="Transactions">
          <thead role="rowgroup"><tr role="row"><th scope="col">Transaction</th><th scope="col">Date</th><th scope="col">Amount</th>
            <th scope="col">Payment</th><th scope="col">Actions</th></tr></thead>
          <tbody role="rowgroup">{r.data.rows.map(row=><tr role="row" key={row.kind+row.id}>
            <td><strong>{row.label}</strong>{row.order_no && <small>SO-{row.order_no} · {row.customer_name}</small>}
              {row.category && financeCategoryLabel(row)!==row.label && <small>{financeCategoryLabel(row)}</small>}{row.notes && <small>{row.notes}</small>}</td>
            <td>{formatFinanceDay(row.day)}</td>
            <td><TransactionAmount row={row} /></td>
            <td data-label="Payment"><OwnerStatus>{kindLabel[row.kind]}</OwnerStatus><small>{methodLabel[row.method]}</small>{row.reference && <small>{row.reference}</small>}</td>
            <td className="owner-row-action"><div className="inline-actions owner-finance-actions">
              {row.active_expense && <>
                <button type="button" className="text-link" onClick={()=>onEdit({action:"edit_expense",transaction:row})}>Edit expense</button>
                <button type="button" className="text-link" onClick={()=>onEdit({action:"reverse_expense",transaction:row})}>Reverse expense</button>
              </>}
              {row.refundable>0 && <>
                <button type="button" className="text-link" onClick={()=>onEdit({action:"refund",transaction:row})}>Record refund</button>
                <button type="button" className="text-link" onClick={()=>onEdit({action:"reverse_receipt",transaction:row})}>Reverse receipt</button>
              </>}
            </div></td>
          </tr>)}</tbody>
        </table> : <OwnerEmpty>No transactions match these filters.</OwnerEmpty>}
      {r.data && <Pages page={page} total={r.data.total} onChange={setPage} />}
    </section>
    <ResultMessage {...download} />
  </div>;
}

function TransactionAmount({row}:{row:FinanceTransaction}) {
  const amount=signedFinanceAmount(row.kind,row.amount);
  return <bdi className="owner-finance-amount" data-direction={amount<0 ? "out" : "in"}>
    {amount<0 ? "-" : "+"}{currency(Math.abs(amount))}
  </bdi>;
}

function Outstanding({shop,onEdit,version}: {shop:string;onEdit:(edit:Edit)=>void;version:number}) {
  const [by,setBy]=useState<"orders" | "customers">("orders");
  const [search,setSearch]=useState("");
  const [selected,setSelected]=useState<{id:string;name:string}>();
  const [page,setPage]=useState(0);
  const r=usePlatformRead("finance_list",{shop,view_name:by,filters:{page,search,customer:selected?.id}},financeOutstanding);
  const {refresh}=r;
  useEffect(()=>{if(version) refresh();},[version,refresh]);
  function view(next:typeof by) {setBy(next);setPage(0);setSelected(undefined);}
  return <div className="stack">
    <form className="panel form-panel owner-finance-filters" onSubmit={e=>{
      e.preventDefault();setSearch(String(new FormData(e.currentTarget).get("search") ?? ""));setPage(0);
    }}>
      <label>Find outstanding payments<input key={selected?.id ?? "all"} type="search" name="search" defaultValue={search}
        placeholder="Customer, phone, order number or service" maxLength={120} /></label>
      <button className="button secondary">Search</button>
    </form>
    <section className="panel owner-table-card">
      <div className="owner-section-heading"><h2>Outstanding payments</h2>
        <div className="owner-order-quick-filters" role="group" aria-label="Group balances">
          <button type="button" aria-pressed={by==="orders"} onClick={()=>view("orders")}>By order</button>
          <button type="button" aria-pressed={by==="customers"} onClick={()=>view("customers")}>By customer</button>
        </div>
      </div>
      {selected && <div className="owner-section-heading"><strong>{selected.name}</strong>
        <button type="button" className="text-link" onClick={()=>view("orders")}>Clear customer filter</button></div>}
      {r.error ? <LoadProblem message={r.error} retry={r.refresh} /> : !r.data ? <OwnerLoading label="Loading outstanding payments…" />
        : r.data.rows.length ? <table className="owner-table owner-finance-table" role="table" aria-label="Outstanding balances">
          <thead role="rowgroup"><tr role="row"><th scope="col">Customer</th><th scope="col">Order</th><th scope="col">Balance due</th><th scope="col">Actions</th></tr></thead>
          <tbody role="rowgroup">{r.data.rows.map(row=><tr role="row" key={row.id}>
            <td>{row.customer_id ? <Link className="owner-inline-link" href={dashboardUrl(shop,"customers")+"&customer="+row.customer_id}>{row.name}</Link>
              : <><strong>{row.name}</strong><small>Unlinked order</small></>}</td>
            <td>{row.order_no ? <Link className="owner-inline-link" href={dashboardUrl(shop,"orders")+"&order="+row.id}>SO-{row.order_no}</Link>
              : row.orders+" "+(row.orders===1 ? "order" : "orders")}{row.description && <small>{row.description}</small>}</td>
            <td>{currency(row.balance)}</td>
            <td className="owner-row-action">{by==="orders" ? <button type="button" className="button secondary" onClick={()=>onEdit({
              action:"receipt",order:row,
            })}>Record payment</button> : row.customer_id
              ? <button type="button" className="text-link" onClick={()=>{setBy("orders");setPage(0);setSearch("");setSelected({id:row.customer_id!,name:row.name});}}>View orders</button>
              : <Link className="owner-inline-link" href={dashboardUrl(shop,"orders")+"&order="+row.id}>View order</Link>}</td>
          </tr>)}</tbody>
        </table> : <OwnerEmpty>No outstanding balances match this view.</OwnerEmpty>}
      {r.data && <Pages page={page} total={r.data.total} onChange={setPage} />}
    </section>
  </div>;
}

function IncomeOrderPicker({shop,selected,onSelect}: {
  shop:string;selected?:FinanceOutstandingRow;onSelect:(order?:FinanceOutstandingRow)=>void;
}) {
  const [term,setTerm]=useState("");
  const [search,setSearch]=useState("");
  const [page,setPage]=useState(0);
  useEffect(()=>{
    const timeout=window.setTimeout(()=>setSearch(term.trim()),220);
    return ()=>window.clearTimeout(timeout);
  },[term]);
  const r=usePlatformRead("finance_list",{shop,view_name:"orders",filters:{page,search}},financeOutstanding);
  if(selected) return <IncomeOrderSummary order={selected} onChange={()=>{
    onSelect(undefined);
    r.refresh();
  }} />;

  const pending=term.trim()!==search || (!r.data && !r.error);
  const rows=pending ? [] : r.data?.rows ?? [];
  return <div className="owner-finance-order-picker">
    <label>Find a customer or order<input type="search" value={term}
      onChange={e=>{setTerm(e.target.value);setPage(0);}} maxLength={120} placeholder="Name, phone or order number"
      onKeyDown={e=>{if(e.key==="Enter"){e.preventDefault();setSearch(term.trim());}}} /></label>
    {r.error && !pending ? <LoadProblem message={r.error} retry={r.refresh} /> : <label>Unpaid order
      <select value="" disabled={!rows.length} onChange={e=>onSelect(rows.find(row=>row.id===e.target.value))}>
        <option value="">{pending ? "Looking up orders…" : rows.length ? "Select an order" : "No matching unpaid orders"}</option>
        {rows.map(row=><option key={row.id} value={row.id}>{row.name} · SO-{row.order_no} · {currency(row.balance)} due</option>)}
      </select>
    </label>}
    {r.data && !pending && r.data.total>25 && <div className="owner-finance-order-pages">
      <small aria-live="polite">{page*25+1}–{page*25+rows.length} of {r.data.total} orders</small>
      <button className="text-link" type="button" disabled={page===0} onClick={()=>setPage(page-1)}>Previous</button>
      <button className="text-link" type="button" disabled={(page+1)*25>=r.data.total} onClick={()=>setPage(page+1)}>Next</button>
    </div>}
  </div>;
}

function IncomeOrderSummary({order,onChange}:{order:FinanceOutstandingRow;onChange?:()=>void}) {
  return <section className="owner-finance-order-summary" aria-label="Selected order">
    <div className="owner-section-heading">
      <div><strong>{order.name}</strong><small>SO-{order.order_no}{order.description && " · "+order.description}</small></div>
      {onChange && <button className="text-link" type="button" onClick={onChange}>Change order</button>}
    </div>
    <dl>
      <div><dt>Total amount</dt><dd>{currency(order.order_total)}</dd></div>
      <div><dt>Amount received</dt><dd>{currency(order.received)}</dd></div>
      <div><dt>Outstanding balance</dt><dd>{currency(order.balance)}</dd></div>
    </dl>
  </section>;
}

function FinanceEditor({shop,today,change,orders,onCancel,onSaved}: {
  shop:string; today:string; change:Edit; orders:boolean; onCancel:()=>void; onSaved:()=>void;
}) {
  const {action,transaction:t,order:fixedOrder}=change;
  const [selected,setSelected]=useState<FinanceOutstandingRow>();
  const [income,setIncome]=useState<IncomeCategory>(fixedOrder ? "order_payment" : "product_sale");
  const orderIncome=action==="receipt" && incomeCategories[income].order;
  const order=orderIncome ? fixedOrder ?? selected : undefined;
  const titles:Record<FinanceAction,string>={
    receipt:fixedOrder ? "Record payment" : "Add income",expense:"Add expense",edit_expense:"Edit expense",
    reverse_expense:"Reverse expense",refund:"Record refund",reverse_receipt:"Reverse receipt",
  };
  const isExpense=action==="expense" || action==="edit_expense";
  const reverse=action==="reverse_expense" || action==="reverse_receipt";
  const paymentMethods=action==="receipt" && !fixedOrder ? (["cash","upi"] as const) : financeMethods;
  const [method,setMethod]=useState<FinanceMethod>(t?.method && t.method!=="unspecified" ? t.method : "cash");
  const [category,setCategory]=useState(t?.category ? (expenseCategories.includes(t.category) ? t.category : "custom") : "");
  const id=useId(), dialog=useRef<HTMLDialogElement>(null), a=useOrderAction();
  useEffect(()=>{ if(!dialog.current?.open) dialog.current?.showModal(); },[]);
  function cancel() {if(!a.busy){dialog.current?.close();onCancel();}}
  function submit(e:FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const data=new FormData(e.currentTarget);
    const value=(key:string)=>String(data.get(key) ?? "").trim();
    if(orderIncome && !order){a.setError("Choose an order to receive this payment.");return;}
    void a.run([order?.id,...data.entries()],async request_key=>{
      const details:FinanceWrite={action,date:value("date"),order:order?.id,target:t?.id,target_kind:t?.kind,
        ...(!reverse && {amount:toPaise(value("amount")),method,label:value("label"),notes:value("notes"),reference:value("reference")}),
        ...(isExpense && {category:category==="custom" ? value("custom") : category}),
        ...(action==="receipt" && {category:income}),
        ...(t && {reason:value("reason")}),
      };
      await platform("finance_record",{shop,request_key,details});
      onSaved();
    },"Transaction saved.");
  }
  return <dialog ref={dialog} className={"owner-dialog owner-crm-dialog"+(action==="receipt" ? " owner-finance-income-dialog" : "")}
    aria-labelledby={id} onCancel={e=>{e.preventDefault();cancel();}}>
    <div className="owner-section-heading"><h2 id={id}>{titles[action]}</h2>
      <button type="button" className="owner-icon-button" disabled={a.busy} aria-label="Close dialog" onClick={cancel}><X size={20} aria-hidden /></button>
    </div>

    {action==="refund" && <p>Record money already returned. Up to {currency(t?.refundable ?? 0)} is available.</p>}
    {reverse && <p>Confirm a correction of {currency(action==="reverse_expense" ? t?.amount ?? 0 : t?.refundable ?? 0)}. The original entry stays in the history.</p>}
    {action==="edit_expense" && <p>The corrected expense will replace the original in reports. Both entries stay in the history.</p>}
    <form className="owner-finance-entry-form" onSubmit={submit}>
      <div className="owner-finance-entry-fields">
      {action==="receipt" && <label>Income category<select name="income_category" value={income} onChange={e=>{
        const next=e.target.value as IncomeCategory;
        setIncome(next);
        if(!incomeCategories[next].order) setSelected(undefined);
      }}>
        {Object.entries(incomeCategories).filter(([,item])=>item.order ? orders : !fixedOrder).map(([id,item])=><option key={id} value={id}>{item.label}</option>)}
      </select></label>}
      {orderIncome && !fixedOrder && <IncomeOrderPicker shop={shop} selected={selected} onSelect={setSelected} />}
      {order && fixedOrder && <IncomeOrderSummary order={order} />}
      <div className={action==="receipt" ? "owner-finance-payment-fields" : ""}>
      {!reverse && <div className={action==="receipt" ? "owner-finance-payment-values" : "form-pair"}>
          <label>Amount (₹){orderIncome && income==="remaining_payment"
            ? <input key="remaining" name="amount" type="number" value={order ? (order.balance/100).toFixed(2) : ""} readOnly />
            : <input key="manual" name="amount" type="number" inputMode="decimal" min=".01" step=".01" required
                max={(order?.balance ?? (action==="refund" ? t?.refundable : undefined) ?? 99999999999)/100}
                defaultValue={action==="edit_expense" && t ? (t.amount/100).toFixed(2) : undefined} />}
          </label>
          <label>Payment method<select name="method" value={method} onChange={e=>setMethod(e.target.value as FinanceMethod)}>
            {paymentMethods.map(value=><option key={value} value={value}>{methodLabel[value]}</option>)}</select></label>
        </div>}
        <label>Transaction date<input name="date" type="date" required max={today}
          min={t && action!=="edit_expense" ? t.day : undefined} defaultValue={action==="edit_expense" ? t?.day : today} /></label>
      </div>
      {!reverse && <>
        {isExpense && <><label>Expense category<select name="category" required value={category} onChange={e=>setCategory(e.target.value)}>
          <option value="">Choose a category</option>{expenseCategories.map(value=><option key={value}>{value}</option>)}
          <option value="custom">Custom category</option>
        </select></label>{category==="custom" && <label>Custom category<input name="custom" maxLength={60} required
          defaultValue={t?.category ?? ""} /></label>}</>}
        {action==="receipt" && !orderIncome && <label>Description (optional)<input name="label" maxLength={120} /></label>}
        {action==="receipt" && method==="upi" && <label>UPI bank reference<input name="reference" maxLength={80} required /></label>}
        {action!=="refund" && <label>Notes (optional)<textarea name="notes" maxLength={1000} rows={2} defaultValue={t?.notes ?? ""} /></label>}
      </>}
      {t && <label>Reason<textarea name="reason" required maxLength={500} rows={2} /></label>}
      </div>
      <div className="owner-finance-entry-footer">
        <ResultMessage {...a} />
        <div className="inline-actions owner-finance-actions">
          <button className={action==="receipt" ? "button owner-finance-income" : "button primary"}
            disabled={a.busy || (orderIncome && !order)}>{a.busy ? "Saving…" : titles[action]}</button>
          <button className="text-link" type="button" disabled={a.busy} onClick={cancel}>Cancel</button>
        </div>
      </div>
    </form>
  </dialog>;
}
