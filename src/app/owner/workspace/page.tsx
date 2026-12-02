import { Suspense } from "react";
import { Workspace } from "@/components/platform/workspace";
export default function Page() {
  return (
    <Suspense
      fallback={
        <p className="container page" role="status">
          Loading…
        </p>
      }
    >
      <Workspace view="overview" />
    </Suspense>
  );
}
