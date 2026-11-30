import { supabase } from "./supabase/client";
import { platform, workspaces } from "./platform";

export const ownerCallback = "/auth/callback/";

export async function ownerDestination() {
  const memberships = workspaces.parse(await platform("tenant_workspaces", {}));
  return memberships.length ? "/owner/" : "/owner/register/";
}

export async function finishOwnerLink(url: URL) {
  const query = url.searchParams;
  const fragment = new URLSearchParams(url.hash.slice(1));
  const failure =
    query.get("error_code") ||
    fragment.get("error_code") ||
    query.get("error") ||
    fragment.get("error");
  if (failure)
    throw new Error(
      failure === "otp_expired"
        ? "This email link expired or was already used. Open the latest email or request a fresh code."
        : "Supabase could not verify this link. Request a fresh email code.",
    );
  const auth = supabase().auth;
  const code = query.get("code"),
    hash = query.get("token_hash");
  const access = fragment.get("access_token"),
    refresh = fragment.get("refresh_token");
  if (code || hash || (access && refresh)) {
    const result = code
      ? await auth.exchangeCodeForSession(code, {
          flowId: query.get("sb_flow_id") ?? undefined,
        })
      : hash
        ? await auth.verifyOtp({ token_hash: hash, type: "email" })
        : await auth.setSession({
            access_token: access!,
            refresh_token: refresh!,
          });
    if (result.error || !result.data.session)
      throw new Error(
        "This link could not establish a session. Open the newest link in the same browser that requested it, or sign in with an email code.",
      );
  }
  const { data, error } = await auth.getUser();
  if (error || !data.user?.email_confirmed_at)
    throw new Error(
      "No verified email session was found. Sign in with an email code.",
    );
  return ownerDestination();
}
