import db from "@/lib/supabaseAdmin";
import { getProviderCredential } from "@/lib/provider-credentials";
import { instagramGraphRequest } from "@/lib/instagram/client";
import { unconfirmedPublication } from "@/lib/publishing-attempt";
import { facebookVideoOutcome, instagramContainerOutcome } from "./publication-status.ts";

export const metaPublicationFields = "id,user_id,platform,platform_account_id,provider_post_id,provider_container_id,status,updated_at";
type MetaPost = {
  id: string; user_id: string; platform: string; platform_account_id: string | null;
  provider_post_id: string | null; provider_container_id: string | null; status: string; updated_at: string | null;
};

export async function reconcileMetaPublication(post: MetaPost) {
  if (post.status !== "publishing" || !post.platform_account_id || (post.platform !== "facebook" && post.platform !== "instagram")) {
    throw new Error("Publication status is unavailable.");
  }
  const instagram = post.platform === "instagram";
  const id = instagram ? post.provider_container_id : post.provider_post_id;
  if (!id) throw new Error(unconfirmedPublication);
  const scope = (values: Record<string, unknown>) => db.from("posts").update(values)
    .eq("id", post.id).eq("user_id", post.user_id).eq("platform", post.platform)
    .eq("platform_account_id", post.platform_account_id).eq("status", "publishing")
    .eq(instagram ? "provider_container_id" : "provider_post_id", id);
  const checkedAt = new Date().toISOString();
  const claim = scope({ provider_last_checked_at: checkedAt, updated_at: checkedAt });
  const { data: checked } = await (post.updated_at ? claim.eq("updated_at", post.updated_at) : claim.is("updated_at", null))
    .select("updated_at").maybeSingle();
  if (!checked) throw new Error("Publication status changed during this check. Refresh History.");

  let credential;
  try {
    credential = await getProviderCredential({ userId: post.user_id, platform: post.platform, destinationId: post.platform_account_id });
  } catch {
    throw new Error("Reconnect the destination account to check publication status.");
  }
  let outcome;
  if (instagram) {
    const container = await instagramGraphRequest<{ status_code?: string }>(`/${encodeURIComponent(id)}`, credential.accessToken,
      { params: { fields: "status_code" } });
    outcome = instagramContainerOutcome(container.status_code);
  } else {
    const version = process.env.FACEBOOK_GRAPH_API_VERSION || "v19.0";
    const fetchStatus = (fields: string) => fetch(`https://graph.facebook.com/${version}/${encodeURIComponent(id)}?fields=${fields}`, {
      headers: { Authorization: `Bearer ${credential.accessToken}` }, signal: AbortSignal.timeout(15_000), cache: "no-store",
    });
    let response = await fetchStatus("status,published");
    if (response.status === 400) {
      const body = await response.json().catch(() => null);
      if (body?.error?.code === 100) response = await fetchStatus("status");
    }
    if (!response.ok) throw new Error("Facebook status could not be retrieved.");
    outcome = facebookVideoOutcome(await response.json());
  }

  const now = new Date().toISOString();
  const status = outcome === "published" ? "published" : outcome === "failed" ? "failed" : "publishing";
  const update = scope({
    status, provider_status: outcome, updated_at: now,
    ...(status === "published" ? { published_once: true, published_at: now, posted_at: now, error_message: null } : {}),
    ...(status === "failed" ? { published_once: false, error_message: "The provider confirmed that publication failed. Review the media and destination." } : {}),
  });
  const { data, error } = await update.eq("updated_at", checked.updated_at).select("id").maybeSingle();
  if (error || !data) throw new Error("Publication status changed during this check. Refresh History.");
  return { status, providerStatus: outcome };
}
