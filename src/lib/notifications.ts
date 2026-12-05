import { z } from "zod";
import { supabase } from "./supabase/client";

export const channel = z.enum(["whatsapp", "sms", "push"]);
export type Channel = z.infer<typeof channel>;
export const channelNames = {
  whatsapp: "WhatsApp",
  sms: "SMS",
  push: "Device notifications",
};
export type NotificationCommands = {
  authorize_whatsapp_pilot_recipient: { shop: string; order_number: number };
  revoke_whatsapp_pilot_recipient: { shop: string; recipient: string };
  pause_whatsapp_pilot: { shop: string };
  configure_notifications: {
    shop: string;
    enabled: Channel[];
    arrival_buffer: number;
    approaching: number;
    significant_delay: number;
    template_profile: string;
  };
  save_notification_preferences: {
    shop: string;
    enabled: Channel[];
    travel: number | null;
    device: PushSubscriptionJSON | null;
  };
};
const dashboard = z.object({
  channels: channel.array(),
  consent: channel.array(),
  buffer: z.number(),
  approaching: z.number(),
  delay: z.number(),
  profile: z.enum(["standard", "compact"]),
  travel: z.number().nullable(),
  history: z.array(
    z.object({
      reference: z.string(),
      event_type: z.string(),
      channel,
      status: z.string(),
      attempts: z.number(),
      last_error: z.string().nullable(),
      created_at: z.string(),
      scheduled_at: z.string(),
      delivered_at: z.string().nullable(),
    }),
  ),
});
const runtime = z
  .object({ live: channel.array(), recent: z.boolean() })
  .nullable();
export async function notificationData(shop: string, owner_view: boolean) {
  const [data, worker, reminder] = await Promise.all([
    supabase()
      .rpc("notification_dashboard", { shop, owner_view })
      .abortSignal(AbortSignal.timeout(15000)),
    supabase()
      .rpc("notification_runtime", {})
      .abortSignal(AbortSignal.timeout(15000)),
    owner_view
      ? Promise.resolve(null)
      : supabase()
          .rpc("notification_reminder", { shop })
          .abortSignal(AbortSignal.timeout(15000)),
  ]);
  if (data.error || worker.error)
    throw new Error(
      data.error?.message ||
        worker.error?.message ||
        "Notifications unavailable",
    );
  if (reminder?.error) throw new Error(reminder.error.message);
  return {
    ...dashboard.parse(data.data),
    worker: runtime.parse(worker.data),
    reminder: reminder?.data,
  };
}
export type NotificationData = Awaited<ReturnType<typeof notificationData>>;
const pilotDashboard = z.object({
  paused: z.boolean(),
  automatic_enrollment: z.boolean().default(false),
  status: z.enum(["live", "paused", "sandbox", "unhealthy"]).optional(),
  checked_at: z.string().nullable().optional(),
  today: z.object({
    sent: z.number().int().nonnegative(),
    delivered: z.number().int().nonnegative(),
    pending: z.number().int().nonnegative(),
    failed: z.number().int().nonnegative(),
  }).optional(),
  limits: z.object({
    attempts: z.number().int().nonnegative(),
    daily_limit: z.number().int().positive(),
    limited: z.number().int().nonnegative(),
    reserved_paise: z.number().int().nonnegative(),
    monthly_limit_paise: z.number().int().positive(),
  }).optional(),
  recipients: z.array(z.object({ id: z.uuid(), order_number: z.number().int() })),
  queued: z.number().int().nonnegative(),
  delivered_today: z.number().int().nonnegative(),
  problems_today: z.number().int().nonnegative(),
}).nullable();

export async function whatsappPilotData(shop: string) {
  const { data, error } = await supabase()
    .rpc("whatsapp_pilot_dashboard", { shop })
    .abortSignal(AbortSignal.timeout(15000));
  if (error) throw new Error(error.message);
  return pilotDashboard.parse(data);
}

export async function notificationShops() {
  const { data, error } = await supabase()
    .rpc("notification_shops", {})
    .abortSignal(AbortSignal.timeout(15000));
  if (error) throw new Error(error.message);
  return z
    .array(z.object({ id: z.uuid(), name: z.string(), area: z.string() }))
    .parse(data);
}
