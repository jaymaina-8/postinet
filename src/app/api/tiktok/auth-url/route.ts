import { limitApi } from "@/lib/api-limits";
import { NextRequest, NextResponse } from "next/server";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { validateProviderRedirectUri } from "@/lib/oauth/flow";
import { getTikTokConfig, TIKTOK_AUTHORIZE_URL, TIKTOK_SCOPES } from "@/lib/tiktok/config";
import { createTikTokOAuthState, TIKTOK_OAUTH_COOKIE, TIKTOK_OAUTH_TTL_SECONDS, tikTokOAuthCookieOptions } from "@/lib/tiktok/oauth-state";

export async function GET(request: NextRequest) {
  const supabase = await createSupabaseServerClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const limited = limitApi("tiktok/auth-url", user.id, 12);
  if (limited) return limited;
  try {
    const config = getTikTokConfig();
    const redirectUri = validateProviderRedirectUri(config.redirectUri, request.nextUrl.origin, "/api/tiktok/callback", true);
    const { state, cookieValue } = createTikTokOAuthState(user.id, config.clientSecret);
    const url = new URL(TIKTOK_AUTHORIZE_URL);
    url.search = new URLSearchParams({ client_key: config.clientKey, response_type: "code", scope: TIKTOK_SCOPES.join(","), redirect_uri: redirectUri, state, disable_auto_auth: "1" }).toString();
    const response = NextResponse.json({ url: url.toString() });
    response.cookies.set(TIKTOK_OAUTH_COOKIE, cookieValue, { ...tikTokOAuthCookieOptions(), maxAge: TIKTOK_OAUTH_TTL_SECONDS });
    response.headers.set("Cache-Control", "no-store");
    return response;
  } catch { return NextResponse.json({ error: "TikTok is not configured" }, { status: 503 }); }
}
