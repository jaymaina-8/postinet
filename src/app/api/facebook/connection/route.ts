import { NextRequest, NextResponse } from "next/server";
import supabaseAdmin from "@/lib/supabaseAdmin";
import { PLATFORMS } from "@/lib/platforms";
import { createSupabaseServerClient } from "@/lib/supabase/server";

/**
 * GET: Check Facebook connection status
 * Returns the Facebook connection details if connected
 */
export async function GET(req: NextRequest) {
  const supabase = await createSupabaseServerClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { data, error } = await supabaseAdmin
    .from("connected_accounts")
    .select("id, platform, platform_username, facebook_page_name, facebook_page_id, created_at, expires_at")
    .eq("user_id", user.id)
    .eq("platform", PLATFORMS.FACEBOOK)
    .not("facebook_page_access_token", "is", null)
    .order("created_at", { ascending: false });

  if (error && error.code !== 'PGRST116') { // PGRST116 = no rows returned
    return NextResponse.json({ error: error.message }, { status: 500 });
  }

  const accounts = (data || []).map((account) => ({
    ...account,
    connected: !account.expires_at || account.expires_at > Date.now(),
    profile_picture_url: `/api/facebook/picture?accountId=${encodeURIComponent(account.id)}`,
  }));
  return NextResponse.json({ connected: accounts.some((account) => account.connected), accounts });
}

/**
 * DELETE: Disconnect Facebook account
 * Removes the Facebook connection from connected_accounts
 */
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
    .from("connected_accounts")
    .delete()
    .match({ id: accountId, user_id: user.id, platform: PLATFORMS.FACEBOOK });

  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }

  return NextResponse.json({ success: true });
}

























