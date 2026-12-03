import { limitApi } from "@/lib/api-limits";
import { NextRequest, NextResponse } from "next/server";
import supabaseAdmin from "@/lib/supabaseAdmin";
import { PLATFORMS } from "@/lib/platforms";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { refreshYouTubeAccessToken, YouTubeRefreshError } from "@/lib/youtube/client";
import { YouTubeUploadRejected, YouTubeUploadUncertain, uploadYouTubeVideo } from "@/lib/youtube/upload";

/**
 * POST: Publish a YouTube video
 * Accepts { postId } and publishes server-side
 */
import { youtubeVideoId } from "@/lib/youtube/post-state";
import { publishingUnavailable } from "@/lib/publishing-policy";
import { getProviderCredential, updateOwnedYouTubeCredential } from "@/lib/provider-credentials";
import { canRetryPublication } from "@/lib/publication-status";
import { publishingFailure, savePublishingAttempt } from "@/lib/publishing-attempt";
import { ownedMediaUrl } from "@/lib/owned-media";

export async function POST(req: NextRequest) {
  const unavailable = publishingUnavailable();
  if (unavailable) return unavailable;
  let accepted: Record<string, unknown> | undefined;
  let claim: Parameters<typeof savePublishingAttempt>[0] | undefined;
  try {
    const supabase = await createSupabaseServerClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
  const limited = limitApi("youtube/post", user.id, 12);
  if (limited) return limited;

    const body = await req.json();
    const postId = typeof body?.postId === "string" ? body.postId : null;

    if (!postId) {
      return NextResponse.json({ error: "postId is required" }, { status: 400 });
    }

    const { data: post, error: postError } = await supabaseAdmin
      .from("posts")
      .select(
        "id, user_id, platform, platform_account_id, media_url, media_items, title, description, visibility, status, published_once, provider_post_id, youtube_video_id, platform_post_id, provider_status,updated_at"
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

    if (post.published_once || youtubeVideoId(post)) {
      return NextResponse.json({ success: true, videoId: youtubeVideoId(post), status: post.status });
    }

    if (post.status === "failed" && !canRetryPublication(post)) return NextResponse.json({ error: "Review the previous YouTube upload in History." }, { status: 409 });

    if (!ownedMediaUrl(post.media_url, user.id)) {
      return NextResponse.json({ error: "Choose a video uploaded to your Postinet account." }, { status: 400 });
    }

    if (!post.title) {
      return NextResponse.json({ error: "Title is required" }, { status: 400 });
    }

    const { data: account, error: accountError } = await supabaseAdmin
      .from("platform_accounts")
      .select("id, platform_account_id")
      .eq("user_id", user.id)
      .eq("platform", PLATFORMS.YOUTUBE)
      .eq("platform_account_id", post.platform_account_id)
      .maybeSingle();

    if (accountError || !account) {
      return NextResponse.json({ error: "YouTube account not connected" }, { status: 400 });
    }
    const credential = await getProviderCredential({ userId: user.id, platform: "youtube", destinationId: account.platform_account_id });
    if (!credential.refreshToken) return NextResponse.json({ error: "YouTube account not connected" }, { status: 400 });

    const claimQuery = supabaseAdmin
      .from("posts")
      .update({ status: "publishing", provider_status: "preparing", error_message: null, updated_at: new Date().toISOString() })
      .eq("id", postId)
      .eq("user_id", user.id)
      .eq("platform", PLATFORMS.YOUTUBE)
      .eq("platform_account_id", post.platform_account_id)
      .eq("published_once", false)
      .is("provider_post_id", null).is("youtube_video_id", null).is("platform_post_id", null)
      .in("status", ["draft", "failed"]);
    const { data: claimed, error: claimError } = await (post.updated_at
      ? claimQuery.eq("updated_at", post.updated_at) : claimQuery.is("updated_at", null))
      .select("id")
      .maybeSingle();
    if (claimError || !claimed) {
      return NextResponse.json({ error: "Post is unavailable for publishing" }, { status: 409 });
    }
    claim = { id: postId, user_id: user.id, platform: PLATFORMS.YOUTUBE, platform_account_id: account.platform_account_id };

    const { accessToken, expiresIn, refreshToken } = await refreshYouTubeAccessToken(credential.refreshToken);
    const tokenExpiresAt = new Date(Date.now() + expiresIn * 1000).toISOString();

    await updateOwnedYouTubeCredential(user.id, credential, {
      access_token: accessToken, token_expires_at: tokenExpiresAt,
      ...(refreshToken ? { refresh_token: refreshToken } : {}),
    });

    await savePublishingAttempt(claim, { provider_status: "submitting" });
    const uploadResult = await uploadYouTubeVideo({
      accessToken,
      title: post.title,
      description: post.description || "",
      visibility: (post.visibility || "private") as "public" | "unlisted" | "private",
      mediaUrl: post.media_url,
    });
    accepted = {
      status: "publishing",
      provider_status: "processing",
      published_once: true,
      provider_post_id: uploadResult.videoId,
      platform_post_id: uploadResult.videoId,
      youtube_video_id: uploadResult.videoId,
      yt_upload_status: "uploaded",
      yt_last_checked_at: null,
    };
    await savePublishingAttempt(claim, accepted);
    return NextResponse.json({ success: true, videoId: uploadResult.videoId, uploadStatus: "uploaded" });
  } catch (error) {
    const uncertain = Boolean(accepted) || error instanceof YouTubeUploadUncertain;
    const known = error instanceof YouTubeRefreshError || error instanceof YouTubeUploadRejected;
    const reconnect = error instanceof YouTubeRefreshError && error.reconnectRequired || error instanceof YouTubeUploadRejected && error.httpStatus === 401;
    const failure = publishingFailure(uncertain, known ? error.message : "YouTube could not upload this video. Check the connection and video before retrying.",
      reconnect ? "reconnect_required" : undefined);
    if (claim) await savePublishingAttempt(claim, accepted ?? failure).catch(() => {});
    return NextResponse.json(
      { error: failure.error_message },
      { status: uncertain || reconnect ? 409 : error instanceof YouTubeUploadRejected && error.httpStatus === 429 ? 429 : 502 }
    );
  }
}
