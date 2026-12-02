import Link from "next/link";
import { Zap } from "lucide-react";
import { WorkspaceMode } from "@/components/live/workspace";
import { Registration } from "@/components/platform/profile";
import { ThemeToggle } from "@/components/theme-toggle";
import "./registration.css";

export const metadata = { title: "Register a business" };

export default function Page() {
  return (
    <div className="registration-page">
      <div className="registration-shell">
        <header className="registration-header">
          <Link className="registration-brand" href="/owner/" aria-label="Qevanta business dashboard">
            <span><Zap size={18} strokeWidth={2} aria-hidden /></span>Qevanta
          </Link>
          <ThemeToggle />
        </header>
        <WorkspaceMode live={<Registration />} demo={<Registration demo />} />
        <footer className="registration-footer">
          <span>Qevanta · Less waiting. More business.</span>
          <Link href="/owner/">Owner dashboard</Link>
        </footer>
      </div>
    </div>
  );
}
