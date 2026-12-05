import { z } from "zod";

export const jobSchema = z.object({
  id: z.uuid(),
  event_created_at: z.iso.datetime({ offset: true }).nullish(),
  business_id: z.uuid().optional(),
  pilot_authorized: z.boolean().optional(),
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
  boutique: z.object({
    customer: z.string(), expected: z.string().nullable(),
    previous: z.string().nullable(), revised: z.string().nullable(),
  }).optional(),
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
const boutiqueTemplates: Record<string,string> = {
  "boutique.order_created": "order_confirmed",
  "boutique.stitching_started": "boutique_stitching_started",
  "boutique.order_ready": "boutique_order_ready",
  "boutique.order_collected": "boutique_order_collected",
  "boutique.order_delayed": "boutique_order_delayed",
};
type Pilot = { businessId: string; cutoff: number };

export function inspectLivePilot(env: Env) {
  const business = z.uuid().safeParse(env.WA_PILOT_BUSINESS_ID);
  const activation = z.iso.datetime({ precision: 0 }).safeParse(env.WA_PILOT_ACTIVATED_AT);
  const invalid: string[] = [];
  if (env.NOTIFICATION_MODE !== "live") invalid.push("NOTIFICATION_MODE");
  if (env.NOTIFICATION_LIVE_APPROVED !== "true") invalid.push("NOTIFICATION_LIVE_APPROVED");
  if (env.NOTIFICATION_LIVE_CHANNELS !== "whatsapp") invalid.push("NOTIFICATION_LIVE_CHANNELS");
  if (!business.success) invalid.push("WA_PILOT_BUSINESS_ID");
  if (!activation.success) invalid.push("WA_PILOT_ACTIVATED_AT");
  if (!/^v[1-9]\d*\.\d+$/.test(env.WA_GRAPH_VERSION ?? "")) invalid.push("WA_GRAPH_VERSION");
  if (!/^[1-9]\d*$/.test(env.WA_PHONE_NUMBER_ID ?? "")) invalid.push("WA_PHONE_NUMBER_ID");
  if (!["en", "en_US", "en_GB"].includes(env.WA_LANGUAGE ?? "")) invalid.push("WA_LANGUAGE");
  for (const name of ["WA_ACCESS_TOKEN", "WA_APP_SECRET", "WA_VERIFY_TOKEN"]) {
    const value = env[name];
    if (!value?.trim() || value !== value.trim()) invalid.push(name);
  }

  try {
    const mappings = z.record(z.string(), z.string().regex(/^[a-z0-9_]+$/)).parse(JSON.parse(env.WA_TEMPLATES_JSON ?? ""));
    if (Object.entries(boutiqueTemplates).some(([event, name]) => mappings[event] !== name))
      invalid.push("WA_TEMPLATES_JSON");
  } catch {
    invalid.push("WA_TEMPLATES_JSON");
  }

  const pilot: Pilot | null = invalid.length === 0 && business.success && activation.success
    ? { businessId: business.data.toLowerCase(), cutoff: Date.parse(activation.data) }
    : null;
  return { invalid, pilot };
}

export function livePilot(env: Env): Pilot | null {
  return inspectLivePilot(env).pilot;
}

function parameters(job: Job): string[] | null {
  if (job.event.startsWith("boutique.")) {
    const data = job.boutique;
    if (!data || job.template !== job.event || !Object.hasOwn(boutiqueTemplates,job.event)
        || !data.customer.trim() || !job.business.trim() || !job.reference.trim()) return null;
    const common = [data.customer,job.business,job.reference];
    if (job.event === "boutique.order_created" || job.event === "boutique.stitching_started")
      return data.expected && z.iso.date().safeParse(data.expected).success ? [...common,data.expected] : null;
    if (job.event === "boutique.order_delayed")
      return data.previous && data.revised && z.iso.date().safeParse(data.previous).success
        && z.iso.date().safeParse(data.revised).success && data.revised >= data.previous
        ? [...common,data.previous,data.revised] : null;
    return common;
  }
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
  if (status >= 500) return result("dead_letter", error + "; reconcile with provider");
  if (status === 429)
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
  const expected = boutiqueTemplates[job.event];
  if (expected ? name !== expected : Object.values(boutiqueTemplates).includes(name))
    return result("failed", "WhatsApp template does not match this event");
  const bodyParameters = parameters(job);
  if (!bodyParameters) return result("failed", "Boutique template information incomplete");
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
              parameters: bodyParameters.map((text) => ({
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
  if (job.event.startsWith("boutique.") && !parameters(job))
    return result("failed", "Boutique template information incomplete");
  if (
    env.NOTIFICATION_MODE !== "live" ||
    env.NOTIFICATION_LIVE_APPROVED !== "true" ||
    !env.NOTIFICATION_LIVE_CHANNELS?.split(",")
      .map((x) => x.trim())
      .includes(job.channel)
  )
    return result("sandbox", "Recorded in sandbox");
  if (job.channel !== "whatsapp") return result("failed", "Channel disabled");
  const pilot = livePilot(env);
  if (!pilot) return result("failed", "Invalid WhatsApp pilot configuration");
  if (job.business_id !== pilot.businessId || job.pilot_authorized !== true)
    return result("sandbox", "Outside approved WhatsApp pilot");
  if (!job.event_created_at || !(Date.parse(job.event_created_at) > pilot.cutoff))
    return result("sandbox", "Event outside approved activation window");
  if (!Object.hasOwn(labels, job.event) && !Object.hasOwn(boutiqueTemplates,job.event))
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
