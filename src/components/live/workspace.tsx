"use client";
import { Suspense, type ReactNode } from "react";
import { usePathname, useSearchParams } from "next/navigation";
import { ActiveVisit } from "./active-visit";
import Link from "next/link";
import { liveConfigured } from "@/lib/supabase/client";
import { useDirectory } from "./use-queue";
import { PhoneAccess, useQueueSession } from "./session";
import { queueUrl } from "@/lib/queue/model";
import { LoadProblem } from "./queue-ui";
import { EmptyState } from "../ui";
import { CustomerContact } from "../customer-contact";
import { Notifications } from "../notifications";
export function WorkspaceMode({
  live,
  demo,
}: {
  live: ReactNode;
  demo: ReactNode;
}) {
  if (!liveConfigured)
    return (
      <>
        <div className="container mode-strip">
          Demo workspace · Live queues require Supabase configuration.
        </div>
        {demo}
      </>
    );
  return (
    <Suspense fallback={<p className="container page">Loading workspace…</p>}>
      <ModeTabs live={live} demo={demo} />
    </Suspense>
  );
}
function ModeTabs({ live, demo }: { live: ReactNode; demo: ReactNode }) {
  const path = usePathname();
  const examples = useSearchParams().get("demo") === "1";
  if (path.startsWith("/owner") && !examples) return live;
  return (
    <>
      <div className="container mode-strip">
        <nav aria-label="Workspace mode" className="tabs mode-tabs">
          <Link aria-current={!examples ? "page" : undefined} href={path}>
            {path.startsWith("/owner") ? "Live workspace" : "Live queues"}
          </Link>
          <Link
            aria-current={examples ? "page" : undefined}
            href={path + "?demo=1"}
          >
            Phase 1 demo
          </Link>
        </nav>
      </div>
      {examples ? demo : live}
    </>
  );
}
export function LiveActivity() {
  const { user } = useQueueSession();
  const r = useDirectory();
  const visits = r.data?.filter((b) => b.visited);
  return (
    <div className="container page">
      <span className="eyebrow">Customer dashboard</span>
      <h1>My activity</h1>
      <Link className="button secondary" href="/orders/">
        Track service orders
      </Link>
      <PhoneAccess emailLogin customer />
      {user && !user.is_anonymous && <CustomerContact key={user.id}><Notifications /></CustomerContact>}
      {user &&
        (r.error ? (
          <LoadProblem message={r.error} retry={r.refresh} />
        ) : !visits ? (
          <p role="status">Loading visits…</p>
        ) : visits.length ? (
          <section className="stack">
            <h2>Your business queues</h2>
            {visits.map((b) =>
              b.active_visit ? (
                <ActiveVisit business={b} key={b.id} />
              ) : (
                <Link
                  className="activity-card"
                  href={queueUrl(b.id)}
                  key={b.id}
                >
                  <span className="status">{b.state}</span>
                  <h3>{b.name}</h3>
                  <p>View your token, queue position, and visit history</p>
                </Link>
              ),
            )}
          </section>
        ) : (
          <EmptyState title="No visits yet">
            <Link className="button secondary" href="/discover/">
              Discover businesses
            </Link>
          </EmptyState>
        ))}
    </div>
  );
}
