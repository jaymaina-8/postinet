import type { TikTokCreatorInfo } from "./client.ts";

export const TIKTOK_PRIVACY_LEVELS = ["PUBLIC_TO_EVERYONE", "MUTUAL_FOLLOW_FRIENDS", "FOLLOWER_OF_CREATOR", "SELF_ONLY"] as const;
export type TikTokMode = "direct" | "inbox";
export type TikTokSettings = { mode: TikTokMode; privacyLevel?: string | null; allowComment?: boolean; allowDuet?: boolean; allowStitch?: boolean; commercialContent?: boolean; brandContent?: boolean; brandOrganic?: boolean; isAigc?: boolean; musicUsageConfirmed?: boolean; consent?: boolean; videoDurationSec?: number | null };

export function validateTikTokDirectSettings(settings: TikTokSettings, creator: TikTokCreatorInfo, audited = false) {
  if (settings.mode !== "direct") throw new Error("Direct Post settings are required.");
  if (!settings.privacyLevel || !creator.privacy_level_options.includes(settings.privacyLevel)) throw new Error("Select an available TikTok privacy option.");
  if (!audited && settings.privacyLevel !== "SELF_ONLY") throw new Error("Unaudited TikTok apps can only use Only me privacy.");
  if (settings.allowComment && creator.comment_disabled) throw new Error("Comments are unavailable for this creator.");
  if (settings.allowDuet && creator.duet_disabled) throw new Error("Duet is unavailable for this creator.");
  if (settings.allowStitch && creator.stitch_disabled) throw new Error("Stitch is unavailable for this creator.");
  if (settings.commercialContent && !settings.brandContent && !settings.brandOrganic) throw new Error("Choose whether the commercial content promotes your brand or a third party.");
  if (settings.brandContent && settings.privacyLevel === "SELF_ONLY") throw new Error("Branded content cannot use Only me privacy.");
  if (!settings.musicUsageConfirmed) throw new Error("Accept TikTok's Music Usage Confirmation before publishing.");
  if (!settings.consent) throw new Error("Explicit TikTok publishing consent is required.");
}

export function directPostInfo(settings: TikTokSettings) {
  return { privacy_level: settings.privacyLevel, title: undefined, disable_comment: !settings.allowComment, disable_duet: !settings.allowDuet, disable_stitch: !settings.allowStitch, brand_content_toggle: settings.brandContent === true, brand_organic_toggle: settings.brandOrganic === true, is_aigc: settings.isAigc === true };
}
