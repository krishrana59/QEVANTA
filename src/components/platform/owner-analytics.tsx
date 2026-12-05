"use client";
import { useState } from "react";
import { CalendarDays, CircleCheck, ClipboardList, Clock3, Timer, UsersRound } from "lucide-react";
import { ownerReports } from "@/lib/platform";
import { LoadProblem } from "../live/queue-ui";
import { usePlatformRead } from "./shared";
import { OwnerEmpty, OwnerLoading, OwnerMetrics } from "./owner-ui";
import { OwnerTrend, orderTrendSeries } from "./owner-trend";

function ActivityChart({ title, rows }: { title: string; rows: [string, number][] }) {
  const max = Math.max(1, ...rows.map(([, value]) => value));
  return <section className="panel owner-chart">
    <h2>{title}</h2>
    {rows.length ? <ul>{rows.map(([label, value]) => (
      <li key={label}>
        <span>{label}</span>
        <progress max={max} value={value} aria-label={label} aria-valuetext={String(value)} />
        <strong>{value}</strong>
      </li>
    ))}</ul> : <OwnerEmpty>No activity in this period.</OwnerEmpty>}
  </section>;
}

export function Analytics({ id, max, queue }: { id: string; max: number; queue: boolean }) {
  const [range, setRange] = useState(7);
  const days = Math.min(max, range);
  const r = usePlatformRead("owner_business_reports", { shop: id, days }, ownerReports);
  const d = r.data;
  const orders = d?.order_activity;
  const messages = d?.notification_trend.reduce((acc, day) => ({
    sent: acc.sent + day.sent, delivered: acc.delivered + day.delivered,
    failed: acc.failed + day.failed, unknown: acc.unknown + day.unknown,
  }), { sent: 0, delivered: 0, failed: 0, unknown: 0 });
  const decided = (messages?.delivered ?? 0) + (messages?.failed ?? 0);
  const hasActivity = Boolean(d?.visits || orders?.received || orders?.completed ||
    messages?.sent || decided || messages?.unknown);
  const pct = (value: number | null) => value === null ? "—" : value + "%";
  const periodChart = (series: Record<string, number>) => Object.entries(series).sort(([a], [b]) => a.localeCompare(b))
    .map(([date, count]): [string, number] => [
      new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "short", timeZone: "UTC" })
        .format(new Date(date + "T12:00:00Z")), count,
    ]);
  return <>
    <section className="panel owner-report-toolbar">
      <div><h2>Business analytics</h2>{d && <p className="owner-muted">Activity recorded in {d.zone}</p>}</div>
      <label>Reporting period
        <select value={days} onChange={event => setRange(Number(event.target.value))}>
          {Array.from(new Set([7, 30, max])).filter(n => n <= max).sort((a, b) => a - b)
            .map(n => <option value={n} key={n}>Last {n} days</option>)}
        </select>
      </label>
    </section>
    {r.error ? <LoadProblem message={r.error} retry={r.refresh} /> : !d ? (
      <OwnerLoading label="Loading analytics…" />
    ) : !hasActivity ? (
      <section className="panel"><OwnerEmpty>No activity in this period. Try a longer reporting period if your plan supports it.</OwnerEmpty></section>
    ) : <>
      <OwnerMetrics items={queue ? [
        { label: "Queue visits", value: d.visits, icon: UsersRound, tone: "blue" },
        { label: "Customers served", value: d.served, icon: CircleCheck, tone: "green" },
        { label: "Average wait", value: d.wait === null ? "—" : d.wait + " min", icon: Clock3, tone: "yellow" },
        { label: "Average service", value: d.duration === null ? "—" : d.duration + " min", icon: Timer },
      ] : [
        { label: "Orders received", value: orders?.received ?? 0, icon: ClipboardList, tone: "blue" },
        { label: "Orders completed", value: orders?.completed ?? 0, icon: CircleCheck, tone: "green" },
        { label: "Overdue from this period", value: orders?.status.overdue ?? 0, icon: CalendarDays, tone: "red" },
        { label: "Average completion", value: orders?.average_hours == null ? "—" : orders.average_hours + " h", icon: Timer },
      ]} />
      <div className="owner-report-grid">
        {queue ? <>
          <ActivityChart title="Daily queue volume" rows={periodChart(d.daily)} />
          <ActivityChart title="Weekly queue volume" rows={periodChart(d.weekly)} />
          <section className="panel owner-report-details">
            <h2>Queue outcomes</h2>
            <dl><div><dt>Abandonment</dt><dd>{pct(d.abandonment)}</dd></div>
              <div><dt>No-shows</dt><dd>{pct(d.no_show)}</dd></div>
              <div><dt>Peak local hour</dt><dd>{d.peak === null ? "—" : String(d.peak).padStart(2, "0") + ":00"}</dd></div></dl>
          </section>
        </> : orders && <>
          <OwnerTrend title="Order activity" description="Orders by the day they were received or completed."
            data={orders.trend} series={orderTrendSeries} />
          <section className="panel owner-chart owner-distribution">
            <h2>Order status distribution</h2>
            <p className="owner-muted">Current status of orders received during this period.</p>
            {orders.received ? <ul>{([
              ["In progress", orders.status.working, "blue"], ["Ready", orders.status.ready, "gold"],
              ["Completed", orders.status.complete, "green"], ["Overdue", orders.status.overdue, "red"],
            ] as const).map(([label, count, tone]) => <li key={label}>
              <span>{label}</span>
              <progress data-tone={tone} max={orders.received} value={count} aria-label={label}
                aria-valuetext={`${count} of ${orders.received} orders`} />
              <strong>{count}</strong>
            </li>)}</ul> : <OwnerEmpty>No orders were received during this period.</OwnerEmpty>}
          </section>
        </>}
        <OwnerTrend title="WhatsApp delivery activity" description="Counts use the date each message was sent, delivered, or failed."
          data={d.notification_trend} series={[
            { label: "Sent", tone: "blue", value: day => day.sent },
            { label: "Delivered", tone: "green", value: day => day.delivered },
            { label: "Failed", tone: "red", value: day => day.failed },
            { label: "Unknown", tone: "gold", value: day => day.unknown },
          ]} />
        <section className="panel owner-report-details">
          <h2>Notification outcomes</h2>
          <p className="owner-muted">Rates use confirmed deliveries and definitive failures.</p>
          <dl>
            <div><dt>Confirmed delivery</dt><dd>{pct(decided ? Math.round(1000 * (messages?.delivered ?? 0) / decided) / 10 : null)}</dd></div>
            <div><dt>Failed delivery</dt><dd>{pct(decided ? Math.round(1000 * (messages?.failed ?? 0) / decided) / 10 : null)}</dd></div>
            <div><dt>Unknown delivery outcomes</dt><dd>{messages?.unknown ?? 0}</dd></div>
          </dl>
        </section>
      </div>
    </>}
  </>;
}
