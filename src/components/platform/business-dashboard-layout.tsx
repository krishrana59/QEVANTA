"use client";
import { useRef, type ReactNode } from "react";
import Link from "next/link";
import { ChevronRight, CircleUserRound, Menu, X } from "lucide-react";
import { Brand } from "../brand";
import { ThemeToggle } from "../theme-toggle";
import { dashboardUrl, type DashboardNavigation } from "./dashboard-modules";

export function BusinessDashboardLayout({
  business, name, category, title, active, navigation, account, action, description, children,
}: {
  business: string;
  name: string;
  category: string;
  title: string;
  active: string;
  navigation: DashboardNavigation[];
  account: ReactNode;
  action?: ReactNode;
  description?: string;
  children: ReactNode;
}) {
  const drawer = useRef<HTMLDialogElement>(null);
  const accountDialog = useRef<HTMLDialogElement>(null);
  const menuButton = useRef<HTMLButtonElement>(null);
  function openAccount() {
    drawer.current?.close();
    accountDialog.current?.showModal();
  }
  function renderNavigation(mobile = false) {
    return <>
      <nav className="owner-nav" aria-label="Business navigation">
        {navigation.map(({ id, label, icon: Icon }) => (
          <Link key={id} href={dashboardUrl(business, id)}
            aria-current={active === id ? "page" : undefined}
            onClick={mobile ? () => drawer.current?.close() : undefined}>
            <Icon size={19} aria-hidden />{label}
          </Link>
        ))}
      </nav>
      <button className="owner-account-button" type="button" aria-haspopup="dialog" onClick={openAccount}>
        <CircleUserRound size={20} aria-hidden /> Account <ChevronRight size={16} aria-hidden />
      </button>
    </>;
  }
  return (
    <div className="owner-app owner-shell">
      <aside className="owner-sidebar">
        <div className="owner-sidebar-brand"><Brand href={dashboardUrl(business)} /></div>
        {renderNavigation()}
      </aside>
      <div className="owner-main">
        <header className="owner-topbar">
          <button ref={menuButton} className="owner-icon-button owner-menu" type="button"
            aria-label="Menu" aria-haspopup="dialog" onClick={() => drawer.current?.showModal()}>
            <Menu size={21} aria-hidden />
          </button>
          <div className="owner-business-identity">
            <strong>{name}</strong>
            <small>{category}</small>
          </div>
          <ThemeToggle />
        </header>
        <section className="owner-content" aria-labelledby="owner-page-title">
          <div className="owner-page-heading">
            <div><h1 id="owner-page-title">{title}</h1>{description && <p>{description}</p>}</div>
            {action}
          </div>
          {children}
        </section>
      </div>
      <dialog ref={drawer} className="owner-drawer" aria-label="Business menu">
        <div className="owner-drawer-inner">
          <div className="owner-sidebar-brand">
            <Brand href={dashboardUrl(business)} onNavigate={() => drawer.current?.close()} />
            <button className="owner-icon-button" type="button" aria-label="Close menu" autoFocus
              onClick={() => drawer.current?.close()}><X size={21} aria-hidden /></button>
          </div>
          {renderNavigation(true)}
        </div>
      </dialog>
      <dialog ref={accountDialog} className="owner-dialog" aria-labelledby="owner-account-title"
        onClose={() => { if (menuButton.current?.getClientRects().length) menuButton.current.focus(); }}>
        <div className="owner-section-heading">
          <h2 id="owner-account-title">Account</h2>
          <button className="owner-icon-button" type="button" aria-label="Close account" autoFocus
            onClick={() => accountDialog.current?.close()}><X size={21} aria-hidden /></button>
        </div>
        <div onChange={event => {
          if (event.target instanceof HTMLSelectElement) accountDialog.current?.close();
        }}>{account}</div>
      </dialog>
    </div>
  );
}
