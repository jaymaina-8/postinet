export function youtubeOutcome(processing: string | null, upload: string | null) {
  if (["failed", "terminated"].includes(processing) || ["failed", "rejected", "deleted"].includes(upload)) return "failed";
  if (processing === "succeeded" || (!processing && upload === "processed")) return "published";
  return "publishing";
}

export function selectedThumbnail(items: unknown) {
  if (!Array.isArray(items)) return undefined;
  return items.find((item, index) => item?.type === "image" &&
    typeof item.url === "string" && (item.role === "thumbnail" || index > 0))?.url as string | undefined;
}

export function youtubeVideoId(post: { youtube_video_id?: string; provider_post_id?: string; platform_post_id?: string }) {
  return post.youtube_video_id || post.provider_post_id || post.platform_post_id;
}

export function previewImage(post: { platform: string; media_url?: string; media_type?: string; media_items?: unknown; provider_receipt?: any }) {
  if (post.platform === "youtube") return post.provider_receipt?.youtube?.thumbnailUrl || selectedThumbnail(post.media_items);
  if (post.media_type === "video" || /\.(mp4|mov|webm|mkv|avi|m4v)([?#]|$)/i.test(post.media_url || "")) return undefined;
  return post.media_url;
}
