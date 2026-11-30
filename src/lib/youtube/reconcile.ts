import db from "@/lib/supabaseAdmin";
import { fetchYouTubeVideoStatus, refreshYouTubeAccessToken } from "./client";
import { setYouTubeThumbnail } from "./upload";
import { selectedThumbnail, youtubeOutcome, youtubeVideoId } from "./post-state";
import { publishingAllowed } from "@/lib/publishing-policy";
import { getProviderCredential, rotateProviderCredential } from "../provider-credentials.ts";

export const reconciliationFields = "id,user_id,platform,platform_account_id,status,updated_at,yt_last_checked_at,youtube_video_id,provider_post_id,platform_post_id,provider_receipt,media_items,published_at,posted_at,yt_upload_type";

export async function reconcileYouTube(post: any, options: { retry?: boolean; replacement?: string | null; manual?: boolean } = {}) {
  const id = youtubeVideoId(post);
  if (!id || post.platform !== "youtube" || !["publishing", "published", "failed"].includes(post.status)) {
    throw new Error("No accepted YouTube upload to reconcile.");
  }
  const previous = post.provider_receipt?.youtube ?? {};
  const now = new Date().toISOString();
  // A short lease also covers crashed requests. All later writes require the same lease.
  if (previous.lease && Date.now() - Date.parse(previous.lease) < 90_000) throw new Error("Another status check is running. Try again shortly.");
  if (!options.manual && post.yt_last_checked_at && Date.now() - Date.parse(post.yt_last_checked_at) < 60_000) return;
  const receipt = { ...post.provider_receipt, youtube: { ...previous, lease: now } };
  let claim = db.from("posts").update({ provider_receipt: receipt, updated_at: now, yt_last_checked_at: now })
    .eq("id", post.id).eq("user_id", post.user_id).eq("platform", "youtube").eq("status", post.status);
  claim = post.updated_at ? claim.eq("updated_at", post.updated_at) : claim.is("updated_at", null);
  const { data: claimed, error: claimError } = await claim.select("id").maybeSingle();
  if (claimError) throw new Error("Could not claim YouTube status check.");
  if (!claimed) throw new Error("Post changed. Refresh and try again.");
  const state = receipt.youtube;
  async function save(values: Record<string, unknown> = {}) {
    const { data, error } = await db.from("posts").update({ ...values, provider_receipt: receipt })
      .eq("id", post.id).eq("user_id", post.user_id).eq("platform", "youtube")
      .eq("provider_receipt->youtube->>lease", now).select("id").maybeSingle();
    if (error || !data) throw new Error("Could not save YouTube reconciliation results.");
  }
  try {
    const { data: account, error } = await db.from("platform_accounts")
      .select("id,platform_account_id,token_expires_at")
      .eq("user_id", post.user_id).eq("platform", "youtube")
      .eq("platform_account_id", post.platform_account_id).maybeSingle();
    if (error || !account) throw new Error("Reconnect the destination YouTube channel.");
    const credential = await getProviderCredential({ userId: post.user_id, platform: "youtube", destinationId: account.platform_account_id });
    let token = credential.accessToken;
    async function refresh() {
      if (!credential.refreshToken) throw new Error("Reconnect the destination YouTube channel.");
      const refreshed = await refreshYouTubeAccessToken(credential.refreshToken);
      token = refreshed.accessToken;
      const expiresAt = new Date(Date.now() + refreshed.expiresIn * 1000).toISOString();
      await db.from("platform_accounts").update({
        access_token: token, token_expires_at: expiresAt,
      }).eq("id", account.id).eq("user_id", post.user_id).eq("platform", "youtube")
        .eq("platform_account_id", post.platform_account_id);
      await rotateProviderCredential({
        userId: post.user_id, platform: "youtube", accountKind: "platform_account", accountRecordId: account.id,
        accessToken: token, refreshToken: credential.refreshToken, tokenType: "Bearer", expiresAt,
      });
    }
    if (!token || !(Date.parse(account.token_expires_at) > Date.now() + 30_000)) await refresh();
    let refreshedUnauthorized = false;
    async function readStatus() {
      for (let attempt = 0; ; attempt++) {
        try {
          const video = await fetchYouTubeVideoStatus(token, id);
          if (video.channelId !== post.platform_account_id) throw new Error("YouTube video belongs to a different channel.");
          return video;
        } catch (error: any) {
          if (error.status === 401 && !refreshedUnauthorized) {
            refreshedUnauthorized = true;
            await refresh();
            continue;
          }
          if (attempt >= 1 || !(error.status === 429 || error.status >= 500 ||
            ["TypeError", "TimeoutError", "AbortError"].includes(error.name))) throw error;
          await new Promise((resolve) => setTimeout(resolve, 500));
        }
      }
    }
    const video = await readStatus();
    const outcome = youtubeOutcome(video.processingStatus, video.uploadStatus);
    const status = outcome === "publishing" && post.status !== "publishing" ? post.status : outcome;
    state.visibility = video.privacyStatus;
    state.channelTitle = video.channelTitle;
    state.thumbnailUrl = video.thumbnailUrl || state.thumbnailUrl || null;
    delete state.statusError;
    const failure = status === "failed" ? video.rejectionReason || video.processingFailureReason ||
      (outcome === "failed" ? "YouTube rejected the upload or could not process it." : null) : null;
    const updates: Record<string, unknown> = {
      status, published_once: status !== "failed", youtube_video_id: id,
      yt_upload_status: video.uploadStatus, yt_processing_status: video.processingStatus,
      yt_failure_reason: failure, error_message: failure,
    };
    if (status === "published") {
      updates.published_at = post.published_at || now;
      updates.posted_at = post.posted_at || now;
    }
    if (options.replacement !== undefined) {
      updates.media_items = [
        ...(Array.isArray(post.media_items) ? post.media_items.filter((item) => item?.type !== "image") : []),
        ...(options.replacement ? [{ type: "image", role: "thumbnail", url: options.replacement }] : []),
      ];
      delete state.thumbnailStatus;
      delete state.thumbnailError;
      state.thumbnailAttempts = 0;
    }
    const thumbnail = selectedThumbnail(updates.media_items ?? post.media_items);
    const ready = post.yt_upload_type === "shorts" ? video.processingStatus === "succeeded" : outcome === "published";
    if (thumbnail && !ready && !state.thumbnailStatus) state.thumbnailStatus = "waiting";
    if (thumbnail && status === "published" && ready && publishingAllowed() &&
        (options.retry || !state.thumbnailStatus || ["waiting", "applying"].includes(state.thumbnailStatus)) &&
        (state.thumbnailAttempts || 0) < 3) {
      state.thumbnailStatus = "applying";
      state.thumbnailAttempts = (state.thumbnailAttempts || 0) + 1;
      await save(updates);
      try {
        state.thumbnailReceipt = await setYouTubeThumbnail({ accessToken: token, videoId: id, thumbnailUrl: thumbnail, userId: post.user_id });
        state.thumbnailStatus = "applied";
        delete state.thumbnailError;
      } catch (error) {
        state.thumbnailStatus = "failed";
        state.thumbnailError = error instanceof Error ? error.message : "YouTube thumbnail failed.";
      }
      if (state.thumbnailStatus === "applied") {
        try {
          state.thumbnailUrl = (await readStatus()).thumbnailUrl || state.thumbnailUrl;
        } catch {
          // The provider accepted the thumbnail. A later refresh can update its preview.
        }
      }
    } else if (state.thumbnailStatus === "applying" && state.thumbnailAttempts >= 3) {
      state.thumbnailStatus = "failed";
      state.thumbnailError = "Thumbnail attempt limit reached. Replace the thumbnail to try again.";
    }
    delete state.lease;
    await save(updates);
    return { status, thumbnailStatus: state.thumbnailStatus, transitioned: status === "published" && post.status !== "published" };
  } catch (error) {
    delete state.lease;
    state.statusError = error instanceof Error ? error.message : "YouTube status check failed.";
    await save();
    throw error;
  }
}
