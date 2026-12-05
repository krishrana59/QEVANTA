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
import { RegistrationStep } from "../registration-step";
import { ArrowRight, KeyRound, Mail } from "lucide-react";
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
export function PhoneAccess({ emailLogin = false, customer = false, registration = false, existingAccountOnly = false, ownerLogin = false }: {
  emailLogin?: boolean;
  customer?: boolean;
  registration?: boolean;
  existingAccountOnly?: boolean;
  ownerLogin?: boolean;
}) {
  const { user, ready } = useQueueSession();
  const linking = !customer && emailLogin && !!user?.is_anonymous;
  const signedIn = user && !linking && !(customer && user.is_anonymous);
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
  async function submit(e: FormEvent, resend = false) {
    e.preventDefault();
    const verifying = sent && !resend;
    if (busy || (!signedIn && !verifying && emailLogin && wait > 0)) return;
    setBusy(true);
    setError("");
    try {
      const auth = supabase().auth;
      const result = signedIn
        ? await auth.signOut({ scope: "local" })
        : verifying
          ? await auth.verifyOtp({
              ...(emailLogin
                ? { email: email.trim(), type: linking ? "email_change" as const : "email" as const }
                : { phone, type: "sms" as const }),
              token: code,
              options: { captchaToken },
            })
          : linking
            ? await auth.updateUser({ email: email.trim() })
            : await auth.signInWithOtp({
              ...(emailLogin ? { email: email.trim() } : { phone }),
              options: { captchaToken, ...(existingAccountOnly ? { shouldCreateUser: false } : {}) },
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
            "The code is incorrect, expired, or already used. Request a fresh code.",
          );
        throw result.error;
      }
      if (signedIn || verifying) {
        setCode("");
        setSent(false);
      } else {
        setSent(true);
        setCode("");
        if (emailLogin) {
          sessionStorage.setItem("ql-email-retry", String(Date.now() + 60000));
          setWait(60);
        }
      }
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
  const challengeWidget = sitekey && (
    <OtpChallenge sitekey={sitekey} key={challenge} onToken={setCaptchaToken} />
  );
  const captchaPending = !!sitekey && !captchaToken;
  function changeEmail() {
    setCode("");
    setSent(false);
    setError("");
  }

  if (ownerLogin && !signedIn) {
    const Icon = sent ? KeyRound : Mail;
    return (
      <form className="owner-login-form" onSubmit={submit}>
        <span className="owner-auth-icon"><Icon size={23} aria-hidden /></span>
        <h1>{sent ? "Check your inbox" : linking ? "Link your business email" : "Welcome back"}</h1>
        <p>{sent ? <>Enter the six-digit code sent to <strong>{email.trim()}</strong>.</>
          : "Sign in to manage your business. We’ll email you a one-time code."}</p>
        {sent ? (
          <label>
            Email code for {email.trim()}
            <input className="owner-code" key="code" required autoFocus inputMode="numeric"
              autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6} placeholder="000000"
              value={code} onChange={event => setCode(event.target.value.replace(/\D/g, ""))} />
          </label>
        ) : (
          <label>
            Business email
            <input key="email" type="email" required autoComplete="email" placeholder="you@yourshop.com"
              value={email} onChange={event => setEmail(event.target.value)} />
          </label>
        )}
        {challengeWidget}
        {error && <p className="error-message" role="alert">{error}</p>}
        <button className="button primary"
          disabled={busy || captchaPending || (sent ? code.length !== 6 : wait > 0)}>
          {busy ? "Please wait…" : sent ? "Verify OTP" : "Request email code"}
          <ArrowRight size={17} aria-hidden />
        </button>
        {sent ? (
          <div className="owner-auth-actions">
            <button className="text-link" type="button" disabled={busy} onClick={changeEmail}>Change Email</button>
            <button className="text-link" type="button" disabled={busy || wait > 0 || captchaPending}
              onClick={event => submit(event, true)}>
              Resend OTP{wait > 0 && ` (${wait}s)`}
            </button>
          </div>
        ) : <>
          {wait > 0 && <small role="status">Retry email requests in {wait} seconds.</small>}
          <button className="owner-inline-link" type="button" disabled={busy} onClick={event => {
            if (event.currentTarget.form?.reportValidity()) {
              setError("");
              setSent(true);
            }
          }}>I already have an email code</button>
        </>}
      </form>
    );
  }

  if (registration && !signedIn) {
    return (
      <form className="registration-verification" onSubmit={submit}>
        <RegistrationStep step={sent ? 2 : 1} />
        {sent ? (
          <>
            <h2>Enter your code</h2>
            <p className="registration-instructions">
              We sent it to <strong>{email.trim()}</strong>.
            </p>
            <label className="sr-only" htmlFor="registration-code">Email code for {email.trim()}</label>
            <div className="registration-code">
              <input id="registration-code" required autoFocus inputMode="numeric"
                autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6}
                value={code} onChange={event => setCode(event.target.value.replace(/\D/g, ""))} />
              <div className="registration-code-boxes" aria-hidden="true">
                {Array.from({ length: 6 }, (_, index) => (
                  <span key={index} data-current={index === Math.min(code.length, 5)}>{code[index]}</span>
                ))}
              </div>
            </div>
          </>
        ) : (
          <>
            <h2>{linking ? "Link your business email to keep this workspace" : "Sign in with your business email"}</h2>
            <p className="registration-instructions">We’ll email you a code to verify your address.</p>
            <label className="registration-email">
              Business email
              <input type="email" required autoComplete="email" placeholder="you@yourshop.com"
                value={email} onChange={event => setEmail(event.target.value)} />
            </label>
          </>
        )}
        {challengeWidget}
        <button className="registration-primary" disabled={busy || captchaPending || (sent ? code.length !== 6 : wait > 0)}>
          {busy ? "Please wait…" : sent ? "Verify and Continue" : "Send me a code"}
        </button>
        {sent ? (
          <div className="registration-code-actions">
            <button type="button" disabled={busy} onClick={changeEmail}>Change Email</button>
            <button type="button" disabled={busy || wait > 0 || captchaPending}
              onClick={event => submit(event, true)}>
              Resend Code{wait > 0 ? ` in ${wait}s` : ""}
            </button>
          </div>
        ) : wait > 0 && <p className="registration-instructions" role="status">Retry email requests in {wait} seconds.</p>}
        {error && <p className="error-message" role="alert">{error}</p>}
      </form>
    );
  }
  return (
    <form className="panel form-panel phone-access" onSubmit={submit}>
      {signedIn ? (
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
                : customer ? "Sign in with your email" : linking ? "Link your business email to keep this workspace" : "Sign in to Qevanta with your business email"
              : sent
                ? "Verify your phone"
                : "Sign in with your phone"}
          </h3>
          {emailLogin && wait > 0 && (
            <p role="status">Retry email requests in {wait} seconds.</p>
          )}
          {sent && emailLogin && (
            <p role="status">
              Enter the six-digit code from your email. Check your spam folder
              too.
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
                pattern={emailLogin ? "[0-9]{6}" : "[0-9]{4,10}"}
                maxLength={emailLogin ? 6 : undefined}
                value={code}
                onChange={(e) =>
                  setCode(
                    emailLogin
                      ? e.target.value.replace(/\D/g, "")
                      : e.target.value,
                  )
                }
              />
            </label>
          ) : emailLogin ? (
            <label>
              {customer ? "Email address" : "Business email"}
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
            {challengeWidget}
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
                  ? emailLogin ? "Verify OTP" : "Verify code"
                  : emailLogin
                    ? "Request email code"
                    : "Request SMS code"}
            </button>
            {emailLogin && !sent && (
              <button
                className="plain"
                type="button"
                disabled={busy}
                onClick={(e) => {
                  if (e.currentTarget.form?.reportValidity()) {
                    setError("");
                    setSent(true);
                  }
                }}
              >
                I already have an email code
              </button>
            )}
            {sent && emailLogin && (
              <button
                className="plain"
                type="button"
                disabled={busy || wait > 0 || (!!sitekey && !captchaToken)}
                onClick={(e) => submit(e, true)}
              >
                Resend OTP
              </button>
            )}
            {sent && (
              <button
                className="plain"
                type="button"
                onClick={changeEmail}
              >
                {emailLogin
                  ? "Change Email"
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
