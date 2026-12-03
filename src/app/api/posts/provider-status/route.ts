import { limitApi } from "@/lib/api-limits";
import { NextRequest, NextResponse } from "next/server";
import db from "@/lib/supabaseAdmin";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { metaPublicationFields, reconcileMetaPublication } from "@/lib/meta-publication";

export async function POST(request: NextRequest) {
  const client = await createSupabaseServerClient();
  const { data: { user } } = await client.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const limited = limitApi("posts/provider-status", user.id, 25);
  if (limited) return limited;
  const body = await request.json().catch(() => null);
  if (typeof body?.postId !== "string") return NextResponse.json({ error: "postId is required" }, { status: 400 });
  const { data: post } = await db.from("posts").select(metaPublicationFields)
    .eq("id", body.postId).eq("user_id", user.id).in("platform", ["facebook", "instagram"]).maybeSingle();
  if (!post) return NextResponse.json({ error: "Publication not found." }, { status: 404 });
  if (post.status !== "publishing") return NextResponse.json({ status: post.status });
  try {
    return NextResponse.json(await reconcileMetaPublication(post));
  } catch {
    return NextResponse.json({ error: "Could not verify publication. Check the connection and provider, then refresh status." }, { status: 409 });
  }
}
