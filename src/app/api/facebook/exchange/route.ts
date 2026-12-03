import { NextRequest, NextResponse } from "next/server";
import {
  exchangeFacebookCode,
  getFacebookPages,
  getFacebookProfile,
  getLongLivedToken,
} from "@/lib/facebook/oauth";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import {
  OAUTH_COOKIE_MAX_AGE,
  providerOAuthCookieOptions,
  sealPendingFacebookAuthorization,
  validateProviderRedirectUri,
  verifyBoundOAuthState,
} from "@/lib/oauth/flow";

export async function GET(req: NextRequest) {
  const options = providerOAuthCookieOptions("facebook");
  const finish = (error?: string) => {
    const destination = new URL("/dashboard/accounts", req.nextUrl.origin);
    if (error) destination.searchParams.set("facebook_error", error);
    else destination.searchParams.set("facebook", "select");
    const response = NextResponse.redirect(destination);
    response.cookies.set("postinet_fb_oauth_state", "", { ...options, maxAge: 0 });
    response.headers.set("Cache-Control", "no-store");
    return response;
  };

  try {
    const supabase = await createSupabaseServerClient();
    const { data: { user }, error: authError } = await supabase.auth.getUser();
    if (authError || !user) return finish("Sign in again before connecting Facebook.");
    const params = req.nextUrl.searchParams;
    if (!verifyBoundOAuthState("facebook", params.get("state"), req.cookies.get("postinet_fb_oauth_state")?.value,
      user.id, process.env.FACEBOOK_APP_SECRET || "")) {
      return finish("Facebook authorization expired or belongs to another account. Start again.");
    }
    if (params.has("error")) return finish("Facebook authorization was cancelled or denied.");
    const code = params.get("code");
    if (!code) return finish("Facebook did not return an authorization code. Start again.");

    const callbackPath = "/api/facebook/exchange";
    const appUrl = process.env.NEXT_PUBLIC_APP_URL?.trim()?.replace(/\/$/, "") || req.nextUrl.origin;
    const redirectUri = validateProviderRedirectUri(
      process.env.FACEBOOK_REDIRECT_URI?.trim() || `${appUrl}${callbackPath}`, req.nextUrl.origin, callbackPath);
    let token = await exchangeFacebookCode(code, redirectUri);
    try {
      token = await getLongLivedToken(token.access_token);
    } catch {
      // A short-lived token still permits Page selection.
    }

    const profile = await getFacebookProfile(token.access_token).catch(() => null);
    const pages = await getFacebookPages(token.access_token);
    if (!pages.length) return finish("No eligible Facebook Pages were found. Check your Page permissions.");

    const response = finish();
    response.cookies.set("postinet_fb_pending", sealPendingFacebookAuthorization({
      userId: user.id,
      userAccessToken: token.access_token,
      expiresAt: token.expires_in ? Date.now() + token.expires_in * 1000 : null,
      platformUserId: profile?.id || null,
      platformUsername: profile?.name || null,
      createdAt: Date.now(),
    }), { ...options, maxAge: OAUTH_COOKIE_MAX_AGE });
    return response;
  } catch {
    return finish("Facebook authorization failed. Check your Page permissions and try connecting again.");
  }
}
