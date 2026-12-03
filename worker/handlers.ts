import { equalSecret, whatsappWebhook } from "./whatsapp.mjs";
import { alertOperations, logEvent, workerReady } from "./operations.ts";
import { z } from "zod";
import { dispatch, jobSchema, livePilot, type Env } from "./providers.ts";

export type Rpc = (
  name: string,
  args: Record<string, unknown>,
) => Promise<unknown>;
export async function runBatch(rpc: Rpc, env: Env, batch = 40, send: typeof fetch = fetch) {
  const live = env.NOTIFICATION_MODE === "live";
  if (live && !livePilot(env)) throw new Error("Invalid WhatsApp pilot configuration");
  // A restricted pilot never advertises general live availability.
  await rpc("report_notification_worker", { live_channels: [] });
  await rpc("scan_notifications", {});
  const leases = z
    .array(z.object({ job: z.uuid(), claim: z.uuid() }))
    .parse(await rpc("claim_notifications", { batch }));
  // Bound network concurrency. A prepared lease covers one submission only.
  let partialFailure = false;
  for (let i = 0; i < leases.length; i += 5) {
    const completed = await Promise.allSettled(
      leases.slice(i, i + 5).map(async (lease) => {
        const raw = await rpc(live ? "prepare_pilot_notification" : "prepare_notification", lease);
        if (!raw) return;
        const job = jobSchema.parse(raw);
        const outcome = await dispatch(job, env, send);
        await rpc("finish_notification", { ...lease, ...outcome });
        if (outcome.outcome === "failed" || outcome.outcome === "dead_letter")
          await alertOperations("notification_failure", env);
      }),
    );
    if (completed.some((r) => r.status === "rejected")) partialFailure = true;
  }
  if (partialFailure)
    throw new Error("Notification batch partially unavailable");
  return leases.length;
}
export async function sendTestConfirmation(rpc: Rpc, env: Env, order: string, send: typeof fetch = fetch) {
  const pilot = livePilot(env);
  if (!pilot || env.WA_TEST_PHONE !== pilot.phone)
    throw new Error("Configure the approved pilot and matching test recipient first.");
  const leases = z.array(z.object({ job: z.uuid(), claim: z.uuid() })).parse(
    await rpc("claim_whatsapp_confirmation", { target_order: z.uuid().parse(order), authorized_phone: pilot.phone }),
  );
  if (!leases.length) throw new Error("No eligible pending confirmation.");
  const lease = leases[0];
  const prepared = await rpc("prepare_pilot_notification", lease);
  if (!prepared) throw new Error("Confirmation no longer eligible.");
  const job = jobSchema.parse(prepared);
  if (!["order_created", "boutique.order_created"].includes(job.event)) throw new Error("Confirmation event mismatch.");
  const outcome = await dispatch(job, env, send);
  await rpc("finish_notification", { ...lease, ...outcome });
  return outcome.outcome;
}

export async function handle(request: Request, env: Env, rpc: Rpc) {
  const url = new URL(request.url),
    denied = () => new Response(null, { status: 403 });
  if (url.pathname === "/healthz" && request.method === "GET")
    return Response.json({ status: "up" });
  if (url.pathname === "/readyz" && request.method === "GET") {
    const ready = workerReady(await rpc("platform_health", {}));
    return Response.json(
      { status: ready ? "ready" : "unready" },
      { status: ready ? 200 : 503 },
    );
  }
  if (url.pathname === "/run" && request.method === "POST") {
    if (
      !equalSecret(
        request.headers.get("authorization"),
        env.NOTIFICATION_CRON_SECRET &&
          "Bearer " + env.NOTIFICATION_CRON_SECRET,
      )
    )
      return denied();
    const claimed = await runBatch(rpc, env);
    const health = await rpc("platform_health", {});
    if (
      z.object({ failed_day: z.number().positive() }).safeParse(health).success
    )
      await alertOperations("notification_failure", env);
    logEvent("scheduler_run", { claimed });
    return Response.json({ claimed });
  }
  if (url.pathname === "/hooks/whatsapp")
    return whatsappWebhook(request, env, rpc);
  return new Response(null, { status: 404 });
}
