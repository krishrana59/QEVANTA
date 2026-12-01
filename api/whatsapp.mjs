// @ts-check
import { Readable } from "node:stream";
import { whatsappWebhook } from "../worker/whatsapp.mjs";
import { databaseConfig, databaseRpc } from "../worker/rpc.mjs";
export const config = { api: { bodyParser: false } };

// Per-instance admission limit, in addition to the platform ingress limits.
/** @type {Map<string, number>} */
const counts = new Map();
let resetAt = 0;

const callback = {
  /** @param {Request} request */
  async fetch(request) {
    const now = Date.now();
    if (now >= resetAt) {
      counts.clear();
      resetAt = now + 60_000;
    }
    const ip = request.headers.get("x-vercel-forwarded-for") ?? "unknown";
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
        process.env,
        (name, args) => {
          const { base, key } = databaseConfig(process.env);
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
  },
};

/** @param {import("node:http").IncomingMessage} req @param {import("node:http").ServerResponse} res */
export default async function handler(req, res) {
  const headers = new Headers();
  for (const [key, value] of Object.entries(req.headers)) {
    if (typeof value === "string") headers.set(key, value);
  }
  // Only the query string is used for Meta's verification handshake.
  const url = new URL("/hooks/whatsapp", "https://www.qevanta.in");
  url.search = new URL(req.url ?? "/", url).search;
  /** @type {RequestInit & {duplex?: "half"}} */
  const init = { method: req.method, headers };
  if (req.method === "POST") {
    init.body = /** @type {ReadableStream<Uint8Array>} */ (Readable.toWeb(req));
    init.duplex = "half";
  }
  const result = await callback.fetch(new Request(url, init));
  res.writeHead(result.status, Object.fromEntries(result.headers));
  res.end(await result.text());
}
