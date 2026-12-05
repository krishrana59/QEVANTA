"use client";
import { useState } from "react";
import { queueUrl, type Snapshot } from "@/lib/queue/model";
import { command } from "@/lib/supabase/client";
import { useCommand, useShop } from "./use-queue";
import {
  arrivalLabel,
  LoadProblem,
  SyncStatus,
  useQueueClock,
} from "./queue-ui";
import { QueueSettings } from "./configure";
import { PrintableQr } from "../business-qr";
import { OwnerEmpty, OwnerLoading, OwnerStatus } from "../platform/owner-ui";
export function OwnerShop({ shop, view }: { shop: string; view: "queue" | "services" | "history" }) {
  const [page, setPage] = useState(0);
  const r = useShop(shop, page);
  if (r.error) return <LoadProblem message={r.error} retry={r.refresh} />;
  if (!r.data) return <OwnerLoading label="Loading queue…" />;
  if (!r.data.owner) return <p>Owner access required.</p>;
  if (view === "services") return r.data.manager
    ? <QueueSettings snapshot={r.data} refresh={r.refresh} />
    : <p role="alert">Owner access required.</p>;
  if (view === "history") return (
      <section className="panel live-settings">
        <h2>Token history · {r.data.history_count}</h2>
        {r.data.history.length ? <ul className="owner-deliveries">{r.data.history.map(t => (
          <li key={t.id}>
            <strong>#{t.number} · {t.service_name}</strong>
            <OwnerStatus tone={t.status === "completed" ? "green" : "yellow"}>
              <span className="business-queue-state">{t.status}</span>
            </OwnerStatus>
          </li>
        ))}</ul> : <OwnerEmpty>No past visits on this page.</OwnerEmpty>}
        <div className="inline-actions">
          {page > 0 && (
            <button onClick={() => setPage(page - 1)}>Previous page</button>
          )}
          {(page + 1) * 25 < r.data.history_count && (
            <button onClick={() => setPage(page + 1)}>Next page</button>
          )}
        </div>
      </section>
  );
  return (
    <Desk
      s={r.data}
      received={r.received}
      refresh={r.refresh}
      online={r.online}
    />
  );
}
function Desk({
  s,
  received,
  refresh,
  online,
}: {
  s: Snapshot;
  received: number;
  refresh: () => void;
  online: boolean;
}) {
  const { busy, error, run } = useCommand(refresh);
  const now = useQueueClock(s, received);
  const [showQr, setShowQr] = useState(false);
  const shop = s.business.id;
  const waiting = s.tokens.filter((t) => t.status === "waiting"),
    active = s.tokens.filter((t) => t.status !== "waiting");
  const transition = (desired: "open" | "paused" | "closed") =>
    run(() =>
      command("set_queue_state", { shop, desired, expected: s.queue.state }),
    );
  const serve = (
    action: "next" | "start" | "complete" | "skip",
    ticket: string,
  ) => run(() => command("serve_queue", { shop, ticket, action }));
  return (
    <>
      <section className="panel form-panel">
      <div className="row live-state">
        <OwnerStatus tone={s.queue.state === "open" ? "green" : "yellow"}>
          <span className="business-queue-state">{s.queue.state}</span>
        </OwnerStatus>
        <SyncStatus online={online} />
      </div>
      <div className="inline-actions big-controls">
        {s.queue.state === "open" ? (
          <button
            className="button secondary"
            disabled={busy}
            onClick={() => transition("paused")}
          >
            Pause queue
          </button>
        ) : (
          <button
            className="button primary"
            disabled={busy}
            onClick={() => transition("open")}
          >
            {s.queue.state === "paused" ? "Resume queue" : "Open queue"}
          </button>
        )}
        {s.queue.state !== "closed" && (
          <button
            className="button secondary"
            disabled={busy}
            onClick={() => transition("closed")}
          >
            Close queue
          </button>
        )}
        <a className="button secondary" href="#waiting-customers">
          View waiting customers
        </a>
        <button className="button secondary" onClick={() => setShowQr(!showQr)}>
          {showQr ? "Hide QR code" : "Show QR code"}
        </button>
      </div>
      {error && <p role="alert">{error}</p>}
      </section>
      {showQr && <PrintableQr name={s.business.name} href={queueUrl(shop)} />}
      <div className="owner-settings-grid">
      <section className="panel live-section">
        <h2>Current service</h2>
        {active.length === 0 && <OwnerEmpty>No customers called or in service.</OwnerEmpty>}
        {active.map((t) => (
          <article key={t.id} className="live-token">
            <div>
              <strong>
                #{t.number} · {t.service_name}{t.customer_name && " · " + t.customer_name}
              </strong>
              <p>
                {t.status} · {arrivalLabel[t.arrival]}
              </p>
            </div>
            {t.status === "serving" ? (
              <button
                className="button primary"
                disabled={busy}
                onClick={() => serve("complete", t.id)}
              >
                Complete &amp; next
              </button>
            ) : (
              <div>
                <button
                  className="button primary"
                  disabled={busy}
                  onClick={() => serve("start", t.id)}
                >
                  Start service
                </button>
                <button
                  className="button secondary"
                  disabled={
                    busy || !t.skip_after || now < Date.parse(t.skip_after)
                  }
                  onClick={() => serve("skip", t.id)}
                >
                  Skip customer
                </button>
                {t.skip_after && now < Date.parse(t.skip_after) && (
                  <small>
                    Grace remaining ·{" "}
                    {Math.ceil((Date.parse(t.skip_after) - now) / 60000)} min
                  </small>
                )}
              </div>
            )}
          </article>
        ))}
        {waiting[0] &&
          active.length < s.queue.providers &&
          s.queue.state === "open" && (
            <button
              className="button primary"
              disabled={busy}
              onClick={() => serve("next", waiting[0].id)}
            >
              Call next · #{waiting[0].number}
            </button>
          )}
      </section>
      <section className="panel live-section" id="waiting-customers">
        <h2>Waiting customers · {waiting.length}</h2>
        {waiting.length ? (
          waiting.map((t) => (
            <div className="live-token" key={t.id}>
              <strong>
                #{t.number} · {t.service_name}{t.customer_name && " · " + t.customer_name}
              </strong>
              <span>{arrivalLabel[t.arrival]}</span>
            </div>
          ))
        ) : (
          <OwnerEmpty>The waiting list is empty.</OwnerEmpty>
        )}
      </section>
      </div>

    </>
  );
}
