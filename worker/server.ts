import { createServer } from "node:http";
import { handle, type Rpc } from "./handlers";

const base = process.env.SUPABASE_URL,
  key = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!base || !key || (process.env.NOTIFICATION_CRON_SECRET?.length ?? 0) < 32)
  throw new Error(
    "Configure worker Supabase credentials and a scheduler secret of at least 32 characters.",
  );

const rpc: Rpc = async (name, args) => {
  const response = await fetch(new URL("/rest/v1/rpc/" + name, base), {
    method: "POST",
    redirect: "error",
    signal: AbortSignal.timeout(20000),
    headers: {
      apikey: key,
      Authorization: "Bearer " + key,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(args),
  });
  if (!response.ok) throw new Error("Database notification operation failed");
  const body = await response.text();
  return body ? JSON.parse(body) : null;
};
// A trusted ingress can impose additional per-client limits. Never trust forwarded IP headers.
const rates = new Map<string, number>();
const reset = setInterval(() => rates.clear(), 60000);
reset.unref();
let running = false;
const server = createServer(
  { requestTimeout: 15000, headersTimeout: 10000 },
  async (req, res) => {
    let holdsRun = false;
    try {
      const url = new URL(req.url ?? "/", "http://localhost");
      if (!["/run", "/hooks/whatsapp", "/hooks/sms"].includes(url.pathname)) {
        res.writeHead(404).end();
        return;
      }
      const rateKey =
        (req.socket.remoteAddress ?? "unknown") + "/" + url.pathname;
      const used = (rates.get(rateKey) ?? 0) + 1;
      if (
        used > (url.pathname === "/run" ? 20 : 600) ||
        rates.size > 10000 ||
        (url.pathname === "/run" && running)
      ) {
        res.writeHead(429, { "Retry-After": "10" }).end();
        return;
      }
      rates.set(rateKey, used);
      const chunks: Buffer[] = [];
      let size = 0;
      for await (const chunk of req) {
        size += chunk.length;
        if (size > 256 * 1024) {
          res.writeHead(413).end();
          return;
        }
        chunks.push(chunk);
      }
      if (url.pathname === "/run") {
        if (running) {
          res.writeHead(429).end();
          return;
        }
        holdsRun = running = true;
      }
      const headers = new Headers();
      for (const [k, v] of Object.entries(req.headers))
        if (typeof v === "string") headers.set(k, v);
      const response = await handle(
        new Request(url, {
          method: req.method,
          headers,
          body:
            req.method === "POST"
              ? new Uint8Array(Buffer.concat(chunks))
              : undefined,
        }),
        process.env,
        rpc,
      );
      res
        .writeHead(response.status, {
          "Content-Type": response.headers.get("Content-Type") ?? "text/plain",
          "Cache-Control": "no-store",
        })
        .end(await response.text());
    } catch {
      res.writeHead(503).end("Notification service unavailable");
    } finally {
      if (holdsRun) running = false;
    }
  },
);
server.listen(Number(process.env.PORT ?? 8787));
