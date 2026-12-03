import { NextRequest, NextResponse } from "next/server";
import supabaseAdmin from "@/lib/supabaseAdmin";
import { PLATFORMS } from "@/lib/platforms";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { fetchYouTubeChannel, refreshYouTubeAccessToken, YouTubeRefreshError } from "@/lib/youtube/client";
import { getProviderCredential, updateOwnedYouTubeCredential } from "@/lib/provider-credentials";

export async function GET(req: NextRequest) {
  const supabase = await createSupabaseServerClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { data, error } = await supabaseAdmin.from("platform_accounts")
    .select("id,platform,platform_account_id,display_name,profile_picture_url,connection_status,token_expires_at,created_at")
    .eq("user_id", user.id).eq("platform", PLATFORMS.YOUTUBE)
    .order("created_at", { ascending: false });
  if (error) return NextResponse.json({ error: "Unable to load YouTube channels" }, { status: 500 });
  if (req.nextUrl.searchParams.get("validate") === "1") {
    for (const account of data || []) {
      let credential;
      try {
        credential = await getProviderCredential({ userId: user.id, platform: "youtube", destinationId: account.platform_account_id });
      } catch {
        account.connection_status = "reconnect_required";
        continue;
      }
      if (!credential.refreshToken) {
        account.connection_status = "reconnect_required";
        continue;
      }
      try {
        const refreshed = await refreshYouTubeAccessToken(credential.refreshToken);
        const channel = await fetchYouTubeChannel(refreshed.accessToken);
        if (channel.id !== account.platform_account_id) throw new Error("YouTube channel mismatch");
        const expiresAt = new Date(Date.now() + refreshed.expiresIn * 1000).toISOString();
        await updateOwnedYouTubeCredential(user.id, credential, {
          access_token: refreshed.accessToken,
          ...(refreshed.refreshToken ? { refresh_token: refreshed.refreshToken } : {}),
          token_expires_at: expiresAt,
          connection_status: "connected",
          display_name: channel.title,
          profile_picture_url: channel.thumbnailUrl,
          last_validated_at: new Date().toISOString(),
        });
        account.connection_status = "connected";
        account.token_expires_at = expiresAt;
        account.display_name = channel.title;
        account.profile_picture_url = channel.thumbnailUrl;
      } catch (error) {
        if (error instanceof YouTubeRefreshError && error.reconnectRequired) {
          try {
            await updateOwnedYouTubeCredential(user.id, credential, { connection_status: "reconnect_required" });
            account.connection_status = "reconnect_required";
          } catch {
            // A newer connection has already replaced this snapshot.
          }
        }
      }
    }
  }
  return NextResponse.json({
    accounts: (data || []).map((account) => ({ ...account, connected: account.connection_status !== "reconnect_required" })),
  });
}

/** DELETE: Disconnect one owned YouTube channel. */
export async function DELETE(req: NextRequest) {
  const supabase = await createSupabaseServerClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const accountId = req.nextUrl.searchParams.get("accountId");
  if (!accountId) return NextResponse.json({ error: "accountId is required" }, { status: 400 });
  const { error } = await supabaseAdmin
    .from("platform_accounts")
    .delete()
    .match({ id: accountId, user_id: user.id, platform: PLATFORMS.YOUTUBE });

  if (error) {
    return NextResponse.json({ error: "The request could not be completed." }, { status: 500 });
  }

  return NextResponse.json({ success: true });
}





























