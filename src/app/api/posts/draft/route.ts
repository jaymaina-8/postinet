import { boundedBody, limitApi } from "@/lib/api-limits";
import { NextRequest, NextResponse } from "next/server";
import { isValidPlatform } from "@/lib/platforms";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import supabaseAdmin from "@/lib/supabaseAdmin";
import { ownedMediaUrl } from "@/lib/owned-media";
import { getTikTokCredential } from "@/lib/tiktok/account";
import { getTikTokModeCapabilities, tikTokPublicPostingAllowed } from "@/lib/tiktok/config";
import { assertTikTokVideoDuration, inspectTrustedTikTokVideo } from "@/lib/tiktok/media";
import { logTikTokError, queryTikTokCreatorInfo } from "@/lib/tiktok/client";
import { type TikTokSettings, validateTikTokDirectSettings } from "@/lib/tiktok/validation";
import { tiktokSignal } from "@/lib/tiktok/deadline";

const fields = "id,platform,platform_account_id,content,title,description,visibility,yt_upload_type,media_url,media_type,media_items";
const tiktokFields = `${fields},publishing_mode,tiktok_settings` as const;
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const reply = (error: string, status: number) => NextResponse.json({ error }, { status });

function draftQuery<Projection extends string>(userId: string, id: string, projection: Projection) {
  return supabaseAdmin.from("posts").select(projection)
    .eq("id", id).eq("user_id", userId).eq("status", "draft")
    .eq("published_once", false).is("posted_at", null).is("scheduled_at", null)
    .is("published_at", null).is("provider_post_id", null).is("platform_post_id", null);
}

export async function GET(request: NextRequest) {
  const client = await createSupabaseServerClient();
  const { data: { user } } = await client.auth.getUser();
  if (!user) return reply("Sign in to open a draft.", 401);
  const id = request.nextUrl.searchParams.get("id") ?? "";
  if (!uuid.test(id)) return reply("Invalid draft ID.", 400);
  const { data, error } = await draftQuery(user.id, id, fields).maybeSingle();
  if (error) return reply("Could not load draft.", 500);
  if (!data) return reply("Draft not found.", 404);
  if (data.platform === "tiktok") {
    const result = await draftQuery(user.id, id, tiktokFields).maybeSingle();
    if (result.error) return reply("Could not load TikTok draft.", 500);
    if (!result.data) return reply("Draft not found.", 404);
    return NextResponse.json({ draft: result.data });
  }
  return NextResponse.json({ draft: data });
}

export async function PUT(request: NextRequest) {
  const client = await createSupabaseServerClient();
  const { data: { user } } = await client.auth.getUser();
  if (!user) return reply("Sign in to save a draft.", 401);
  const body = await boundedBody(request, 128 * 1024)
      .then((bytes) => JSON.parse(new TextDecoder().decode(bytes))).catch(() => null);
  if (!body || typeof body.id !== "string" || !uuid.test(body.id) ||
      typeof body.platform !== "string" || !isValidPlatform(body.platform) ||
      typeof body.accountId !== "string" || !body.accountId || body.accountId.length > 128 ||
      typeof body.editing !== "boolean") {
    return reply("Choose a valid draft and destination.", 400);
  }
  const { id, platform, accountId, editing } = body;
  const preparingTikTok = platform === "tiktok" && body.prepareDelivery === true;
  if (preparingTikTok) {
    const limited = limitApi("tiktok-draft-validation", user.id, 6);
    if (limited) return limited;
  }
  const preflight = preparingTikTok ? tiktokSignal(65_000, request.signal) : undefined;
  if (body.prepareDelivery === true && editing) return reply("Use a new post for delivery.", 400);
  const accountTable = platform === "facebook" ? "connected_accounts" : "platform_accounts";
  const accountColumn = platform === "facebook" ? "facebook_page_id" : "platform_account_id";
  let accountQuery = supabaseAdmin.from(accountTable).select("id")
    .eq("user_id", user.id).eq("platform", platform).eq(accountColumn, accountId);
  if (platform === "instagram" || platform === "tiktok") accountQuery = accountQuery.eq("connection_status", "connected");
  const { data: account, error: accountError } = await (preflight ? accountQuery.abortSignal(tiktokSignal(8_000, preflight)) : accountQuery).maybeSingle();
  if (accountError) return reply("Could not verify the destination.", 500);
  if (!account) return reply("Destination is unavailable.", 404);

  if (!Array.isArray(body.media) || body.media.length > (platform === "instagram" ? 10 : platform === "youtube" ? 2 : 1)) {
    return reply("Invalid media selection.", 400);
  }
  const media: Array<{ url: string; type: "image" | "video"; role?: "thumbnail" }> = [];
  for (const item of body.media) {
    if (!item || typeof item.url !== "string" || item.url.length > 4096 ||
        (item.type !== "image" && item.type !== "video")) return reply("Invalid draft media.", 400);
    const url = ownedMediaUrl(item.url, user.id);
    if (!url) return reply("Choose media uploaded to your Postinet account.", 400);
    media.push({ url: url.href, type: item.type, ...(platform === "youtube" && item.type === "image" ? { role: "thumbnail" as const } : {}) });
  }
  const strings = [body.caption, body.title, body.description];
  if (strings.some((value) => typeof value !== "string" || value.length > 20_000)) {
    return reply("Invalid draft text.", 400);
  }
  const youtube = platform === "youtube";
  const tiktok = platform === "tiktok";
  const deliveryConsent = tiktok && body.prepareDelivery === true && body.tiktokSettings?.consent === true;
  if (youtube && new Set(media.map((item) => item.type)).size !== media.length) return reply("Choose one video and one thumbnail.", 400);
  if (tiktok && (media.length > 1 || media.some((item) => item.type !== "video"))) return reply("TikTok drafts support one video.", 400);
  const tiktokSettings: TikTokSettings | null = tiktok && body.tiktokSettings && typeof body.tiktokSettings === "object" ? {
    mode: body.tiktokSettings.mode === "direct" ? "direct" : "inbox",
    privacyLevel: typeof body.tiktokSettings.privacyLevel === "string" ? body.tiktokSettings.privacyLevel : null,
    allowComment: Boolean(body.tiktokSettings.allowComment), allowDuet: Boolean(body.tiktokSettings.allowDuet), allowStitch: Boolean(body.tiktokSettings.allowStitch),
    commercialContent: body.tiktokSettings.commercialContent === true,
    brandContent: body.tiktokSettings.commercialContent === true && body.tiktokSettings.brandContent === true,
    brandOrganic: body.tiktokSettings.commercialContent === true && body.tiktokSettings.brandOrganic === true,
    isAigc: body.tiktokSettings.isAigc === true,
    musicUsageConfirmed: Boolean(body.tiktokSettings.musicUsageConfirmed), consent: deliveryConsent,
    videoDurationSec: Number.isFinite(body.tiktokSettings.videoDurationSec) && body.tiktokSettings.videoDurationSec > 0
      ? Math.round(body.tiktokSettings.videoDurationSec * 1000) / 1000 : null,
  } : null;
  const primary = youtube ? media.find((item) => item.type === "video") : media[0];
  if (tiktok && body.prepareDelivery === true) {
    const mode = tiktokSettings?.mode ?? "inbox";
    let credential;
    try { credential = await getTikTokCredential(user.id, account.id, preflight); }
    catch { return reply("Reconnect TikTok before publishing or scheduling.", 409); }
    const capability = getTikTokModeCapabilities(credential.scopes)[mode];
    if (!capability.available) return reply(capability.reason || "This TikTok delivery mode is unavailable.", 503);
    if (!primary?.url) return reply("TikTok requires one video.", 400);
    try {
      if (mode === "direct" && tiktokSettings) {
        const creator = (await queryTikTokCreatorInfo(credential.accessToken, tiktokSignal(12_000, preflight))).data;
        validateTikTokDirectSettings(tiktokSettings, creator, tikTokPublicPostingAllowed());
        await inspectTrustedTikTokVideo(primary.url, user.id, async (video) => {
          assertTikTokVideoDuration(video, creator.max_video_post_duration_sec ?? NaN);
        }, preflight);
      } else {
        await inspectTrustedTikTokVideo(primary.url, user.id, async () => {}, preflight);
      }
    }
    catch (error) { return reply(logTikTokError(error, "delivery_preflight", { mode }).message, 400); }
  }
  const content = {
    content: youtube ? null : body.caption,
    title: youtube ? body.title : null,
    description: youtube ? body.description : null,
    visibility: youtube && ["private", "public", "unlisted"].includes(body.visibility) ? body.visibility : youtube ? "private" : null,
    yt_upload_type: youtube ? (body.uploadType === "shorts" ? "shorts" : "video") : null,
    media_url: primary?.url ?? null,
    media_type: primary?.type ?? null,
    media_items: platform === "instagram" || platform === "youtube" ? media : null,
    ...(tiktok ? {
      publishing_mode: tiktokSettings?.mode ?? null,
      publishing_consent_at: deliveryConsent ? new Date().toISOString() : null,
      tiktok_settings: tiktokSettings,
    } : {}),
  };

  if (!editing) {
    // A retry uses the same primary key. The conflict path never overwrites another row.
    const insert = supabaseAdmin.from("posts").upsert({
      ...content, id, user_id: user.id, platform, platform_account_id: accountId,
      status: "draft", scheduled_at: null, posted_at: null, published_at: null, published_once: false,
    }, { onConflict: "id", ignoreDuplicates: true }).select("id");
    const { data, error } = await (preflight ? insert.abortSignal(tiktokSignal(8_000, preflight)) : insert).maybeSingle();
    if (error) return reply("Could not save draft.", 500);
    if (data) return NextResponse.json({ id: data.id }, { status: 201 });
    // If the original response was lost, update only the matching owned draft.
  }

  const update = supabaseAdmin.from("posts").update({ ...content, updated_at: new Date().toISOString() })
    .eq("id", id).eq("user_id", user.id).eq("platform", platform).eq("platform_account_id", accountId)
    .eq("status", "draft").eq("published_once", false).is("scheduled_at", null)
    .is("posted_at", null).is("published_at", null).is("provider_post_id", null)
    .is("platform_post_id", null).select("id");
  const { data, error } = await (preflight ? update.abortSignal(tiktokSignal(8_000, preflight)) : update).maybeSingle();
  if (error) return reply("Could not update draft.", 500);
  if (!data) return reply("Draft is unavailable for editing.", editing ? 404 : 409);
  return NextResponse.json({ id: data.id });
}

export async function DELETE(request: NextRequest) {
  const client = await createSupabaseServerClient();
  const { data: { user } } = await client.auth.getUser();
  if (!user) return reply("Sign in to delete a draft.", 401);
  const id = request.nextUrl.searchParams.get("id") ?? "";
  if (!uuid.test(id)) return reply("Invalid draft ID.", 400);
  const { data, error } = await supabaseAdmin.from("posts").delete()
    .eq("id", id).eq("user_id", user.id).eq("status", "draft").eq("published_once", false)
    .is("scheduled_at", null).is("posted_at", null).is("published_at", null)
    .is("provider_post_id", null).is("platform_post_id", null).is("youtube_video_id", null)
    .select("id").maybeSingle();
  if (error) return reply("Could not delete the draft.", 500);
  return data ? NextResponse.json({ deleted: true }) : reply("Draft is unavailable for deletion.", 404);
}
