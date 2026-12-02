"use client";
import { useCallback, useEffect, type ReactNode } from "react";
import { z } from "zod";
import { useResource } from "../live/use-queue";
import { PhoneAccess, useQueueSession } from "../live/session";
import { liveConfigured } from "@/lib/supabase/client";
import { useRouter } from "next/navigation";
import { platform, workspaces, type PlatformArgs } from "@/lib/platform";
export function usePlatformRead<
  K extends keyof PlatformArgs,
  S extends z.ZodType,
>(rpc: K, args: PlatformArgs[K], schema: S) {
  const query = JSON.stringify(args);
  const load = useCallback(
    async () =>
      schema.parse(await platform(rpc, JSON.parse(query))) as z.output<S>,
    [query, rpc, schema],
  );
  return useResource(rpc + query, null, load, false);
}
export function Access({
  children,
  emailLogin = false,
  accountInHeader = false,
}: {
  children: ReactNode;
  emailLogin?: boolean;
  accountInHeader?: boolean;
}) {
  const { user, ready } = useQueueSession();
  if (!liveConfigured)
    return (
      <p className="panel">
        Connect Supabase to use this workspace. Sample businesses remain
        available in Discover.
      </p>
    );
  return (
    <>
      {(!accountInHeader || !user || user.is_anonymous) && <PhoneAccess emailLogin={emailLogin} />}
      {!ready ? (
        <p role="status">Restoring session…</p>
      ) : user && (!emailLogin || !user.is_anonymous) ? (
        <div key={user.id}>{children}</div>
      ) : (
        <p>Verify your {emailLogin ? "email" : "phone"} to continue.</p>
      )}
    </>
  );
}
export function ReadState({
  error,
  retry,
}: {
  error: string;
  retry: () => void;
}) {
  return error ? (
    <div role="alert">
      {error}{" "}
      <button className="button secondary" onClick={retry}>
        Retry
      </button>
    </div>
  ) : (
    <p role="status">Loading…</p>
  );
}
export const fields = (form: HTMLFormElement) =>
  Object.fromEntries(
    Array.from(new FormData(form), ([name, value]) => [
      name,
      String(value).trim(),
    ]),
  );

export function RestoreOwnerHome() {
  const { user, ready } = useQueueSession();
  return ready && user?.email_confirmed_at && !user.is_anonymous
    ? <OwnerHomeRedirect key={user.id} />
    : null;
}
function OwnerHomeRedirect() {
  const router = useRouter();
  useEffect(() => {
    if (new URLSearchParams(window.location.search).get("site") === "customer") return;
    let active = true;
    platform("tenant_workspaces", {}).then(
      (data) => {
        if (active && workspaces.parse(data).some((business) => business.role === "owner"))
          router.replace("/owner/");
      },
    ).catch(() => {
      // Leave the public home available. For business can retry the workspace lookup.
    });
    return () => { active = false; };
  }, [router]);
  return null;
}
