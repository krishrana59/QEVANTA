import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import twilio from "twilio";
import { alertOperations, logEvent, workerReady } from "./operations";
import { z } from "zod";
import { dispatch, jobSchema, liveChannels, type Env } from "./providers";

export type Rpc = (
  name: string,
  args: Record<string, unknown>,
) => Promise<unknown>;
export function equalSecret(a: string | null, b: string | undefined) {
  if (!a || !b) return false;
  const hash = (value: string) => createHash("sha256").update(value).digest();
  return timingSafeEqual(hash(a), hash(b));
}
export async function runBatch(rpc: Rpc, env: Env) {
  await rpc("report_notification_worker", { live_channels: liveChannels(env) });
  await rpc("scan_notifications", {});
  const leases = z
    .array(z.object({ job: z.uuid(), claim: z.uuid() }))
    .parse(await rpc("claim_notifications", { batch: 40 }));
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
const stops = new Set([
  "STOP",
  "STOPALL",
  "UNSUBSCRIBE",
  "CANCEL",
  "END",
  "QUIT",
]);
async function receipt(
  rpc: Rpc,
  job: unknown,
  via: string,
  provider: unknown,
  status: unknown,
  code: unknown,
) {
  if (
    !z.uuid().safeParse(job).success ||
    typeof provider !== "string" ||
    !provider ||
    provider.length > 300
  )
    return;
  const delivery =
    status === "read"
      ? "delivered"
      : status === "undelivered"
        ? "failed"
        : status;
  if (!["sent", "failed", "delivered"].includes(String(delivery))) return;
  await rpc("notification_receipt", {
    job,
    via,
    provider_ref: provider,
    delivery,
    problem:
      delivery === "failed"
        ? /^\d{1,8}$/.test(String(code))
          ? "Provider code " + code
          : "Provider reported failure"
        : null,
  });
}
const metaValue = z.object({
  metadata: z.object({ phone_number_id: z.string() }),
  statuses: z
    .array(
      z.object({
        id: z.string(),
        status: z.string(),
        biz_opaque_callback_data: z.string().optional(),
        errors: z.array(z.object({ code: z.number() })).optional(),
      }),
    )
    .optional(),
  messages: z
    .array(
      z.object({
        id: z.string(),
        from: z.string(),
        text: z.object({ body: z.string() }).optional(),
      }),
    )
    .optional(),
});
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
  if (url.pathname === "/hooks/whatsapp" && request.method === "GET") {
    return url.searchParams.get("hub.mode") === "subscribe" &&
      equalSecret(url.searchParams.get("hub.verify_token"), env.WA_VERIFY_TOKEN)
      ? new Response(url.searchParams.get("hub.challenge") ?? "", {
          headers: { "Content-Type": "text/plain" },
        })
      : denied();
  }
  if (request.method !== "POST") return new Response(null, { status: 405 });
  const raw = Buffer.from(await request.arrayBuffer());
  if (url.pathname === "/hooks/whatsapp") {
    if (
      !env.WA_APP_SECRET ||
      !env.WA_PHONE_NUMBER_ID ||
      !equalSecret(
        request.headers.get("x-hub-signature-256"),
        "sha256=" +
          createHmac("sha256", env.WA_APP_SECRET).update(raw).digest("hex"),
      )
    )
      return denied();
    const parsed = z
      .object({
        object: z.literal("whatsapp_business_account"),
        entry: z.array(
          z.object({
            changes: z.array(
              z.object({ field: z.string(), value: z.unknown() }),
            ),
          }),
        ),
      })
      .safeParse(JSON.parse(raw.toString()));
    if (!parsed.success) return new Response(null, { status: 400 });
    for (const entry of parsed.data.entry)
      for (const change of entry.changes) {
        if (change.field !== "messages") continue;
        const item = metaValue.safeParse(change.value);
        if (
          !item.success ||
          item.data.metadata.phone_number_id !== env.WA_PHONE_NUMBER_ID
        )
          continue;
        for (const s of item.data.statuses ?? [])
          await receipt(
            rpc,
            s.biz_opaque_callback_data,
            "whatsapp",
            s.id,
            s.status,
            s.errors?.[0]?.code,
          );
        for (const m of item.data.messages ?? [])
          if (stops.has(m.text?.body.trim().toUpperCase() ?? ""))
            await rpc("notification_stop", {
              provider_event: m.id,
              via: "whatsapp",
              sender: m.from,
            });
      }
  } else if (url.pathname === "/hooks/sms") {
    if (
      !env.TWILIO_AUTH_TOKEN ||
      !env.TWILIO_ACCOUNT_SID ||
      !env.NOTIFICATION_PUBLIC_URL
    )
      return denied();
    const params = Object.fromEntries(new URLSearchParams(raw.toString()));
    const canonical = new URL(
      url.pathname + url.search,
      env.NOTIFICATION_PUBLIC_URL,
    ).href;
    if (
      !twilio.validateRequest(
        env.TWILIO_AUTH_TOKEN,
        request.headers.get("x-twilio-signature") ?? "",
        canonical,
        params,
      ) ||
      params.AccountSid !== env.TWILIO_ACCOUNT_SID
    )
      return denied();
    if (
      params.MessageSid &&
      params.From &&
      (params.OptOutType === "STOP" ||
        stops.has(params.Body?.trim().toUpperCase()))
    )
      await rpc("notification_stop", {
        provider_event: params.MessageSid,
        via: "sms",
        sender: params.From,
      });
    await receipt(
      rpc,
      url.searchParams.get("job"),
      "sms",
      params.MessageSid,
      params.MessageStatus,
      params.ErrorCode,
    );
  } else return new Response(null, { status: 404 });
  return new Response(null, { status: 204 });
}
