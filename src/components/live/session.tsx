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
import { useRouter } from "next/navigation";
import { ownerCallback, ownerDestination } from "@/lib/owner-auth";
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
    const url = new URL(location.href);
    const fragment = new URLSearchParams(url.hash.slice(1));
    if (
      url.pathname === "/" &&
      (url.searchParams.has("code") ||
        url.searchParams.has("token_hash") ||
        url.searchParams.has("error") ||
        fragment.has("access_token") ||
        fragment.has("error"))
    ) {
      location.replace(ownerCallback + url.search + url.hash);
      return;
    }
    const { data } = supabase().auth.onAuthStateChange((_event, session) =>
      setSession({ user: session?.user ?? null, ready: true }),
    );
    return () => data.subscription.unsubscribe();
  }, []);
  return <Session.Provider value={session}>{children}</Session.Provider>;
}
export const useQueueSession = () => useContext(Session);
export function PhoneAccess({ emailLogin = false }: { emailLogin?: boolean }) {
  const { user, ready } = useQueueSession();
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [phone, setPhone] = useState("+91");
  const sitekey = process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY;
  const [captchaToken, setCaptchaToken] = useState(""),
    [challenge, setChallenge] = useState(0);
  const [code, setCode] = useState("");
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [wait, setWait] = useState(0);
  useEffect(() => {
    if (!emailLogin) return;
    function tick() {
      const remaining =
        Number(sessionStorage.getItem("ql-email-retry") || 0) - Date.now();
      setWait(Math.max(0, Math.ceil(remaining / 1000)));
    }
    tick();
    const timer = window.setInterval(tick, 1000);
    return () => clearInterval(timer);
  }, [emailLogin]);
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
              ...(emailLogin
                ? { email: email.trim(), type: "email" as const }
                : { phone, type: "sms" as const }),
              token: code,
              options: { captchaToken },
            })
          : await auth.signInWithOtp({
              ...(emailLogin ? { email: email.trim() } : { phone }),
              options: {
                captchaToken,
                ...(emailLogin
                  ? {
                      emailRedirectTo: new URL(ownerCallback, location.origin)
                        .href,
                    }
                  : {}),
              },
            });
      if (result.error) {
        if (emailLogin && result.error.status === 429) {
          const delay = Math.max(
            60,
            Number(result.error.message.match(/(\d+) seconds?/i)?.[1]) || 0,
          );
          sessionStorage.setItem(
            "ql-email-retry",
            String(Date.now() + delay * 1000),
          );
          setWait(delay);
          throw new Error(
            "Supabase has limited email requests. Wait before retrying. An hourly email quota can take longer to reset.",
          );
        }
        if (result.error.code === "otp_expired")
          throw new Error(
            "The code expired or was already used. Request a fresh code.",
          );
        throw result.error;
      }
      if (
        !user &&
        sent &&
        emailLogin &&
        ["/owner", "/owner/register"].includes(
          location.pathname.replace(/\/$/, ""),
        )
      )
        router.replace(await ownerDestination());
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
            {emailLogin && user.email_confirmed_at
              ? "Verified email: " + user.email
              : user.phone
                ? "•••• " + user.phone.slice(-4)
                : "Current account"}
          </span>
          <button className="plain" disabled={busy}>
            Sign out
          </button>
        </div>
      ) : (
        <>
          <h3>
            {emailLogin
              ? sent
                ? "Verify your email"
                : "Sign in to Qevanta with your business email"
              : sent
                ? "Verify your phone"
                : "Sign in with your phone"}
          </h3>
          {emailLogin && wait > 0 && (
            <p role="status">Retry email requests in {wait} seconds.</p>
          )}
          {sent && emailLogin && (
            <p role="status">
              Check your inbox and spam folder for the verification code.
            </p>
          )}
          {sent ? (
            <label>
              {emailLogin ? "Email code for " + email : "SMS code for " + phone}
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
          ) : emailLogin ? (
            <label>
              Business email
              <input
                type="email"
                required
                autoComplete="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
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
              disabled={
                busy ||
                (!sent && emailLogin && wait > 0) ||
                (!!sitekey && !captchaToken)
              }
            >
              {busy
                ? "Please wait…"
                : sent
                  ? "Verify code"
                  : emailLogin
                    ? "Request email code"
                    : "Request SMS code"}
            </button>
            {emailLogin && !sent && (
              <button className="plain" type="button" disabled={busy}
                onClick={e => {
                  if (e.currentTarget.form?.reportValidity()) {
                    setError("");
                    setSent(true);
                  }
                }}>
                I already have an email code
              </button>
            )}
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
                {emailLogin
                  ? "Change email or request another code"
                  : "Change number or request another code"}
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
