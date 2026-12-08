import { NextRequest, NextResponse } from "next/server";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { maxThumbnailSize, validateThumbnail } from "@/lib/youtube/upload";
import { boundedBody, limitApi } from "@/lib/api-limits";
import { validateTikTokVideoSelection } from "@/lib/tiktok/media-validation";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 300;

const extensions: Record<string, string> = {
  "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "image/gif": "gif",
  "video/mp4": "mp4", "video/quicktime": "mov", "video/webm": "webm",
  "video/x-matroska": "mkv", "video/x-msvideo": "avi", "video/x-m4v": "m4v",
};
const fallbackLimit = 4 * 1024 * 1024;
const mediaLimit = 10 * 1024 * 1024 * 1024;
const reply = (error: string, status: number) => NextResponse.json({ error }, { status });

export async function POST(req: NextRequest) {
  const requestId = crypto.randomUUID();
  try {
    const supabase = await createSupabaseServerClient();
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) return reply("Unauthorized", 401);
    const limited = limitApi("media-upload", user.id, 30);
    if (limited) return limited;
    const contentType = req.headers.get("content-type") || "";
    const direct = contentType.startsWith("application/json");
    if (!direct && !contentType.startsWith("multipart/form-data;")) return reply("Unsupported upload request.", 415);
    const bytes = await boundedBody(req, direct ? 4096 : fallbackLimit + 32_768);
    const body = new Response(bytes, { headers: { "Content-Type": contentType } });
    let type: string;
    let size: number;
    let file: File | undefined;
    let thumbnail = false;
    let purpose: string | undefined;

    if (direct) {
      const metadata = await body.json().catch(() => null);
      type = metadata?.type;
      size = metadata?.size;
      purpose = metadata?.purpose;
    } else {
      const form = await body.formData().catch(() => null);
      const value = form?.get("file");
      if (!(value instanceof File)) return reply("Choose a file to upload.", 400);
      file = value;
      type = file.type;
      size = file.size;
      thumbnail = form?.get("purpose") === "youtube-thumbnail";
    }
    const extension = typeof type === "string" && Object.hasOwn(extensions, type) ? extensions[type] : null;
    if (!extension) return reply("Unsupported image or video format.", 415);
    if (!Number.isSafeInteger(size) || size < 1) return reply("Choose a non-empty file.", 400);
    if (direct && purpose === "tiktok-video") {
      const validationError = validateTikTokVideoSelection({ type, size }, { sandbox: process.env.TIKTOK_SANDBOX !== "false" });
      if (validationError) return reply(validationError, 400);
    }
    if (size > (direct ? mediaLimit : thumbnail ? maxThumbnailSize : fallbackLimit)) return reply("The file exceeds the upload limit.", 413);

    const path = `${user.id}/${crypto.randomUUID()}.${extension}`;
    const storage = supabase.storage.from("content");
    if (!file) {
      const { data, error } = await storage.createSignedUploadUrl(path, { upsert: false });
      if (error || !data) throw new Error();
      const { data: url } = storage.getPublicUrl(path);
      return NextResponse.json({ signedUrl: data.signedUrl, url: url.publicUrl, path, type });
    }
    const buffer = Buffer.from(await file.arrayBuffer());
    if (thumbnail) {
      try { await validateThumbnail(buffer, type); }
      catch { return reply("Choose a valid JPG or PNG thumbnail up to 2 MB.", 400); }
    }
    const { error } = await storage.upload(path, buffer, { contentType: type, upsert: false });
    if (error) throw new Error();
    const { data } = storage.getPublicUrl(path);
    return NextResponse.json({ success: true, url: data.publicUrl, path, type, size });
  } catch (error) {
    if (error instanceof RangeError) return reply("The upload request exceeds the size limit.", 413);
    console.error(JSON.stringify({ event: "media.upload_failed", request_id: requestId }));
    return NextResponse.json({ error: "Could not upload the file. Try again.", requestId }, { status: 500 });
  }
}

