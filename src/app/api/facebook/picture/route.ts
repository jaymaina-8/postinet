import { NextRequest, NextResponse } from "next/server";
import supabaseAdmin from "@/lib/supabaseAdmin";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { getProviderCredential } from "@/lib/provider-credentials";

export async function GET(request: NextRequest) {
  const supabase = await createSupabaseServerClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const accountId = request.nextUrl.searchParams.get("accountId");
  if (!accountId) return NextResponse.json({ error: "accountId is required" }, { status: 400 });
  const { data: account } = await supabaseAdmin.from("connected_accounts")
    .select("facebook_page_id")
    .eq("id", accountId).eq("user_id", user.id).eq("platform", "facebook").maybeSingle();
  if (!account?.facebook_page_id) {
    return NextResponse.json({ error: "Facebook Page not found" }, { status: 404 });
  }
  let credential;
  try {
    credential = await getProviderCredential({ userId: user.id, platform: "facebook", destinationId: account.facebook_page_id });
  } catch {
    return NextResponse.json({ error: "Facebook Page not found" }, { status: 404 });
  }
  const url = new URL(`https://graph.facebook.com/v18.0/${encodeURIComponent(account.facebook_page_id)}/picture`);
  url.searchParams.set("type", "normal");
  const image = await fetch(url, {
    headers: { Authorization: `Bearer ${credential.accessToken}` },
    redirect: "follow", signal: AbortSignal.timeout(8_000),
  }).catch(() => null);
  const type = image?.headers.get("content-type")?.split(";")[0];
  if (!image?.ok || !image.body || !type || !["image/jpeg", "image/png", "image/webp", "image/gif"].includes(type)) {
    return NextResponse.json({ error: "Picture unavailable" }, { status: 502 });
  }
  return new NextResponse(image.body, {
    headers: { "Content-Type": type, "Cache-Control": "private, max-age=3600", "X-Content-Type-Options": "nosniff" },
  });
}
