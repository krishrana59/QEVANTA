import { supabase } from "@/lib/supabase/client";
import {
  workspacesSchema,
  ordersSchema,
  detailSchema,
  orderOverviewSchema,
  type OrderFilters,
  type OrderSort,
} from "./model";
export async function orderWorkspaces() {
  const { data, error } = await supabase()
    .rpc("order_workspaces", {})
    .abortSignal(AbortSignal.timeout(15000));
  if (error) throw new Error(error.message || "Cannot load businesses.");
  return workspacesSchema.parse(data);
}
export async function orderList(shop: string | null, filters: OrderFilters, sort: OrderSort = "newest") {
  const client = supabase();
  const query = shop === null
    ? client.rpc("list_service_orders", { shop, ...filters })
    : client.rpc("owner_service_orders", { shop, ...filters, sort_key: sort });
  const { data, error } = await query.abortSignal(AbortSignal.timeout(15000));
  if (error) throw new Error(error.message || "Cannot load orders.");
  return ordersSchema.parse(data);
}
export async function orderOverview(shop: string) {
  const { data, error } = await supabase().rpc("owner_order_overview", { shop })
    .abortSignal(AbortSignal.timeout(15000));
  if (error) throw new Error(error.message || "Cannot load the order dashboard.");
  return orderOverviewSchema.parse(data);
}
export async function orderDetail(shop: string | null, ticket: string) {
  const { data, error } = await supabase()
    .rpc("service_order_detail", { shop, ticket })
    .abortSignal(AbortSignal.timeout(15000));
  if (error) throw new Error(error.message || "Cannot load order.");
  return detailSchema.parse(data);
}
