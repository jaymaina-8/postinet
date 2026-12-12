import { createRequire } from "node:module";
import { Worker } from "node:worker_threads";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdtemp, open, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { TIKTOK_MAX_VIDEO_DURATION_SEC, TIKTOK_MAX_VIDEO_SIZE, TIKTOK_SIZE_ERROR, validateTikTokVideoSelection } from "./media-validation.ts";

const activeOwners = new Set<string>();
export const TIKTOK_MEDIA_BUSY = "TikTok video validation is busy. Try again shortly.";
const parserPackage = createRequire(join(process.cwd(), "package.json"));
export const TIKTOK_INVALID_VIDEO = "Choose a readable MP4, MOV, or WebM video with a valid video stream.";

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
  if (!Number.isSafeInteger(videoSize) || videoSize <= 0) throw new Error(TIKTOK_INVALID_VIDEO);
  if (videoSize > TIKTOK_MAX_VIDEO_SIZE) throw new Error(TIKTOK_SIZE_ERROR);
  // Every video within the Postinet limit fits in a single TikTok FILE_UPLOAD chunk.
  return { videoSize, chunkSize: videoSize, totalChunkCount: 1 };
}

function readEbmlValue(bytes: Buffer, offset: number, keepMarker: boolean) {
  const first = bytes[offset];
  let marker = 0x80;
  let width = 1;
  while (marker && !(first & marker)) {
    marker >>= 1;
    width++;
  }
  if (width > 4 || offset + width > bytes.length) throw new Error(TIKTOK_INVALID_VIDEO);
  let value = keepMarker ? first : first & (marker - 1);
  for (let i = 1; i < width; i++) value = value * 256 + bytes[offset + i];
  if (!keepMarker && value === 2 ** (7 * width) - 1) throw new Error(TIKTOK_INVALID_VIDEO);
  return { value, end: offset + width };
}

function isWebm(bytes: Buffer) {
  const header = readEbmlValue(bytes, 4, false);
  if (header.end + header.value > bytes.length) return false;
  const end = header.end + header.value;
  let docType: string | undefined;
  for (let offset = header.end; offset < end;) {
    const id = readEbmlValue(bytes, offset, true);
    const size = readEbmlValue(bytes, id.end, false);
    offset = size.end + size.value;
    if (offset > end) return false;
    if (id.value === 0x4282) {
      if (docType !== undefined) return false;
      docType = bytes.toString("ascii", size.end, offset);
    }
  }
  return docType === "webm";
}

function identifyContainer(bytes: Buffer) {
  if (bytes.length < 12) throw new Error(TIKTOK_INVALID_VIDEO);
  const box = bytes.toString("ascii", 4, 8);
  if (box === "ftyp" && bytes.readUInt32BE(0) >= 16 && bytes.readUInt32BE(0) <= bytes.length) {
    const brand = bytes.toString("ascii", 8, 12);
    if (brand === "qt  ") return { format: "mov", type: "video/quicktime" };
    if (/^(isom|iso[2-9]|mp4[12]|avc1|dash|MSNV|M4V )$/.test(brand)) {
      return { format: "mov", type: "video/mp4" };
    }
  } else if (["wide", "moov", "mdat"].includes(box)) {
    return { format: "mov", type: "video/quicktime" };
  }
  // Match the WebM DocType in the bounded EBML header, not the filename or HTTP MIME.
  if (bytes.readUInt32BE(0) === 0x1a45dfa3 && isWebm(bytes)) {
    return { format: "matroska", type: "video/webm" };
  }
  throw new Error(TIKTOK_INVALID_VIDEO);
}

// Run the demuxer off the request thread so a stuck parser can be terminated.
const inspectWorker = `
const { parentPort, workerData } = require("node:worker_threads");
const { open } = require("node:fs/promises");
(async () => {
  const { Input, CustomSource, EncodedPacketSink, MP4, QTFF, WEBM } = require(workerData.parser);
  const file = await open(workerData.file, "r");
  let input;
  try {
    if (workerData.type !== "video/webm") {
      // The demuxer can recover a readable fragment from a cut-off MP4.
      // Require every top-level box with a declared length to fit the file.
      const header = Buffer.alloc(16);
      let moov = false, mdat = false, boxes = 0;
      for (let offset = 0; offset < workerData.size;) {
        const { bytesRead } = await file.read(header, 0, header.length, offset);
        if (++boxes > 4096 || bytesRead < 8) throw new Error("Invalid box header");
        let size = header.readUInt32BE(0);
        let minimum = 8;
        if (size === 1) {
          if (bytesRead < 16) throw new Error("Truncated extended size");
          size = Number(header.readBigUInt64BE(8));
          minimum = 16;
        } else if (size === 0) {
          size = workerData.size - offset;
        }
        if (!Number.isSafeInteger(size) || size < minimum || size > workerData.size - offset) {
          throw new Error("Truncated box");
        }
        const type = header.toString("ascii", 4, 8);
        moov ||= type === "moov";
        mdat ||= type === "mdat";
        offset += size;
      }
      if (!moov || !mdat) throw new Error("Missing MP4 or MOV boxes");
    }
    let bytesRead = 0;
    let reads = 0;
    const format = workerData.type === "video/webm" ? WEBM : workerData.type === "video/quicktime" ? QTFF : MP4;
    input = new Input({ formats: [format], source: new CustomSource({
      getSize: () => workerData.size,
      maxCacheSize: 2 * 1024 * 1024,
      read: async (start, end) => {
        const length = end - start;
        if (++reads > 100000 || (bytesRead += length) > 64 * 1024 * 1024 ||
            length > 4 * 1024 * 1024 || start < 0 || end > workerData.size) {
          throw new Error("Read budget exceeded");
        }
        const data = Buffer.alloc(length);
        let offset = 0;
        while (offset < length) {
          const result = await file.read(data, offset, length - offset, start + offset);
          if (!result.bytesRead) throw new Error("Truncated input");
          offset += result.bytesRead;
        }
        return data;
      },
    }) });
    await input.getFormat();
    const video = await input.getPrimaryVideoTrack();
    const audio = await input.getAudioTracks();
    if (!video || audio.length > 7) throw new Error("Invalid tracks");
    const codec = await video.getCodec();
    if (!["avc", "hevc", "vp8", "vp9", "av1"].includes(codec)) throw new Error("Unsupported codec");
    let packets = 0, duration = 0, origin = Infinity;
    for (const track of [video, ...audio]) {
      let count = 0, key = false;
      for await (const packet of new EncodedPacketSink(track).packets()) {
        if (++packets > 80000 || !packet.data.byteLength || !Number.isFinite(packet.timestamp) ||
            !Number.isFinite(packet.duration) || packet.duration < 0) throw new Error("Invalid packets");
        origin = Math.min(origin, packet.timestamp);
        duration = Math.max(duration, packet.timestamp + packet.duration);
        count++;
        key ||= packet.type === "key";
      }
      if (track === video && (!count || !key)) throw new Error("No usable video packets");
    }
    const measured = duration - Math.min(0, origin);
    if (!Number.isFinite(measured) || measured <= 0) throw new Error("Invalid timeline");
    return measured;
  } finally {
    input?.dispose();
    await file.close();
  }
})().then(value => parentPort.postMessage(value), () => parentPort.postMessage(null));
`;

async function inspectVideoFile(file: string, size: number, signal: AbortSignal) {
  signal.throwIfAborted();
  const prefix = Buffer.alloc(4096);
  const handle = await open(file, "r");
  const { bytesRead } = await handle.read(prefix).finally(() => handle.close());
  const { type } = identifyContainer(prefix.subarray(0, bytesRead));
  const worker = new Worker(inspectWorker, {
    eval: true,
    env: {},
    workerData: { file, size, type, parser: parserPackage.resolve("mediabunny") },
    resourceLimits: { maxOldGenerationSizeMb: 64, maxYoungGenerationSizeMb: 16, stackSizeMb: 2 },
  });
  try {
    const durationSec = await new Promise<number>((resolve, reject) => {
      const abort = () => reject(new Error(TIKTOK_INVALID_VIDEO));
      signal.addEventListener("abort", abort, { once: true });
      if (signal.aborted) abort();
      worker.once("message", (result) => {
        if (typeof result === "number") resolve(result);
        else abort();
      });
      worker.once("error", abort);
      worker.once("exit", abort);
      worker.once("exit", () => signal.removeEventListener("abort", abort));
    });
    return { type, durationSec };
  } finally {
    await worker.terminate();
  }
}

type InspectedVideo = Awaited<ReturnType<typeof inspectVideoFile>> & ReturnType<typeof createTikTokChunkPlan> & { file: string };

export async function inspectTrustedTikTokVideo<T>(
  value: string, userId: string, useVideo: (video: InspectedVideo) => Promise<T>, parent?: AbortSignal,
): Promise<T> {
  const url = assertTrustedTikTokMediaUrl(value, userId);
  parent?.throwIfAborted();
  if (activeOwners.has(userId) || activeOwners.size >= 2) throw new Error(TIKTOK_MEDIA_BUSY);
  activeOwners.add(userId);
  let directory: string | undefined;
  try {
    directory = await mkdtemp(join(tmpdir(), "postinet-video-"));
    const file = join(directory, "video");
    const timeout = AbortSignal.timeout(15_000);
    const signal = parent ? AbortSignal.any([parent, timeout]) : timeout;
    const response = await fetch(url, { redirect: "error", signal, headers: { "Accept-Encoding": "identity" } });
    const size = Number(response.headers.get("content-length"));
    if (response.status !== 200 || !response.body) {
      await response.body?.cancel();
      throw new Error(TIKTOK_INVALID_VIDEO);
    }
    let plan;
    try { plan = createTikTokChunkPlan(size); }
    catch (error) { await response.body.cancel(); throw error; }
    let received = 0;
    const limit = new Transform({
      transform(chunk: Buffer, _, done) {
        received += chunk.length;
        if (received > size) return done(new Error(TIKTOK_INVALID_VIDEO));
        done(null, chunk);
      },
    });
    try {
      await pipeline(
        Readable.fromWeb(response.body as import("node:stream/web").ReadableStream<Uint8Array>),
        limit, createWriteStream(file, { flags: "wx" }), { signal },
      );
    } catch {
      throw new Error(TIKTOK_INVALID_VIDEO);
    }
    if (received !== size) throw new Error(TIKTOK_INVALID_VIDEO);
    const decodeTimeout = AbortSignal.timeout(6_000);
    const video = await inspectVideoFile(file, size, parent ? AbortSignal.any([parent, decodeTimeout]) : decodeTimeout);
    assertTikTokVideoDuration({ ...video, ...plan });
    return await useVideo({ ...plan, ...video, file });
  } finally {
    if (directory) await rm(directory, { recursive: true, force: true }).catch(() => {
      console.warn("Could not remove temporary TikTok media.");
    });
    activeOwners.delete(userId);
  }
}

export function assertTikTokVideoDuration(video: { type: string; videoSize: number; durationSec: number }, maxDurationSec?: number) {
  if (!Number.isFinite(video.durationSec) || video.durationSec <= 0) throw new Error(TIKTOK_INVALID_VIDEO);
  if (maxDurationSec !== undefined && (!Number.isFinite(maxDurationSec) || maxDurationSec <= 0)) {
    throw new Error("This creator is not eligible to post videos.");
  }
  const error = validateTikTokVideoSelection({ type: video.type, size: video.videoSize, durationSec: video.durationSec }, { maxDurationSec });
  if (error) throw new Error(error);
}

export async function transferTikTokVideo(input: InspectedVideo & { uploadUrl: string }, signal = AbortSignal.timeout(75_000)) {
  const upload = new URL(input.uploadUrl);
  if (upload.protocol !== "https:" || !upload.hostname.endsWith(".tiktokapis.com") || upload.port || upload.username || upload.password) throw new Error("TikTok returned an invalid upload destination.");
  const deadline = signal;
  const stream = createReadStream(input.file, { signal: deadline });
  try {
    const response = await fetch(upload, {
      method: "PUT", redirect: "error", signal: deadline,
      headers: {
        "Content-Type": input.type,
        "Content-Length": String(input.videoSize),
        "Content-Range": `bytes 0-${input.videoSize - 1}/${input.videoSize}`,
      },
      body: Readable.toWeb(stream), duplex: "half",
    } as RequestInit & { duplex: "half" });
    await response.body?.cancel();
    if (response.status !== 201) throw new Error(`TikTok media transfer failed (${response.status}).`);
  } finally {
    stream.destroy();
  }
}
