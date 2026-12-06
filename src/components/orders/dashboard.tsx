"use client";
import Link from "next/link";
import { useState } from "react";
import { liveConfigured } from "@/lib/supabase/client";
import { orderWorkspaces } from "@/lib/orders/api";
import { PhoneAccess, useQueueSession } from "../live/session";
import { useResource } from "../live/use-queue";
import { LoadProblem } from "../live/queue-ui";
import { CustomerContact } from "../customer-contact";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { OrderList } from "./order-list";
import { Notifications } from "../notifications";
import { CreateOrderForm } from "./create-order";
import { dashboardUrl } from "../platform/dashboard-modules";
import { OrderSettings } from "./settings";
import { OwnerLoading } from "../platform/owner-ui";
import { orderBuckets, type OrderBucket } from "@/lib/orders/model";
import { crmProfile } from "@/lib/crm";
import { usePlatformRead } from "../platform/shared";
import { z } from "zod";
import type { OrderWorkspace } from "@/lib/orders/model";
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
  const pathname = usePathname();
  const params = useSearchParams();
  const order = params.get("order");
  const bucket = orderBuckets.find(value => value === params.get("bucket")) ?? "all";
  const [created, setCreated] = useState<string | null>(null);
  if (r.error) return <LoadProblem message={r.error} retry={r.refresh} />;
  if (!r.data) return <OwnerLoading label="Loading order workspace…" />;
  const workspace = r.data.find(w => w.business_id === shop);
  if (!workspace || (view !== "orders" && !workspace.can_create))
    return <p role="alert">Order management is unavailable for this business.</p>;
  if (view === "settings") return workspace.manager
    ? <OrderSettings workspace={workspace} refresh={r.refresh} />
    : <p role="alert">Owner access required.</p>;
  if (view === "new") {
    const selected = params.get("customer");
    const onCreated = (id: string) => {
      setCreated(id);
      router.replace(dashboardUrl(shop, "orders") + "&order=" + id);
    };
    if (selected && workspace.manager) {
      if (!z.uuid().safeParse(selected).success) return <p role="alert">Customer unavailable.</p>;
      return <CustomerOrderForm key={selected} workspace={workspace} customer={selected} onCreated={onCreated} />;
    }
    return <CreateOrderForm workspace={workspace} onCreated={onCreated} />;
  }
  function changeBucket(next: OrderBucket) {
    const search = new URLSearchParams(params);
    if (next === "all") search.delete("bucket");
    else search.set("bucket", next);
    router.replace(search.size ? pathname + "?" + search : pathname, { scroll: false });
  }
  const ordersUrl = dashboardUrl(shop, "orders");
  return <>
    {created && created === order && <p className="confirmation" role="status">Order created.</p>}
    <OrderList key={order ?? shop} shop={shop} initialOrder={order} activeBucket={bucket} onBucketChange={changeBucket}
      onBackToOrders={order ? () => router.replace(bucket === "all" ? ordersUrl : ordersUrl + "&bucket=" + bucket) : undefined}
      boutiqueOwner={workspace.manager === true && workspace.category === "Boutique & Tailoring"}
      ownerPayments={workspace.manager !== false} />
  </>;
}

function CustomerOrderForm({ workspace, customer, onCreated }: {
  workspace: OrderWorkspace; customer: string; onCreated: (id: string) => void;
}) {
  const r = usePlatformRead("crm_read", { shop: workspace.business_id, view_name: "profile", target: customer }, crmProfile);
  if (r.error) return <LoadProblem message={r.error} retry={r.refresh} />;
  if (!r.data) return <OwnerLoading label="Loading customer for this order…" />;
  if (r.data.contact.archived_at) return <p role="alert">Restore this customer before starting a new order.</p>;
  return <CreateOrderForm workspace={workspace} initialCustomer={r.data.contact} onCreated={onCreated} />;
}
