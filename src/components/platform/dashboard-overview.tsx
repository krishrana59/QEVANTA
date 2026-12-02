"use client";
import { useCallback, type ReactNode } from "react";
import Link from "next/link";
import { Plus } from "lucide-react";
import { orderList } from "@/lib/orders/api";
import { initialOrderFilters, promiseLabel } from "@/lib/orders/model";
import { estimateWaits } from "@/lib/queue/estimate";
import type { Snapshot } from "@/lib/queue/model";
import { useResource, useShop } from "../live/use-queue";
import { LoadProblem, useQueueClock, waitLabel } from "../live/queue-ui";
import { dashboardUrl } from "./dashboard-modules";

function Metrics({ items }: { items: [string, ReactNode, string?][] }) {
  return (
    <dl className="business-metrics">
      {items.map(([label, value, detail]) => (
        <div key={label} className="business-card">
          <dt>{label}</dt>
          <dd>{value}</dd>
          {detail && <dd className="business-metric-detail">{detail}</dd>}
        </div>
      ))}
    </dl>
  );
}

export function NewOrderLink({ shop }: { shop: string }) {
  return (
    <Link className="button primary" href={dashboardUrl(shop, "new")}>
      <Plus size={17} aria-hidden /> New Order
    </Link>
  );
}

export function OrderOverview({ shop, createOrders }: { shop: string; createOrders: boolean }) {
  const load = useCallback(() => orderList(shop, initialOrderFilters), [shop]);
  const result = useResource("order-overview/" + shop, null, load, false);
  const data = result.data;
  const ordersUrl = dashboardUrl(shop, "orders");
  if (result.error) return <LoadProblem message={result.error} retry={result.refresh} />;
  if (!data) return <p role="status">Loading orders...</p>;
  const upcoming = data.orders
    .filter(order => order.kind === "working" && !order.overdue)
    .sort((a, b) => a.promised_date.localeCompare(b.promised_date) ||
      (a.promised_time ?? "24:00").localeCompare(b.promised_time ?? "24:00"))
    .slice(0, 5);
  return (
    <>
      <Metrics items={[
        ["Pending orders", data.counts.pending], ["Completed", data.counts.completed],
        ["Ready for delivery", data.counts.ready], ["Overdue", data.counts.overdue],
      ]} />
      <section className="business-card business-records">
        <div className="business-card-heading">
          <h2>Recent orders</h2>
          {createOrders && <NewOrderLink shop={shop} />}
        </div>
        {data.orders.length ? (
          <>
            <ul>
              {data.orders.slice(0, 5).map(order => (
                <li key={order.id}>
                  <strong>SO-{order.order_no}</strong>
                  <div><b>{order.customer_name}</b><p className="business-record-detail">{order.description}</p></div>
                  <Link className="business-record-link" href={ordersUrl + "&order=" + order.id}
                    aria-label={"View order SO-" + order.order_no}>View</Link>
                </li>
              ))}
            </ul>
            <Link className="text-link" href={ordersUrl}>View all orders</Link>
          </>
        ) : <p>No orders yet.</p>}
      </section>
      {data.orders.length > 0 && (
        <section className="business-card business-records">
          <h2>Upcoming deliveries</h2>
          <p className="business-record-detail">From the 25 most recent orders</p>
          {upcoming.length ? (
            <ul>
              {upcoming.map(order => (
                <li key={order.id}>
                  <strong>SO-{order.order_no}</strong>
                  <div><b>{order.customer_name}</b><p className="business-record-detail">
                    {promiseLabel(order.promised_date, order.promised_time, order.timezone)}
                  </p></div>
                  <Link className="business-record-link" href={ordersUrl + "&order=" + order.id}
                    aria-label={"View delivery for order SO-" + order.order_no}>View</Link>
                </li>
              ))}
            </ul>
          ) : <p>No upcoming deliveries in the recent orders.</p>}
        </section>
      )}
    </>
  );
}

export function QueueOverview({ shop }: { shop: string }) {
  const result = useShop(shop);
  if (result.error) return <LoadProblem message={result.error} retry={result.refresh} />;
  if (!result.data) return <p role="status">Loading queue...</p>;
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
      <Metrics items={[
        ["Waiting customers", waiting],
        ["Queue status", <span key="state" className="business-queue-state">{state}</span>],
        ["Completed tokens", completed, history_count > history.length ? "In the latest 25 history records" : undefined],
        ["Estimated wait", within_hours ? waitLabel(wait) : "Estimate on hold", "For a new arrival"],
      ]} />
      <section className="business-card business-records">
        <div className="business-card-heading">
          <h2>Current service</h2>
          <Link className="button primary" href={dashboardUrl(shop, "queue")}>Open live queue</Link>
        </div>
        {active.length ? <QueueRows tokens={active} /> : <p>No customers are currently called or in service.</p>}
      </section>
      <section className="business-card business-records">
        <h2>Recent queue activity</h2>
        {history.length ? (
          <>
            <QueueRows tokens={history.slice(0, 5)} />
            <Link className="text-link" href={dashboardUrl(shop, "history")}>View token history</Link>
          </>
        ) : <p>No completed, skipped or cancelled tokens yet.</p>}
      </section>
    </>
  );
}

function QueueRows({ tokens }: { tokens: Snapshot["tokens"] }) {
  return <ul>{tokens.map(token => (
    <li key={token.id}>
      <strong>#{token.number}</strong>
      <div>
        <b>{token.service_name}</b>
        {token.customer_name && <p className="business-record-detail">{token.customer_name}</p>}
      </div>
      <span className="business-queue-state">{token.status}</span>
    </li>
  ))}</ul>;
}
