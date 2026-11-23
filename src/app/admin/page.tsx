import { Suspense } from "react";
import { Admin } from "@/components/platform/admin";
export default function Page() {
  return (
    <Suspense
      fallback={
        <p className="container page" role="status">
          Loading…
        </p>
      }
    >
      <Admin />
    </Suspense>
  );
}
