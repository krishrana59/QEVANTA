import { platform, workspaces } from "./platform";

export async function ownerDestination() {
  const memberships = workspaces.parse(await platform("tenant_workspaces", {}));
  return memberships.length ? "/owner/" : "/owner/register/";
}
