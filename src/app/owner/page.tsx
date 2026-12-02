import { Suspense } from "react";
import { OwnerDashboard } from "@/components/owner-dashboard";
import Loading from "../loading";
import { Workspace } from "@/components/platform/workspace";
import { WorkspaceMode } from "@/components/live/workspace";
export const metadata = { title: "Business owner dashboard" };
export default function Page() {
  return (
    <Suspense fallback={<Loading />}>
      <WorkspaceMode live={<Workspace />} demo={<OwnerDashboard />} />
    </Suspense>
  );
}
