import { z } from "zod";
import { supabase } from "./supabase/client";
import { serviceSchema } from "./queue/model";
import { orderTrend } from "./orders/model";
export const categories = [
  "Barber",
  "Salon",
  "Boutique & Tailoring",
  "Bike & Motorcycle Repair",
  "Appliance Repair",
  "Clinic",
  "Restaurant",
  "Other Services",
] as const;
export const discoveryCategory = {
  Barber: "Barbershops",
  Salon: "Salons",
  Clinic: "Clinics",
  Restaurant: "Restaurants",
  "Boutique & Tailoring": "Boutique & Tailoring",
  "Bike & Motorcycle Repair": "Bike repair",
  "Appliance Repair": "Appliance repair",
  "Other Services": "Other Services",
} as const satisfies Record<
  (typeof categories)[number],
  import("./types").Category
>;
export const usesQueue = (category: string) =>
  ["Barber", "Salon", "Clinic", "Restaurant"].includes(category);
export type PlatformArgs = {
  finance_overview: { shop:string; period:import("@/lib/finance").FinancePeriod; from_day?:string; to_day?:string };
  finance_list: { shop:string; view_name:"transactions" | "orders" | "customers"; filters:import("@/lib/finance").FinanceFilters };
  finance_record: { shop:string; request_key:string; details:import("@/lib/finance").FinanceWrite };
  crm_read: { shop: string; view_name: "directory" | "profile" | "history" | "snapshot" | "snapshots"; target?: string;
    search_term?: string; bucket?: string; page_no?: number; order_by?: string };
  crm_find_customers: { shop: string; number: string };
  crm_save_customer: { shop: string; target: string | null; expected: number | null;
    details: { name: string; phone: string; email: string; notes: string; shared_phone: boolean;
      history?: { kind: "order" | "queue"; id: string } } };
  crm_archive_customer: { shop: string; target: string; expected: number; archive: boolean };
  crm_save_measurement: { shop: string; target: string; profile: string | null; expected: number | null;
    details: { label: string; unit: string; fields: Record<string, number>; notes: string } };
  crm_link_history: { shop: string; target: string; kind: "order" | "queue"; activity: string };
  save_upi_qr: { shop: string; image_data: string };
  upi_dashboard: { shop: string };
  order_payments: { ticket: string; owner_view: boolean };
  report_upi_payment: {
    ticket: string;
    request_key: string;
    amount_paise: number;
    txn_ref: string | null;
  };
  review_upi_payment: { shop: string; payment: string; approve: boolean };
  platform_plans: Record<never, never>;
  tenant_workspaces: Record<never, never>;
  tenant_summary: { shop: string };
  public_business: { shop: string };
  onboard_business: { request_key: string; details: Record<string, string> };
  save_shop_profile: {
    shop: string;
    about: string;
    street: string;
    contact_info: string;
    opens_at: string | null;
    closes_at: string | null;
    zone: string;
  };
  business_analytics: { shop: string; days: number };
  owner_business_reports: { shop: string; days: number };
  change_test_plan: { shop: string; chosen: string };
  invite_staff: { shop: string; phone: string; staff_role: string };
  accept_staff: { invitation: string };
  remove_staff: { shop: string; member: string };
  platform_overview: { page_no: number };
  platform_admin_read: { section: string; search_term?: string; page_no?: number; shop?: string | null; category_filter?: string; status_filter?: string };
  platform_admin_manage_read: { view_name: string; shop?: string | null; search_term?: string; action_filter?: string; page_no?: number };
  platform_admin_change: { shop: string; operation: string; expected: Record<string, unknown>; changes: Record<string, unknown>; reason: string };
  set_suspension: { shop: string; disabled: boolean; reason: string };
};
const role = z.enum(["owner", "operator", "analyst"]);
export const plans = z.array(
  z.object({
    code: z.string(),
    title: z.string(),
    token_limit: z.number(),
    order_limit: z.number(),
    seats: z.number(),
    analytics_days: z.number(),
    custom_reminders: z.boolean(),
    price_label: z.string().nullable(),
  }),
);
export const profile = z.object({
  id: z.uuid(),
  name: z.string(),
  area: z.string(),
  category: z.string(),
  description: z.string(),
  address: z.string(),
  contact: z.string(),
  queue: z.boolean(),
  suspended: z.boolean(),
  has_queue: z.boolean().optional(),
  opens: z.string().nullable(),
  closes: z.string().nullable(),
  zone: z.string(),
  services: z.array(z.object({ name: z.string(), minutes: z.number() })),
});
export const workspaces = z.array(
  z.object({ id: z.uuid(), name: z.string(), role, suspended: z.boolean().optional() }),
);
export const summary = z.object({
  role,
  profile,
  plan: plans.element,
  catalog: serviceSchema.array(),
  usage: z.object({ tokens: z.number(), orders: z.number() }),
  staff: z.array(
    z.object({ id: z.uuid(), role, suffix: z.string().nullable() }),
  ),
  has_orders: z.boolean().optional(),
  checklist: z.record(z.string(), z.boolean()),
});
const metric = z.number().nullable(),
  series = z.record(z.string(), z.number());
export const analytics = z.object({
  days: z.number(),
  zone: z.string(),
  visits: z.number(),
  served: z.number(),
  wait: metric,
  duration: metric,
  abandonment: metric,
  no_show: metric,
  peak: metric,
  daily: series,
  weekly: series,
  orders: z.number(),
  completed: z.number(),
  overdue: z.number(),
  order_hours: metric,
  notifications: z.number(),
  unknown: z.number(),
  success: metric,
  failure: metric,
});
const reportCount = z.number().int().nonnegative();
export const ownerReports = analytics.extend({
  order_activity: z.object({
    trend: orderTrend,
    received: reportCount,
    completed: reportCount,
    average_hours: metric,
    status: z.object({ working: reportCount, ready: reportCount, complete: reportCount, overdue: reportCount }),
  }).nullable(),
  notification_trend: z.array(z.object({
    date: z.iso.date(), sent: reportCount, delivered: reportCount, failed: reportCount, unknown: reportCount,
  })),
});
export const overview = z.object({
  count: z.number(),
  tokens: z.number(),
  orders: z.number(),
  denied: z.number(),
  health: z.object({
    due: z.number(),
    failed_day: z.number(),
    worker: z.object({ recent: z.boolean() }).nullable(),
  }),
  businesses: z.array(
    z.object({
      id: z.uuid(),
      name: z.string(),
      plan: z.string(),
      profiled: z.boolean(),
      suspended: z.boolean(),
      tokens: z.number(),
      orders: z.number(),
    }),
  ),
  failures: z.array(
    z.object({
      reference: z.string(),
      business_id: z.uuid(),
      status: z.string(),
      last_error: z.string().nullable(),
    }),
  ),
  audit: z.array(
    z.object({
      id: z.number(),
      business_id: z.uuid().nullable(),
      actor: z.uuid().nullable(),
      kind: z.string(),
      detail: z.string(),
      at: z.string(),
    }),
  ),
});
export async function platform<K extends keyof PlatformArgs>(
  name: K,
  args: PlatformArgs[K],
) {
  const client = supabase();
  const restoresWorkspace = name === "tenant_workspaces" || name === "tenant_summary";
  const accessToken = restoresWorkspace ? (await client.auth.getSession()).data.session?.access_token : undefined;
  const request = client.rpc(name, args).abortSignal(AbortSignal.timeout(20000));
  // Pin this workspace read to the session we can recover if PostgREST rejects it.
  if (accessToken) request.setHeader("Authorization", "Bearer " + accessToken);
  const { data, error, status } = await request;
  if (restoresWorkspace && status === 401 && (error?.code === "PGRST301" || error?.code === "PGRST303")) {
    const current = (await client.auth.getSession()).data.session?.access_token;
    if (current && current === accessToken) await client.auth.signOut({ scope: "local" });
    throw new Error("Your session could not be restored. Sign in again or retry if you just signed in.");
  }
  if (error)
    throw new Error(
      error.message || "Workspace request could not be confirmed.",
    );
  return data;
}
export interface BillingProvider {
  mode: "test";
  change: (shop: string, plan: string) => Promise<unknown>;
}
export const billing: BillingProvider = {
  mode: "test",
  change: (shop, chosen) => platform("change_test_plan", { shop, chosen }),
};
export const shopUrl = (id: string) =>
  "/shop/?business=" + encodeURIComponent(id);
export const workspaceUrl = (id: string) =>
  "/owner/workspace/?business=" + encodeURIComponent(id);
