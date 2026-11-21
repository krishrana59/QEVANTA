"use client";
import { useState } from "react";
import Link from "next/link";
import { Clock3, PackageCheck, History, Ticket } from "lucide-react";
import { businessHref, customerId } from "@/lib/catalog";
import {
  allBusinesses,
  cancelActivity,
  isActive,
  useDemo,
} from "@/lib/demo-store";
import { DemoNote, EmptyState } from "./ui";
export function CustomerActivity() {
  const state = useDemo();
  const [tab, setTab] = useState("queue");
  const [confirm, setConfirm] = useState("");
  const mine = state.activities.filter((a) => a.customerId === customerId);
  const rows = mine
    .filter((a) =>
      tab === "history" ? !isActive(a) : a.module === tab && isActive(a),
    )
    .sort((a, b) => b.created - a.created);
  return (
    <div className="container page dashboard">
      <span className="eyebrow">
        <Ticket size={16} />
        CUSTOMER DASHBOARD
      </span>
      <h1>My activity</h1>
      <p className="lead">
        Your queue tickets and service orders, all in one place.
      </p>
      <div className="tabs wide">
        {[
          { id: "queue", name: "Queues", Icon: Clock3 },
          { id: "orders", name: "Orders", Icon: PackageCheck },
          { id: "history", name: "History", Icon: History },
        ].map(({ id, name, Icon }) => (
          <button
            key={id}
            className={tab === id ? "active" : ""}
            aria-pressed={tab === id}
            onClick={() => {
              setTab(id);
              setConfirm("");
            }}
          >
            <Icon size={16} />
            {name}
          </button>
        ))}
      </div>
      {rows.length ? (
        <div className="stack">
          {rows.map((a) => {
            const b = allBusinesses(state).find((b) => b.id === a.businessId);
            if (!b) return null;
            const ahead = state.activities.filter(
              (other) =>
                other.businessId === b.id &&
                other.module === "queue" &&
                isActive(other) &&
                other.created < a.created,
            ).length;
            return (
              <article className="activity-card" key={a.id}>
                <div className="row between">
                  <span className="eyebrow">
                    {a.module === "queue" ? "QUEUE TICKET" : "SERVICE ORDER"} ·{" "}
                    {a.token}
                  </span>
                  <span className="status">{a.status}</span>
                </div>
                <h2>
                  <Link href={businessHref(b)}>{b.name}</Link>
                </h2>
                <p>{a.service}</p>
                {a.module === "queue" && a.status === "Waiting" && (
                  <p className="meta">
                    <Clock3 size={16} />
                    {ahead} ahead · Estimated wait {ahead ? b.wait : 0} min
                  </p>
                )}
                {a.module === "orders" && isActive(a) && (
                  <ol className="progress-steps">
                    {["Received", "In progress", "Ready"].map((v, i) => (
                      <li
                        className={
                          i <=
                          ["Received", "In progress", "Ready"].indexOf(a.status)
                            ? "reached"
                            : ""
                        }
                        key={v}
                      >
                        {v}
                      </li>
                    ))}
                  </ol>
                )}
                {a.status === "Waiting" &&
                  (confirm === a.id ? (
                    <div className="inline-actions">
                      <span>Leave this demo queue?</span>
                      <button
                        className="button secondary"
                        onClick={() => {
                          cancelActivity(a.id);
                          setConfirm("");
                        }}
                      >
                        Leave queue
                      </button>
                      <button className="plain" onClick={() => setConfirm("")}>
                        Keep ticket
                      </button>
                    </div>
                  ) : (
                    <button className="plain" onClick={() => setConfirm(a.id)}>
                      Leave demo queue
                    </button>
                  ))}
              </article>
            );
          })}
        </div>
      ) : (
        <EmptyState
          title={
            tab === "queue"
              ? "No active queue tickets"
              : tab === "orders"
                ? "No active orders"
                : "No past activity"
          }
        >
          <p>
            {tab === "history"
              ? "Completed and cancelled activities will appear here."
              : "Explore a business to try a simulated service."}
          </p>
          <Link className="button primary" href="/discover/">
            Discover businesses
          </Link>
        </EmptyState>
      )}
      <DemoNote />
    </div>
  );
}
