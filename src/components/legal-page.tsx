import type { ReactNode } from "react";
import Link from "next/link";

const pages = [
  ["Privacy Policy", "/privacy-policy/"],
  ["Terms of Service", "/terms-of-service/"],
  ["User Data Deletion", "/user-data-deletion/"],
] as const;

const supportEmail = "qevanta.support@gmail.com";

export function LegalContact({ subject }: { subject?: string }) {
  const query = subject ? "?subject=" + encodeURIComponent(subject) : "";
  return <a href={"mailto:" + supportEmail + query}>{supportEmail}</a>;
}

export function LegalOperator() {
  return (
    <section aria-label="Qevanta operator and contact">
      <h2>Operator and contact</h2>
      <p>Krish Rana operates Qevanta as an individual and handles privacy grievances.</p>
      <address className="not-italic">
        <p><strong>Correspondence address:</strong> Narayan Traders &amp; Boutique, Village Badala, Kharar, Punjab – 140301, India.</p>
        <p><strong>Support, privacy and grievances:</strong> <LegalContact /></p>
      </address>
    </section>
  );
}

export function LegalLinks() {
  return (
    <nav className="container legal-footer" aria-label="Legal">
      {pages.map(([label, href]) => <Link key={href} href={href}>{label}</Link>)}
    </nav>
  );
}

export function LegalPage({ title, children }: { title: string; children: ReactNode }) {
  return (
    <article className="container page legal-page">
      <h1>{title}</h1>
      {children}
    </article>
  );
}
