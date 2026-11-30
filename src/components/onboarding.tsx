"use client";
import { useRef, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { Store, ChevronLeft, Check } from "lucide-react";
import { businesses, money } from "@/lib/catalog";
import { registerBusiness } from "@/lib/demo-store";
import { categories, type Category, type Module } from "@/lib/types";
import { DemoNote } from "./ui";
import { PhoneAccess, useQueueSession } from "./live/session";
import { command } from "@/lib/supabase/client";
export function Onboarding({ live = false }: { live?: boolean }) {
  const { user } = useQueueSession();
  const [busy, setBusy] = useState(false);
  const registrationKey = useRef<string | null>(null);
  const router = useRouter();
  const [step, setStep] = useState(0);
  const [name, setName] = useState("");
  const [area, setArea] = useState("");
  const [category, setCategory] = useState<Category>("Barbershops");
  const [modules, setModules] = useState<Module[]>(["queue"]);
  const [service, setService] = useState("");
  const [price, setPrice] = useState("250");
  const [duration, setDuration] = useState("30");
  const [error, setError] = useState("");
  async function submit(e: FormEvent) {
    e.preventDefault();
    setError("");
    if (step === 0 && (!name.trim() || !area.trim())) {
      setError("Enter your business name and neighborhood.");
      return;
    }
    if (step === 1 && (!modules.length || !service.trim())) {
      setError("Select a service module and enter a service name.");
      return;
    }
    if (step < 2) {
      setStep(step + 1);
      return;
    }
    const id = crypto.randomUUID();
    if (live) {
      if (!user?.email_confirmed_at || busy) return;
      setBusy(true);
      try {
        registrationKey.current ??= crypto.randomUUID();
        const shop = await command("register_queue_business", {
          shop_name: name.trim(),
          area_name: area.trim(),
          category_name: category,
          service_name: service.trim(),
          service_minutes: Number(duration),
          service_price: Number(price),
          registration_key: registrationKey.current,
        });
        router.push("/owner/?business=" + shop);
      } catch (e) {
        setError(e instanceof Error ? e.message : "Registration failed.");
        setBusy(false);
      }
      return;
    }
    await registerBusiness({
      id,
      name: name.trim(),
      area: area.trim(),
      category,
      image: businesses.find((b) => b.category === category)!.image,
      description:
        name.trim() +
        " offers " +
        service.trim().toLowerCase() +
        " in " +
        area.trim() +
        ".",
      modules,
      wait: 0,
      rating: "New",
      hours: "Hours to be confirmed",
      services: [
        {
          id: id + "-1",
          name: service.trim(),
          price: Number(price),
          minutes: Number(duration),
        },
      ],
    });
    router.push("/owner/?demo=1&business=" + id);
  }
  return (
    <div className="container page narrow">
      <Link className="back" href="/owner/">
        <ChevronLeft size={15} />
        Owner dashboard
      </Link>
      <span className="eyebrow">
        <Store size={16} />
        BUSINESS ONBOARDING
      </span>
      <h1>Register your business</h1>
      <p className="lead">
        {live
          ? "Register your shop and set up its first queue service."
          : "Build a local demo workspace for your services."}
      </p>
      {live && <PhoneAccess emailLogin />}
      {live && user && !user.is_anonymous && !user.email_confirmed_at && <p>Sign out and verify your email to register a business.</p>}
      <ol className="stepper">
        {["Business details", "Services", "Review"].map((text, i) => (
          <li
            key={text}
            className={i <= step ? "on" : ""}
            aria-current={i === step ? "step" : undefined}
          >
            <span>{i < step ? <Check size={14} /> : i + 1}</span>
            {text}
          </li>
        ))}
      </ol>
      <form className="panel form-panel" onSubmit={submit}>
        <h2>
          {["Business details", "Service setup", "Review your workspace"][step]}
        </h2>
        {step === 0 ? (
          <>
            <label>
              Business name
              <input
                autoComplete="organization"
                required
                maxLength={80}
                placeholder="e.g. Cedar Studio"
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            </label>
            <label>
              Category
              <select
                value={category}
                onChange={(e) => setCategory(e.target.value as Category)}
              >
                {categories.map((c) => (
                  <option key={c}>{c}</option>
                ))}
              </select>
            </label>
            <label>
              Neighborhood in Bengaluru
              <input
                required
                maxLength={60}
                placeholder="e.g. Indiranagar"
                value={area}
                onChange={(e) => setArea(e.target.value)}
              />
            </label>
          </>
        ) : step === 1 ? (
          <>
            {!live && (
              <fieldset>
                <legend>Service modules</legend>
                {(["queue", "orders"] as const).map((m) => (
                  <label className="checkbox" key={m}>
                    <input
                      type="checkbox"
                      checked={modules.includes(m)}
                      onChange={() =>
                        setModules(
                          modules.includes(m)
                            ? modules.filter((v) => v !== m)
                            : [...modules, m],
                        )
                      }
                    />
                    {m === "queue" ? "Remote queue" : "Service orders"}
                  </label>
                ))}
              </fieldset>
            )}
            <label>
              First service name
              <input
                required
                maxLength={70}
                placeholder="e.g. Signature haircut"
                value={service}
                onChange={(e) => setService(e.target.value)}
              />
            </label>
            <div className="form-pair">
              <label>
                Price (₹)
                <input
                  required
                  type="number"
                  min="0"
                  max="1000000"
                  step="1"
                  value={price}
                  onChange={(e) => setPrice(e.target.value)}
                />
              </label>
              <label>
                Duration (minutes)
                <input
                  required
                  type="number"
                  min="1"
                  max="1440"
                  value={duration}
                  onChange={(e) => setDuration(e.target.value)}
                />
              </label>
            </div>
          </>
        ) : (
          <dl className="review">
            {[
              ["Business", name],
              ["Category", category],
              ["Neighborhood", area],
              [
                "Modules",
                modules
                  .map((m) =>
                    m === "queue" ? "Remote queue" : "Service orders",
                  )
                  .join(", "),
              ],
              [
                "First service",
                service +
                  " · " +
                  money(Number(price)) +
                  " · " +
                  duration +
                  " min",
              ],
            ].map(([k, v]) => (
              <div key={k}>
                <dt>{k}</dt>
                <dd>{v}</dd>
              </div>
            ))}
          </dl>
        )}
        {error && (
          <p role="alert" className="error-message">
            {error}
          </p>
        )}
        <div className="inline-actions">
          {step > 0 && (
            <button
              type="button"
              className="button secondary"
              onClick={() => {
                setStep(step - 1);
                setError("");
              }}
            >
              Back
            </button>
          )}
          <button
            className="button primary"
            type="submit"
            disabled={busy || (live && step === 2 && !user?.email_confirmed_at)}
          >
            {busy
              ? "Creating…"
              : step === 2
                ? live
                  ? "Register business"
                  : "Create demo workspace"
                : "Continue"}
          </button>
        </div>
      </form>
      {live ? (
        <p className="meta">
          Your queue starts closed. Set hours and capacity in the owner
          dashboard before opening it.
        </p>
      ) : (
        <DemoNote>
          Use sample details. Registration creates a workspace on this device
          only.
        </DemoNote>
      )}
    </div>
  );
}
