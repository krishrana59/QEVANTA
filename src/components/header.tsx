"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { FlaskConical, Store, Menu, X } from "lucide-react";
import { useState } from "react";
import { Brand } from "./brand";
import { liveConfigured } from "@/lib/supabase/client";
export function DemoBadge() {
  return (
    <span className="demo-badge">
      <FlaskConical size={13} />
      <span>
        Demo<span className="mode-word"> mode</span>
      </span>
    </span>
  );
}
export function Header() {
  const path = usePathname();
  const [open, setOpen] = useState(false);
  const links = [
    { url: "/", label: "Home" },
    { url: "/discover/", label: "Discover" },
    { url: "/activity/", label: "My activity" },
    { url: "/orders/", label: "Orders" },
  ];
  return (
    <header className="header">
      <div className="container header-inner">
        <Brand />
        <nav
          aria-label="Main navigation"
          className={"main-nav " + (open ? "nav-open" : "")}
        >
          {links.map((l) => (
            <Link
              key={l.url}
              onClick={() => setOpen(false)}
              aria-current={path === l.url ? "page" : undefined}
              className={path === l.url ? "current" : ""}
              href={l.url}
            >
              {l.label}
            </Link>
          ))}
        </nav>
        <div className="header-actions">
          {!liveConfigured && <DemoBadge />}
          <Link
            className="owner-link"
            aria-label="For business"
            onClick={() => setOpen(false)}
            href="/owner/"
          >
            <Store size={16} />
            <span>For business</span>
          </Link>
          <button
            className="nav-toggle"
            aria-label={open ? "Close navigation" : "Open navigation"}
            aria-expanded={open}
            onClick={() => setOpen(!open)}
          >
            {open ? <X /> : <Menu />}
          </button>
        </div>
      </div>
    </header>
  );
}
