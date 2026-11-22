import { Onboarding } from "@/components/onboarding";
import { WorkspaceMode } from "@/components/live/workspace";
export const metadata = { title: "Register a business" };
export default function Page() {
  return <WorkspaceMode live={<Onboarding live />} demo={<Onboarding />} />;
}
