"use client";
import { useState } from "react";
import { useSearchParams } from "next/navigation";
import Link from "next/link";
import {
  Store,
  Plus,
  Clock3,
  PackageCheck,
  CheckCircle2,
  QrCode,
} from "lucide-react";
import { advance, allBusinesses, isActive, useDemo } from "@/lib/demo-store";
import { EmptyState, DemoNote } from "./ui";
import { BusinessQr } from "./business-qr";
import type { EntryStatus } from "@/lib/types";
const actions: Partial<Record<EntryStatus, string>> = {
  Waiting: "Call next",
  Serving: "Complete visit",
  Received: "Start work",
  "In progress": "Mark ready",
  Ready: "Complete order",
};
export function OwnerDashboard() {
  const state = useDemo(),
    params = useSearchParams(),
    list = allBusinesses(state);
  const [chosen, setChosen] = useState(params.get("business") ?? list[0].id);
  const [view, setView] = useState("active");
  const [qr, setQr] = useState(false);
  const b = list.find((b) => b.id === chosen) ?? list[0];
  const entries = state.activities.filter((a) => a.businessId === b.id);
  const active = entries.filter(isActive);
  const rows = view === "active" ? active : entries.filter((a) => !isActive(a));
  const queue = active.filter((a) => a.module === "queue");
  return (
    <div className="container page">
      <span className="eyebrow">
        <Store size={16} />
        BUSINESS WORKSPACE
      </span>
      <div className="section-heading">
        <h1>Owner dashboard</h1>
        <Link className="button secondary" href="/owner/register/?demo=1">
          <Plus size={16} />
          Register a business
        </Link>
      </div>
      <p className="lead">
        Manage the queue and service orders for a sample business.
      </p>
      {b.modules.includes("orders") && (
        <Link className="text-link" href="/owner/orders/">
          Open live order management
        </Link>
      )}
      <div className="workspace-bar">
        <label>
          Business workspace
          <select
            aria-label="Business workspace"
            value={b.id}
            onChange={(e) => {
              setChosen(e.target.value);
              setQr(false);
              setView("active");
            }}
          >
            {list.map((v) => (
              <option value={v.id} key={v.id}>
                {v.name}
              </option>
            ))}
          </select>
        </label>
        <button
          className="button secondary"
          aria-expanded={qr}
          onClick={() => setQr(!qr)}
        >
          <QrCode size={17} />
          {qr ? "Hide QR code" : "Show QR code"}
        </button>
      </div>
      {qr && <BusinessQr key={b.id} business={b} />}
      <div className="metric-grid">
        {[
          { name: "Active queue", value: queue.length, Icon: Clock3 },
          {
            name: "Open orders",
            value: active.filter((a) => a.module === "orders").length,
            Icon: PackageCheck,
          },
          {
            name: "Completed",
            value: entries.filter((a) => a.status === "Completed").length,
            Icon: CheckCircle2,
          },
        ]
          .filter((metric) =>
            metric.Icon === Clock3
              ? b.modules.includes("queue")
              : metric.Icon !== PackageCheck || b.modules.includes("orders"),
          )
          .map(({ name, value, Icon }) => (
            <div className="metric" key={name}>
              <Icon size={21} />
              <span>{name}</span>
              <strong>{value}</strong>
            </div>
          ))}
      </div>
      <div className="section-heading">
        <h2>Service desk</h2>
        <div className="tabs">
          {["active", "history"].map((v) => (
            <button
              key={v}
              className={view === v ? "active" : ""}
              aria-pressed={view === v}
              onClick={() => setView(v)}
            >
              {v === "active" ? "Active" : "History"}
            </button>
          ))}
        </div>
      </div>
      {rows.length ? (
        <div className="desk-list">
          {rows.map((a) => {
            const waitingBlocked =
              a.status === "Waiting" &&
              (queue.some((x) => x.status === "Serving") ||
                queue.find((x) => x.status === "Waiting")?.id !== a.id);
            return (
              <div className="desk-row" key={a.id}>
                <strong className="token">{a.token}</strong>
                <div className="desk-service">
                  <strong>{a.customer}</strong>
                  <span>
                    {a.service} · {a.module === "queue" ? "Queue" : "Order"}
                  </span>
                </div>
                <span className="status">{a.status}</span>
                {actions[a.status] && (
                  <button
                    disabled={waitingBlocked}
                    className="button secondary compact"
                    onClick={() => advance(b.id, a.id, a.status)}
                  >
                    {actions[a.status]}
                  </button>
                )}
              </div>
            );
          })}
        </div>
      ) : (
        <EmptyState
          title={
            view === "active"
              ? "Your service desk is clear"
              : "No past services"
          }
        >
          <p>
            {view === "active"
              ? "Demo queues and orders for this business will appear here."
              : "Completed and cancelled services will appear here."}
          </p>
        </EmptyState>
      )}
      <DemoNote>
        Owner preview with sample identities. Changes stay in this browser.
        Customers receive no messages.
      </DemoNote>
    </div>
  );
}
