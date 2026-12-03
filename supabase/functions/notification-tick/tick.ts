import { createHmac } from "node:crypto";
import { runBatch, type Rpc } from "../../../worker/handlers.ts";
import { equalSecret } from "../../../worker/whatsapp.mjs";
import { livePilot, type Env } from "../../../worker/providers.ts";

export async function tick(request: Request, env: Env, rpc: Rpc, send: typeof fetch = fetch): Promise<Response> {
  if (request.method !== "POST") return new Response(null, { status: 405 });
  const secret = env.NOTIFICATION_CRON_SECRET;
  const stamp = request.headers.get("x-qevanta-timestamp") ?? "";
  if (!secret || secret.length < 32 || !/^\d{10}$/.test(stamp)
    || Math.abs(Date.now() / 1000 - Number(stamp)) > 60) return new Response(null, { status: 403 });
  const signature = createHmac("sha256", secret).update("notification-tick:" + stamp).digest("hex");
  if (!equalSecret(request.headers.get("x-qevanta-signature"), signature)) return new Response(null, { status: 403 });
  const sandbox = env.NOTIFICATION_MODE === "sandbox" &&
    env.NOTIFICATION_LIVE_APPROVED !== "true" && !env.NOTIFICATION_LIVE_CHANNELS;
  const pilot = sandbox ? null : livePilot(env);
  if (!sandbox && !pilot) return new Response("Invalid notification configuration", { status: 503 });
  try {
    if (await rpc("reserve_notification_minute", {}) !== true)
      return Response.json({ skipped: true });
    const claimed = await runBatch(rpc, env, 5, send);
    return Response.json({ claimed });
  } catch {
    console.error("notification_tick_failed");
    return new Response("Notification tick failed", { status: 503 });
  }
}
