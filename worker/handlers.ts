import { equalSecret, whatsappWebhook } from "./whatsapp.mjs";
import { alertOperations, logEvent, workerReady } from "./operations.ts";
import { z } from "zod";
import { dispatch, jobSchema, livePilot, type Env } from "./providers.ts";

export type Rpc = (
  name: string,
  args: Record<string, unknown>,
) => Promise<unknown>;
type Lease = { job: string; claim: string };

function prepare(rpc: Rpc, lease: Lease, pilot: ReturnType<typeof livePilot>) {
  return pilot
    ? rpc("prepare_boutique_pilot_notification", {
        ...lease, shop: pilot.businessId, activated_after: new Date(pilot.cutoff).toISOString(),
      })
    : rpc("prepare_notification", lease);
}

export async function runBatch(rpc: Rpc, env: Env, batch = 40, send: typeof fetch = fetch) {
  const pilot = livePilot(env);
  if (env.NOTIFICATION_MODE === "live" && !pilot) throw new Error("Invalid WhatsApp pilot configuration");
  // A restricted pilot never advertises general live availability.
  await rpc("report_notification_worker", { live_channels: [] });
  if (pilot && await rpc("whatsapp_pilot_can_run", { shop: pilot.businessId }) !== true) return 0;
  await rpc("scan_notifications", {});
  const leases = z
    .array(z.object({ job: z.uuid(), claim: z.uuid() }))
    .parse(await rpc("claim_notifications", { batch }));
  // Bound network concurrency. A prepared lease covers one submission only.
  let partialFailure = false;
  for (let i = 0; i < leases.length; i += 5) {
    const completed = await Promise.allSettled(
      leases.slice(i, i + 5).map(async (lease) => {
        const raw = await prepare(rpc, lease, pilot);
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
  const phone = z.e164().safeParse(env.WA_TEST_PHONE);
  if (!pilot || !phone.success)
    throw new Error("Configure the approved pilot and test recipient first.");
  const leases = z.array(z.object({ job: z.uuid(), claim: z.uuid() })).parse(
    await rpc("claim_boutique_pilot_confirmation", {
      target_order: z.uuid().parse(order), authorized_phone: phone.data, shop: pilot.businessId,
    }),
  );
  if (!leases.length) throw new Error("No eligible pending confirmation.");
  const lease = leases[0];
  const prepared = await prepare(rpc, lease, pilot);
  if (!prepared) throw new Error("Confirmation no longer eligible.");
  const job = jobSchema.parse(prepared);
  if (job.phone !== phone.data) throw new Error("Confirmation recipient mismatch.");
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
