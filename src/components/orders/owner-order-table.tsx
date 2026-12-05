import type { ReactNode } from "react";
import { currency, promiseLabel, type OrderSummary } from "@/lib/orders/model";
import { OwnerStatus } from "../platform/owner-ui";

export function OrderStatus({ order }: { order: OrderSummary }) {
  return <div className="owner-status-group">
    <OwnerStatus tone={order.kind === "complete" ? "green" : order.kind === "ready" ? "blue" : "yellow"}>
      {order.status}
    </OwnerStatus>
    {order.overdue && <OwnerStatus tone="red">Overdue</OwnerStatus>}
  </div>;
}

export function OwnerOrderTable({ orders, action, compact = false }: {
  orders: OrderSummary[];
  action: (order: OrderSummary) => ReactNode;
  compact?: boolean;
}) {
  return (
    <table className="owner-table owner-order-table" role="table"
      aria-label={compact ? "Recent orders" : "Service orders"}>
      <thead role="rowgroup"><tr role="row">
        <th scope="col" role="columnheader">Order</th>
        <th scope="col" role="columnheader">Customer / Service</th>
        <th scope="col" role="columnheader">Status</th>
        <th scope="col" role="columnheader">Delivery</th>
        {!compact && <th scope="col" role="columnheader">Balance</th>}
        <th scope="col" role="columnheader"><span className="sr-only">Action</span></th>
      </tr></thead>
      <tbody role="rowgroup">
        {orders.map(order => (
          <tr role="row" key={order.id}>
            <td role="cell"><strong className="owner-order-ref">SO-{order.order_no}</strong></td>
            <td role="cell">
              <strong>{order.customer_name}</strong>
              <span className="owner-order-service">{order.description}</span>
            </td>
            <td role="cell"><OrderStatus order={order} /></td>
            <td role="cell" data-label="Delivery">
              {promiseLabel(order.promised_date, order.promised_time, order.timezone).split(" (")[0]}
            </td>
            {!compact && <td role="cell" data-label="Balance">{currency(order.balance_paise)}</td>}
            <td role="cell" className="owner-row-action">{action(order)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
