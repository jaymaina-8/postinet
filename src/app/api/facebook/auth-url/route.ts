import { limitApi } from "@/lib/api-limits";
import { NextRequest, NextResponse } from 'next/server';
import { getFacebookAuthUrl } from '@/lib/facebook/oauth';
import { createBoundOAuthState, OAUTH_COOKIE_MAX_AGE, providerOAuthCookieOptions, validateProviderRedirectUri } from '@/lib/oauth/flow';
import { createSupabaseServerClient } from '@/lib/supabase/server';

/**
 * GET: Generate Facebook OAuth authorization URL
 * Returns the URL for the client to redirect to for Facebook OAuth
 */
export async function GET(req: NextRequest) {
  try {
    const supabase = await createSupabaseServerClient();
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const limited = limitApi("facebook/auth-url", user.id, 12);
  if (limited) return limited;
    const appUrl = process.env.NEXT_PUBLIC_APP_URL?.trim()?.replace(/\/$/, '') || req.nextUrl.origin;
    const callbackPath = '/api/facebook/exchange';
    const redirectUri = validateProviderRedirectUri(
      process.env.FACEBOOK_REDIRECT_URI?.trim() || `${appUrl}${callbackPath}`, req.nextUrl.origin, callbackPath);
    
    // Generate Facebook OAuth URL with direct Facebook OAuth (not Supabase)
    // This bypasses Supabase's PKCE state management to avoid conflicts with existing sessions
    const { state, cookieValue } = createBoundOAuthState("facebook", user.id, process.env.FACEBOOK_APP_SECRET || "");
    const authUrl = getFacebookAuthUrl(redirectUri, state);
    const response = NextResponse.json({ url: authUrl });
    response.cookies.set('postinet_fb_oauth_state', cookieValue, {
      ...providerOAuthCookieOptions("facebook"), maxAge: OAUTH_COOKIE_MAX_AGE,
    });
    response.headers.set("Cache-Control", "no-store");
    return response;
  } catch {
    return NextResponse.json({ error: "Facebook authorization is unavailable. Check the callback configuration and try again." }, { status: 500 });
  }
}
