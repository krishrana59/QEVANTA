"use client";
import { useState, type FormEvent } from "react";
import { platform, overview } from "@/lib/platform";
import { Access, ReadState, usePlatformRead, fields } from "./shared";
import { useOrderAction, ResultMessage } from "../orders/use-order-action";
export function Admin() {
  return (
    <div className="container page">
      <span className="eyebrow">Platform operations</span>
      <h1>Administration</h1>
      <Access>
        <Overview />
      </Access>
    </div>
  );
}
function Overview() {
  const [page, setPage] = useState(0),
    [id, choose] = useState(""),
    a = useOrderAction(),
    r = usePlatformRead("platform_overview", { page_no: page }, overview);
  if (r.error || !r.data) return <ReadState {...r} retry={r.refresh} />;
  const d = r.data,
    selected = d.businesses.find((b) => b.id === id);
  function suspend(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!selected) return;
    const f = fields(e.currentTarget);
    void a.run(
      f,
      async () => {
        await platform("set_suspension", {
          shop: id,
          disabled: !selected.suspended,
          reason: f.reason,
        });
        choose("");
        r.refresh();
      },
      "Business status updated.",
    );
  }
  return (
    <div className="stack">
      <section className="panel">
        <h2>Platform usage</h2>
        <p>
          {d.count} businesses · {d.tokens} active tokens · {d.orders} active
          orders
        </p>
        <h3>Worker health</h3>
        <p>
          {d.health.worker?.recent
            ? "Recent heartbeat"
            : "Heartbeat missing or stale"}{" "}
          · {d.health.due} due jobs · {d.health.failed_day} failures in 24 hours
        </p>
        <p>{d.denied} denied staff invitation attempts in 24 hours</p>
      </section>
      <section className="panel">
        <h2>Registered businesses</h2>
        {d.businesses.map((b) => (
          <article className="live-token" key={b.id}>
            <div>
              <strong>{b.name}</strong>
              <p>
                {b.plan} ·{" "}
                {b.profiled ? "Profile complete" : "Profile incomplete"} ·{" "}
                {b.suspended ? "Suspended" : "Active"}
              </p>
              <small>
                {b.tokens} tokens · {b.orders} orders
              </small>
            </div>
            <button className="button secondary" onClick={() => choose(b.id)}>
              Manage {b.name}
            </button>
          </article>
        ))}
        {!d.count && <p>No businesses registered.</p>}
        <div className="inline-actions">
          <button
            disabled={!page}
            onClick={() => {
              choose("");
              setPage(page - 1);
            }}
          >
            Previous
          </button>
          <button
            disabled={(page + 1) * 25 >= d.count}
            onClick={() => {
              choose("");
              setPage(page + 1);
            }}
          >
            Next
          </button>
        </div>
        {selected && (
          <form key={id} className="form-panel" onSubmit={suspend}>
            <label>
              Operational reason for {selected.name}
              <input name="reason" required minLength={3} maxLength={180} />
            </label>
            <button disabled={a.busy} className="button secondary">
              {selected.suspended ? "Reactivate" : "Suspend"} business
            </button>
          </form>
        )}
        <ResultMessage {...a} />
      </section>
      <section className="panel">
        <h2>Recent failed jobs</h2>
        {d.failures.length ? (
          d.failures.map((f, i) => (
            <p key={i}>
              {f.reference} · {f.status} · {f.last_error}
            </p>
          ))
        ) : (
          <p>No recorded failures.</p>
        )}
      </section>
      <section className="panel">
        <h2>Audit log</h2>
        {d.audit.length ? (
          d.audit.map((e) => (
            <p key={e.id}>
              {new Date(e.at).toLocaleString()} · {e.kind.replaceAll("_", " ")}{" "}
              · {e.detail} <small>{e.business_id ?? "Platform"}</small>
            </p>
          ))
        ) : (
          <p>No recorded administrative activity.</p>
        )}
      </section>
    </div>
  );
}
