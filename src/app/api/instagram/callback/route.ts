import { NextRequest, NextResponse } from "next/server";
import supabaseAdmin from "@/lib/supabaseAdmin";
import { discoverInstagramAccounts, exchangeInstagramCode } from "@/lib/instagram/client";
import { getInstagramConfig } from "@/lib/instagram/config";
import { validateInstagramOAuthState } from "@/lib/instagram/oauth-state";
import { INSTAGRAM_OAUTH_COOKIE, instagramOAuthCookieOptions } from "@/lib/instagram/oauth-cookie";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { upsertProviderCredential } from "@/lib/provider-credentials";
import { validateProviderRedirectUri } from "@/lib/oauth/flow";

export const runtime = "nodejs";

function dashboardRedirect(request: NextRequest, key: string, value: string) {
  const url = new URL("/dashboard/accounts", request.nextUrl.origin);
  url.searchParams.set(key, value);
  const response = NextResponse.redirect(url);
  response.cookies.set(INSTAGRAM_OAUTH_COOKIE, "", {
    ...instagramOAuthCookieOptions(),
    maxAge: 0,
    expires: new Date(0),
  });
  response.headers.set("Cache-Control", "no-store");
  return response;
}

export async function GET(request: NextRequest) {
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
    if (request.nextUrl.searchParams.has("error")) {
      return dashboardRedirect(request, "instagram_error", "Authorization was cancelled or denied.");
    }

    const code = request.nextUrl.searchParams.get("code");
    if (!code) return dashboardRedirect(request, "instagram_error", "Missing authorization code.");

    const redirectUri = validateProviderRedirectUri(config.redirectUri, request.nextUrl.origin, "/api/instagram/callback");
    const token = await exchangeInstagramCode(code, redirectUri, config.appId, config.appSecret);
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
            updated_at: new Date().toISOString(),
            last_validated_at: new Date().toISOString(),
          },
          { onConflict: "user_id,platform,platform_account_id" },
        )
        .select("id")
        .single();
      if (accountError || !platformAccount) throw accountError || new Error("Account storage failed");

      await upsertProviderCredential({
        userId: user.id,
        platform: "instagram",
        accountKind: "platform_account",
        accountRecordId: platformAccount.id,
        accessToken: token.access_token,
        tokenType: token.token_type || "SYSTEM_USER",
        expiresAt: token.expires_in ? new Date(Date.now() + token.expires_in * 1000).toISOString() : null,
      });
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

