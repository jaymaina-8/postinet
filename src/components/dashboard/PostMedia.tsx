"use client";

import { useState } from "react";
import { previewImage, selectedThumbnail, youtubeVideoId } from "@/lib/youtube/post-state";
import { YouTubeThumbnail } from "./YouTubeThumbnail";

type PostMediaData = {
  id: string;
  platform: string;
  status: string;
  platform_account_id?: string;
  media_url?: string;
  media_type?: string;
  media_items?: unknown;
  provider_receipt?: any;
  youtube_video_id?: string;
  provider_post_id?: string;
  platform_post_id?: string;
  yt_upload_type?: string;
  yt_upload_status?: string;
  error_message?: string;
};

export function PostPreview({ post }: { post: PostMediaData }) {
  const [broken, setBroken] = useState<string>();
  const image = previewImage(post);
  const isVideo = post.platform === "youtube" || post.media_type === "video" ||
    /\.(mp4|mov|webm|mkv|avi|m4v)([?#]|$)/i.test(post.media_url || "");
  return <div className="flex h-16 w-24 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-zinc-800 text-xs text-zinc-300">
    {image && image !== broken
      ? <img src={image} alt="Post preview" onError={() => setBroken(image)} className="h-full w-full object-cover" />
      : isVideo && (post.media_url || youtubeVideoId(post)) ? <span><span aria-hidden="true">▶ </span>Video</span> : "No preview"}
  </div>;
}

export function YouTubePostActions({ post, channel, refresh }: {
  post: PostMediaData;
  channel?: string | null;
  refresh: () => void | Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState("");
  if (post.platform !== "youtube") return null;
  const id = youtubeVideoId(post);
  const state = post.provider_receipt?.youtube;
  const thumbnailStatus = state?.thumbnailStatus;
  const canEdit = post.status === "scheduled" || Boolean(id && ["publishing", "published", "failed"].includes(post.status));
  async function action(options: { retry?: boolean; thumbnail?: string | null } = {}) {
    setBusy(true);
    setError("");
    try {
      const response = await fetch("/api/youtube/status", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: post.id, ...options }),
      });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error || "Could not refresh YouTube.");
    } finally {
      setBusy(false);
      await refresh();
    }
  }
  const linkClass = "text-emerald-300 hover:underline";
  return <div className="min-w-0 space-y-2 text-xs text-zinc-300">
    <p>{state?.channelTitle || channel || post.platform_account_id || "YouTube channel"}{state?.visibility && ` · ${state.visibility}`}</p>
    {post.status === "publishing" && id && <p className="text-blue-300">
      {post.yt_upload_status === "uploaded" ? "Uploaded. Waiting for YouTube to finish processing." : "Waiting for YouTube processing status."}
    </p>}
    {post.status === "publishing" && !id && post.error_message && <p role="alert" className="text-amber-300">{post.error_message}</p>}
    {thumbnailStatus === "failed" && <p className="text-rose-300">Video published — thumbnail failed. {state?.thumbnailError}</p>}
    {thumbnailStatus === "applied" && <p>Thumbnail accepted by YouTube. Previews may take time to update.</p>}
    {thumbnailStatus === "applying" && <p>Applying thumbnail…</p>}
    {selectedThumbnail(post.media_items) && (!thumbnailStatus || thumbnailStatus === "waiting") && <p>Custom thumbnail queued.</p>}
    {(error || state?.statusError) && <p role="alert" className="text-rose-300">{error || state.statusError}</p>}
    <div className="flex flex-wrap gap-3">
      {id && <>
        <a href={`https://www.youtube.com/watch?v=${encodeURIComponent(id)}`} target="_blank" rel="noreferrer" className={linkClass}>Open on YouTube</a>
        <a href={`https://studio.youtube.com/video/${encodeURIComponent(id)}/edit`} target="_blank" rel="noreferrer" className={linkClass}>Open in YouTube Studio</a>
        <button type="button" disabled={busy} className={linkClass} onClick={() => void action().catch((e) => setError(e.message))}>Refresh status</button>
      </>}
      {thumbnailStatus === "failed" && state?.thumbnailAttempts < 3 && <button type="button" disabled={busy} className={linkClass}
        onClick={() => void action({ retry: true }).catch((e) => setError(e.message))}>Retry thumbnail</button>}
      {canEdit && <button type="button" className={linkClass} aria-expanded={editing} onClick={() => setEditing(!editing)}>
        {editing ? "Close thumbnail editor" : "Edit thumbnail"}
      </button>}
    </div>
    {editing && <YouTubeThumbnail url={selectedThumbnail(post.media_items)} shorts={post.yt_upload_type === "shorts"}
      onChange={(thumbnail) => action({ thumbnail })} disabled={busy} />}
  </div>;
}
