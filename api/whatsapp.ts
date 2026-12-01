import { whatsappWebhook } from "../worker/handlers";
import { databaseConfig } from "../worker/operations";
import { databaseRpc } from "../worker/rpc";

// Per-instance admission limit, in addition to the platform ingress limits.
const counts = new Map<string, number>();
let resetAt = 0;

const callback = {
  async fetch(request: Request): Promise<Response> {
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

export default callback;
