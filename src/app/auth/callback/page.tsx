"use client";
import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { finishOwnerLink, ownerCallback } from "@/lib/owner-auth";

export default function OwnerCallbackPage() {
  const router = useRouter();
  const work = useRef<Promise<string> | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    if (!work.current) {
      const url = new URL(location.href);
      history.replaceState(history.state, "", ownerCallback);
      work.current = finishOwnerLink(url);
    }
    work.current
      .then((path) => {
        if (active) router.replace(path);
      })
      .catch((e) => {
        if (active)
          setError(e instanceof Error ? e.message : "Sign-in failed.");
      });
    return () => {
      active = false;
    };
  }, [router]);
  return (
    <section className="container page narrow">
      <h1>Owner sign-in</h1>
      {error ? (
        <>
          <p role="alert">{error}</p>
          <Link href="/owner/">Return to owner sign-in</Link>
        </>
      ) : (
        <p role="status">Verifying your email session…</p>
      )}
    </section>
  );
}
