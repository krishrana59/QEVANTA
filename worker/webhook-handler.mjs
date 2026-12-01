// @ts-check
import { whatsappWebhook } from "./whatsapp.mjs";
import { databaseConfig, databaseRpc } from "./rpc.mjs";
// Per-instance admission limit, in addition to the platform ingress limits.
/** @type {Map<string, number>} */
const counts = new Map();
let resetAt = 0;

/** @param {Request} request @param {import("./providers").Env} env @param {string} ip */
export async function receiveWebhook(request, env, ip) {
  const now = Date.now();
  if (now >= resetAt) {
    counts.clear();
    resetAt = now + 60_000;
  }

  const count = counts.get(ip) ?? 0;
  if (count >= 600 || (!count && counts.size >= 10_000))
    return new Response(null, {
      status: 429,
      headers: { "Retry-After": "60", "Cache-Control": "no-store" },
    });
  counts.set(ip, count + 1);
  try {
    const response = await whatsappWebhook(
      request,
      env,
      (name, args) => {
        const { base, key } = databaseConfig(env);
        return databaseRpc(base, key)(name, args);
      },
    );
    response.headers.set("Cache-Control", "no-store");
    return response;
  } catch {
    // Meta can retry transient database failures. Never log payloads or secrets.
    return new Response(null, {
      status: 503,
      headers: { "Cache-Control": "no-store" },
    });
  }
}

