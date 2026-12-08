export const TIKTOK_API_BASE = "https://open.tiktokapis.com";
export const TIKTOK_AUTHORIZE_URL = "https://www.tiktok.com/v2/auth/authorize/";
export const TIKTOK_SCOPES = ["user.info.basic", "video.upload", "video.publish"] as const;

export function getTikTokConfig() {
  const clientKey = process.env.TIKTOK_CLIENT_KEY?.trim();
  const clientSecret = process.env.TIKTOK_CLIENT_SECRET?.trim();
  const redirectUri = process.env.TIKTOK_REDIRECT_URI?.trim();
  if (!clientKey || !clientSecret || !redirectUri) throw new Error("TikTok is not configured");
  return { clientKey, clientSecret, redirectUri };
}

export function tikTokDirectPostEnabled(env: NodeJS.ProcessEnv = process.env) {
  return env.TIKTOK_DIRECT_POST_ENABLED === "true";
}

export function tikTokUploadEnabled(env: NodeJS.ProcessEnv = process.env) {
  return env.TIKTOK_UPLOAD_ENABLED === "true";
}

export function tikTokPublicPostingAllowed(env: NodeJS.ProcessEnv = process.env) {
  return env.TIKTOK_SANDBOX === "false" && env.TIKTOK_DIRECT_POST_AUDITED === "true";
}

export type TikTokModeCapability = { available: boolean; reason: string | null };

export function getTikTokModeCapabilities(scopes: string[], env: NodeJS.ProcessEnv = process.env) {
  const sandbox = env.TIKTOK_SANDBOX !== "false";
  const audited = env.TIKTOK_DIRECT_POST_AUDITED === "true" && !sandbox;
  const direct: TikTokModeCapability = !tikTokDirectPostEnabled(env)
    ? { available: false, reason: "TikTok Direct Post is disabled for this environment." }
    : !scopes.includes("video.publish")
      ? { available: false, reason: "Reconnect TikTok and grant Direct Post permission." }
      : { available: true, reason: audited ? null : "Private testing only: the TikTok app is unaudited, so the creator account must be private and posts use Only me visibility." };
  const inbox: TikTokModeCapability = !tikTokUploadEnabled(env)
    ? { available: false, reason: "Send to TikTok is disabled for this environment." }
    : !scopes.includes("video.upload")
      ? { available: false, reason: "Reconnect TikTok and grant upload permission." }
      : { available: true, reason: null };
  return { direct, inbox, audited, sandbox, privateTesting: !audited };
}
