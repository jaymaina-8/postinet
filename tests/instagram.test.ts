import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  createInstagramOAuthState,
  validateInstagramOAuthState,
} from "../src/lib/instagram/oauth-state.ts";
import { instagramGraphRequest, InstagramProviderError } from "../src/lib/instagram/client.ts";
import {
  validateInstagramCaption,
  validateInstagramMedia,
  validateTrustedMediaUrl,
} from "../src/lib/instagram/validation.ts";

test("Instagram OAuth state is signed, session-bound, expiring, and cookie-bound", () => {
  const secret = "test-secret-with-enough-entropy";
  const now = Date.UTC(2026, 10, 28, 10, 0, 0);
  const created = createInstagramOAuthState("user-a", secret, now);
  const valid = {
    state: created.state,
    cookieValue: created.cookieValue,
    userId: "user-a",
    secret,
    now: now + 60_000,
  };
  assert.equal(validateInstagramOAuthState(valid), true);
  assert.equal(validateInstagramOAuthState({ ...valid, userId: "user-b" }), false);
  assert.equal(validateInstagramOAuthState({ ...valid, cookieValue: undefined }), false);
  assert.equal(validateInstagramOAuthState({ ...valid, state: `${created.state}x` }), false);
  assert.equal(validateInstagramOAuthState({ ...valid, now: now + 11 * 60_000 }), false);
});

test("Instagram media validation rejects unsafe URLs and invalid post shapes", () => {
  assert.equal(
    validateTrustedMediaUrl("https://media.example.com/photo.jpg", new Set(["media.example.com"])),
    "https://media.example.com/photo.jpg",
  );
  assert.throws(() => validateTrustedMediaUrl("http://media.example.com/photo.jpg", new Set(["media.example.com"])), /HTTPS/);
  assert.throws(() => validateTrustedMediaUrl("https://127.0.0.1/photo.jpg", new Set(["127.0.0.1"])), /trusted public/);
  assert.throws(() => validateInstagramMedia([]), /between 1 and 10/);
  assert.throws(
    () => validateInstagramMedia(Array.from({ length: 11 }, (_, index) => ({ url: `https://media.example.com/${index}.jpg`, type: "image" as const }))),
    /between 1 and 10/,
  );
  assert.equal(validateInstagramMedia([{ url: "https://media.example.com/a.mp4", type: "video" }]), "reel");
  assert.equal(validateInstagramMedia([
    { url: "https://media.example.com/a.jpg", type: "image" },
    { url: "https://media.example.com/b.mp4", type: "video" },
  ]), "carousel");
  assert.throws(() => validateInstagramCaption("x".repeat(2201)), /2,200/);
});

test("provider errors preserve rate limits and ambiguous POST outcomes", async () => {
  const originalFetch = globalThis.fetch;
  try {
    globalThis.fetch = async () => new Response(JSON.stringify({
      error: { message: "Too many calls", code: 80002, is_transient: true },
    }), { status: 400, headers: { "Content-Type": "application/json" } });
    await assert.rejects(
      instagramGraphRequest("/account/media_publish", "token", { method: "POST" }),
      (error: unknown) => error instanceof InstagramProviderError && error.rateLimited && error.transient,
    );

    globalThis.fetch = async () => { throw new TypeError("network failed"); };
    await assert.rejects(
      instagramGraphRequest("/account/media_publish", "token", { method: "POST" }),
      (error: unknown) => error instanceof InstagramProviderError && error.ambiguous,
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Instagram credentials are server-only and account operations are owner-scoped", () => {
  const migration = readFileSync(new URL("../db/add_instagram_unified_login_mvp.sql", import.meta.url), "utf8");
  assert.match(migration, /revoke all on public\.platform_account_credentials from public, anon, authenticated/i);
  assert.match(migration, /enable row level security/i);

  for (const route of ["accounts", "post"]) {
    const source = readFileSync(new URL(`../src/app/api/instagram/${route}/route.ts`, import.meta.url), "utf8");
    assert.match(source, /\.eq\(["']user_id["'], user\.id\)/);
  }
});
