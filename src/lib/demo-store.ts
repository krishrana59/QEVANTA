"use client";
import { useSyncExternalStore } from "react";
import { businesses, customerId, initialState } from "./catalog";
import type {
  Activity,
  Business,
  DemoState,
  EntryStatus,
  Module,
  Service,
} from "./types";
const key = "queueless.demo.v1";
let snapshot = initialState;
let lastRaw: string | null | undefined;
let memoryOnly = false;
const eventName = "queueless-change";
function read(): DemoState {
  if (memoryOnly) return snapshot;
  try {
    const raw = localStorage.getItem(key);
    if (raw === lastRaw) return snapshot;
    lastRaw = raw;
    const value = raw ? (JSON.parse(raw) as Partial<DemoState>) : null;
    snapshot =
      value?.version === 1 &&
      Array.isArray(value.activities) &&
      Array.isArray(value.businesses) &&
      Array.isArray(value.saved)
        ? { ...(value as DemoState), businesses: value.businesses.map(b => ["Boutiques","Tailors"].includes(b.category) ? { ...b, category: "Boutique & Tailoring" } : b) }
        : initialState;
  } catch {
    snapshot = initialState;
  }
  return snapshot;
}
function subscribe(fn: () => void) {
  window.addEventListener(eventName, fn);
  window.addEventListener("storage", fn);
  return () => {
    window.removeEventListener(eventName, fn);
    window.removeEventListener("storage", fn);
  };
}
function commit(change: (state: DemoState) => DemoState) {
  snapshot = change(read());
  try {
    lastRaw = JSON.stringify(snapshot);
    localStorage.setItem(key, lastRaw);
  } catch {
    memoryOnly = true;
  }
  window.dispatchEvent(new Event(eventName));
}
async function update(change: (state: DemoState) => DemoState) {
  // Serialize the read-modify-write cycle across tabs when storage is shared.
  if (navigator.locks) {
    await navigator.locks.request(key, () => commit(change));
  } else {
    commit(change);
  }
}
export function useDemo() {
  return useSyncExternalStore(subscribe, read, () => initialState);
}
export function allBusinesses(state: DemoState) {
  return [...businesses, ...state.businesses];
}
export function toggleSave(id: string) {
  update((s) => ({
    ...s,
    saved: s.saved.includes(id)
      ? s.saved.filter((v) => v !== id)
      : [...s.saved, id],
  }));
}
export function registerBusiness(b: Business) {
  return update((s) => ({ ...s, businesses: [...s.businesses, b] }));
}
export function isActive(a: Activity) {
  return a.status !== "Completed" && a.status !== "Cancelled";
}
export function createActivity(b: Business, service: Pick<Service, "name">, module: Module) {
  if (!b.modules.includes(module)) return;
  return update((s) => {
    if (
      module === "queue" &&
      s.activities.some(
        (a) =>
          a.businessId === b.id &&
          a.customerId === customerId &&
          a.module === "queue" &&
          isActive(a),
      )
    )
      return s;
    const number =
      s.activities.filter((a) => a.businessId === b.id && a.module === module)
        .length + 1;
    const activity: Activity = {
      id: crypto.randomUUID(),
      businessId: b.id,
      customerId,
      customer: "You",
      service: service.name,
      module,
      status: module === "queue" ? "Waiting" : "Received",
      token: (module === "queue" ? "A" : "S") + String(number).padStart(3, "0"),
      created: Date.now(),
    };
    return { ...s, activities: [...s.activities, activity] };
  });
}
const nextStatus: Partial<Record<EntryStatus, EntryStatus>> = {
  Waiting: "Serving",
  Serving: "Completed",
  Received: "In progress",
  "In progress": "Ready",
  Ready: "Completed",
};
export function advance(businessId: string, id: string, expected: EntryStatus) {
  return update((s) => {
    const entry = s.activities.find(
      (a) => a.id === id && a.businessId === businessId,
    );
    const targetStatus = nextStatus[expected];
    if (!entry || entry.status !== expected || !targetStatus) return s;
    if (expected === "Waiting") {
      const queue = s.activities.filter(
        (a) =>
          a.businessId === businessId && a.module === "queue" && isActive(a),
      );
      if (queue[0]?.id !== id || queue.some((a) => a.status === "Serving"))
        return s;
    }
    return {
      ...s,
      activities: s.activities.map((a) =>
        a.id === id ? { ...a, status: targetStatus } : a,
      ),
    };
  });
}
export function cancelActivity(id: string) {
  update((s) => ({
    ...s,
    activities: s.activities.map((a) =>
      a.id === id && a.customerId === customerId && a.status === "Waiting"
        ? { ...a, status: "Cancelled" }
        : a,
    ),
  }));
}
