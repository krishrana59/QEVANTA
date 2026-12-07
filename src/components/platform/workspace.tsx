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
  workspaces,
  shopUrl,
  usesQueue,
} from "@/lib/platform";
import { fields, ReadState, usePlatformRead } from "./shared";
import { ResultMessage, useOrderAction } from "../orders/use-order-action";
import { PrintableQr } from "../business-qr";
import { ProfileEditor } from "./profile";
import { OwnerShop } from "../live/owner";
import { Notifications } from "../notifications";
import { PaymentSettings } from "../orders/payments";
import { OwnerOrders } from "../orders/dashboard";
import { PhoneAccess, useQueueSession } from "../live/session";
import { OwnerToolbar } from "./owner-toolbar";
import { BusinessDashboardLayout } from "./business-dashboard-layout";
import { dashboardModules, dashboardUrl } from "./dashboard-modules";
import { NewOrderLink, OrderOverview, QueueOverview } from "./dashboard-overview";

import { OwnerEmpty, OwnerLoading } from "./owner-ui";
import { Analytics } from "./owner-analytics";
import { Customers } from "./customers";
import { Finance } from "./finance";
import { Brand } from "../brand";
import { ThemeToggle } from "../theme-toggle";
import { liveConfigured } from "@/lib/supabase/client";

type Summary = z.infer<typeof summary>;
type WorkspaceView = "overview" | "orders" | "queue";

function WorkspaceAccount({ businesses, current }: {
  businesses: z.infer<typeof workspaces>;
  current?: string;
}) {
  const router = useRouter();
  return <div className="owner-account-content">
    {businesses.length > (current ? 1 : 0) && (
      <label>
        Switch business
        <select value={current ?? ""} onChange={event => router.push(dashboardUrl(event.target.value))}>
          {!current && <option value="" disabled>Choose a business</option>}
          {businesses.map(business => (
            <option key={business.id} value={business.id}>{business.name}</option>
          ))}
        </select>
      </label>
    )}
    <PhoneAccess emailLogin />
  </div>;
}

export function Workspace({ view }: { view?: WorkspaceView }) {
  const invitation = useSearchParams().get("invite");
  const { user, ready } = useQueueSession();
  if (!liveConfigured) return (
    <div className="owner-app"><OwnerToolbar /><div className="owner-content">
      <OwnerEmpty>Connect Supabase to open your business dashboard.</OwnerEmpty>
    </div></div>
  );
  if (!ready || !user || (user.is_anonymous && !invitation)) {
    return <div className="owner-app owner-auth">
      <div className="owner-auth-theme"><ThemeToggle /></div>
      <section className="owner-auth-card" aria-label="Owner sign-in">
        <Brand href="/owner/" />
        {ready ? <PhoneAccess emailLogin={!invitation} ownerLogin={!invitation} />
          : <OwnerLoading label="Restoring your session…" />}
      </section>
    </div>;
  }
  return <Businesses key={user.id} view={view} />;
}

function Businesses({ view }: { view?: WorkspaceView }) {
  const params = useSearchParams();
  const r = usePlatformRead("tenant_workspaces", {}, workspaces);
  const a = useOrderAction();
  const { user } = useQueueSession();
  const invitation = params.get("invite");
  const requested = params.get("business");
  const current = requested === null ? r.data?.[0] : r.data?.find(b => b.id === requested);
  const staffSettings = view === "overview" && params.get("settings") === "staff";
  if (r.data && !r.error && current && !current.suspended && !invitation) {
    return <WorkspaceBody key={current.id} id={current.id}
      view={params.get("view") ?? view ?? "overview"}
      staffSettings={staffSettings} account={<WorkspaceAccount businesses={r.data} current={current.id} />} />;
  }
  return (
    <div className="owner-app">
      <OwnerToolbar />
      <div className="owner-content">
        {invitation && (
          <section className="panel">
            <h2>Staff invitation</h2>
            {user?.is_anonymous && <PhoneAccess />}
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
        {r.error ? <ReadState {...r} retry={r.refresh} />
          : !r.data ? <OwnerLoading label="Opening your dashboard…" />
          : current?.suspended ? (
            <p role="alert">Business suspended. Contact the platform administrator.</p>
          ) : !current && requested !== null ? (
            <p role="alert">You do not have access to the requested workspace.</p>
          ) : !current ? (
            <section className="panel">
              <h1>No workspaces assigned</h1>
              {!invitation && <Link className="button primary" href="/owner/register/">Register a business</Link>}
            </section>
          ) : (
            <Link className="text-link" href={dashboardUrl(current.id)}>Open business dashboard</Link>
          )}
        {r.data && <details className="panel owner-fallback-account">
          <summary>Account</summary><WorkspaceAccount businesses={r.data} />
        </details>}
      </div>
    </div>
  );
}

function WorkspaceBody({ id, view, staffSettings, account }: {
  id: string;
  view: string;
  staffSettings: boolean;
  account: ReactNode;
}) {
  const r = usePlatformRead("tenant_summary", { shop: id }, summary);
  const params = useSearchParams();
  const d = r.data;
  if (r.error || !d || d.profile.suspended) return <div className="owner-app">
    <OwnerToolbar /><div className="owner-content">
      {d?.profile.suspended ? <p role="alert">Business suspended. Contact the platform administrator.</p>
        : r.error ? <ReadState {...r} retry={r.refresh} /> : <OwnerLoading label="Opening your dashboard…" />}
      {(r.error || d?.profile.suspended) && <details className="panel owner-fallback-account"><summary>Account</summary>{account}</details>}
    </div>
  </div>;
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
  const title = view === "overview" ? "Dashboard"
    : view === "new" ? "New Order"
    : view === "payments" ? "Payment Settings"
    : section?.label ?? "Page unavailable";
  return (
    <BusinessDashboardLayout business={id} name={d.profile.name} category={d.profile.category} title={title}
      active={active} navigation={navigation} account={account}
      action={allowed && createOrders && (view === "overview" || (view === "orders" && !params.has("order")))
        ? <NewOrderLink shop={id} /> : undefined}
      description={allowed && view === "overview" ? (
        overview === "orders" ? "Review current work, upcoming deliveries, and customer updates."
          : overview === "queue" ? "See who is waiting and keep today’s visits moving." : undefined
      ) : undefined}>
      {!allowed ? <p role="alert">This section is unavailable for this business.</p> : (
        <>
          {view === "overview" && (
            overview === "orders" ? <OrderOverview shop={id} showNotifications={capabilities.manage} />
            : overview === "queue" && capabilities.queue ? <QueueOverview shop={id} />
            : <section className="panel">
                <h2>Active usage</h2>
                <p>{d.usage.tokens} active tokens</p>
                <p>{d.usage.orders} active orders</p>
              </section>
          )}
          {(view === "orders" || view === "new") && <OwnerOrders shop={id} view={view} />}
          {view === "customers" && <Customers shop={id} orders={capabilities.orders}
            queue={capabilities.queue} tailoring={d.profile.category === "Boutique & Tailoring"} createOrders={createOrders} />}
          {(view === "queue" || view === "services" || view === "history") &&
            <OwnerShop key={view} shop={id} view={view} />}
          {view === "analytics" && <Analytics id={id} max={d.plan.analytics_days} queue={usesQueue(d.profile.category)} />}
          {view === "finance" && <Finance key={id} shop={id} orders={capabilities.orders} />}
          {view === "notifications" && <Notifications shop={id} owner orderBusiness={!usesQueue(d.profile.category)} />}
          {view === "payments" && <PaymentSettings shop={id} />}
          {view === "settings" && (
            <div className="stack">
              <div className="owner-settings-grid owner-business-settings">
                <ProfileEditor p={d.profile} refresh={r.refresh} />
                <div className="stack">
                  <PrintableQr href={shopUrl(id)} name={d.profile.name} />
                  {paymentSettings && <section className="panel owner-settings-links">
                    <h2>Payments</h2>
                    <p>Manage your UPI QR and review customer payment claims.</p>
                    <Link className="button secondary" href={dashboardUrl(id, "payments")}>Payment Settings</Link>
                  </section>}
                  <section className="panel">
                    <h2>Setup checklist</h2>
                    <ul className="owner-checklist">
                      {Object.entries(d.checklist).map(([label, done]) => (
                        <li key={label}><span>{label}</span><small>{done ? "Complete" : "Pending"}</small></li>
                      ))}
                    </ul>
                  </section>
                </div>
              </div>
              {createOrders && <OwnerOrders shop={id} view="settings" />}
              <details className="panel"><summary>Business plan</summary>
                <Pricing shop={id} current={d.plan.code} refresh={r.refresh} />
              </details>
            </div>
          )}
          {capabilities.manage && staffSettings && <Team d={d} refresh={r.refresh} />}
        </>
      )}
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
