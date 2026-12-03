import { limitApi } from "@/lib/api-limits";
import { NextRequest, NextResponse } from 'next/server';
import { getYouTubeAuthUrl, validateYouTubeEnv } from '@/lib/youtube/oauth';
import { createSupabaseServerClient } from '@/lib/supabase/server';
import { createBoundOAuthState, createPkcePair, OAUTH_COOKIE_MAX_AGE, providerOAuthCookieOptions, validateProviderRedirectUri } from '@/lib/oauth/flow';

/**
 * GET: Generate YouTube OAuth authorization URL
 * Returns the URL the user should be redirected to for YouTube OAuth
 */
export async function GET(req: NextRequest) {
  try {
    const supabase = await createSupabaseServerClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
  const limited = limitApi("youtube/auth-url", user.id, 12);
  if (limited) return limited;

    // Validate environment variables (will throw if missing)
    validateYouTubeEnv();

    const appUrl =
      process.env.NEXT_PUBLIC_APP_URL?.trim()?.replace(/\/$/, '') || req.nextUrl.origin;
    const callbackPath = '/api/youtube/exchange';
    const redirectUri = validateProviderRedirectUri(
      process.env.YOUTUBE_REDIRECT_URI?.trim() || `${appUrl}${callbackPath}`, req.nextUrl.origin, callbackPath);

    const { state, cookieValue } = createBoundOAuthState("youtube", user.id, process.env.GOOGLE_CLIENT_SECRET?.trim() || "");
    const pkce = createPkcePair();
    const authUrl = getYouTubeAuthUrl(redirectUri, { state, codeChallenge: pkce.challenge });
    const response = NextResponse.json({ url: authUrl });
    const cookieOptions = {
      ...providerOAuthCookieOptions("youtube"), maxAge: OAUTH_COOKIE_MAX_AGE,
    };
    response.cookies.set('postinet_yt_oauth_state', cookieValue, cookieOptions);
    response.cookies.set('postinet_yt_pkce', pkce.verifier, cookieOptions);
    response.headers.set("Cache-Control", "no-store");
    return response;
  } catch {
    return NextResponse.json({ error: "YouTube authorization is unavailable. Check the callback configuration and try again." }, { status: 500 });
  }
}

























