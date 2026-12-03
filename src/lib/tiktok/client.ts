import { TIKTOK_API_BASE } from "./config.ts";

type TikTokError = { error?: { code?: string; message?: string; log_id?: string } };
export class TikTokProviderError extends Error {
  code: string | null; status: number; rateLimited: boolean; reconnectRequired: boolean; ambiguous: boolean;
  constructor(message: string, input: { code?: string | null; status?: number; ambiguous?: boolean } = {}) {
    super(message); this.name = "TikTokProviderError"; this.code = input.code ?? null; this.status = input.status ?? 500;
    this.rateLimited = this.status === 429 || this.code === "rate_limit_exceeded";
    this.reconnectRequired = this.status === 401 || ["invalid_grant", "access_token_invalid", "access_token_expired", "scope_not_authorized"].includes(this.code || "");
    this.ambiguous = input.ambiguous ?? false;
  }
}

async function parse<T>(response: Response, ambiguous = false): Promise<T> {
  const body = await response.json().catch(() => ({})) as T & TikTokError;
  if (!response.ok || (body.error?.code && body.error.code !== "ok")) {
    throw new TikTokProviderError(body.error?.message || `TikTok request failed (${response.status})`, {
      code: body.error?.code, status: response.status, ambiguous,
    });
  }
  return body;
}

async function api<T>(path: string, accessToken: string, body?: unknown, ambiguous = false) {
  try {
    const response = await fetch(`${TIKTOK_API_BASE}${path}`, {
      method: body === undefined ? "GET" : "POST", signal: AbortSignal.timeout(30_000),
      headers: { Authorization: `Bearer ${accessToken}`, Accept: "application/json", ...(body === undefined ? {} : { "Content-Type": "application/json; charset=UTF-8" }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return await parse<T>(response, ambiguous && (response.status >= 500 || response.status === 408));
  } catch (error) {
    if (error instanceof TikTokProviderError) throw error;
    throw new TikTokProviderError("The TikTok request outcome is unknown", { ambiguous });
  }
}

export type TikTokTokens = { access_token: string; refresh_token: string; open_id: string; scope: string; expires_in: number; refresh_expires_in: number; token_type?: string };
async function parseTokens(response: Response): Promise<TikTokTokens> {
  const body = await response.json().catch(() => ({})) as (Partial<TikTokTokens> & { error?: string | { code?: string } }) | null;
  const code = typeof body?.error === "string" ? body.error : body?.error?.code;
  if (!response.ok || (code && code !== "ok")) {
    throw new TikTokProviderError("TikTok authorization could not be completed.", {
      status: response.status, code: code === "invalid_grant" ? code : null,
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
  return parseTokens(response);
}
export async function refreshTikTokToken(refreshToken: string, input: { clientKey: string; clientSecret: string }) {
  const response = await fetch(`${TIKTOK_API_BASE}/v2/oauth/token/`, { method: "POST", signal: AbortSignal.timeout(15_000), headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" }, body: new URLSearchParams({ client_key: input.clientKey, client_secret: input.clientSecret, refresh_token: refreshToken, grant_type: "refresh_token" }) });
  return parseTokens(response);
}
export async function getTikTokUser(accessToken: string) {
  return api<{ data: { user: { open_id: string; union_id?: string; display_name?: string; avatar_url?: string } } }>("/v2/user/info/?fields=open_id,union_id,display_name,avatar_url", accessToken);
}
export type TikTokCreatorInfo = { creator_avatar_url?: string; creator_username?: string; creator_nickname?: string; privacy_level_options: string[]; comment_disabled: boolean; duet_disabled: boolean; stitch_disabled: boolean; max_video_post_duration_sec: number };
export async function queryTikTokCreatorInfo(accessToken: string) { return api<{ data: TikTokCreatorInfo }>("/v2/post/publish/creator_info/query/", accessToken, {}); }
export async function initializeTikTokDirectPost(accessToken: string, body: unknown) { return api<{ data: { publish_id: string; upload_url?: string } }>("/v2/post/publish/video/init/", accessToken, body, true); }
export async function initializeTikTokInboxUpload(accessToken: string, body: unknown) { return api<{ data: { publish_id: string; upload_url?: string } }>("/v2/post/publish/inbox/video/init/", accessToken, body, true); }
export async function fetchTikTokStatus(accessToken: string, publishId: string) { return api<{ data: { status: string; fail_reason?: string; publicaly_available_post_id?: Array<string | number>; uploaded_bytes?: number; downloaded_bytes?: number } }>("/v2/post/publish/status/fetch/", accessToken, { publish_id: publishId }); }

export function sanitizeTikTokError(error: unknown) {
  const provider = error instanceof TikTokProviderError ? error : null;
  return { message: provider?.rateLimited ? "TikTok rate limit reached. Try again later." : provider?.reconnectRequired ? "Reconnect TikTok to continue." : provider?.ambiguous ? "TikTok accepted the request but the outcome is not yet known." : "TikTok could not process this request.", code: provider?.code, rate_limited: provider?.rateLimited ?? false, reconnect_required: provider?.reconnectRequired ?? false, ambiguous: provider?.ambiguous ?? false };
}
