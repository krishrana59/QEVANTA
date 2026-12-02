"use client";
import Link from "next/link";
import { useState } from "react";
import { liveConfigured } from "@/lib/supabase/client";
import type { OrderWorkspace } from "@/lib/orders/model";
import { orderWorkspaces } from "@/lib/orders/api";
import { PhoneAccess, useQueueSession } from "../live/session";
import { useResource } from "../live/use-queue";
import { LoadProblem } from "../live/queue-ui";
import { CustomerContact } from "../customer-contact";
import { PaymentSettings } from "./payments";
import { OrderList } from "./order-list";
import { Notifications } from "../notifications";
import { CreateOrderForm } from "./create-order";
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
export function OwnerOrders({ shop }: { shop: string }) {
  const r = useResource("order-workspaces", null, orderWorkspaces, false);
  if (r.error) return <LoadProblem message={r.error} retry={r.refresh} />;
  if (!r.data) return <p role="status">Loading order workspace?</p>;
  const workspace = r.data.find((w) => w.business_id === shop);
  if (!workspace) return <p role="alert">Order management is unavailable for this business.</p>;
  return <ShopOrders key={shop} workspace={workspace} refresh={r.refresh} />;
}
function ShopOrders({
  workspace,
  refresh,
}: {
  workspace: OrderWorkspace;
  refresh: () => void;
}) {
  const [view, setView] = useState("list"),
    [created, setCreated] = useState<string | null>(null);
  return (
    <>
      <nav className="tabs wide order-tabs" aria-label="Order management">
        {[
          ["list", "Orders"],
          ["create", "New order"],
          ["settings", "Settings & workflow"],
          ["notifications", "Notifications"],
          ["payments", "Payment Settings"],
        ]
          .filter(
            ([key]) =>
              (workspace.manager !== false || ["list", "create"].includes(key)) &&
              (workspace.can_create || !["create", "settings"].includes(key)),
          )
          .map(([key, label]) => (
            <button
              key={key}
              aria-pressed={view === key}
              className={view === key ? "active" : ""}
              onClick={() => {
                setCreated(null);
                setView(key);
              }}
            >
              {label}
            </button>
          ))}
      </nav>
      {view === "payments" ? (
        <PaymentSettings shop={workspace.business_id} />
      ) : view === "notifications" ? (
        <Notifications shop={workspace.business_id} owner />
      ) : view === "create" && workspace.can_create ? (
        <CreateOrderForm
          workspace={workspace}
          onCreated={(id) => {
            setCreated(id);
            setView("list");
          }}
        />
      ) : view === "settings" && workspace.can_create ? (
        <OrderSettings workspace={workspace} refresh={refresh} />
      ) : (
        <>
          {created && (
            <p className="confirmation" role="status">
              Order created.
            </p>
          )}
          <OrderList
            key={created ?? "list"}
            shop={workspace.business_id}
            initialOrder={created}
            boutiqueOwner={workspace.manager === true && workspace.category === "Boutique & Tailoring"}
            ownerPayments={workspace.manager !== false}
          />
        </>
      )}
    </>
  );
}
