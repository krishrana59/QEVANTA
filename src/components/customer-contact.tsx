"use client";
import { useState, type FormEvent, type ReactNode } from "react";
import { supabase } from "@/lib/supabase/client";
import { LoadProblem } from "./live/queue-ui";
import { useResource } from "./live/use-queue";

async function contactVerified() {
  const { data, error } = await supabase().rpc("customer_contact_verified", {});
  if (error) throw new Error(error.message);
  return data === true;
}

export function CustomerContact({ children }: { children: ReactNode }) {
  const status = useResource("customer-contact", null, contactVerified, false);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const destination = process.env.NEXT_PUBLIC_WHATSAPP_VERIFICATION_NUMBER ?? "";
  async function begin(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const mobile = String(new FormData(event.currentTarget).get("mobile") ?? "");
    setBusy(true);
    setError("");
    try {
      const result = await supabase().rpc("begin_whatsapp_verification", { mobile });
      if (result.error || !result.data) throw new Error(result.error?.message || "Could not start verification.");
      setMessage(result.data);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Verification unavailable. Please retry.");
    } finally {
      setBusy(false);
    }
  }
  if (status.error) return <LoadProblem message={status.error} retry={status.refresh} />;
  if (status.data === null) return <p role="status">Checking your verified contact…</p>;
  if (status.data) return <>{children}</>;
  return <section className="panel form-panel">
    <h2>Verify your WhatsApp number</h2>
    <p>Use the number you gave the business. You choose notification preferences separately for each business.</p>
    {!/^[1-9][0-9]{6,14}$/.test(destination) ? <p role="status">WhatsApp verification is currently unavailable. Contact the business for help.</p> :
      <form onSubmit={begin} className="form-panel">
        <label>Your WhatsApp number<input type="tel" name="mobile" autoComplete="tel" required placeholder="+91…" onChange={() => setMessage("")} /></label>
        <button className="button secondary" disabled={busy}>{busy ? "Preparing…" : message ? "Request a fresh verification" : "Start verification"}</button>
      </form>}
    {message && <div className="stack">
      <p>Open WhatsApp and send the prepared message from your own number within 10 minutes. Check that the email in the message is yours.</p>
      <a className="button secondary" href={"https://wa.me/" + destination + "?text=" + encodeURIComponent(message)}
        target="_blank" rel="noopener noreferrer">Open WhatsApp</a>
      <button className="plain" onClick={status.refresh}>Check verification</button>
      <p>If this number is already linked, sign in with the original email. Contact the business if you need help.</p>
    </div>}
    {error && <p role="alert">{error}</p>}
  </section>;
}
