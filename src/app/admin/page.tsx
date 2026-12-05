import { Suspense } from "react";
import { Admin } from "@/components/platform/admin";
import type { Metadata } from "next";

export const metadata: Metadata = { title: "Platform administration", robots: { index: false, follow: false } };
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
