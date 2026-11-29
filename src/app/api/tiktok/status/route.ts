import { NextRequest, NextResponse } from "next/server";
import supabaseAdmin from "@/lib/supabaseAdmin";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { sanitizeTikTokError } from "@/lib/tiktok/client";
import { reconcileTikTokPost } from "@/lib/tiktok/reconcile";

export async function POST(request: NextRequest) {
  const client = await createSupabaseServerClient(); const { data: { user } } = await client.auth.getUser(); if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { postId } = await request.json().catch(() => ({}));
  const { data: post } = await supabaseAdmin.from("posts").select("id,user_id,platform_account_id,provider_post_id,publishing_mode,tiktok_settings").eq("id", postId || "").eq("user_id", user.id).eq("platform", "tiktok").maybeSingle();
  if (!post?.provider_post_id || !post.platform_account_id) return NextResponse.json({ error: "TikTok delivery receipt not found" }, { status: 404 });
  try { return NextResponse.json(await reconcileTikTokPost(post as any)); }
  catch (error) { const safe = sanitizeTikTokError(error); return NextResponse.json({ error: safe.message }, { status: safe.rate_limited ? 429 : 400 }); }
}
