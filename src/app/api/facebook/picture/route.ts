import { NextRequest, NextResponse } from "next/server";
import supabaseAdmin from "@/lib/supabaseAdmin";
import { createSupabaseServerClient } from "@/lib/supabase/server";

export async function GET(request: NextRequest) {
  const supabase = await createSupabaseServerClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const accountId = request.nextUrl.searchParams.get("accountId");
  if (!accountId) return NextResponse.json({ error: "accountId is required" }, { status: 400 });
  const { data: account } = await supabaseAdmin.from("connected_accounts")
    .select("facebook_page_id,facebook_page_access_token")
    .eq("id", accountId).eq("user_id", user.id).eq("platform", "facebook").maybeSingle();
  if (!account?.facebook_page_id || !account.facebook_page_access_token) {
    return NextResponse.json({ error: "Facebook Page not found" }, { status: 404 });
  }
  const url = new URL(`https://graph.facebook.com/v18.0/${encodeURIComponent(account.facebook_page_id)}/picture`);
  url.searchParams.set("type", "normal");
  url.searchParams.set("access_token", account.facebook_page_access_token);
  const image = await fetch(url, { redirect: "follow" });
  if (!image.ok || !image.body) return NextResponse.json({ error: "Picture unavailable" }, { status: 502 });
  return new NextResponse(image.body, {
    headers: { "Content-Type": image.headers.get("content-type") || "image/jpeg", "Cache-Control": "private, max-age=3600" },
  });
}
