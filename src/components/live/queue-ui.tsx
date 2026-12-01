"use client";
import { useEffect, useState } from "react";
import type { QueueToken, Snapshot } from "@/lib/queue/model";
import { estimateWaits } from "@/lib/queue/estimate";
import { command } from "@/lib/supabase/client";
import { useCommand } from "./use-queue";
export function LoadProblem({
  message,
  retry,
}: {
  message: string;
  retry: () => void;
}) {
  return (
    <div role="alert" className="demo-note">
      {message}
      <button className="plain" onClick={retry}>
        Retry
      </button>
    </div>
  );
}
export function useQueueClock(snapshot: Snapshot, received: number) {
  const [tick, setTick] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setTick(Date.now()), 5000);
    return () => clearInterval(timer);
  }, []);
  return Date.parse(snapshot.server_time) + Math.max(0, tick - received);
}
export function waitLabel(minutes: number | null) {
  return minutes === null
    ? "Estimate on hold"
    : minutes === 0
      ? "Approximately now"
      : "About " + minutes + " min";
}
export function SyncStatus({ online }: { online: boolean }) {
  return (
    <span className="meta" role="status">
      {online ? "Live updates" : "Periodic updates · reconnecting"}
    </span>
  );
}
export const arrivalLabel = {
  remote: "Remote",
  on_way: "On my way",
  arrived: "Arrived",
};
export function TokenCard({
  ticket: t,
  snapshot,
  now,
  refresh,
  guest = false,
}: {
  guest?: boolean;
  ticket: QueueToken;
  snapshot: Snapshot;
  now: number;
  refresh: () => void;
}) {
  const { busy, error, run } = useCommand(refresh);
  const [confirm, setConfirm] = useState(false);
  const eta = estimateWaits(
    snapshot.workload,
    snapshot.queue.providers,
    snapshot.queue.state,
    now,
  ).estimates.get(t.number);
  const change = (action: "cancel" | "on_way" | "arrive") =>
    run(() =>
      command("customer_queue_action", {
        shop: snapshot.business.id,
        ticket: t.id,
        action,
      }, guest),
    );
  const waiting = t.status === "waiting" || t.status === "called";
  return (
    <article className="activity-card">
      <div className="row between">
        <strong className="token">#{t.number}</strong>
        <span className="status">{t.status}</span>
      </div>
      <h3>{t.service_name}</h3>
      {t.status === "waiting" && eta && (
        <p>
          {eta.ahead} ahead · {waitLabel(eta.minutes)}
        </p>
      )}
      {t.status === "called" && (
        <p>Your provider has called your token. Confirm when you arrive.</p>
      )}
      {waiting && (
        <>
          <p>Arrival · {arrivalLabel[t.arrival]}</p>
          <div className="inline-actions">
            {t.arrival === "remote" && (
              <button
                disabled={busy}
                className="button secondary"
                onClick={() => change("on_way")}
              >
                I’m on my way
              </button>
            )}
            {t.arrival !== "arrived" && (
              <button
                disabled={busy}
                className="button primary"
                onClick={() => change("arrive")}
              >
                Confirm arrival
              </button>
            )}
            <button className="plain" onClick={() => setConfirm(!confirm)}>
              {confirm ? "Keep token" : "Cancel token"}
            </button>
            {confirm && (
              <button
                className="button secondary"
                disabled={busy}
                onClick={() => change("cancel")}
              >
                Confirm cancellation
              </button>
            )}
          </div>
        </>
      )}
      {error && <p role="alert">{error}</p>}
    </article>
  );
}
