import { NextRequest, NextResponse } from 'next/server';
import { getYouTubeAuthUrl, validateYouTubeEnv } from '@/lib/youtube/oauth';
import { createSupabaseServerClient } from '@/lib/supabase/server';
import { createOAuthState, createPkcePair, OAUTH_COOKIE_MAX_AGE } from '@/lib/oauth/flow';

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

    // Validate environment variables (will throw if missing)
    try {
      validateYouTubeEnv();
    } catch (envError: any) {
      return NextResponse.json(
        { error: envError.message || 'YouTube OAuth not configured' },
        { status: 500 }
      );
    }

    const appUrl =
      process.env.NEXT_PUBLIC_APP_URL?.trim()?.replace(/\/$/, '') || req.nextUrl.origin;
    let redirectUri = process.env.YOUTUBE_REDIRECT_URI?.trim();
    if (!redirectUri) {
      redirectUri = `${appUrl}/api/youtube/exchange`;
    }

    const state = createOAuthState();
    const pkce = createPkcePair();
    const authUrl = getYouTubeAuthUrl(redirectUri, { state, codeChallenge: pkce.challenge });
    const response = NextResponse.json({ url: authUrl });
    const cookieOptions = {
      httpOnly: true, secure: process.env.NODE_ENV === 'production', sameSite: 'lax' as const,
      path: '/api/youtube', maxAge: OAUTH_COOKIE_MAX_AGE,
    };
    response.cookies.set('postinet_yt_oauth_state', state, cookieOptions);
    response.cookies.set('postinet_yt_pkce', pkce.verifier, cookieOptions);
    return response;
  } catch (error: any) {
    console.error('Error generating YouTube OAuth URL:', error);
    return NextResponse.json(
      {
        error: error.message || 'Failed to generate YouTube OAuth URL',
      },
      { status: 500 }
    );
  }
}

























