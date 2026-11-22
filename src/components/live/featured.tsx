"use client";
import { useDirectory } from "./use-queue";
import { listing } from "./listing";
import { BusinessCard } from "../business-card";
import { EmptyState } from "../ui";
import { LoadProblem } from "./queue-ui";
export function LiveFeatured() {
  const directory = useDirectory();
  if (directory.error)
    return <LoadProblem message={directory.error} retry={directory.refresh} />;
  if (!directory.data)
    return <p role="status">Loading neighborhood businesses…</p>;
  return directory.data.length ? (
    <div className="cards">
      {directory.data.slice(0, 3).map((b) => (
        <BusinessCard key={b.id} business={listing(b)} />
      ))}
    </div>
  ) : (
    <EmptyState title="No registered businesses yet" />
  );
}
