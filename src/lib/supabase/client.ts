import { createClient } from "@supabase/supabase-js";
import { z } from "zod";
import { getSupabasePublicConfig } from "./config";
import { directorySchema, snapshotSchema } from "../queue/model";
import type { OrderCommands, OrderFilters } from "../orders/model";
import type { NotificationCommands } from "../notifications";
import type { PlatformArgs } from "../platform";
type CommandArgs = OrderCommands &
  NotificationCommands & {
    register_queue_business: {
      shop_name: string;
      area_name: string;
      category_name: string;
      service_name: string;
      service_minutes: number;
      service_price: number;
      registration_key: string;
    };
    configure_queue: {
      shop: string;
      max_capacity: number;
      provider_count: number;
      grace: number;
      opens_at: string;
      closes_at: string;
      zone: string;
    };
    save_queue_service: {
      shop: string;
      service: string | null;
      label: string;
      duration: number;
      rupees: number;
      enabled: boolean;
    };
    set_queue_state: {
      shop: string;
      desired: "open" | "paused" | "closed";
      expected: "open" | "paused" | "closed";
    };
    join_queue: { shop: string; service: string; request_key: string };
    serve_queue: {
      shop: string;
      ticket: string;
      action: "next" | "start" | "complete" | "skip";
    };
    customer_queue_action: {
      shop: string;
      ticket: string;
      action: "on_way" | "arrive" | "cancel";
    };
  };
type RpcSpec<A, R> = { Args: A; Returns: R };
type Database = {
  public: {
    Tables: Record<never, never>;
    Views: Record<never, never>;
    Enums: Record<never, never>;
    CompositeTypes: Record<never, never>;
    Functions: {
      [K in keyof CommandArgs]: RpcSpec<
        CommandArgs[K],
        K extends
          | "register_queue_business"
          | "save_queue_service"
          | "join_queue"
          | "register_order_business"
          | "create_service_order"
          | "change_service_order"
          | "save_order_workflow"
          ? string
          : undefined
      >;
    } & { [K in keyof PlatformArgs]: RpcSpec<PlatformArgs[K], unknown> } & {
      queue_snapshot: RpcSpec<{ shop: string; history_page: number }, unknown>;
      queue_directory: RpcSpec<Record<never, never>, unknown>;
      notification_shops: RpcSpec<Record<never, never>, unknown>;
      notification_reminder: RpcSpec<{ shop: string }, string | null>;
      notification_runtime: RpcSpec<Record<never, never>, unknown>;
      notification_dashboard: RpcSpec<
        { shop: string; owner_view: boolean },
        unknown
      >;
      order_workspaces: RpcSpec<Record<never, never>, unknown>;
      list_service_orders: RpcSpec<
        OrderFilters & { shop: string | null },
        unknown
      >;
      service_order_detail: RpcSpec<
        { shop: string | null; ticket: string },
        unknown
      >;
    };
  };
};
const config = getSupabasePublicConfig();
export const liveConfigured = Boolean(config);
let browserClient: ReturnType<typeof createClient<Database>> | undefined;
export function supabase() {
  if (!config)
    throw new Error("Live queues need a configured Supabase project.");
  return (browserClient ??= createClient<Database>(
    config.url,
    config.publishableKey,
    {
      auth: {
        flowType: "pkce",
        detectSessionInUrl: false,
        persistSession: true,
        autoRefreshToken: true,
      },
    },
  ));
}
// Reuse an existing owner identity; a fresh browser gets its own private Auth user.
export async function ensureOwnerSession() {
  const auth = supabase().auth;
  const current = await auth.getSession();
  if (current.error) throw current.error;
  if (current.data.session) return;
  const { data, error } = await auth.signInAnonymously();
  if (error?.code === "anonymous_provider_disabled")
    throw new Error("Workspace creation is unavailable. The site administrator must enable Anonymous Sign-Ins in Supabase.");
  if (error) throw error;
  if (!data.session) throw new Error("Could not start a private workspace session.");
}

export async function loadDirectory() {
  const { data, error } = await supabase()
    .rpc("queue_directory", {})
    .abortSignal(AbortSignal.timeout(15000));
  if (error)
    throw new Error(
      error.message || "Business directory unavailable. Please retry.",
    );
  return directorySchema.parse(data);
}
export async function loadSnapshot(shop: string, history_page: number) {
  const { data, error } = await supabase()
    .rpc("queue_snapshot", { shop, history_page })
    .abortSignal(AbortSignal.timeout(15000));
  if (error)
    throw new Error(error.message || "Queue unavailable. Please retry.");
  return snapshotSchema.parse(data);
}
export async function command<K extends keyof CommandArgs>(
  name: K,
  args: CommandArgs[K],
) {
  const { data, error } = await supabase()
    .rpc(name, args)
    .abortSignal(AbortSignal.timeout(20000));
  if (error)
    throw new Error(
      error.message ||
        "Could not confirm this request. Check your connection and retry.",
    );
  if (
    [
      "register_queue_business",
      "save_queue_service",
      "join_queue",
      "register_order_business",
      "create_service_order",
      "change_service_order",
      "save_order_workflow",
    ].includes(name) &&
    !z.uuid().safeParse(data).success
  ) {
    throw new Error(
      "The server did not confirm the record. Refresh and retry.",
    );
  }
  return data;
}
