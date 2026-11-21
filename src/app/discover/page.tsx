import { Suspense } from "react";
import { Discovery } from "@/components/discovery";
import Loading from "../loading";
export const metadata = { title: "Discover businesses" };
export default function Page() {
  return (
    <Suspense fallback={<Loading />}>
      <Discovery />
    </Suspense>
  );
}
