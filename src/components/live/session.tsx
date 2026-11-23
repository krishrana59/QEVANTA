"use client";
import {
  createContext,
  useContext,
  useEffect,
  useState,
  type ReactNode,
  type FormEvent,
} from "react";
import type { User } from "@supabase/supabase-js";
import { liveConfigured, supabase } from "@/lib/supabase/client";
import { OtpChallenge } from "./otp-challenge";
const Session = createContext<{ user: User | null; ready: boolean }>({
  user: null,
  ready: false,
});
export function QueueSession({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<{ user: User | null; ready: boolean }>(
    { user: null, ready: !liveConfigured },
  );
  useEffect(() => {
    if (!liveConfigured) return;
    const { data } = supabase().auth.onAuthStateChange((_event, session) =>
      setSession({ user: session?.user ?? null, ready: true }),
    );
    return () => data.subscription.unsubscribe();
  }, []);
  return <Session.Provider value={session}>{children}</Session.Provider>;
}
export const useQueueSession = () => useContext(Session);
export function PhoneAccess() {
  const { user, ready } = useQueueSession();
  const [phone, setPhone] = useState("+91");
  const sitekey = process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY;
  const [captchaToken, setCaptchaToken] = useState(""),
    [challenge, setChallenge] = useState(0);
  const [code, setCode] = useState("");
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      const auth = supabase().auth;
      const result = user
        ? await auth.signOut({ scope: "local" })
        : sent
          ? await auth.verifyOtp({
              phone,
              token: code,
              type: "sms",
              options: { captchaToken },
            })
          : await auth.signInWithOtp({ phone, options: { captchaToken } });
      if (result.error) throw result.error;
      if (user || sent) {
        setCode("");
        setSent(false);
      } else setSent(true);
    } catch (e) {
      setError(
        e instanceof Error ? e.message : "Unable to verify this request.",
      );
    } finally {
      if (sitekey) {
        setCaptchaToken("");
        setChallenge((n) => n + 1);
      }
      setBusy(false);
    }
  }
  if (!ready) return <p role="status">Restoring your session…</p>;
  return (
    <form className="panel form-panel phone-access" onSubmit={submit}>
      {user ? (
        <div className="row between">
          <span>
            Signed in ·{" "}
            {user.phone ? "•••• " + user.phone.slice(-4) : "Current account"}
          </span>
          <button className="plain" disabled={busy}>
            Sign out
          </button>
        </div>
      ) : (
        <>
          <h3>{sent ? "Verify your phone" : "Sign in with your phone"}</h3>
          {sent ? (
            <label>
              SMS code for {phone}
              <input
                required
                autoFocus
                inputMode="numeric"
                autoComplete="one-time-code"
                pattern="[0-9]{4,10}"
                value={code}
                onChange={(e) => setCode(e.target.value)}
              />
            </label>
          ) : (
            <label>
              Mobile number with country code
              <input
                type="tel"
                required
                autoComplete="tel"
                pattern={"\\+[1-9][0-9]{6,14}"}
                value={phone}
                onChange={(e) => setPhone(e.target.value.trim())}
              />
            </label>
          )}
          <div className="inline-actions">
            {sitekey && (
              <OtpChallenge
                sitekey={sitekey}
                key={challenge}
                onToken={setCaptchaToken}
              />
            )}
            <button
              className="button secondary"
              disabled={busy || (!!sitekey && !captchaToken)}
            >
              {busy
                ? "Please wait…"
                : sent
                  ? "Verify code"
                  : "Request SMS code"}
            </button>
            {sent && (
              <button
                className="plain"
                type="button"
                onClick={() => {
                  setCode("");
                  setSent(false);
                  setError("");
                }}
              >
                Change number or request another code
              </button>
            )}
          </div>
        </>
      )}
      {error && (
        <p role="alert" className="error-message">
          {error}
        </p>
      )}
    </form>
  );
}
