import { Suspense } from "react";
import { PublicShop } from "@/components/platform/profile";
export default function Page() {
  return (
    <Suspense
      fallback={
        <p className="container page" role="status">
          Loading…
        </p>
      }
    >
      <PublicShop />
    </Suspense>
  );
}
