"use client";
import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { Activity, ArrowLeft, Building2, ClipboardList, LayoutDashboard, LogOut, Menu, MessageCircle, Wallet, X } from "lucide-react";
import type { z } from "zod";
import { Brand } from "../brand";
import { PhoneAccess, useQueueSession } from "../live/session";
import { ThemeToggle } from "../theme-toggle";
import { liveConfigured, supabase } from "@/lib/supabase/client";
import { adminActions, adminSchemas, changeAdmin, readAdmin, type AdminAction, type AdminBusiness,
  type AdminCounts, type AdminHealth, type AdminManagement, type AdminOverview } from "@/lib/admin";
import styles from "./admin.module.css";
import { categories } from "@/lib/platform";
import { getSupabasePublicConfig } from "@/lib/supabase/config";

const sections = [
  { id: "overview", name: "Overview", icon: LayoutDashboard },
  { id: "businesses", name: "Businesses", icon: Building2 },
  { id: "whatsapp", name: "WhatsApp", icon: MessageCircle },
  { id: "health", name: "System Health", icon: Activity },
  { id: "billing", name: "Billing", icon: Wallet },
  { id: "audit", name: "Audit Logs", icon: ClipboardList },
] as const;
type Section = typeof sections[number]["id"];
type ReadSection = keyof typeof adminSchemas;
const number = new Intl.NumberFormat("en-IN");
const inr = new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR" });
const formatDate = new Intl.DateTimeFormat("en-IN", { timeZone: "Asia/Kolkata", dateStyle: "medium" });
const formatTime = new Intl.DateTimeFormat("en-IN", { timeZone: "Asia/Kolkata", dateStyle: "medium", timeStyle: "short" });
const timestamp = (date: string | null) => date ? formatTime.format(new Date(date)) + " IST" : "Unavailable";
const dateOnly = (date: string | null) => date ? formatDate.format(new Date(date)) : "Unavailable";
const money = (paise: number | null) => paise === null ? "—" : inr.format(paise / 100);
const utilityRateInr = 0.115;
const localPreview = getSupabasePublicConfig()?.url === "http://127.0.0.1:45822";
const expense = (deliveries: number) => inr.format(deliveries * utilityRateInr);

function AdminRead<K extends ReadSection>({ section, page = 0, query = "", category = "", status = "", shop = null, version = 0, fallbackAction, children }: {
  section: K; page?: number; query?: string; shop?: string | null; version?: number;
  category?: string; status?: string;
  fallbackAction?: ReactNode;
  children: (data: z.output<(typeof adminSchemas)[K]>) => ReactNode;
}) {
  const key = JSON.stringify([section, page, query, category, status, shop, version]);
  const [retry, attempt] = useState(0);
  const [result, setResult] = useState<{ key: string; error: string } | { key: string; data: z.output<(typeof adminSchemas)[K]> }>();
  useEffect(() => {
    const controller = new AbortController();
    void readAdmin(section, { page_no: page, search_term: query, category_filter: category, status_filter: status, shop }, controller.signal)
      .then(data => { if (!controller.signal.aborted) setResult({ key, data }); })
      .catch(error => { if (!controller.signal.aborted) setResult({ key, error: error instanceof Error ? error.message : "Admin data could not be loaded." }); });
    return () => controller.abort();
  }, [key, retry, section, page, query, category, status, shop]);
  if (!result || result.key !== key) return <div className={styles.loading} role="status"><span />Loading {section === "access" ? "administrator access" : "dashboard data"}…</div>;
  if ("error" in result) return <div role="alert" className={styles.notice}>
    <p>{result.error}</p><button className="button secondary" type="button" onClick={() => attempt(n => n + 1)}>Retry</button>
    {fallbackAction}
  </div>;
  const snapshot = result.data && typeof result.data === "object"
    ? "observed_at" in result.data ? result.data.observed_at : "health" in result.data ? result.data.health.observed_at : null
    : null;
  return <>{snapshot && <p className={styles.snapshot}>Last updated <time dateTime={snapshot}>{timestamp(snapshot)}</time></p>}
    {children(result.data)}</>;
}

function Logout() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  async function signOut() {
    setBusy(true);
    try {
      const result = await supabase().auth.signOut({ scope: "local" });
      setError(!!result.error);
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  }
  return <><button type="button" className={styles.navButton} disabled={busy} onClick={() => void signOut()}><LogOut size={17} aria-hidden /> Sign out</button>
    {error && <small role="alert">Sign-out failed. Try again.</small>}</>;
}

export function Admin() {
  const { user, ready } = useQueueSession();
  if (!liveConfigured || !ready || !user || user.is_anonymous || !user.email_confirmed_at) {
    return <div className={styles.gate}><Brand /><h1>Platform administration</h1>
      {!liveConfigured ? <p>Supabase configuration is required.</p>
        : !ready ? <p role="status">Restoring your session…</p>
        : !user ? <PhoneAccess emailLogin existingAccountOnly />
        : <><p>Sign in with a confirmed administrator email.</p><Logout /></>}
    </div>;
  }
  return <div className={styles.adminEntry} key={user.id}>
    <AdminRead section="access" fallbackAction={<Logout />}>{() => <Dashboard email={user.email ?? ""} />}</AdminRead>
  </div>;
}

function Dashboard({ email }: { email: string }) {
  const [selected, select] = useState<Section>("overview");
  const [mobileOpen, setMobileOpen] = useState(false);
  const [expanded, setExpanded] = useState(true);
  const [version, refresh] = useState(0);
  const title = sections.find(s => s.id === selected)?.name;
  return <div className={styles.shell} data-expanded={expanded} data-mobile-open={mobileOpen}>
    <aside id="admin-navigation" className={styles.sidebar}>
      <Brand href="/admin/" />
      <nav aria-label="Admin sections">
        {sections.map(({ id, name, icon: Icon }) => <button key={id} type="button" className={styles.navButton}
          aria-current={id === selected ? "page" : undefined}
          onClick={() => { select(id); setMobileOpen(false); }}>
          <Icon size={19} aria-hidden /> <span>{name}</span>
        </button>)}
      </nav>
      <div className={styles.account}>
        <span>Platform administrator</span><strong>{email}</strong><Logout />
      </div>
    </aside>
    <section className={styles.content} aria-label="Platform administration">
      <header className={styles.topbar}>
        <button type="button" className={styles.desktopMenu} aria-label={expanded ? "Collapse sidebar" : "Expand sidebar"}
          aria-controls="admin-navigation" aria-expanded={expanded} onClick={() => setExpanded(open => !open)}><Menu size={20} /></button>
        <button type="button" className={styles.mobileMenu} aria-label={mobileOpen ? "Close navigation" : "Open navigation"}
          aria-controls="admin-navigation" aria-expanded={mobileOpen} onClick={() => setMobileOpen(open => !open)}>
          {mobileOpen ? <X size={20} /> : <Menu size={20} />}</button>
        <span>Platform administration</span>
        <ThemeToggle />
      </header>
      <div className={styles.main}>
        <div className={styles.pageHeading}><h1>{title}</h1>
          <button className="button secondary" type="button" onClick={() => refresh(n => n + 1)}>Refresh data</button>
        </div>
        {localPreview && <p className={styles.preview}>Local preview · fixture data only. Hosted scheduler, quotas and uptime are outside this preview.</p>}
        {selected === "overview" && <AdminRead section="overview" version={version}>{data => <Overview data={data} />}</AdminRead>}
        {selected === "businesses" && <Businesses version={version} />}
        {selected === "whatsapp" && <Messaging version={version} />}
        {selected === "health" && <AdminRead section="health" version={version}>{data => <Health data={data} />}</AdminRead>}
        {selected === "billing" && <Billing version={version} />}
        {selected === "audit" && <AuditLogs version={version} />}
      </div>
    </section>
  </div>;
}

function Metrics({ entries }: { entries: [string, number | string][] }) {
  return <dl className={styles.metrics}>{entries.map(([label, value]) =>
    <div key={label}><dt>{label}</dt><dd>{typeof value === "number" ? number.format(value) : value}</dd></div>)}</dl>;
}

function Panel({ title, children }: { title: string; children: ReactNode }) {
  return <section className={styles.panel}><h2>{title}</h2>{children}</section>;
}

function workerStatus(mode: AdminHealth["business_workers"][number]["mode"], paused: boolean | null, checked: string | null, observed: string) {
  if (paused) return "Paused";
  if (!checked || !mode) return "Unavailable";
  if (localPreview && mode === "sandbox") return "Sandbox fixture";
  if (Date.parse(observed) - Date.parse(checked) > 180_000) return "Heartbeat stale";
  return mode === "live" ? "Live" : mode === "sandbox" ? "Sandbox" : "Unhealthy";
}

function alerts(d: AdminHealth) {
  const notes: string[] = [];
  if (d.scheduler.state !== "dispatching" && !(localPreview && d.scheduler.state === "unavailable")) notes.push("Notification scheduler: " + d.scheduler.state);
  if (!localPreview && (!d.worker_checked_at || Date.parse(d.observed_at) - Date.parse(d.worker_checked_at) > 180_000))
    notes.push("The global worker heartbeat is unavailable or stale.");
  for (const worker of d.business_workers) {
    const status = workerStatus(worker.mode, worker.paused, worker.checked_at, d.observed_at);
    if (!["Live","Sandbox","Sandbox fixture"].includes(status)) notes.push(worker.name + " · " + status);
  }
  if (d.oldest_due && Date.parse(d.observed_at) - Date.parse(d.oldest_due) > 180_000)
    notes.push("WhatsApp jobs have been due for more than three minutes.");
  if (d.failed_day) notes.push(number.format(d.failed_day) + " WhatsApp delivery failures recorded in the past 24 hours.");
  return notes;
}

function Alerts({ data }: { data: AdminHealth }) {
  const warnings = alerts(data);
  return <Panel title="System alerts">{warnings.length
    ? <ul className={styles.alerts}>{warnings.map(warning => <li key={warning}>{warning}</li>)}</ul>
    : <p>No alerts detected in the available signals.</p>}</Panel>;
}

function OperationalIndicators({ data }: { data: AdminHealth }) {
  const heartbeat = localPreview ? "Fixture sample" : data.worker_checked_at
    ? Date.parse(data.observed_at) - Date.parse(data.worker_checked_at) <= 180_000 ? "Recent heartbeat" : "Stale heartbeat"
    : "Unavailable";
  const scheduler = data.scheduler.state === "dispatching" ? "Dispatching" :
    data.scheduler.state === "unavailable" ? localPreview ? "Outside preview" : "Unavailable" :
    data.scheduler.state === "disabled" ? "Disabled" : "Unhealthy";
  return <dl className={styles.indicators}>
    <div><dt>Database</dt><dd data-tone="ok">Responded</dd></div>
    <div><dt>Scheduler</dt><dd data-tone={data.scheduler.state === "dispatching" ? "ok" : "neutral"}>{scheduler}</dd></div>
    <div><dt>Worker</dt><dd data-tone={heartbeat === "Recent heartbeat" ? "ok" : "neutral"}>{heartbeat}</dd></div>
    <div><dt>WhatsApp jobs due</dt><dd data-tone={data.due ? "warning" : "neutral"}>{number.format(data.due)}</dd></div>
  </dl>;
}

function Overview({ data: d }: { data: AdminOverview }) {
  const max = Math.max(1, ...d.trend.flatMap(x => [x.registrations, x.orders, x.tokens]));
  return <>
    <Metrics entries={[["Businesses",d.businesses],["Active businesses",d.active],["Suspended businesses",d.suspended],
      ["Registered owners",d.owners],["Total orders",d.orders],["Total queue tokens",d.tokens]]} />
    <OperationalIndicators data={d.health} />
    <div className={styles.overviewPair}>
      <Panel title="Registrations and activity">
        <p>Daily totals over the last 14 days, IST</p>
        <div className={styles.legend}><span>Registrations</span><span>Orders</span><span>Queue tokens</span></div>
        <div className={styles.plot}><div className={styles.scale} aria-hidden><span>{max}</span><span>{Math.round(max / 2)}</span><span>0</span></div>
        <ol className={styles.chart} aria-label="Registrations, orders, and queue tokens by day">
          {d.trend.map(item => <li key={item.day} title={item.day + " · " + item.registrations + " registrations · " + item.orders + " orders · " + item.tokens + " tokens"}>
            <span className="sr-only">{item.day}, {item.registrations} registrations, {item.orders} orders, {item.tokens} queue tokens</span>
            <div aria-hidden className={styles.barGroup}>
              {[item.registrations,item.orders,item.tokens].map((value,i) => <i key={i} style={{height: value / max * 100 + "%"}} />)}
            </div><span aria-hidden>{item.day.slice(-2)}</span>
          </li>)}
        </ol></div>
      </Panel>
      <Panel title="Businesses by category">
        {d.categories.length ? <ul className={styles.categories}>{d.categories.map(c => <li key={c.category}>
          <div><span>{c.category}</span><strong>{number.format(c.total)}</strong></div>
          <meter min={0} max={Math.max(1, d.businesses)} value={c.total} aria-label={c.category} />
        </li>)}</ul> : <p>No businesses registered.</p>}
      </Panel>
    </div>
    <Alerts data={d.health} />
  </>;
}

function Table({ labels, children }: { labels: string[]; children: ReactNode }) {
  return <div className={styles.tableScroll} tabIndex={0} role="region" aria-label={labels.join(", ")}>
    <table className={styles.table}><thead><tr>{labels.map(label => <th key={label} scope="col">{label}</th>)}</tr></thead>
      <tbody>{children}</tbody></table>
  </div>;
}
function Pagination({ page, total, change }: { page: number; total: number; change: (page: number) => void }) {
  if (total <= 25 && page === 0) return null;
  return <div className={styles.pagination}>
    <p>{number.format(Math.min(page * 25 + 1, total))}–{number.format(Math.min((page + 1) * 25, total))} of {number.format(total)}</p>
    <button type="button" className="button secondary" disabled={!page} onClick={() => change(page - 1)}>Previous</button>
    <button type="button" className="button secondary" disabled={(page + 1) * 25 >= total} onClick={() => change(page + 1)}>Next</button>
  </div>;
}
const businessStatus = (b: AdminBusiness) => b.suspended === null ? "Unavailable" : b.suspended ? "Suspended" : "Active";

function Businesses({ version }: { version: number }) {
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState("");
  const [status, setStatus] = useState("");
  const [page, setPage] = useState(0);
  const [shop, choose] = useState<string | null>(null);
  const [revision, refresh] = useState(0);
  const [action, setAction] = useState<AdminAction | null>(null);
  if (shop) return <><button type="button" className="button secondary" onClick={() => choose(null)}><ArrowLeft size={17} /> Back to directory</button>
    <AdminRead section="business" shop={shop} version={version + revision}>{d => d ? <Panel title={d.name}>
      <p>{d.category} · {businessStatus(d)} · Registered {dateOnly(d.registered_at)}</p>
      <dl className={styles.health}>
        <div><dt>Owner name</dt><dd>{d.owner_name ?? "Unavailable"}</dd></div>
        <div><dt>Owner email</dt><dd>{d.owner_email ?? "Unavailable"}</dd></div>
        <div><dt>Registered owner phone</dt><dd>{d.owner_phone ?? "Unavailable"}</dd></div>
        <div><dt>Business contact phone</dt><dd>{d.business_phone ?? "Unavailable"}</dd></div>
      </dl>
      <Metrics entries={[["Total orders",d.orders],["Total queue tokens",d.tokens],["Active orders",d.active_orders],["Active queue tokens",d.active_tokens]]} />
      {d.suspended !== null && (action ? <ConfirmChange shop={shop} action={action} expected={{suspended:d.suspended}}
        onCancel={()=>setAction(null)} onSaved={()=>{setAction(null);refresh(n=>n+1);}}>
        <p>{action === "suspend"
          ? "Workspace access and new bookings stop. Current WhatsApp requests already submitted may still finish."
          : "Workspace access returns. Queues and WhatsApp delivery require a separate reopen or resume."}</p>
      </ConfirmChange> : <button type="button" className="button secondary"
        onClick={()=>setAction(d.suspended ? "reactivate" : "suspend")}>{d.suspended ? "Reactivate business" : "Suspend business"}</button>)}
    </Panel> : <p>Business unavailable.</p>}</AdminRead></>;
  return <Panel title="Business directory">
    <form className={styles.search} onSubmit={event => {
      event.preventDefault();
      setQuery(String(new FormData(event.currentTarget).get("query") ?? "").trim());
      setPage(0);
    }}>
      <label>Business name <input name="query" type="search" maxLength={80} defaultValue={query} /></label>
      <label><span id="admin-category-label">Category</span> <select aria-labelledby="admin-category-label" value={category} onChange={e=>{setCategory(e.target.value);setPage(0);}}>
        <option value="">All categories</option>{[...categories,"Uncategorized"].map(c=><option key={c}>{c}</option>)}
      </select></label>
      <label><span id="admin-status-label">Status</span> <select aria-labelledby="admin-status-label" value={status} onChange={e=>{setStatus(e.target.value);setPage(0);}}>
        <option value="">All statuses</option><option value="active">Active</option><option value="suspended">Suspended</option>
      </select></label>
      <button className="button primary">Search</button>
    </form>
    <AdminRead section="businesses" page={page} query={query} category={category} status={status} version={version + revision}>{d => <>
      {d.rows.length ? <Table labels={["Business", "Category", "Registered", "Status", "Active orders", "Active tokens"]}>
        {d.rows.map(b => <tr key={b.id} className={styles.clickable} onClick={() => {choose(b.id);setAction(null);}}>
          <th scope="row"><button type="button" className="text-link">{b.name}</button></th>
          <td>{b.category}</td><td>{dateOnly(b.registered_at)}</td><td><span className={styles.badge} data-tone={b.suspended === false ? "ok" : b.suspended ? "warning" : "neutral"}>{businessStatus(b)}</span></td>
          <td>{number.format(b.active_orders)}</td><td>{number.format(b.active_tokens)}</td></tr>)}
      </Table> : <p>No businesses match this search.</p>}
      <Pagination page={page} total={d.total} change={setPage} />
    </>}</AdminRead>
  </Panel>;
}

const countEntries = (c: AdminCounts): [string,number][] =>
  [["Sent",c.sent],["Delivered",c.delivered],["Pending",c.pending],["Failed",c.failed],["Blocked",c.blocked]];

function DeliveryRate({ outcomes }: { outcomes: AdminCounts }) {
  const total = outcomes.delivered + outcomes.failed;
  const rate = total ? outcomes.delivered / total * 100 : null;
  return <div className={styles.deliveryRate}>
    <div><small>Delivery success rate</small><strong>{rate === null ? "—" : rate.toFixed(1) + "%"}</strong></div>
    <p>{total ? number.format(outcomes.delivered) + " delivered out of " + number.format(total) + " final outcomes" : "Waiting for delivery outcomes."}</p>
  </div>;
}

function UsageProgress({ label, used, limit, currency = false }: {label: string; used: number; limit: number | null; currency?: boolean}) {
  if (!limit) return <span className={styles.unavailable}>No limit configured</span>;
  return <div className={styles.usage}>
    <span>{currency ? money(used) : number.format(used)} / {currency ? money(limit) : number.format(limit)}</span>
    <progress aria-label={label} max={limit} value={Math.min(used,limit)} />
  </div>;
}

function Messaging({ version }: { version: number }) {
  const [page, setPage] = useState(0);
  const [shop, choose] = useState<string | null>(null);
  const [revision, refresh] = useState(0);
  if (shop) return <><button type="button" className="button secondary" onClick={()=>choose(null)}><ArrowLeft size={17} /> Back to messaging</button>
    <AdminRead section="management" shop={shop} version={version + revision}>{d=>d
      ? <WhatsAppManagement shop={shop} data={d} onSaved={()=>refresh(n=>n+1)} />
      : <p>Business unavailable.</p>}</AdminRead></>;
  return <AdminRead section="whatsapp" page={page} version={version + revision}>{d => <>
    <div className={styles.pair}><Panel title="Today · IST"><DeliveryRate outcomes={d.today} /><Metrics entries={countEntries(d.today)} /></Panel>
      <Panel title="This month · IST"><DeliveryRate outcomes={d.month} /><Metrics entries={countEntries(d.month)} /></Panel></div>
    <Panel title="Messaging by business">
      <p>Pending and blocked counts are grouped by job creation date. Daily limit blocks are shown separately.</p>
      {d.rows.length ? <Table labels={["Business","Status","Enrollment","Daily attempts","Limit blocks today","Delivered this month","Monthly reservation"]}>
        {d.rows.map(b => <tr key={b.id}><th scope="row"><div className={styles.messagingBusiness}>
          <span>{b.name}</span>
          {b.provisioned && <button type="button" className="button secondary"
            aria-label={"Manage WhatsApp for " + b.name} onClick={()=>choose(b.id)}>Manage</button>}
        </div></th>
          <td><span className={styles.badge}>{b.provisioned
            ? workerStatus(b.worker_mode,b.paused,b.worker_checked_at,d.observed_at) : "WhatsApp not configured"}</span></td>
          <td>{b.automatic_enrollment === null ? "—" : b.automatic_enrollment ? "Automatic" : "Manual"}</td>
          <td><UsageProgress label={b.name + " daily attempts"} used={b.daily_attempts} limit={b.daily_attempt_limit} /></td><td>{b.daily_limited}</td>
          <td>{number.format(b.delivered)}</td><td><UsageProgress label={b.name + " monthly reservation"} used={b.monthly_reserved_paise} limit={b.monthly_reservation_limit_paise} currency /></td></tr>)}
      </Table> : <p>No businesses registered.</p>}
      <Pagination page={page} total={d.total} change={setPage} />
    </Panel>
    <Panel title="Recent delivery errors">
      {d.errors.length ? <Table labels={["Time","Business","Status","Issue"]}>{d.errors.map((e,i) => <tr key={e.at + i}>
        <td>{timestamp(e.at)}</td><th scope="row">{e.name}</th><td>{e.status === "dead_letter" ? "Needs review" : "Failed"}</td><td>{e.issue}</td></tr>)}</Table>
        : <p>No delivery errors recorded.</p>}
    </Panel>
  </>}</AdminRead>;
}

function ConfirmChange({ shop, action, expected, onCancel, onSaved, children }: {
  shop: string; action: AdminAction; expected: Record<string, unknown>; onCancel: () => void; onSaved: () => void; children?: ReactNode;
}) {
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState("");
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const form=new FormData(event.currentTarget);
    const reason=String(form.get("reason") ?? "").trim();
    if (reason.length<3) {setError("Enter a reason of at least three characters.");return;}
    const changes = action === "limits" ? {
      daily_limit:Number(form.get("daily_limit")), monthly_limit_paise:Math.round(Number(form.get("monthly_limit"))*100),
    } : action === "enrollment" ? {enabled: expected.automatic_enrollment===false} : {};
    setBusy(true);
    setError("");
    try {
      await changeAdmin(shop,action,expected,changes,reason);
      onSaved();
    } catch (error) {
      setError(error instanceof Error ? error.message : "The change could not be confirmed.");
    } finally {setBusy(false);}
  }
  return <form className={styles.confirm} onSubmit={submit}>
    <h3>Confirm {adminActions[action].toLowerCase()}</h3>
    {children}
    <label>Reason<input name="reason" required minLength={3} maxLength={180} placeholder="Enter an operational reason" /></label>
    <div className={styles.actions}>
      <button className="button primary" disabled={busy}>{busy ? "Saving…" : "Confirm change"}</button>
      <button type="button" className="button secondary" disabled={busy} onClick={onCancel}>Cancel</button>
    </div>
    {error && <p role="alert">{error}</p>}
  </form>;
}

function WhatsAppManagement({ shop,data,onSaved }: {shop:string;data:AdminManagement;onSaved:()=>void}) {
  const [action,setAction]=useState<AdminAction|null>(null);
  const p=data.policy;
  if (!p) return <Panel title={data.name}><p>WhatsApp not configured</p></Panel>;
  const remainingAttempts=p.daily_limit===null ? null : Math.max(0,p.daily_limit-data.daily_attempts);
  const remainingBudget=p.monthly_limit_paise===null ? null : Math.max(0,p.monthly_limit_paise-data.monthly_reserved_paise);
  const canResume=p.enabled && !data.suspended && data.owner_enabled && p.daily_limit!==null && p.monthly_limit_paise!==null;
  return <Panel title={data.name}>
    <dl className={styles.health}>
      <div><dt>Platform WhatsApp</dt><dd>{p.enabled ? "Enabled" : "Disabled"}</dd></div>
      <div><dt>Owner WhatsApp setting</dt><dd>{data.owner_enabled ? "Enabled" : "Disabled"}</dd></div>
      <div><dt>Delivery gate</dt><dd>{p.paused ? "Paused" : "Open"}</dd></div>
      <div><dt>Automatic enrollment</dt><dd>{p.automatic_enrollment ? "Enabled" : "Disabled"}</dd></div>
      <div><dt>Live event cutoff</dt><dd>{timestamp(p.event_floor)}</dd></div>
    </dl>
    <Metrics entries={[["Attempts remaining today",remainingAttempts ?? "—"],["Monthly budget remaining",money(remainingBudget)]]} />
    <div className={styles.pair}>
      <UsageProgress label="Daily attempts" used={data.daily_attempts} limit={p.daily_limit}/>
      <UsageProgress label="Monthly reservation" used={data.monthly_reserved_paise} limit={p.monthly_limit_paise} currency/>
    </div>
    {p.paused && !canResume && <p>Resume requires an active business, platform and owner WhatsApp enabled, and configured limits.</p>}
    {action ? <ConfirmChange key={action} shop={shop} action={action} expected={p}
      onCancel={()=>setAction(null)} onSaved={()=>{setAction(null);onSaved();}}>
      {action === "limits" && <div className={styles.pair}>
        <label>Daily attempt limit<input name="daily_limit" type="number" required min={1} max={1000} step={1} defaultValue={p.daily_limit ?? ""} /></label>
        <label>Monthly reservation ceiling (INR)<input name="monthly_limit" type="number" required min={1} max={10000} step="0.01" defaultValue={p.monthly_limit_paise===null ? "" : p.monthly_limit_paise/100} /></label>
      </div>}
      {action === "disable" ? <p>Stops new submissions and turns off automatic enrollment. Messages already submitted may still arrive.</p>
        : action === "pause" ? <p>Stops new submissions. Messages already submitted may still arrive.</p>
        : action === "resume" ? <p>Only consented events created after this confirmation can send.</p>
        : action === "enable" ? <p>WhatsApp remains paused until you confirm a separate resume.</p>
        : action === "enrollment" ? <p>{p.automatic_enrollment ? "Turn off automatic enrollment for future orders." : "Enroll customers only when eligible WhatsApp consent is recorded."}</p> : null}
    </ConfirmChange> : <div className={styles.actions}>
      <button className="button secondary" type="button" onClick={()=>setAction(p.enabled ? "disable" : "enable")}>{p.enabled ? "Disable WhatsApp" : "Enable WhatsApp"}</button>
      <button className="button secondary" type="button" onClick={()=>setAction("enrollment")}>{p.automatic_enrollment ? "Disable automatic enrollment" : "Enable automatic enrollment"}</button>
      <button className="button secondary" type="button" onClick={()=>setAction("limits")}>Edit limits</button>
      <button className="button secondary" type="button" disabled={p.paused && !canResume}
        onClick={()=>setAction(p.paused ? "resume" : "pause")}>{p.paused ? "Resume delivery" : "Emergency pause"}</button>
    </div>}
  </Panel>;
}

const auditLabels: Record<string,string> = {
  enabled:"WhatsApp enabled",paused:"Paused",suspended:"Suspended",automatic_enrollment:"Automatic enrollment",
  daily_limit:"Daily limit",monthly_limit_paise:"Monthly ceiling",event_floor:"Event cutoff",
};
function auditValue(key:string,value:unknown) {
  if (value == null) return "—";
  if (typeof value === "boolean") return value ? "Yes" : "No";
  if (key === "monthly_limit_paise" && typeof value === "number") return money(value);
  if (key === "event_floor" && typeof value === "string") return timestamp(value);
  return String(value);
}

function AuditLogs({ version }: {version:number}) {
  const [query,setQuery]=useState("");
  const [action,setAction]=useState("");
  const [page,setPage]=useState(0);
  return <Panel title="Administrator activity">
    <form className={styles.search} onSubmit={event=>{
      event.preventDefault();setPage(0);setQuery(String(new FormData(event.currentTarget).get("query") ?? "").trim());
    }}>
      <label>Search audit logs<input name="query" type="search" maxLength={80} placeholder="Business, administrator or reason" /></label>
      <label><span id="audit-action">Action</span><select aria-labelledby="audit-action" value={action} onChange={e=>{setAction(e.target.value);setPage(0);}}>
        <option value="">All actions</option>{Object.entries(adminActions).map(([key,label])=><option key={key} value={key}>{label}</option>)}
      </select></label>
      <button className="button primary">Search</button>
    </form>
    <AdminRead section="audit" query={query} status={action} page={page} version={version}>{d=><>
      {d.rows.length ? <Table labels={["Time (IST)","Administrator","Action","Business","Previous","New","Reason"]}>
        {d.rows.map(row=>{
          const changed=Object.keys(row.current_value).filter(key=>row.previous[key]!==row.current_value[key]);
          return <tr key={row.id}><td>{timestamp(row.recorded_at)}</td><td>{row.actor_email}</td><td>{adminActions[row.action]}</td>
            <th scope="row">{row.business_name}</th>
            {[row.previous,row.current_value].map((values,index)=><td key={index}>{changed.map(key=><div key={key}>{auditLabels[key] ?? key} · {auditValue(key,values[key])}</div>)}</td>)}
            <td className={styles.auditReason}>{row.reason}</td></tr>;
        })}
      </Table> : <p>{query || action ? "No audit entries match these filters." : "No administrator changes recorded."}</p>}
      <Pagination page={page} total={d.total} change={setPage}/>
    </>}</AdminRead>
  </Panel>;
}

function Health({ data: d }: { data: AdminHealth }) {
  const successful = d.business_workers.filter(row => row.mode === "live" || row.mode === "sandbox")
    .map(row => row.checked_at).filter((ts): ts is string => ts !== null).sort((a,b)=>Date.parse(b)-Date.parse(a))[0] ?? null;
  return <>
    <OperationalIndicators data={d} />
    <Panel title="Service checks">
      <dl className={styles.health}>
        <div><dt>Database read</dt><dd>Responded at {timestamp(d.observed_at)}</dd></div>
        <div><dt>Scheduler</dt><dd>{d.scheduler.state}</dd></div>
        <div><dt>Last successful cron dispatch</dt><dd>{timestamp(d.scheduler.last_dispatch)}</dd></div>
        <div><dt>Last admitted tick</dt><dd>{timestamp(d.admitted_at)}</dd></div>
        <div><dt>Global worker heartbeat</dt><dd>{timestamp(d.worker_checked_at)}</dd></div>
        <div><dt>Latest successful pilot heartbeat</dt><dd>{timestamp(successful)}</dd></div>
        <div><dt>Public site uptime</dt><dd>Unavailable · no uptime monitor connected</dd></div>
      </dl>
      <p>A cron dispatch queues the request. The pilot heartbeat confirms the worker finished its batch.</p>
    </Panel>
    <Panel title="Infrastructure quotas">
      <dl className={styles.health}>
        <div><dt>Supabase quota usage</dt><dd>Unavailable</dd></div>
        <div><dt>Cloudflare quota usage</dt><dd>Unavailable</dd></div>
      </dl>
      <p>{localPreview ? "Hosted quota telemetry is outside the local fixture." : "No authorized quota telemetry is connected to this dashboard."}</p>
    </Panel>
    <Panel title="WhatsApp backlog">
      <Metrics entries={[["Pending or in flight",d.pending],["Due now",d.due],["Failed in last 24 hours",d.failed_day]]} />
      <p>Oldest due job {d.oldest_due ? timestamp(d.oldest_due) : "—"}</p>
    </Panel>
    <Panel title="Business worker heartbeats">
      {d.business_workers.length ? <Table labels={["Business","Status","Last report"]}>
        {d.business_workers.map(b => <tr key={b.name + b.checked_at}><th scope="row">{b.name}</th><td>
          {workerStatus(b.mode,b.paused,b.checked_at,d.observed_at)}</td><td>{timestamp(b.checked_at)}</td></tr>)}
      </Table> : <p>No business worker reports available.</p>}
    </Panel>
    <Alerts data={d} />
  </>;
}

function Billing({ version }: { version: number }) {
  const [page, setPage] = useState(0);
  return <AdminRead section="billing" page={page} version={version}>{d => <>
    <Metrics entries={[["Estimated today",expense(d.eligible_today)],["Estimated this month",expense(d.eligible_month)],["Reserved this month",money(d.monthly_reserved_paise)]]} />
    <Panel title="WhatsApp expenses by business">
      <p>Meta balance and actual charges are unavailable. Estimates use the configured India Utility benchmark of ₹0.115 per eligible delivery before taxes and discounts. Reservations track internal sending limits.</p>
      {d.rows.length ? <Table labels={["Business","Delivered this month","Estimated today","Estimated this month","Reserved","Monthly limit","Per attempt","Daily limit"]}>
        {d.rows.map(b => <tr key={b.id}><th scope="row">{b.name}</th><td>{number.format(b.delivered)}</td><td>{expense(b.eligible_today)}</td><td>{expense(b.eligible_utility)}</td>
          <td>{money(b.monthly_reserved_paise)}</td><td>{money(b.monthly_reservation_limit_paise)}</td><td>{b.daily_attempt_limit === null ? "—" : money(b.attempt_reservation_paise)}</td>
          <td>{b.daily_attempt_limit ?? "—"}</td></tr>)}
      </Table> : <p>No WhatsApp usage recorded.</p>}
      <Pagination page={page} total={d.total} change={setPage} />
    </Panel>
  </>}</AdminRead>;
}
