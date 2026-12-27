"use client";

import { useEffect, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import Link from "next/link";
import supabase from "@/lib/supabaseClient";
import { takeRecoveryExchange } from "@/lib/supabase/client";
import { sameSession, sessionIdentity, updateRecoveryPassword, type RecoveryIdentity } from "@/lib/auth/recovery-session";
import { getSafeNext } from "@/lib/auth-utils";
import { ResetShell } from "./ResetShell";
import { ResetPasswordInput } from "./ResetPasswordInput";
import styles from "./reset.module.css";

type ResetStep = "verifying" | "form" | "done" | "error";
const invalidLinkMessage = "This link may be invalid, expired, or already used. Request a new reset link to choose a password.";

export default function ResetPassword({ hadCode, recoveryIntent }: { hadCode: boolean; recoveryIntent: boolean }) {
  const searchParams = useSearchParams();
  const next = getSafeNext(searchParams.get("next"), "/dashboard");
  const [step, setStep] = useState<ResetStep>("verifying");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [invalidField, setInvalidField] = useState<"new-password" | "confirm-password" | null>(null);
  const outcomeHeading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (step === "done" || step === "error") outcomeHeading.current?.focus();
  }, [step]);
  const verification = useRef<{ token: string; request: ReturnType<typeof supabase.auth.verifyOtp> } | null>(null);
  const permission = useRef<{ identity: RecoveryIdentity; lifetime: AbortController } | null>(null);
  const submitting = useRef(false);
  const queryHash = searchParams.get("token_hash");
  const queryType = searchParams.get("type");

  function invalidate() {
    permission.current?.lifetime.abort();
    permission.current = null;
    setPassword("");
    setConfirm("");
    setLoading(false);
    setError("We couldn't finish your password update safely. Request a new reset link and try again.");
    setStep("error");
  }

  useEffect(() => {
    let active = true;
    const lifetime = new AbortController();
    const { data: { subscription } } = supabase.auth.onAuthStateChange((event, session) => {
      const bound = permission.current;
      if (active && bound && (event === "SIGNED_OUT" || !sameSession(bound.identity, sessionIdentity(session)))) invalidate();
    });
    function leave() {
      lifetime.abort();
      invalidate();
    }
    window.addEventListener("pagehide", leave);
    async function authorize(identity: RecoveryIdentity | null) {
      if (!active || lifetime.signal.aborted) return;
      if (!identity) return invalidate();
      permission.current = { identity, lifetime };
      const current = await supabase.auth.getSession();
      if (!active || lifetime.signal.aborted) return;
      if (current.error || !sameSession(identity, sessionIdentity(current.data.session))) return invalidate();
      setStep("form");
    }
    async function verify() {
      const hashParams = new URLSearchParams(window.location.hash.replace(/^#/, ""));
      const tokenHash = queryHash || hashParams.get("token_hash");
      const type = queryType || hashParams.get("type");

      if (!hadCode && type === "recovery" && tokenHash) {
        // Effect replay must not consume the same one-time link twice.
        if (verification.current?.token !== tokenHash) {
          verification.current = { token: tokenHash, request: supabase.auth.verifyOtp({ type: "recovery", token_hash: tokenHash }) };
        }
        const { data, error: verifyError } = await verification.current.request;
        if (!active) return;
        verification.current = null;
        if (verifyError || !data.session) {
          setError(invalidLinkMessage);
          setStep("error");
        } else await authorize(sessionIdentity(data.session));
        return;
      }

      if (hadCode && !recoveryIntent) {
        if (active) {
          setError("Open the newest reset email in the same browser and on the same site where you requested it. If you switched browsers or devices, request another link here.");
          setStep("error");
        }
        return;
      }
      if (hadCode && recoveryIntent) {
        const { error: initError } = await supabase.auth.initialize();
        if (!active) return;
        const identity = takeRecoveryExchange();
        if (!initError && !new URL(location.href).searchParams.has("code")) await authorize(identity);
        else {
          setError(invalidLinkMessage);
          setStep("error");
        }
        return;
      }

      if (active) {
        setError(invalidLinkMessage);
        setStep("error");
      }
    }
    setStep("verifying");
    void verify().catch(() => { if (active) invalidate(); });
    return () => {
      active = false;
      lifetime.abort();
      permission.current = null;
      subscription.unsubscribe();
      window.removeEventListener("pagehide", leave);
    };
  }, [queryHash, queryType, hadCode, recoveryIntent]);

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting.current) return;
    const bound = permission.current;
    if (!bound || bound.lifetime.signal.aborted) return invalidate();
    setError("");
    if (password !== confirm) {
      setInvalidField("confirm-password");
      (event.currentTarget.elements.namedItem("confirm-password") as HTMLInputElement)?.focus();
      setError("The passwords don't match. Enter the same password in both fields.");
      return;
    }
    if (password.length < 6) {
      setInvalidField("new-password");
      (event.currentTarget.elements.namedItem("new-password") as HTMLInputElement)?.focus();
      setError("Use at least 6 characters for your password.");
      return;
    }
    setLoading(true);
    submitting.current = true;
    try {
      const updated = await updateRecoveryPassword(supabase.auth, bound.identity, password, bound.lifetime.signal);
      if (bound.lifetime.signal.aborted) return;
      if (!updated) return invalidate();
      permission.current = null;
      setPassword("");
      setConfirm("");
      setStep("done");
    } catch {
      if (!bound.lifetime.signal.aborted) invalidate();
    } finally {
      submitting.current = false;
      if (!bound.lifetime.signal.aborted) setLoading(false);
    }
  }

  const loginHref = `/auth/login?next=${encodeURIComponent(next)}`;
  const recoveryHref = `/auth/forgot-password?next=${encodeURIComponent(next)}`;
  const primary = `${styles.button} ${styles.buttonPrimary} ${styles.primary}`;
  const secondary = <p className={styles.accountPrompt}><Link href={loginHref} className={styles.textLink}>Back to sign in</Link></p>;
  const missingBrowser = hadCode && !recoveryIntent;

  function edit(value: string, setter: (value: string) => void) {
    setter(value);
    if (error) { setError(""); setInvalidField(null); }
  }

  return (
    <ResetShell>
      <div className={styles.kicker}>
        <span className={styles.mark} data-state={step} aria-hidden="true">
          {step === "verifying" ? <span className={styles.spinner} /> : (
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
              {step === "done" ? <path d="m4.5 12 5 5 10-11" /> : step === "error" ?
                <><circle cx="12" cy="12" r="9" /><path d="M12 7.5v5M12 16h.01" /></> :
                <><rect x="5" y="10" width="14" height="11" rx="3" /><path d="M8 10V7a4 4 0 0 1 8 0v3m-4 4v3" /></>}
            </svg>
          )}
        </span>
        Account recovery
      </div>
      {step === "verifying" ? <>
        <h1 className={styles.title}>Verifying your reset link</h1>
        <p className={styles.intro} role="status">Please wait while we check your link.</p>
      </> : step === "error" ? <>
        <h1 ref={outcomeHeading} tabIndex={-1} className={styles.title}>{missingBrowser ? "Open your reset link in the original browser" : "This reset link can't be used"}</h1>
        <p className={styles.intro} role="alert">{error || invalidLinkMessage}</p>
        <Link href={recoveryHref} className={primary}>Request a new reset link</Link>
        {secondary}
      </> : step === "done" ? <>
        <h1 ref={outcomeHeading} tabIndex={-1} className={styles.title}>Password updated successfully</h1>
        <p className={styles.intro} role="status">Your new password is ready to use. Sign in to continue.</p>
        <Link href={loginHref} className={primary}>Sign in</Link>
      </> : <>
        <h1 className={styles.title}>Choose a new password</h1>
        <p className={styles.intro} id="password-guidance">Use at least 6 characters. Enter the same password in both fields.</p>
        <form onSubmit={handleSubmit} className={styles.formStack} aria-busy={loading}>
          <ResetPasswordInput id="new-password" label="New password" value={password} onChange={e => edit(e.target.value, setPassword)}
            required minLength={6} autoComplete="new-password" readOnly={loading} placeholder="Create a password"
            aria-describedby="password-guidance" error={invalidField === "new-password" ? error : undefined} />
          <ResetPasswordInput id="confirm-password" label="Confirm new password" value={confirm} onChange={e => edit(e.target.value, setConfirm)}
            required minLength={6} autoComplete="new-password" readOnly={loading} placeholder="Enter it again"
            error={invalidField === "confirm-password" ? error : undefined} />
          <button type="submit" className={primary} disabled={loading} aria-busy={loading}>
            {loading && <span className={styles.spinner} aria-hidden="true" />}
            {loading ? "Updating password…" : "Update password"}
          </button>
        </form>
        {secondary}
      </>}
    </ResetShell>
  );
}
