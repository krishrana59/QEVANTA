import { CustomerActivity } from "@/components/activity";
import { LiveActivity, WorkspaceMode } from "@/components/live/workspace";
export const metadata = { title: "My activity" };
export default function Page() {
  return <WorkspaceMode live={<LiveActivity />} demo={<CustomerActivity />} />;
}
