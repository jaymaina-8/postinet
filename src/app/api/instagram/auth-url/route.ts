import { NextRequest, NextResponse } from "next/server";
import { getInstagramConfig } from "@/lib/instagram/config";
import { createInstagramOAuthState } from "@/lib/instagram/oauth-state";
import { INSTAGRAM_OAUTH_COOKIE, instagramOAuthCookieOptions } from "@/lib/instagram/oauth-cookie";
import { createSupabaseServerClient } from "@/lib/supabase/server";

export const runtime = "nodejs";

export async function GET(request: NextRequest) {
  const supabase = await createSupabaseServerClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  try {
    const config = getInstagramConfig();
    const { state, cookieValue } = createInstagramOAuthState(user.id, config.appSecret);
    const url = new URL("https://www.facebook.com/v27.0/dialog/oauth");
    url.search = new URLSearchParams({
      client_id: config.appId,
      redirect_uri: config.redirectUri,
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
    return response;
  } catch (error) {
    console.error("Instagram OAuth initialization failed", error);
    return NextResponse.json({ error: "Instagram is not configured" }, { status: 500 });
  }
}

