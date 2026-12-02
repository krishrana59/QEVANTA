"use client";
import { useState, type FormEvent } from "react";
import { command } from "@/lib/supabase/client";
import {
  consentSources,
  orderCategories,
  toPaise,
  currency,
  type OrderWorkspace,
  type OrderCategory,
  type CreateOrder,
} from "@/lib/orders/model";
import { ResultMessage, useOrderAction } from "./use-order-action";
export function OrderCategorySelect({
  value,
  onChange,
}: {
  value: OrderCategory;
  onChange: (category: OrderCategory) => void;
}) {
  return (
    <label>
      Service category
      <select
        value={value}
        onChange={(e) => onChange(e.target.value as OrderCategory)}
      >
        {orderCategories.map((c) => (
          <option key={c}>{c}</option>
        ))}
      </select>
    </label>
  );
}
export function CreateOrderForm({
  workspace,
  onCreated,
}: {
  workspace: OrderWorkspace;
  onCreated: (id: string) => void;
}) {
  const a = useOrderAction();
  const [category, setCategory] = useState(workspace.category);
  const [estimate, setEstimate] = useState(""),
    [advance, setAdvance] = useState("0");
  const [items, setItems] = useState<
    { id: string; label: string; detail: string }[]
  >([]);
  const [consentSource, setConsentSource] = useState("");
  let balance: string = "—";
  try {
    const value = toPaise(estimate) - toPaise(advance);
    if (value >= 0) balance = currency(value);
  } catch {
    /* Incomplete monetary input. */
  }
  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const field = (k: string) => String(f.get(k) ?? "").trim();
    let payload: CreateOrder;
    try {
      const source = consentSources.find(value => value === field("whatsapp_consent_source"));
      payload = {
        ...(source ? { whatsapp_consent_source: source } : {}),
        ...(source && field("consented_at") ? { whatsapp_consented_at: new Date(field("consented_at")).toISOString() } : {}),
        name: field("name"),
        phone: field("phone"),
        category,
        description: field("description"),
        date: field("date"),
        time: field("time") || null,
        estimate: toPaise(estimate),
        advance: toPaise(advance),
        internal_note: field("internal"),
        customer_note: field("customer"),
        items: items.map((i) => ({
          label: i.label.trim(),
          detail: i.detail.trim(),
        })),
      };
      if (payload.advance > payload.estimate)
        throw new Error("Advance payment exceeds the estimate.");
    } catch (e) {
      a.setError(
        e instanceof Error ? e.message : "Check the price and advance.",
      );
      return;
    }
    void a.run(
      payload,
      async (key) => {
        const id = await command("create_service_order", {
          shop: workspace.business_id,
          request_key: key,
          details: payload,
        });
        if (typeof id !== "string")
          throw new Error("Creation unconfirmed. Retry this order.");
        onCreated(id);
      },
      "Order created.",
    );
  }
  return (
    <form onSubmit={submit} className="panel form-panel order-form">
      <h2>New service order</h2>
      <div className="form-pair">
        <label>
          Customer name
          <input name="name" required maxLength={100} />
        </label>
        <label>
          Customer phone with country code
          <input
            type="tel"
            name="phone"
            onChange={() => setConsentSource("")}
            autoComplete="off"
            placeholder="+919876543210"
            pattern={"\\+[1-9][0-9]{6,14}"}
            required
          />
        </label>
      </div>
      <OrderCategorySelect value={category} onChange={setCategory} />
      {workspace.manager && workspace.category === "Boutique & Tailoring" && category === "Boutique & Tailoring" && (
        <fieldset>
          <label>
            WhatsApp consent for this order
            <select name="whatsapp_consent_source" value={consentSource} onChange={e => setConsentSource(e.target.value)}>
              <option value="">No consent recorded</option>
              {consentSources.map(source => <option key={source}>{source}</option>)}
            </select>
          </label>
          <small>Select a source only if the customer explicitly agreed to WhatsApp updates for this order at the number above.</small>
          {consentSource && <label>Time of consent (optional, your local time)
            <input type="datetime-local" name="consented_at" />
            <small>Leave blank if consent was given now.</small>
          </label>}
        </fieldset>
      )}
      <label>
        Service description
        <textarea name="description" required maxLength={2000} rows={3} />
      </label>
      <div className="form-pair">
        <label>
          Delivery date
          <input type="date" name="date" required />
        </label>
        <label>
          Delivery time (optional)
          <input type="time" name="time" />
        </label>
      </div>
      <small>
        Business timezone · {workspace.timezone}. A date without a time means
        end of day.
      </small>
      <div className="form-pair">
        <label>
          Estimated price (₹)
          <input
            inputMode="decimal"
            required
            value={estimate}
            onChange={(e) => setEstimate(e.target.value)}
          />
        </label>
        <label>
          Advance payment (₹)
          <input
            inputMode="decimal"
            required
            value={advance}
            onChange={(e) => setAdvance(e.target.value)}
          />
        </label>
      </div>
      <strong>Remaining balance · {balance}</strong>
      <fieldset>
        <legend>Item details</legend>
        {items.map((item) => (
          <div className="order-item-row" key={item.id}>
            <label>
              Item type
              <input
                required
                maxLength={80}
                placeholder="Garment, bike model, appliance…"
                value={item.label}
                onChange={(e) =>
                  setItems(
                    items.map((i) =>
                      i.id === item.id ? { ...i, label: e.target.value } : i,
                    ),
                  )
                }
              />
            </label>
            <label>
              Details
              <input
                required
                maxLength={500}
                value={item.detail}
                onChange={(e) =>
                  setItems(
                    items.map((i) =>
                      i.id === item.id ? { ...i, detail: e.target.value } : i,
                    ),
                  )
                }
              />
            </label>
            <button
              type="button"
              className="plain"
              onClick={() => setItems(items.filter((i) => i.id !== item.id))}
            >
              Remove item
            </button>
          </div>
        ))}
        <button
          type="button"
          className="button secondary"
          disabled={items.length >= 30}
          onClick={() =>
            setItems([
              ...items,
              { id: crypto.randomUUID(), label: "", detail: "" },
            ])
          }
        >
          Add item detail
        </button>
      </fieldset>
      <label>
        Private internal note (optional)
        <textarea name="internal" maxLength={2000} rows={2} />
      </label>
      <label>
        Customer-visible note (optional)
        <textarea name="customer" maxLength={2000} rows={2} />
      </label>
      <button className="button primary" disabled={a.busy}>
        {a.busy ? "Creating…" : "Create order"}
      </button>
      <ResultMessage {...a} />
    </form>
  );
}
