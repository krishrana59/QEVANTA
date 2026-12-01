import { z } from "zod";
import type { Env } from "./providers";
const healthSchema = z.object({
  schema: z.literal(5),
  migrated: z.literal(true),
  worker: z.object({ recent: z.boolean() }).nullable(),
  failed_day: z.number(),
  due: z.number(),
});
export function workerReady(snapshot: unknown) {
  const checked = healthSchema.safeParse(snapshot);
  return checked.success && checked.data.worker?.recent === true;
}
export function databaseConfig(env: Env) {
  const url = new URL(env.SUPABASE_URL ?? "invalid:");
  if (
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    url.pathname !== "/" ||
    !["https:", "http:"].includes(url.protocol) ||
    (url.protocol === "http:" &&
      !["127.0.0.1", "localhost", "[::1]"].includes(url.hostname))
  )
    throw new Error("Set a valid HTTPS Supabase origin or loopback test URL.");
  if (!env.SUPABASE_SERVICE_ROLE_KEY)
    throw new Error("Worker database key missing.");
  return { base: url.origin, key: env.SUPABASE_SERVICE_ROLE_KEY };
}
export function validateWorkerEnv(env: Env) {
  const db = databaseConfig(env);
  if ((env.NOTIFICATION_CRON_SECRET?.length ?? 0) < 32)
    throw new Error("Worker credentials or scheduler secret missing.");
  const port = Number(env.PORT ?? 8787);
  if (!Number.isInteger(port) || port < 1 || port > 65535)
    throw new Error("Invalid worker port.");
  if (
    env.NOTIFICATION_MODE &&
    !["live", "sandbox"].includes(env.NOTIFICATION_MODE)
  )
    throw new Error("Invalid notification mode.");
  if (env.OPS_ALERT_URL && new URL(env.OPS_ALERT_URL).protocol !== "https:")
    throw new Error("Alert receiver requires HTTPS.");
  return { ...db, port };
}
export function logEvent(
  event: string,
  values: Record<string, number | string | boolean> = {},
) {
  console.log(
    JSON.stringify({ time: new Date().toISOString(), event, ...values }),
  );
}
const lastAlert = new Map<string, number>();
export async function alertOperations(
  event: "notification_failure" | "worker_failure",
  env: Env,
) {
  logEvent(event, { level: "error" });
  if (!env.OPS_ALERT_URL || Date.now() - (lastAlert.get(event) ?? 0) < 300000)
    return;
  lastAlert.set(event, Date.now());
  try {
    const response = await fetch(env.OPS_ALERT_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      redirect: "error",
      signal: AbortSignal.timeout(3000),
      body: JSON.stringify({ service: "queueless-worker", event }),
    });
    if (!response.ok)
      logEvent("alert_receiver_failed", { status: response.status });
  } catch {
    logEvent("alert_receiver_unavailable");
  }
}
