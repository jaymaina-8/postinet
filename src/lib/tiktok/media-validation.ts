export const TIKTOK_VIDEO_TYPES = ["video/mp4", "video/quicktime", "video/webm"] as const;
export const TIKTOK_MAX_VIDEO_SIZE = 4 * 1024 * 1024 * 1024;
export const TIKTOK_SANDBOX_MAX_VIDEO_SIZE = 20 * 1024 * 1024;
export const TIKTOK_MAX_VIDEO_DURATION_SEC = 10 * 60;

export type TikTokVideoSelection = {
  type: string;
  size: number;
  durationSec?: number | null;
};

export function validateTikTokVideoSelection(
  video: TikTokVideoSelection,
  options: { sandbox?: boolean; maxDurationSec?: number | null } = {},
) {
  if (!TIKTOK_VIDEO_TYPES.includes(video.type as (typeof TIKTOK_VIDEO_TYPES)[number])) {
    return "TikTok requires an MP4, MOV, or WebM video.";
  }
  const maximumSize = options.sandbox === false ? TIKTOK_MAX_VIDEO_SIZE : TIKTOK_SANDBOX_MAX_VIDEO_SIZE;
  if (!Number.isSafeInteger(video.size) || video.size < 1) return "Choose a non-empty TikTok video.";
  if (video.size > maximumSize) {
    return options.sandbox === false
      ? "TikTok videos must be 4 GB or smaller."
      : "TikTok Sandbox videos must be 20 MiB or smaller.";
  }
  if (video.durationSec !== undefined && video.durationSec !== null) {
    if (!Number.isFinite(video.durationSec) || video.durationSec <= 0) return "Could not verify the TikTok video duration.";
    const maximumDuration = Math.min(
      TIKTOK_MAX_VIDEO_DURATION_SEC,
      options.maxDurationSec && options.maxDurationSec > 0 ? options.maxDurationSec : TIKTOK_MAX_VIDEO_DURATION_SEC,
    );
    if (video.durationSec > maximumDuration) {
      return `This TikTok creator allows videos up to ${maximumDuration} seconds.`;
    }
  }
  return null;
}
