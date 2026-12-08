import { NextRequest, NextResponse } from "next/server";
import supabaseAdmin from "@/lib/supabaseAdmin";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { getTikTokConfig } from "@/lib/tiktok/config";
import { exchangeTikTokCode, getTikTokUser, logTikTokError } from "@/lib/tiktok/client";
import { TIKTOK_OAUTH_COOKIE, tikTokOAuthCookieOptions, validateTikTokOAuthState } from "@/lib/tiktok/oauth-state";
import { upsertProviderCredential } from "@/lib/provider-credentials";
import { validateProviderRedirectUri } from "@/lib/oauth/flow";

export const runtime = "nodejs";
function redirect(request: NextRequest, key: string, value: string) {
  const url = new URL("/dashboard/accounts", request.nextUrl.origin);
  url.searchParams.set(key, value); const response = NextResponse.redirect(url);
  response.cookies.set(TIKTOK_OAUTH_COOKIE, "", { ...tikTokOAuthCookieOptions(), maxAge: 0, expires: new Date(0) });
  response.headers.set("Cache-Control", "no-store");
  return response;
}
export async function GET(request: NextRequest) {
  try {
    const supabase = await createSupabaseServerClient(); const { data: { user } } = await supabase.auth.getUser();
    if (!user) return redirect(request, "tiktok_error", "Please sign in and reconnect TikTok.");
    const config = getTikTokConfig();
    if (!validateTikTokOAuthState({ state: request.nextUrl.searchParams.get("state"), cookieValue: request.cookies.get(TIKTOK_OAUTH_COOKIE)?.value, userId: user.id, secret: config.clientSecret })) return redirect(request, "tiktok_error", "The authorization session is invalid or expired.");
    if (request.nextUrl.searchParams.has("error")) return redirect(request, "tiktok_error", "Authorization was cancelled or denied.");
    const code = request.nextUrl.searchParams.get("code"); if (!code) return redirect(request, "tiktok_error", "Missing authorization code.");
    const redirectUri = validateProviderRedirectUri(config.redirectUri, request.nextUrl.origin, "/api/tiktok/callback", true);
    const tokens = await exchangeTikTokCode(code, { ...config, redirectUri }); const profile = (await getTikTokUser(tokens.access_token)).data.user;
    if (profile.open_id !== tokens.open_id) throw new Error("TikTok account identity mismatch");
    const scopes = (tokens.scope || "").split(",").map((scope) => scope.trim()).filter(Boolean);
    const now = new Date().toISOString(); const expiresAt = new Date(Date.now() + tokens.expires_in * 1000).toISOString();
    const { data: account, error } = await supabaseAdmin.from("platform_accounts").upsert({ user_id: user.id, platform: "tiktok", platform_account_id: profile.open_id, display_name: profile.display_name || "TikTok creator", username: null, profile_picture_url: profile.avatar_url || null, connection_status: "connected", token_type: tokens.token_type || "Bearer", token_expires_at: expiresAt, connected_at: now, disconnected_at: null, updated_at: now, last_validated_at: now, granted_scopes: scopes, publishing_capabilities: { direct: scopes.includes("video.publish"), inbox: scopes.includes("video.upload") }, provider_metadata: { union_id: profile.union_id || null, sandbox: process.env.TIKTOK_SANDBOX !== "false" } }, { onConflict: "user_id,platform,platform_account_id" }).select("id").single();
    if (error || !account) throw error || new Error("TikTok account storage failed");
    // Stored in platform_account_credentials through the server-only helper.
    await upsertProviderCredential({ userId: user.id, platform: "tiktok", accountKind: "platform_account", accountRecordId: account.id, accessToken: tokens.access_token, refreshToken: tokens.refresh_token, tokenType: tokens.token_type || "Bearer", scopes, expiresAt });
    return redirect(request, "tiktok", "connected");
  } catch (error) { logTikTokError(error, "oauth_callback"); return redirect(request, "tiktok_error", "TikTok connection failed. Reconnect and confirm the app configuration."); }
}
