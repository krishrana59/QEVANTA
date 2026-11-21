import { Suspense } from "react";
import { OwnerDashboard } from "@/components/owner-dashboard";
import Loading from "../loading";
export const metadata = { title: "Business owner dashboard" };
export default function Page() {
  return (
    <Suspense fallback={<Loading />}>
      <OwnerDashboard />
    </Suspense>
  );
}
