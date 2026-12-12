import assert from "node:assert/strict";
import { access, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import test from "node:test";
import { mediaFixtures } from "./fixtures/tiktok-media.ts";
import { assertTikTokVideoDuration, inspectTrustedTikTokVideo, transferTikTokVideo } from "../src/lib/tiktok/media.ts";
import { TIKTOK_MAX_VIDEO_SIZE } from "../src/lib/tiktok/media-validation.ts";

const origin = "https://postinet-media.test";
const url = `${origin}/storage/v1/object/public/content/owner/renamed.mp4`;

test("TikTok validates real Storage bytes and transfers the inspected video", async (t) => {
  const { mp4, mov, webm, mkv, jpg, audioOnly } = mediaFixtures;
  const oldUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const oldFetch = globalThis.fetch;
  process.env.NEXT_PUBLIC_SUPABASE_URL = origin;
  t.after(() => {
    globalThis.fetch = oldFetch;
    if (oldUrl === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_URL;
    else process.env.NEXT_PUBLIC_SUPABASE_URL = oldUrl;
  });

  function serve(bytes: Buffer, contentType = "video/mp4", reportedLength = bytes.length) {
    globalThis.fetch = (async (target, options) => {
      if (String(target) === url) {
        return new Response(new Uint8Array(bytes), { headers: {
          "Content-Type": contentType, "Content-Length": String(reportedLength),
        } });
      }
      assert.equal(String(target), "https://upload.tiktokapis.com/example");
      assert.equal(options?.method, "PUT");
      assert.equal(new Headers(options.headers).get("content-type"), "video/mp4");
      assert.equal(new Headers(options.headers).get("content-range"), `bytes 0-${bytes.length - 1}/${bytes.length}`);
      assert.deepEqual(Buffer.from(await new Response(options.body).arrayBuffer()), bytes);
      return new Response(null, { status: 201 });
    }) as typeof fetch;
  }

  await t.test("MP4, MOV, and WebM use measured duration with no browser metadata", async () => {
    for (const [bytes, type] of [[mp4, "video/mp4"], [mov, "video/quicktime"], [webm, "video/webm"]] as const) {
      serve(bytes, "image/jpeg");
      const tempFile = await inspectTrustedTikTokVideo(url, "owner", async (video) => {
        assert.equal(video.type, type);
        assert.ok(Math.abs(video.durationSec - 2) < 0.1);
        // A shorter value on the draft cannot override the measured duration.
        assert.throws(() => assertTikTokVideoDuration({ ...video, ...{ videoDurationSec: 0.5 } }, 1), /up to 1 seconds/);
        if (type === "video/mp4") await transferTikTokVideo({ ...video, uploadUrl: "https://upload.tiktokapis.com/example" });
        return video.file;
      });
      await assert.rejects(() => access(tempFile), { code: "ENOENT" });
    }
  });

  await t.test("renamed images, broken video, and audio-only media are rejected before delivery", async () => {
    for (const bytes of [jpg, mp4.subarray(0, Math.floor(mp4.length * 0.75)), audioOnly, mkv]) {
      serve(bytes);
      await assert.rejects(() => inspectTrustedTikTokVideo(url, "owner", async () => assert.fail("invalid video accepted")),
        /valid video stream/);
    }
  });

  await t.test("rejects inconsistent or oversized bodies and cross-user Storage paths", async () => {
    serve(mp4, "video/mp4", TIKTOK_MAX_VIDEO_SIZE + 1);
    await assert.rejects(() => inspectTrustedTikTokVideo(url, "owner", async () => {}), /20 MiB/);
    serve(mp4, "video/mp4", mp4.length - 1);
    await assert.rejects(() => inspectTrustedTikTokVideo(url, "owner", async () => {}), /valid video stream/);
    serve(mp4, "video/mp4", mp4.length + 1);
    await assert.rejects(() => inspectTrustedTikTokVideo(url, "owner", async () => {}), /valid video stream/);
    globalThis.fetch = async () => assert.fail("unsafe Storage path was fetched");
    await assert.rejects(() => inspectTrustedTikTokVideo(url, "different-owner", async () => {}), /Postinet storage/);
  });

  await t.test("inspects a near-limit MP4 without buffering the whole file in the parser", async () => {
    const bytes = Buffer.alloc(TIKTOK_MAX_VIDEO_SIZE - 1);
    mp4.copy(bytes);
    bytes.writeUInt32BE(bytes.length - mp4.length, mp4.length);
    bytes.write("free", mp4.length + 4);
    serve(bytes);
    await inspectTrustedTikTokVideo(url, "owner", async ({ durationSec, videoSize }) => {
      assert.equal(videoSize, bytes.length);
      assert.ok(Math.abs(durationSec - 2) < 0.1);
    });
  });

  await t.test("concurrency is bounded and cancellation releases scratch files and slots", async () => {
    const dirs = async () => (await readdir(tmpdir())).filter((name) => name.startsWith("postinet-video-")).sort();
    const before = await dirs();
    const controller = new AbortController();
    const timeout = AbortSignal.timeout(100);
    const keepAlive = setTimeout(() => {}, 200);
    globalThis.fetch = async () => new Response(new ReadableStream({
      start(stream) { stream.enqueue(new Uint8Array([1])); },
    }), { headers: { "Content-Length": String(mp4.length) } });
    const address = (owner: string) => url.replace("/owner/", `/${owner}/`);
    const first = assert.rejects(inspectTrustedTikTokVideo(url, "owner", async () => {}, controller.signal));
    const second = assert.rejects(inspectTrustedTikTokVideo(address("second"), "second", async () => {}, timeout));
    try {
      await assert.rejects(inspectTrustedTikTokVideo(url, "owner", async () => {}), /validation is busy/);
      await assert.rejects(inspectTrustedTikTokVideo(address("third"), "third", async () => {}), /validation is busy/);
      controller.abort();
      await Promise.all([first, second]);
      assert.deepEqual(await dirs(), before);
      serve(mp4);
      await inspectTrustedTikTokVideo(url, "owner", async () => {});
    } finally {
      controller.abort();
      clearTimeout(keepAlive);
    }
  });
});
