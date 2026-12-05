"use client";
import Link from "next/link";
import { useState, type FormEvent, type ReactNode } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { z } from "zod";
import {
  platform,
  billing,
  plans,
  summary,
  analytics,
  workspaces,
  shopUrl,
} from "@/lib/platform";
import { Access, fields, ReadState, usePlatformRead } from "./shared";
import { ResultMessage, useOrderAction } from "../orders/use-order-action";
import { PrintableQr } from "../business-qr";
import { ProfileEditor } from "./profile";
import { OwnerShop } from "../live/owner";
import { Notifications } from "../notifications";
import { PaymentSettings } from "../orders/payments";
import { OwnerOrders } from "../orders/dashboard";
import { useQueueSession } from "../live/session";
import { OwnerToolbar } from "./owner-toolbar";
import { BusinessDashboardLayout } from "./business-dashboard-layout";
import { dashboardModules, dashboardUrl } from "./dashboard-modules";
import { OrderOverview, QueueOverview } from "./dashboard-overview";

type Summary = z.infer<typeof summary>;
type WorkspaceView = "overview" | "orders" | "queue";

export function Workspace({ view }: { view?: WorkspaceView }) {
  const invitation = useSearchParams().get("invite");
  const { user } = useQueueSession();
  return (
    <>
      {(!user || (user.is_anonymous && !invitation)) && <OwnerToolbar />}
      <Access emailLogin={!invitation} accountInHeader>
        <Businesses view={view} />
      </Access>
    </>
  );
}
function Businesses({ view }: { view?: WorkspaceView }) {
  const params = useSearchParams(),
    router = useRouter(),
    r = usePlatformRead("tenant_workspaces", {}, workspaces),
    a = useOrderAction();
  const invitation = params.get("invite"),
    requested = params.get("business"),
    current = requested === null ? r.data?.[0] : r.data?.find(b => b.id === requested);
  const staffSettings = view === "overview" && params.get("settings") === "staff";
  const hasOwnedBusiness = r.data?.some((business) => business.role === "owner");
  const toolbar = (
    <OwnerToolbar>
      {r.data?.length ? (
        <label className="owner-switcher">
          <span>Business workspace</span>
          <select aria-label="Business workspace" value={current?.id ?? ""} onChange={event =>
            router.push(dashboardUrl(event.target.value))}>
            {!current && <option value="" disabled>Choose a business</option>}
            {r.data.map(b => <option key={b.id} value={b.id}>{b.name}</option>)}
          </select>
        </label>
      ) : undefined}
    </OwnerToolbar>
  );
  const register = !invitation && (
    <Link className="text-link" href={hasOwnedBusiness
      ? "/owner/register/?new=1" : "/owner/register/"}>
      {hasOwnedBusiness ? "Register another business" : "Register a business"}
    </Link>
  );
  if (r.data && !r.error && current && !current.suspended && !invitation) {
    return <WorkspaceBody key={current.id} id={current.id}
      view={params.get("view") ?? view ?? "overview"}
      staffSettings={staffSettings} toolbar={toolbar} register={register} />;
  }
  return (
    <>
      {toolbar}
      <div className="container page stack">
        {invitation && (
          <section className="panel">
            <h2>Staff invitation</h2>
            <button className="button primary" disabled={a.busy}
              onClick={() => a.run(invitation, async () => {
                if (!z.uuid().safeParse(invitation).success ||
                    (await platform("accept_staff", { invitation })) !== true)
                  throw new Error("Invitation unavailable for this verified phone.");
                r.refresh();
              }, "Invitation accepted.")}>
              Accept invitation
            </button>
            <ResultMessage {...a} />
          </section>
        )}
        {r.error || !r.data ? <ReadState {...r} retry={r.refresh} /> : (
          current?.suspended ? (
            <p role="alert">Business suspended. Contact the platform administrator.</p>
          ) : !current && requested !== null ? (
            <p role="alert">You do not have access to the requested workspace.</p>
          ) : !current ? <p>No workspaces assigned.</p> : (
            <Link className="text-link" href={dashboardUrl(current.id)}>Open business dashboard</Link>
          )
        )}
        {register}
      </div>
    </>
  );
}

function WorkspaceBody({ id, view, staffSettings, toolbar, register }: {
  id: string;
  view: string;
  staffSettings: boolean;
  toolbar: ReactNode;
  register: ReactNode;
}) {
  const r = usePlatformRead("tenant_summary", { shop: id }, summary);
  if (r.error || !r.data) return <>
    {toolbar}<div className="container page"><ReadState {...r} retry={r.refresh} /></div>
  </>;
  const d = r.data;
  if (d.profile.suspended) return <>
    {toolbar}<p className="container page" role="alert">
      Business suspended. Contact the platform administrator.
    </p>
  </>;
  const { capabilities, navigation, overview, createOrders, paymentSettings } =
    dashboardModules({
      category: d.profile.category,
      hasQueue: d.profile.has_queue ?? d.profile.queue,
      hasOrders: d.has_orders ?? false,
      role: d.role,
      analyticsDays: d.plan.analytics_days,
    });
  const active = view === "new" ? "orders" : view === "payments" ? "settings" : view;
  const section = navigation.find(item => item.id === active);
  const allowed = Boolean(section) &&
    (view !== "new" || createOrders) && (view !== "payments" || paymentSettings);
  const title = view === "overview" ? "Business dashboard"
    : view === "new" ? "New Order"
    : view === "payments" ? "Payment Settings"
    : section?.label ?? "Business workspace";
  return (
    <BusinessDashboardLayout business={id} name={d.profile.name} title={title}
      active={active} navigation={navigation} toolbar={toolbar}>
      {!allowed ? <p role="alert">This section is unavailable for this business.</p> : (
        <>
          {view === "overview" && (
            overview === "orders" ? <OrderOverview shop={id} createOrders={createOrders} />
            : overview === "queue" && capabilities.queue ? <QueueOverview shop={id} />
            : <section className="business-card">
                <h2>Active usage</h2>
                <p>{d.usage.tokens} active tokens</p>
                <p>{d.usage.orders} active orders</p>
              </section>
          )}
          {(view === "orders" || view === "new") && <OwnerOrders shop={id} view={view} />}
          {(view === "queue" || view === "services" || view === "history") &&
            <OwnerShop key={view} shop={id} view={view} />}
          {view === "analytics" && <Analytics id={id} max={d.plan.analytics_days} queue={d.profile.queue} />}
          {view === "notifications" && <Notifications shop={id} owner boutique={d.profile.category === "Boutique & Tailoring"} />}
          {view === "payments" && <PaymentSettings shop={id} />}
          {view === "settings" && (
            <>
              <ProfileEditor p={d.profile} refresh={r.refresh} />
              <details className="panel">
                <summary>Onboarding checklist</summary>
                <ul>
                  {Object.entries(d.checklist).map(([label, done]) => (
                    <li key={label}>{label} ({done ? "complete" : "pending"})</li>
                  ))}
                </ul>
              </details>
              <Link className="text-link" href={shopUrl(id)}>Preview public page</Link>
              <PrintableQr href={shopUrl(id)} name={d.profile.name} />
              {paymentSettings && <Link className="button secondary" href={dashboardUrl(id, "payments")}>
                Payment Settings
              </Link>}
              {createOrders && <OwnerOrders shop={id} view="settings" />}
              <details className="panel"><summary>Business plan</summary>
                <Pricing shop={id} current={d.plan.code} refresh={r.refresh} />
              </details>
            </>
          )}
          {capabilities.manage && staffSettings && <Team d={d} refresh={r.refresh} />}
        </>
      )}
      {register && <div className="business-register">{register}</div>}
    </BusinessDashboardLayout>
  );
}
function Team({ d, refresh }: { d: Summary; refresh: () => void }) {
  const a = useOrderAction(),
    [invite, setInvite] = useState("");
  const shop = d.profile.id;
  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = fields(e.currentTarget);
    void a.run(
      f,
      async () => {
        const id = z.uuid().parse(
          await platform("invite_staff", {
            shop,
            phone: f.phone,
            staff_role: f.role,
          }),
        );
        setInvite(location.origin + "/owner/workspace/?invite=" + id);
      },
      "Share this link privately. It expires in 48 hours.",
    );
  }
  return (
    <details className="panel">
      <summary>
        Staff · {d.staff.length} / {d.plan.seats} seats
      </summary>
      {d.plan.seats > 0 ? (
        <form className="form-panel" onSubmit={submit}>
          <label>
            Invitee mobile number
            <input
              name="phone"
              type="tel"
              required
              pattern={"\\+[1-9][0-9]{6,14}"}
              placeholder="+91…"
            />
          </label>
          <label>
            Staff role
            <select name="role">
              <option value="operator">Operator · queues and orders</option>
              <option value="analyst">Analyst · reports only</option>
            </select>
          </label>
          <button className="button secondary" disabled={a.busy}>
            Create invitation link
          </button>
        </form>
      ) : (
        <p>Staff invitations require a Business plan.</p>
      )}
      {invite && (
        <label>
          Private invitation link
          <input readOnly value={invite} onFocus={(e) => e.target.select()} />
        </label>
      )}
      {d.staff.map((s) => (
        <div key={s.id} className="live-token">
          <span>
            {s.role} ·{" "}
            {s.suffix ? "Phone ending " + s.suffix : s.id.slice(0, 8)}
          </span>
          <button
            disabled={a.busy}
            onClick={() =>
              a.run(
                s.id,
                async () => {
                  await platform("remove_staff", { shop, member: s.id });
                  refresh();
                },
                "Staff access removed.",
              )
            }
          >
            Remove access
          </button>
        </div>
      ))}
      <ResultMessage {...a} />
    </details>
  );
}
export function Pricing({
  shop,
  current,
  refresh,
}: {
  shop?: string;
  current?: string;
  refresh?: () => void;
}) {
  const r = usePlatformRead("platform_plans", {}, plans),
    a = useOrderAction();
  if (r.error || !r.data) return <ReadState {...r} retry={r.refresh} />;
  return (
    <section className="panel">
      <h2>Plans and subscriptions</h2>
      <p>
        {!shop && "Test billing. "}Plan changes update workspace allowances. No payment is
        collected.
      </p>
      <div className="plan-grid">
        {r.data.map((p) => (
          <article className="panel" key={p.code}>
            <h3>{p.title}</h3>
            <p>{p.price_label ?? "Pricing pending"}</p>
            <p>
              {p.token_limit} active tokens · {p.order_limit} active orders
            </p>
            <p>
              {!shop && `${p.seats} staff seats. `}
              {p.analytics_days
                ? p.analytics_days + " days of analytics"
                : "Basic dashboard"}
            </p>
            {shop && (
              <button
                disabled={a.busy || current === p.code}
                className="button secondary"
                onClick={() =>
                  a.run(
                    p.code,
                    async () => {
                      await billing.change(shop, p.code);
                      refresh?.();
                    },
                    "Plan updated.",
                  )
                }
              >
                {current === p.code ? "Current plan" : "Select " + p.title}
              </button>
            )}
          </article>
        ))}
      </div>
      <ResultMessage {...a} />
    </section>
  );
}
function Analytics({
  id,
  max,
  queue,
}: {
  id: string;
  max: number;
  queue: boolean;
}) {
  const [range, setRange] = useState(7),
    days = Math.min(max, range),
    r = usePlatformRead("business_analytics", { shop: id, days }, analytics);
  const d = r.data;
  return (
    <section className="panel">
      <h2>Business analytics</h2>
      <label>
        Reporting period
        <select value={days} onChange={(e) => setRange(Number(e.target.value))}>
          {Array.from(new Set([7, 30, max]))
            .filter((n) => n <= max)
            .map((n) => (
              <option key={n} value={n}>
                {n} days
              </option>
            ))}
        </select>
      </label>
      {r.error || !d ? (
        <ReadState {...r} retry={r.refresh} />
      ) : d.visits + d.orders + d.notifications === 0 ? (
        <p>No activity in this period.</p>
      ) : (
        <>
          <p>Activity created during this period · {d.zone}</p>
          <dl className="review">
            {[
              ...(queue
                ? [
                    ["Customers served", d.served],
                    ["Average wait (minutes)", d.wait],
                    ["Average service (minutes)", d.duration],
                    ["Abandonment (%)", d.abandonment],
                    ["No-show (%)", d.no_show],
                    [
                      "Peak local hour",
                      d.peak === null
                        ? null
                        : String(d.peak).padStart(2, "0") + ":00",
                    ],
                  ]
                : [
                    ["Orders received", d.orders],
                    ["Orders completed", d.completed],
                    ["Overdue orders", d.overdue],
                    ["Average completion (hours)", d.order_hours],
                  ]),
              ["Confirmed delivery (%)", d.success],
              ["Failed delivery (%)", d.failure],
              ["Unknown delivery outcomes", d.unknown],
            ].map(([k, v]) => (
              <div key={k}>
                <dt>{k}</dt>
                <dd>{v ?? "No observations"}</dd>
              </div>
            ))}
          </dl>
          <p>
            Delivery percentages use jobs with a confirmed delivery or a
            definitive failure. Unknown submissions are counted separately.
          </p>
          {queue &&
            [
              ["Daily queue volume", d.daily],
              ["Weekly queue volume", d.weekly],
            ].map(([title, values]) => (
              <details key={String(title)}>
                <summary>{String(title)}</summary>
                {Object.entries(values)
                  .sort()
                  .map(([period, count]) => (
                    <p key={period}>
                      {period} · {count} visits
                    </p>
                  ))}
              </details>
            ))}
        </>
      )}
    </section>
  );
}
