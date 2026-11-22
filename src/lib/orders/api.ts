import { supabase } from "@/lib/supabase/client";
import {
  workspacesSchema,
  ordersSchema,
  detailSchema,
  type OrderFilters,
} from "./model";
export async function orderWorkspaces() {
  const { data, error } = await supabase()
    .rpc("order_workspaces", {})
    .abortSignal(AbortSignal.timeout(15000));
  if (error) throw new Error(error.message || "Cannot load businesses.");
  return workspacesSchema.parse(data);
}
export async function orderList(shop: string | null, filters: OrderFilters) {
  const { data, error } = await supabase()
    .rpc("list_service_orders", { shop, ...filters })
    .abortSignal(AbortSignal.timeout(15000));
  if (error) throw new Error(error.message || "Cannot load orders.");
  return ordersSchema.parse(data);
}
export async function orderDetail(shop: string | null, ticket: string) {
  const { data, error } = await supabase()
    .rpc("service_order_detail", { shop, ticket })
    .abortSignal(AbortSignal.timeout(15000));
  if (error) throw new Error(error.message || "Cannot load order.");
  return detailSchema.parse(data);
}
