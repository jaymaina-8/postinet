import supabaseAdmin from "@/lib/supabaseAdmin";
import { getTikTokCredential } from "./account.ts";
import { fetchTikTokStatus, logTikTokError, sanitizeTikTokError, TikTokProviderError } from "./client.ts";
import { mapTikTokPublicationState } from "@/lib/publication-status";

export const tikTokReconciliationFields = "id,user_id,platform_account_id,provider_post_id,publishing_mode,tiktok_settings,provider_status,provider_receipt,status,updated_at";
export type TikTokReconciliationPost = { id: string; user_id: string; platform_account_id: string; provider_post_id: string; publishing_mode?: string | null; tiktok_settings?: { mode?: string } | null; provider_status: string | null; provider_receipt: Record<string, unknown> & { tiktok?: Record<string, unknown> }; status: string; updated_at: string | null };
export async function reconcileTikTokPost(post: TikTokReconciliationPost) {
  if (post.status !== "publishing") return { status: post.status, transitioned: false };
  const ownedCheck = (values: Record<string, unknown>) => supabaseAdmin.from("posts").update(values)
    .eq("id", post.id).eq("user_id", post.user_id).eq("platform", "tiktok")
    .eq("platform_account_id", post.platform_account_id).eq("provider_post_id", post.provider_post_id).eq("status", "publishing");
  const checkedAt = new Date().toISOString();
  const claim = ownedCheck({ provider_last_checked_at: checkedAt, updated_at: checkedAt });
  const { data: checked, error: claimError } = await (post.updated_at ? claim.eq("updated_at", post.updated_at) : claim.is("updated_at", null)).select("updated_at").maybeSingle();
  if (claimError || !checked) throw new Error("TikTok status changed during this check. Refresh History.");
  const { data: account } = await supabaseAdmin.from("platform_accounts").select("id,username").eq("user_id", post.user_id).eq("platform", "tiktok").eq("platform_account_id", post.platform_account_id).maybeSingle();
  if (!account) throw new Error("TikTok destination is unavailable");
  const credential = await getTikTokCredential(post.user_id, account.id);
  const result = (await fetchTikTokStatus(credential.accessToken, post.provider_post_id)).data;
  const mode = post.publishing_mode || post.tiktok_settings?.mode;
  const mapped = mapTikTokPublicationState(result.status, mode, post.provider_status);
  const status = mapped === "published" ? "published" : mapped === "failed" ? "failed" : "publishing";
  const publicId = result.publicaly_available_post_id?.[0]?.toString() || null;
  const providerUrl = publicId && account.username ? `https://www.tiktok.com/@${encodeURIComponent(account.username)}/video/${encodeURIComponent(publicId)}` : null;
  const now = new Date().toISOString();
  let failureMessage: string | null = null;
  if (mapped === "failed") {
    const failure = new TikTokProviderError("TikTok rejected the publication.", { code: result.fail_reason || null, status: 400, operation: "status_fetch" });
    failureMessage = sanitizeTikTokError(failure).message;
    logTikTokError(failure, "status_fetch", { post_id: post.id });
  }
  const update = ownedCheck({ status, published_once: status !== "failed", provider_status: mapped, platform_post_id: publicId || post.provider_post_id, posted_at: mapped === "published" ? now : null, published_at: mapped === "published" ? now : null, error_message: failureMessage, provider_last_checked_at: now, provider_receipt: { ...post.provider_receipt, tiktok: { ...post.provider_receipt?.tiktok, publish_id: post.provider_post_id, mode, status: result.status, fail_reason: result.fail_reason || null, public_post_ids: result.publicaly_available_post_id || [], provider_url: providerUrl, uploaded_bytes: result.uploaded_bytes, downloaded_bytes: result.downloaded_bytes } }, updated_at: now });
  const { data: updated, error } = await update.eq("updated_at", checked.updated_at).select("id").maybeSingle();
  if (error || !updated) throw new Error("TikTok status changed during this check. Refresh History.");
  return { providerStatus: result.status, status: mapped, publicPostId: publicId, providerUrl, transitioned: mapped === "published" };
}
