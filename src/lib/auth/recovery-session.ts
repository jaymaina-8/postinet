import { stringFromBase64URL } from "@supabase/ssr";
import type { SupabaseClient } from "@supabase/supabase-js";

export type RecoveryIdentity = Readonly<{ subject: string; sessionId: string }>;
type Credential = { access_token: string; user: { id: string } };
type Claims = { sub?: unknown; session_id?: unknown };

function identity(claims: Claims, subject: string): RecoveryIdentity | null {
  return subject && claims?.sub === subject && typeof claims.session_id === "string" && claims.session_id.trim()
    ? { subject, sessionId: claims.session_id } : null;
}

// Reading identifiers is not verification. Only a successful recovery grant establishes
// the initial binding; getClaims verifies the credential before a password write.
export function sessionIdentity(value: Credential | null): RecoveryIdentity | null {
  try {
    const parts = value.access_token.split(".");
    return parts.length === 3 ? identity(JSON.parse(stringFromBase64URL(parts[1])), value.user.id) : null;
  } catch { return null; }
}

export function sameSession(a: RecoveryIdentity | null, b: RecoveryIdentity | null): boolean {
  return !!a && !!b && a.subject === b.subject && a.sessionId === b.sessionId;
}

export async function updateRecoveryPassword(
  auth: Pick<SupabaseClient["auth"], "getSession" | "getClaims">,
  binding: RecoveryIdentity,
  password: string,
  signal: AbortSignal,
  send: typeof fetch = fetch,
): Promise<boolean> {
  const project = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!project || !key || signal.aborted) return false;
  const current = await auth.getSession();
  if (signal.aborted || current.error || !sameSession(binding, sessionIdentity(current.data.session))) return false;
  const { access_token: bearer } = current.data.session;
  const verified = await auth.getClaims(bearer);
  if (signal.aborted || verified.error || !sameSession(binding, identity(verified.data?.claims, binding.subject))) return false;
  const latest = await auth.getSession();
  if (signal.aborted || latest.error || latest.data.session?.access_token !== bearer ||
      latest.data.session?.user.id !== binding.subject) return false;

  // updateUser re-selects shared storage. Pin the verified bearer for the equivalent
  // Auth endpoint so that even a concurrent sign-in cannot retarget this write.
  const response = await send(new URL("/auth/v1/user", project), {
    method: "PUT", headers: { apikey: key, Authorization: `Bearer ${bearer}`, "Content-Type": "application/json" },
    body: JSON.stringify({ password }), credentials: "omit", redirect: "error", referrerPolicy: "no-referrer", signal,
  });
  return response.ok;
}
