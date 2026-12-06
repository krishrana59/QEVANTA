import { z } from "zod";

export const crmContact = z.object({
  id: z.uuid(), name: z.string(), phone: z.string(), email: z.string(), notes: z.string(),
  revision: z.number().int(), created_at: z.string(), updated_at: z.string(), archived_at: z.string().nullable(),
});
export const crmMatches = z.array(crmContact.pick({ id: true, name: true, phone: true }).extend({ archived: z.boolean() }));
export const crmDirectory = z.object({
  total: z.number(),
  metrics: z.object({ total: z.number(), new: z.number(), returning: z.number() }),
  rows: crmContact.pick({ id: true, name: true, phone: true, email: true, archived_at: true }).extend({
    first_at: z.string(), latest_at: z.string(), visits: z.number(),
    total_orders: z.number(), outstanding_paise: z.number(), last_order_at: z.string().nullable(),
    queue_visits: z.number(), last_visit_at: z.string().nullable(),
  }).array(),
});
const activity = z.object({ kind: z.enum(["order","queue"]), id: z.uuid(), number: z.number(), at: z.string() });
export const crmHistory = z.object({ total: z.number(), rows: activity.extend({ name: z.string(), phone: z.string().nullable() }).array() });
export const measurementVersion = z.object({
  version: z.number().int(), label: z.string(), unit: z.enum(["cm","in"]), fields: z.record(z.string(),z.number()),
  notes: z.string(), updated_at: z.string(),
});
export const crmSnapshot = measurementVersion.nullable();
export const crmSnapshots = measurementVersion.extend({profile_id: z.uuid()}).array();
export const crmProfile = z.object({
  contact: crmContact,
  totals: z.object({ orders: z.number(), value: z.number(), received: z.number(), outstanding: z.number() }),
  first_at: z.string().nullable(), latest_at: z.string().nullable(), queue_count: z.number(),
  orders: z.object({ id: z.uuid(), order_no: z.number(), created_at: z.string(), description: z.string(), status: z.string(),
    estimate_paise: z.number(), balance_paise: z.number(), kind: z.string(), overdue: z.boolean(),
  }).array(),
  visits: z.object({ id: z.uuid(), number: z.number(), created_at: z.string(), service_name: z.string(), status: z.string() }).array(),
  unlinked: activity.array(),
  measurements: measurementVersion.extend({ id: z.uuid(), history: measurementVersion.array() }).array(),
  consent: z.enum(["opted_out","order_and_future","order","not_recorded"]),
});
export type CrmProfile = z.infer<typeof crmProfile>;
export type CrmContact = z.infer<typeof crmContact>;
export type Measurement = CrmProfile["measurements"][number];
export type MeasurementDraft = Pick<Measurement, "label" | "unit" | "fields" | "notes">;
export type MeasurementSelection = {profile:{id:string;version:number}} | {draft:MeasurementDraft};
export const maxOrderMeasurements = 30;

const crmDate = new Intl.DateTimeFormat("en-IN", { dateStyle: "medium", timeZone: "Asia/Kolkata" });
export function formatCrmDate(value: string | null) {
  return value ? crmDate.format(new Date(value)) : "—";
}

export function formatCrmPhone(phone: string) {
  return phone.replace(/^(\+91)([6-9][0-9]{4})([0-9]{5})$/, "$1 $2 $3");
}

export function normalizeCrmPhone(value: string) {
  const number = value.trim().replace(/[\s().-]/g, "");
  if (/^\+[1-9][0-9]{6,14}$/.test(number)) return number;
  if (/^[6-9][0-9]{9}$/.test(number)) return "+91" + number;
  if (/^91[6-9][0-9]{9}$/.test(number)) return "+" + number;
  return null;
}
