"use client";

import Link from "next/link";
import { ArrowRight, Pause, Play } from "lucide-react";
import { useEffect, useState, useSyncExternalStore } from "react";
import { CategoryIcon } from "./category";
import type { Category } from "@/lib/types";

const banners = [
  { category: "Barbershops", image: "barbershop", line: "Less waiting.", accent: "More business.", text: "Let customers join your queue before they arrive and check their estimated wait." },
  { category: "Salons", image: "salon", line: "Less waiting.", accent: "More style.", text: "Give clients a place to check their turn while your team focuses on the service." },
  { category: "Boutique & Tailoring", image: "tailoring", line: "Less chasing.", accent: "More stitching.", text: "Track orders from fitting to pickup and share progress with your customers." },
  { category: "Bike repair", image: "bike-repair", line: "Fewer calls.", accent: "More repairs.", text: "Share repair progress and let riders check when their bike is ready for pickup." },
  { category: "Appliance repair", image: "appliance-repair", line: "Clear updates.", accent: "Smoother repairs.", text: "Keep repair orders, expected completion dates, and pickup details in one place." },
  { category: "Clinics", image: "clinic", line: "Less waiting.", accent: "More care.", text: "Give visitors a queue token and a way to check their estimated wait." },
  { category: "Restaurants", image: "restaurant", line: "Shorter lines.", accent: "More hospitality.", text: "Let guests join the waitlist and check their place in line." },
  { category: "Other Services", image: "local-services", line: "Less follow-up.", accent: "More service.", text: "Manage service orders and give customers a place to follow their progress." },
] satisfies { category: Category; image: string; line: string; accent: string; text: string }[];

const rotationMs = 5000;
const motionQuery = "(prefers-reduced-motion: reduce)";
const reducedMotion = () => window.matchMedia(motionQuery).matches;
function subscribeMotion(callback: () => void) {
  const media = window.matchMedia(motionQuery);
  media.addEventListener("change", callback);
  return () => media.removeEventListener("change", callback);
}

export function LandingBanner() {
  const [frames, setFrames] = useState({ current: 0, previous: -1 });
  const [autoplay, setAutoplay] = useState<boolean | null>(null);
  const reduce = useSyncExternalStore(subscribeMotion, reducedMotion, () => false);
  const playing = autoplay ?? !reduce;
  const { current, previous } = frames;
  const next = (current + 1) % banners.length;
  const banner = banners[current];

  function selectBanner(index: number) {
    setFrames(frames => frames.current === index
      ? frames : { current: index, previous: frames.current });
  }

  useEffect(() => {
    if (!playing) return;
    const timer = window.setInterval(() => {
      if (!document.hidden) {
        setFrames(({ current }) => ({ previous: current, current: (current + 1) % banners.length }));
      }
    }, rotationMs);
    return () => window.clearInterval(timer);
  }, [current, playing]);

  return (
    <>
      <section className="landing-hero" aria-label="Qevanta for local businesses">
        <div className="landing-images" aria-hidden="true">
          {banners.map(({ image }, index) => {
            if (index !== current && index !== previous && index !== next) return null;
            const src = "/images/landing/" + image;
            return (
              // Responsive WebP files are prebuilt for the static Cloudflare export.
              // eslint-disable-next-line @next/next/no-img-element
              <img key={image} className={index === current ? "landing-banner-active" : index === previous ? "landing-banner-previous" : undefined}
                src={src + "-1440.webp"} srcSet={src + "-640.webp 640w, " + src + "-1440.webp 1440w"}
                sizes="(max-width: 630px) calc(100vw - 20px), 100vw"
                width={1440} height={960} alt="" decoding="async"
                fetchPriority={index === 0 && current === 0 ? "high" : "low"} />
            );
          })}
        </div>
        <div className="landing-hero-shade" />
        <div className="landing-hero-content">
          <div className="landing-hero-copy">
            <p className="landing-chip"><CategoryIcon category={banner.category} />{banner.category}</p>
            <h1>{banner.line}<br /><span>{banner.accent}</span></h1>
            <p className="landing-hero-description">{banner.text}</p>
          </div>
          <div className="landing-hero-actions">
            <Link className="landing-button" href="/owner/register/">Register your business <ArrowRight size={16} aria-hidden /></Link>
            <a className="landing-hero-link" href="#how-it-works">How it works</a>
          </div>
        </div>
        <div className="landing-carousel-controls" aria-label="Hero banners">
          {banners.map(({ category }, index) => (
            <button className="landing-carousel-dot" type="button" key={category}
              aria-label={"Show " + category} aria-pressed={index === current}
              onClick={() => selectBanner(index)} />
          ))}
          <button className="landing-carousel-toggle" type="button"
            aria-label={playing ? "Pause banners" : "Play banners"} onClick={() => setAutoplay(!playing)}>
            {playing ? <Pause size={15} aria-hidden /> : <Play size={15} aria-hidden />}
          </button>
        </div>
      </section>
      <section className="landing-services" aria-labelledby="landing-services-title">
        <div className="landing-section-heading">
          <h2 id="landing-services-title">Services we support</h2>
          <p>{banners.length} categories</p>
        </div>
        <div className="landing-category-grid">
          {banners.map(({ category }, index) => (
            <button type="button" aria-pressed={index === current}
              className="landing-category" key={category} onClick={() => selectBanner(index)}>
              <CategoryIcon category={category} /><span>{category}</span>
            </button>
          ))}
        </div>
      </section>
    </>
  );
}
