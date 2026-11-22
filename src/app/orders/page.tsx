import { Suspense } from "react";
import Loading from "../loading";
import { OrderDashboard } from "@/components/orders/dashboard";
export const metadata = { title: "My service orders" };
export default function Page() {
  return (
    <Suspense fallback={<Loading />}>
      <OrderDashboard />
    </Suspense>
  );
}
