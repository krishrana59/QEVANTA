"use client";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useState, type FormEvent } from "react";
import { z } from "zod";
import { CircleCheck, MessageCircle, QrCode, UsersRound } from "lucide-react";
import {
  categories,
  discoveryCategory,
  usesQueue,
  platform,
  profile,
  workspaceUrl,
  workspaces,
} from "@/lib/platform";
import { liveConfigured } from "@/lib/supabase/client";
import { PhoneAccess, useQueueSession } from "../live/session";
import { RegistrationStep } from "../registration-step";
import { fields, ReadState, usePlatformRead } from "./shared";
import { ResultMessage, useOrderAction } from "../orders/use-order-action";
import { businesses } from "@/lib/catalog";
import { registerBusiness } from "@/lib/demo-store";
const optionalProfile = profile.nullable();
type Profile = z.infer<typeof profile>;
function ProfileFields({ p, queue }: { p?: Profile; queue: boolean }) {
  return (
    <>
      <label>
        Description
        <textarea
          maxLength={1000}
          name="description"
          defaultValue={p?.description}
        />
      </label>
      <label>
        Public address
        <input
          required
          name="address"
          maxLength={300}
          defaultValue={p?.address}
        />
      </label>
      <label>
        {p ? "Public contact details" : "Business contact phone"}
        <input
          required
          type={p ? "text" : "tel"}
          autoComplete={p ? undefined : "tel"}
          name="contact"
          maxLength={150}
          defaultValue={p?.contact}
        />
      </label>
      {!p && <small>Your contact number appears on the business page.</small>}
      {(p || queue) && (
        <>
          {!queue && <small>Business hours are optional. Set both times or leave both blank.</small>}
          <div className="form-pair">
            <label>
              Opening time
              <input
                type="time"
                name="opens"
                required={queue}
                defaultValue={p ? (p.opens?.slice(0, 5) ?? "") : "09:00"}
              />
            </label>
            <label>
              Closing time
              <input
                type="time"
                name="closes"
                required={queue}
                defaultValue={p ? (p.closes?.slice(0, 5) ?? "") : "18:00"}
              />
            </label>
          </div>
          <label>
            Time zone
            <input
              name="zone"
              required
              defaultValue={p?.zone ?? "Asia/Kolkata"}
            />
          </label>
        </>
      )}
    </>
  );
}
const registrationBenefits = [
  { Icon: MessageCircle, tone: "green", title: "Automatic WhatsApp Updates",
    text: "Send supported updates to customers who opt in when WhatsApp is enabled." },
  { Icon: UsersRound, tone: "gold", title: "Live Queue Dashboard",
    text: "See who is waiting and call the next customer." },
  { Icon: QrCode, tone: "blue", title: "QR Code for Your Counter",
    text: "Walk-ins scan to join your queue from their phone." },
];

export function Registration({ demo = false }: { demo?: boolean }) {
  const { user, ready } = useQueueSession();
  return (
    <div className="registration-main">
      <section className="registration-intro" aria-labelledby="registration-heading">
        <p className="registration-eyebrow">For business owners</p>
        <h1 id="registration-heading">Register your business with Qevanta</h1>
        <p className="registration-lead">Set up your workspace so customers can join your queue or follow their orders.</p>
        <ul className="registration-benefits">
          {registrationBenefits.map(({ Icon, tone, title, text }) => (
            <li key={title}>
              <Icon size={22} strokeWidth={1.8} data-tone={tone} aria-hidden />
              <div><h2>{title}</h2><p>{text}</p></div>
            </li>
          ))}
        </ul>
      </section>
      <section className="registration-card" aria-label="Business registration">
        {demo ? (
          <div className="registration-details">
            <p>Demo workspace · Use sample details on this device.</p>
            <RegistrationForm demo />
          </div>
        ) : !ready ? (
          <p role="status">Restoring your session…</p>
        ) : !user || user.is_anonymous ? (
          <PhoneAccess emailLogin registration />
        ) : user.email_confirmed_at ? (
          <LiveRegistration key={user.id} />
        ) : (
          <div className="registration-details">
            <p>Sign out and verify your email to register a business.</p>
            <PhoneAccess emailLogin />
          </div>
        )}
      </section>
    </div>
  );
}
function LiveRegistration() {
  const router = useRouter();
  const createAnother = useSearchParams().get("new") === "1";
  const memberships = usePlatformRead("tenant_workspaces", {}, workspaces);
  const returningOwner = memberships.data?.some((business) => business.role === "owner");
  useEffect(() => {
    if (returningOwner && !createAnother && !memberships.error) router.replace("/owner/");
  }, [createAnother, memberships.error, returningOwner, router]);
  if (!memberships.data || memberships.error)
    return <ReadState {...memberships} retry={memberships.refresh} />;
  if (returningOwner && !createAnother) return <p role="status">Opening your workspace...</p>;
  return (
    <div className="registration-details">
      <RegistrationStep step={3} />
      <h2>Add your business details</h2>
      <p className="registration-verified"><CircleCheck size={18} aria-hidden /> Email verified</p>
      <RegistrationForm />
    </div>
  );
}
function RegistrationForm({ demo = false }: { demo?: boolean }) {
  const [category, setCategory] = useState<(typeof categories)[number]>(
    categories[0],
  );
  const queue = usesQueue(category);
  const a = useOrderAction(),
    router = useRouter();
  function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const details = fields(e.currentTarget);
    if (!/^\+?[1-9][0-9]{6,14}$/.test(details.contact.replace(/[ ()-]/g, ""))) {
      a.setError("Enter a valid contact phone.");
      return;
    }
    void a.run(
      details,
      async (key) => {
        if (demo) {
          const label = discoveryCategory[category];
          await registerBusiness({
            id: key,
            name: details.name,
            area: details.address,
            category: label,
            description: details.description,
            modules: [queue ? "queue" : "orders"],
            image:
              businesses.find((b) => b.category === label)?.image ??
              businesses[0].image,
            hours: queue
              ? details.opens + " – " + details.closes
              : "Hours to be confirmed",
            wait: 0,
            rating: "New",
            services: queue
              ? [
                  {
                    id: key + "-1",
                    name: details.service,
                    minutes: Number(details.minutes),
                    price: 0,
                  },
                ]
              : [],
          });
          router.push("/owner/?demo=1&business=" + key);
          return;
        }
        const id = z
          .uuid()
          .parse(
            await platform("onboard_business", { request_key: key, details }),
          );
        router.push(workspaceUrl(id));
      },
      "Workspace created.",
    );
  }
  return (
    <form className="panel form-panel" onSubmit={save}>
      <label>
        Business name
        <input name="name" required maxLength={80} />
      </label>
      <label>
        Owner name
        <input name="owner_name" autoComplete="name" required maxLength={80} />
      </label>
      <label>
        Category
        <select
          aria-label="Business category"
          name="category"
          value={category}
          onChange={(e) => setCategory(e.target.value as typeof category)}
        >
          {categories.map((c) => (
            <option key={c}>{c}</option>
          ))}
        </select>
      </label>
      <p>
        Barbers, salons, clinics and restaurants start with a basic queue.
        Tailoring, repairs and other services start with order tracking.
      </p>
      <ProfileFields queue={queue} />
      {queue && (
        <>
          <label>
            First service
            <input name="service" required maxLength={80} />
          </label>
          <label>
            Estimated service duration (minutes)
            <input
              name="minutes"
              type="number"
              min={1}
              max={1440}
              defaultValue={20}
              required
            />
          </label>
        </>
      )}
      <button className="button primary" disabled={a.busy}>
        {demo ? "Create demo workspace" : "Create workspace"}
      </button>
      <ResultMessage {...a} />
    </form>
  );
}
export function ProfileEditor({
  p,
  refresh,
}: {
  p: Profile;
  refresh: () => void;
}) {
  const a = useOrderAction();
  function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = fields(e.currentTarget);
    void a.run(
      f,
      async () => {
        await platform("save_shop_profile", {
          shop: p.id,
          about: f.description,
          street: f.address,
          contact_info: f.contact,
          opens_at: f.opens || null,
          closes_at: f.closes || null,
          zone: f.zone,
        });
        refresh();
      },
      "Profile saved.",
    );
  }
  return (
    <section className="panel">
      <h2>Business information</h2>
      <p>Public contact details and opening hours.</p>
      <form onSubmit={save} className="form-panel">
        <ProfileFields p={p} queue={p.queue} />
        <button className="button secondary" disabled={a.busy}>
          Save profile
        </button>
        <ResultMessage {...a} />
      </form>
    </section>
  );
}
export function PublicShop() {
  const id = useSearchParams().get("business");
  return (
    <div className="container page narrow">
      <Link className="back" href="/discover/">
        Discover businesses
      </Link>
      {!liveConfigured || !z.uuid().safeParse(id).success ? (
        <p>Open a registered business link on a connected workspace.</p>
      ) : (
        <Shop id={id!} />
      )}
    </div>
  );
}
function Shop({ id }: { id: string }) {
  const r = usePlatformRead("public_business", { shop: id }, optionalProfile);
  if (!r.received || r.error) return <ReadState {...r} retry={r.refresh} />;
  const p = r.data;
  if (!p) return <p>Business unavailable.</p>;
  return (
    <>
      <span className="eyebrow">
        {p.category} · {p.area}
      </span>
      <h1>{p.name}</h1>
      <p>{p.description}</p>
      <section className="panel">
        <h2>Visit or contact</h2>
        <p>{p.address || p.area}</p>
        <p>{p.contact}</p>
        {p.opens && p.closes && (
          <p>
            {p.opens.slice(0, 5)} – {p.closes.slice(0, 5)} · {p.zone}
          </p>
        )}
      </section>
      {(p.queue || p.services.length > 0) && (
        <>
          <h2>Services</h2>
          {p.services.length ? (
            p.services.map((s, i) => (
              <div className="live-token" key={i}>
                <strong>{s.name}</strong>
                <span>{s.minutes} min</span>
              </div>
            ))
          ) : (
            <p>No services listed yet.</p>
          )}
        </>
      )}
      {p.suspended ? (
        <p role="status">This business is temporarily unavailable.</p>
      ) : (
        <Link
          className="button primary"
          href={p.queue ? "/queue/?shop=" + id : "/orders/"}
        >
          {p.queue ? "Open live queue" : "Track my orders"}
        </Link>
      )}
    </>
  );
}
