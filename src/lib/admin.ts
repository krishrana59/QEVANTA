import { z } from "zod";
import { supabase } from "./supabase/client";
import type { PlatformArgs } from "./platform";

const date = z.string().nullable();
const count = z.number().int().nonnegative();
const mode = z.enum(["live", "sandbox", "unhealthy"]).nullable();
const counts = z.object({ sent: count, delivered: count, pending: count, failed: count, blocked: count });
const worker = z.object({ name: z.string(), paused: z.boolean(), mode, checked_at: date });

export const healthSchema = z.object({
  observed_at: z.string(),
  scheduler: z.object({
    state: z.enum(["dispatching", "disabled", "unhealthy", "unavailable"]),
    last_dispatch: date,
  }),
  admitted_at: date,
  worker_checked_at: date,
  business_workers: worker.array(),
  pending: count,
  due: count,
  oldest_due: date,
  failed_day: count,
});
const overview = z.object({
  businesses: count, active: count, suspended: count, owners: count, orders: count, tokens: count,
  categories: z.object({ category: z.string(), total: count }).array(),
  trend: z.object({ day: z.string(), registrations: count, orders: count, tokens: count }).array(),
  health: healthSchema,
});
const business = z.object({
  name: z.string(), category: z.string(), registered_at: date, suspended: z.boolean().nullable(),
  active_orders: count, active_tokens: count,
});
const directory = z.object({ observed_at: z.string(), total: count, rows: business.extend({ id: z.uuid() }).array() });
const usage = z.object({
  id: z.uuid(), name: z.string(), provisioned: z.boolean(), paused: z.boolean().nullable(), automatic_enrollment: z.boolean().nullable(),
  worker_mode: mode, worker_checked_at: date,
  daily_attempt_limit: count.nullable(), monthly_reservation_limit_paise: count.nullable(), attempt_reservation_paise: count.nullable(),
  daily_attempts: count, daily_limited: count, monthly_reserved_paise: count, delivered: count, eligible_utility: count, eligible_today: count,
});
const messagingList = z.object({ observed_at: z.string(), total: count, rows: usage.array() });
const billing = messagingList.extend({ eligible_today: count, eligible_month: count, monthly_reserved_paise: count });
const whatsapp = messagingList.extend({
  observed_at: z.string(),
  today: counts,
  month: counts,
  errors: z.object({ name: z.string(), at: z.string(), status: z.enum(["failed", "dead_letter"]), issue: z.string() }).array(),
});
const policy = z.object({
  enabled: z.boolean(), paused: z.boolean(), automatic_enrollment: z.boolean(), daily_limit: count.nullable(),
  monthly_limit_paise: count.nullable(), event_floor: date,
});
const auditActions = ["suspend","reactivate","enable","disable","enrollment","limits","pause","resume"] as const;
export const adminActions = {
  suspend: "Suspend business", reactivate: "Reactivate business", enable: "Enable WhatsApp", disable: "Disable WhatsApp",
  enrollment: "Change automatic enrollment", limits: "Update limits", pause: "Emergency pause", resume: "Resume delivery",
} satisfies Record<typeof auditActions[number], string>;
export type AdminAction = keyof typeof adminActions;
const management = z.object({
  observed_at: z.string(), name: z.string(), suspended: z.boolean(), owner_enabled: z.boolean(), policy: policy.nullable(),
  daily_attempts: count, monthly_reserved_paise: count,
});
const audit = z.object({
  observed_at: z.string(), total: count, rows: z.object({
    id: count, actor: z.uuid(), actor_email: z.string(), business_id: z.uuid(), business_name: z.string(),
    action: z.enum(auditActions), previous: z.record(z.string(),z.unknown()), current_value: z.record(z.string(),z.unknown()),
    reason: z.string(), recorded_at: z.string(),
  }).array(),
});
export const adminSchemas = {
  access: z.literal(true),
  overview,
  businesses: directory,
  business: business.extend({ observed_at: z.string(), orders: count, tokens: count,
    owner_name: date, owner_email: date, owner_phone: date, business_phone: date }).nullable(),
  health: healthSchema,
  whatsapp,
  billing,
  management: management.nullable(),
  audit,
};
export type AdminHealth = z.infer<typeof healthSchema>;
export type AdminOverview = z.infer<typeof overview>;
export type AdminBusiness = z.infer<typeof business>;
export type AdminUsage = z.infer<typeof usage>;
export type AdminCounts = z.infer<typeof counts>;
export type AdminManagement = z.infer<typeof management>;

export async function readAdmin<K extends keyof typeof adminSchemas>(
  section: K,
  params: Omit<PlatformArgs["platform_admin_read"], "section">,
  signal: AbortSignal,
): Promise<z.output<(typeof adminSchemas)[K]>> {
  const client = supabase();
  const request = section === "business" || section === "management" || section === "audit"
    ? client.rpc("platform_admin_manage_read", {
        view_name: section === "management" ? "whatsapp" : section, shop: params.shop, page_no: params.page_no,
        search_term: params.search_term, action_filter: params.status_filter,
      })
    : client.rpc("platform_admin_read", { section, ...params });
  const { data, error } = await request.abortSignal(AbortSignal.any([signal, AbortSignal.timeout(15000)]));
  if (error) {
    if (error.code === "42501") throw new Error("Platform administrator access is required.");
    throw new Error("Admin data could not be loaded.");
  }
  return adminSchemas[section].parse(data) as z.output<(typeof adminSchemas)[K]>;
}

export async function changeAdmin(
  shop: string, operation: AdminAction, expected: Record<string, unknown>, changes: Record<string, unknown>, reason: string,
) {
  const { error } = await supabase().rpc("platform_admin_change", { shop,operation,expected,changes,reason })
    .abortSignal(AbortSignal.timeout(15000));
  if (error) {
    if (error.code === "42501") throw new Error("Platform administrator access is required.");
    if (error.code === "40001") throw new Error("Settings changed since the last read. Refresh data and try again.");
    if (error.code === "22023") throw new Error(error.message);
    throw new Error("The change could not be confirmed. Refresh data before retrying.");
  }
}
