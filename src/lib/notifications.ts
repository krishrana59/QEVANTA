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
export async function notificationShops() {
  const { data, error } = await supabase()
    .rpc("notification_shops", {})
    .abortSignal(AbortSignal.timeout(15000));
  if (error) throw new Error(error.message);
  return z
    .array(z.object({ id: z.uuid(), name: z.string(), area: z.string() }))
    .parse(data);
}
export async function subscribeDevice() {
  const key = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY;
  if (!key || !("serviceWorker" in navigator) || !("PushManager" in window))
    throw new Error(
      "Device notifications require a supported browser and a configured push key.",
    );
  if ((await Notification.requestPermission()) !== "granted")
    throw new Error(
      "Device notification permission is required for this channel.",
    );
  await navigator.serviceWorker.register("/sw.js");
  const registration = await navigator.serviceWorker.ready;
  const previous = await registration.pushManager.getSubscription();
  const subscription =
    previous ??
    (await registration.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: key,
    }));
  return subscription.toJSON();
}
