"use client";
import { useState, type FormEvent } from "react";
import { command } from "@/lib/supabase/client";
import type { Snapshot, QueueService } from "@/lib/queue/model";
import { useCommand } from "./use-queue";
export function QueueSettings({
  snapshot: s,
  refresh,
}: {
  snapshot: Snapshot;
  refresh: () => void;
}) {
  const q = s.queue;
  const { run, busy, error } = useCommand(refresh);
  const [notice, setNotice] = useState("");
  async function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    setNotice("");
    await run(async () => {
      await command("configure_queue", {
        shop: s.business.id,
        max_capacity: Number(f.get("capacity")),
        provider_count: Number(f.get("providers")),
        grace: Number(f.get("grace")),
        opens_at: String(f.get("opens")),
        closes_at: String(f.get("closes")),
        zone: String(f.get("timezone")).trim(),
      });
      setNotice("Settings saved.");
    });
  }
  return (
    <div className="owner-settings-grid">
      <form className="form-panel panel" onSubmit={save}>
        <h2>Queue settings</h2>
        <div className="form-pair">
          {[
            {
              name: "capacity",
              label: "Maximum active tokens",
              value: q.capacity,
              min: 1,
              max: 500,
            },
            {
              name: "providers",
              label: "Available providers",
              value: q.providers,
              min: 1,
              max: 50,
            },
            {
              name: "grace",
              label: "Arrival grace (minutes)",
              value: q.grace_minutes,
              min: 0,
              max: 120,
            },
          ].map((v) => (
            <label key={v.name}>
              {v.label}
              <input
                required
                name={v.name}
                type="number"
                min={v.min}
                max={v.max}
                defaultValue={v.value}
              />
            </label>
          ))}
        </div>
        <div className="form-pair">
          <label>
            Daily opening time
            <input
              required
              type="time"
              name="opens"
              defaultValue={q.opens.slice(0, 5)}
            />
          </label>
          <label>
            Daily closing time
            <input
              required
              type="time"
              name="closes"
              defaultValue={q.closes.slice(0, 5)}
            />
          </label>
        </div>
        <label>
          Business timezone
          <input required name="timezone" defaultValue={q.timezone} />
        </label>
        <p className="meta">
          Matching opening and closing times allow 24-hour admission.
        </p>
        <button className="button secondary" disabled={busy}>
          Save queue settings
        </button>
        {notice && <p role="status">{notice}</p>}
        {error && <p role="alert">{error}</p>}
      </form>
      <section className="stack">
      <h2>Service list</h2>
      {s.services.map((v) => (
        <ServiceForm
          key={v.id}
          shop={s.business.id}
          service={v}
          refresh={refresh}
        />
      ))}
      <ServiceForm shop={s.business.id} refresh={refresh} />
      </section>
    </div>
  );
}
export function ServiceForm({
  shop,
  service,
  refresh,
}: {
  shop: string;
  service?: QueueService;
  refresh: () => void;
}) {
  const { run, busy, error } = useCommand(refresh);
  const [notice, setNotice] = useState("");
  function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const f = new FormData(form);
    setNotice("");
    void run(async () => {
      await command("save_queue_service", {
        shop,
        service: service?.id ?? null,
        label: String(f.get("label")).trim(),
        duration: Number(f.get("duration")),
        rupees: Number(f.get("price")),
        enabled: f.has("enabled"),
      });
      if (!service) form.reset();
      setNotice("Service saved.");
    });
  }
  return (
    <form className="panel form-panel" onSubmit={save}>
      <label>
        Service name
        <input
          required
          maxLength={80}
          name="label"
          defaultValue={service?.name}
        />
      </label>
      <div className="form-pair">
        <label>
          Duration (minutes)
          <input
            required
            type="number"
            name="duration"
            min={1}
            max={1440}
            defaultValue={service?.minutes ?? 20}
          />
        </label>
        <label>
          Price (₹)
          <input
            required
            type="number"
            name="price"
            min={0}
            max={1000000}
            defaultValue={service?.price ?? 0}
          />
        </label>
      </div>
      <label className="checkbox">
        <input
          name="enabled"
          type="checkbox"
          defaultChecked={service?.available ?? true}
        />
        Available to join
      </label>
      <button disabled={busy} className="button secondary">
        {service ? "Update service" : "Add service"}
      </button>
      {notice && <p role="status">{notice}</p>}
      {error && <p role="alert">{error}</p>}
    </form>
  );
}
