import { z } from "zod";
import { categories } from "../types";
export const shopSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  area: z.string(),
  category: z.enum(categories),
});
export const stateSchema = z.enum(["open", "paused", "closed"]);
export const serviceSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  minutes: z.number(),
  price: z.number(),
  available: z.boolean(),
});
export const directorySchema = z.array(
  shopSchema.extend({
    state: stateSchema.nullable(),
    queue_primary: z.boolean().optional(),
    owned: z.boolean(),
    visited: z.boolean(),
    active_visit: z.boolean(),
    services: z.array(serviceSchema),
  }),
);
export const settingsSchema = z.object({
  business_id: z.uuid(),
  state: stateSchema,
  capacity: z.number(),
  providers: z.number(),
  grace_minutes: z.number(),
  opens: z.string(),
  closes: z.string(),
  timezone: z.string(),
  revision: z.number(),
});
export const jobSchema = z.object({
  number: z.number(),
  minutes: z.number(),
  status: z.enum(["waiting", "called", "serving"]),
  started_at: z.string().nullable(),
  skip_after: z.string().nullable(),
});
const tokenSchema = z.object({
  id: z.uuid(),
  number: z.number(),
  service_name: z.string(),
  customer_name: z.string().nullish(),
  status: z.enum([
    "waiting",
    "called",
    "serving",
    "completed",
    "skipped",
    "cancelled",
  ]),
  minutes: z.number(),
  arrival: z.enum(["remote", "on_way", "arrived"]),
  skip_after: z.string().nullable(),
  started_at: z.string().nullable(),
  ended_at: z.string().nullable(),
  mine: z.boolean(),
});
export const snapshotSchema = z.object({
  business: shopSchema,
  queue: settingsSchema,
  owner: z.boolean(),
  manager: z.boolean().nullish(),
  within_hours: z.boolean(),
  server_time: z.string(),
  services: z.array(serviceSchema),
  workload: z.array(jobSchema),
  tokens: z.array(tokenSchema),
  history: z.array(tokenSchema),
  history_count: z.number(),
});
export type Shop = z.infer<typeof directorySchema>[number];
export type Snapshot = z.infer<typeof snapshotSchema>;
export type QueueToken = z.infer<typeof tokenSchema>;
export type QueueService = z.infer<typeof serviceSchema>;
export type Job = z.infer<typeof jobSchema>;
export const queueUrl = (id: string) =>
  "/queue/?shop=" + encodeURIComponent(id);
