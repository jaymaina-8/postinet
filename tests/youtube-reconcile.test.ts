import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import test from "node:test";
import { previewImage, youtubeOutcome } from "../src/lib/youtube/post-state.ts";
import { YouTubeRefreshError } from "../src/lib/youtube/client.ts";

test("YouTube outcome and feed previews handle missing and terminal provider data", () => {
  for (const [processing, upload, status] of [
    [null, "uploaded", "publishing"], [null, null, "publishing"], ["processing", "uploaded", "publishing"],
    [null, "processed", "published"], ["succeeded", "uploaded", "published"],
    ["processing", "processed", "publishing"],
    ["failed", "uploaded", "failed"], ["succeeded", "rejected", "failed"],
  ]) assert.equal(youtubeOutcome(processing, upload), status);
  assert.equal(previewImage({ platform: "youtube", media_url: "video.mp4" }), undefined);
  assert.equal(previewImage({ platform: "instagram", media_url: "video.mp4?token=x" }), undefined);
  assert.equal(previewImage({ platform: "facebook", media_url: "image.jpg" }), "image.jpg");
  assert.equal(previewImage({ platform: "youtube", provider_receipt: { youtube: { thumbnailUrl: "provider.jpg" } } }), "provider.jpg");
});

test("accepted uploads reconcile even with an empty scheduling queue", () => {
  const cron = readFileSync(new URL("../src/app/api/cron/publish-scheduled/route.ts", import.meta.url), "utf8");
  assert.match(cron, /await reconcileYouTube\(post\)/);
  assert.ok(cron.indexOf("const maintenance = Promise.allSettled") < cron.indexOf("await findDue()"));
  assert.match(cron, /youtube_video_id\.not\.is\.null/);
  const publish = readFileSync(new URL("../src/app/api/youtube/post/route.ts", import.meta.url), "utf8");
  assert.ok(publish.indexOf("youtubeVideoId(post)") < publish.indexOf("await uploadYouTubeVideo"));
  assert.match(publish, /youtube_video_id: uploadResult.videoId/);
});

test("reconciliation claims once, refreshes destination token, waits for Shorts processing and retries thumbnail only", async () => {
  const post: any = {
    id: "post", user_id: "owner", platform: "youtube", platform_account_id: "channel", status: "publishing",
    updated_at: "old", youtube_video_id: "accepted", yt_upload_type: "shorts", provider_receipt: { olderReceipt: "preserved" },
    media_items: [{ type: "image", role: "thumbnail", url: "selected.png" }],
  };
  const account = { id: "account", user_id: "owner", platform: "youtube", platform_account_id: "channel", refresh_token: "owner-refresh" };
  let processing: string | null = null;
  let channelId = "channel";
  let temporary = false;
  let failThumbnail = true;
  let revoked = false;
  let thumbnailCalls = 0;
  let refreshCalls = 0;
  const mock = {
    from(table: string) {
      assert.notEqual(table, "platform_account_credentials", "A stale mirror must never override the live YouTube parent");
      const row = table === "posts" ? post : account;
      const filters: Array<() => boolean> = [];
      let changes: unknown;
      const query = {
        select: () => query,
        update(value: unknown) { changes = value; return query; },
        eq(key: string, value: unknown) {
          filters.push(() => (key === "provider_receipt->youtube->>lease" ? row.provider_receipt?.youtube?.lease : row[key]) === value);
          return query;
        },
        is(key: string) { filters.push(() => row[key] == null); return query; },
        async maybeSingle() {
          if (!filters.every((filter) => filter())) return { data: null };
          if (changes) Object.assign(row, structuredClone(changes), { updated_at: crypto.randomUUID() });
          return { data: structuredClone(row) };
        },
      };
      return query;
    },
    refresh: async (value: string) => {
      assert.equal(value, "owner-refresh");
      refreshCalls++;
      if (revoked) throw new YouTubeRefreshError(true);
      return { accessToken: "owner-access", expiresIn: 3600 };
    },
    status: async (token: string, id: string) => {
      assert.equal(token, "owner-access");
      assert.equal(id, "accepted");
      if (temporary) { temporary = false; throw Object.assign(new Error("Temporary quota issue"), { status: 429 }); }
      return { channelId, processingStatus: processing, uploadStatus: "processed", privacyStatus: "private", thumbnailUrl: "provider.jpg" };
    },
    thumbnail: async (input: any) => {
      assert.equal(input.videoId, "accepted");
      assert.equal(input.thumbnailUrl, "selected.png");
      thumbnailCalls++;
      if (failThumbnail) throw new Error("Channel lacks thumbnail permission.");
      return [{ default: { url: "provider.jpg" } }];
    },
  };
  const globals = globalThis as any;
  globals.youtubeTest = mock;
  const mocks = {
    "@/lib/supabaseAdmin": "export default globalThis.youtubeTest",
    "@/lib/publishing-policy": "export const publishingAllowed = () => true",
    "./client": `export { YouTubeRefreshError } from "${new URL("../src/lib/youtube/client.ts", import.meta.url).href}";
      export const fetchYouTubeVideoStatus = globalThis.youtubeTest.status;
      export const refreshYouTubeAccessToken = globalThis.youtubeTest.refresh;`,
    "./upload": "export const setYouTubeThumbnail = globalThis.youtubeTest.thumbnail",
  };
  const hooks = registerHooks({
    resolve(specifier, context, next) {
      const source = mocks[specifier];
      if (source) return { shortCircuit: true, url: `data:text/javascript,${encodeURIComponent(source)}` };
      return next(specifier === "./post-state" ? "./post-state.ts" : specifier, context);
    },
  });
  try {
    const { reconcileYouTube } = await import("../src/lib/youtube/reconcile.ts");
    const snapshot = structuredClone(post);
    const results = await Promise.allSettled([reconcileYouTube(snapshot), reconcileYouTube(snapshot)]);
    assert.equal(results.filter((result) => result.status === "fulfilled").length, 1);
    assert.equal(refreshCalls, 1);
    assert.equal(post.status, "published");
    assert.equal(post.provider_receipt.youtube.thumbnailStatus, "waiting");
    assert.equal(thumbnailCalls, 0);

    processing = "succeeded";
    temporary = true;
    await assert.rejects(reconcileYouTube(structuredClone(post), { manual: true }), { category: "provider_status" });
    assert.equal(post.provider_receipt.youtube.statusCheckPaused, undefined);
    assert.equal(post.provider_receipt.youtube.thumbnailStatus, "waiting");
    assert.equal(thumbnailCalls, 0);
    await reconcileYouTube(structuredClone(post), { manual: true });
    assert.equal(post.status, "published");
    assert.equal(post.provider_receipt.youtube.thumbnailStatus, "failed");
    assert.doesNotMatch(post.provider_receipt.youtube.thumbnailError, /Channel lacks thumbnail permission/);
    assert.equal(post.provider_receipt.youtube.visibility, "private");
    failThumbnail = false;
    await reconcileYouTube(structuredClone(post), { manual: true, retry: true });
    assert.equal(thumbnailCalls, 2);
    assert.equal(post.provider_receipt.youtube.thumbnailStatus, "applied");
    assert.equal(post.provider_receipt.olderReceipt, "preserved");

    post.status = "publishing";
    post.provider_post_id = "accepted";
    post.platform_post_id = "accepted";
    post.yt_last_checked_at = "2000-01-01T00:00:00Z";
    Object.assign(account, { token_expires_at: "2000-01-01T00:00:00Z" });
    revoked = true;
    await assert.rejects(reconcileYouTube(structuredClone(post)), { category: "reconnect_required" });
    assert.equal(post.provider_receipt.youtube.statusCheckPaused, true);
    assert.match(post.provider_receipt.youtube.statusError, /Reconnect/);
    assert.equal(post.status, "publishing");
    assert.equal(post.youtube_video_id, "accepted");
    assert.equal(post.provider_post_id, "accepted");
    assert.equal(post.platform_post_id, "accepted");
    assert.equal(post.provider_receipt.olderReceipt, "preserved");
    const failedRefreshCalls = refreshCalls;
    post.yt_last_checked_at = "2000-01-01T00:00:00Z";
    assert.equal(await reconcileYouTube(structuredClone(post)), undefined);
    assert.equal(refreshCalls, failedRefreshCalls);
    revoked = false;
    await reconcileYouTube(structuredClone(post), { manual: true });
    assert.equal(refreshCalls, failedRefreshCalls + 1);
    assert.equal(post.status, "published");
    assert.equal(post.provider_receipt.youtube.statusCheckPaused, undefined);
    assert.equal(post.provider_receipt.youtube.statusError, undefined);

    channelId = "different-channel";
    await assert.rejects(reconcileYouTube(structuredClone(post), { manual: true, retry: true }), /different channel/);
    assert.equal(post.provider_receipt.youtube.statusCheckPaused, true);
    assert.equal(thumbnailCalls, 2);
    assert.equal(post.youtube_video_id, "accepted");
  } finally {
    hooks.deregister();
    delete globals.youtubeTest;
  }
});
