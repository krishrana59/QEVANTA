import Image from "next/image";
import Link from "next/link";
import {
  MapPin,
  Compass,
  Clock3,
  Ticket,
  Store,
  ChevronRight,
  ScanLine,
  PackageCheck,
  CircleHelp,
} from "lucide-react";
import { businesses } from "@/lib/catalog";
import { categories } from "@/lib/types";
import { CategoryIcon } from "@/components/category";
import { BusinessCard } from "@/components/business-card";
import { LiveFeatured } from "@/components/live/featured";
import { getSupabasePublicConfig } from "@/lib/supabase/config";
import { RestoreOwnerHome } from "@/components/platform/shared";
export const metadata = { alternates: { canonical: "/" } };

export default function Home() {
  const live = Boolean(getSupabasePublicConfig());
  return (
    <>
      <RestoreOwnerHome />
      <section className="hero">
        <div className="hero-image">
          <Image
            priority
            src="/images/hero.jpg"
            alt="A barber carefully trimming a customer's beard"
            fill
            sizes="85vw"
          />
        </div>
        <div className="hero-shade" />
        <div className="container hero-inner">
          <div className="hero-copy">
            <span className="hero-location">
              <MapPin size={14} />
              Bengaluru, India
            </span>
            <h1>
              Less Waiting.
              <br />
              <em>More Business.</em>
            </h1>
            <p>
              Discover local businesses, join a queue from anywhere,
              <br className="desktop-break" /> and track your service in one
              place.
            </p>
            <div className="hero-buttons">
              <Link className="button primary" href="/discover/">
                <Compass size={18} />
                Explore businesses
              </Link>
              <a className="how-link" href="#how-it-works">
                <CircleHelp size={17} />
                How it works
              </a>
            </div>
          </div>
          <div className="ticket">
            <div className="ticket-top">
              <span>
                <Ticket size={15} />
                QUEUE PREVIEW
              </span>
              <small>DEMO</small>
            </div>
            <div className="ticket-name">The Gentleman’s Cut</div>
            <span className="ticket-service">Signature haircut</span>
            <div className="ticket-divider" />
            <div className="ticket-stats">
              <div>
                <span>People ahead</span>
                <strong>03</strong>
              </div>
              <div>
                <span>Estimated wait</span>
                <strong>
                  15 <small>min</small>
                </strong>
              </div>
              <div className="barcode" aria-hidden="true" />
            </div>
          </div>
        </div>
      </section>
      <div className="container">
        <section className="category-section">
          <div className="section-heading">
            <h2>Browse by category</h2>
            <span className="secondary-label">{categories.length} categories</span>
          </div>
          <div className="category-grid">
            {categories.map((c) => (
              <Link
                className="category-link"
                href={"/discover/?category=" + encodeURIComponent(c)}
                key={c}
              >
                <CategoryIcon category={c} />
                <span>{c}</span>
              </Link>
            ))}
          </div>
        </section>
        <section className="featured">
          <div className="section-heading">
            <div>
              <span className="eyebrow">
                <span className="accent-line" />
                LOCAL DISCOVERY
              </span>
              <h2>In your neighborhood</h2>
            </div>
            <Link className="text-link" href="/discover/">
              View all businesses <ChevronRight size={16} />
            </Link>
          </div>
          {live ? (
            <LiveFeatured />
          ) : (
            <>
              <div className="cards">
                {businesses.slice(0, 3).map((b) => (
                  <BusinessCard key={b.id} business={b} />
                ))}
              </div>
              <p className="sample-caption">
                Illustrative listings and wait times for Bengaluru.
              </p>
            </>
          )}
        </section>
        <section id="how-it-works" className="how-section">
          <h2>How Qevanta works</h2>
          <div className="how-grid">
            {[
              {
                Icon: Store,
                title: "Find a local business",
                text: "Explore nearby shops, compare services, and check estimated waits.",
              },
              {
                Icon: ScanLine,
                title: "Take a queue ticket",
                text: "Try joining remotely or open a business page from its QR code.",
              },
              {
                Icon: PackageCheck,
                title: "Follow your service",
                text: "Keep your queue position and service order progress together in My activity.",
              },
            ].map(({ Icon, title, text }) => (
              <div key={title}>
                <Icon size={23} />
                <h3>{title}</h3>
                <p>{text}</p>
              </div>
            ))}
          </div>
          <p className="sample-caption">
            <Clock3 size={14} />{" "}
            {live
              ? "Queue estimates update as services progress."
              : "Demo activity stays on this device. Bookings and notifications are simulated."}
          </p>
        </section>
      </div>
    </>
  );
}
