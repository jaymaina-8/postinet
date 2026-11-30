import { NextRequest, NextResponse } from "next/server";
import supabaseAdmin from "@/lib/supabaseAdmin";
import { InstagramProviderError } from "@/lib/instagram/client";
import { publishInstagramPost } from "@/lib/instagram/publish";
import { InstagramMediaInput } from "@/lib/instagram/validation";
import { publishingUnavailable } from "@/lib/publishing-policy";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { getProviderCredential } from "@/lib/provider-credentials";

export async function POST(request: NextRequest) {
  const unavailable = publishingUnavailable();
  if (unavailable) return unavailable;
  const supabase = await createSupabaseServerClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const body = await request.json().catch(() => null) as null | {
    postId?: string;
    accountId?: string;
    caption?: string;
    media?: InstagramMediaInput[];
  };
  if (!body?.postId || !body.accountId || !Array.isArray(body.media)) {
    return NextResponse.json({ error: "postId, accountId and media are required" }, { status: 400 });
  }

  const { data: account } = await supabaseAdmin
    .from("platform_accounts")
    .select("id,platform_account_id,connection_status")
    .eq("id", body.accountId).eq("user_id", user.id).eq("platform", "instagram")
    .maybeSingle();
  if (!account || account.connection_status !== "connected") {
    return NextResponse.json({ error: "Instagram account is unavailable" }, { status: 403 });
  }
  let credential;
  try {
    credential = await getProviderCredential({ userId: user.id, platform: "instagram", destinationId: account.platform_account_id });
  } catch {
    return NextResponse.json({ error: "Instagram account must be reconnected" }, { status: 409 });
  }

  const { data: claimed } = await supabaseAdmin.from("posts").update({
    status: "publishing",
    provider_status: "creating_container",
    error_message: null,
  }).eq("id", body.postId).eq("user_id", user.id).eq("platform", "instagram")
    .eq("platform_account_id", account.platform_account_id).eq("published_once", false)
    .in("status", ["draft", "scheduled", "failed"]).select("id").maybeSingle();
  if (!claimed) return NextResponse.json({ error: "Post was already claimed or published" }, { status: 409 });

  try {
    const receipt = await publishInstagramPost({
      accountId: account.platform_account_id,
      accessToken: credential.accessToken,
      caption: body.caption || "",
      media: body.media,
    });
    await supabaseAdmin.from("posts").update({
      status: "published",
      provider_status: "published",
      published_once: true,
      published_at: new Date().toISOString(),
      posted_at: new Date().toISOString(),
      provider_post_id: receipt.providerMediaId,
      platform_post_id: receipt.providerMediaId,
      provider_container_id: receipt.containerId,
      provider_receipt: receipt,
    }).eq("id", body.postId).eq("user_id", user.id);
    return NextResponse.json(receipt);
  } catch (caught) {
    const providerError = caught instanceof InstagramProviderError ? caught : null;
    await supabaseAdmin.from("posts").update({
      status: providerError?.ambiguous ? "publishing" : "failed",
      provider_status: providerError?.ambiguous ? "outcome_unknown" : "failed",
      error_message: caught instanceof Error ? caught.message : "Instagram publishing failed",
      provider_receipt: providerError ? {
        code: providerError.code,
        subcode: providerError.subcode,
        transient: providerError.transient,
        rate_limited: providerError.rateLimited,
        ambiguous: providerError.ambiguous,
      } : null,
    }).eq("id", body.postId).eq("user_id", user.id);
    return NextResponse.json(
      { error: caught instanceof Error ? caught.message : "Instagram publishing failed", ambiguous: providerError?.ambiguous || false },
      { status: providerError?.rateLimited ? 429 : 502 },
    );
  }
}
