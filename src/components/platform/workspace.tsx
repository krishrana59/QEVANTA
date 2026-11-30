"use client";
import Link from "next/link";
import { useState, type FormEvent } from "react";
import { useSearchParams } from "next/navigation";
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
import { ServiceForm } from "../live/configure";
type Summary = z.infer<typeof summary>;
export function Workspace() {
  const invitation = useSearchParams().get("invite");
  return (
    <div className="container page">
      <Link className="back" href="/owner/">
        Owner dashboard
      </Link>
      <h1>Business workspace</h1>
      <Access emailLogin={!invitation}>
        <Businesses />
      </Access>
    </div>
  );
}
function Businesses() {
  const params = useSearchParams(),
    r = usePlatformRead("tenant_workspaces", {}, workspaces),
    a = useOrderAction(),
    [selected, choose] = useState("");
  const invitation = params.get("invite"),
    id = selected || params.get("business") || r.data?.[0]?.id;
  return (
    <>
      {invitation && (
        <section className="panel">
          <h2>Staff invitation</h2>
          <button
            className="button primary"
            disabled={a.busy}
            onClick={() =>
              a.run(
                invitation,
                async () => {
                  if (
                    !z.uuid().safeParse(invitation).success ||
                    (await platform("accept_staff", { invitation })) !== true
                  )
                    throw new Error(
                      "Invitation unavailable for this verified phone.",
                    );
                  r.refresh();
                },
                "Invitation accepted.",
              )
            }
          >
            Accept invitation
          </button>
          <ResultMessage {...a} />
        </section>
      )}
      {r.error || !r.data ? (
        <ReadState {...r} retry={r.refresh} />
      ) : r.data.length ? (
        <>
          <label className="workspace-bar">
            Business
            <select value={id} onChange={(e) => choose(e.target.value)}>
              {r.data.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))}
            </select>
          </label>
          {id && <WorkspaceBody key={id} id={id} />}
        </>
      ) : (
        <p>No workspaces assigned.</p>
      )}
      <Link className="text-link" href="/owner/register/">
        Register another business
      </Link>
    </>
  );
}
function WorkspaceBody({ id }: { id: string }) {
  const r = usePlatformRead("tenant_summary", { shop: id }, summary);
  if (r.error || !r.data) return <ReadState {...r} retry={r.refresh} />;
  const d = r.data;
  return (
    <div className="stack">
      <h2>{d.profile.name}</h2>
      <p>
        {d.role} · {d.plan.title} plan · Test billing
      </p>
      {d.profile.suspended ? (
        <p role="alert">
          Business suspended. Contact the platform administrator.
        </p>
      ) : (
        <>
          <div className="inline-actions">
            <Link className="button secondary" href={shopUrl(id)}>
              Preview public page
            </Link>
            {d.role !== "analyst" && (
              <>
                {d.profile.queue && (
                  <Link
                    className="button primary"
                    href={"/owner/?business=" + id}
                  >
                    Queue controls
                  </Link>
                )}
                <Link
                  className="button secondary"
                  href={"/owner/orders/?business=" + id}
                >
                  Order management
                </Link>
              </>
            )}
          </div>
          <section className="panel">
            <h3>Onboarding checklist</h3>
            {Object.entries(d.checklist).map(([k, v]) => (
              <p key={k}>
                {v ? "Complete" : "Pending"} · {k}
              </p>
            ))}
          </section>
          {d.role === "owner" && (
            <>
              <ProfileEditor p={d.profile} refresh={r.refresh} />
              {!d.profile.queue && (
                <details className="panel">
                  <summary>Service catalog</summary>
                  {d.catalog.map((s) => (
                    <ServiceForm
                      key={s.id}
                      shop={id}
                      service={s}
                      refresh={r.refresh}
                    />
                  ))}
                  <ServiceForm shop={id} refresh={r.refresh} />
                </details>
              )}
              <PrintableQr href={shopUrl(id)} name={d.profile.name} />
              <Pricing shop={id} current={d.plan.code} refresh={r.refresh} />
              <Team d={d} refresh={r.refresh} />
            </>
          )}
          <section className="panel">
            <h3>Active usage</h3>
            <p>
              {d.usage.tokens} / {d.plan.token_limit} queue tokens ·{" "}
              {d.usage.orders} / {d.plan.order_limit} service orders
            </p>
          </section>
          {d.role !== "operator" &&
            (d.plan.analytics_days ? (
              <Analytics id={id} max={d.plan.analytics_days} />
            ) : (
              <p>
                Business analytics are available on the Pro and Business plans.
              </p>
            ))}
        </>
      )}
    </div>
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
        Test billing · Plan changes update workspace allowances. No payment is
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
              {p.seats} staff seats ·{" "}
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
                    "Test plan updated.",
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
function Analytics({ id, max }: { id: string; max: number }) {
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
              ["Orders received", d.orders],
              ["Orders completed", d.completed],
              ["Overdue orders", d.overdue],
              ["Average completion (hours)", d.order_hours],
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
          {[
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
