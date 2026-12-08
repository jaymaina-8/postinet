import { limitApi } from "@/lib/api-limits";
import { NextRequest, NextResponse } from "next/server";
import supabaseAdmin from "@/lib/supabaseAdmin";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { logTikTokError } from "@/lib/tiktok/client";
import { reconcileTikTokPost, tikTokReconciliationFields } from "@/lib/tiktok/reconcile";

export async function POST(request: NextRequest) {
  const client = await createSupabaseServerClient(); const { data: { user } } = await client.auth.getUser(); if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const limited = limitApi("tiktok/status", user.id, 25);
  if (limited) return limited;
  const { postId } = await request.json().catch(() => ({}));
  const { data: post } = await supabaseAdmin.from("posts").select(tikTokReconciliationFields).eq("id", postId || "").eq("user_id", user.id).eq("platform", "tiktok").maybeSingle();
  if (!post?.provider_post_id || !post.platform_account_id) return NextResponse.json({ error: "TikTok delivery receipt not found" }, { status: 404 });
  try { return NextResponse.json(await reconcileTikTokPost(post as any)); }
  catch (error) { const safe = logTikTokError(error, "status_fetch", { post_id: postId || null }); return NextResponse.json({ error: safe.message }, { status: safe.rate_limited ? 429 : safe.reconnect_required ? 409 : 400 }); }
}
