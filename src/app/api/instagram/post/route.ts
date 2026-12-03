import { limitApi } from "@/lib/api-limits";
import { NextRequest, NextResponse } from "next/server";
import supabaseAdmin from "@/lib/supabaseAdmin";
import { InstagramProviderError } from "@/lib/instagram/client";
import { instagramFailureMessage, InstagramPublicationUncertain, instagramPublicationReceipt, publishInstagramPost } from "@/lib/instagram/publish";
import { publishingUnavailable } from "@/lib/publishing-policy";
import { canRetryPublication } from "@/lib/publication-status";
import { publishingFailure, savePublishingAttempt } from "@/lib/publishing-attempt";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { getProviderCredential } from "@/lib/provider-credentials";
import { ownedMediaUrl } from "@/lib/owned-media";

export async function POST(request: NextRequest) {
  const unavailable = publishingUnavailable();
  if (unavailable) return unavailable;
  const supabase = await createSupabaseServerClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const limited = limitApi("instagram/post", user.id, 12);
  if (limited) return limited;

  const body = await request.json().catch(() => null);
  if (typeof body?.postId !== "string") {
    return NextResponse.json({ error: "postId is required" }, { status: 400 });
  }
  const { data: post } = await supabaseAdmin.from("posts")
    .select("id,user_id,platform,platform_account_id,content,media_items,media_url,media_type,published_once,status,provider_post_id,platform_post_id,provider_status,youtube_video_id,updated_at")
    .eq("id", body.postId).eq("user_id", user.id).eq("platform", "instagram").maybeSingle();
  if (!post?.platform_account_id) return NextResponse.json({ error: "Instagram post not found" }, { status: 404 });
  if (post.published_once || post.provider_post_id || post.platform_post_id) {
    return NextResponse.json({ providerMediaId: post.provider_post_id || post.platform_post_id, status: post.status });
  }
  if (post.status === "failed" && !canRetryPublication(post)) return NextResponse.json({ error: "Review the previous Instagram publication in History." }, { status: 409 });
  const media = Array.isArray(post.media_items) && post.media_items.length ? post.media_items :
    post.media_url ? [{ url: post.media_url, type: post.media_type === "video" ? "video" : "image" }] : [];
  if (media.some((item) => !ownedMediaUrl(item?.url, user.id))) return NextResponse.json({ error: "Choose media uploaded to your Postinet account." }, { status: 400 });

  const claim = supabaseAdmin.from("posts").update({
    status: "publishing", provider_status: "creating_container", provider_container_id: null, error_message: null, updated_at: new Date().toISOString(),
  }).eq("id", post.id).eq("user_id", user.id).eq("platform", "instagram")
    .eq("platform_account_id", post.platform_account_id).eq("published_once", false)
    .is("provider_post_id", null).is("platform_post_id", null).in("status", ["draft", "failed"]);
  const { data: claimed } = await (post.updated_at ? claim.eq("updated_at", post.updated_at) : claim.is("updated_at", null))
    .select("id").maybeSingle();
  if (!claimed) return NextResponse.json({ error: "Post is unavailable for publishing. Check History." }, { status: 409 });

  const attempt = { ...post, platform_account_id: post.platform_account_id };
  let receipt: Awaited<ReturnType<typeof publishInstagramPost>> | undefined;
  let connectionChanged = false;
  try {
    let credential;
    try {
      credential = await getProviderCredential({ userId: user.id, platform: "instagram", destinationId: attempt.platform_account_id });
      if (credential.expiresAt && Date.parse(credential.expiresAt) <= Date.now()) throw new Error();
    } catch {
      const failure = publishingFailure(false, "Reconnect Instagram before retrying.", "reconnect_required");
      await savePublishingAttempt(attempt, failure);
      return NextResponse.json({ error: failure.error_message }, { status: 409 });
    }
    receipt = await publishInstagramPost({
      accountId: attempt.platform_account_id,
      accessToken: credential.accessToken,
      caption: post.content || "",
      media,
      beforePublish: async (containerId) => {
        const latest = await getProviderCredential({ userId: user.id, platform: "instagram", destinationId: attempt.platform_account_id }).catch(() => null);
        if (latest?.accessToken !== credential.accessToken || latest.updatedAt !== credential.updatedAt) {
          connectionChanged = true;
          throw new Error("Instagram connection changed.");
        }
        await savePublishingAttempt(attempt, { provider_container_id: containerId, provider_status: "submitting" });
      },
    });
    await savePublishingAttempt(attempt, instagramPublicationReceipt(receipt));
    return NextResponse.json({ ...receipt, status: "published" });
  } catch (error) {
    const providerError = error instanceof InstagramProviderError ? error : null;
    const uncertain = Boolean(receipt) || error instanceof InstagramPublicationUncertain;
    const failure = publishingFailure(uncertain, connectionChanged ? "Reconnect Instagram before retrying." : instagramFailureMessage(error),
      connectionChanged || providerError?.code === 190 ? "reconnect_required" : undefined);
    await savePublishingAttempt(attempt, receipt ? instagramPublicationReceipt(receipt) : failure).catch(() => {});
    return NextResponse.json({ error: failure.error_message }, { status: uncertain ? 409 : providerError?.rateLimited ? 429 : 502 });
  }
}
