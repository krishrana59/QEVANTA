"use client";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { type FormEvent } from "react";
import { z } from "zod";
import { categories, platform, profile, workspaceUrl } from "@/lib/platform";
import { liveConfigured, ensureOwnerSession } from "@/lib/supabase/client";
import { useQueueSession } from "../live/session";
import { fields, ReadState, usePlatformRead } from "./shared";
import { ResultMessage, useOrderAction } from "../orders/use-order-action";
import { Onboarding } from "../onboarding";
const optionalProfile = profile.nullable();
type Profile = z.infer<typeof profile>;
function ProfileFields({ p }: { p?: Profile }) {
  return (
    <>
      <label>
        Description
        <textarea
          required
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
      {!p && <small>Your contact number appears on the business page. </small>}
      <div className="form-pair">
        <label>
          Opening time
          <input
            type="time"
            name="opens"
            required
            defaultValue={p?.opens.slice(0, 5) ?? "09:00"}
          />
        </label>
        <label>
          Closing time
          <input
            type="time"
            name="closes"
            required
            defaultValue={p?.closes.slice(0, 5) ?? "18:00"}
          />
        </label>
      </div>
      <label>
        Time zone
        <input name="zone" required defaultValue={p?.zone ?? "Asia/Kolkata"} />
      </label>
    </>
  );
}
export function Registration() {
  const { user, ready } = useQueueSession();
  const legacy = useSearchParams().get("queue") === "1";
  if (legacy) return <Onboarding live />;
  return (
    <div className="container page narrow">
      <Link className="back" href="/owner/">
        Owner dashboard
      </Link>
      <h1>Register your business with Qevanta</h1>
      {(!user || user.is_anonymous) && <p>Workspace access is saved in this browser. Clearing site data or signing out can permanently remove your access.</p>}
      {ready ? <RegistrationForm /> : <p role="status">Loading registration...</p>}
      <Link className="text-link" href="/owner/register/?queue=1">
        Queue-only registration
      </Link>
    </div>
  );
}
function RegistrationForm() {
  const a = useOrderAction(),
    router = useRouter();
  function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const details = fields(e.currentTarget);
    void a.run(
      details,
      async (key) => {
        await ensureOwnerSession();
        router.push(
          workspaceUrl(
            z
              .uuid()
              .parse(
                await platform("onboard_business", {
                  request_key: key,
                  details,
                }),
              ),
          ),
        );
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
        Neighborhood
        <input name="area" required maxLength={80} />
      </label>
      <label>
        Category
        <select name="category">
          {categories.map((c) => (
            <option key={c}>{c}</option>
          ))}
        </select>
      </label>
      <p>
        Barbers, salons, clinics and restaurants start with a basic queue.
        Tailoring, repairs and other services start with order tracking.
      </p>
      <ProfileFields />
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
      <button className="button primary" disabled={a.busy}>
        Create workspace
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
          opens_at: f.opens,
          closes_at: f.closes,
          zone: f.zone,
        });
        refresh();
      },
      "Profile saved.",
    );
  }
  return (
    <details className="panel">
      <summary>Edit public profile and hours</summary>
      <form onSubmit={save} className="form-panel">
        <ProfileFields p={p} />
        <button className="button secondary" disabled={a.busy}>
          Save profile
        </button>
        <ResultMessage {...a} />
      </form>
    </details>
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
        <p>
          {p.opens.slice(0, 5)} – {p.closes.slice(0, 5)} · {p.zone}
        </p>
      </section>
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
