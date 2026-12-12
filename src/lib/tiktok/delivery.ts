import supabaseAdmin from "@/lib/supabaseAdmin";
import { getTikTokCredential } from "./account.ts";
import { initializeTikTokDirectPost, initializeTikTokInboxUpload, logTikTokError, queryTikTokCreatorInfo, TikTokProviderError } from "./client.ts";
import { tikTokDirectPostEnabled, tikTokPublicPostingAllowed, tikTokUploadEnabled } from "./config.ts";
import { assertTikTokVideoDuration, inspectTrustedTikTokVideo, transferTikTokVideo } from "./media.ts";
import { directPostInfo, type TikTokSettings, validateTikTokDirectSettings } from "./validation.ts";
import { savePublishingAttempt } from "@/lib/publishing-attempt";
import { tiktokDeadline, tiktokSignal } from "./deadline.ts";

type TikTokPost = { id: string; user_id: string; platform_account_id: string | null; media_url: string | null; content: string | null; publishing_mode?: string | null; publishing_consent_at?: string | null; tiktok_settings?: TikTokSettings | null };

export async function deliverTikTokPost(post: TikTokPost, parent?: AbortSignal) {
  const deadline = tiktokDeadline(undefined, parent);
  let submissionStarted = false;
  let accepted: Record<string, unknown> | undefined;
  try {
    const mode = post.publishing_mode || post.tiktok_settings?.mode;
    if (mode !== "direct" && mode !== "inbox") throw new Error("Choose Direct Post or Send to TikTok.");
    if (mode === "direct" ? !tikTokDirectPostEnabled() : !tikTokUploadEnabled()) throw new Error(mode === "direct" ? "TikTok Direct Post is disabled." : "Send to TikTok is disabled.");
    if (!post.platform_account_id || !post.media_url) throw new Error("TikTok destination and video are required.");
    if (!post.publishing_consent_at || post.tiktok_settings?.consent !== true) throw new Error("TikTok publishing consent is required.");
    const { data: account } = await supabaseAdmin.from("platform_accounts").select("id").eq("user_id", post.user_id).eq("platform", "tiktok").eq("platform_account_id", post.platform_account_id).eq("connection_status", "connected").abortSignal(tiktokSignal(8_000, deadline.work)).maybeSingle();
    if (!account) throw new Error("TikTok destination is unavailable.");
    const credential = await getTikTokCredential(post.user_id, account.id, deadline.work);
    const requiredScope = mode === "direct" ? "video.publish" : "video.upload";
    if (!credential.scopes.includes(requiredScope)) throw new TikTokProviderError("Required TikTok scope is missing.", { code: "scope_not_authorized", status: 403, operation: "preflight" });
    return await inspectTrustedTikTokVideo(post.media_url, post.user_id, async (media) => {
      const source_info = { source: "FILE_UPLOAD", video_size: media.videoSize, chunk_size: media.chunkSize, total_chunk_count: media.totalChunkCount };
      const verifyConnection = async () => {
        const latest = await getTikTokCredential(post.user_id, account.id, deadline.work).catch(() => null);
        if (latest?.accessToken !== credential.accessToken || !latest.scopes.includes(requiredScope)) {
          throw new TikTokProviderError("TikTok connection changed.", { status: 401 });
        }
      };
      let result: { data: { publish_id: string; upload_url?: string } };
      let creatorReceipt: unknown = null;
      if (mode === "direct") {
        const settings = { ...(post.tiktok_settings || {}), mode } as TikTokSettings;
        const creator = (await queryTikTokCreatorInfo(credential.accessToken, tiktokSignal(12_000, deadline.work))).data;
        validateTikTokDirectSettings(settings, creator, tikTokPublicPostingAllowed());
        assertTikTokVideoDuration(media, creator.max_video_post_duration_sec ?? NaN);
        const postInfo = { ...directPostInfo(settings), title: (post.content || "").slice(0, 2200) };
        await verifyConnection();
        deadline.assertCanSubmit();
        submissionStarted = true;
        result = await initializeTikTokDirectPost(credential.accessToken, { post_info: postInfo, source_info }, deadline.signal(15_000, 24_000, false));
        creatorReceipt = creator;
      } else {
        if (!post.tiktok_settings?.consent) throw new Error("Explicit consent is required before sending the video to TikTok.");
        await verifyConnection();
        deadline.assertCanSubmit();
        submissionStarted = true;
        result = await initializeTikTokInboxUpload(credential.accessToken, { source_info }, deadline.signal(15_000, 24_000, false));
      }
      if (!result.data?.publish_id) throw new TikTokProviderError("TikTok returned an incomplete acceptance receipt", { ambiguous: true });
      const acceptedAt = new Date().toISOString();
      accepted = { provider_post_id: result.data.publish_id, platform_post_id: result.data.publish_id, provider_status: "uploading", published_once: true, provider_receipt: { tiktok: { publish_id: result.data.publish_id, mode, privacy_level: post.tiktok_settings?.privacyLevel || null, accepted_at: acceptedAt, creator: creatorReceipt, transfer: "FILE_UPLOAD" } }, error_message: null };
      const attempt = { ...post, platform: "tiktok", platform_account_id: post.platform_account_id };
      await savePublishingAttempt(attempt, accepted, undefined, deadline.signal(8_000, 12_000, false));
      if (!result.data.upload_url) throw new Error("TikTok accepted the request but the transfer could not start.");
      await transferTikTokVideo({ uploadUrl: result.data.upload_url, ...media }, deadline.signal(75_000, 12_000, false));
      const providerStatus = "processing";
      await supabaseAdmin.from("posts").update({ provider_status: providerStatus, error_message: null, updated_at: new Date().toISOString() }).eq("id", post.id).eq("user_id", post.user_id).eq("provider_post_id", result.data.publish_id).eq("status", "publishing").eq("provider_status", "uploading").abortSignal(deadline.signal(5_000, 6_000, false));
      return { publishId: result.data.publish_id, mode, providerStatus };
    }, deadline.work);
  } catch (error) {
    const safe = logTikTokError(error, "delivery", { post_id: post.id, mode: post.publishing_mode || post.tiktok_settings?.mode || null });
    const uncertain = Boolean(accepted) || (submissionStarted && safe.ambiguous);
    const message = uncertain ? "TikTok delivery is unconfirmed. Check status before trying again." : safe.message;
    if (accepted && post.platform_account_id) {
      await savePublishingAttempt({ ...post, platform: "tiktok", platform_account_id: post.platform_account_id }, accepted, undefined, deadline.signal(6_000, 5_000, false)).catch(() => {});
    }
    await supabaseAdmin.from("posts").update({ status: uncertain ? "publishing" : "failed", provider_status: uncertain ? "outcome_unknown" : !submissionStarted ? "tiktok_pre_submit_failed" : safe.reconnect_required ? "reconnect_required" : "failed", error_message: message, updated_at: new Date().toISOString() }).eq("id", post.id).eq("user_id", post.user_id).eq("platform", "tiktok").eq("status", "publishing").eq("provider_status", "uploading").abortSignal(deadline.signal(5_000, 0, false));
    throw Object.assign(new Error(message), { status: uncertain ? 409 : safe.rate_limited ? 429 : safe.reconnect_required ? 409 : 400, accepted: Boolean(accepted), uncertain });
  }
}
