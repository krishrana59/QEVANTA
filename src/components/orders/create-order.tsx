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
import { crmMatches, formatCrmPhone, normalizeCrmPhone, type CrmContact } from "@/lib/crm";
import { usePlatformRead } from "../platform/shared";
import { OrderMeasurements, type OrderMeasurementChoice } from "../platform/customer-measurements";
import { useCustomerLookupPhone } from "../platform/customer-lookup";
import { LoadProblem } from "../live/queue-ui";

type ChosenCustomer = Pick<CrmContact, "id" | "name" | "phone">;
function RecognizeCustomer({ shop, phone, choose, shared, onShared }: {
  shop: string; phone: string; choose: (customer: ChosenCustomer) => void;
  shared: boolean; onShared: (shared: boolean) => void;
}) {
  const r = usePlatformRead("crm_find_customers", { shop, number: phone }, crmMatches);
  if (r.error) return <LoadProblem message={r.error} retry={r.refresh} />;
  if (!r.data) return <p role="status">Checking saved customers…</p>;
  if (!r.data.length) return <p className="owner-muted">A customer profile will be saved when you create the order.</p>;
  return <div className="owner-consent">
    <strong>{r.data.length > 1 ? "This number matches more than one customer" : "Saved customer found"}</strong>
    <p className="owner-muted">Choose the customer this order is for.</p>
    <ul className="owner-deliveries">{r.data.map(c => <li key={c.id}>
      <span>{c.name}{c.archived ? " · Archived" : ""}</span>
      {!c.archived && <button type="button" className="button secondary" aria-label={"Use customer " + c.name}
        onClick={() => choose(c)}>Use customer</button>}
    </li>)}</ul>
    <label className="checkbox"><input type="checkbox" checked={shared}
      onChange={e => onShared(e.target.checked)} /> This number is shared with a different customer.</label>
  </div>;
}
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
  initialCustomer,
}: {
  workspace: OrderWorkspace;
  onCreated: (id: string) => void;
  initialCustomer?: ChosenCustomer;
}) {
  const a = useOrderAction();
  const [category, setCategory] = useState(workspace.category);
  const [name, setName] = useState(initialCustomer?.name ?? "");
  const [phone, setPhone] = useState(initialCustomer?.phone ?? "");
  const lookup = useCustomerLookupPhone(phone);
  const [selected, setSelected] = useState<ChosenCustomer | null>(initialCustomer ?? null);
  const [shared, setShared] = useState(false);
  const [unlinked, setUnlinked] = useState(false);
  const [measurements, setMeasurements] = useState<OrderMeasurementChoice[]>([]);
  const [editingMeasurement, setEditingMeasurement] = useState(false);
  const [advanceMethod,setAdvanceMethod]=useState<"" | "cash" | "upi">("");
  const [estimate, setEstimate] = useState(""),
    [advance, setAdvance] = useState("0");
  const [items, setItems] = useState<
    { id: string; label: string; detail: string }[]
  >([]);
  const [whatsappConsent, setWhatsappConsent] = useState(false);
  const canRecordConsent = workspace.manager && workspace.category === "Boutique & Tailoring" && category === "Boutique & Tailoring";
  function clearSelection() {
    setSelected(null);setWhatsappConsent(false);setMeasurements([]);setShared(false);setEditingMeasurement(false);
  }
  function choose(customer: ChosenCustomer) {
    clearSelection();setUnlinked(false);setSelected(customer);setName(customer.name);setPhone(customer.phone);
  }
  let balance: string = "—";
  let hasAdvance = false;
  try {
    hasAdvance = toPaise(advance) > 0;
    const value = toPaise(estimate) - toPaise(advance);
    if (value >= 0) balance = currency(value);
  } catch {
    /* Incomplete monetary input. */
  }
  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (editingMeasurement) { a.setError("Save or cancel the measurements before creating the order."); return; }
    const f = new FormData(e.currentTarget);
    const field = (k: string) => String(f.get(k) ?? "").trim();
    let payload: CreateOrder;
    try {
      const number = normalizeCrmPhone(field("phone"));
      if (!number) throw new Error("Enter a valid Indian mobile number or a number with country code.");
      const profileSelection = canRecordConsent && measurements.length ? {
        measurements: measurements.map(choice => "draft" in choice
          ? {draft:choice.draft} : {profile:{id:choice.id,version:choice.version}}),
      } : {};
      if (hasAdvance && !advanceMethod) throw new Error("Choose how the advance was received.");
      payload = {
        ...(hasAdvance && advanceMethod ? {
          advance_method:advanceMethod,
          ...(advanceMethod==="upi" ? {advance_reference:field("advance_reference")} : {}),
        } : {}),
        ...(canRecordConsent && whatsappConsent ? { whatsapp_consent: true } : {}),
        ...(workspace.manager ? { crm: unlinked ? { mode: "unlinked" as const } : selected
          ? { mode: "existing" as const, customer: selected.id, ...profileSelection }
          : { mode: "new" as const, shared_phone: shared, ...profileSelection } } : {}),
        name: field("name"),
        phone: number,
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
            Customer phone with country code
            <input
              type="tel"
              name="phone"
              value={selected ? formatCrmPhone(phone) : phone}
              onChange={e => {setPhone(e.target.value);clearSelection();}}
              autoComplete="off"
              placeholder="+91 98765 43210"
              maxLength={30}
              required
            />
          </label>
          <label>
            Customer name
            <input name="name" required maxLength={100} value={name} onChange={e => {
              setName(e.target.value);
              if (selected) clearSelection();
              else {setWhatsappConsent(false);setMeasurements([]);setEditingMeasurement(false);}
            }} />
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
              Available for Indian mobile numbers. Future consent is reused only for the same linked customer and number.
            </small>}
          </div>
        )}
        {workspace.manager && (selected ? <p className="confirmation" role="status">Linked to {selected.name}</p> : <>
          {!unlinked && lookup && <RecognizeCustomer key={lookup} shop={workspace.business_id} phone={lookup}
            choose={choose} shared={shared} onShared={setShared} />}
          <label className="checkbox"><input type="checkbox" checked={unlinked}
            onChange={e => {setUnlinked(e.target.checked);setWhatsappConsent(false);setMeasurements([]);setEditingMeasurement(false);}} /> Save this order without a customer profile</label>
        </>)}
      </section>
      <section className="panel form-panel">
        <h2>Service & delivery</h2>
        <OrderCategorySelect value={category} onChange={value => {
          setCategory(value);
          setWhatsappConsent(false);
          setMeasurements([]);
          setEditingMeasurement(false);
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
        {hasAdvance && <div className="form-pair">
          <label>Advance payment method<select required value={advanceMethod} onChange={e=>setAdvanceMethod(e.target.value as "" | "cash" | "upi")}>
            <option value="">Choose a method</option><option value="cash">Cash</option><option value="upi">UPI</option>
          </select></label>
          {advanceMethod==="upi" && <label>Advance UPI bank reference<input name="advance_reference" required maxLength={80} /></label>}
        </div>}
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
      {!unlinked && canRecordConsent && <OrderMeasurements key={selected?.id ?? JSON.stringify([phone,name])}
        shop={workspace.business_id} customer={selected?.id} choices={measurements}
        onChange={setMeasurements} onEditing={setEditingMeasurement} />}
      <div className="owner-form-footer">
        <ResultMessage {...a} />
        <button className="button primary" disabled={a.busy || editingMeasurement}>
          {a.busy ? "Creating…" : "Create order"}
        </button>
      </div>
    </form>
  );
}
