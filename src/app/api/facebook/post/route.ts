import { limitApi } from "@/lib/api-limits";
import { NextRequest, NextResponse } from "next/server";
import supabaseAdmin from "@/lib/supabaseAdmin";
import { PLATFORMS } from "@/lib/platforms";
import { FacebookProviderError, facebookPublicationReceipt, postToFacebook } from "@/lib/facebook/postToFacebook";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { publishingUnavailable } from "@/lib/publishing-policy";
import { getProviderCredential } from "@/lib/provider-credentials";
import { canRetryPublication } from "@/lib/publication-status";
import { publishingFailure, savePublishingAttempt } from "@/lib/publishing-attempt";
import { ownedMediaUrl } from "@/lib/owned-media";

export async function POST(req: NextRequest) {
  const unavailable = publishingUnavailable();
  if (unavailable) return unavailable;
  let attempt: { id: string; user_id: string; platform: string; platform_account_id: string } | undefined;
  let accepted: ReturnType<typeof facebookPublicationReceipt> | undefined;
  try {
    const supabase = await createSupabaseServerClient();
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const limited = limitApi("facebook/post", user.id, 12);
  if (limited) return limited;
    const body = await req.json();
    const postId = typeof body?.postId === "string" ? body.postId : null;
    if (!postId) return NextResponse.json({ error: "postId is required" }, { status: 400 });

    const { data: post } = await supabaseAdmin.from("posts")
      .select("id,user_id,platform,platform_account_id,content,media_url,status,published_once,provider_post_id,platform_post_id,provider_status,youtube_video_id,updated_at")
      .eq("id", postId).eq("user_id", user.id).maybeSingle();
    if (!post) return NextResponse.json({ error: "Post not found" }, { status: 404 });
    if (post.platform !== PLATFORMS.FACEBOOK || !post.platform_account_id) {
      return NextResponse.json({ error: "Facebook Page destination is required" }, { status: 400 });
    }
    if (post.published_once || post.provider_post_id || post.platform_post_id) {
      return NextResponse.json({ success: true, postId: post.provider_post_id || post.platform_post_id, status: post.status });
    }

    if (post.status === "failed" && !canRetryPublication(post)) return NextResponse.json({ error: "Review the previous Facebook publication in History." }, { status: 409 });
    if (post.media_url && !ownedMediaUrl(post.media_url, user.id)) return NextResponse.json({ error: "Choose media uploaded to your Postinet account." }, { status: 400 });

    const claim = supabaseAdmin.from("posts")
      .update({ status: "publishing", provider_status: "submitting", error_message: null, updated_at: new Date().toISOString() })
      .eq("id", post.id).eq("user_id", user.id).eq("platform_account_id", post.platform_account_id)
      .eq("platform", PLATFORMS.FACEBOOK).is("provider_post_id", null).is("platform_post_id", null)
      .eq("published_once", false).in("status", ["draft", "failed"]);
    const { data: claimed } = await (post.updated_at ? claim.eq("updated_at", post.updated_at) : claim.is("updated_at", null))
      .select("id").maybeSingle();
    if (!claimed) return NextResponse.json({ error: "Post is unavailable for publishing" }, { status: 409 });
    attempt = { id: post.id, user_id: user.id, platform: PLATFORMS.FACEBOOK, platform_account_id: post.platform_account_id };

    const { data: connection } = await supabaseAdmin.from("connected_accounts")
      .select("facebook_page_id,facebook_page_name")
      .eq("user_id", user.id).eq("platform", PLATFORMS.FACEBOOK)
      .eq("facebook_page_id", post.platform_account_id).maybeSingle();
    if (!connection) throw new Error("Facebook Page is not connected");
    const credential = await getProviderCredential({ userId: user.id, platform: "facebook", destinationId: post.platform_account_id });
    if (credential.expiresAt && new Date(credential.expiresAt).getTime() < Date.now()) throw new Error("Facebook access token has expired. Please reconnect.");

    const receipt = await postToFacebook({
      pageId: connection.facebook_page_id,
      pageAccessToken: credential.accessToken,
      message: post.content || "",
      imageUrl: post.media_url || undefined,
    });
    const saved = facebookPublicationReceipt(receipt, post.media_url);
    accepted = saved;
    await savePublishingAttempt(attempt, saved);
    return NextResponse.json({ success: true, postId: saved.provider_post_id, status: saved.status, pageId: connection.facebook_page_id, pageName: connection.facebook_page_name });
  } catch (error) {
    const message = error instanceof FacebookProviderError ? error.message : "Could not publish to Facebook. Check the connection and try again.";
    const uncertain = Boolean(accepted) || (error instanceof FacebookProviderError && error.ambiguous);
    const failure = publishingFailure(uncertain, message);
    if (attempt) await savePublishingAttempt(attempt, accepted ?? failure).catch(() => {});
    return NextResponse.json({ error: failure.error_message }, { status: uncertain ? 409 : 500 });
  }
}
