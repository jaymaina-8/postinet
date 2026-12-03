import { limitApi } from "@/lib/api-limits";
import { NextRequest, NextResponse } from "next/server";
import db from "@/lib/supabaseAdmin";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { reconcileYouTube, reconciliationFields } from "@/lib/youtube/reconcile";
import { assertThumbnailUrl } from "@/lib/youtube/upload";
import { publishingUnavailable } from "@/lib/publishing-policy";
import { youtubeVideoId } from "@/lib/youtube/post-state";

export async function POST(request: NextRequest) {
  const client = await createSupabaseServerClient();
  const { data: { user } } = await client.auth.getUser();
  if (!user) return NextResponse.json({ error: "Sign in to manage YouTube posts." }, { status: 401 });
  const limited = limitApi("youtube/status", user.id, 25);
  if (limited) return limited;
  const body = await request.json().catch(() => null);
  if (!body || typeof body.id !== "string") return NextResponse.json({ error: "Choose a post." }, { status: 400 });
  if (body.retry || body.thumbnail !== undefined) {
    const unavailable = publishingUnavailable();
    if (unavailable) return unavailable;
  }
  const { data: post, error } = await db.from("posts").select(reconciliationFields)
    .eq("id", body.id).eq("user_id", user.id).eq("platform", "youtube").maybeSingle();
  if (error || !post) return NextResponse.json({ error: "YouTube post is unavailable." }, { status: error ? 500 : 404 });
  try {
    const replacement = body.thumbnail === null ? null : body.thumbnail === undefined ? undefined
      : assertThumbnailUrl(body.thumbnail, user.id).href;
    if (post.status === "scheduled" && replacement !== undefined && !youtubeVideoId(post)) {
      const media = (Array.isArray(post.media_items) ? post.media_items : []).filter((item) => item?.type !== "image");
      if (replacement) media.push({ type: "image", role: "thumbnail", url: replacement });
      const { data, error: updateError } = await db.from("posts").update({ media_items: media, updated_at: new Date().toISOString() })
        .eq("id", post.id).eq("user_id", user.id).eq("status", "scheduled")
        .eq("published_once", false).is("provider_post_id", null).select("id").maybeSingle();
      if (updateError || !data) throw new Error("The scheduled post changed. Refresh before editing.");
      return NextResponse.json({ status: "scheduled" });
    }
    const result = await reconcileYouTube(post, { manual: true, retry: body.retry === true, replacement });
    return NextResponse.json(result);
  } catch (caught) {
    return NextResponse.json({ error: "Could not update YouTube status. Check the connection and refresh the post." }, { status: 422 });
  }
}
