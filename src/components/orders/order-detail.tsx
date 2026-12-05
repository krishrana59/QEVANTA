"use client";
import { useCallback, useState, type FormEvent } from "react";
import { orderDetail } from "@/lib/orders/api";
import {
  currency,
  promiseLabel,
  timestamp,
  type OrderChange,
  type OrderDetail,
} from "@/lib/orders/model";
import { command } from "@/lib/supabase/client";
import { useResource } from "../live/use-queue";
import { LoadProblem } from "../live/queue-ui";
import { ResultMessage, useOrderAction } from "./use-order-action";
import { OrderStatus } from "./owner-order-table";
import { OwnerLoading } from "../platform/owner-ui";
export function OrderDetailPanel({
  id,
  shop,
  onChange,
  boutiqueOwner,
}: {
  id: string;
  shop: string | null;
  onChange: () => void;
  boutiqueOwner: boolean;
}) {
  const load = useCallback(() => orderDetail(shop, id), [shop, id]);
  const r = useResource(
    "order/" + (shop ?? "mine") + "/" + id,
    null,
    load,
    false,
  );
  if (r.error) return <LoadProblem message={r.error} retry={r.refresh} />;
  if (!r.data) return shop ? <OwnerLoading label="Loading order details…" /> : <p role="status">Loading order details…</p>;
  return (
    <Details
      detail={r.data}
      boutiqueOwner={boutiqueOwner}
      shop={shop}
      refresh={() => {
        r.refresh();
        onChange();
      }}
    />
  );
}
function Details({
  detail: d,
  boutiqueOwner,
  shop,
  refresh,
}: {
  detail: OrderDetail;
  boutiqueOwner: boolean;
  shop: string | null;
  refresh: () => void;
}) {
  const a = useOrderAction();
  const [delaying, setDelaying] = useState(false);
  function change(update: OrderChange, notice: string, afterSave?: () => void) {
    if (!shop) return;
    const input = {
      shop,
      order_id: d.id,
      expected_revision: d.revision,
      ...update,
    };
    void a.run(
      input,
      async (key) => {
        try {
          await command("change_service_order", { ...input, request_key: key });
          afterSave?.();
        } finally {
          refresh();
        }
      },
      notice,
    );
  }
  function promise(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const date = String(f.get("date") ?? "");
    const time = String(f.get("time") ?? "") || null;
    if (delaying) {
      change({ action: "delay", details: { date, time, reason: String(f.get("reason") ?? "").trim() } },
        "Delay confirmed. Delivery estimate updated.", () => setDelaying(false));
    } else {
      change({ action: "promise", details: { date, time } }, "Expected completion updated.");
    }
  }
  function note(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const f = new FormData(form);
    const visibility =
      f.get("visibility") === "customer" ? "customer" : "internal";
    const body = String(f.get("body")).trim();
    if (!shop || !body) return;
    change(
      { action: "note", details: { visibility, body } },
      "Note added.",
      () => form.reset(),
    );
  }
  const next = d.steps.find((s) => s.position === d.stage + 1);
  return (
    <section className={shop ? "order-details owner-order-detail" : "order-details stack"}>
      <div className="panel">
        <span className="eyebrow">
          SO-{d.order_no} · {d.category}
        </span>
        <h2>{shop ? d.customer_name : d.business_name}</h2>
        <p>{d.description}</p>
        <div className="inline-actions">
          {shop ? <OrderStatus order={d} /> : <>
            <span className="status">{d.status}</span>
            {d.overdue && <strong className="overdue-label">Overdue</strong>}
          </>}
        </div>
        <dl className="review">
          {[
            ["Customer", d.customer_name + (d.phone ? " · " + d.phone : "")],
            ["Created", timestamp(d.created_at, d.timezone)],
            [
              "Expected completion",
              promiseLabel(d.promised_date, d.promised_time, d.timezone),
            ],
            [
              "Actual completion",
              d.completed_at
                ? timestamp(d.completed_at, d.timezone)
                : "In progress",
            ],
            ["Estimated price", currency(d.estimate_paise)],
            ["Advance paid", currency(d.advance_paise)],
            ["Balance", currency(d.balance_paise)],
            ["Pickup", d.pickup],
            [
              "Business contact",
              d.contact || "Contact the business at the pickup location.",
            ],
          ].map(([k, v]) => (
            <div key={k}>
              <dt>{k}</dt>
              <dd>{v}</dd>
            </div>
          ))}
          {d.owner_whatsapp_consent && <div>
            <dt>WhatsApp consent at order creation</dt>
            <dd>{d.owner_whatsapp_consent.source} · {timestamp(d.owner_whatsapp_consent.at, d.timezone)}</dd>
          </div>}
        </dl>
        {d.items.map((i, n) => (
          <p key={n}>
            <strong>{i.label}</strong> · {i.detail}
          </p>
        ))}
      </div>
      <section className="panel">
        <h2>Progress timeline</h2>
        <ol className="order-timeline">
          {d.steps.map((s) => (
            <li
              key={s.position}
              aria-current={s.position === d.stage ? "step" : undefined}
            >
              <strong>{s.label}</strong>
              <small>
                {s.at
                  ? timestamp(s.at, d.timezone)
                  : s.position < d.stage
                    ? "Bypassed"
                    : "Upcoming"}
              </small>
            </li>
          ))}
        </ol>
        {shop && next && (
          <div className="inline-actions big-controls">
            <button
              className="button primary"
              disabled={a.busy}
              onClick={() =>
                change({ action: "next", details: {} }, "Order status updated.")
              }
            >
              Mark {next.label}
            </button>
            {d.kind === "working" && next.kind !== "ready" && (
              <button
                className="button secondary"
                disabled={a.busy}
                onClick={() =>
                  change(
                    { action: "ready", details: {} },
                    "Order ready for pickup.",
                  )
                }
              >
                Mark ready for pickup
              </button>
            )}
          </div>
        )}
      </section>
      <section className="panel">
        <h2>Completion estimates</h2>
        {d.promises.map((v, i) => (
          <p className="order-log" key={i}>
            <strong>
              {i ? "Revised" : "Original"} ·{" "}
              {promiseLabel(v.date, v.time, d.timezone)}
            </strong>
            <small>Recorded {timestamp(v.at, d.timezone)}</small>
          </p>
        ))}
        {shop && boutiqueOwner && d.category === "Boutique & Tailoring" && d.kind !== "complete" && !delaying && (
          <button type="button" className="button secondary" disabled={a.busy} onClick={() => setDelaying(true)}>
            Mark as delayed
          </button>
        )}
        {shop && d.kind !== "complete" && (
          <form key={String(delaying) + d.revision} className="form-panel" onSubmit={promise}>
            <div className="form-pair">
              <label>
                {delaying ? "Revised delivery date" : "Revised completion date"}
                <input
                  type="date"
                  name="date"
                  required
                  defaultValue={delaying ? "" : d.promised_date}
                />
              </label>
              <label>
                Optional time
                <input
                  type="time"
                  name="time"
                  defaultValue={delaying ? "" : d.promised_time?.slice(0, 5)}
                />
              </label>
            </div>
            {delaying && <>
              <label>Delay reason (optional, private)
                <textarea name="reason" maxLength={1000} rows={2} />
              </label>
              <p>Confirming updates the estimate and queues a WhatsApp update for eligible customers.</p>
              <button type="button" className="plain" disabled={a.busy} onClick={() => setDelaying(false)}>Cancel</button>
            </>}
            <button className="button secondary" disabled={a.busy}>
              {delaying ? "Confirm delay" : "Save revised estimate"}
            </button>
          </form>
        )}
      </section>
      <section className="panel">
        <h2>Order updates</h2>
        {d.notes.length ? (
          d.notes.map((n, i) => (
            <div className="order-log" key={i}>
              <small>
                {n.visibility === "internal"
                  ? "Private internal note"
                  : "Customer update"}{" "}
                · {timestamp(n.at, d.timezone)}
              </small>
              <p>{n.body}</p>
            </div>
          ))
        ) : (
          <p>No updates yet.</p>
        )}
        {shop && (
          <form className="form-panel" onSubmit={note}>
            <label>
              Note visibility
              <select name="visibility">
                <option value="internal">Private internal note</option>
                <option value="customer">Customer-visible update</option>
              </select>
            </label>
            <label>
              Update text
              <textarea name="body" required maxLength={2000} />
            </label>
            <button className="button secondary" disabled={a.busy}>
              Add note
            </button>
          </form>
        )}
      </section>
      {shop ? <div className="owner-detail-feedback"><ResultMessage {...a} /></div> : <ResultMessage {...a} />}
    </section>
  );
}
