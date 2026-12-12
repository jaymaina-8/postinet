import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import type { NextRequest } from "next/server";
import { ReconciliationError } from "../src/lib/reconciliation-error.ts";

type Row = Record<string, any>;
type Report = Record<string, any>;

test("scheduler claims and recovery against a mocked PostgREST queue", async (t) => {
  const rows: Row[] = [];
  const deliveries: string[] = [];
  const checks: string[] = [];
  const jobs: Array<() => Promise<void>> = [];
  const reports = new Map<string, Report>();
  const warnings: Report[] = [];
  const now = Date.now();
  const old = new Date(now - 86_400_000).toISOString();
  let onDue: (() => void) | undefined;
  let beforeClaim: Promise<unknown> | undefined;
  let holdCredential: (() => Promise<void>) | undefined;
  let databaseDown = false;
  let clock = now;
  let tiktokScopes = ["video.publish"];
  const delivered = { status: "published", published_once: true, provider_post_id: "mock-receipt" };
  const row = (id: string, values: Row = {}) => ({
    id, status: "scheduled", platform: "facebook", user_id: "owner", platform_account_id: id,
    scheduled_at: old, updated_at: old, published_once: false, ...values,
  });
  const mocked = Object.assign(globalThis, { schedulerFixture: {
    getTikTokCredential: async (userId: string, accountId: string) => {
      assert.equal(userId, "owner");
      assert.equal(accountId, "mock-tiktok-account");
      return { accessToken: "mock", scopes: tiktokScopes };
    },
    transferTikTokVideo: async () => {
      const post = rows.find((entry) => entry.platform === "tiktok")!;
      assert.equal(post.provider_receipt?.tiktok?.publish_id, "tiktok-receipt");
      assert.equal(post.provider_receipt?.tiktok?.privacy_level, "SELF_ONLY");
      assert.equal(post.published_once, true);
      deliveries.push(post.id);
    },
    after: (callback: () => Promise<void>) => jobs.push(callback),
    getCredential: async ({ userId, platform, destinationId }: Row) => {
      assert.equal(rows.find((post) => post.platform_account_id === destinationId)?.user_id, userId);
      assert.equal(rows.find((post) => post.platform_account_id === destinationId)?.platform, platform);
      if (destinationId === "disconnected") throw new Error("mock disconnected");
      if (destinationId === "slow") await holdCredential?.();
      return { accessToken: "mock", expiresAt: null };
    },
    publish: async (id: string) => {
      deliveries.push(id);
      if (id === "timeout") throw Object.assign(new Error("mock timeout"), { ambiguous: true, name: "FacebookProviderError" });
      if (id === "limited") throw Object.assign(new Error("mock rate limit"), { rateLimited: true, name: "FacebookProviderError" });
      if (id === "expensive") clock += 200_000;
      return { id };
    },
    check: async (post: Row) => {
      checks.push(post.id);
      if (post.id === "revoked-youtube") {
        post.provider_receipt = { youtube: { statusCheckPaused: true } };
        rows.find((row) => row.id === post.id)!.provider_receipt = post.provider_receipt;
        throw new ReconciliationError("reconnect_required", "mock sensitive provider response");
      }
      return { status: "published", transitioned: true };
    },
    db: {
      from(table: string) {
        if (table === "platform_accounts") {
          return { select() { return this; }, eq() { return this; }, abortSignal() { return this; }, async maybeSingle() { return { data: { id: "mock-tiktok-account" } }; } };
        }
        if (table !== "posts") {
          let pageId = "";
          return { select() { return this; }, eq(key: string, id: string) { if (key === "facebook_page_id") pageId = id; return this; },
            async maybeSingle() { return { data: { facebook_page_id: pageId } }; } };
        }
        const filters: Array<(post: Row) => boolean> = [];
        const orders: string[] = [];
        let limit = Infinity;
        let values: Row | undefined;
        let due = false;
        let projection = "";
        const value = (post: Row, key: string) => post[key] ?? null;
        const query = {
          select(fields: string, options?: { count: string }) { due ||= options?.count === "exact"; projection = fields; return query; },
          eq(key: string, expected: unknown) { filters.push((post) => value(post, key) === expected); return query; },
          is(key: string, expected: unknown) { return query.eq(key, expected); },
          in(key: string, choices: unknown[]) { filters.push((post) => choices.includes(value(post, key))); return query; },
          not(key: string, _operator: string, expected: unknown) { filters.push((post) => value(post, key) !== expected); return query; },
          lte(key: string, until: string) { filters.push((post) => Boolean(value(post, key)) && value(post, key) <= until); return query; },
          or(filter: string) {
            if (filter.startsWith("provider_receipt->youtube->>statusCheckPaused.")) {
              filters.push((post) => post.provider_receipt?.youtube?.statusCheckPaused !== true);
            }
            if (filter.startsWith("provider_status")) filters.push((post) => post.provider_status !== "outcome_unknown");
            if (filter.startsWith("updated_at.lt.")) {
              const threshold = filter.slice("updated_at.lt.".length).split(",")[0];
              filters.push((post) => (post.updated_at || post.scheduled_at) < threshold);
            }
            return query;
          },
          order(key: string) { orders.push(key); return query; },
          limit(n: number) { limit = n; return query; },
          abortSignal() { return query; },
          update(patch: Row) { values = patch; return query; },
          async maybeSingle() {
            if (values?.provider_status === "scheduled_preparing" && beforeClaim) await beforeClaim;
            const post = rows.find((entry) => filters.every((filter) => filter(entry)));
            if (!post) return { data: null };
            if (values) Object.assign(post, values);
            return { data: { ...post } };
          },
          single() { return query.maybeSingle(); },
          then(resolve: (result: unknown) => void) {
            if (due && databaseDown) { resolve({ data: null, error: { code: "mock-outage" } }); return; }
            let selected = rows.filter((post) => filters.every((filter) => filter(post)));
            if (projection.startsWith("id,user_id,platform,platform_account_id,status") && orders[0] === "yt_last_checked_at") {
              selected = selected.filter((post) => post.youtube_video_id);
            }
            selected.sort((left, right) => {
              for (const key of orders) {
                const result = String(left[key] ?? "").localeCompare(String(right[key] ?? ""));
                if (result) return result;
              }
              return 0;
            });
            const data = selected.slice(0, limit).map((post) => {
              if (values) Object.assign(post, values);
              return { ...post };
            });
            if (due && onDue) { const act = onDue; onDue = undefined; act(); }
            resolve({ data, count: selected.length });
          },
        };
        return query;
      },
    },
  } });
  const modules: Record<string, string> = {
    "next/server": "export const NextResponse = Response; export const NextRequest = Request; export const after = globalThis.schedulerFixture.after;",
    "@/lib/supabaseAdmin": "export default globalThis.schedulerFixture.db;",
    "@/lib/supabase/server": "export const createSupabaseServerClient = async () => ({auth: {getUser: async () => ({data:{user:{id:'owner'}}})}});",
    "@/lib/provider-credentials": "export const getProviderCredential = globalThis.schedulerFixture.getCredential; export const updateOwnedYouTubeCredential = async () => {};",
    "@/lib/facebook/postToFacebook": `export class FacebookProviderError extends Error {
      static [Symbol.hasInstance](value) { return value?.name === 'FacebookProviderError'; }
    }
    export const postToFacebook = ({pageId}) => globalThis.schedulerFixture.publish(pageId);
    export const facebookPublicationReceipt = () => (${JSON.stringify(delivered)});`,
    "@/lib/instagram/client": "export class InstagramProviderError extends Error {}",
    "@/lib/instagram/publish": `export class InstagramPublicationUncertain extends Error {}
      export const instagramFailureMessage = () => 'mock error';
      export const instagramPublicationReceipt = () => (${JSON.stringify(delivered)});
      export async function publishInstagramPost({ accountId, beforePublish }) {
        await beforePublish('container');
        await globalThis.schedulerFixture.publish(accountId);
        return {};
      }`,
    "@/lib/meta-publication": "export const metaPublicationFields = '*'; export const reconcileMetaPublication = globalThis.schedulerFixture.check;",
    "@/lib/youtube/reconcile": "export const reconciliationFields = 'id,user_id,platform,platform_account_id,status'; export const reconcileYouTube = globalThis.schedulerFixture.check;",
    "./account.ts": "export const getTikTokCredential = globalThis.schedulerFixture.getTikTokCredential;",
    "./media.ts": `export const inspectTrustedTikTokVideo = async (_url, _user, useVideo) => useVideo({ type: 'video/mp4', videoSize: 100, chunkSize: 100, totalChunkCount: 1, durationSec: 2 });
      export const assertTikTokVideoDuration = (video, max) => { if (video.durationSec > max) throw Error('duration exceeded'); };
      export const transferTikTokVideo = globalThis.schedulerFixture.transferTikTokVideo;`,
    "@/lib/tiktok/reconcile": "export const tikTokReconciliationFields = '*'; export const reconcileTikTokPost = globalThis.schedulerFixture.check;",
  };
  const hooks = registerHooks({ resolve(name, context, next) {
    if (modules[name]) return { shortCircuit: true, url: "data:text/javascript," + encodeURIComponent(modules[name]) };
    if (name.startsWith("@/")) return next(new URL(`../src/${name.slice(2)}.ts`, import.meta.url).href, context);
    return next(name, context);
  } });
  // Mock publication secrets and provider calls remain inside the test process.
  const env = { NODE_ENV: "production", PUBLISHING_ENABLED: "true", VERCEL_ENV: "production", CRON_SECRET: "mock", TIKTOK_DIRECT_POST_ENABLED: "false", TIKTOK_UPLOAD_ENABLED: "false" };
  const prior = Object.entries(env).map(([key]) => [key, process.env[key]] as const);
  const originalInfo = console.info;
  const originalWarn = console.warn;
  const originalNow = Date.now;
  const reset = (...posts: Row[]) => {
    rows.splice(0, rows.length, ...posts);
    deliveries.length = 0;
    checks.length = 0;
    warnings.length = 0;
    clock = now;
  };
  try {
    Object.assign(process.env, env);
    Date.now = () => clock;
    console.info = (message) => {
      const entry = JSON.parse(message);
      if (entry.event === "scheduler.completed") reports.set(entry.run_id, entry);
    };
    console.warn = (message) => warnings.push(JSON.parse(message));
    const cron = await import("../src/app/api/cron/publish-scheduled/route.ts");
    const invoke = (secret = "mock") => cron.POST(new Request("http://mock/api/cron", { method: "POST", headers: { Authorization: `Bearer ${secret}` } }));
    const enqueue = async () => {
      const response = await invoke();
      assert.equal(response.status, 202);
      return (await response.json()).run_id as string;
    };
    const run = async () => {
      const runId = await enqueue();
      await jobs.shift()!();
      return reports.get(runId)!;
    };

    await t.test("guard rejects unauthorized and disabled invocations before queueing work", async () => {
      assert.equal((await invoke("wrong")).status, 401);
      process.env.PUBLISHING_ENABLED = "false";
      assert.equal((await invoke()).status, 503);
      assert.equal(jobs.length, 0);
      process.env.PUBLISHING_ENABLED = "true";
    });
    await t.test("immediate and scheduled TikTok each claim once and save the receipt before transfer", async () => {
      const originalFetch = globalThis.fetch;
      const priorSandbox = process.env.TIKTOK_SANDBOX;
      let submissions = 0;
      const post = (status: string) => row("tiktok-video", {
        platform: "tiktok", status, media_url: "https://mock.test/video.mp4", publishing_mode: "direct",
        publishing_consent_at: old, tiktok_settings: { consent: true, musicUsageConfirmed: true, privacyLevel: "SELF_ONLY", videoDurationSec: 0.1 },
      });
      try {
        process.env.TIKTOK_SANDBOX = "true";
        globalThis.fetch = async (url, init) => {
          const path = new URL(String(url)).pathname;
          if (path.includes("creator_info")) return Response.json({ data: { privacy_level_options: ["SELF_ONLY"], max_video_post_duration_sec: 60 }, error: { code: "ok" } });
          assert.match(path, /video\/init/);
          assert.equal(JSON.parse(String(init?.body)).post_info.privacy_level, "SELF_ONLY");
          submissions++;
          return Response.json({ data: { publish_id: "tiktok-receipt", upload_url: "https://upload.tiktokapis.com/mock" }, error: { code: "ok" } });
        };
        const immediate = await import("../src/app/api/tiktok/post/route.ts");
        const send = () => immediate.POST(new Request("https://mock.test", {
          method: "POST", body: JSON.stringify({ postId: "tiktok-video" }),
        }) as unknown as NextRequest);
        reset(post("draft"));
        assert.equal((await send()).status, 503);
        assert.equal(rows[0].status, "draft");
        process.env.TIKTOK_DIRECT_POST_ENABLED = "true";
        process.env.TIKTOK_UPLOAD_ENABLED = "true";
        tiktokScopes = [];
        assert.equal((await send()).status, 409);
        assert.equal(rows[0].provider_status, "tiktok_pre_submit_failed");
        assert.equal(submissions, 0);
        tiktokScopes = ["video.publish"];
        const immediateResults = await Promise.all([send(), send()]);
        assert.ok(immediateResults.some((result) => result.ok));
        assert.equal(submissions, 1);
        assert.equal((await send()).status, 200);
        assert.equal(submissions, 1);
        reset(post("scheduled"));
        await Promise.all([enqueue(), enqueue()]);
        await Promise.all(jobs.splice(0).map((job) => job()));
        assert.deepEqual(deliveries, ["tiktok-video"]);
        assert.equal(submissions, 2);
        assert.equal(rows[0].provider_status, "processing");
        reset(post("draft"));
        const respond = globalThis.fetch;
        globalThis.fetch = async (url, init) => {
          if (new URL(String(url)).pathname.endsWith("/video/init/")) {
            submissions++;
            throw new Error("mock ambiguous provider network failure");
          }
          return respond(url, init);
        };
        assert.equal((await send()).status, 409);
        assert.equal(rows[0].provider_status, "outcome_unknown");
        assert.equal((await send()).status, 409);
        assert.equal(submissions, 3);
      } finally {
        globalThis.fetch = originalFetch;
        process.env.TIKTOK_DIRECT_POST_ENABLED = "false";
        process.env.TIKTOK_UPLOAD_ENABLED = "false";
        if (priorSandbox === undefined) delete process.env.TIKTOK_SANDBOX;
        else process.env.TIKTOK_SANDBOX = priorSandbox;
        tiktokScopes = ["video.publish"];
      }
    });
    await t.test("duplicate cron invocations publish each overdue row once", async () => {
      reset(row("overdue"), row("future", { scheduled_at: "2099-01-01T00:00:00Z" }));
      await Promise.all([enqueue(), enqueue()]);
      assert.deepEqual(deliveries, []);
      await Promise.all(jobs.splice(0).map((job) => job()));
      assert.deepEqual(deliveries, ["overdue"]);
      assert.equal(rows[1].status, "scheduled");
    });
    await t.test("six concurrent triggers drain an overdue backlog for four owners without duplicate publication", async (testContext) => {
      reset(...Array.from({ length: 32 }, (_, index) => row(`queue-${String(index).padStart(2, "0")}`, {
        user_id: `owner-${index % 4}`,
      })));
      const started = performance.now();
      for (let round = 0; round < 4; round++) {
        const runIds = await Promise.all(Array.from({ length: 6 }, () => enqueue()));
        await Promise.all(jobs.splice(0).map((job) => job()));
        const processed = runIds.map((id) => reports.get(id)?.processed);
        assert.equal(processed.reduce<number>((sum, count) => sum + (count ?? 0), 0), 8);
        assert.ok(processed.every((count) => typeof count === "number" && count <= 8));
      }
      assert.equal(deliveries.length, 32);
      assert.equal(new Set(deliveries).size, 32);
      assert.ok(rows.every((post) => post.status === "published"));
      testContext.diagnostic(`32 posts, 24 triggers, four owners in ${Math.round(performance.now() - started)} ms with mocked I/O`);
    });
    await t.test("rescheduling and cancellation after selection win before the atomic claim", async () => {
      reset(row("cancelled"), row("moved"));
      const schedule = await import("../src/app/api/schedule/route.ts");
      let cancellation: Promise<Response> | undefined;
      let rescheduling: Promise<Response> | undefined;
      const future = "2099-01-01T00:00:00.000Z";
      onDue = () => {
        cancellation = schedule.DELETE(new Request(`http://mock/api/schedule?id=cancelled&version=${encodeURIComponent(old)}`) as unknown as NextRequest);
        rescheduling = schedule.POST(new Request("http://mock/api/schedule", { method: "POST",
          body: JSON.stringify({ postId: "moved", scheduledAt: future, expectedUpdatedAt: old }) }) as unknown as NextRequest);
        beforeClaim = Promise.all([cancellation, rescheduling]);
      };
      await run();
      beforeClaim = undefined;
      assert.equal((await cancellation!)?.status, 200);
      assert.equal((await rescheduling!)?.status, 200);
      assert.deepEqual(deliveries, []);
      assert.equal(rows[0].status, "cancelled");
      assert.equal(rows[1].status, "scheduled");
      assert.equal(rows[1].scheduled_at, future);
      const oldCalendar = new Request(`http://mock/api/schedule?id=moved&version=${encodeURIComponent(old)}`) as unknown as NextRequest;
      assert.equal((await schedule.DELETE(oldCalendar)).status, 409);
    });
    await t.test("batch and time budgets defer excess rows without claiming them", async () => {
      reset(...Array.from({ length: 11 }, (_, index) => row(`record-${String(index).padStart(2, "0")}`)),
        row("disabled", { platform: "tiktok" }));
      const full = await run();
      assert.equal(full.due_count, 11);
      assert.equal(full.processed, 8);
      assert.equal(full.deferred_count, 3);
      assert.equal((await run()).processed, 3);
      reset(row("expensive"), row("later"));
      assert.equal((await run()).skipped, 1);
      assert.equal(rows[1].status, "scheduled");
    });
    await t.test("an unknown outcome and rate limit pause just that platform for the run", async () => {
      for (const id of ["timeout", "limited"]) {
        reset(row(id, { scheduled_at: "2000-01-01T00:00:00Z" }), row("other", { platform: "instagram", user_id: "other-owner" }),
          row("same-platform"), row("disconnected", { scheduled_at: "1999-01-01T00:00:00Z" }));
        const result = await run();
        assert.deepEqual(deliveries, [id, "other"]);
        assert.equal(rows[2].status, "scheduled");
        assert.equal(rows[3].provider_status, "reconnect_required");
        assert.equal(result.uncertain_count, id === "timeout" ? 1 : 0);
        assert.equal(rows[0].provider_status, id === "timeout" ? "outcome_unknown" : "retryable_failure");
      }
    });
    await t.test("interrupted preparation is retryable and interrupted submission is held", async () => {
      reset(row("prepare", { status: "publishing", provider_status: "scheduled_preparing" }),
        row("sent", { status: "publishing", provider_status: "submitting" }));
      const result = await run();
      assert.equal(result.due_count, 0);
      assert.equal(result.recovery.retryable, 1);
      assert.equal(result.recovery.unconfirmed, 1);
      assert.equal(rows[0].status, "failed");
      assert.equal(rows[1].status, "publishing");
      assert.equal(rows[1].provider_status, "outcome_unknown");
      assert.deepEqual(deliveries, []);
    });
    await t.test("old scheduled rows with external media fail before contacting a provider", async () => {
      reset(row("old-external-media", { media_url: "https://external.example.test/clip.mp4" }), row("text-only"));
      const result = await run();
      assert.equal(result.failed, 1);
      assert.equal(rows[0].status, "failed");
      assert.deepEqual(deliveries, ["text-only"]);
    });
    await t.test("a resumed worker cannot submit after its preparation was recovered", async () => {
      reset(row("slow"));
      let release!: () => void;
      let signalStarted!: () => void;
      const started = new Promise<void>((resolve) => { signalStarted = resolve; });
      holdCredential = async () => { signalStarted(); await new Promise<void>((resolve) => { release = resolve; }); };
      const slowRun = run();
      await started;
      clock += 11 * 60_000;
      try {
        const recovery = await run();
        assert.equal(recovery.recovery.retryable, 1);
        assert.equal(rows[0].status, "failed");
      } finally {
        release();
        await slowRun;
        holdCredential = undefined;
      }
      assert.deepEqual(deliveries, []);
    });
    await t.test("receipt reconciliation runs on an empty queue and a due lookup outage", async () => {
      reset(row("facebook-video", { status: "publishing", provider_post_id: "video" }),
        row("instagram-container", { status: "publishing", platform: "instagram", provider_container_id: "container" }),
        row("youtube-video", { status: "publishing", platform: "youtube", youtube_video_id: "video" }),
        row("tiktok-inbox", { status: "publishing", platform: "tiktok", provider_post_id: "publish-id" }));
      const normal = await run();
      assert.equal(normal.due_count, 0);
      assert.equal(normal.reconciliation.checked, 4);
      assert.equal(normal.reconciliation.deferred, 0);
      assert.equal(checks.length, 4);
      databaseDown = true;
      const outage = await run();
      databaseDown = false;
      assert.equal(outage.ok, false);
      assert.equal(outage.reconciliation.checked, 4);
      assert.deepEqual(deliveries, []);
    });
    await t.test("a paused YouTube receipt is skipped on later runs after a sanitized warning", async () => {
      reset(row("revoked-youtube", { status: "publishing", platform: "youtube", youtube_video_id: "accepted" }));
      const failed = await run();
      assert.equal(failed.reconciliation.deferred, 1);
      assert.deepEqual(warnings, [{
        event: "scheduler.reconciliation_deferred", run_id: failed.run_id, platform: "youtube", category: "reconnect_required",
      }]);
      const followUp = await run();
      assert.equal(followUp.reconciliation.deferred, 0);
      assert.deepEqual(checks, ["revoked-youtube"]);
      assert.deepEqual(deliveries, []);
    });
  } finally {
    console.info = originalInfo;
    console.warn = originalWarn;
    Date.now = originalNow;
    hooks.deregister();
    Reflect.deleteProperty(mocked, "schedulerFixture");
    for (const [key, value] of prior) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});
