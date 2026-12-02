"use client";
import { useId, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import { ChevronDown } from "lucide-react";
import { Brand } from "../brand";
import { dashboardUrl, type DashboardNavigation } from "./dashboard-modules";

export function BusinessDashboardLayout({
  business, name, title, active, navigation, toolbar, children,
}: {
  business: string;
  name: string;
  title: string;
  active: string;
  navigation: DashboardNavigation[];
  toolbar: ReactNode;
  children: ReactNode;
}) {
  const navId = useId();
  const toggle = useRef<HTMLButtonElement>(null);
  const [expanded, setExpanded] = useState(false);
  return (
    <div className="business-dashboard">
      <aside className="business-sidebar">
        <div className="business-sidebar-header">
          <Brand href={dashboardUrl(business)} />
          <button ref={toggle} type="button" className="business-menu-toggle"
            aria-controls={navId} aria-expanded={expanded}
            onClick={() => setExpanded(!expanded)}>
            Menu <ChevronDown size={16} aria-hidden />
          </button>
        </div>
        <nav id={navId} className="business-nav" data-expanded={expanded}
          aria-label="Business navigation">
          {navigation.map(({ id, label, icon: Icon }) => (
            <Link key={id} href={dashboardUrl(business, id)}
              aria-current={active === id ? "page" : undefined}
              onClick={() => {
                setExpanded(false);
                if (expanded) toggle.current?.focus();
              }}>
              <Icon size={19} aria-hidden />{label}
            </Link>
          ))}
        </nav>
      </aside>
      <div className="business-main">
        {toolbar}
        <section className="business-content stack" aria-labelledby="business-name">
          <div className="business-heading">
            <h1 id="business-name">{name}</h1>
            <p>{title}</p>
          </div>
          {children}
        </section>
      </div>
    </div>
  );
}
