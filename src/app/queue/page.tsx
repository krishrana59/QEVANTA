import { Suspense } from "react";
import { PublicQueue } from "@/components/live/customer-queue";
import Loading from "../loading";
export const metadata = { title: "Business queue" };
export default function Page() {
  return (
    <Suspense fallback={<Loading />}>
      <PublicQueue />
    </Suspense>
  );
}
