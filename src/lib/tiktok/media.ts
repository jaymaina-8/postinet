const MIN_CHUNK = 5 * 1024 * 1024;
const MAX_CHUNK = 64 * 1024 * 1024;
const MAX_FINAL_CHUNK = 128 * 1024 * 1024;
import { TIKTOK_MAX_VIDEO_SIZE, TIKTOK_SANDBOX_MAX_VIDEO_SIZE, TIKTOK_VIDEO_TYPES } from "./media-validation.ts";

export function assertTrustedTikTokMediaUrl(value: string, userId: string) {
  const url = new URL(value);
  const storage = new URL(process.env.NEXT_PUBLIC_SUPABASE_URL || "");
  const parts = url.pathname.split("/");
  if (url.protocol !== "https:" || url.origin !== storage.origin || url.username || url.password || url.search || url.hash ||
      parts.length !== 8 || parts.slice(1, 6).join("/") !== "storage/v1/object/public/content" || parts[6] !== userId ||
      !/^[\w.-]+$/.test(parts[7] || "")) throw new Error("Choose a video uploaded to your Postinet storage.");
  return url;
}

export function createTikTokChunkPlan(videoSize: number) {
  if (!Number.isSafeInteger(videoSize) || videoSize <= 0 || videoSize > TIKTOK_MAX_VIDEO_SIZE) throw new Error("TikTok video size is invalid or exceeds 4 GB.");
  if (videoSize < MIN_CHUNK) return { videoSize, chunkSize: videoSize, totalChunkCount: 1 };
  const totalChunkCount = Math.max(1, Math.ceil(videoSize / MAX_CHUNK));
  const chunkSize = Math.floor(videoSize / totalChunkCount);
  const finalSize = videoSize - chunkSize * (totalChunkCount - 1);
  if (chunkSize < MIN_CHUNK || chunkSize > MAX_CHUNK || finalSize > MAX_FINAL_CHUNK || totalChunkCount > 1000) throw new Error("TikTok video cannot be split into supported chunks.");
  return { videoSize, chunkSize, totalChunkCount };
}

export async function inspectTrustedTikTokVideo(value: string, userId: string) {
  const url = assertTrustedTikTokMediaUrl(value, userId);
  const response = await fetch(url, { method: "HEAD", redirect: "error", signal: AbortSignal.timeout(10_000) });
  if (!response.ok) throw new Error("Could not inspect the selected video.");
  const type = (response.headers.get("content-type") || "").split(";")[0].toLowerCase();
  if (!new Set<string>(TIKTOK_VIDEO_TYPES).has(type)) throw new Error("TikTok requires an MP4, MOV, or WebM video.");
  const size = Number(response.headers.get("content-length"));
  if (process.env.TIKTOK_SANDBOX !== "false" && size > TIKTOK_SANDBOX_MAX_VIDEO_SIZE) {
    throw new Error("TikTok Sandbox videos must be 20 MiB or smaller.");
  }
  return { url, type, ...createTikTokChunkPlan(size) };
}

export async function transferTikTokVideo(input: { uploadUrl: string; mediaUrl: string; userId: string; type: string; videoSize: number; chunkSize: number; totalChunkCount: number }) {
  const upload = new URL(input.uploadUrl);
  if (upload.protocol !== "https:" || !upload.hostname.endsWith(".tiktokapis.com") || upload.port || upload.username || upload.password) throw new Error("TikTok returned an invalid upload destination.");
  const media = assertTrustedTikTokMediaUrl(input.mediaUrl, input.userId);
  const deadline = AbortSignal.timeout(120_000);
  for (let index = 0; index < input.totalChunkCount; index += 1) {
    const first = index * input.chunkSize;
    const last = index === input.totalChunkCount - 1 ? input.videoSize - 1 : first + input.chunkSize - 1;
    const source = await fetch(media, { headers: { Range: `bytes=${first}-${last}` }, redirect: "error", signal: AbortSignal.any([deadline, AbortSignal.timeout(60_000)]) });
    const expected = last - first + 1;
    const range = `bytes ${first}-${last}/${input.videoSize}`;
    if (source.status !== 206 || !source.body || source.headers.get("content-range") !== range || Number(source.headers.get("content-length")) !== expected) {
      await source.body?.cancel();
      throw new Error("Postinet storage did not return the requested video chunk.");
    }
    const response = await fetch(upload, { method: "PUT", redirect: "error", signal: deadline, headers: { "Content-Type": input.type, "Content-Length": String(expected), "Content-Range": range }, body: source.body, duplex: "half" } as RequestInit & { duplex: "half" });
    await response.body?.cancel();
    const expectedStatus = index === input.totalChunkCount - 1 ? 201 : 206;
    if (response.status !== expectedStatus) throw new Error(`TikTok media transfer failed (${response.status}).`);
  }
}
