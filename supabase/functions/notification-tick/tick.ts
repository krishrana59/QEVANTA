import { createHmac } from "node:crypto";
import { runBatch, type Rpc } from "../../../worker/handlers.ts";
import { equalSecret } from "../../../worker/whatsapp.mjs";
import { inspectLivePilot, type Env } from "../../../worker/providers.ts";
import { z } from "zod";

const diagnosticHeaders = { "Cache-Control": "no-store" };

async function checkSender(env: Env, invalid: string[], send: typeof fetch) {
  const missing = invalid.filter(name =>
    ["WA_ACCESS_TOKEN", "WA_GRAPH_VERSION", "WA_PHONE_NUMBER_ID"].includes(name));
  if (missing.length)
    return Response.json({ invalid: missing }, { status: 503, headers: diagnosticHeaders });

  try {
    const response = await send(
      "https://graph.facebook.com/" + env.WA_GRAPH_VERSION + "/" + env.WA_PHONE_NUMBER_ID + "?fields=id",
      {
        method: "GET",
        redirect: "error",
        signal: AbortSignal.timeout(10000),
        headers: { Authorization: "Bearer " + env.WA_ACCESS_TOKEN },
      },
    );
    const body = await response.json().catch(() => null);
    return Response.json({
      senderReadable: response.ok && body?.id === env.WA_PHONE_NUMBER_ID,
      providerStatus: response.status,
      providerCode: Number.isSafeInteger(body?.error?.code) ? body.error.code : null,
      providerSubcode: Number.isSafeInteger(body?.error?.error_subcode) ? body.error.error_subcode : null,
    }, { headers: diagnosticHeaders });
  } catch {
    return Response.json({ senderReadable: false, providerUnavailable: true },
      { status: 502, headers: diagnosticHeaders });
  }
}

export async function tick(request: Request, env: Env, rpc: Rpc, send: typeof fetch = fetch): Promise<Response> {
  if (request.method !== "POST") return new Response(null, { status: 405 });
  const path = new URL(request.url).pathname;
  const route = path.match(/^(?:\/functions\/v1)?\/notification-tick(?:\/(diagnostics|diagnostics-sender))?\/?$/);
  if (!route && path !== "/") return new Response(null, { status: 404 });
  const diagnostic = route?.[1];
  const secret = env.NOTIFICATION_CRON_SECRET;
  const stamp = request.headers.get("x-qevanta-timestamp") ?? "";
  if (!secret || secret.length < 32 || !/^\d{10}$/.test(stamp)
    || Math.abs(Date.now() / 1000 - Number(stamp)) > 60) return new Response(null, { status: 403 });
  const scope = diagnostic ? "notification-tick:" + diagnostic : "notification-tick";
  const signature = createHmac("sha256", secret).update(scope + ":" + stamp).digest("hex");
  if (!equalSecret(request.headers.get("x-qevanta-signature"), signature)) return new Response(null, { status: 403 });
  const sandbox = env.NOTIFICATION_MODE === "sandbox" &&
    env.NOTIFICATION_LIVE_APPROVED !== "true" && !env.NOTIFICATION_LIVE_CHANNELS;
  const { invalid, pilot } = inspectLivePilot(env);
  if (diagnostic === "diagnostics-sender") return checkSender(env, invalid, send);
  if (diagnostic === "diagnostics") {
    try {
      const pilotEnabled = !!pilot && await rpc("whatsapp_pilot_can_run", { shop: pilot.businessId }) === true;
      return Response.json({ sandbox, liveReady: pilotEnabled, invalidForLive: invalid }, { headers: diagnosticHeaders });
    } catch {
      return Response.json({ liveReady: false, policyUnavailable: true }, { status: 503, headers: diagnosticHeaders });
    }
  }
  if (!sandbox && !pilot)
    return Response.json({ error: "Invalid notification configuration", invalid },
      { status: 503, headers: diagnosticHeaders });
  const shop = z.uuid().safeParse(env.WA_PILOT_BUSINESS_ID);
  async function report(worker_status: "live" | "sandbox" | "unhealthy") {
    if (!shop.success) return;
    try {
      await rpc("report_boutique_whatsapp_worker", { shop: shop.data, worker_status });
    } catch {
      console.error("boutique_whatsapp_status_unavailable");
    }
  }
  try {
    if (await rpc("reserve_notification_minute", {}) !== true)
      return Response.json({ skipped: true });
    const claimed = await runBatch(rpc, env, 5, send);
    await report(sandbox ? "sandbox" : "live");
    return Response.json({ claimed });
  } catch {
    await report("unhealthy");
    console.error("notification_tick_failed");
    return new Response("Notification tick failed", { status: 503 });
  }
}
