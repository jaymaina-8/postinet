/**
 * APP_URL: Used for OAuth redirects. Must be set in production.
 * - In prod: should be https://postinet.com (warn if not)
 * - Dev: defaults to http://localhost:3000
 */
const isProd = typeof process !== "undefined" && process.env?.NODE_ENV === "production";

export const APP_URL =
  (typeof process !== "undefined" && process.env?.NEXT_PUBLIC_APP_URL?.replace(/\/$/, "")) ??
  (isProd ? "https://postinet.com" : "http://localhost:3000");

/**
 * Returns the redirect URL for OAuth callbacks.
 * In production, warns if APP_URL is missing or not HTTPS.
 */
export function getRedirectUrl(path: string = "/auth/callback"): string {
  const base = APP_URL;
  if (isProd) {
    if (!process.env.NEXT_PUBLIC_APP_URL) {
      console.error(
        "[auth] NEXT_PUBLIC_APP_URL is missing in production. OAuth redirects may fail."
      );
    } else if (!base.startsWith("https://")) {
      console.error(
        "[auth] NEXT_PUBLIC_APP_URL should use HTTPS in production."
      );
    }
  }
  return `${base}${path.startsWith("/") ? path : `/${path}`}`;
}

/** Return recovery to the browser host that holds the SDK's host-only verifier cookie. */
export function getRecoveryRedirectUrl(origin: string, next?: string): string {
  const url = new URL("/auth/reset-password", origin);
  if (next) url.searchParams.set("next", getSafeNext(next));
  return url.toString();
}

/**
 * Safely parse a "next" (internal) redirect path.
 * Prevents open redirects by only allowing absolute-in-app paths like "/dashboard".
 */
export function getSafeNext(next: string | null | undefined, fallback: string = "/dashboard"): string {
  if (!next) return fallback;

  const trimmed = next.trim();
  if (!trimmed) return fallback;

  // Only allow internal absolute paths.
  // Reject protocol-relative URLs ("//evil.com") and any full URLs.
  if (!trimmed.startsWith("/") || trimmed.startsWith("//")) return fallback;
  if (trimmed.includes("://")) return fallback;
  if (/[\\\u0000-\u001f\u007f]/.test(trimmed)) return fallback;

  // Reject paths that become protocol-relative after decoding or dot normalization.
  try {
    const origin = "https://postinet.invalid";
    const path = decodeURIComponent(trimmed.split(/[?#]/, 1)[0]);
    const destination = new URL(path, origin);
    if (path.startsWith("//") || /[\\\u0000-\u001f\u007f]/.test(path) ||
        destination.origin !== origin || destination.pathname.startsWith("//")) return fallback;
  } catch {
    return fallback;
  }
  return trimmed;
}

/**
 * Whether Google OAuth should be disabled.
 *
 * Google OAuth itself is handled by Supabase, so this should only be disabled
 * if Supabase browser env is missing. (It should NOT depend on NEXT_PUBLIC_APP_URL.)
 */
export function isGoogleOAuthDisabled(): boolean {
  const hasSupabaseEnv =
    !!process.env.NEXT_PUBLIC_SUPABASE_URL && !!process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  return !hasSupabaseEnv;
}
