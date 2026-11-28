import { NextRequest, NextResponse } from "next/server";
import supabaseAdmin from "@/lib/supabaseAdmin";
import { discoverInstagramAccounts, exchangeInstagramCode } from "@/lib/instagram/client";
import { getInstagramConfig } from "@/lib/instagram/config";
import { validateInstagramOAuthState } from "@/lib/instagram/oauth-state";
import { INSTAGRAM_OAUTH_COOKIE, instagramOAuthCookieOptions } from "@/lib/instagram/oauth-cookie";
import { createSupabaseServerClient } from "@/lib/supabase/server";

export const runtime = "nodejs";

function dashboardRedirect(request: NextRequest, key: string, value: string) {
  const appUrl = process.env.NEXT_PUBLIC_APP_URL?.trim()?.replace(/\/$/, "") || request.nextUrl.origin;
  const url = new URL("/dashboard/accounts", appUrl);
  url.searchParams.set(key, value);
  const response = NextResponse.redirect(url);
  response.cookies.set(INSTAGRAM_OAUTH_COOKIE, "", {
    ...instagramOAuthCookieOptions(),
    maxAge: 0,
    expires: new Date(0),
  });
  return response;
}

export async function GET(request: NextRequest) {
  const error = request.nextUrl.searchParams.get("error");
  if (error) {
    return dashboardRedirect(request, "instagram_error", "Authorization was cancelled or denied.");
  }

  try {
    const supabase = await createSupabaseServerClient();
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) return dashboardRedirect(request, "instagram_error", "Please sign in and reconnect Instagram.");

    const config = getInstagramConfig();
    const stateValid = validateInstagramOAuthState({
      state: request.nextUrl.searchParams.get("state"),
      cookieValue: request.cookies.get(INSTAGRAM_OAUTH_COOKIE)?.value,
      userId: user.id,
      secret: config.appSecret,
    });
    if (!stateValid) {
      return dashboardRedirect(request, "instagram_error", "The authorization session is invalid or expired.");
    }

    const code = request.nextUrl.searchParams.get("code");
    if (!code) return dashboardRedirect(request, "instagram_error", "Missing authorization code.");

    const token = await exchangeInstagramCode(code, config.redirectUri, config.appId, config.appSecret);
    const accounts = await discoverInstagramAccounts(token.access_token);
    if (!accounts.length) {
      return dashboardRedirect(request, "instagram_error", "No authorized Instagram professional accounts were returned.");
    }

    for (const account of accounts) {
      const { data: platformAccount, error: accountError } = await supabaseAdmin
        .from("platform_accounts")
        .upsert(
          {
            user_id: user.id,
            platform: "instagram",
            platform_account_id: account.id,
            display_name: account.name || account.username || "Instagram account",
            username: account.username || null,
            profile_picture_url: account.profile_picture_url || null,
            connection_status: "connected",
            token_type: token.token_type || "SYSTEM_USER",
            token_expires_at: token.expires_in
              ? new Date(Date.now() + token.expires_in * 1000).toISOString()
              : null,
            connected_at: new Date().toISOString(),
            disconnected_at: null,
            last_validated_at: new Date().toISOString(),
          },
          { onConflict: "user_id,platform,platform_account_id" },
        )
        .select("id")
        .single();
      if (accountError || !platformAccount) throw accountError || new Error("Account storage failed");

      const { error: credentialError } = await supabaseAdmin
        .from("platform_account_credentials")
        .upsert(
          {
            platform_account_id: platformAccount.id,
            user_id: user.id,
            platform: "instagram",
            access_token: token.access_token,
            token_type: token.token_type || "SYSTEM_USER",
            expires_at: token.expires_in
              ? new Date(Date.now() + token.expires_in * 1000).toISOString()
              : null,
          },
          { onConflict: "platform_account_id" },
        );
      if (credentialError) throw credentialError;
    }

    return dashboardRedirect(request, "instagram", "connected");
  } catch {
    console.error("Instagram OAuth callback failed");
    return dashboardRedirect(
      request,
      "instagram_error",
      "Instagram connection failed. Confirm the approved database migration and Meta configuration.",
    );
  }
}

