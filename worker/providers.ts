import { z } from "zod";

export const jobSchema = z.object({
  id: z.uuid(),
  channel: z.enum(["sms", "whatsapp", "push"]),
  phone: z.e164(),
  subscription: z
    .object({
      endpoint: z.url(),
      keys: z.object({ auth: z.string(), p256dh: z.string() }),
    })
    .nullable(),
  business: z.string(),
  reference: z.string(),
  event: z.string(),
  template: z.string(),
  detail: z.string(),
});
export type Job = z.infer<typeof jobSchema>;
export type Env = Record<string, string | undefined>;
export function liveChannels(env: Env) {
  if (
    env.NOTIFICATION_MODE !== "live" ||
    env.NOTIFICATION_LIVE_APPROVED !== "true"
  )
    return [];
  const channels =
    env.NOTIFICATION_LIVE_CHANNELS?.split(",").map((x) => x.trim()) ?? [];
  return channels.includes("whatsapp") && env.WA_ACCESS_TOKEN && env.WA_PHONE_NUMBER_ID &&
    env.WA_GRAPH_VERSION && env.WA_LANGUAGE && env.WA_APP_SECRET && env.WA_VERIFY_TOKEN
    ? ["whatsapp"] : [];
}
export type Outcome = {
  outcome: "sandbox" | "accepted" | "retry" | "failed" | "dead_letter";
  provider_ref: string | null;
  problem: string | null;
  retry_seconds: number;
};
export const result = (
  outcome: Outcome["outcome"],
  problem: string | null = null,
  provider_ref: string | null = null,
  retry_seconds = 0,
): Outcome => ({ outcome, provider_ref, problem, retry_seconds });

const labels: Record<string, string> = {
  token_created: "Your queue token has been created.",
  queue_approaching: "Your turn is approaching.",
  arrival_reminder:
    "Please plan your journey. Your approximate wait is within your travel reminder window.",
  token_called: "The business has called your token.",
  queue_paused: "The queue has paused.",
  queue_delayed: "The estimated wait has increased.",
  token_cancelled: "Your token was cancelled.",
  token_skipped: "Your token was skipped.",
  order_created: "Your service order was received.",
  expected_completion_changed: "Expected completion updated",
  order_delayed: "Your order is delayed. Current estimate",
  order_ready: "Your order is ready for pickup.",
  order_completed: "Order closed",
  service_progress: "Service update",
  repair_started: "Repair started.",
  repair_completed: "Repair completed.",
};
function parameters(job: Job) {
  return [job.business, job.reference, ...(job.detail ? [job.detail] : [])];
}
function templateMap(
  value: string | undefined,
  key: string,
): string | undefined {
  if (!value) return;
  const parsed = z.record(z.string(), z.string()).safeParse(JSON.parse(value));
  return parsed.success ? parsed.data[key] : undefined;
}
function httpError(status: number, code: unknown, after: string | null) {
  const safeCode = /^\d{1,8}$/.test(String(code)) ? " code " + code : "";
  const error = "Provider HTTP " + status + safeCode;
  const seconds =
    after && /^\d+$/.test(after)
      ? Number(after)
      : Math.ceil((Date.parse(after ?? "") - Date.now()) / 1000);
  if (status === 429 || status >= 500)
    return result(
      "retry",
      error,
      null,
      Number.isFinite(seconds) ? Math.min(86400, Math.max(0, seconds)) : 0,
    );
  return result("failed", error);
}

type Adapter = (job: Job, env: Env, send: typeof fetch) => Promise<Outcome>;
const whatsapp: Adapter = async (job, env, send) => {
  const {
    WA_ACCESS_TOKEN: token,
    WA_PHONE_NUMBER_ID: phone,
    WA_GRAPH_VERSION: version,
    WA_LANGUAGE: language,
  } = env;
  if (
    !token ||
    !phone ||
    !version ||
    !language ||
    !env.WA_APP_SECRET ||
    !env.WA_VERIFY_TOKEN
  )
    return result("sandbox", "WhatsApp credentials incomplete");
  if (!/^v\d+\.\d+$/.test(version) || !/^\d+$/.test(phone))
    return result("failed", "Invalid WhatsApp configuration");
  const name = templateMap(env.WA_TEMPLATES_JSON, job.template);
  if (!name) return result("failed", "Approved WhatsApp template missing");
  const response = await send(
    "https://graph.facebook.com/" + version + "/" + phone + "/messages",
    {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(10000),
      headers: {
        Authorization: "Bearer " + token,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        messaging_product: "whatsapp",
        to: job.phone,
        type: "template",
        biz_opaque_callback_data: job.id,
        template: {
          name,
          language: { code: language },
          components: [
            {
              type: "body",
              parameters: parameters(job).map((text) => ({
                type: "text",
                text,
              })),
            },
          ],
        },
      }),
    },
  );
  const body = await response.json().catch(() => null);
  if (!response.ok)
    return httpError(
      response.status,
      body?.error?.code,
      response.headers.get("Retry-After"),
    );
  const id = body?.messages?.[0]?.id;
  return typeof id === "string" && id
    ? result("accepted", null, id)
    : result("dead_letter", "Missing WhatsApp acknowledgement");
};

export async function dispatch(
  job: Job,
  env: Env,
  send: typeof fetch = fetch,
): Promise<Outcome> {
  if (
    env.NOTIFICATION_MODE !== "live" ||
    env.NOTIFICATION_LIVE_APPROVED !== "true" ||
    !env.NOTIFICATION_LIVE_CHANNELS?.split(",")
      .map((x) => x.trim())
      .includes(job.channel)
  )
    return result("sandbox", "Recorded in sandbox");
  if (job.channel !== "whatsapp") return result("failed", "Channel disabled");
  if (!Object.hasOwn(labels, job.event))
    return result("failed", "Unrecognized notification event");
  try {
    return await whatsapp(job, env, send);
  } catch (error) {
    if (error instanceof SyntaxError)
      return result("failed", "Invalid template configuration");
    // A lost HTTP response can follow provider acceptance. Blind replay can send twice.
    return result(
      "dead_letter",
      "Submission unconfirmed; reconcile with provider",
    );
  }
}
