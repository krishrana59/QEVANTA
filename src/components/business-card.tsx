"use client";
import Image from "next/image";
import Link from "next/link";
import { Bookmark, MapPin, Star, Clock3, PackageCheck } from "lucide-react";
import { businessHref } from "@/lib/catalog";
import { toggleSave, useDemo } from "@/lib/demo-store";
import type { Business } from "@/lib/types";
export function SaveButton({ business }: { business: Business }) {
  const saved = useDemo().saved.includes(business.id);
  return (
    <button
      className={"save-button " + (saved ? "saved" : "")}
      aria-pressed={saved}
      aria-label={(saved ? "Unsave " : "Save ") + business.name}
      onClick={() => toggleSave(business.id)}
    >
      <Bookmark size={17} fill={saved ? "currentColor" : "none"} />
    </button>
  );
}
export function BusinessCard({ business: b }: { business: Business }) {
  const queue = b.modules.includes("queue");
  return (
    <article className="business-card">
      <div className="card-photo">
        <Link href={businessHref(b)} aria-label={"View " + b.name}>
          <Image
            src={b.image}
            alt={
              b.source === "live"
                ? b.category + " illustrative photo"
                : b.category + " interior at " + b.name
            }
            width={960}
            height={600}
          />
        </Link>
        <span
          className={"module-chip " + (queue ? "green-chip" : "purple-chip")}
        >
          {queue ? <Clock3 size={13} /> : <PackageCheck size={13} />}{" "}
          {b.source === "live"
            ? queue ? "Queue " + b.queueState : "Order tracking"
            : queue
              ? "Queue enabled"
              : "Order tracking"}
        </span>
        <SaveButton business={b} />
      </div>
      <div className="card-body">
        <div className="card-kicker">
          {b.category}
          {b.rating && (
            <span className="rating">
              <Star size={14} fill="currentColor" />
              {b.rating}
            </span>
          )}
        </div>
        <h3>
          <Link href={businessHref(b)}>{b.name}</Link>
        </h3>
        <p className="meta">
          <MapPin size={14} />
          {b.area}, Bengaluru
        </p>
        <div className="card-bottom">
          {b.source === "live" ? (
            <Link href={businessHref(b)}>{queue ? "View live queue" : "View business"}</Link>
          ) : queue ? (
            <>
              <Clock3 size={15} />
              <strong>~{b.wait} min</strong> estimated wait
            </>
          ) : (
            <>
              <PackageCheck size={15} /> Service orders available
            </>
          )}
        </div>
      </div>
    </article>
  );
}
