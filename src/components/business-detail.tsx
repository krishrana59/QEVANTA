"use client";
import { useState } from "react";
import Link from "next/link";
import Image from "next/image";
import {
  MapPin,
  Clock3,
  Store,
  Ticket,
  PackageCheck,
  ChevronLeft,
  Check,
} from "lucide-react";
import { customerId, money } from "@/lib/catalog";
import { createActivity, isActive, useDemo } from "@/lib/demo-store";
import type { Business, Module } from "@/lib/types";
import { DemoNote } from "./ui";
import { SaveButton } from "./business-card";
export function BusinessDetail({ business: b }: { business: Business }) {
  const state = useDemo();
  const [serviceId, setServiceId] = useState(b.services[0]?.id ?? "");
  const [module, setModule] = useState<Module>(b.modules[0]);
  const [orderDescription, setOrderDescription] = useState("");
  const [done, setDone] = useState(false);
  const service = b.services.find((s) => s.id === serviceId);
  const currentTicket = state.activities.find(
    (a) =>
      a.businessId === b.id &&
      a.module === "queue" &&
      a.customerId === customerId &&
      isActive(a),
  );
  const already = module === "queue" && currentTicket;
  return (
    <div className="container page">
      <Link className="back" href="/discover/">
        <ChevronLeft size={15} />
        Discover businesses
      </Link>
      <div className="detail-hero">
        <Image
          src={b.image}
          alt={b.name + " illustrative shop photo"}
          fill
          sizes="100vw"
        />
        <div className="detail-gradient" />
        <div className="detail-title">
          <span className="light-label">{b.category}</span>
          <h1>{b.name}</h1>
          <span>
            <MapPin size={16} />
            {b.area}, Bengaluru
          </span>
        </div>
        <SaveButton business={b} />
      </div>
      <div className="detail-layout">
        <section>
          <h2>About the business</h2>
          <p className="lead">{b.description}</p>
          <p className="meta">
            <Clock3 size={16} />
            {b.hours} · Sample hours
          </p>
          {b.services.length > 0 && <h2 className="section-space">Services</h2>}
          <div className="service-list">
            {b.services.map((s) => (
              <label
                key={s.id}
                className={"service " + (s.id === serviceId ? "checked" : "")}
              >
                <input
                  type="radio"
                  name="service"
                  checked={serviceId === s.id}
                  onChange={() => {
                    setServiceId(s.id);
                    setDone(false);
                  }}
                />
                <span>
                  <strong>{s.name}</strong>
                  <small>{s.minutes} min service</small>
                </span>
                <b>{money(s.price)}</b>
              </label>
            ))}
          </div>
        </section>
        <aside className="panel">
          <span className="eyebrow">
            <Store size={16} />
            SERVICE PREVIEW
          </span>
          <h2>Your visit</h2>
          {b.modules.length > 1 && (
            <div className="tabs">
              {b.modules.map((m) => (
                <button
                  key={m}
                  aria-pressed={module === m}
                  className={module === m ? "active" : ""}
                  onClick={() => {
                    setModule(m);
                    setDone(false);
                  }}
                >
                  {m === "queue" ? "Queue" : "Service order"}
                </button>
              ))}
            </div>
          )}
          <div className="visit-summary">
            <span>
              {module === "queue" ? "Estimated wait" : "Service module"}
            </span>
            <strong>
              {module === "queue" ? "~" + b.wait + " min" : "Order tracking"}
            </strong>
          </div>
          {module === "orders" && !service ? (
            <label>
              Order description
              <input
                value={orderDescription}
                maxLength={100}
                onChange={(event) => {
                  setOrderDescription(event.target.value);
                  setDone(false);
                }}
              />
            </label>
          ) : (
            <p>{service?.name}</p>
          )}
          {(module === "orders" && done) || already ? (
            <div className="confirmation" role="status">
              <Check size={18} />
              <div>
                {module === "queue"
                  ? "Your demo ticket is active"
                  : "Demo order created"}
                <Link href="/activity/?demo=1">View my activity</Link>
              </div>
            </div>
          ) : (
            <button
              className="button primary full"
              disabled={
                !service && (module !== "orders" || !orderDescription.trim())
              }
              onClick={async () => {
                if (
                  service ||
                  (module === "orders" && orderDescription.trim())
                ) {
                  await createActivity(
                    b,
                    service ?? { name: orderDescription.trim() },
                    module,
                  );
                  setDone(true);
                }
              }}
            >
              {module === "queue" ? (
                <Ticket size={17} />
              ) : (
                <PackageCheck size={17} />
              )}{" "}
              {module === "queue" ? "Join demo queue" : "Create demo order"}
            </button>
          )}
          <DemoNote>
            Device-only simulation. No real booking, payment, or notification.
          </DemoNote>
        </aside>
      </div>
    </div>
  );
}
