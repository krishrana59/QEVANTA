import Link from "next/link";
import { ArrowRight, MessageCircle, PackageCheck, QrCode, UsersRound } from "lucide-react";
import { LandingBanner } from "@/components/landing-banner";
import { RestoreOwnerHome } from "@/components/platform/shared";
import "./landing.css";

export const metadata = {
  alternates: { canonical: "/" },
  description: "Qevanta helps local businesses manage live queues and service orders, with QR booking and opt-in WhatsApp updates.",
};

const features = [
  { Icon: MessageCircle, tone: "green", title: "WhatsApp updates", text: "Send supported queue and order updates to customers who opt in when WhatsApp is enabled for your business." },
  { Icon: UsersRound, tone: "amber", title: "Live queue", text: "Customers can see how many people are ahead and check their estimated wait before they leave home." },
  { Icon: PackageCheck, tone: "blue", title: "Order and service tracking", text: "Share the progress and expected completion dates of tailoring, repairs, and other service orders." },
  { Icon: QrCode, tone: "red", title: "QR code for your shop", text: "Display your queue QR code so walk-in customers can scan it and join from their phone." },
];

export default function Home() {
  return (
    <div className="landing">
      <RestoreOwnerHome />
      <LandingBanner />
      <section className="landing-about" aria-labelledby="landing-about-title">
        <p className="landing-eyebrow">About Qevanta</p>
        <h2 id="landing-about-title">Your customers stay informed.<br />You stay focused on work.</h2>
        <p className="landing-intro">
          Qevanta brings queues and service orders together for local businesses.
          Give your customers a way to check their turn or track an order without calling your shop.
        </p>
        <div className="landing-feature-grid">
          {features.map(({ Icon, tone, title, text }) => (
            <div className="landing-feature" key={title}>
              <Icon size={23} strokeWidth={1.75} data-tone={tone} aria-hidden />
              <h3>{title}</h3>
              <p>{text}</p>
            </div>
          ))}
        </div>
      </section>
      <section id="how-it-works" className="landing-steps" aria-labelledby="landing-steps-title">
        <h2 id="landing-steps-title">How it works</h2>
        <ol>
          <li>Register your business and add your services.</li>
          <li>Customers join your queue or track their service order.</li>
          <li>Keep customers informed as their queue or order progresses.</li>
        </ol>
      </section>
      <section className="landing-callout">
        <h2>Ready to spend less time on follow-up calls?</h2>
        <Link className="landing-button" href="/owner/register/">Register your business <ArrowRight size={16} aria-hidden /></Link>
      </section>
    </div>
  );
}
