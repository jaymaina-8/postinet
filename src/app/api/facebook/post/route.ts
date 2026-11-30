import { NextRequest, NextResponse } from "next/server";
import supabaseAdmin from "@/lib/supabaseAdmin";
import { PLATFORMS } from "@/lib/platforms";
import { FacebookProviderError, postToFacebook } from "@/lib/facebook/postToFacebook";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { publishingUnavailable } from "@/lib/publishing-policy";
import { getProviderCredential } from "@/lib/provider-credentials";

export async function POST(req: NextRequest) {
  const unavailable = publishingUnavailable();
  if (unavailable) return unavailable;
  let claimedPostId: string | null = null;
  let ownerId: string | null = null;
  try {
    const supabase = await createSupabaseServerClient();
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    ownerId = user.id;
    const body = await req.json();
    const postId = typeof body?.postId === "string" ? body.postId : null;
    if (!postId) return NextResponse.json({ error: "postId is required" }, { status: 400 });

    const { data: post } = await supabaseAdmin.from("posts")
      .select("id,user_id,platform,platform_account_id,content,media_url,status,published_once,provider_post_id")
      .eq("id", postId).eq("user_id", user.id).maybeSingle();
    if (!post) return NextResponse.json({ error: "Post not found" }, { status: 404 });
    if (post.platform !== PLATFORMS.FACEBOOK || !post.platform_account_id) {
      return NextResponse.json({ error: "Facebook Page destination is required" }, { status: 400 });
    }
    if (post.published_once) return NextResponse.json({ success: true, postId: post.provider_post_id });

    const { data: claimed } = await supabaseAdmin.from("posts")
      .update({ status: "publishing", updated_at: new Date().toISOString() })
      .eq("id", post.id).eq("user_id", user.id).eq("platform_account_id", post.platform_account_id)
      .eq("published_once", false).in("status", ["draft", "failed"])
      .select("id").maybeSingle();
    if (!claimed) return NextResponse.json({ error: "Post is unavailable for publishing" }, { status: 409 });
    claimedPostId = post.id;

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
    const now = new Date().toISOString();
    const { error: updateError } = await supabaseAdmin.from("posts").update({
      status: "published", published_once: true, posted_at: now, published_at: now,
      platform_post_id: receipt.id, provider_post_id: receipt.id, error_message: null, updated_at: now,
    }).eq("id", post.id).eq("user_id", user.id).eq("status", "publishing");
    if (updateError) throw updateError;
    return NextResponse.json({ success: true, postId: receipt.id, pageId: connection.facebook_page_id, pageName: connection.facebook_page_name });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Failed to post to Facebook";
    console.error("Facebook post error:", message);
    if (claimedPostId && ownerId) {
      const ambiguous = error instanceof FacebookProviderError && error.ambiguous;
      await supabaseAdmin.from("posts").update({ status: ambiguous ? "publishing" : "failed", error_message: message, updated_at: new Date().toISOString() })
        .eq("id", claimedPostId).eq("user_id", ownerId).eq("status", "publishing").eq("published_once", false);
    }
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
