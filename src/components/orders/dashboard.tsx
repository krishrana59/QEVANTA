"use client";
import Link from "next/link";
import { useState } from "react";
import { useSearchParams } from "next/navigation";
import { liveConfigured } from "@/lib/supabase/client";
import type { OrderWorkspace } from "@/lib/orders/model";
import { orderWorkspaces } from "@/lib/orders/api";
import { PhoneAccess, useQueueSession } from "../live/session";
import { useResource } from "../live/use-queue";
import { LoadProblem } from "../live/queue-ui";
import { PaymentSettings } from "./payments";
import { OrderList } from "./order-list";
import { Notifications } from "../notifications";
import { CreateOrderForm } from "./create-order";
import { RegisterOrderShop, OrderSettings } from "./settings";
export function OrderDashboard({ owner = false }: { owner?: boolean }) {
  const { user, ready } = useQueueSession();
  return (
    <div className="container page">
      <Link className="back" href={owner ? "/owner/" : "/activity/"}>
        {owner ? "Owner dashboard" : "My activity"}
      </Link>
      <span className="eyebrow">
        {owner ? "Qevanta business workspace" : "Qevanta customer dashboard"}
      </span>
      <h1>{owner ? "Order management" : "My service orders"}</h1>
      {owner && (
        <Link className="text-link" href="/owner/workspace/">
          Business workspace &amp; plans
        </Link>
      )}
      {!liveConfigured ? (
        <div className="panel">
          <h2>Service orders need a connected workspace</h2>
          <p>Live tracking becomes available when Supabase is configured.</p>
          <Link
            className="text-link"
            href={owner ? "/owner/?demo=1" : "/activity/?demo=1"}
          >
            Open Phase 1 demo
          </Link>
        </div>
      ) : (
        <>
          <PhoneAccess emailLogin={owner} />
          {!ready ? (
            <p role="status">Restoring session…</p>
          ) : !user || (owner && user.is_anonymous) ? (
            <p>
              {owner
                ? "Verify your email to manage business orders."
                : "Verify the phone number you gave the business to see your orders."}
            </p>
          ) : owner ? (
            <OwnerOrders key={user.id} />
          ) : (
            <div key={user.id}>
              <Notifications />
              <OrderList shop={null} />
            </div>
          )}
        </>
      )}
    </div>
  );
}
function OwnerOrders() {
  const r = useResource("order-workspaces", null, orderWorkspaces, false);
  const requested = useSearchParams().get("business");
  const [chosen, setChosen] = useState("");
  const [register, setRegister] = useState(false);
  const [registered, setRegistered] = useState(false);
  if (r.error) return <LoadProblem message={r.error} retry={r.refresh} />;
  if (!r.data) return <p role="status">Loading order workspaces…</p>;
  const current =
    r.data.find((w) => w.business_id === (chosen || requested)) ?? r.data[0];
  return (
    <>
      {registered && <p role="status">Service business registered.</p>}
      {current && (
        <div className="workspace-bar">
          <label>
            Business workspace
            <select
              value={current.business_id}
              onChange={(e) => {
                setChosen(e.target.value);
                setRegister(false);
              }}
            >
              {r.data.map((w) => (
                <option key={w.business_id} value={w.business_id}>
                  {w.name}
                </option>
              ))}
            </select>
          </label>
          <button
            className="button secondary"
            onClick={() => setRegister(!register)}
          >
            {register ? "Close registration" : "Register another business"}
          </button>
        </div>
      )}
      {register || !current ? (
        <RegisterOrderShop
          onCreated={(id) => {
            setChosen(id);
            setRegistered(true);
            setRegister(false);
            r.refresh();
          }}
        />
      ) : (
        <ShopOrders
          key={current.business_id}
          workspace={current}
          refresh={r.refresh}
        />
      )}
    </>
  );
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
              workspace.manager !== false || ["list", "create"].includes(key),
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
      ) : view === "create" ? (
        <CreateOrderForm
          workspace={workspace}
          onCreated={(id) => {
            setCreated(id);
            setView("list");
          }}
        />
      ) : view === "settings" ? (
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
            ownerPayments={workspace.manager !== false}
          />
        </>
      )}
    </>
  );
}
