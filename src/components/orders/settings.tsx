"use client";
import { useState, type FormEvent } from "react";
import { command } from "@/lib/supabase/client";
import type { OrderCategory, OrderWorkspace } from "@/lib/orders/model";
import { OrderCategorySelect } from "./create-order";
import { ResultMessage, useOrderAction } from "./use-order-action";
export function RegisterOrderShop({
  onCreated,
}: {
  onCreated: (id: string) => void;
}) {
  const a = useOrderAction();
  const [category, setCategory] = useState<OrderCategory>(
    "Other Service Businesses",
  );
  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const input = {
      shop_name: String(f.get("name")).trim(),
      area_name: String(f.get("area")).trim(),
      category_name: category,
    };
    void a.run(
      input,
      async (key) => {
        const id = await command("register_order_business", {
          ...input,
          request_key: key,
        });
        if (typeof id !== "string")
          throw new Error("Registration unconfirmed.");
        onCreated(id);
      },
      "Business registered.",
    );
  }
  return (
    <form className="panel form-panel order-form" onSubmit={submit}>
      <h2>Register a service business</h2>
      <label>
        Business name
        <input required name="name" maxLength={80} />
      </label>
      <label>
        Pickup location or neighborhood
        <input required name="area" maxLength={80} />
      </label>
      <OrderCategorySelect value={category} onChange={setCategory} />
      <button className="button primary" disabled={a.busy}>
        Register service business
      </button>
      <ResultMessage {...a} />
    </form>
  );
}
export function OrderSettings({
  workspace: w,
  refresh,
}: {
  workspace: OrderWorkspace;
  refresh: () => void;
}) {
  const a = useOrderAction();
  const [category, setCategory] = useState(w.category);
  const [flow, setFlow] = useState(w.category);
  function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const input = {
      shop: w.business_id,
      category_name: category,
      contact_info: String(f.get("contact")).trim(),
      pickup_info: String(f.get("pickup")).trim(),
      zone: String(f.get("zone")).trim(),
    };
    void a.run(
      input,
      async () => {
        await command("configure_order_business", input);
        refresh();
      },
      "Contact, pickup and order settings saved.",
    );
  }
  function workflow(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const labels = String(new FormData(e.currentTarget).get("stages"))
      .split("\n")
      .map((s) => s.trim())
      .filter(Boolean);
    const input = { shop: w.business_id, category_name: flow, labels };
    void a.run(
      input,
      async () => {
        await command("save_order_workflow", input);
        refresh();
      },
      "Workflow saved for new orders.",
    );
  }
  return (
    <section className="stack">
      <form onSubmit={save} className="panel form-panel order-form">
        <h2>Business and pickup</h2>
        <OrderCategorySelect value={category} onChange={setCategory} />
        <label>
          Customer contact information
          <input
            maxLength={200}
            name="contact"
            defaultValue={w.contact}
            placeholder="Public phone, email or contact instructions"
          />
        </label>
        <label>
          Pickup instructions
          <textarea
            required
            maxLength={500}
            name="pickup"
            defaultValue={w.pickup}
          />
        </label>
        <label>
          Business timezone
          <input name="zone" required defaultValue={w.timezone} />
        </label>
        <button className="button secondary" disabled={a.busy}>
          Save business settings
        </button>
      </form>
      <form onSubmit={workflow} className="panel form-panel order-form">
        <h2>Order workflow</h2>
        <OrderCategorySelect value={flow} onChange={setFlow} />
        <label>
          Stages, one per line
          <textarea
            key={flow}
            required
            rows={8}
            name="stages"
            defaultValue={w.workflows[flow].join("\n")}
          />
        </label>
        <p className="meta">
          The final two stages mean ready for pickup and completed. Changes
          apply to new orders.
        </p>
        <button className="button primary" disabled={a.busy}>
          Save workflow
        </button>
      </form>
      <ResultMessage {...a} />
    </section>
  );
}
