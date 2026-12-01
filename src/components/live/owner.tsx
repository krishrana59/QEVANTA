"use client";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useState } from "react";
import { queueUrl, type Snapshot } from "@/lib/queue/model";
import { command } from "@/lib/supabase/client";
import { PhoneAccess, useQueueSession } from "./session";
import { useCommand, useDirectory, useShop } from "./use-queue";
import {
  arrivalLabel,
  LoadProblem,
  SyncStatus,
  useQueueClock,
} from "./queue-ui";
import { QueueSettings } from "./configure";
import { PrintableQr } from "../business-qr";
import { Notifications } from "../notifications";
import { Workspace } from "../platform/workspace";
export function LiveOwner() {
  const business = useSearchParams().get("business");
  return business ? <QueueDesk /> : <Workspace />;
}
function QueueDesk() {
  const { user } = useQueueSession();
  const result = useDirectory();
  const [chosen, setChosen] = useState("");
  const requested = useSearchParams().get("business");
  const shops = result.data?.filter((b) => b.owned && b.state) ?? [];
  const shop = shops.find((b) => b.id === (chosen || requested)) ?? shops[0];
  return (
    <div className="container page">
      <span className="eyebrow">Qevanta business workspace</span>
      <div className="section-heading">
        <h1>Owner dashboard</h1>
        <Link className="button secondary" href="/owner/register/">
          Register a business
        </Link>
      </div>
      <PhoneAccess emailLogin />
      <Link className="button secondary" href="/owner/workspace/">
        Business workspace &amp; plans
      </Link>
      {user && !user.is_anonymous && (
        <>
          {result.error ? (
            <LoadProblem message={result.error} retry={result.refresh} />
          ) : !result.data ? (
            <p role="status">Loading workspaces…</p>
          ) : !shop ? (
            <p>
              No queue workspaces yet. Register your shop to configure its
              queue.
            </p>
          ) : (
            <>
              <div className="workspace-bar">
                <label>
                  Business workspace
                  <select
                    value={shop.id}
                    onChange={(e) => setChosen(e.target.value)}
                  >
                    {shops.map((b) => (
                      <option key={b.id} value={b.id}>
                        {b.name}
                      </option>
                    ))}
                  </select>
                </label>
                <Link className="text-link" href={queueUrl(shop.id)}>
                  Public queue page
                </Link>
              </div>
              <OwnerShop key={shop.id + user.id} shop={shop.id} />
            </>
          )}
        </>
      )}
    </div>
  );
}
function OwnerShop({ shop }: { shop: string }) {
  const [page, setPage] = useState(0);
  const r = useShop(shop, page);
  if (r.error) return <LoadProblem message={r.error} retry={r.refresh} />;
  if (!r.data) return <p role="status">Loading queue…</p>;
  if (!r.data.owner) return <p>Owner access required.</p>;
  return (
    <Desk
      s={r.data}
      received={r.received}
      refresh={r.refresh}
      online={r.online}
      page={page}
      setPage={setPage}
    />
  );
}
function Desk({
  s,
  received,
  refresh,
  online,
  page,
  setPage,
}: {
  s: Snapshot;
  received: number;
  refresh: () => void;
  online: boolean;
  page: number;
  setPage: (n: number) => void;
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
      <div className="row live-state">
        <span className="status">{s.queue.state}</span>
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
      {showQr && <PrintableQr name={s.business.name} href={queueUrl(shop)} />}
      <section className="panel live-section">
        <h2>Current service</h2>
        {active.length === 0 && <p>No customers called or in service.</p>}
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
          <p>The waiting list is empty.</p>
        )}
      </section>
      {s.manager !== false && (
        <>
          <QueueSettings snapshot={s} refresh={refresh} />
          <Notifications shop={shop} owner />
        </>
      )}
      <section className="panel live-settings">
        <h2>Token history · {s.history_count}</h2>
        {s.history.map((t) => (
          <p key={t.id}>
            #{t.number} · {t.service_name} · {t.status}
          </p>
        ))}
        {!s.history.length && <p>No past visits on this page.</p>}
        <div className="inline-actions">
          {page > 0 && (
            <button onClick={() => setPage(page - 1)}>Previous page</button>
          )}
          {(page + 1) * 25 < s.history_count && (
            <button onClick={() => setPage(page + 1)}>Next page</button>
          )}
        </div>
      </section>
    </>
  );
}
