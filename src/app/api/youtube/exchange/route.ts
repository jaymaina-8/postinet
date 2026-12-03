import { NextRequest, NextResponse } from 'next/server';
import supabaseAdmin from '@/lib/supabaseAdmin';
import { PLATFORMS } from '@/lib/platforms';
import { validateYouTubeEnv } from '@/lib/youtube/oauth';
import { fetchYouTubeChannel } from '@/lib/youtube/client';
import { createSupabaseServerClient } from '@/lib/supabase/server';
import { providerOAuthCookieOptions, validateProviderRedirectUri, verifyBoundOAuthState } from '@/lib/oauth/flow';

export async function GET(req: NextRequest) {
  const options = providerOAuthCookieOptions("youtube");
  const finish = (error?: string) => {
    const destination = new URL("/dashboard/accounts", req.nextUrl.origin);
    if (error) destination.searchParams.set("youtube_error", error);
    else destination.searchParams.set("youtube", "connected");
    const response = NextResponse.redirect(destination);
    for (const name of ["postinet_yt_oauth_state", "postinet_yt_pkce"]) {
      response.cookies.set(name, "", { ...options, maxAge: 0 });
    }
    response.headers.set("Cache-Control", "no-store");
    return response;
  };

  try {
    const supabase = await createSupabaseServerClient();
    const { data: { user }, error: authError } = await supabase.auth.getUser();
    if (authError || !user) return finish("Sign in again before connecting YouTube.");

    const params = req.nextUrl.searchParams;
    const clientSecret = process.env.GOOGLE_CLIENT_SECRET?.trim() || "";
    if (!verifyBoundOAuthState("youtube", params.get("state"), req.cookies.get("postinet_yt_oauth_state")?.value,
      user.id, clientSecret)) {
      return finish("YouTube authorization expired or belongs to another account. Start again.");
    }
    if (params.has("error")) return finish("YouTube authorization was cancelled or denied.");
    const code = params.get("code");
    const codeVerifier = req.cookies.get("postinet_yt_pkce")?.value;
    if (!code || !codeVerifier) return finish("YouTube authorization is incomplete. Start again.");

    validateYouTubeEnv();
    const callbackPath = "/api/youtube/exchange";
    const appUrl = process.env.NEXT_PUBLIC_APP_URL?.trim()?.replace(/\/$/, "") || req.nextUrl.origin;
    const redirectUri = validateProviderRedirectUri(
      process.env.YOUTUBE_REDIRECT_URI?.trim() || `${appUrl}${callbackPath}`, req.nextUrl.origin, callbackPath);
    const tokenResponse = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST",
      signal: AbortSignal.timeout(12_000),
      headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
      body: new URLSearchParams({
        code,
        client_id: process.env.GOOGLE_CLIENT_ID?.trim() || "",
        client_secret: clientSecret,
        redirect_uri: redirectUri,
        grant_type: "authorization_code",
        code_verifier: codeVerifier,
      }),
    });
    if (!tokenResponse.ok) return finish("YouTube could not complete authorization. Connect again.");
    const tokenResponseData = await tokenResponse.json() as {
      access_token?: string;
      refresh_token?: string;
      expires_in?: number;
    };
    if (!tokenResponseData.access_token) return finish("YouTube did not return credentials. Connect again.");

    // Calculate expiration timestamp
    const expiresAt = tokenResponseData.expires_in
      ? Date.now() + tokenResponseData.expires_in * 1000
      : null;

    // Get user's YouTube profile info
    const channelInfo = await fetchYouTubeChannel(tokenResponseData.access_token);

    const { data: existingAccount, error: lookupError } = await supabaseAdmin
      .from('platform_accounts')
      .select('id,refresh_token,connection_status,updated_at')
      .eq('user_id', user.id)
      .eq('platform', PLATFORMS.YOUTUBE)
      .eq('platform_account_id', channelInfo.id)
      .maybeSingle();
    if (lookupError) throw lookupError;

    // OAuth has just verified this channel. Google may omit a replacement refresh
    // token, including when the owned connection is marked for reconnection.
    const storedRefreshToken = existingAccount?.connection_status !== 'disconnected'
      ? existingAccount?.refresh_token
      : null;
    const refreshToken = tokenResponseData.refresh_token || storedRefreshToken;
    if (!refreshToken) {
      return finish("YouTube did not return a refresh token. Reconnect and grant consent.");
    }

    const payload = {
      user_id: user.id,
      platform: PLATFORMS.YOUTUBE,
      platform_account_id: channelInfo.id,
      display_name: channelInfo.title,
      refresh_token: refreshToken,
      access_token: tokenResponseData.access_token,
      token_expires_at: expiresAt ? new Date(expiresAt).toISOString() : null,
      profile_picture_url: channelInfo.thumbnailUrl,
      connection_status: 'connected',
      last_validated_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    };

    if (existingAccount) {
      const update = supabaseAdmin
        .from('platform_accounts')
        .update(payload)
        .eq('id', existingAccount.id)
        .eq('user_id', user.id)
        .eq('platform', PLATFORMS.YOUTUBE)
        .eq('platform_account_id', channelInfo.id);
      const guarded = existingAccount.updated_at == null ? update.is('updated_at', null) : update.eq('updated_at', existingAccount.updated_at);
      const { data: updated, error: updateError } = await guarded.select('id').maybeSingle();
      if (updateError || !updated) return finish("The channel connection changed. Start authorization again.");
    } else {
      const { error: insertError } = await supabaseAdmin
        .from('platform_accounts')
        .insert(payload);
      if (insertError) {
        throw insertError;
      }
    }
    return finish();
  } catch {
    return finish("YouTube connection failed. Check your authorization and try again.");
  }
}



















