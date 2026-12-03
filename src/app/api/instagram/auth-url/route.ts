import { limitApi } from "@/lib/api-limits";
import { NextRequest, NextResponse } from "next/server";
import { getInstagramConfig } from "@/lib/instagram/config";
import { createInstagramOAuthState } from "@/lib/instagram/oauth-state";
import { INSTAGRAM_OAUTH_COOKIE, instagramOAuthCookieOptions } from "@/lib/instagram/oauth-cookie";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { validateProviderRedirectUri } from "@/lib/oauth/flow";

export const runtime = "nodejs";

export async function GET(request: NextRequest) {
  const supabase = await createSupabaseServerClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const limited = limitApi("instagram/auth-url", user.id, 12);
  if (limited) return limited;

  try {
    const config = getInstagramConfig();
    const redirectUri = validateProviderRedirectUri(config.redirectUri, request.nextUrl.origin, "/api/instagram/callback");
    const { state, cookieValue } = createInstagramOAuthState(user.id, config.appSecret);
    const url = new URL("https://www.facebook.com/v27.0/dialog/oauth");
    url.search = new URLSearchParams({
      client_id: config.appId,
      redirect_uri: redirectUri,
      config_id: config.configId,
      response_type: "code",
      override_default_response_type: "true",
      state,
    }).toString();

    const response = NextResponse.json({ url: url.toString() });
    response.cookies.set(INSTAGRAM_OAUTH_COOKIE, cookieValue, {
      ...instagramOAuthCookieOptions(),
      maxAge: 10 * 60,
    });
    response.headers.set("Cache-Control", "no-store");
    return response;
  } catch {
    return NextResponse.json({ error: "Instagram is not configured" }, { status: 500 });
  }
}

