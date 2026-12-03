import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import type { NextRequest } from "next/server";
import { canRetryPublication, facebookVideoOutcome, instagramContainerOutcome, publicationProgress } from "../src/lib/publication-status.ts";
import { deliverToDestinations, type DestinationAttempt } from "../src/lib/composer-delivery.ts";
import { InstagramPublicationUncertain, publishInstagramPost } from "../src/lib/instagram/publish.ts";

test("only confirmed, unaccepted failures are eligible for automatic UI retry", () => {
  const post = { id: "p", platform: "facebook", status: "failed", published_once: false, provider_status: "retryable_failure" };
  assert.equal(canRetryPublication(post), true);
  for (const change of [{ status: "publishing" }, { provider_status: "outcome_unknown" }, { provider_status: null },
    { published_once: true }, { provider_post_id: "accepted" }, { youtube_video_id: "accepted" }, { platform: "tiktok" }]) {
    assert.equal(canRetryPublication({ ...post, ...change }), false);
  }
  assert.equal(publicationProgress("publishing", "awaiting_creator_action"), "Awaiting creator action");
  assert.equal(publicationProgress("published", "outcome_unknown"), null);
});

test("Meta upload readiness is distinct from confirmed publication", () => {
  assert.equal(facebookVideoOutcome({ status: { video_status: "ready" } }), "processing");
  assert.equal(facebookVideoOutcome({ published: true, status: { video_status: "ready" } }), "published");
  assert.equal(facebookVideoOutcome({ status: { publishing_phase: { status: "error" } } }), "failed");
  assert.equal(instagramContainerOutcome("FINISHED"), "outcome_unknown");
  assert.equal(instagramContainerOutcome("PUBLISHED"), "published");
  assert.equal(instagramContainerOutcome("EXPIRED"), "failed");
});

test("mixed-platform delivery continues after one failure and resumes only that destination with its original ID", async () => {
  const destinations = ["instagram", "facebook", "youtube"].map((platform) => ({ platform, accountId: "selected-account", name: null }));
  const attempts = new Map<string, DestinationAttempt>();
  const prepared = new Map<string, string>();
  const calls: string[] = [];
  let first = true;
  const run = () => deliverToDestinations(destinations, attempts, async ({ platform }, id) => {
    assert.equal(prepared.has(platform), false);
    prepared.set(platform, id);
  }, async ({ platform }, id) => {
    assert.equal(id, prepared.get(platform));
    calls.push(platform);
    if (platform === "instagram" && first) throw new Error("lost response");
    return "accepted";
  });
  const initial = await run();
  assert.deepEqual(initial, { completed: ["facebook: accepted", "youtube: accepted"], incomplete: ["instagram: lost response"] });
  first = false;
  assert.deepEqual((await run()).incomplete, []);
  assert.deepEqual(calls, ["instagram", "facebook", "youtube", "instagram"]);
});

test("Instagram saves its container before an ambiguous publication request", async () => {
  const originalFetch = globalThis.fetch;
  const previousHost = process.env.INSTAGRAM_ALLOWED_MEDIA_HOSTS;
  process.env.INSTAGRAM_ALLOWED_MEDIA_HOSTS = "image.example";
  let publishCalls = 0;
  let savedContainer: string | undefined;
  try {
    globalThis.fetch = async (url) => {
      if (String(url).endsWith("/media")) return Response.json({ id: "container-1" });
      assert.match(String(url), /\/media_publish$/);
      assert.equal(savedContainer, "container-1");
      publishCalls += 1;
      return Response.json({ error: { message: "timeout" } }, { status: 408 });
    };
    await assert.rejects(publishInstagramPost({
      accountId: "account", accessToken: "mock", caption: "caption",
      media: [{ url: "https://image.example/image.jpg", type: "image" }],
      beforePublish: async (id) => { savedContainer = id; },
    }), InstagramPublicationUncertain);
    assert.equal(publishCalls, 1);
  } finally {
    globalThis.fetch = originalFetch;
    if (previousHost === undefined) delete process.env.INSTAGRAM_ALLOWED_MEDIA_HOSTS;
    else process.env.INSTAGRAM_ALLOWED_MEDIA_HOSTS = previousHost;
  }
});

test("concurrent Facebook requests submit once and recover an accepted receipt when its first write fails", async () => {
  const post: Record<string, unknown> = {
    id: "p", user_id: "owner", platform: "facebook", platform_account_id: "selected-page",
    content: "mock post", status: "draft", published_once: false, updated_at: "original",
  };
  let receiptWrites = 0;
  let providerCalls = 0;
  let mode: "receipt-loss" | "network-loss" = "receipt-loss";
  const mocked = Object.assign(globalThis, { phase6cDB: {
    from(table: string) {
      const filters: Array<(row: Record<string, unknown>) => boolean> = [];
      let update: Record<string, unknown> | undefined;
      const query = {
        eq: (key: string, value: unknown) => (filters.push((row) => row[key] === value), query),
        is: (key: string, value: null) => (filters.push((row) => (row[key] ?? null) === value), query),
        in: (key: string, list: unknown[]) => (filters.push((row) => list.includes(row[key])), query),
        select: () => query,
        update: (values: Record<string, unknown>) => { update = values; return query; },
        async maybeSingle() {
          const row = table === "posts" ? post :
            { user_id: "owner", platform: "facebook", facebook_page_id: "selected-page" };
          if (!filters.every((filter) => filter(row))) return { data: null };
          if (update?.provider_post_id && receiptWrites++ === 0) return { data: null, error: { code: "mock" } };
          if (update) Object.assign(row, update);
          return { data: { ...row }, error: null };
        },
      };
      return query;
    },
  } });
  const modules: Record<string, string> = {
    "@/lib/supabaseAdmin": "export default globalThis.phase6cDB",
    "@/lib/supabase/server": "export const createSupabaseServerClient = async () => ({ auth: {getUser: async () => ({data: {user: {id: 'owner'}}})} });",
    "@/lib/provider-credentials": "export const getProviderCredential = async () => ({ accessToken: 'mock' });",
  };
  const hooks = registerHooks({ resolve(name, context, next) {
    if (name === "next/server") return next("next/server.js", context);
    if (modules[name]) return { shortCircuit: true, url: "data:text/javascript," + encodeURIComponent(modules[name]) };
    if (name.startsWith("@/")) return next(new URL(`../src/${name.slice(2)}.ts`, import.meta.url).href, context);
    return next(name, context);
  } });
  const env = { NODE_ENV: "production", VERCEL_ENV: "production", PUBLISHING_ENABLED: "true" };
  const prior = Object.entries(env).map(([key]) => [key, process.env[key]] as const);
  const originalFetch = globalThis.fetch;
  try {
    Object.assign(process.env, env);
    globalThis.fetch = async (url) => {
      assert.match(String(url), /\/selected-page\/feed$/);
      providerCalls++;
      if (mode === "network-loss") throw new Error("mock disconnection");
      return Response.json({ id: "provider-1" });
    };
    const { POST } = await import("../src/app/api/facebook/post/route.ts");
    const send = () => POST(new Request("https://local.test/", {
      method: "POST", body: JSON.stringify({ postId: "p" }),
    }) as unknown as NextRequest);
    const replies = await Promise.all([send(), send()]);
    assert.deepEqual(replies.map((reply) => reply.status), [409, 409]);
    assert.equal(providerCalls, 1);
    assert.equal(receiptWrites, 2);
    assert.equal(post.status, "published");
    assert.equal((await (await send()).json()).postId, "provider-1");
    assert.equal(providerCalls, 1);

    mode = "network-loss";
    Object.assign(post, { status: "draft", published_once: false, provider_post_id: null, platform_post_id: null, updated_at: "original" });
    assert.equal((await send()).status, 409);
    assert.equal(post.status, "publishing");
    assert.equal(post.provider_status, "outcome_unknown");
    assert.equal((await send()).status, 409);
    assert.equal(providerCalls, 2);

    const { reconcileMetaPublication } = await import("../src/lib/meta-publication.ts");
    const snapshot = { id: "p", user_id: "owner", platform: "facebook", platform_account_id: "selected-page", provider_post_id: "video", provider_container_id: null, status: "publishing", updated_at: "original" };
    Object.assign(post, snapshot);
    globalThis.fetch = async () => {
      Object.assign(post, { status: "published", provider_status: "published", updated_at: "newer-terminal" });
      return Response.json({ status: { video_status: "processing" } });
    };
    await assert.rejects(reconcileMetaPublication(snapshot), /changed during this check/);
    assert.equal(post.status, "published");
    assert.equal(post.provider_status, "published");
  } finally {
    Reflect.deleteProperty(mocked, "phase6cDB");
    hooks.deregister();
    globalThis.fetch = originalFetch;
    for (const [key, value] of prior) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});
