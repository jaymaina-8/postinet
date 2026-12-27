"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import Link from "next/link";
import supabase from "@/lib/supabaseClient";
import { takeRecoveryExchange } from "@/lib/supabase/client";
import { sameSession, sessionIdentity, updateRecoveryPassword, type RecoveryIdentity } from "@/lib/auth/recovery-session";
import { getSafeNext } from "@/lib/auth-utils";
import { AuthPageShell } from "@/components/auth/AuthPageShell";
import { PasswordInput } from "@/components/auth/PasswordInput";

type ResetStep = "verifying" | "form" | "done" | "error";

export default function ResetPassword({ hadCode, recoveryIntent }: { hadCode: boolean; recoveryIntent: boolean }) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const next = getSafeNext(searchParams.get("next"), "/dashboard");
  const [step, setStep] = useState<ResetStep>("verifying");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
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
    setError("We couldn't confirm the same recovery session. Request a new reset link.");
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
          setError("This password reset link is invalid or has expired. Request a new link to continue.");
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
          setError("This password reset link is invalid or has expired. Request a new link to continue.");
          setStep("error");
        }
        return;
      }

      if (active) {
        setError("This password reset link is invalid or has expired. Request a new link to continue.");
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
      setError("The passwords don't match. Enter the same password in both fields.");
      return;
    }
    if (password.length < 6) {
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
      window.setTimeout(() => router.replace(`/auth/login?next=${encodeURIComponent(next)}`), 2200);
    } catch {
      if (!bound.lifetime.signal.aborted) invalidate();
    } finally {
      submitting.current = false;
      if (!bound.lifetime.signal.aborted) setLoading(false);
    }
  }

  const loginHref = `/auth/login?next=${encodeURIComponent(next)}`;
  const recoveryHref = `/auth/forgot-password?next=${encodeURIComponent(next)}`;

  if (step === "verifying") {
    return <AuthPageShell><p className="text-zinc-400" role="status" aria-live="polite">Checking your reset link…</p></AuthPageShell>;
  }

  if (step === "error") {
    return (
      <AuthPageShell>
        <h1 className="text-2xl font-semibold">{hadCode && !recoveryIntent ? "Open your reset link in the original browser" : "Reset link expired"}</h1>
        <p className="mt-1 mb-6 text-zinc-400" role="alert">{error || "We couldn't verify this reset link. Request another reset email to choose a new password."}</p>
        <Link href={recoveryHref} className="text-emerald-400 underline">Request a new reset link</Link>
        <p className="mt-6"><Link href={loginHref} className="text-emerald-400 underline">Back to sign in</Link></p>
      </AuthPageShell>
    );
  }

  if (step === "done") {
    return (
      <AuthPageShell>
        <h1 className="text-2xl font-semibold">Password updated</h1>
        <p className="mt-1 mb-6 text-zinc-400" role="status" aria-live="polite">Your password has been changed. Taking you to sign in…</p>
        <Link href={loginHref} className="text-emerald-400 underline">Sign in now</Link>
      </AuthPageShell>
    );
  }

  return (
    <AuthPageShell>
      <h1 className="text-2xl font-semibold">Choose a new password</h1>
      <p className="mt-1 mb-6 text-zinc-400">Use at least 6 characters. You&apos;ll use this password the next time you sign in.</p>
      <form onSubmit={handleSubmit} className="space-y-4">
        <PasswordInput id="new-password" label="New password" value={password} onChange={(event) => setPassword(event.target.value)} required minLength={6} autoComplete="new-password" placeholder="Create a password" aria-invalid={Boolean(error) || undefined} />
        <PasswordInput id="confirm-password" label="Confirm new password" value={confirm} onChange={(event) => setConfirm(event.target.value)} required minLength={6} autoComplete="new-password" placeholder="Enter it again" aria-invalid={Boolean(error) || undefined} />
        {error && <div className="text-sm text-red-400" role="alert">{error}</div>}
        <button type="submit" className="w-full h-11 rounded-lg bg-white text-zinc-900 font-medium" disabled={loading} aria-busy={loading}>
          {loading ? "Updating password…" : "Update password"}
        </button>
      </form>
      <p className="mt-6"><Link href={loginHref} className="text-emerald-400 underline">Back to sign in</Link></p>
    </AuthPageShell>
  );
}
