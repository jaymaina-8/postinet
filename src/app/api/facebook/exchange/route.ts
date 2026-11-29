import { NextRequest, NextResponse } from 'next/server';
import {
  exchangeFacebookCode,
  getFacebookPages,
  getFacebookProfile,
  getLongLivedToken,
  validateFacebookEnv,
} from '@/lib/facebook/oauth';
import { createSupabaseServerClient } from '@/lib/supabase/server';
import {
  isValidOAuthState,
  OAUTH_COOKIE_MAX_AGE,
  sealPendingFacebookAuthorization,
} from '@/lib/oauth/flow';

export async function GET(req: NextRequest) {
  try {
    const appUrl = process.env.NEXT_PUBLIC_APP_URL?.trim()?.replace(/\/$/, '') || req.nextUrl.origin;
    const { searchParams } = new URL(req.url);
    const code = searchParams.get('code');
    const state = searchParams.get('state');
    const error = searchParams.get('error');
    const errorDescription = searchParams.get('error_description');

    if (!isValidOAuthState(state, req.cookies.get('postinet_fb_oauth_state')?.value)) {
      const dashboardUrl = new URL('/dashboard/accounts', appUrl);
      dashboardUrl.searchParams.set('facebook_error', 'Invalid or expired Facebook authorization. Please try again.');
      return NextResponse.redirect(dashboardUrl);
    }

    if (error) {
      console.error('Facebook OAuth error:', { error, errorDescription });
      const dashboardUrl = new URL('/dashboard/accounts', appUrl);
      dashboardUrl.searchParams.set('facebook_error', errorDescription || error);
      return NextResponse.redirect(dashboardUrl);
    }

    if (!code) {
      const dashboardUrl = new URL('/dashboard/accounts', appUrl);
      dashboardUrl.searchParams.set('facebook_error', 'Missing authorization code');
      return NextResponse.redirect(dashboardUrl);
    }

    try {
      validateFacebookEnv();
    } catch (envError: any) {
      console.error('Facebook OAuth environment validation failed:', envError);
      const dashboardUrl = new URL('/dashboard/accounts', appUrl);
      dashboardUrl.searchParams.set('facebook_error', 'Server configuration error');
      return NextResponse.redirect(dashboardUrl);
    }

    let redirectUri = process.env.FACEBOOK_REDIRECT_URI?.trim();
    if (!redirectUri) {
      redirectUri = `${appUrl}/api/facebook/exchange`;
      console.warn('FACEBOOK_REDIRECT_URI not set, using fallback:', redirectUri);
    }

    let tokenResponse = await exchangeFacebookCode(code, redirectUri);
    try {
      tokenResponse = await getLongLivedToken(tokenResponse.access_token);
    } catch (tokenError) {
      console.warn('Failed to upgrade Facebook token to long-lived token:', tokenError);
    }

    const userAccessToken = tokenResponse.access_token;
    const expiresAt = tokenResponse.expires_in
      ? Date.now() + tokenResponse.expires_in * 1000
      : null;

    const supabase = await createSupabaseServerClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();

    if (!user) {
      const dashboardUrl = new URL('/dashboard/accounts', appUrl);
      dashboardUrl.searchParams.set('facebook_error', 'User authentication required. Please log in again.');
      return NextResponse.redirect(dashboardUrl);
    }

    let platformUserId: string | null = null;
    let platformUsername: string | null = null;
    try {
      const profileData = await getFacebookProfile(userAccessToken);
      platformUserId = profileData.id || null;
      platformUsername = profileData.name || null;
    } catch (profileError) {
      console.warn('Failed to fetch Facebook profile:', profileError);
    }

    let pages;
    try {
      pages = await getFacebookPages(userAccessToken);
    } catch (pagesError) {
      console.error('Failed to fetch Facebook Pages:', pagesError);
      const dashboardUrl = new URL('/dashboard/accounts', appUrl);
      dashboardUrl.searchParams.set('facebook_error', 'Failed to fetch Facebook Pages. Please try again.');
      return NextResponse.redirect(dashboardUrl);
    }

    if (!pages?.length) {
      const dashboardUrl = new URL('/dashboard/accounts', appUrl);
      dashboardUrl.searchParams.set(
        'facebook_error',
        'No Facebook Pages found. Please create a Page and try again.'
      );
      return NextResponse.redirect(dashboardUrl);
    }

    const dashboardUrl = new URL('/dashboard/accounts', appUrl);
    dashboardUrl.searchParams.set('facebook', 'select');
    const response = NextResponse.redirect(dashboardUrl);
    response.cookies.set('postinet_fb_oauth_state', '', { path: '/api/facebook', maxAge: 0 });
    response.cookies.set('postinet_fb_pending', sealPendingFacebookAuthorization({
      userId: user.id,
      userAccessToken,
      expiresAt,
      platformUserId,
      platformUsername,
      createdAt: Date.now(),
    }), {
      httpOnly: true, secure: process.env.NODE_ENV === 'production', sameSite: 'lax',
      path: '/api/facebook', maxAge: OAUTH_COOKIE_MAX_AGE,
    });
    return response;
  } catch (error: any) {
    console.error('Facebook OAuth exchange error:', error);
    const dashboardUrl = new URL('/dashboard/accounts', process.env.NEXT_PUBLIC_APP_URL?.trim()?.replace(/\/$/, '') || req.nextUrl.origin);
    dashboardUrl.searchParams.set('facebook_error', error.message || 'Failed to complete Facebook OAuth');
    return NextResponse.redirect(dashboardUrl);
  }
}
