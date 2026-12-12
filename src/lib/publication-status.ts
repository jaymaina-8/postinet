export function facebookVideoOutcome(video: { published?: boolean; status?: { video_status?: string; publishing_phase?: { status?: string; publish_status?: string } } } | null) {
  if (video?.status?.video_status === "error" || video?.status?.publishing_phase?.status === "error") return "failed";
  if (video?.status?.video_status === "ready" &&
      (video.published === true || video.status.publishing_phase?.publish_status === "published")) return "published";
  return "processing";
}

export function instagramContainerOutcome(status?: string) {
  if (status === "PUBLISHED") return "published";
  if (status === "ERROR" || status === "EXPIRED") return "failed";
  return status === "IN_PROGRESS" ? "processing" : "outcome_unknown";
}

const progress: Record<string, string> = {
  preparing: "Preparing",
  scheduled_preparing: "Preparing",
  creating_container: "Preparing media",
  uploading: "Uploading",
  processing: "Processing",
  awaiting_creator_action: "Awaiting creator action",
  outcome_unknown: "Publication unconfirmed",
  reconnect_required: "Reconnect required",
};

export function publicationProgress(status: string, providerStatus?: string | null) {
  if (status === "publishing" || status === "uploading" || (status === "failed" && providerStatus === "reconnect_required")) {
    return progress[providerStatus ?? ""] ?? (status === "publishing" ? "Publishing" : null);
  }
  return null;
}

export function tikTokPublicationLabel(status: string, providerStatus?: string | null, mode?: string | null, privacy?: string | null) {
  if (status === "published" && mode !== "inbox" && privacy === "SELF_ONLY") return "Published · Only me";
  if (mode === "inbox" && providerStatus === "awaiting_creator_action") return "Awaiting creator action";
  const inProgress = publicationProgress(status, providerStatus);
  if (inProgress) return inProgress;
  const labels: Record<string, string> = { draft: "Draft", scheduled: "Scheduled", publishing: "Processing", uploading: "Processing", published: "Published", failed: "Failed", cancelled: "Cancelled" };
  return labels[status] ?? status;
}

export function mapTikTokPublicationState(providerStatus: string, mode?: string | null, previousStatus?: string | null) {
  if (providerStatus === "FAILED") return "failed";
  if (mode === "inbox" && providerStatus === "SEND_TO_USER_INBOX") return "awaiting_creator_action";
  if (providerStatus === "PUBLISH_COMPLETE") return "published";
  if (providerStatus === "SEND_TO_USER_INBOX" || previousStatus === "awaiting_creator_action") return "awaiting_creator_action";
  if (providerStatus.startsWith("PROCESSING_")) return "processing";
  return "outcome_unknown";
}

export type RecoveryPost = {
  id: string; platform?: string | null; status: string; provider_status?: string | null;
  published_once?: boolean | null; provider_post_id?: string | null; platform_post_id?: string | null;
  provider_container_id?: string | null; youtube_video_id?: string | null;
};

export function canRetryPublication(post: RecoveryPost) {
  if (post.platform === "tiktok") {
    return post.status === "failed" && post.provider_status === "tiktok_pre_submit_failed" &&
      post.published_once === false && !post.provider_post_id && !post.platform_post_id &&
      !post.youtube_video_id && !post.provider_container_id;
  }
  return post.status === "failed" && post.published_once === false &&
    (post.provider_status === "retryable_failure" || post.provider_status === "reconnect_required") &&
    ["facebook", "instagram", "youtube"].includes(post.platform ?? "") &&
    !post.provider_post_id && !post.platform_post_id && !post.youtube_video_id;
}
