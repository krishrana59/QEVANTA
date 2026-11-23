"use client";
import { useRef, useState } from "react";
import Link from "next/link";
import { Notifications } from "../notifications";
import { useSearchParams } from "next/navigation";
import { z } from "zod";
import { money } from "@/lib/catalog";
import { estimateWaits } from "@/lib/queue/estimate";
import { command, liveConfigured } from "@/lib/supabase/client";
import type { Snapshot } from "@/lib/queue/model";
import { PhoneAccess, useQueueSession } from "./session";
import { useCommand, useShop } from "./use-queue";
import {
  LoadProblem,
  SyncStatus,
  TokenCard,
  useQueueClock,
  waitLabel,
} from "./queue-ui";
export function PublicQueue() {
  const shop = useSearchParams().get("shop");
  if (!liveConfigured || !z.uuid().safeParse(shop).success)
    return (
      <div className="container page">
        <h1>Queue unavailable</h1>
        <p>
          {liveConfigured
            ? "Open the public link or QR code from your shop."
            : "This installation needs a Supabase connection before it can issue real tokens."}
        </p>
        <Link className="button secondary" href="/discover/">
          Discover businesses
        </Link>
      </div>
    );
  return <QueueView key={shop} shop={shop!} />;
}
function QueueView({ shop }: { shop: string }) {
  const result = useShop(shop);
  const { user } = useQueueSession();
  if (result.error)
    return (
      <div className="container page">
        <LoadProblem message={result.error} retry={result.refresh} />
      </div>
    );
  return result.data ? (
    <QueueBody
      key={shop + (user?.id ?? "guest")}
      snapshot={result.data}
      received={result.received}
      online={result.online}
      refresh={result.refresh}
    />
  ) : (
    <div className="container page" role="status">
      Loading business queue…
    </div>
  );
}
function QueueBody({
  snapshot: s,
  received,
  online,
  refresh,
}: {
  snapshot: Snapshot;
  received: number;
  online: boolean;
  refresh: () => void;
}) {
  const { user } = useQueueSession();
  const { busy, error, run } = useCommand(refresh);
  const available = s.services.filter((v) => v.available);
  const [selection, setSelection] = useState("");
  const service = available.find((v) => v.id === selection) ?? available[0];
  const keyRef = useRef<string | null>(null);
  const now = useQueueClock(s, received);
  const estimate = estimateWaits(
    s.workload,
    s.queue.providers,
    s.queue.state,
    now,
  );
  const accepting =
    s.queue.state === "open" &&
    s.within_hours &&
    s.workload.length < s.queue.capacity;
  const mine = s.tokens.find((t) => t.mine);
  return (
    <div className="container page">
      <Link className="back" href="/discover/">
        Discover businesses
      </Link>
      <span className="eyebrow">
        {s.business.category} · {s.business.area}
      </span>
      <h1>{s.business.name}</h1>
      <div className="row live-state">
        <span className="status">{s.queue.state}</span>
        <SyncStatus online={online} />
      </div>
      <p className="meta">
        {s.queue.opens.slice(0, 5)} – {s.queue.closes.slice(0, 5)} ·{" "}
        {s.queue.timezone}
      </p>
      <div className="detail-layout">
        <section>
          <h2>Available services</h2>
          <div className="service-list">
            {available.map((v) => (
              <label
                className={"service " + (service?.id === v.id ? "checked" : "")}
                key={v.id}
              >
                <input
                  type="radio"
                  name="service"
                  disabled={busy}
                  checked={service?.id === v.id}
                  onChange={() => {
                    keyRef.current = null;
                    setSelection(v.id);
                  }}
                />
                <span>
                  <strong>{v.name}</strong>
                  <small>{v.minutes} min service</small>
                </span>
                <b>{money(v.price)}</b>
              </label>
            ))}
            {!available.length && <p>No services are available.</p>}
          </div>
          <h3 className="section-space">Phone verification</h3>
          <PhoneAccess />
          {user && <Notifications shop={s.business.id} />}
        </section>
        <aside className="panel">
          <h2>{mine ? "Your queue token" : "Join the queue"}</h2>
          {mine ? (
            <TokenCard ticket={mine} snapshot={s} now={now} refresh={refresh} />
          ) : (
            <>
              <div className="visit-summary">
                <span>Estimated wait</span>
                <strong>{waitLabel(estimate.newVisitMinutes)}</strong>
              </div>
              <p>
                {s.workload.length} active · {s.queue.providers} service{" "}
                {s.queue.providers === 1 ? "provider" : "providers"}
              </p>
              {!accepting && (
                <p>
                  {s.queue.state !== "open"
                    ? "Admissions are " + s.queue.state + "."
                    : !s.within_hours
                      ? "Outside business hours."
                      : "Queue capacity reached."}
                </p>
              )}
              <button
                className="button primary full"
                disabled={busy || !user || !service || !accepting}
                onClick={() =>
                  run(async () => {
                    if (!service) return;
                    keyRef.current ??= crypto.randomUUID();
                    await command("join_queue", {
                      shop: s.business.id,
                      service: service.id,
                      request_key: keyRef.current,
                    });
                    keyRef.current = null;
                  })
                }
              >
                {busy
                  ? "Requesting token…"
                  : user
                    ? "Join queue"
                    : "Verify your phone to join"}
              </button>
            </>
          )}
          {error && <p role="alert">{error}</p>}
          <Link href="/activity/" className="text-link">
            My activity
          </Link>
          <p className="sample-caption">
            Wait times are approximate and change as the queue moves.
          </p>
        </aside>
      </div>
      {s.history.some((t) => t.mine) && (
        <section>
          <h2 className="section-space">Recent visits</h2>
          {s.history
            .filter((t) => t.mine)
            .map((t) => (
              <p key={t.id}>
                #{t.number} · {t.service_name} · {t.status}
              </p>
            ))}
        </section>
      )}
    </div>
  );
}
