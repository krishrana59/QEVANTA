"use client";
import { useState, type FormEvent } from "react";
import { command } from "@/lib/supabase/client";
import {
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
  const [whatsappConsent, setWhatsappConsent] = useState(false);
  const canRecordConsent = workspace.manager && workspace.category === "Boutique & Tailoring" && category === "Boutique & Tailoring";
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
      payload = {
        ...(canRecordConsent && whatsappConsent ? { whatsapp_consent: true } : {}),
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
    <form onSubmit={submit} className="owner-new-order">
      <section className="panel form-panel">
        <h2>Customer details</h2>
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
              onChange={() => setWhatsappConsent(false)}
              autoComplete="off"
              placeholder="+919876543210"
              pattern={"\\+[1-9][0-9]{6,14}"}
              required
            />
          </label>
        </div>
        {canRecordConsent && (
          <div className="owner-consent">
            <label className="checkbox">
              <input type="checkbox" checked={whatsappConsent} onChange={e => setWhatsappConsent(e.target.checked)} />
              <span>{workspace.automatic_whatsapp
                ? "Customer agrees to WhatsApp updates for this and future orders"
                : "Customer agrees to WhatsApp updates for this order"}</span>
            </label>
            {workspace.automatic_whatsapp && <small>
              Available for Indian mobile numbers. An existing agreement for future orders still applies until the customer opts out.
            </small>}
          </div>
        )}
      </section>
      <section className="panel form-panel">
        <h2>Service & delivery</h2>
        <OrderCategorySelect value={category} onChange={value => {
          setCategory(value);
          setWhatsappConsent(false);
        }} />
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
      </section>
      <section className="panel form-panel">
        <h2>Price & payment</h2>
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
        <div className="owner-balance"><span>Remaining balance</span><strong>{balance}</strong></div>
      </section>
      <section className="panel form-panel">
        <h2>Items & notes</h2>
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
      </section>
      <div className="owner-form-footer">
        <ResultMessage {...a} />
        <button className="button primary" disabled={a.busy}>
          {a.busy ? "Creating…" : "Create order"}
        </button>
      </div>
    </form>
  );
}
