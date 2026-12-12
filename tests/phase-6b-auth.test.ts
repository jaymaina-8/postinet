import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import { getSafeNext } from "../src/lib/auth-utils.ts";
import { createBoundOAuthState, validateProviderRedirectUri, verifyBoundOAuthState } from "../src/lib/oauth/flow.ts";
import { refreshYouTubeAccessToken } from "../src/lib/youtube/client.ts";
import { refreshTikTokToken, TikTokProviderError } from "../src/lib/tiktok/client.ts";

test("provider state expires and is bound to provider, user and browser cookie", () => {
  const start = 1_700_000_000_000;
  for (const provider of ["facebook", "youtube"] as const) {
    const { state, cookieValue } = createBoundOAuthState(provider, "owner", "mock-secret", start);
    const valid = (cookie: string | undefined, user = "owner", now = start) =>
      verifyBoundOAuthState(provider, state, cookie, user, "mock-secret", now);
    assert.equal(valid(cookieValue), true);
    assert.equal(valid(cookieValue, "other"), false);
    assert.equal(valid(undefined), false);
    assert.equal(valid(cookieValue, "owner", start + 600_001), false);
    assert.equal(valid(cookieValue, "owner", start - 1), false);
    assert.equal(valid(cookieValue + ".extra"), false);
    assert.equal(verifyBoundOAuthState("instagram", state, cookieValue, "owner", "mock-secret", start), false);
  }
});

test("post-login paths and provider callbacks remain on the expected origin", () => {
  for (const unsafe of ["/a/..//example.com", "/%2fexample.com", "/%5cexample.com"]) {
    assert.equal(getSafeNext(unsafe), "/dashboard");
  }
  const base = "https://postinet.com";
  const path = "/api/tiktok/callback";
  assert.equal(validateProviderRedirectUri(base + path, base, path, true), base + path);
  // The expired production domain must be rejected for requests on the new origin.
  assert.throws(() => validateProviderRedirectUri("https://postinet.pro" + path, base, path, true));
  for (const invalid of [base + path + "?state=x", base + path + "#", base + "/other", "https://elsewhere.test" + path, "http://postinet.com" + path]) {
    assert.throws(() => validateProviderRedirectUri(invalid, base, path, true));
  }
});

test("protected routes reject missing and invalid sessions while preserving refreshed cookies", async () => {
  const mocked = globalThis as typeof globalThis & { phase6bSession?: "missing" | "invalid" | "valid" };
  const previous = [process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY];
  process.env.NEXT_PUBLIC_SUPABASE_URL = "https://example.supabase.co";
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "test-key";
  const mock = `export function createServerClient(url, key, options) {
    return { auth: { getUser: async () => {
      const outcome = globalThis.phase6bSession;
      if (outcome !== "missing") options.cookies.setAll([{ name: "auth-fixture", value: outcome === "valid" ? "refreshed" : "",
        options: { path: "/", ...(outcome === "invalid" ? { maxAge: 0 } : {}) } }]);
      return { data: { user: outcome === "valid" ? { id: "tester" } : null }, error: outcome === "invalid" ? Error("invalid") : null };
    } } };
  }`;
  const hooks = registerHooks({
    resolve(specifier, context, next) {
      if (specifier === "next/server") return next("next/server.js", context);
      if (specifier === "@supabase/ssr") return { shortCircuit: true, url: "data:text/javascript," + encodeURIComponent(mock) };
      return next(specifier, context);
    },
  });
  try {
    const { proxy } = await import("../src/proxy.ts");
    const { NextRequest } = await import("next/server");
    for (const outcome of ["missing", "invalid", "valid"] as const) {
      mocked.phase6bSession = outcome;
      const response = await proxy(new NextRequest("https://postinet.com/dashboard/accounts"));
      assert.equal(response.headers.get("cache-control"), "private, no-store");
      if (outcome === "valid") {
        assert.equal(response.status, 200);
        assert.match(response.headers.get("set-cookie") || "", /auth-fixture=refreshed/);
      } else {
        assert.equal(response.status, 307);
        assert.equal(new URL(response.headers.get("location")!).searchParams.get("next"), "/dashboard/accounts");
        if (outcome === "invalid") assert.match(response.headers.get("set-cookie") || "", /Max-Age=0/);
      }
    }
  } finally {
    hooks.deregister();
    delete mocked.phase6bSession;
    for (const [index, name] of ["NEXT_PUBLIC_SUPABASE_URL", "NEXT_PUBLIC_SUPABASE_ANON_KEY"].entries()) {
      if (previous[index] === undefined) delete process.env[name];
      else process.env[name] = previous[index];
    }
  }
});

test("provider refresh errors keep revocation actionable without exposing provider text", async (t) => {
  const prior = [process.env.GOOGLE_CLIENT_ID, process.env.GOOGLE_CLIENT_SECRET];
  process.env.GOOGLE_CLIENT_ID = "mock-id";
  process.env.GOOGLE_CLIENT_SECRET = "mock-secret";
  t.mock.method(globalThis, "fetch", async () => new Response(
    JSON.stringify({ error: "invalid_grant", error_description: "mock-private-provider-text" }), { status: 400 },
  ));
  try {
    await assert.rejects(refreshYouTubeAccessToken("mock-refresh"), {
      reconnectRequired: true, message: "YouTube authorization was revoked or expired. Reconnect the channel.",
    });
    await assert.rejects(refreshTikTokToken("mock-refresh", { clientKey: "mock", clientSecret: "mock" }),
      (error: unknown) => error instanceof TikTokProviderError && error.reconnectRequired &&
        !error.message.includes("mock-private-provider-text"));
  } finally {
    for (const [index, name] of ["GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET"].entries()) {
      if (prior[index] === undefined) delete process.env[name];
      else process.env[name] = prior[index];
    }
  }
});

test("refresh compare-and-update rejects stale and deleted rows without inserting", async () => {
  const mocked = globalThis as typeof globalThis & { phase6bCredential?: Record<string, string> };
  const mock = `export default { from() {
    return { update(values) {
      const filters = [];
      const query = {
        eq: (key, value) => { filters.push([key, value]); return query; },
        is: (key, value) => { filters.push([key, value]); return query; },
        select: () => query,
        async maybeSingle() {
          const row = globalThis.phase6bCredential;
          if (!row || filters.some(([key, value]) => (row[key] ?? null) !== value)) return { data: null };
          Object.assign(row, values, { updated_at: new Date().toISOString() });
          return { data: row };
        },
      };
      return query;
    } };
  } };`;
  const hooks = registerHooks({
    resolve(specifier, context, next) {
      if (specifier === "@/lib/supabaseAdmin") return { shortCircuit: true, url: "data:text/javascript," + encodeURIComponent(mock) };
      return next(specifier, context);
    },
  });
  try {
    const { claimTikTokCredentialRefresh, rotateProviderCredential, updateOwnedYouTubeCredential } = await import("../src/lib/provider-credentials.ts");
    const old = "2000-01-01T00:00:00.000Z";
    const credential = {
      accountKind: "platform_account" as const, accountRecordId: "row", destinationId: "channel",
      accessToken: "old", refreshToken: "refresh", expiresAt: null, updatedAt: old, scopes: [],
      source: "legacy_transition" as const,
    };
    mocked.phase6bCredential = { id: "row", user_id: "owner", platform: "youtube", platform_account_id: "channel", updated_at: old };
    await updateOwnedYouTubeCredential("owner", credential, { access_token: "new" });
    await assert.rejects(updateOwnedYouTubeCredential("owner", credential, { access_token: "stale" }), /changed/);
    assert.equal(mocked.phase6bCredential.access_token, "new");
    delete mocked.phase6bCredential;
    await assert.rejects(updateOwnedYouTubeCredential("owner", credential, { access_token: "deleted" }), /changed/);

    mocked.phase6bCredential = { platform_account_id: "row", user_id: "owner", platform: "tiktok", updated_at: old };
    const refresh = { ...credential, source: "server_only" as const };
    const lease = await claimTikTokCredentialRefresh("owner", refresh);
    await assert.rejects(claimTikTokCredentialRefresh("owner", refresh), /changed/);
    await assert.rejects(claimTikTokCredentialRefresh("owner", { ...refresh, updatedAt: lease }), /being refreshed/);

    // Model a refresh that began more than 30 seconds ago and has not returned.
    const expiredLease = new Date(Date.now() - 31_000).toISOString();
    mocked.phase6bCredential.updated_at = expiredLease;
    const renewedLease = await claimTikTokCredentialRefresh("owner", { ...refresh, updatedAt: expiredLease });
    const rotation = { userId: "owner", platform: "tiktok" as const, accountKind: "platform_account" as const, accountRecordId: "row", accessToken: "rotated", refreshToken: "rotated-refresh" };
    await assert.rejects(rotateProviderCredential({ ...rotation, expectedUpdatedAt: expiredLease }), /changed/);
    await rotateProviderCredential({ ...rotation, expectedUpdatedAt: renewedLease });
    assert.equal(mocked.phase6bCredential.refresh_token, "rotated-refresh");
    mocked.phase6bCredential.updated_at = "reconnected";
    await assert.rejects(rotateProviderCredential({ ...rotation, expectedUpdatedAt: renewedLease }), /changed/);
    delete mocked.phase6bCredential;
    await assert.rejects(rotateProviderCredential({ ...rotation, expectedUpdatedAt: renewedLease }), /changed/);
  } finally {
    hooks.deregister();
    delete mocked.phase6bCredential;
  }
});
