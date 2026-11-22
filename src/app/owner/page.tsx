import { Suspense } from "react";
import { OwnerDashboard } from "@/components/owner-dashboard";
import Loading from "../loading";
import { LiveOwner } from "@/components/live/owner";
import { WorkspaceMode } from "@/components/live/workspace";
export const metadata = { title: "Business owner dashboard" };
export default function Page() {
  return (
    <Suspense fallback={<Loading />}>
      <WorkspaceMode live={<LiveOwner />} demo={<OwnerDashboard />} />
    </Suspense>
  );
}
