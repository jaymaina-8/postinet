import db from "@/lib/supabaseAdmin";

export const unconfirmedPublication = "Publication is unconfirmed. Check the provider before attempting another post.";

type Attempt = { id: string; user_id: string; platform: string; platform_account_id: string };

export async function savePublishingAttempt(post: Attempt, values: Record<string, unknown>, expectedPreparation?: string, signal?: AbortSignal) {
  const update = db.from("posts").update({ ...values, updated_at: new Date().toISOString() })
    .eq("id", post.id).eq("user_id", post.user_id).eq("platform", post.platform)
    .eq("platform_account_id", post.platform_account_id).eq("status", "publishing")
    .eq("published_once", false).is("provider_post_id", null).is("platform_post_id", null).is("youtube_video_id", null);
  const guarded = expectedPreparation === undefined ? update :
    update.eq("provider_status", "scheduled_preparing").eq("updated_at", expectedPreparation);
  const { data, error } = await (signal ? guarded.abortSignal(signal) : guarded).select("id").maybeSingle();
  if (error || !data) throw new Error("The publication attempt could not be saved.");
  if (values.published_once === true) console.info(JSON.stringify({
    event: "publication.receipt_saved", post_id: post.id, platform: post.platform,
  }));
}

export function publishingFailure(uncertain: boolean, message: string, status = "retryable_failure") {
  return uncertain
    ? { status: "publishing", provider_status: "outcome_unknown", error_message: unconfirmedPublication }
    : { status: "failed", provider_status: status, error_message: message };
}
