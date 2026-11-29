import supabaseAdmin from "@/lib/supabaseAdmin";
import { getTikTokCredential } from "./account.ts";
import { initializeTikTokDirectPost, initializeTikTokInboxUpload, queryTikTokCreatorInfo, sanitizeTikTokError, TikTokProviderError } from "./client.ts";
import { tikTokDirectPostEnabled, tikTokPublicPostingAllowed, tikTokUploadEnabled } from "./config.ts";
import { inspectTrustedTikTokVideo, transferTikTokVideo } from "./media.ts";
import { directPostInfo, TikTokSettings, validateTikTokDirectSettings } from "./validation.ts";

type TikTokPost = { id: string; user_id: string; platform_account_id: string | null; media_url: string | null; content: string | null; publishing_mode?: string | null; publishing_consent_at?: string | null; tiktok_settings?: TikTokSettings | null };

export async function deliverTikTokPost(post: TikTokPost) {
  let accepted = false;
  try {
  const mode = post.publishing_mode || post.tiktok_settings?.mode;
  if (mode !== "direct" && mode !== "inbox") throw new Error("Choose Direct Post or Send to TikTok.");
  if (mode === "direct" ? !tikTokDirectPostEnabled() : !tikTokUploadEnabled()) throw new Error(mode === "direct" ? "TikTok Direct Post is disabled." : "Send to TikTok is disabled.");
  if (!post.platform_account_id || !post.media_url) throw new Error("TikTok destination and video are required.");
  if (!post.publishing_consent_at || post.tiktok_settings?.consent !== true) throw new Error("TikTok publishing consent is required.");
  const { data: account } = await supabaseAdmin.from("platform_accounts").select("id").eq("user_id", post.user_id).eq("platform", "tiktok").eq("platform_account_id", post.platform_account_id).eq("connection_status", "connected").maybeSingle();
  if (!account) throw new Error("TikTok destination is unavailable.");
  const credential = await getTikTokCredential(post.user_id, account.id);
  const requiredScope = mode === "direct" ? "video.publish" : "video.upload";
  if (!credential.scopes.includes(requiredScope)) throw new Error(`Reconnect TikTok and grant ${requiredScope}.`);
  const media = await inspectTrustedTikTokVideo(post.media_url, post.user_id);
  const source_info = { source: "FILE_UPLOAD", video_size: media.videoSize, chunk_size: media.chunkSize, total_chunk_count: media.totalChunkCount };
    let result: { data: { publish_id: string; upload_url?: string } };
    let creatorReceipt: unknown = null;
    if (mode === "direct") {
      const settings = { ...(post.tiktok_settings || {}), mode } as TikTokSettings;
      const creator = (await queryTikTokCreatorInfo(credential.accessToken)).data;
      validateTikTokDirectSettings(settings, creator, tikTokPublicPostingAllowed());
      if (media.videoSize && creator.max_video_post_duration_sec <= 0) throw new Error("This creator is not eligible to post videos.");
      const postInfo = { ...directPostInfo(settings), title: (post.content || "").slice(0, 2200) };
      result = await initializeTikTokDirectPost(credential.accessToken, { post_info: postInfo, source_info }); creatorReceipt = creator;
    } else {
      if (!post.tiktok_settings?.consent) throw new Error("Explicit consent is required before sending the video to TikTok.");
      result = await initializeTikTokInboxUpload(credential.accessToken, { source_info });
    }
    if (!result.data?.publish_id) throw new TikTokProviderError("TikTok returned an incomplete acceptance receipt", { ambiguous: true });
    accepted = true;
    const acceptedAt = new Date().toISOString();
    const { data: saved, error: receiptError } = await supabaseAdmin.from("posts").update({ provider_post_id: result.data.publish_id, platform_post_id: result.data.publish_id, provider_status: "uploading", published_once: true, provider_receipt: { tiktok: { publish_id: result.data.publish_id, mode, accepted_at: acceptedAt, creator: creatorReceipt, transfer: "FILE_UPLOAD" } }, error_message: null, updated_at: acceptedAt }).eq("id", post.id).eq("user_id", post.user_id).eq("status", "publishing").is("provider_post_id", null).select("id").maybeSingle();
    if (receiptError || !saved || !result.data.upload_url) throw new Error("TikTok accepted the request but the transfer could not start.");
    await transferTikTokVideo({ uploadUrl: result.data.upload_url, mediaUrl: post.media_url, userId: post.user_id, ...media });
    const providerStatus = "processing";
    await supabaseAdmin.from("posts").update({ provider_status: providerStatus, error_message: null, updated_at: new Date().toISOString() }).eq("id", post.id).eq("user_id", post.user_id).eq("provider_post_id", result.data.publish_id).eq("status", "publishing").eq("provider_status", "uploading");
    return { publishId: result.data.publish_id, mode, providerStatus };
  } catch (error) {
    const safe = sanitizeTikTokError(error);
    const uncertain = accepted || safe.ambiguous;
    const message = uncertain ? "TikTok delivery is unconfirmed. Check status before trying again." : safe.message;
    await supabaseAdmin.from("posts").update({ status: uncertain ? "publishing" : "failed", provider_status: uncertain ? "outcome_unknown" : safe.reconnect_required ? "reconnect_required" : "failed", error_message: message, updated_at: new Date().toISOString() }).eq("id", post.id).eq("user_id", post.user_id).eq("status", "publishing").eq("provider_status", "uploading");
    throw Object.assign(new Error(message), { status: uncertain ? 409 : safe.rate_limited ? 429 : safe.reconnect_required ? 409 : 400, accepted });
  }
}
