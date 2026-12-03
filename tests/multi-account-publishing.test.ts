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
import { setYouTubeThumbnail, uploadYouTubeVideo, YouTubeUploadUncertain } from "../src/lib/youtube/upload.ts";
import sharp from "sharp";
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
  const previousUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  process.env.NEXT_PUBLIC_SUPABASE_URL = "https://media.example";
  const image = await sharp({ create: { width: 8, height: 8, channels: 3, background: "#401066" } }).png().toBuffer();
  const input = { accessToken: "server-token", videoId: "video-1", userId: "owner",
    thumbnailUrl: "https://media.example/storage/v1/object/public/content/owner/thumbnail.png" };
  try {
    globalThis.fetch = async (request, init) => {
      calls.push(String(request));
      if (calls.length === 1) return new Response(new Uint8Array(image), { headers: { "Content-Type": "image/png" } });
      assert.deepEqual(Buffer.from(init.body as Uint8Array), image);
      return Response.json({ items: [{ default: { url: "ok" } }] });
    };
    await setYouTubeThumbnail(input);
    assert.equal(calls.length, 2);
    assert.match(calls[1], /thumbnails\/set\?videoId=video-1/);
    await assert.rejects(setYouTubeThumbnail({ ...input, userId: "other-owner" }), /your Postinet storage/);
    assert.equal(calls.length, 2);
  } finally {
    if (previousUrl === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_URL;
    else process.env.NEXT_PUBLIC_SUPABASE_URL = previousUrl;
    globalThis.fetch = originalFetch;
    for (const [key, value] of Object.entries({ PUBLISHING_ENABLED: previous.publishing, NODE_ENV: previous.node, VERCEL_ENV: previous.vercel })) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  }
});

test("YouTube accepts one upload attempt and quarantines uncertain PUT outcomes", async (t) => {
  const env = process.env as Record<string, string>;
  const flags = { PUBLISHING_ENABLED: "true", NODE_ENV: "production", VERCEL_ENV: "production" };
  for (const [key, value] of Object.entries(flags)) {
    const original = env[key];
    env[key] = value;
    t.after(() => { if (original === undefined) delete env[key]; else env[key] = original; });
  }
  let puts = 0;
  let fail = false;
  const chunkSize = 1024 * 1024;
  const chunkCount = 32;
  let bytes = 0;
  t.mock.method(globalThis, "fetch", async (value, init) => {
    const url = String(value);
    if (init?.method === "PUT") {
      puts++;
      if (fail) throw new TypeError("connection reset");
      assert.ok(init.body instanceof ReadableStream);
      for await (const chunk of init.body as unknown as AsyncIterable<Uint8Array>) bytes += chunk.byteLength;
      return Response.json({ id: "accepted-video" });
    }
    if (init?.method === "POST") return new Response(null, { headers: { location: "https://www.googleapis.com/resumable" } });
    assert.equal(url, "https://storage.example/video.mp4");
    let remaining = chunkCount;
    return new Response(new ReadableStream<Uint8Array>({ pull(controller) {
      if (remaining-- > 0) controller.enqueue(new Uint8Array(chunkSize));
      else controller.close();
    } }), { headers: { "Content-Type": "video/mp4", "Content-Length": String(chunkSize * chunkCount) } });
  });
  const input = { accessToken: "mock", title: "Example", visibility: "private" as const, mediaUrl: "https://storage.example/video.mp4" };
  assert.deepEqual(await uploadYouTubeVideo(input), { videoId: "accepted-video" });
  assert.equal(bytes, 32 * 1024 * 1024);
  fail = true;
  await assert.rejects(uploadYouTubeVideo(input), YouTubeUploadUncertain);
  assert.equal(puts, 2);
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
