import { Onboarding } from "@/components/onboarding";
import { WorkspaceMode } from "@/components/live/workspace";
import { Registration } from "@/components/platform/profile";
export const metadata = { title: "Register a business" };
export default function Page() {
  return <WorkspaceMode live={<Registration />} demo={<Onboarding />} />;
}
