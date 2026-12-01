// @ts-check
import { Buffer } from "node:buffer";
import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";
/** @typedef {import("./handlers.ts").Rpc} Rpc */
/** @param {string | null} a @param {string | undefined} b */
export function equalSecret(a, b) {
  if (!a || !b) return false;
  /** @param {string} value */
  const hash = (value) => createHash("sha256").update(value).digest();
  return timingSafeEqual(hash(a), hash(b));
}
const stops = new Set([
  "STOP",
  "STOPALL",
  "UNSUBSCRIBE",
  "CANCEL",
  "END",
  "QUIT",
]);
/**
 * @param {Rpc} rpc
 * @param {unknown} job
 * @param {string} via
 * @param {unknown} provider
 * @param {string} status
 * @param {unknown} code
 */
async function receipt(
  rpc,
  job,
  via,
  provider,
  status,
  code,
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
        type: z.string().optional(),
        context: z.object({ forwarded: z.boolean().optional(), frequently_forwarded: z.boolean().optional() }).optional(),
        text: z.object({ body: z.string() }).optional(),
      }),
    )
    .optional(),
});
/** @param {Request} request @param {import("./providers.ts").Env} env @param {Rpc} rpc */
export async function whatsappWebhook(request, env, rpc) {
  const url = new URL(request.url);
  const denied = () => new Response(null, { status: 403 });
  if (request.method === "GET") {
    return url.searchParams.get("hub.mode") === "subscribe" &&
      equalSecret(url.searchParams.get("hub.verify_token"), env.WA_VERIFY_TOKEN)
      ? new Response(url.searchParams.get("hub.challenge") ?? "", {
          headers: { "Content-Type": "text/plain" },
        })
      : denied();
  }
  if (request.method !== "POST") return new Response(null, { status: 405 });
  const limit = 256 * 1024;
  if (Number(request.headers.get("content-length")) > limit)
    return new Response(null, { status: 413 });
  const reader = request.body?.getReader();
  if (!reader) return denied();
  /** @type {Uint8Array[]} */
  const chunks = [];
  let size = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > limit) {
      await reader.cancel();
      return new Response(null, { status: 413 });
    }
    chunks.push(value);
  }
  const raw = Buffer.concat(chunks);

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
          changes: z.array(z.object({ field: z.string(), value: z.unknown() })),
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
      for (const m of item.data.messages ?? []) {
        const body = m.text?.body;
        if (m.type === "text" && !m.context?.forwarded && !m.context?.frequently_forwarded &&
            body?.startsWith("Link my WhatsApp to Qevanta account ") && body.length <= 512 &&
            /^[1-9][0-9]{6,14}$/.test(m.from)) {
          await rpc("complete_whatsapp_verification", { sender: m.from, message: body });
          continue;
        }
        if (stops.has(m.text?.body.trim().toUpperCase() ?? ""))
          await rpc("notification_stop", {
            provider_event: m.id,
            via: "whatsapp",
            sender: m.from,
          });
      }
    }
  return new Response(null, { status: 204 });
}
