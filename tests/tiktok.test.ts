import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { getTikTokModeCapabilities, tikTokDirectPostEnabled, tikTokPublicPostingAllowed, tikTokUploadEnabled } from "../src/lib/tiktok/config.ts";
import { createTikTokOAuthState, validateTikTokOAuthState } from "../src/lib/tiktok/oauth-state.ts";
import { createTikTokChunkPlan } from "../src/lib/tiktok/media.ts";
import { validateTikTokVideoSelection } from "../src/lib/tiktok/media-validation.ts";
import { validateTikTokDirectSettings } from "../src/lib/tiktok/validation.ts";
import { exchangeTikTokCode, fetchTikTokStatus, initializeTikTokDirectPost, initializeTikTokInboxUpload, refreshTikTokToken, sanitizeTikTokError, TikTokProviderError } from "../src/lib/tiktok/client.ts";
import { mapTikTokPublicationState, tikTokPublicationLabel } from "../src/lib/publication-status.ts";

test("TikTok feature flags fail closed", () => {
  assert.equal(tikTokDirectPostEnabled({} as NodeJS.ProcessEnv), false);
  assert.equal(tikTokUploadEnabled({ TIKTOK_UPLOAD_ENABLED: "TRUE" } as unknown as NodeJS.ProcessEnv), false);
  assert.equal(tikTokDirectPostEnabled({ TIKTOK_DIRECT_POST_ENABLED: "true" } as unknown as NodeJS.ProcessEnv), true);
});

test("TikTok public posting requires both audit and explicit non-Sandbox configuration", () => {
  const env = { NODE_ENV: "production", TIKTOK_DIRECT_POST_ENABLED: "true" } as const;
  assert.equal(tikTokPublicPostingAllowed(env), false);
  assert.equal(tikTokPublicPostingAllowed({ ...env, TIKTOK_DIRECT_POST_AUDITED: "true", TIKTOK_SANDBOX: "true" }), false);
  assert.equal(tikTokPublicPostingAllowed({ ...env, TIKTOK_DIRECT_POST_AUDITED: "true", TIKTOK_SANDBOX: "false" }), true);
});

test("TikTok delivery capabilities fail closed for disabled modes and missing permissions", () => {
  const disabled = getTikTokModeCapabilities(["video.publish", "video.upload"], {} as NodeJS.ProcessEnv);
  assert.equal(disabled.direct.available, false); assert.match(disabled.direct.reason || "", /disabled/);
  const missing = getTikTokModeCapabilities([], { TIKTOK_DIRECT_POST_ENABLED: "true", TIKTOK_UPLOAD_ENABLED: "true", TIKTOK_SANDBOX: "true", TIKTOK_DIRECT_POST_AUDITED: "false" } as unknown as NodeJS.ProcessEnv);
  assert.equal(missing.direct.available, false); assert.match(missing.direct.reason || "", /Reconnect/);
  assert.equal(missing.inbox.available, false);
  const privateTest = getTikTokModeCapabilities(["video.publish", "video.upload"], { TIKTOK_DIRECT_POST_ENABLED: "true", TIKTOK_UPLOAD_ENABLED: "true", TIKTOK_SANDBOX: "true", TIKTOK_DIRECT_POST_AUDITED: "false" } as unknown as NodeJS.ProcessEnv);
  assert.equal(privateTest.direct.available, true); assert.match(privateTest.direct.reason || "", /private/);
  assert.equal(privateTest.inbox.available, true);
});

test("TikTok video selection rejects images, unsupported formats, Sandbox size, and creator duration", () => {
  assert.match(validateTikTokVideoSelection({ type: "image/jpeg", size: 1000 }) || "", /MP4/);
  assert.match(validateTikTokVideoSelection({ type: "video/x-msvideo", size: 1000 }) || "", /MP4/);
  assert.match(validateTikTokVideoSelection({ type: "video/mp4", size: 21 * 1024 * 1024 }) || "", /20 MiB/);
  assert.match(validateTikTokVideoSelection({ type: "video/mp4", size: 1024, durationSec: 61 }, { maxDurationSec: 60 }) || "", /60 seconds/);
  assert.equal(validateTikTokVideoSelection({ type: "video/mp4", size: 1024, durationSec: 60 }, { maxDurationSec: 60 }), null);
});

test("TikTok OAuth state is user-bound, expiring, and rejects replay cookie changes", () => {
  const secret = "test-secret"; const now = 1_800_000_000_000;
  const pair = createTikTokOAuthState("user-a", secret, now);
  assert.equal(validateTikTokOAuthState({ state: pair.state, cookieValue: pair.cookieValue, userId: "user-a", secret, now: now + 1000 }), true);
  assert.equal(validateTikTokOAuthState({ state: pair.state, cookieValue: pair.cookieValue, userId: "user-b", secret, now: now + 1000 }), false);
  assert.equal(validateTikTokOAuthState({ state: pair.state, cookieValue: pair.cookieValue, userId: "user-a", secret, now: now + 601_000 }), false);
  assert.equal(validateTikTokOAuthState({ state: pair.state, cookieValue: "changed", userId: "user-a", secret, now }), false);
});

test("TikTok chunk plan uses one whole-file chunk within the Postinet cap", () => {
  assert.deepEqual(createTikTokChunkPlan(1024), { videoSize: 1024, chunkSize: 1024, totalChunkCount: 1 });
  const maximum = 20 * 1024 * 1024;
  assert.deepEqual(createTikTokChunkPlan(maximum), { videoSize: maximum, chunkSize: maximum, totalChunkCount: 1 });
  assert.throws(() => createTikTokChunkPlan(maximum + 1), /20 MiB/);
  assert.throws(() => createTikTokChunkPlan(0));
});

const creator = { privacy_level_options: ["SELF_ONLY"], comment_disabled: true, duet_disabled: false, stitch_disabled: false, max_video_post_duration_sec: 60 };
test("Direct Post requires explicit allowed privacy, consent, interactions, and commercial confirmation", () => {
  assert.throws(() => validateTikTokDirectSettings({ mode: "direct", consent: true }, creator));
  assert.throws(() => validateTikTokDirectSettings({ mode: "direct", privacyLevel: "SELF_ONLY", consent: true, allowComment: true }, creator));
  assert.throws(() => validateTikTokDirectSettings({ mode: "direct", privacyLevel: "SELF_ONLY", consent: true }, creator));
  assert.throws(() => validateTikTokDirectSettings({ mode: "direct", privacyLevel: "SELF_ONLY", consent: true, brandContent: true, musicUsageConfirmed: true }, creator));
  assert.throws(() => validateTikTokDirectSettings({ mode: "direct", privacyLevel: "SELF_ONLY", consent: true, brandContent: true }, creator));
  assert.throws(() => validateTikTokDirectSettings({ mode: "direct", privacyLevel: "SELF_ONLY", consent: true, commercialContent: true, musicUsageConfirmed: true }, creator));
  assert.doesNotThrow(() => validateTikTokDirectSettings({ mode: "direct", privacyLevel: "SELF_ONLY", consent: true, musicUsageConfirmed: true }, creator));
  assert.doesNotThrow(() => validateTikTokDirectSettings({ mode: "direct", privacyLevel: "PUBLIC_TO_EVERYONE", consent: true, brandContent: true, musicUsageConfirmed: true }, { ...creator, privacy_level_options: ["PUBLIC_TO_EVERYONE"], comment_disabled: false }, true));
});

test("TikTok errors are actionable only for confirmed provider categories", () => {
  const unaudited = sanitizeTikTokError(new TikTokProviderError("provider text", { code: "unaudited_client_can_only_post_to_private_accounts", status: 403, correlationId: "log-1", operation: "direct_init" }));
  assert.equal(unaudited.category, "unaudited_restriction"); assert.match(unaudited.message, /authorized private accounts/); assert.equal(unaudited.correlation_id, "log-1");
  const permission = sanitizeTikTokError(new TikTokProviderError("provider text", { code: "scope_not_authorized", status: 403 }));
  assert.equal(permission.category, "missing_permission"); assert.match(permission.message, /Reconnect/);
  const privacy = sanitizeTikTokError(new TikTokProviderError("provider text", { code: "privacy_level_option_mismatch", status: 400 }));
  assert.equal(privacy.category, "unsupported_privacy");
  const unrelated = sanitizeTikTokError(new TikTokProviderError("provider text", { code: "internal_error", status: 500 }));
  assert.equal(unrelated.category, "temporary_provider_failure"); assert.doesNotMatch(unrelated.message, /private account/);
});

test("TikTok inbox delivery and private Direct Post have accurate presentation states", () => {
  assert.equal(mapTikTokPublicationState("PUBLISH_COMPLETE", "inbox"), "published");
  assert.equal(mapTikTokPublicationState("SEND_TO_USER_INBOX", "inbox"), "awaiting_creator_action");
  assert.equal(mapTikTokPublicationState("PUBLISH_COMPLETE", "direct"), "published");
  assert.equal(mapTikTokPublicationState("PROCESSING_UPLOAD", "direct"), "processing");
  assert.equal(tikTokPublicationLabel("published", "published", "inbox"), "Published");
  assert.equal(tikTokPublicationLabel("published", "published", "direct"), "Published");
  assert.equal(tikTokPublicationLabel("published", "published", "direct", "SELF_ONLY"), "Published · Only me");
});

test("TikTok privileged routes bind reads and writes to authenticated ownership and atomic claims", () => {
  const post = readFileSync("src/app/api/tiktok/post/route.ts", "utf8");
  const status = readFileSync("src/app/api/tiktok/status/route.ts", "utf8");
  const accounts = readFileSync("src/app/api/tiktok/accounts/route.ts", "utf8");
  assert.match(post, /\.eq\("user_id", user\.id\)/); assert.match(post, /\.eq\("published_once", false\)/); assert.match(post, /\.is\("provider_post_id", null\)/);
  assert.match(status, /\.eq\("user_id", user\.id\)/); assert.match(accounts, /\.eq\("user_id", owner\.id\)/);
});

test("OAuth callback clears the single-use cookie and stores credentials server-side", () => {
  const callback = readFileSync("src/app/api/tiktok/callback/route.ts", "utf8");
  assert.match(callback, /maxAge: 0/); assert.match(callback, /platform_account_credentials/); assert.doesNotMatch(callback, /NextResponse\.json\(tokens/);
});

test("TikTok token rotation, Direct Post, and status use the documented endpoints with mocked providers", async () => {
  const original = globalThis.fetch; const calls: Array<{ url: string; init?: RequestInit }> = [];
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input); calls.push({ url, init });
    if (url.endsWith('/v2/oauth/token/')) return new Response(JSON.stringify({ access_token: 'access', refresh_token: 'rotated', open_id: 'creator', scope: 'user.info.basic,video.publish', expires_in: 86400, refresh_expires_in: 31536000 }), { status: 200, headers: { 'content-type': 'application/json' } });
    if (url.endsWith('/v2/post/publish/video/init/')) return new Response(JSON.stringify({ data: { publish_id: 'pub-1', upload_url: 'https://upload.us.tiktokapis.com/video/' }, error: { code: 'ok', message: '' } }), { status: 200, headers: { 'content-type': 'application/json' } });
    return new Response(JSON.stringify({ data: { status: 'PUBLISH_COMPLETE', publicaly_available_post_id: ['123'] }, error: { code: 'ok', message: '' } }), { status: 200, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
  try {
    await exchangeTikTokCode('code', { clientKey: 'key', clientSecret: 'secret', redirectUri: 'https://postinet.com/api/tiktok/callback' });
    await refreshTikTokToken('refresh', { clientKey: 'key', clientSecret: 'secret' });
    await initializeTikTokDirectPost('access', { post_info: { privacy_level: 'SELF_ONLY' }, source_info: { source: 'FILE_UPLOAD' } });
    await initializeTikTokInboxUpload('access', { source_info: { source: 'FILE_UPLOAD' } });
    const status = await fetchTikTokStatus('access', 'pub-1'); assert.equal(status.data.status, 'PUBLISH_COMPLETE');
    assert.match(String(calls[0].init?.body), /grant_type=authorization_code/); assert.match(String(calls[1].init?.body), /grant_type=refresh_token/);
    assert.ok(calls.some((call) => call.url.endsWith('/v2/post/publish/video/init/'))); assert.ok(calls.some((call) => call.url.endsWith('/v2/post/publish/status/fetch/')));
    assert.ok(calls.some((call) => call.url.endsWith('/v2/post/publish/inbox/video/init/')));
  } finally { globalThis.fetch = original; }
});

test("Ambiguous TikTok init responses preserve receipt metadata and prohibit blind retries", async () => {
  const original = globalThis.fetch;
  globalThis.fetch = (async () => new Response(JSON.stringify({ error: { code: "internal_error", message: "secret provider detail", log_id: "corr-1" } }), { status: 503, headers: { "content-type": "application/json" } })) as typeof fetch;
  try {
    await assert.rejects(() => initializeTikTokDirectPost("access", {}), (error: unknown) => {
      const safe = sanitizeTikTokError(error); assert.equal(safe.ambiguous, true); assert.equal(safe.correlation_id, "corr-1"); assert.doesNotMatch(safe.message, /secret provider detail/); return true;
    });
  } finally { globalThis.fetch = original; }
});

test("TikTok acceptance is persisted before transfer and the scheduler reconciles without re-uploading", () => {
  const delivery = readFileSync("src/lib/tiktok/delivery.ts", "utf8"); const cron = readFileSync("src/app/api/cron/publish-scheduled/route.ts", "utf8");
  assert.ok(delivery.indexOf('provider_post_id: result.data.publish_id') < delivery.indexOf('await transferTikTokVideo'));
  assert.match(cron, /reconcileTikTokPost/); assert.match(cron, /deliverTikTokPost/); assert.doesNotMatch(cron, /provider_post_id.*initializeTikTok/);
});

test("TikTok delivery preflight occurs before draft creation and retries reuse draft identifiers", () => {
  const draft = readFileSync("src/app/api/posts/draft/route.ts", "utf8");
  const composer = readFileSync("src/app/dashboard/create/page.tsx", "utf8");
  assert.ok(draft.indexOf("inspectTrustedTikTokVideo(primary.url") < draft.indexOf('.from("posts").upsert'));
  assert.match(composer, /draftIds\.current\.get\(key\)/); assert.match(composer, /draft = \{ id: draftId \?\? crypto\.randomUUID\(\)/);
});

test("TikTok receipts and private visibility survive reconciliation updates", () => {
  const delivery = readFileSync("src/lib/tiktok/delivery.ts", "utf8");
  const reconcile = readFileSync("src/lib/tiktok/reconcile.ts", "utf8");
  const status = readFileSync("src/lib/publication-status.ts", "utf8");
  assert.match(delivery, /privacy_level: post\.tiktok_settings\?\.privacyLevel/);
  assert.match(reconcile, /provider_receipt: \{ \.\.\.post\.provider_receipt, tiktok: \{ \.\.\.post\.provider_receipt\?\.tiktok/);
  assert.match(status, /mode === "inbox".*SEND_TO_USER_INBOX/);
});
