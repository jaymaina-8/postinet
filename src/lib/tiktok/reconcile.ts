import supabaseAdmin from "@/lib/supabaseAdmin";
import { getTikTokCredential } from "./account.ts";
import { fetchTikTokStatus } from "./client.ts";

export type TikTokReconciliationPost = { id: string; user_id: string; platform_account_id: string; provider_post_id: string; publishing_mode?: string | null; tiktok_settings?: { mode?: string } | null };
export async function reconcileTikTokPost(post: TikTokReconciliationPost) {
  const { data: account } = await supabaseAdmin.from("platform_accounts").select("id,username").eq("user_id", post.user_id).eq("platform", "tiktok").eq("platform_account_id", post.platform_account_id).maybeSingle();
  if (!account) throw new Error("TikTok destination is unavailable");
  const credential = await getTikTokCredential(post.user_id, account.id);
  const result = (await fetchTikTokStatus(credential.accessToken, post.provider_post_id)).data;
  const mode = post.publishing_mode || post.tiktok_settings?.mode;
  const mapped = result.status === "PUBLISH_COMPLETE" ? "published" : result.status === "SEND_TO_USER_INBOX" ? "awaiting_creator_action" : result.status === "FAILED" ? "failed" : result.status.startsWith("PROCESSING_") ? "processing" : "outcome_unknown";
  const status = mapped === "published" ? "published" : mapped === "failed" ? "failed" : "publishing";
  const publicId = result.publicaly_available_post_id?.[0]?.toString() || null;
  const providerUrl = publicId && account.username ? `https://www.tiktok.com/@${encodeURIComponent(account.username)}/video/${encodeURIComponent(publicId)}` : null;
  const now = new Date().toISOString();
  const { data: updated, error } = await supabaseAdmin.from("posts").update({ status, published_once: status !== "failed", provider_status: mapped, platform_post_id: publicId || post.provider_post_id, posted_at: mapped === "published" ? now : null, published_at: mapped === "published" ? now : null, error_message: mapped === "failed" ? "TikTok could not process this video." : null, provider_last_checked_at: now, provider_receipt: { tiktok: { publish_id: post.provider_post_id, mode, status: result.status, public_post_ids: result.publicaly_available_post_id || [], provider_url: providerUrl, uploaded_bytes: result.uploaded_bytes, downloaded_bytes: result.downloaded_bytes } }, updated_at: now })
    .eq("id", post.id).eq("user_id", post.user_id).eq("platform", "tiktok")
    .eq("provider_post_id", post.provider_post_id).eq("status", "publishing").select("id").maybeSingle();
  if (error) throw new Error("Could not save TikTok status.");
  return { providerStatus: result.status, status: mapped, publicPostId: publicId, providerUrl, transitioned: Boolean(updated) && mapped === "published" };
}
