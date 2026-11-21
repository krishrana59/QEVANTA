"use client";
import { Suspense } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { BusinessDetail } from "@/components/business-detail";
import { useDemo } from "@/lib/demo-store";
import Loading from "../../loading";
function LocalBusiness() {
  const id = useSearchParams().get("id");
  const b = useDemo().businesses.find((v) => v.id === id);
  return b ? (
    <BusinessDetail business={b} />
  ) : (
    <div className="container page">
      <h1>Local preview unavailable</h1>
      <p>Open this listing on the browser where it was registered.</p>
      <Link href="/discover/" className="button primary">
        Discover businesses
      </Link>
    </div>
  );
}
export default function Page() {
  return (
    <Suspense fallback={<Loading />}>
      <LocalBusiness />
    </Suspense>
  );
}
