import type { Metadata, Viewport } from "next";
import "@fontsource/dm-sans/latin-400.css";
import "@fontsource/dm-sans/latin-500.css";
import "@fontsource/dm-sans/latin-600.css";
import "@fontsource/dm-sans/latin-700.css";
import "@fontsource/lora/latin-500.css";
import "@fontsource/lora/latin-500-italic.css";
import "./globals.css";
import { Header } from "@/components/header";
import { Brand } from "@/components/brand";
import { Pwa } from "@/components/pwa";
import { QueueSession } from "@/components/live/session";
import { getSupabasePublicConfig } from "@/lib/supabase/config";
import Link from "next/link";
export const metadata: Metadata = {
  metadataBase: new URL("https://www.qevanta.in"),
  title: {
    default: "Qevanta — Less Waiting. More Business.",
    template: "%s | Qevanta",
  },
  description:
    "Discover local businesses, explore sample queues, and track service orders with Qevanta.",
  manifest: "/manifest.webmanifest",
  icons: { icon: "/qevanta-icon.svg", apple: "/icon-192.png" },
};
export const viewport: Viewport = { themeColor: "#f7d563" };
export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en">
      <body>
        <QueueSession>
          <a href="#main" className="skip-link">
            Skip to content
          </a>
          <Header />
          <main id="main">{children}</main>
          <footer>
            <div className="container footer-inner">
              <Brand />
              <span>
                {getSupabasePublicConfig()
                  ? "Qevanta · Less Waiting. More Business."
                  : "Demo · Simulated experience"}
              </span>
              <Link href="/owner/register/">Register a business</Link>
              <Link href="/pricing/">Business plans</Link>
            </div>
          </footer>
          <Pwa />
        </QueueSession>
      </body>
    </html>
  );
}
