import { boundedBody, limitApi } from "@/lib/api-limits";
import { NextRequest, NextResponse } from "next/server";
import supabaseAdmin from "@/lib/supabaseAdmin";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { publishingUnavailable } from "@/lib/publishing-policy";
import { deliverTikTokPost } from "@/lib/tiktok/delivery";
import { tikTokDirectPostEnabled, tikTokUploadEnabled } from "@/lib/tiktok/config";
import { canRetryPublication } from "@/lib/publication-status";
import { tiktokSignal } from "@/lib/tiktok/deadline";

export const maxDuration = 300;

export async function POST(request: NextRequest) {
  const unavailable = publishingUnavailable(); if (unavailable) return unavailable;
  const client = await createSupabaseServerClient(); const { data: { user } } = await client.auth.getUser(); if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const limited = limitApi("tiktok/post", user.id, 12);
  if (limited) return limited;
  const { postId } = await boundedBody(request, 4096)
    .then((body) => JSON.parse(new TextDecoder().decode(body)) ?? {}).catch(() => ({}));
  if (typeof postId !== "string") return NextResponse.json({ error: "postId is required" }, { status: 400 });
  const { data: post } = await supabaseAdmin.from("posts").select("id,user_id,platform,platform_account_id,media_url,content,status,published_once,provider_post_id,platform_post_id,provider_status,provider_container_id,youtube_video_id,publishing_mode,publishing_consent_at,tiktok_settings,updated_at").eq("id", postId).eq("user_id", user.id).eq("platform", "tiktok").abortSignal(tiktokSignal(8_000, request.signal)).maybeSingle();
  if (!post?.platform_account_id) return NextResponse.json({ error: "TikTok post not found" }, { status: 404 });
  if (post.provider_post_id || post.platform_post_id || post.published_once) return NextResponse.json({ success: true, publishId: post.provider_post_id, status: post.status });
  const mode = post.publishing_mode || post.tiktok_settings?.mode;
  if (mode === "direct" ? !tikTokDirectPostEnabled() : mode === "inbox" ? !tikTokUploadEnabled() : true) return NextResponse.json({ error: mode === "direct" ? "TikTok Direct Post is disabled." : mode === "inbox" ? "Send to TikTok is disabled." : "Choose a TikTok publishing mode." }, { status: 503 });
  const retry = canRetryPublication(post);
  if (post.status !== "draft" && !retry) return NextResponse.json({ error: "Post is unavailable for publishing" }, { status: 409 });
  const claim = supabaseAdmin.from("posts").update({ status: "publishing", provider_status: "uploading", updated_at: new Date().toISOString() })
    .eq("id", post.id).eq("user_id", user.id).eq("platform", "tiktok").eq("platform_account_id", post.platform_account_id)
    .eq("status", post.status).eq("published_once", false).is("provider_post_id", null).is("platform_post_id", null).is("provider_container_id", null).is("youtube_video_id", null);
  if (retry) claim.eq("provider_status", "tiktok_pre_submit_failed");
  const { data: claimed } = await (post.updated_at ? claim.eq("updated_at", post.updated_at) : claim.is("updated_at", null)).abortSignal(tiktokSignal(8_000)).select("id").maybeSingle();
  if (!claimed) return NextResponse.json({ error: "Post is unavailable for publishing" }, { status: 409 });
  try { const receipt = await deliverTikTokPost(post, request.signal); return NextResponse.json({ success: true, ...receipt, message: receipt.mode === "inbox" ? "TikTok is processing the upload. Check History for inbox delivery." : "TikTok accepted the video for processing." }); }
  catch (error) { const value = error as Error & { status?: number; accepted?: boolean }; return NextResponse.json({ error: value.message, accepted: Boolean(value.accepted) }, { status: value.status || 400 }); }
}
