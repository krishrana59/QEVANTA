import { equalSecret, whatsappWebhook } from "./whatsapp.mjs";
import { alertOperations, logEvent, workerReady } from "./operations.ts";
import { z } from "zod";
import { dispatch, jobSchema, liveChannels, type Env } from "./providers.ts";

export type Rpc = (
  name: string,
  args: Record<string, unknown>,
) => Promise<unknown>;
export async function runBatch(rpc: Rpc, env: Env, batch = 40) {
  await rpc("report_notification_worker", { live_channels: liveChannels(env) });
  await rpc("scan_notifications", {});
  const leases = z
    .array(z.object({ job: z.uuid(), claim: z.uuid() }))
    .parse(await rpc("claim_notifications", { batch }));
  // Bound network concurrency. A prepared lease covers one submission only.
  let partialFailure = false;
  for (let i = 0; i < leases.length; i += 5) {
    const completed = await Promise.allSettled(
      leases.slice(i, i + 5).map(async (lease) => {
        const raw = await rpc("prepare_notification", lease);
        if (!raw) return;
        const job = jobSchema.parse(raw);
        const outcome = await dispatch(job, env);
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
