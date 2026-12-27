"use client";

import { createBrowserClient } from "@supabase/ssr";
import { sessionIdentity, type RecoveryIdentity } from "@/lib/auth/recovery-session";

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL ?? "";
const supabaseAnonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? "";
let exchanged: RecoveryIdentity | null = null;

export function takeRecoveryExchange() {
  const binding = exchanged;
  exchanged = null;
  return binding;
}

// initialize() returns an error status, not the exchanged session. Observe only the
// existing SDK request for this reset document; never initiate an exchange here.
function observeRecoveryExchange(): typeof fetch | undefined {
  if (typeof window === "undefined" || location.pathname !== "/auth/reset-password" ||
      !new URLSearchParams(location.search).has("code")) return;
  const endpoint = new URL("/auth/v1/token", supabaseUrl);
  let pending = true;
  window.addEventListener("pagehide", () => { pending = false; exchanged = null; }, { once: true });
  return async (input, init) => {
    if (!pending || init?.method !== "POST") return fetch(input, init);
    const url = new URL(input instanceof Request ? input.url : input.toString());
    const capture = url.origin === endpoint.origin &&
      url.pathname === endpoint.pathname && url.searchParams.get("grant_type") === "pkce";
    if (capture) pending = false;
    const response = await fetch(input, init);
    if (capture && response.ok) {
      try { exchanged = sessionIdentity(await response.clone().json()); } catch { exchanged = null; }
    }
    return response;
  };
}

// Create client only when env is configured. Avoids HTTP 500 when env vars are missing.
function createSupabase() {
  if (!supabaseUrl || !supabaseAnonKey) {
    return null;
  }
  return createBrowserClient(supabaseUrl, supabaseAnonKey, {
    global: { fetch: observeRecoveryExchange() },
    auth: {
      flowType: "pkce",
      detectSessionInUrl: true,
    },
  });
}

export const supabase = createSupabase();
