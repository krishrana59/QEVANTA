"use client";
import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { z } from "zod";
import { ArrowUpRight, ClipboardList, Ellipsis, Hourglass, Repeat2, UserPlus, UsersRound, Wallet, X } from "lucide-react";
import {
  crmDirectory, crmHistory, crmMatches, crmProfile, formatCrmDate, formatCrmPhone, normalizeCrmPhone,
  type CrmContact, type CrmProfile,
} from "@/lib/crm";
import { currency } from "@/lib/orders/model";
import { platform } from "@/lib/platform";
import { LoadProblem } from "../live/queue-ui";
import { ResultMessage, useOrderAction } from "../orders/use-order-action";
import { dashboardUrl } from "./dashboard-modules";
import { OwnerEmpty, OwnerLoading, OwnerMetrics, OwnerStatus } from "./owner-ui";
import { usePlatformRead } from "./shared";
import { CustomerMeasurements } from "./customer-measurements";
import { useCustomerLookupPhone } from "./customer-lookup";

const profileUrl = (shop: string, id: string) => dashboardUrl(shop, "customers") + "&customer=" + id;
const recordLabel = (row: Activity) => row.kind === "order" ? "SO-" + row.number : "Token #" + row.number;
type Activity = CrmProfile["unlinked"][number];
type PreviousRecord = z.infer<typeof crmHistory>["rows"][number];
type HistoryView = "orders" | "visits";
type CustomerModules = { shop: string; orders: boolean; queue: boolean; tailoring: boolean; createOrders: boolean };

export function Customers(props: CustomerModules) {
  const selection = useSearchParams().get("customer");
  if (selection && !z.uuid().safeParse(selection).success) return <p role="alert">Customer unavailable.</p>;
  return selection
    ? <CustomerProfile key={props.shop + selection} {...props} id={selection} />
    : <CustomerDirectory key={props.shop} shop={props.shop} orders={props.orders} queue={props.queue} />;
}

function CustomerDialog({ title, onCancel, children, busy = false }: {
  title: string; onCancel: () => void; children: ReactNode; busy?: boolean;
}) {
  const id = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => { if (!dialog.current?.open) dialog.current?.showModal(); }, []);
  function close() {
    if (busy) return;
    dialog.current?.close();
    onCancel();
  }
  return <dialog ref={dialog} className="owner-dialog owner-crm-dialog" aria-labelledby={id}
    onCancel={e => { e.preventDefault();close(); }}>
    <div className="owner-section-heading">
      <h2 id={id}>{title}</h2>
      <button type="button" className="owner-icon-button" aria-label="Close dialog" onClick={close} disabled={busy}>
        <X size={20} aria-hidden />
      </button>
    </div>
    {children}
  </dialog>;
}

function CustomerDirectory({ shop, orders, queue }: Pick<CustomerModules, "shop" | "orders" | "queue">) {
  const router = useRouter();
  const [bucket, setBucket] = useState("active");
  const [order, setOrder] = useState("recent");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(0);
  const [view, setView] = useState<"directory" | HistoryView>("directory");
  const [create, setCreate] = useState(false);
  const r = usePlatformRead("crm_read", { shop, view_name: "directory", search_term: search,
    bucket, page_no: page, order_by: order }, crmDirectory);
  function openProfile(id: string) {
    setCreate(false);
    router.push(profileUrl(shop, id));
  }
  return <div className="stack">
    {r.data && <div className="owner-crm-directory-metrics"><OwnerMetrics items={[
      { label: "Active customers", value: r.data.metrics.total, icon: UsersRound, tone: "blue" },
      { label: "New in 30 days", value: r.data.metrics.new, icon: UserPlus, tone: "yellow" },
      { label: "Returning customers", value: r.data.metrics.returning, icon: Repeat2, tone: "green", note: "Two or more orders or visits" },
    ]} /></div>}
    <div className="owner-section-heading">
      <div className="owner-order-quick-filters" aria-label="Customer lists" role="group">
        <button aria-pressed={view === "directory"} onClick={() => setView("directory")}>Directory</button>
        {orders && <button aria-pressed={view === "orders"} onClick={() => setView("orders")}>{queue ? "Unlinked Orders" : "Previous Orders"}</button>}
        {queue && <button aria-pressed={view === "visits"} onClick={() => setView("visits")}>Previous Visits</button>}
      </div>
      <button className="button secondary" onClick={() => setCreate(true)}><UserPlus size={17} aria-hidden /> Add customer</button>
    </div>
    {create && <CustomerEditor shop={shop} onCancel={() => setCreate(false)} onSaved={openProfile} />}
    {view !== "directory" ? <PreviousActivity key={view} shop={shop} view={view} openProfile={openProfile}
      title={view === "visits" ? "Previous Visits" : queue ? "Unlinked Orders" : "Previous Orders"} /> : <>
      <form className="panel form-panel owner-crm-filters" onSubmit={e => {
        e.preventDefault();
        setSearch(String(new FormData(e.currentTarget).get("search") ?? "").trim());
        setPage(0);
      }}>
        <label>Find a customer<input type="search" name="search" defaultValue={search} placeholder="Name, phone or email" maxLength={120} /></label>
        <label>Customer group<select value={bucket} onChange={e => {setBucket(e.target.value);setPage(0);}}>
          <option value="active">Active</option><option value="new">New in 30 days</option>
          <option value="returning">Returning</option><option value="archived">Archived</option>
        </select></label>
        <label>Sort customers<select value={order} onChange={e => {setOrder(e.target.value);setPage(0);}}>
          <option value="recent">Latest activity</option><option value="name">Name</option><option value="newest">Newest profiles</option>
        </select></label>
        <button className="button secondary">Search customers</button>
      </form>
      {r.error ? <LoadProblem message={r.error} retry={r.refresh} />
        : !r.data ? <OwnerLoading label="Loading customers…" />
        : <section className="panel owner-table-card">
          <div className="owner-section-heading"><h2>Customer directory</h2><span className="owner-muted">{r.data.total} results</span></div>
          {r.data.rows.length ? <table className="owner-table owner-crm-table" aria-label="Customer directory" role="table">
            <thead role="rowgroup"><tr role="row">
              <th scope="col">Customer</th><th scope="col">Contact</th><th scope="col">Status</th>
              {orders ? <><th scope="col">Orders</th><th scope="col">Outstanding</th><th scope="col">Last order</th></>
                : <><th scope="col">Visits</th><th scope="col">Last visit</th></>}
              <th scope="col"><span className="sr-only">Profile</span></th>
            </tr></thead>
            <tbody role="rowgroup">{r.data.rows.map(row => <tr role="row" key={row.id}>
              <td><strong>{row.name}</strong></td>
              <td><span className="owner-crm-phone">{formatCrmPhone(row.phone)}</span>{row.email && <small>{row.email}</small>}</td>
              <td><OwnerStatus tone={row.archived_at ? undefined : row.visits > 1 ? "green" : "blue"}>
                {row.archived_at ? "Archived" : row.visits > 1 ? "Returning" : "Active"}
              </OwnerStatus></td>
              {orders ? <>
                <td data-label="Orders">{row.total_orders}</td>
                <td data-label="Outstanding">{currency(row.outstanding_paise)}</td>
                <td data-label="Last order">{formatCrmDate(row.last_order_at)}</td>
              </> : <>
                <td data-label="Visits">{row.queue_visits}</td>
                <td data-label="Last visit">{formatCrmDate(row.last_visit_at)}</td>
              </>}
              <td className="owner-row-action"><Link className="owner-inline-link" href={profileUrl(shop,row.id)}>View profile <ArrowUpRight size={15} aria-hidden /></Link></td>
            </tr>)}</tbody>
          </table> : <OwnerEmpty>{search ? "No customers match your search." : bucket === "active"
            ? "Customers appear here when you add them or link them to a new order or visit."
            : "No customers in this group."}</OwnerEmpty>}
          <CustomerPages page={page} total={r.data.total} change={setPage} />
        </section>}
    </>}
  </div>;
}

function CustomerPages({ page, total, change }: { page: number; total: number; change: (page: number) => void }) {
  const pages = Math.max(1, Math.ceil(total / 25));
  if (pages === 1 && !page) return null;
  return <nav className="owner-pagination" aria-label="Customer pages">
    <p>Page {page + 1} of {pages}</p>
    <div className="inline-actions">
      <button className="button secondary" disabled={page === 0} onClick={() => change(Math.min(page - 1, pages - 1))}>Previous</button>
      <button className="button secondary" disabled={page + 1 >= pages} onClick={() => change(page + 1)}>Next page</button>
    </div>
  </nav>;
}

function PreviousActivity({ shop, view, title, openProfile }: {
  shop: string; view: HistoryView; title: string; openProfile: (id: string) => void;
}) {
  const [page, setPage] = useState(0);
  const [search, setSearch] = useState("");
  const [record, setRecord] = useState<PreviousRecord | null>(null);
  const r = usePlatformRead("crm_read", { shop, view_name: "history", bucket: view, search_term: search, page_no: page }, crmHistory);
  return <section className="panel stack">
    <div><h2>{title}</h2><p className="owner-muted">Link older {view} to the customer they belong to.</p></div>
    <form className="form-panel owner-crm-history-search" onSubmit={e => {
      e.preventDefault();
      setSearch(String(new FormData(e.currentTarget).get("lookup") ?? "").trim());setPage(0);
    }}>
      <label>Search {view}<input type="search" name="lookup" maxLength={120} /></label>
      <button className="button secondary">Search</button>
    </form>
    {r.error ? <LoadProblem message={r.error} retry={r.refresh} />
      : !r.data ? <OwnerLoading label="Loading previous records…" />
      : r.data.rows.length ? <ul className="owner-deliveries">{r.data.rows.map(row => (
        <li key={row.id}>
          <div><strong>{row.name}</strong><small>{recordLabel(row)} · {formatCrmDate(row.at)}</small></div>
          <button className="button secondary" onClick={() => setRecord(row)}>Link customer</button>
        </li>
      ))}</ul> : <OwnerEmpty>No {view} to link.</OwnerEmpty>}
    {r.data && <CustomerPages page={page} total={r.data.total} change={setPage} />}
    {record && <CustomerEditor shop={shop} record={record} onCancel={() => setRecord(null)} onSaved={openProfile} />}
  </section>;
}

function CustomerEditor({ shop, contact, record, onCancel, onSaved }: {
  shop: string; contact?: CrmContact; record?: PreviousRecord;
  onCancel: () => void; onSaved: (id: string) => void;
}) {
  const [phoneInput, setPhone] = useState(contact?.phone ?? record?.phone ?? "");
  const [confirmed, setConfirmed] = useState(false);
  const a = useOrderAction();
  const phone = useCustomerLookupPhone(phoneInput);
  const title = record ? "Link " + recordLabel(record) : contact ? "Edit customer" : "Add customer";
  const needsLookup = !contact || phone !== contact.phone;
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    const get = (key: string) => String(form.get(key) ?? "").trim();
    const number = normalizeCrmPhone(phoneInput);
    if (!number) { a.setError("Enter a valid mobile number with its country code.");return; }
    if (record && !confirmed) return;
    void a.run({}, async () => {
      const match = get("matching_customer");
      if (record && match) {
        await platform("crm_link_history", {shop,target:match,kind:record.kind,activity:record.id});
        onSaved(match);
        return;
      }
      const id = await platform("crm_save_customer", {shop,target:contact?.id ?? null,expected:contact?.revision ?? null,
        details:{name:record?.name ?? get("name"),phone:number,email:get("email"),notes:get("notes"),shared_phone:form.has("shared"),
          ...(record && {history:{kind:record.kind,id:record.id}})}});
      if (typeof id !== "string") throw new Error("Customer save could not be confirmed.");
      onSaved(id);
    }, record ? "Record linked." : "Customer saved.");
  };
  return <CustomerDialog title={title} onCancel={onCancel} busy={a.busy}>
    <form className="form-panel" onSubmit={submit}>
      {record ? <p><strong>{record.name}</strong> · {formatCrmDate(record.at)}</p>
        : <label>Customer name<input name="name" required maxLength={100} defaultValue={contact?.name} /></label>}
      <label>Customer phone<input type="tel" autoComplete="tel" required maxLength={30} readOnly={Boolean(record?.phone)}
        value={record?.phone ? formatCrmPhone(record.phone) : phoneInput}
        onChange={e => {setPhone(e.target.value);setConfirmed(false);}} /></label>
      {phone && needsLookup && <ContactMatches key={phone} phone={phone} shop={shop} record={record} />}
      {!record && <>
        <label>Email (optional)<input name="email" type="email" maxLength={254} defaultValue={contact?.email} /></label>
        <label>Private notes<textarea name="notes" rows={3} maxLength={4000} defaultValue={contact?.notes} /></label>
      </>}
      {record && <label className="checkbox">
        <input type="checkbox" required checked={confirmed} onChange={e => setConfirmed(e.target.checked)} />
        I confirm this {record.kind === "order" ? "order" : "visit"} belongs to this customer.
      </label>}
      <div className="inline-actions"><button className="button primary" disabled={a.busy || Boolean(record && !confirmed)}>
        {record ? "Confirm link" : "Save customer"}
      </button><button type="button" className="text-link" onClick={onCancel} disabled={a.busy}>Cancel</button></div>
      <ResultMessage {...a} />
    </form>
  </CustomerDialog>;
}

function ContactMatches({ shop, phone, record }: { shop: string; phone: string; record?: PreviousRecord }) {
  const r = usePlatformRead("crm_find_customers", {shop,number:phone}, crmMatches);
  if (r.error) return <LoadProblem message={r.error} retry={r.refresh} />;
  if (!r.data) return <p role="status">Checking saved customers…</p>;
  if (!r.data.length) return record ? <p className="owner-muted">This will add the customer and link the record.</p> : null;
  const normalizedName = (value: string) => value.trim().replace(/\s+/g, " ").toLowerCase();
  const exact = record && r.data.find(customer => normalizedName(customer.name) === normalizedName(record.name));
  if (exact?.archived) return <p role="status">Restore {exact.name} in the directory before linking this record.</p>;
  if (exact) return <label>Customer to link
    <select name="matching_customer" defaultValue="" required>
      <option value="">Select the customer</option><option value={exact.id}>{exact.name}</option>
    </select>
  </label>;
  return <div className="owner-consent">
    <p className="owner-muted">This number is already used by {r.data.map(c => c.name).join(", ")}.</p>
    <label className="checkbox"><input type="checkbox" name="shared" required /> The number is shared with a different customer.</label>
  </div>;
}

const consentLabels = {
  opted_out: "Opted out", not_recorded: "No consent recorded",
  order: "Specific orders only", order_and_future: "Current and future orders",
};

function CustomerProfile({ shop, id, orders, queue, tailoring, createOrders }: CustomerModules & { id: string }) {
  const r = usePlatformRead("crm_read", { shop, view_name: "profile", target: id }, crmProfile);
  const [editing, setEditing] = useState(false);
  const [confirmArchive, setConfirmArchive] = useState(false);
  const [link, setLink] = useState<Activity | null>(null);
  const a = useOrderAction();
  if (r.error) return <LoadProblem message={r.error} retry={r.refresh} />;
  if (!r.data) return <OwnerLoading label="Loading customer…" />;
  const d = r.data, c = d.contact, archived = Boolean(c.archived_at);
  const initials = c.name.trim().split(/\s+/u).slice(0, 2).map(word => Array.from(word)[0]).join("").toLocaleUpperCase();
  const visibleMatches = d.unlinked.filter(row => row.kind === "order" ? orders : queue);
  return <div className="stack owner-crm-profile">
    <Link className="owner-inline-link" href={dashboardUrl(shop,"customers")}>Back to customers</Link>
    <section className="panel owner-crm-profile-card">
      <div className="owner-section-heading">
        <div className="owner-crm-identity">
          <span className="owner-crm-avatar" aria-hidden>{initials}</span>
          <div>
            <h2>{c.name}</h2>
            <p className="owner-muted"><span className="owner-crm-phone">{formatCrmPhone(c.phone)}</span>{c.email && <span>{c.email}</span>}</p>
          </div>
        </div>
        <div className="inline-actions">
          {archived && <OwnerStatus>Archived</OwnerStatus>}
          {!archived && createOrders && <Link className="button primary" href={dashboardUrl(shop,"new") + "&customer=" + c.id}>New Order</Link>}
          <details className="owner-crm-overflow">
            <summary className="owner-icon-button" aria-label="Customer actions"><Ellipsis size={22} aria-hidden /></summary>
            <div>
              {!archived && <button type="button" onClick={e => {e.currentTarget.closest("details")?.removeAttribute("open");setEditing(true);}}>Edit customer</button>}
              <button type="button" onClick={e => {e.currentTarget.closest("details")?.removeAttribute("open");setConfirmArchive(true);}}>
                {archived ? "Restore customer" : "Archive customer"}
              </button>
            </div>
          </details>
        </div>
      </div>
      <dl className="owner-crm-profile-meta">
        <div><dt>First activity</dt><dd>{formatCrmDate(d.first_at)}</dd></div>
        <div><dt>Latest activity</dt><dd>{formatCrmDate(d.latest_at)}</dd></div>
        <div><dt>WhatsApp consent</dt><dd><OwnerStatus tone={d.consent === "opted_out" ? "red" : d.consent === "not_recorded" ? undefined : "green"}>
          {consentLabels[d.consent]}
        </OwnerStatus></dd></div>
      </dl>
      <ResultMessage {...a} />
    </section>
    {orders && <OwnerMetrics items={[
      { label: "Total orders", value: d.totals.orders, icon: ClipboardList, tone: "blue" },
      { label: "Order value", value: currency(d.totals.value), icon: ClipboardList, tone: "yellow" },
      { label: "Received payments", value: currency(d.totals.received), icon: Wallet, tone: "green", note: "Advances and confirmed payments" },
      { label: "Outstanding balance", value: currency(d.totals.outstanding), icon: Hourglass, tone: "yellow" },
    ]} />}
    {editing && !archived && <CustomerEditor shop={shop} contact={c}
      onCancel={() => setEditing(false)} onSaved={() => {setEditing(false);r.refresh();}} />}
    {confirmArchive && <CustomerDialog title={archived ? "Restore customer" : "Archive customer"} onCancel={() => setConfirmArchive(false)} busy={a.busy}>
      <p>{archived ? "Restore this customer to the active directory?" : "Archive this customer? Their orders, payments and consent history will be kept."}</p>
      <div className="inline-actions">
        <button type="button" className="button primary" disabled={a.busy} onClick={() => a.run({}, async () => {
          await platform("crm_archive_customer",{shop,target:c.id,expected:c.revision,archive:!archived});
          setConfirmArchive(false);r.refresh();
        }, archived ? "Customer restored." : "Customer archived.")}>{archived ? "Confirm restore" : "Confirm archive"}</button>
        <button className="text-link" onClick={() => setConfirmArchive(false)} disabled={a.busy}>Cancel</button>
      </div>
      <ResultMessage {...a} />
    </CustomerDialog>}
    {orders && <section className="panel stack">
      <h2>Order history</h2>
      {d.totals.orders > d.orders.length && <p className="owner-muted">Showing the latest 25 orders. Totals include all linked orders.</p>}
      {d.orders.length ? <ul className="owner-deliveries owner-crm-orders">{d.orders.map(order => <li key={order.id}>
        <div><Link className="owner-inline-link" href={dashboardUrl(shop,"orders")+"&order="+order.id}>SO-{order.order_no} <ArrowUpRight size={14} aria-hidden /></Link>
          <strong>{order.description}</strong><small>{formatCrmDate(order.created_at)}</small></div>
        <div className="owner-status-group"><OwnerStatus tone={order.kind === "complete" ? "green" : order.kind === "ready" ? "blue" : "yellow"}>{order.status}</OwnerStatus>
          {order.overdue && <OwnerStatus tone="red">Overdue</OwnerStatus>}</div>
        <div className="owner-crm-order-money"><strong>{currency(order.estimate_paise)}</strong>
          <small>{order.balance_paise ? currency(order.balance_paise) + " outstanding" : "No balance due"}</small></div>
      </li>)}</ul> : <OwnerEmpty>No linked orders yet.</OwnerEmpty>}
    </section>}
    {queue && <section className="panel">
      <h2>Queue history</h2>
      {d.queue_count > d.visits.length && <p className="owner-muted">Showing the latest 25 of {d.queue_count} visits.</p>}
      {d.visits.length ? <ul className="owner-deliveries">{d.visits.map(visit => <li key={visit.id}>
        <div><strong>#{visit.number} · {visit.service_name}</strong><small>{formatCrmDate(visit.created_at)}</small></div><OwnerStatus>{visit.status}</OwnerStatus>
      </li>)}</ul> : <OwnerEmpty>No linked visits yet.</OwnerEmpty>}
    </section>}
    <section className="panel stack">
      <div className="owner-section-heading"><h2>Private notes</h2>
        {!archived && <button type="button" className="text-link" onClick={() => setEditing(true)}>{c.notes ? "Edit notes" : "Add notes"}</button>}
      </div>
      {c.notes ? <p className="owner-crm-notes">{c.notes}</p> : <OwnerEmpty>No notes yet.</OwnerEmpty>}
    </section>
    {tailoring && <CustomerMeasurements shop={shop} customer={c.id} profiles={d.measurements} archived={archived} refresh={r.refresh} />}
    {!archived && visibleMatches.length > 0 && <section className="panel">
      <h2>Previous records for review</h2>
      <ul className="owner-deliveries">{visibleMatches.map(row => <li key={row.id}>
        <div><strong>{recordLabel(row)}</strong><small>{formatCrmDate(row.at)}</small></div>
        <button className="button secondary" onClick={() => setLink(row)}>Review link</button>
      </li>)}</ul>
    </section>}
    {link && <CustomerDialog title={"Link " + recordLabel(link)} onCancel={() => setLink(null)} busy={a.busy}>
      <p>Confirm this {link.kind === "order" ? "order" : "visit"} belongs to <strong>{c.name}</strong> ({formatCrmPhone(c.phone)}).</p>
      <div className="inline-actions">
        <button type="button" className="button primary" disabled={a.busy} onClick={() => a.run(link.id, async () => {
          await platform("crm_link_history",{shop,target:c.id,kind:link.kind,activity:link.id});
          setLink(null);r.refresh();
        },"Record linked.")}>Confirm link</button>
        <button type="button" className="text-link" onClick={() => setLink(null)} disabled={a.busy}>Cancel</button>
      </div>
      <ResultMessage {...a} />
    </CustomerDialog>}
  </div>;
}
