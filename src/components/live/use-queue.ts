"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  liveConfigured,
  loadDirectory,
  loadSnapshot,
  supabase,
} from "@/lib/supabase/client";
import { useQueueSession } from "./session";
type Result<T> = { key: string; data: T; received: number };
export function useResource<T>(
  resource: string,
  shop: string | null,
  load: () => Promise<T>,
  watchQueue = true,
) {
  const { user, ready } = useQueueSession();
  const key = resource + ":" + (user?.id ?? "public");
  const [value, setValue] = useState<Result<T> | null>(null);
  const [failure, setFailure] = useState({ key: "", message: "" });
  const [stream, setStream] = useState({ key: "", online: false });
  const refreshRef = useRef(() => {});
  const refresh = useCallback(() => refreshRef.current(), []);
  useEffect(() => {
    if (!liveConfigured || !ready) return;
    let active = true,
      running = false,
      again = false;
    async function read() {
      if (!active) return;
      if (running) {
        again = true;
        return;
      }
      running = true;
      try {
        const data = await load();
        if (active) {
          setValue({ key, data, received: Date.now() });
          setFailure({ key, message: "" });
        }
      } catch (e) {
        if (active)
          setFailure({
            key,
            message: e instanceof Error ? e.message : "Queue unavailable",
          });
      } finally {
        running = false;
        if (again && active) {
          again = false;
          void read();
        }
      }
    }
    refreshRef.current = () => {
      void read();
    };
    void read();
    const client = supabase();
    const channel = watchQueue
      ? client
          .channel("queue-" + crypto.randomUUID())
          .on(
            "postgres_changes",
            {
              event: "*",
              schema: "public",
              table: "queues",
              ...(shop ? { filter: "business_id=eq." + shop } : {}),
            },
            () => void read(),
          )
          .subscribe((status) => {
            if (!active) return;
            setStream({ key, online: status === "SUBSCRIBED" });
            if (status === "SUBSCRIBED") void read();
          })
      : null;
    const timer = window.setInterval(() => {
      if (!document.hidden) void read();
    }, 30000);
    window.addEventListener("online", read);
    document.addEventListener("visibilitychange", read);
    return () => {
      active = false;
      refreshRef.current = () => {};
      clearInterval(timer);
      window.removeEventListener("online", read);
      document.removeEventListener("visibilitychange", read);
      if (channel) void client.removeChannel(channel);
    };
  }, [key, load, ready, shop, watchQueue]);
  return {
    data: value?.key === key ? value.data : null,
    received: value?.received ?? 0,
    error: failure.key === key ? failure.message : "",
    online: stream.key === key && stream.online,
    refresh,
  };
}
export function useDirectory() {
  return useResource("directory", null, loadDirectory);
}
export function useShop(shop: string, page = 0, guest = false) {
  const load = useCallback(() => loadSnapshot(shop, page, guest), [shop, page, guest]);
  return useResource(shop + "/" + page, shop, load);
}
export function useCommand(refresh: () => void) {
  const [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const running = useRef(false);
  async function run(operation: () => Promise<unknown>) {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setError("");
    try {
      await operation();
    } catch (e) {
      setError(
        e instanceof Error
          ? e.message
          : "Request failed. Check your connection.",
      );
    } finally {
      refresh();
      running.current = false;
      setBusy(false);
    }
  }
  return { busy, error, run };
}
