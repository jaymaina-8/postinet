import assert from "node:assert/strict";
import test from "node:test";
import { getSafeNext, isGoogleOAuthDisabled } from "../src/lib/auth-utils.ts";
import { publishingAllowed, publishingUnavailable, requirePublishing } from "../src/lib/publishing-policy.ts";

test("publishing requires literal opt-in in Vercel production", () => {
  const production = { NODE_ENV: "production", VERCEL_ENV: "production" } as const;
  for (const value of [undefined, "", "false", "TRUE", " true "]) {
    assert.equal(publishingAllowed({ ...production, PUBLISHING_ENABLED: value }), false);
  }
  assert.equal(publishingAllowed({ ...production, PUBLISHING_ENABLED: "true" }), true);
  assert.equal(publishingAllowed({ ...production, VERCEL_ENV: "preview", PUBLISHING_ENABLED: "true" }), false);
  assert.equal(publishingAllowed({ NODE_ENV: "development", PUBLISHING_ENABLED: "true" }), false);
  assert.equal(publishingAllowed({ NODE_ENV: "production", PUBLISHING_ENABLED: "true" }), false);
});

test("disabled route and provider guards fail closed", async () => {
  const previous = process.env.PUBLISHING_ENABLED;
  try {
    delete process.env.PUBLISHING_ENABLED;
    const response = publishingUnavailable();
    assert.equal(response?.status, 503);
    assert.deepEqual(await response?.json(), { error: "Publishing is disabled" });
    assert.throws(requirePublishing, /Publishing is disabled/);
  } finally {
    if (previous !== undefined) process.env.PUBLISHING_ENABLED = previous;
  }
});

test("auth redirect accepts internal paths and rejects external URL variants", () => {
  assert.equal(getSafeNext("/dashboard/accounts?connected=1"), "/dashboard/accounts?connected=1");
  for (const path of ["https://example.com", "//example.com", "/\\example.com", "/\t/example.com"]) {
    assert.equal(getSafeNext(path, "/"), "/");
  }
});

test("Google sign-in requires both public Supabase settings", () => {
  const previousUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const previousKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  try {
    process.env.NEXT_PUBLIC_SUPABASE_URL = "https://example.invalid";
    delete process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
    assert.equal(isGoogleOAuthDisabled(), true);
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "test-placeholder";
    assert.equal(isGoogleOAuthDisabled(), false);
  } finally {
    if (previousUrl === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_URL;
    else process.env.NEXT_PUBLIC_SUPABASE_URL = previousUrl;
    if (previousKey === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
    else process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = previousKey;
  }
});

// Provider state binding and expiry are tested in phase-6b-auth. The Instagram
// route test checks that a consumed browser flow cannot be submitted again.
test.todo("workspace authorization rejects cross-workspace access when shared workspaces are implemented");
