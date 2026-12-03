"use client";

import React, { useEffect, useState } from "react";
import supabase from "@/lib/supabaseClient";
import { usePageScope } from "@/components/PageScope";
import { PostPreview, YouTubePostActions } from "@/components/dashboard/PostMedia";
import { PublicationRecovery } from "@/components/dashboard/PublicationRecovery";
import { publicationProgress, RecoveryPost } from "@/lib/publication-status";
import { formatScheduledTime, localScheduleFields, scheduleFromLocalTime } from "@/lib/schedule-time";

interface ScheduledPost extends RecoveryPost {
  id: string;
  scheduled_at: string;
  updated_at: string | null;
  status: string;
  platform: string;
  platform_account_id: string | null;
  error_message?: string | null;
  content: string | null;
  title: string | null;
  media_url: string | null;
  youtube_video_id?: string | null;
  yt_processing_status?: string | null;
  yt_upload_status?: string | null;
  yt_failure_reason?: string | null;
}

// Creator-friendly: scheduled → "Going out soon", failed → "Needs attention", published → "Live"
function getStatusBadge(status: string, providerStatus?: string | null) {
  const labels: Record<string, string> = {
    failed: "Needs attention",
    scheduled: "Going out soon",
    published: "Live",
    cancelled: "Cancelled",
    publishing: "Publishing…",
    uploading: "Uploading…",
  };
  const display = publicationProgress(status, providerStatus) ?? labels[status] ?? "Going out soon";
  const styles: Record<string, string> = {
    failed: "bg-emerald-500/20 text-emerald-300 border border-emerald-500/30",
    scheduled: "bg-emerald-500/20 text-emerald-300 border border-emerald-500/30",
    published: "bg-emerald-500/20 text-emerald-300 border border-emerald-500/30",
    cancelled: "bg-zinc-500/20 text-zinc-300 border border-zinc-500/30",
    publishing: "bg-blue-500/20 text-blue-300 border border-blue-500/30",
    uploading: "bg-blue-500/20 text-blue-300 border border-blue-500/30",
  };
  const style = styles[status] ?? styles.scheduled;
  return (
    <span className={`px-2 py-1 rounded-full text-xs font-semibold ${style}`}>
      {display}
    </span>
  );
}

function getPlatformBadge(platform: string) {
  const styles = {
    facebook: "bg-blue-500/20 text-blue-200 border border-blue-500/30",
    youtube: "bg-red-500/20 text-red-200 border border-red-500/30",
  };
  return (
    <span className={`px-2 py-1 rounded-full text-xs font-semibold ${styles[platform as keyof typeof styles] || styles.facebook}`}>
      {platform?.charAt(0).toUpperCase() + platform?.slice(1)}
    </span>
  );
}

export default function SchedulePage() {
  const { selectedAccount, accounts } = usePageScope();
  const [scheduledPosts, setScheduledPosts] = useState<ScheduledPost[]>([]);
  const [loading, setLoading] = useState(true);
  const [editing, setEditing] = useState<{ post: ScheduledPost; date: string; time: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [showAll, setShowAll] = useState(false);

  useEffect(() => {
    fetchScheduledPosts();
  }, [selectedAccount, showAll]);

  async function fetchScheduledPosts() {
    try {
      setLoading(true);
      const { data: { session } } = await supabase.auth.getSession();
      if (!session) {
        setScheduledPosts([]);
        return;
      }

      const res = await fetch("/api/schedule");
      if (res.ok) {
        const data = await res.json();
        const allPosts = data.scheduledPosts || [];
        const filtered = selectedAccount && !showAll
          ? allPosts.filter(
              (post: ScheduledPost) =>
                post.platform === selectedAccount.platform &&
                post.platform_account_id === selectedAccount.accountId
            )
          : allPosts;
        setScheduledPosts(filtered);
      } else {
        const errorData = await res.json().catch(() => ({}));
        console.error("Error fetching scheduled posts:", {
          status: res.status,
          statusText: res.statusText,
          message: errorData.error || "Failed to fetch scheduled posts",
          errorData,
        });
      }
    } catch (scheduleError: any) {
      console.error("Error in scheduled posts fetch:", {
        message: scheduleError?.message || "Unknown error",
        error: scheduleError,
      });
    } finally {
      setLoading(false);
    }
  }

  async function changeSchedule(post: ScheduledPost, instant?: string) {
    const params = new URLSearchParams({ id: post.id, version: post.updated_at ?? "" });
    setBusy(true);
    setNotice("");
    try {
      const res = instant ? await fetch("/api/schedule", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ postId: post.id, platform: post.platform, scheduledAt: instant, expectedUpdatedAt: post.updated_at }),
      }) : await fetch(`/api/schedule?${params}`, { method: "DELETE" });
      if (!res.ok) {
        const error = await res.json().catch(() => null);
        if (res.status === 409) {
          setEditing(null);
          await fetchScheduledPosts();
        }
        throw new Error(error?.error || "Could not update the schedule.");
      }
      setEditing(null);
      await fetchScheduledPosts();
      setNotice(instant ? "Schedule updated." : "Scheduled post cancelled.");
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "Could not confirm the update. Refresh Calendar.");
    } finally {
      setBusy(false);
    }
  }

  return (
      <div className="max-w-6xl mx-auto pt-4 pb-8 space-y-6">
        <div>
          <h1 className="text-2xl sm:text-3xl font-semibold text-white">Calendar</h1>
          <p className="text-zinc-400 text-sm mt-1">Times use your device’s time zone. Overdue posts remain queued until they are published, rescheduled, or cancelled.</p>
          {notice && <p className="text-sm text-zinc-300 mt-2" role="status">{notice}</p>}
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <span className="text-xs text-zinc-500">View:</span>
          <button
            type="button"
            className="rounded-lg border border-zinc-800 bg-zinc-900 px-3 py-1.5 text-xs font-semibold text-zinc-200"
          >
            List
          </button>
          <button
            type="button"
            disabled
            className="rounded-lg border border-zinc-800 px-3 py-1.5 text-xs font-medium text-zinc-500 cursor-not-allowed"
            title="Coming soon"
          >
            Calendar
          </button>
          <span className="text-xs text-zinc-600">Calendar view coming soon</span>
          {selectedAccount && <label className="flex items-center gap-2 text-xs text-zinc-300">
            <input type="checkbox" checked={showAll} onChange={(event) => setShowAll(event.target.checked)} /> Show all destinations
          </label>}
        </div>

        {loading ? (
          <div className="text-center py-8 text-zinc-500">Loading scheduled posts...</div>
        ) : scheduledPosts.length === 0 ? (
          <div className="text-center py-12 bg-zinc-900/60 border border-zinc-800 rounded-xl">
            <p className="text-zinc-400">No scheduled posts</p>
            <p className="text-zinc-500 text-sm mt-2">Create a post and choose a time to see it here</p>
          </div>
        ) : (
          <div className="space-y-4">
            {scheduledPosts.map((scheduledPost) => (
              <div
                key={scheduledPost.id}
                className="bg-zinc-900/60 border border-zinc-800 rounded-xl p-4 sm:p-5"
              >
                <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
                  <div className="flex items-start gap-4">
                    <PostPreview post={scheduledPost} />
                    <div className="space-y-2">
                      <div className="flex flex-wrap items-center gap-2">
                        {getPlatformBadge(scheduledPost.platform)}
                        {getStatusBadge(scheduledPost.status === "pending" ? "scheduled" : scheduledPost.status, scheduledPost.provider_status)}
                        <span className="text-xs text-zinc-500">Scheduled for {formatScheduledTime(scheduledPost.scheduled_at)}</span>
                        {scheduledPost.status === "scheduled" && Date.parse(scheduledPost.scheduled_at) <= Date.now() &&
                          <span className="text-xs text-amber-300">Overdue</span>}
                      </div>
                      <p className="text-zinc-100">
                        {scheduledPost.title || scheduledPost.content || "Untitled post"}
                      </p>
                      <YouTubePostActions post={scheduledPost} refresh={fetchScheduledPosts} channel={accounts.find((account) =>
                      account.platform === "youtube" && account.accountId === scheduledPost.platform_account_id)?.name} />
                    <PublicationRecovery post={scheduledPost} refresh={fetchScheduledPosts} />
                    {(scheduledPost.status === "failed" || scheduledPost.provider_status === "outcome_unknown") && (
                        <p className="text-sm text-rose-300">
                          {scheduledPost.error_message || "Failed to publish. Please review your connection and try again."}
                        </p>
                      )}
                    </div>
                  </div>
                  {scheduledPost.status === "scheduled" && (
                    <div className="flex flex-wrap gap-3 text-sm">
                      <button type="button" disabled={busy} className="text-emerald-300 hover:underline"
                        onClick={() => setEditing({ post: scheduledPost, ...localScheduleFields(new Date(scheduledPost.scheduled_at)) })}>Reschedule</button>
                      <button type="button" disabled={busy} className="text-rose-200 hover:underline"
                        onClick={() => { if (confirm("Cancel this scheduled post?")) void changeSchedule(scheduledPost); }}>Cancel</button>
                    </div>
                  )}
                </div>
                {editing?.post.id === scheduledPost.id && <form className="mt-4 flex flex-wrap items-end gap-3" onSubmit={(event) => {
                  event.preventDefault();
                  try {
                    void changeSchedule(editing.post, scheduleFromLocalTime(editing.date, editing.time));
                  } catch (error) {
                    setNotice(error instanceof Error ? error.message : "Choose a valid local time.");
                  }
                }}>
                  <label className="flex flex-col gap-1 text-xs text-zinc-400">Date
                    <input type="date" required value={editing.date} onChange={(event) => setEditing({ ...editing, date: event.target.value })} className="rounded bg-zinc-800 p-2 text-white" />
                  </label>
                  <label className="flex flex-col gap-1 text-xs text-zinc-400">Local time
                    <input type="time" required value={editing.time} onChange={(event) => setEditing({ ...editing, time: event.target.value })} className="rounded bg-zinc-800 p-2 text-white" />
                  </label>
                  <button type="submit" disabled={busy} className="rounded bg-emerald-500 px-3 py-2 text-xs font-semibold text-black">Save time</button>
                  <button type="button" disabled={busy} onClick={() => setEditing(null)} className="px-2 py-2 text-xs text-zinc-300">Close</button>
                </form>}
              </div>
            ))}
          </div>
        )}
      </div>
  );
}
