import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { getFacebookPages } from "../src/lib/facebook/oauth.ts";
import {
  createOAuthState,
  createPkcePair,
  isValidOAuthState,
  openPendingFacebookAuthorization,
  sealPendingFacebookAuthorization,
} from "../src/lib/oauth/flow.ts";
import { setYouTubeThumbnail } from "../src/lib/youtube/upload.ts";
import { FacebookProviderError, postToFacebook } from "../src/lib/facebook/postToFacebook.ts";

test("Facebook Page discovery follows pagination without auto-selecting a Page", async () => {
  const originalFetch = globalThis.fetch;
  const urls: string[] = [];
  try {
    globalThis.fetch = async (input) => {
      const url = String(input);
      urls.push(url);
      const second = url.includes("after=next");
      return Response.json(second
        ? { data: [{ id: "page-2", name: "Second", access_token: "token-2" }] }
        : {
            data: [{ id: "page-1", name: "First", access_token: "token-1" }],
            paging: { next: "https://graph.facebook.com/v18.0/me/accounts?after=next" },
          });
    };
    const pages = await getFacebookPages("user-token");
    assert.deepEqual(pages.map((page) => page.id), ["page-1", "page-2"]);
    assert.equal(urls.length, 2);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("OAuth state, PKCE, and pending Facebook credentials stay opaque and tamper-evident", () => {
  const previous = process.env.FACEBOOK_APP_SECRET;
  process.env.FACEBOOK_APP_SECRET = "test-facebook-secret";
  try {
    const state = createOAuthState();
    assert.equal(isValidOAuthState(state, state), true);
    assert.equal(isValidOAuthState(`${state}x`, state), false);
    const pkce = createPkcePair();
    assert.ok(pkce.verifier.length >= 43);
    assert.notEqual(pkce.challenge, pkce.verifier);
    const sealed = sealPendingFacebookAuthorization({
      userId: "user-a", userAccessToken: "provider-secret", expiresAt: null,
      platformUserId: "facebook-user", platformUsername: "Owner", createdAt: Date.now(),
    });
    assert.doesNotMatch(sealed, /provider-secret/);
    assert.equal(openPendingFacebookAuthorization(sealed).userAccessToken, "provider-secret");
    assert.throws(() => openPendingFacebookAuthorization(`${sealed}x`));
  } finally {
    if (previous === undefined) delete process.env.FACEBOOK_APP_SECRET;
    else process.env.FACEBOOK_APP_SECRET = previous;
  }
});

test("YouTube custom thumbnail upload uses mocked provider requests", async () => {
  const originalFetch = globalThis.fetch;
  const previous = { publishing: process.env.PUBLISHING_ENABLED, node: process.env.NODE_ENV, vercel: process.env.VERCEL_ENV };
  process.env.PUBLISHING_ENABLED = "true";
  (process.env as Record<string, string>).NODE_ENV = "production";
  process.env.VERCEL_ENV = "production";
  const calls: string[] = [];
  try {
    globalThis.fetch = async (input) => {
      calls.push(String(input));
      if (calls.length === 1) return new Response(new Uint8Array([1, 2, 3]), { headers: { "Content-Type": "image/jpeg" } });
      return Response.json({ items: [{ default: { url: "ok" } }] });
    };
    await setYouTubeThumbnail({ accessToken: "server-token", videoId: "video-1", thumbnailUrl: "https://media.example/thumbnail.jpg" });
    assert.equal(calls.length, 2);
    assert.match(calls[1], /thumbnails\/set\?videoId=video-1/);
  } finally {
    globalThis.fetch = originalFetch;
    for (const [key, value] of Object.entries({ PUBLISHING_ENABLED: previous.publishing, NODE_ENV: previous.node, VERCEL_ENV: previous.vercel })) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  }
});

test("Facebook publishing uses the explicitly selected Page with a mocked provider", async () => {
  const originalFetch = globalThis.fetch;
  const previous = { publishing: process.env.PUBLISHING_ENABLED, node: process.env.NODE_ENV, vercel: process.env.VERCEL_ENV };
  process.env.PUBLISHING_ENABLED = "true";
  (process.env as Record<string, string>).NODE_ENV = "production";
  process.env.VERCEL_ENV = "production";
  let requestedUrl = "";
  try {
    globalThis.fetch = async (input) => {
      requestedUrl = String(input);
      return Response.json({ id: "page-2_post-1" });
    };
    const result = await postToFacebook({ pageId: "page-2", pageAccessToken: "server-token", message: "hello" });
    assert.equal(result.id, "page-2_post-1");
    assert.match(requestedUrl, /\/page-2\/feed/);
  } finally {
    globalThis.fetch = originalFetch;
    for (const [key, value] of Object.entries({ PUBLISHING_ENABLED: previous.publishing, NODE_ENV: previous.node, VERCEL_ENV: previous.vercel })) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  }
});

test("Facebook network failures are marked ambiguous to prevent blind retries", async () => {
  const originalFetch = globalThis.fetch;
  const previous = { publishing: process.env.PUBLISHING_ENABLED, node: process.env.NODE_ENV, vercel: process.env.VERCEL_ENV };
  process.env.PUBLISHING_ENABLED = "true";
  (process.env as Record<string, string>).NODE_ENV = "production";
  process.env.VERCEL_ENV = "production";
  try {
    globalThis.fetch = async () => { throw new TypeError("connection reset"); };
    await assert.rejects(
      postToFacebook({ pageId: "page-2", pageAccessToken: "server-token", message: "hello" }),
      (error: unknown) => error instanceof FacebookProviderError && error.ambiguous,
    );
  } finally {
    globalThis.fetch = originalFetch;
    for (const [key, value] of Object.entries({ PUBLISHING_ENABLED: previous.publishing, NODE_ENV: previous.node, VERCEL_ENV: previous.vercel })) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  }
});

test("Facebook multi-Page migration preserves non-Facebook uniqueness", () => {
  const sql = readFileSync(new URL("../supabase/recovery-proposals/facebook-multi-page.sql", import.meta.url), "utf8");
  assert.match(sql, /where platform = 'facebook' and facebook_page_id is not null/i);
  assert.match(sql, /where platform <> 'facebook'/i);
});
