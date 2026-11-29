import { NextRequest, NextResponse } from "next/server";
import supabaseAdmin from "@/lib/supabaseAdmin";
import { PLATFORMS } from "@/lib/platforms";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { fetchYouTubeVideoStatus, refreshYouTubeAccessToken } from "@/lib/youtube/client";
import { setYouTubeThumbnail, uploadYouTubeVideo } from "@/lib/youtube/upload";

/**
 * POST: Publish a YouTube video
 * Accepts { postId } and publishes server-side
 */
import { publishingUnavailable } from "@/lib/publishing-policy";

export async function POST(req: NextRequest) {
  const unavailable = publishingUnavailable();
  if (unavailable) return unavailable;
  let claim: { postId: string; userId: string } | undefined;
  try {
    const supabase = await createSupabaseServerClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const body = await req.json();
    const postId = typeof body?.postId === "string" ? body.postId : null;

    if (!postId) {
      return NextResponse.json({ error: "postId is required" }, { status: 400 });
    }

    const { data: post, error: postError } = await supabaseAdmin
      .from("posts")
      .select(
        "id, user_id, platform, platform_account_id, media_url, media_items, title, description, visibility, status, published_once, provider_post_id"
      )
      .eq("id", postId)
      .eq("user_id", user.id)
      .maybeSingle();

    if (postError || !post) {
      return NextResponse.json({ error: "Post not found" }, { status: 404 });
    }

    if (post.platform !== PLATFORMS.YOUTUBE) {
      return NextResponse.json({ error: "Post is not a YouTube post" }, { status: 400 });
    }

    if (post.published_once) {
      return NextResponse.json({ success: true, videoId: post.provider_post_id });
    }

    if (!post.media_url) {
      return NextResponse.json({ error: "Video file is required" }, { status: 400 });
    }

    if (!post.title) {
      return NextResponse.json({ error: "Title is required" }, { status: 400 });
    }

    const { data: account, error: accountError } = await supabaseAdmin
      .from("platform_accounts")
      .select("id, refresh_token")
      .eq("user_id", user.id)
      .eq("platform", PLATFORMS.YOUTUBE)
      .eq("platform_account_id", post.platform_account_id)
      .maybeSingle();

    if (accountError || !account?.refresh_token) {
      return NextResponse.json({ error: "YouTube account not connected" }, { status: 400 });
    }

    const { data: claimed, error: claimError } = await supabaseAdmin
      .from("posts")
      .update({ status: "publishing" })
      .eq("id", postId)
      .eq("user_id", user.id)
      .eq("platform", PLATFORMS.YOUTUBE)
      .eq("platform_account_id", post.platform_account_id)
      .eq("published_once", false)
      .in("status", ["draft", "failed"])
      .select("id")
      .maybeSingle();
    if (claimError || !claimed) {
      return NextResponse.json({ error: "Post is unavailable for publishing" }, { status: 409 });
    }
    claim = { postId, userId: user.id };

    const { accessToken, expiresIn } = await refreshYouTubeAccessToken(account.refresh_token);
    const tokenExpiresAt = new Date(Date.now() + expiresIn * 1000).toISOString();

    await supabaseAdmin
      .from("platform_accounts")
      .update({ access_token: accessToken, token_expires_at: tokenExpiresAt })
      .eq("id", account.id)
      .eq("user_id", user.id);

    const uploadResult = await uploadYouTubeVideo({
      accessToken,
      title: post.title,
      description: post.description || "",
      visibility: (post.visibility || "private") as "public" | "unlisted" | "private",
      mediaUrl: post.media_url,
    });
    const acceptedAt = new Date().toISOString();
    await supabaseAdmin.from("posts").update({
      status: "publishing",
      published_once: true,
      provider_post_id: uploadResult.videoId,
      platform_post_id: uploadResult.videoId,
      youtube_video_id: uploadResult.videoId,
      yt_upload_status: "uploaded",
      updated_at: acceptedAt,
    }).eq("id", post.id).eq("user_id", user.id).eq("status", "publishing");
    const thumbnailUrl = Array.isArray(post.media_items)
      ? post.media_items.find((item: any, index: number) => index > 0 && item?.type === "image")?.url
      : null;
    if (thumbnailUrl) await setYouTubeThumbnail({ accessToken, videoId: uploadResult.videoId, thumbnailUrl });

    const nowIso = new Date().toISOString();
    const videoStatus = await fetchYouTubeVideoStatus(accessToken, uploadResult.videoId);
    const failureReason =
      videoStatus.processingFailureReason || videoStatus.rejectionReason || null;
    const isProcessingFailed =
      videoStatus.processingStatus === "failed" ||
      videoStatus.processingStatus === "terminated" ||
      videoStatus.uploadStatus === "failed" ||
      videoStatus.uploadStatus === "rejected";
    const isProcessingSucceeded =
      videoStatus.processingStatus === "succeeded" &&
      videoStatus.uploadStatus !== "rejected" &&
      videoStatus.uploadStatus !== "failed";

    const nextStatus = isProcessingFailed
      ? "failed"
      : isProcessingSucceeded
      ? "published"
      : "publishing";

    await supabaseAdmin
      .from("posts")
      .update({
        status: nextStatus,
        published_once: !isProcessingFailed,
        posted_at: isProcessingSucceeded ? nowIso : null,
        published_at: isProcessingSucceeded ? nowIso : null,
        provider_post_id: uploadResult.videoId,
        platform_post_id: uploadResult.videoId,
        youtube_video_id: uploadResult.videoId,
        yt_upload_status: videoStatus.uploadStatus,
        yt_processing_status: videoStatus.processingStatus,
        yt_failure_reason: failureReason,
        yt_last_checked_at: nowIso,
        error_message: isProcessingFailed ? failureReason || "YouTube processing failed" : null,
      })
      .eq("id", post.id)
      .eq("user_id", user.id)
      .eq("status", "publishing");

    return NextResponse.json({
      success: true,
      videoId: uploadResult.videoId,
      processingStatus: videoStatus.processingStatus,
      uploadStatus: videoStatus.uploadStatus,
    });
  } catch (error: any) {
    console.error("YouTube post error:", error);
    if (claim) {
      await supabaseAdmin
        .from("posts")
        .update({ status: "failed", error_message: error.message || "Failed to post to YouTube" })
        .eq("id", claim.postId)
        .eq("user_id", claim.userId)
        .eq("status", "publishing")
        .eq("published_once", false);
    }
    return NextResponse.json(
      { error: error.message || "Failed to post to YouTube" },
      { status: 500 }
    );
  }
}
