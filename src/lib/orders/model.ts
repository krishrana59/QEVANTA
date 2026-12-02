import { z } from "zod";
export const orderCategories = [
  "Boutique & Tailoring",
  "Bike & Motorcycle Repair",
  "Appliance Repair",
  "Other Service Businesses",
] as const;
export type OrderCategory = (typeof orderCategories)[number];
const category = z.enum(orderCategories);
export const workspacesSchema = z.array(
  z.object({
    business_id: z.uuid(),
    manager: z.boolean().optional(),
    can_create: z.boolean().default(false),
    name: z.string(),
    category,
    contact: z.string(),
    pickup: z.string(),
    timezone: z.string(),
    workflows: z.record(category, z.array(z.string())),
  }),
);
export type OrderWorkspace = z.infer<typeof workspacesSchema>[number];
const kind = z.enum(["working", "ready", "complete"]);
const summary = z.object({
  id: z.uuid(),
  order_no: z.number(),
  business_id: z.uuid(),
  business_name: z.string(),
  customer_name: z.string(),
  description: z.string(),
  category,
  stage: z.number(),
  status: z.string(),
  kind,
  promised_date: z.string(),
  promised_time: z.string().nullable(),
  timezone: z.string(),
  created_at: z.string(),
  completed_at: z.string().nullable(),
  estimate_paise: z.number(),
  advance_paise: z.number(),
  balance_paise: z.number(),
  revision: z.number(),
  overdue: z.boolean(),
});
export const ordersSchema = z.object({
  total: z.number(),
  counts: z.object({
    pending: z.number(),
    completed: z.number(),
    ready: z.number(),
    overdue: z.number(),
  }),
  statuses: z.array(z.string()),
  orders: z.array(summary),
});
export type OrderSummary = z.infer<typeof summary>;
export const detailSchema = summary.extend({
  owner_whatsapp_consent: z.object({ source: z.string(), at: z.string() }).nullish(),
  phone: z.string().nullable(),
  contact: z.string(),
  pickup: z.string(),
  items: z.array(z.object({ label: z.string(), detail: z.string() })),
  steps: z.array(
    z.object({
      position: z.number(),
      label: z.string(),
      kind,
      at: z.string().nullable(),
    }),
  ),
  notes: z.array(
    z.object({
      body: z.string(),
      visibility: z.enum(["internal", "customer"]),
      at: z.string(),
    }),
  ),
  promises: z.array(
    z.object({ date: z.string(), time: z.string().nullable(), at: z.string() }),
  ),
});
export type OrderDetail = z.infer<typeof detailSchema>;
export type OrderBucket = "all" | "pending" | "ready" | "completed" | "overdue";
export type OrderFilters = {
  search_text: string;
  bucket: OrderBucket;
  stage_name: string;
  due_date: string | null;
  page: number;
};
export const initialOrderFilters: OrderFilters = {
  search_text: "",
  bucket: "all",
  stage_name: "",
  due_date: null,
  page: 0,
};
export const consentSources = ["In person", "Phone call", "Written message"] as const;
export type CreateOrder = {
  whatsapp_consented_at?: string;
  whatsapp_consent_source?: (typeof consentSources)[number];
  name: string;
  phone: string;
  category: OrderCategory;
  description: string;
  date: string;
  time: string | null;
  estimate: number;
  advance: number;
  internal_note: string;
  customer_note: string;
  items: { label: string; detail: string }[];
};
export type OrderChange =
  | { action: "next" | "ready"; details: Record<string, never> }
  | { action: "delay"; details: { date: string; time: string | null; reason: string } }
  | { action: "promise"; details: { date: string; time: string | null } }
  | {
      action: "note";
      details: { visibility: "internal" | "customer"; body: string };
    };
export type OrderCommands = {
  configure_order_business: {
    shop: string;
    category_name: OrderCategory;
    contact_info: string;
    pickup_info: string;
    zone: string;
  };
  save_order_workflow: {
    shop: string;
    category_name: OrderCategory;
    labels: string[];
  };
  create_service_order: {
    shop: string;
    request_key: string;
    details: CreateOrder;
  };
  change_service_order: {
    shop: string;
    order_id: string;
    request_key: string;
    expected_revision: number;
  } & OrderChange;
};
export const currency = (paise: number) =>
  new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency: "INR",
    maximumFractionDigits: 2,
  }).format(paise / 100);
export function toPaise(input: string) {
  if (!/^\d{1,9}(\.\d{1,2})?$/.test(input))
    throw new Error("Enter a nonnegative price with up to two decimal places.");
  const [whole, fraction = ""] = input.split(".");
  return Number(whole) * 100 + Number(fraction.padEnd(2, "0"));
}
export function promiseLabel(date: string, time: string | null, zone: string) {
  return (
    new Intl.DateTimeFormat("en-IN", {
      dateStyle: "medium",
      timeZone: "UTC",
    }).format(new Date(date + "T12:00:00Z")) +
    (time ? " · " + time.slice(0, 5) : " · end of day") +
    " (" +
    zone +
    ")"
  );
}
export const timestamp = (value: string, zone: string) =>
  new Intl.DateTimeFormat("en-IN", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: zone,
  }).format(new Date(value));
