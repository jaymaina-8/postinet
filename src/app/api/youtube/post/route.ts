import { NextRequest, NextResponse } from "next/server";
import supabaseAdmin from "@/lib/supabaseAdmin";
import { PLATFORMS } from "@/lib/platforms";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { refreshYouTubeAccessToken } from "@/lib/youtube/client";
import { YouTubeUploadUncertain, uploadYouTubeVideo } from "@/lib/youtube/upload";

/**
 * POST: Publish a YouTube video
 * Accepts { postId } and publishes server-side
 */
import { youtubeVideoId } from "@/lib/youtube/post-state";
import { publishingUnavailable } from "@/lib/publishing-policy";
import { getProviderCredential, rotateProviderCredential } from "@/lib/provider-credentials";

export async function POST(req: NextRequest) {
  const unavailable = publishingUnavailable();
  if (unavailable) return unavailable;
  let accepted = false;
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
        "id, user_id, platform, platform_account_id, media_url, media_items, title, description, visibility, status, published_once, provider_post_id, youtube_video_id, platform_post_id"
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
      return NextResponse.json({ success: true, videoId: youtubeVideoId(post) });
    }

    if (!post.media_url) {
      return NextResponse.json({ error: "Video file is required" }, { status: 400 });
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

    const { data: claimed, error: claimError } = await supabaseAdmin
      .from("posts")
      .update({ status: "publishing" })
      .eq("id", postId)
      .eq("user_id", user.id)
      .eq("platform", PLATFORMS.YOUTUBE)
      .eq("platform_account_id", post.platform_account_id)
      .eq("published_once", false)
      .is("provider_post_id", null).is("youtube_video_id", null).is("platform_post_id", null)
      .in("status", ["draft", "failed"])
      .select("id")
      .maybeSingle();
    if (claimError || !claimed) {
      return NextResponse.json({ error: "Post is unavailable for publishing" }, { status: 409 });
    }
    claim = { postId, userId: user.id };

    const { accessToken, expiresIn } = await refreshYouTubeAccessToken(credential.refreshToken);
    const tokenExpiresAt = new Date(Date.now() + expiresIn * 1000).toISOString();

    await supabaseAdmin
      .from("platform_accounts")
      .update({ access_token: accessToken, token_expires_at: tokenExpiresAt })
      .eq("id", account.id)
      .eq("user_id", user.id);
    await rotateProviderCredential({
      userId: user.id, platform: "youtube", accountKind: "platform_account", accountRecordId: account.id,
      accessToken, refreshToken: credential.refreshToken, tokenType: "Bearer", expiresAt: tokenExpiresAt,
    });

    const uploadResult = await uploadYouTubeVideo({
      accessToken,
      title: post.title,
      description: post.description || "",
      visibility: (post.visibility || "private") as "public" | "unlisted" | "private",
      mediaUrl: post.media_url,
    });
    accepted = true;
    const acceptedAt = new Date().toISOString();
    const { error: acceptanceError } = await supabaseAdmin.from("posts").update({
      status: "publishing",
      published_once: true,
      provider_post_id: uploadResult.videoId,
      platform_post_id: uploadResult.videoId,
      youtube_video_id: uploadResult.videoId,
      yt_upload_status: "uploaded",
      yt_last_checked_at: null,
      updated_at: acceptedAt,
    }).eq("id", post.id).eq("user_id", user.id).eq("status", "publishing");
    if (acceptanceError) throw new Error("YouTube accepted the upload but the receipt could not be saved.");
    return NextResponse.json({ success: true, videoId: uploadResult.videoId, uploadStatus: "uploaded" });
  } catch (error: any) {
    console.error("YouTube post error:", error);
    if (claim) {
      await supabaseAdmin
        .from("posts")
        .update({ status: accepted || error instanceof YouTubeUploadUncertain ? "publishing" : "failed", error_message: error.message || "Failed to post to YouTube" })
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
