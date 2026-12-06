"use client";
import { useCallback, useState, type FormEvent } from "react";
import { orderList } from "@/lib/orders/api";
import {
  promiseLabel,
  initialOrderFilters,
  currency,
  orderBuckets,
  orderSorts,
  type OrderBucket,
  type OrderSort,
} from "@/lib/orders/model";
import { useResource } from "../live/use-queue";
import { LoadProblem } from "../live/queue-ui";
import { EmptyState } from "../ui";
import { OrderPayment } from "./payments";
import { OrderDetailPanel } from "./order-detail";
import { ArrowLeft, ArrowRight, Filter, Search } from "lucide-react";
import { OwnerOrderTable } from "./owner-order-table";
import { OwnerEmpty, OwnerLoading } from "../platform/owner-ui";
import { OrderMeasurementSnapshot } from "../platform/customer-measurements";
export function OrderList({
  shop,
  initialOrder = null,
  onBackToOrders,
  ownerPayments = false,
  boutiqueOwner = false,
  activeBucket = "all",
  onBucketChange,
}: {
  shop: string | null;
  initialOrder?: string | null;
  onBackToOrders?: () => void;
  ownerPayments?: boolean;
  boutiqueOwner?: boolean;
  activeBucket?: OrderBucket;
  onBucketChange?: (bucket: OrderBucket) => void;
}) {
  const [filters, setFilters] = useState(initialOrderFilters);
  const [selected, setSelected] = useState(initialOrder);
  const [statuses, setStatuses] = useState<string[]>([]);
  const [sort, setSort] = useState<OrderSort>("newest");
  const [formVersion, setFormVersion] = useState(0);
  const bucket = shop ? activeBucket : filters.bucket;
  const load = useCallback(() => orderList(shop, { ...filters, bucket }, sort), [shop, filters, bucket, sort]);
  const r = useResource(
    "orders/" + (shop ?? "mine") + JSON.stringify([filters, bucket, sort]),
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
      bucket: shop ? "all" : String(f.get("bucket")) as OrderBucket,
      search_text: String(f.get("search") ?? "").trim(),
      due_date: String(f.get("date") ?? "") || null,
      stage_name: String(f.get("stage") ?? ""),
    });
  }
  function clearFilters() {
    setFilters(initialOrderFilters);
    setSort("newest");
    setFormVersion(version => version + 1);
    onBucketChange?.("all");
  }
  if (selected)
    return (
      <div className="stack">
        <button className="button secondary" onClick={() => onBackToOrders ? onBackToOrders() : setSelected(null)}>
          {shop && <ArrowLeft size={16} aria-hidden />} Back to orders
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
        {shop && boutiqueOwner && <OrderMeasurementSnapshot shop={shop} order={selected} />}
      </div>
    );
  const searchField = <input type="search" name="search" defaultValue={filters.search_text}
    placeholder={shop ? "Order ID, name or phone" : "SO-…"} maxLength={120} />;
  const total = r.data?.total ?? 0;
  const pages = Math.max(1, Math.ceil(total / 25));
  return (
    <section className="stack">
      {shop && <div className="owner-order-quick-filters" role="group" aria-label="Quick order filters">
        {orderBuckets.map(value => (
          <button key={value} type="button" aria-pressed={bucket === value}
            onClick={() => {
              setFilters(current => ({ ...current, page: 0 }));
              onBucketChange?.(value);
            }}>
            {value === "all" ? "All orders" : value[0].toUpperCase() + value.slice(1)}
          </button>
        ))}
      </div>}
      <form key={formVersion} onSubmit={filter} className={shop ? "panel form-panel order-filters owner-order-filters" : "panel form-panel order-filters"}>
        <label>
          {shop ? "Search ID, customer name or phone" : "Search order ID"}
          {shop ? <span className="owner-search"><Search size={17} aria-hidden />{searchField}</span> : searchField}
        </label>
        {!shop && <label>
          Order group
          <select name="bucket" defaultValue={filters.bucket}>
            {orderBuckets.map((k) => (
              <option key={k} value={k}>
                {k[0].toUpperCase() + k.slice(1)}
              </option>
            ))}
          </select>
        </label>}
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
        <div className={shop ? "owner-filter-actions" : undefined}>
          <button className="button secondary">{shop && <Filter size={16} aria-hidden />} Apply filters</button>
          {shop && <button type="button" className="owner-inline-link" onClick={clearFilters}>Clear filters</button>}
        </div>
      </form>
      {r.error ? (
        <LoadProblem message={r.error} retry={r.refresh} />
      ) : !r.data ? (
        shop ? <OwnerLoading label="Loading service orders…" /> : <p role="status">Loading service orders…</p>
      ) : !r.data.total ? (
        shop ? <section className="panel"><h2>No matching orders</h2><OwnerEmpty>Create an order or change the filters.</OwnerEmpty></section> : <EmptyState title="No matching orders">
          <p>
            Orders recorded for your verified number appear here.
          </p>
        </EmptyState>
      ) : (
        <>
          {shop ? (
            <section className="panel owner-table-card">
              <div className="owner-section-heading">
                <div><h2>Service orders</h2><p className="meta">{r.data.total} matching orders</p></div>
                <label className="owner-sort">Sort matching orders
                  <select value={sort} onChange={e => {
                    setSort(e.target.value as OrderSort);
                    setFilters(current => ({ ...current, page: 0 }));
                  }}>
                    {orderSorts.map((value, index) => (
                      <option key={value} value={value}>{["Newest first", "Earliest delivery", "Customer name"][index]}</option>
                    ))}
                  </select>
                </label>
              </div>
              {r.data.orders.length ? <OwnerOrderTable orders={r.data.orders} action={order => (
                <button className="owner-inline-link" onClick={() => setSelected(order.id)}>
                  Manage order <ArrowRight size={15} aria-hidden />
                </button>
              )} /> : <OwnerEmpty>This page no longer contains orders.</OwnerEmpty>}
              <nav className="owner-pagination" aria-label="Order pages">
                <p aria-live="polite">Page {filters.page + 1} of {pages}{r.data.orders.length > 0 &&
                  ` · Orders ${filters.page * 25 + 1}–${filters.page * 25 + r.data.orders.length} of ${total}`}</p>
                <div className="inline-actions">
                  <button type="button" className="button secondary" disabled={filters.page === 0}
                    onClick={() => setFilters({ ...filters, page: Math.min(filters.page - 1, pages - 1) })}>
                    <ArrowLeft size={15} aria-hidden /> Previous
                  </button>
                  <button type="button" className="button secondary" disabled={filters.page + 1 >= pages}
                    onClick={() => setFilters({ ...filters, page: filters.page + 1 })}>
                    Next page <ArrowRight size={15} aria-hidden />
                  </button>
                </div>
              </nav>
            </section>
          ) : <><p className="meta">{r.data.total} matching orders</p>
          {r.data.orders.map((o) => (
            <article className="activity-card" key={o.id}>
              <div className="row between">
                <strong className="token">SO-{o.order_no}</strong>
                <span className="status">{o.status}</span>
              </div>
              <h3>{o.business_name}</h3>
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
                  Track order
                </button>
              </div>
            </article>
          ))}</>}
          {!shop && <div className="inline-actions">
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
          </div>}
        </>
      )}
    </section>
  );
}
