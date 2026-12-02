import { Suspense } from "react";
import Loading from "../../loading";
import { Workspace } from "@/components/platform/workspace";
export const metadata = { title: "Order management" };
export default function Page() {
  return (
    <Suspense fallback={<Loading />}>
      <Workspace view="orders" />
    </Suspense>
  );
}
