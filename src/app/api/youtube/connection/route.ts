import { NextRequest, NextResponse } from "next/server";
import supabaseAdmin from "@/lib/supabaseAdmin";
import { PLATFORMS } from "@/lib/platforms";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { fetchYouTubeChannel, refreshYouTubeAccessToken } from "@/lib/youtube/client";

export async function GET(req: NextRequest) {
  const supabase = await createSupabaseServerClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { data, error } = await supabaseAdmin.from("platform_accounts")
    .select("id,platform,platform_account_id,display_name,profile_picture_url,connection_status,token_expires_at,created_at,refresh_token")
    .eq("user_id", user.id).eq("platform", PLATFORMS.YOUTUBE)
    .order("created_at", { ascending: false });
  if (error) return NextResponse.json({ error: "Unable to load YouTube channels" }, { status: 500 });
  if (req.nextUrl.searchParams.get("validate") === "1") {
    for (const account of data || []) {
      if (!account.refresh_token) {
        account.connection_status = "reconnect_required";
        continue;
      }
      try {
        const refreshed = await refreshYouTubeAccessToken(account.refresh_token);
        const channel = await fetchYouTubeChannel(refreshed.accessToken);
        account.connection_status = "connected";
        account.token_expires_at = new Date(Date.now() + refreshed.expiresIn * 1000).toISOString();
        await supabaseAdmin.from("platform_accounts").update({
          access_token: refreshed.accessToken,
          token_expires_at: account.token_expires_at,
          connection_status: "connected",
          display_name: channel.title,
          profile_picture_url: channel.thumbnailUrl,
          last_validated_at: new Date().toISOString(),
        }).eq("id", account.id).eq("user_id", user.id);
        account.display_name = channel.title;
        account.profile_picture_url = channel.thumbnailUrl;
      } catch {
        account.connection_status = "reconnect_required";
        await supabaseAdmin.from("platform_accounts").update({ connection_status: "reconnect_required" })
          .eq("id", account.id).eq("user_id", user.id);
      }
    }
  }
  return NextResponse.json({
    accounts: (data || []).map(({ refresh_token: _refreshToken, ...account }) => ({
      ...account, connected: account.connection_status !== "reconnect_required",
    })),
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
    return NextResponse.json({ error: error.message }, { status: 500 });
  }

  return NextResponse.json({ success: true });
}





























