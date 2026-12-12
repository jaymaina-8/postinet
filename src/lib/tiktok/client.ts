import { TIKTOK_API_BASE } from "./config.ts";
import { tiktokSignal } from "./deadline.ts";

type TikTokError = { error?: { code?: string; message?: string; log_id?: string } };
export class TikTokProviderError extends Error {
  code: string | null; status: number; rateLimited: boolean; reconnectRequired: boolean; ambiguous: boolean; operation: string | null; correlationId: string | null;
  constructor(message: string, input: { code?: string | null; status?: number; ambiguous?: boolean; operation?: string | null; correlationId?: string | null } = {}) {
    super(message); this.name = "TikTokProviderError"; this.code = input.code ?? null; this.status = input.status ?? 500;
    this.rateLimited = this.status === 429 || this.code === "rate_limit_exceeded";
    this.reconnectRequired = this.status === 401 || ["invalid_grant", "access_token_invalid", "access_token_expired", "scope_not_authorized"].includes(this.code || "");
    this.ambiguous = input.ambiguous ?? false;
    this.operation = input.operation ?? null; this.correlationId = input.correlationId ?? null;
  }
}

async function parse<T>(response: Response, ambiguous = false, operation: string | null = null): Promise<T> {
  const body = await response.json().catch(() => ({})) as T & TikTokError;
  if (!response.ok || (body.error?.code && body.error.code !== "ok")) {
    throw new TikTokProviderError(body.error?.message || `TikTok request failed (${response.status})`, {
      code: body.error?.code, status: response.status, ambiguous, operation, correlationId: body.error?.log_id,
    });
  }
  return body;
}

async function api<T>(path: string, accessToken: string, body?: unknown, ambiguous = false, signal?: AbortSignal) {
  try {
    const response = await fetch(`${TIKTOK_API_BASE}${path}`, {
      method: body === undefined ? "GET" : "POST", signal: tiktokSignal(30_000, signal),
      headers: { Authorization: `Bearer ${accessToken}`, Accept: "application/json", ...(body === undefined ? {} : { "Content-Type": "application/json; charset=UTF-8" }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return await parse<T>(response, ambiguous && (response.status >= 500 || response.status === 408), path);
  } catch (error) {
    if (error instanceof TikTokProviderError) throw error;
    throw new TikTokProviderError("The TikTok request outcome is unknown", { ambiguous, operation: path });
  }
}

export type TikTokTokens = { access_token: string; refresh_token: string; open_id: string; scope: string; expires_in: number; refresh_expires_in: number; token_type?: string };
async function parseTokens(response: Response, operation: string): Promise<TikTokTokens> {
  const body = await response.json().catch(() => ({})) as (Partial<TikTokTokens> & { error?: string | { code?: string; log_id?: string }; log_id?: string }) | null;
  const code = typeof body?.error === "string" ? body.error : body?.error?.code;
  if (!response.ok || (code && code !== "ok")) {
    throw new TikTokProviderError("TikTok authorization could not be completed.", {
      status: response.status, code: code || null, operation, correlationId: typeof body?.error === "object" ? body.error?.log_id : body?.log_id,
    });
  }
  if (typeof body?.access_token !== "string" || !body.access_token ||
      typeof body.refresh_token !== "string" || !body.refresh_token ||
      typeof body.open_id !== "string" || !body.open_id || typeof body.scope !== "string" ||
      !Number.isFinite(body.expires_in) || !body.expires_in || body.expires_in < 0) {
    throw new TikTokProviderError("TikTok returned incomplete credentials.");
  }
  return body as TikTokTokens;
}
export async function exchangeTikTokCode(code: string, input: { clientKey: string; clientSecret: string; redirectUri: string }) {
  const response = await fetch(`${TIKTOK_API_BASE}/v2/oauth/token/`, { method: "POST", signal: AbortSignal.timeout(15_000), headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" }, body: new URLSearchParams({ client_key: input.clientKey, client_secret: input.clientSecret, code, grant_type: "authorization_code", redirect_uri: input.redirectUri }) });
  return parseTokens(response, "oauth_exchange");
}
export async function refreshTikTokToken(refreshToken: string, input: { clientKey: string; clientSecret: string }, signal?: AbortSignal) {
  const response = await fetch(`${TIKTOK_API_BASE}/v2/oauth/token/`, { method: "POST", signal: tiktokSignal(15_000, signal), headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" }, body: new URLSearchParams({ client_key: input.clientKey, client_secret: input.clientSecret, refresh_token: refreshToken, grant_type: "refresh_token" }) });
  return parseTokens(response, "oauth_refresh");
}
export async function getTikTokUser(accessToken: string) {
  return api<{ data: { user: { open_id: string; union_id?: string; display_name?: string; avatar_url?: string } } }>("/v2/user/info/?fields=open_id,union_id,display_name,avatar_url", accessToken);
}
export type TikTokCreatorInfo = { creator_avatar_url?: string; creator_username?: string; creator_nickname?: string; privacy_level_options: string[]; comment_disabled: boolean; duet_disabled: boolean; stitch_disabled: boolean; max_video_post_duration_sec: number };
export async function queryTikTokCreatorInfo(accessToken: string, signal?: AbortSignal) { return api<{ data: TikTokCreatorInfo }>("/v2/post/publish/creator_info/query/", accessToken, {}, false, signal); }
export async function initializeTikTokDirectPost(accessToken: string, body: unknown, signal?: AbortSignal) { return api<{ data: { publish_id: string; upload_url?: string } }>("/v2/post/publish/video/init/", accessToken, body, true, signal); }
export async function initializeTikTokInboxUpload(accessToken: string, body: unknown, signal?: AbortSignal) { return api<{ data: { publish_id: string; upload_url?: string } }>("/v2/post/publish/inbox/video/init/", accessToken, body, true, signal); }
export async function fetchTikTokStatus(accessToken: string, publishId: string) { return api<{ data: { status: string; fail_reason?: string; publicaly_available_post_id?: Array<string | number>; uploaded_bytes?: number; downloaded_bytes?: number } }>("/v2/post/publish/status/fetch/", accessToken, { publish_id: publishId }); }

const providerMessages: Record<string, { message: string; category: string }> = {
  unaudited_client_can_only_post_to_private_accounts: { message: "Private testing only: this unaudited TikTok app can post only to authorized private accounts using Only me visibility.", category: "unaudited_restriction" },
  privacy_level_option_mismatch: { message: "That privacy option is no longer available for this TikTok creator. Reload creator settings and choose an available option.", category: "unsupported_privacy" },
  scope_not_authorized: { message: "Reconnect TikTok and grant the required publishing permission.", category: "missing_permission" },
  access_token_invalid: { message: "Reconnect TikTok to continue.", category: "authorization_expired" },
  access_token_expired: { message: "Reconnect TikTok to continue.", category: "authorization_expired" },
  invalid_grant: { message: "Reconnect TikTok to continue.", category: "authorization_expired" },
  file_format_check_failed: { message: "TikTok rejected the video format. Use an MP4, MOV, or WebM video with a supported codec.", category: "unsupported_media" },
  duration_check_failed: { message: "The video duration is outside this TikTok creator's allowed range.", category: "invalid_duration" },
  spam_risk_too_many_posts: { message: "This TikTok creator has reached a publishing limit. Try again later.", category: "publishing_limit" },
  spam_risk_too_many_pending_share: { message: "This TikTok creator has too many pending inbox uploads. Finish or remove one in TikTok, then try again.", category: "publishing_limit" },
  spam_risk_user_banned_from_posting: { message: "This TikTok creator is currently unable to publish. Review the account status in TikTok.", category: "publishing_restricted" },
  reached_active_user_cap: { message: "This TikTok app has reached its active creator limit. Try again after the limit resets.", category: "publishing_limit" },
  rate_limit_exceeded: { message: "TikTok rate limit reached. Try again later.", category: "rate_limit" },
  internal_error: { message: "TikTok is temporarily unavailable. Try again later.", category: "temporary_provider_failure" },
  internal: { message: "TikTok is temporarily unavailable. Try again later.", category: "temporary_provider_failure" },
  frame_rate_check_failed: { message: "TikTok rejected the video's frame rate. Use a video between 23 and 60 FPS.", category: "unsupported_media" },
  picture_size_check_failed: { message: "TikTok rejected the video dimensions. Use a video between 360 and 4096 pixels in both dimensions.", category: "unsupported_media" },
};

const safeLocalMessages = [
  "Choose Direct Post or Send to TikTok.", "TikTok Direct Post is disabled.", "Send to TikTok is disabled.",
  "TikTok destination and video are required.", "TikTok publishing consent is required.", "TikTok destination is unavailable.",
  "TikTok requires an MP4, MOV, or WebM video.", "Postinet TikTok videos must be 20 MiB or smaller.",
  "Choose a readable MP4, MOV, or WebM video with a valid video stream.",
  "TikTok video validation is busy. Try again shortly.",
  "TikTok delivery ran out of preparation time. Try again shortly.",
  "Select an available TikTok privacy option.", "Unaudited TikTok apps can only use Only me privacy.",
  "Comments are unavailable for this creator.", "Duet is unavailable for this creator.", "Stitch is unavailable for this creator.",
  "Choose whether the commercial content promotes your brand or a third party.",
  "Branded content cannot use Only me privacy.", "Accept TikTok's Music Usage Confirmation before publishing.",
  "Explicit TikTok publishing consent is required.", "This creator is not eligible to post videos.",
  "This TikTok creator allows videos up to ", "TikTok video size is invalid or exceeds 4 GB.",
  "TikTok accepted the request but the transfer could not start.", "TikTok media transfer failed ",
];

export function sanitizeTikTokError(error: unknown) {
  const provider = error instanceof TikTokProviderError ? error : null;
  const mapped = provider?.code ? providerMessages[provider.code] : null;
  const localMessage = error instanceof Error && safeLocalMessages.some((message) => error.message === message || error.message.startsWith(message)) ? error.message : null;
  return {
    message: provider?.ambiguous ? "TikTok accepted the request but the outcome is not yet known. Check its status before trying again."
      : mapped?.message ?? (provider?.rateLimited ? "TikTok rate limit reached. Try again later." : provider?.reconnectRequired ? "Reconnect TikTok to continue." : localMessage ?? "TikTok is temporarily unable to process this request. Try again later."),
    category: provider?.ambiguous ? "ambiguous_provider_response" : mapped?.category ?? (provider ? "provider_failure" : localMessage ? "validation" : "temporary_provider_failure"),
    code: provider?.code, status: provider?.status ?? null, operation: provider?.operation ?? null, correlation_id: provider?.correlationId ?? null,
    rate_limited: provider?.rateLimited ?? false, reconnect_required: provider?.reconnectRequired ?? false, ambiguous: provider?.ambiguous ?? false,
  };
}

export function logTikTokError(error: unknown, operation: string, extra: Record<string, unknown> = {}) {
  const safe = sanitizeTikTokError(error);
  console.warn(JSON.stringify({ event: "tiktok.operation_failed", operation: safe.operation || operation, category: safe.category,
    provider_code: safe.code, http_status: safe.status, correlation_id: safe.correlation_id, ...extra }));
  return safe;
}
