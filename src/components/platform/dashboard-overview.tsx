"use client";
import Link from "next/link";
import { useCallback } from "react";
import { ArrowRight, CalendarClock, CircleCheck, ClipboardList, Clock3, ListOrdered, PackageCheck, Plus, Timer, UsersRound } from "lucide-react";
import { orderOverview } from "@/lib/orders/api";
import { promiseLabel } from "@/lib/orders/model";
import { estimateWaits } from "@/lib/queue/estimate";
import type { Snapshot } from "@/lib/queue/model";
import { useResource, useShop } from "../live/use-queue";
import { LoadProblem, useQueueClock, waitLabel } from "../live/queue-ui";
import { dashboardUrl } from "./dashboard-modules";
import { OwnerEmpty, OwnerLoading, OwnerMetrics, OwnerStatus } from "./owner-ui";
import { OwnerOrderTable } from "../orders/owner-order-table";
import { WhatsAppSummary } from "../notifications";
import { OwnerTrend, orderTrendSeries } from "./owner-trend";

export function NewOrderLink({ shop }: { shop: string }) {
  return (
    <Link className="button primary" href={dashboardUrl(shop, "new")}>
      <Plus size={18} aria-hidden /> New Order
    </Link>
  );
}

export function OrderOverview({ shop, showNotifications }: { shop: string; showNotifications: boolean }) {
  const load = useCallback(() => orderOverview(shop), [shop]);
  const result = useResource("order-overview/" + shop, null, load, false);
  const data = result.data;
  const ordersUrl = dashboardUrl(shop, "orders");
  if (result.error) return <LoadProblem message={result.error} retry={result.refresh} />;
  if (!data) return <OwnerLoading label="Loading orders…" />;
  const observedAt = new Date(data.observed_at);
  const shopDate = (timezone: string) => new Intl.DateTimeFormat("sv-SE", { timeZone: timezone }).format(observedAt);
  const upcoming = data.upcoming;
  return (
    <>
      <OwnerMetrics items={[
        { label: "Pending orders", value: data.counts.pending, icon: ClipboardList, tone: "yellow", href: ordersUrl + "&bucket=pending" },
        { label: "Completed orders", value: data.counts.completed, icon: CircleCheck, tone: "green", href: ordersUrl + "&bucket=completed" },
        { label: "Ready for delivery", value: data.counts.ready, icon: PackageCheck, tone: "blue", href: ordersUrl + "&bucket=ready" },
        { label: "Overdue orders", value: data.counts.overdue, icon: Clock3, tone: "red", href: ordersUrl + "&bucket=overdue" },
      ]} />
      <div className="owner-overview-grid">
        <div className="stack">
        <section className="panel owner-table-card">
          <div className="owner-section-heading">
            <h2>Recent orders</h2>
            <Link className="owner-inline-link" href={ordersUrl}>View all orders <ArrowRight size={15} aria-hidden /></Link>
          </div>
          {data.recent.length ? (
            <OwnerOrderTable compact orders={data.recent} action={order => (
              <Link className="owner-inline-link" href={ordersUrl + "&order=" + order.id}
                aria-label={"View order SO-" + order.order_no}>View <ArrowRight size={15} aria-hidden /></Link>
            )} />
          ) : <OwnerEmpty>New orders will appear here.</OwnerEmpty>}
        </section>
        {data.activity && <OwnerTrend title="Order activity" description={`Last ${data.activity.length} days`}
          data={data.activity} series={orderTrendSeries} compact />}
        </div>
        <div className="stack owner-overview-aside">
          <section className="panel">
            <div className="owner-section-heading"><h2>Upcoming deliveries</h2><CalendarClock size={19} aria-hidden /></div>
            <p className="owner-muted">Next five due across all open orders</p>
            {upcoming.length ? (
              <ul className="owner-deliveries">
                {upcoming.map(order => {
                  return <li key={order.id}>
                    <div><Link className="owner-inline-link" href={ordersUrl + "&order=" + order.id}>
                      SO-{order.order_no} · {order.customer_name}
                    </Link><small>{promiseLabel(order.promised_date, order.promised_time, order.timezone).split(" (")[0]}</small></div>
                    {order.promised_date === shopDate(order.timezone) ? <OwnerStatus tone="yellow">Today</OwnerStatus>
                      : order.kind === "ready" ? <OwnerStatus tone="green">Ready</OwnerStatus> : null}
                  </li>;
                })}
              </ul>
            ) : <OwnerEmpty>No upcoming deliveries.</OwnerEmpty>}
          </section>
          {showNotifications && <WhatsAppSummary shop={shop} />}
        </div>
      </div>
    </>
  );
}

export function QueueOverview({ shop }: { shop: string }) {
  const result = useShop(shop);
  if (result.error) return <LoadProblem message={result.error} retry={result.refresh} />;
  if (!result.data) return <OwnerLoading label="Loading queue…" />;
  if (!result.data.owner) return <p role="alert">Queue access is unavailable.</p>;
  return <QueueOverviewData snapshot={result.data} received={result.received} />;
}

function QueueOverviewData({ snapshot, received }: { snapshot: Snapshot; received: number }) {
  const now = useQueueClock(snapshot, received);
  const { history, history_count, tokens, queue, workload, within_hours } = snapshot;
  const active = tokens.filter(token => token.status === "called" || token.status === "serving");
  const waiting = tokens.filter(token => token.status === "waiting").length;
  const completed = history.filter(token => token.status === "completed").length;
  const state = queue.state === "open" && !within_hours ? "Outside hours" : queue.state;
  const wait = estimateWaits(workload, queue.providers, queue.state, now).newVisitMinutes;
  const shop = snapshot.business.id;
  return (
    <>
      <OwnerMetrics items={[
        { label: "Waiting customers", value: waiting, icon: UsersRound, tone: "yellow" },
        { label: "Queue status", value: <span className="business-queue-state">{state}</span>, icon: ListOrdered, tone: "blue" },
        { label: "Completed tokens", value: completed, icon: CircleCheck, tone: "green",
          note: history_count > history.length ? "Among the 25 latest tokens" : undefined },
        { label: "Estimated wait", value: within_hours ? waitLabel(wait) : "On hold", icon: Timer, note: "For a new arrival" },
      ]} />
      <div className="owner-overview-grid">
        <section className="panel">
          <div className="owner-section-heading">
            <h2>Current service</h2>
            <Link className="button primary" href={dashboardUrl(shop, "queue")}>Open live queue</Link>
          </div>
          {active.length ? <QueueRows tokens={active} /> : <OwnerEmpty>No customers are currently called or in service.</OwnerEmpty>}
        </section>
        <section className="panel">
          <div className="owner-section-heading">
            <h2>Recent queue activity</h2>
            <Link className="owner-inline-link" href={dashboardUrl(shop, "history")}>View history <ArrowRight size={15} aria-hidden /></Link>
          </div>
          {history.length ? <QueueRows tokens={history.slice(0, 5)} /> : <OwnerEmpty>No completed, skipped or cancelled tokens yet.</OwnerEmpty>}
        </section>
      </div>
    </>
  );
}

function QueueRows({ tokens }: { tokens: Snapshot["tokens"] }) {
  return <ul className="owner-deliveries">{tokens.map(token => (
    <li key={token.id}>
      <div><strong>#{token.number} · {token.service_name}</strong>
        {token.customer_name && <small>{token.customer_name}</small>}
      </div>
      <OwnerStatus tone={token.status === "completed" ? "green" : "blue"}>
        <span className="business-queue-state">{token.status}</span>
      </OwnerStatus>
    </li>
  ))}</ul>;
}
