"use client";
import { useCallback, useState, type FormEvent } from "react";
import { orderList } from "@/lib/orders/api";
import {
  promiseLabel,
  currency,
  type OrderFilters,
  type OrderBucket,
} from "@/lib/orders/model";
import { useResource } from "../live/use-queue";
import { LoadProblem } from "../live/queue-ui";
import { EmptyState } from "../ui";
import { OrderPayment } from "./payments";
import { OrderDetailPanel } from "./order-detail";
const initial: OrderFilters = {
  search_text: "",
  bucket: "all",
  stage_name: "",
  due_date: null,
  page: 0,
};
export function OrderList({
  shop,
  initialOrder = null,
  ownerPayments = false,
  boutiqueOwner = false,
}: {
  shop: string | null;
  initialOrder?: string | null;
  ownerPayments?: boolean;
  boutiqueOwner?: boolean;
}) {
  const [filters, setFilters] = useState(initial);
  const [selected, setSelected] = useState(initialOrder);
  const [statuses, setStatuses] = useState<string[]>([]);
  const load = useCallback(() => orderList(shop, filters), [shop, filters]);
  const r = useResource(
    "orders/" + (shop ?? "mine") + JSON.stringify(filters),
    null,
    load,
    false,
  );
  function filter(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    setStatuses(r.data?.statuses ?? statuses);
    setFilters({
      page: 0,
      bucket: String(f.get("bucket")) as OrderBucket,
      search_text: String(f.get("search") ?? "").trim(),
      due_date: String(f.get("date") ?? "") || null,
      stage_name: String(f.get("stage") ?? ""),
    });
  }
  if (selected)
    return (
      <div className="stack">
        <button className="button secondary" onClick={() => setSelected(null)}>
          Back to orders
        </button>
        <OrderDetailPanel
          key={selected}
          shop={shop}
          id={selected}
          boutiqueOwner={boutiqueOwner}
          onChange={r.refresh}
        />
        {(!shop || ownerPayments) && (
          <OrderPayment
            key={"payment-" + selected}
            ticket={selected}
            owner={Boolean(shop)}
          />
        )}
      </div>
    );
  return (
    <section className="stack">
      {shop && r.data && (
        <div className="order-metrics">
          {Object.entries(r.data.counts).map(([label, count]) => (
            <div className="metric" key={label}>
              <span>{label}</span>
              <strong>{count}</strong>
            </div>
          ))}
        </div>
      )}
      <form onSubmit={filter} className="panel form-panel order-filters">
        <label>
          {shop ? "Search ID, customer name or phone" : "Search order ID"}
          <input
            type="search"
            name="search"
            defaultValue={filters.search_text}
            placeholder="SO-…"
            maxLength={120}
          />
        </label>
        <label>
          Order group
          <select name="bucket" defaultValue={filters.bucket}>
            {["all", "pending", "ready", "completed", "overdue"].map((k) => (
              <option key={k} value={k}>
                {k[0].toUpperCase() + k.slice(1)}
              </option>
            ))}
          </select>
        </label>
        <label>
          Workflow status
          <select name="stage" defaultValue={filters.stage_name}>
            <option value="">All stages</option>
            {(r.data?.statuses ?? statuses).map((s) => (
              <option key={s}>{s}</option>
            ))}
          </select>
        </label>
        <label>
          Expected date
          <input
            type="date"
            name="date"
            defaultValue={filters.due_date ?? ""}
          />
        </label>
        <button className="button secondary">Apply filters</button>
      </form>
      {r.error ? (
        <LoadProblem message={r.error} retry={r.refresh} />
      ) : !r.data ? (
        <p role="status">Loading service orders…</p>
      ) : !r.data.total ? (
        <EmptyState title="No matching orders">
          <p>
            {shop
              ? "Create an order or change the filters."
              : "Orders recorded for your verified number appear here."}
          </p>
        </EmptyState>
      ) : (
        <>
          <p className="meta">{r.data.total} matching orders</p>
          {r.data.orders.map((o) => (
            <article className="activity-card" key={o.id}>
              <div className="row between">
                <strong className="token">SO-{o.order_no}</strong>
                <span className="status">{o.status}</span>
              </div>
              <h3>{shop ? o.customer_name : o.business_name}</h3>
              <p>{o.description}</p>
              <p className="meta">
                {o.overdue && (
                  <strong className="overdue-label">Overdue · </strong>
                )}
                {promiseLabel(o.promised_date, o.promised_time, o.timezone)}
              </p>
              <div className="row between">
                <span>Balance · {currency(o.balance_paise)}</span>
                <button
                  className="button secondary"
                  onClick={() => setSelected(o.id)}
                >
                  {shop ? "Manage order" : "Track order"}
                </button>
              </div>
            </article>
          ))}
          <div className="inline-actions">
            {filters.page > 0 && (
              <button
                className="button secondary"
                onClick={() =>
                  setFilters({ ...filters, page: filters.page - 1 })
                }
              >
                Previous
              </button>
            )}
            {(filters.page + 1) * 25 < r.data.total && (
              <button
                className="button secondary"
                onClick={() =>
                  setFilters({ ...filters, page: filters.page + 1 })
                }
              >
                Next page
              </button>
            )}
          </div>
        </>
      )}
    </section>
  );
}
