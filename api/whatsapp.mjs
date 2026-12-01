// @ts-check
import { Readable } from "node:stream";
import { receiveWebhook } from "../worker/webhook-handler.mjs";
export const config = { api: { bodyParser: false } };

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
  const result = await receiveWebhook(new Request(url, init), process.env, headers.get("x-vercel-forwarded-for") ?? "unknown");
  res.writeHead(result.status, Object.fromEntries(result.headers));
  res.end(await result.text());
}
