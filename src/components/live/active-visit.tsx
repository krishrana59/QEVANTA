"use client";
import Link from "next/link";
import { queueUrl, type Shop, type Snapshot } from "@/lib/queue/model";
import { useShop } from "./use-queue";
import { LoadProblem, TokenCard, useQueueClock } from "./queue-ui";
export function ActiveVisit({ business }: { business: Shop }) {
  const r = useShop(business.id);
  return (
    <section>
      <h3>
        <Link href={queueUrl(business.id)}>{business.name}</Link>
      </h3>
      {r.error ? (
        <LoadProblem message={r.error} retry={r.refresh} />
      ) : r.data ? (
        <VisitCard
          snapshot={r.data}
          received={r.received}
          refresh={r.refresh}
        />
      ) : (
        <p role="status">Loading ticket…</p>
      )}
    </section>
  );
}
function VisitCard({
  snapshot,
  received,
  refresh,
}: {
  snapshot: Snapshot;
  received: number;
  refresh: () => void;
}) {
  const now = useQueueClock(snapshot, received);
  const ticket = snapshot.tokens.find((t) => t.mine);
  return ticket ? (
    <TokenCard
      ticket={ticket}
      snapshot={snapshot}
      now={now}
      refresh={refresh}
    />
  ) : (
    <Link className="text-link" href={queueUrl(snapshot.business.id)}>
      View visit history
    </Link>
  );
}
