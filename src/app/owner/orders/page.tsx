import { Suspense } from "react";
import Loading from "../../loading";
import { OrderDashboard } from "@/components/orders/dashboard";
export const metadata = { title: "Order management" };
export default function Page() {
  return (
    <Suspense fallback={<Loading />}>
      <OrderDashboard owner />
    </Suspense>
  );
}
