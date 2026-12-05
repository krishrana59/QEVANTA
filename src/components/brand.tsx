"use client";
import Link from "next/link";
import { useQueueSession } from "./live/session";

export function useCustomerHomeUrl() {
  const { user } = useQueueSession();
  return user?.email_confirmed_at ? "/?site=customer" : "/";
}

export function Brand({ href = "/", onNavigate }: { href?: string; onNavigate?: () => void }) {
  const publicHome = useCustomerHomeUrl();
  return (
    <Link href={href === "/" ? publicHome : href} onNavigate={onNavigate}
      className="brand" aria-label={href.startsWith("/owner") ? "Qevanta business dashboard" : "Qevanta home"}>
      <span className="brand-icon" aria-hidden="true">
        <i />
        <i />
        <i />
      </span>
      Qevanta<span className="brand-period">.</span>
    </Link>
  );
}
