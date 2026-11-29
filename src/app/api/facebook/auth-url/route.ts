import { NextRequest, NextResponse } from 'next/server';
import { getFacebookAuthUrl } from '@/lib/facebook/oauth';
import { createOAuthState, OAUTH_COOKIE_MAX_AGE } from '@/lib/oauth/flow';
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
    const appUrl = process.env.NEXT_PUBLIC_APP_URL?.trim()?.replace(/\/$/, '') || req.nextUrl.origin;
    let redirectUri = process.env.FACEBOOK_REDIRECT_URI?.trim();
    if (!redirectUri) {
      redirectUri = `${appUrl}/api/facebook/exchange`;
    }
    
    // Generate Facebook OAuth URL with direct Facebook OAuth (not Supabase)
    // This bypasses Supabase's PKCE state management to avoid conflicts with existing sessions
    const state = createOAuthState();
    const authUrl = getFacebookAuthUrl(redirectUri, state);
    const response = NextResponse.json({ url: authUrl });
    response.cookies.set('postinet_fb_oauth_state', state, {
      httpOnly: true, secure: process.env.NODE_ENV === 'production', sameSite: 'lax',
      path: '/api/facebook', maxAge: OAUTH_COOKIE_MAX_AGE,
    });
    return response;
  } catch (error: unknown) {
    console.error('Failed to generate Facebook OAuth URL:', error);
    const message = error instanceof Error ? error.message : 'Failed to generate OAuth URL';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
