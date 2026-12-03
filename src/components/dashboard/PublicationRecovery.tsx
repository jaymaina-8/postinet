"use client";

import Link from "next/link";
import { useRef, useState } from "react";
import { canRetryPublication, RecoveryPost } from "@/lib/publication-status";

export function PublicationRecovery({ post, refresh }: { post: RecoveryPost; refresh: () => Promise<void> }) {
  const running = useRef(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const retry = canRetryPublication(post);
  const metaStatus = post.status === "publishing" &&
    (post.platform === "facebook" ? post.provider_post_id : post.platform === "instagram" && post.provider_container_id);
  const tiktokStatus = post.status === "publishing" && post.platform === "tiktok" && post.provider_post_id;
  const unknown = post.status === "publishing" && (post.provider_status === "outcome_unknown" ||
    (post.provider_status === "submitting" && !post.provider_post_id));

  async function act(url: string) {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setMessage("");
    try {
      const response = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ postId: post.id }) });
      const body = await response.json().catch(() => null);
      if (!response.ok || !body) setMessage(body?.error || "Could not confirm the result. Check the provider before trying again.");
      await refresh();
    } catch {
      setMessage("Could not confirm the result. Refresh the list before trying again.");
    } finally {
      running.current = false;
      setBusy(false);
    }
  }

  return <div className="flex flex-wrap items-center gap-3 text-xs">
    {post.provider_status === "reconnect_required" && <Link href="/dashboard/accounts" className="text-amber-300 hover:underline">Reconnect account</Link>}
    {retry && <button type="button" disabled={busy} className="text-emerald-300 hover:underline" onClick={() => act(`/api/${post.platform}/post`)}>Retry publishing</button>}
    {(metaStatus || tiktokStatus) && <button type="button" disabled={busy} className="text-emerald-300 hover:underline"
      onClick={() => act(tiktokStatus ? "/api/tiktok/status" : "/api/posts/provider-status")}>Refresh status</button>}
    {unknown && <span className="text-amber-300">Check the provider before submitting another copy.</span>}
    {post.provider_status === "awaiting_creator_action" && post.platform === "tiktok" &&
      <a href="https://www.tiktok.com/" target="_blank" rel="noreferrer" className="text-emerald-300 hover:underline">Open TikTok</a>}
    {message && <span role="status" className="text-amber-300">{message}</span>}
  </div>;
}
