"use client";
import type { ReactNode } from "react";
import Link from "next/link";
import { CircleUserRound, ExternalLink } from "lucide-react";
import { ThemeToggle } from "../theme-toggle";
import { Brand } from "../brand";
import { PhoneAccess, useQueueSession } from "../live/session";

export function OwnerToolbar({ children }: { children?: ReactNode }) {
  const { user } = useQueueSession();
  return (
    <header className="owner-toolbar">
      {children ?? <Brand href="/owner/" />}
      <div className="owner-tools">
        <Link href="/?site=customer">Customer website <ExternalLink size={15} aria-hidden /></Link>
        <ThemeToggle />
        {user && !user.is_anonymous && (
          <details className="owner-account">
            <summary><CircleUserRound size={18} aria-hidden /> Account</summary>
            <div className="owner-account-panel"><PhoneAccess emailLogin /></div>
          </details>
        )}
      </div>
    </header>
  );
}
