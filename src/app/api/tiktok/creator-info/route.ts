import { limitApi } from "@/lib/api-limits";
import { NextRequest, NextResponse } from "next/server";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { getTikTokCredential } from "@/lib/tiktok/account";
import { logTikTokError, queryTikTokCreatorInfo } from "@/lib/tiktok/client";
import supabaseAdmin from "@/lib/supabaseAdmin";
import { getTikTokModeCapabilities, tikTokPublicPostingAllowed } from "@/lib/tiktok/config";

export async function GET(request: NextRequest) {
  const client = await createSupabaseServerClient(); const { data: { user } } = await client.auth.getUser(); if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const limited = limitApi("tiktok/creator-info", user.id, 15);
  if (limited) return limited;
  const accountId = request.nextUrl.searchParams.get("accountId"); if (!accountId) return NextResponse.json({ error: "accountId is required" }, { status: 400 });
  try {
    const credential = await getTikTokCredential(user.id, accountId);
    const capabilities = getTikTokModeCapabilities(credential.scopes);
    if (!capabilities.direct.available) return NextResponse.json({ creator: null, capabilities });
    const creator = (await queryTikTokCreatorInfo(credential.accessToken)).data;
    const now = new Date().toISOString();
    const update = supabaseAdmin.from("platform_accounts")
      .update({ username: creator.creator_username || null, display_name: creator.creator_nickname || undefined, last_validated_at: now, updated_at: now })
      .eq("id", accountId).eq("user_id", user.id).eq("platform", "tiktok").eq("connection_status", "connected");
    const version = credential.account.updated_at;
    const { data: current } = await (version ? update.eq("updated_at", version) : update.is("updated_at", null)).select("id").maybeSingle();
    if (!current) return NextResponse.json({ error: "TikTok connection changed. Reload creator settings." }, { status: 409 });
    const audited = tikTokPublicPostingAllowed();
    const privacy = creator.privacy_level_options.filter((option) => audited || option === "SELF_ONLY");
    return NextResponse.json({ creator: { ...creator, privacy_level_options: privacy }, audited, capabilities });
  }
  catch (error) { const safe = logTikTokError(error, "creator_info"); return NextResponse.json({ error: safe.message }, { status: safe.reconnect_required ? 409 : safe.rate_limited ? 429 : 400 }); }
}
