"use client";
import Link from "next/link";
import { useState } from "react";
import { liveConfigured } from "@/lib/supabase/client";
import { orderWorkspaces } from "@/lib/orders/api";
import { PhoneAccess, useQueueSession } from "../live/session";
import { useResource } from "../live/use-queue";
import { LoadProblem } from "../live/queue-ui";
import { CustomerContact } from "../customer-contact";
import { useRouter, useSearchParams } from "next/navigation";
import { OrderList } from "./order-list";
import { Notifications } from "../notifications";
import { CreateOrderForm } from "./create-order";
import { NewOrderLink } from "../platform/dashboard-overview";
import { dashboardUrl } from "../platform/dashboard-modules";
import { OrderSettings } from "./settings";
export function OrderDashboard() {
  const { user, ready } = useQueueSession();
  return (
    <div className="container page">
      <Link className="back" href="/activity/">My activity</Link>
      <span className="eyebrow">Qevanta customer dashboard</span>
      <h1>My service orders</h1>
      {liveConfigured ? (
        <>
          <PhoneAccess emailLogin customer />
          {!ready ? (
            <p role="status">Restoring session...</p>
          ) : !user || user.is_anonymous ? (
            <p>Sign in with your email code to access customer verification.</p>
          ) : (
            <CustomerContact key={user.id}>
              <Notifications />
              <OrderList shop={null} />
            </CustomerContact>
          )}
        </>
      ) : (
        <div className="panel">
          <h2>Service orders need a connected workspace</h2>
          <p>Live tracking becomes available when Supabase is configured.</p>
          <Link className="text-link" href="/activity/?demo=1">Open Phase 1 demo</Link>
        </div>
      )}
    </div>
  );
}
export function OwnerOrders({ shop, view }: { shop: string; view: "orders" | "new" | "settings" }) {
  const r = useResource("order-workspaces", null, orderWorkspaces, false);
  const router = useRouter();
  const order = useSearchParams().get("order");
  const [created, setCreated] = useState<string | null>(null);
  if (r.error) return <LoadProblem message={r.error} retry={r.refresh} />;
  if (!r.data) return <p role="status">Loading order workspace...</p>;
  const workspace = r.data.find(w => w.business_id === shop);
  if (!workspace || (view !== "orders" && !workspace.can_create))
    return <p role="alert">Order management is unavailable for this business.</p>;
  if (view === "settings") return workspace.manager
    ? <OrderSettings workspace={workspace} refresh={r.refresh} />
    : <p role="alert">Owner access required.</p>;
  if (view === "new") return <CreateOrderForm workspace={workspace} onCreated={(id) => {
    setCreated(id);
    router.replace(dashboardUrl(shop, "orders") + "&order=" + id);
  }} />;
  return <>
    {!order && workspace.can_create && <div className="business-action"><NewOrderLink shop={shop} /></div>}
    {created && created === order && <p className="confirmation" role="status">Order created.</p>}
    <OrderList key={order ?? shop} shop={shop} initialOrder={order}
      onBackToOrders={order ? () => router.replace(dashboardUrl(shop, "orders")) : undefined}
      boutiqueOwner={workspace.manager === true && workspace.category === "Boutique & Tailoring"}
      ownerPayments={workspace.manager !== false} />
  </>;
}
