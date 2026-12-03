"use client";

import { fetchFacebookAccounts } from "@/lib/facebook/account-metadata";

import { prepareMediaUpload } from "@/lib/prepare-media-upload";
import React, { useEffect, useMemo, useRef, useState } from "react";
import { localScheduleFields, scheduleFromLocalTime, tomorrowLocalDate } from "@/lib/schedule-time";
import supabase from "@/lib/supabaseClient";
import { PLATFORMS } from "@/lib/platforms";
import { PageGate, usePageScope } from "@/components/PageScope";
import { useSearchParams } from "next/navigation";

const allowedTypes = [
  "image/jpeg",
  "image/png",
  "image/gif",
  "image/webp",
  "video/mp4",
  "video/webm",
  "video/quicktime",
];

export default function CreateContentPage() {
  const { selectedAccount } = usePageScope();
  const searchParams = useSearchParams();
  const [content, setContent] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [uploadedMediaUrl, setUploadedMediaUrl] = useState<string | null>(null);
  const [uploadProgress, setUploadProgress] = useState(0);
  const [uploading, setUploading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const sending = useRef(false);
  const delivery = useRef<{ id: string; accountId: string; schedule: boolean; prepared: boolean; scheduledAt?: string } | null>(null);
  const [scheduleEnabled, setScheduleEnabled] = useState(false);
  const [scheduledDate, setScheduledDate] = useState("");
  const [scheduledTime, setScheduledTime] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [connectedPlatforms, setConnectedPlatforms] = useState<string[]>([]);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [previewPlatform, setPreviewPlatform] = useState("Facebook");

  useEffect(() => {
    if (!scheduledDate) setScheduledDate(tomorrowLocalDate());
    if (!scheduledTime) setScheduledTime("09:00");
  }, [scheduledDate, scheduledTime]);

  useEffect(() => {
    const mediaUrl = searchParams.get("mediaUrl");
    if (mediaUrl) {
      setUploadedMediaUrl(mediaUrl);
      setFile(null);
    }
  }, [searchParams]);

  useEffect(() => {
    async function fetchConnectedPlatforms() {
      const { data: { session } } = await supabase.auth.getSession();
      if (!session) return;
      const [facebookResult, youtubeResult] = await Promise.all([
        fetchFacebookAccounts(),
        supabase
          .from("platform_accounts")
          .select("platform")
          .eq("user_id", session.user.id)
          .eq("platform", PLATFORMS.YOUTUBE),
      ]);

      if (facebookResult.error || youtubeResult.error) return;
      const platforms = [
        ...(facebookResult.data || [])
          .filter((acc) => (acc.platform === PLATFORMS.FACEBOOK ? acc.connected : true))
          .map((acc) => acc.platform),
        ...(youtubeResult.data || []).map((acc) => acc.platform),
      ];
      setConnectedPlatforms(platforms);
    }
    fetchConnectedPlatforms();
  }, []);

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const selectedFile = e.target.files?.[0];
    if (!selectedFile) return;

    if (!allowedTypes.includes(selectedFile.type)) {
      setError("Unsupported file type. Please upload an image or video.");
      setFile(null);
      setUploadedMediaUrl(null);
      return;
    }

    setError(null);
    setFile(selectedFile);
    setUploadedMediaUrl(null);
    setUploadProgress(0);
  };

  const uploadMedia = async () => {
    try {
      if (!file) {
        throw new Error("Please select a file to upload.");
      }

      setUploading(true);
      setUploadProgress(0);

      const { data: { session } } = await supabase.auth.getSession();
      if (!session) {
        throw new Error("Please log in to upload media.");
      }

      const data = await prepareMediaUpload(file);

      await new Promise<void>((resolve, reject) => {
        const xhr = new XMLHttpRequest();
        xhr.open("PUT", data.signedUrl, true);
        xhr.setRequestHeader("Content-Type", file.type || "application/octet-stream");

        xhr.upload.onprogress = (event) => {
          if (event.lengthComputable) {
            setUploadProgress(Math.round((event.loaded / event.total) * 100));
          }
        };

        xhr.onload = () => {
          if (xhr.status >= 200 && xhr.status < 300) {
            resolve();
          } else {
            reject(new Error("Upload failed. Please try again."));
          }
        };

        xhr.onerror = () => reject(new Error("Upload failed. Please try again."));
        xhr.send(file);
      });

      const publicUrl = data.url;
      setUploadedMediaUrl(publicUrl);
      return publicUrl;
    } finally {
      setUploading(false);
    }
  };

  const handleUploadClick = async () => {
    setError(null);
    try {
      await uploadMedia();
    } catch (err: any) {
      setError(err.message || "Failed to upload file.");
    }
  };

  const createDraftPost = async (mediaUrl: string | null, id = crypto.randomUUID()) => {
    if (!selectedAccount || selectedAccount.platform !== PLATFORMS.FACEBOOK) {
      throw new Error("Please select a Facebook Page first.");
    }

    const response = await fetch("/api/posts/draft", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        id,
        platform: PLATFORMS.FACEBOOK,
        accountId: selectedAccount.accountId,
        editing: false,
        caption: content.trim(),
        title: "",
        description: "",
        media: mediaUrl ? [{ url: mediaUrl, type: file?.type.startsWith("video/") ||
          /\.(mp4|mov|webm|mkv|avi|m4v)(\?|#|$)/i.test(mediaUrl) ? "video" : "image" }] : [],
      }),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok || !data.id) throw new Error(data.error || "Failed to save post.");
    return { id: data.id };
  };

  const handleSubmit = async () => {
    if (sending.current || submitting) return;
    if (!content.trim() && !file && !uploadedMediaUrl) {
      setError("Please add content or upload media.");
      return;
    }

    if (!selectedAccount || (delivery.current &&
        (delivery.current.accountId !== selectedAccount.accountId || delivery.current.schedule !== scheduleEnabled))) {
      setError("Select the original Page and delivery mode to resume. Check History for the previous attempt.");
      return;
    }
    sending.current = true;
    setSubmitting(true);
    setError(null);
    setSuccess(null);

    try {
      let mediaUrl = uploadedMediaUrl;
      if (file && !uploadedMediaUrl) {
        mediaUrl = await uploadMedia();
      }

      const post = delivery.current ?? { id: crypto.randomUUID(), accountId: selectedAccount.accountId, schedule: scheduleEnabled, prepared: false };
      delivery.current = post;
      if (!post.prepared) {
        await createDraftPost(mediaUrl || null, post.id);
        post.prepared = true;
      }

      if (scheduleEnabled) {
        if (!post.scheduledAt) {
          post.scheduledAt = scheduleFromLocalTime(scheduledDate, scheduledTime);
        }
        const res = await fetch("/api/schedule", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            postId: post.id,
            scheduledAt: post.scheduledAt,
            platform: PLATFORMS.FACEBOOK,
          }),
        });

        if (!res.ok) {
          const body = await res.json().catch(() => ({}));
          throw new Error(body.error || "Failed to schedule post.");
        }

        setSuccess("Post scheduled successfully.");
      } else {
        const res = await fetch("/api/facebook/post", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            postId: post.id,
          }),
        });

        const result = await res.json().catch(() => null);
        if (!res.ok || !result) throw new Error(result?.error || "Could not confirm the result. Check History.");
        setSuccess(result.status === "published" ? "Post published successfully." : "Facebook accepted the post. Check History for status.");
      }

      delivery.current = null;
      setContent("");
      setFile(null);
      setUploadedMediaUrl(null);
      setUploadProgress(0);
    } catch (err: any) {
      setError(err.message || "Something went wrong.");
    } finally {
      sending.current = false;
      setSubmitting(false);
    }
  };

  const handleSaveDraft = async () => {
    if (sending.current || submitting) return;
    if (!content.trim() && !file && !uploadedMediaUrl) {
      setError("Please add content or upload media.");
      return;
    }

    setSubmitting(true);
    setError(null);
    setSuccess(null);

    try {
      let mediaUrl = uploadedMediaUrl;
      if (file && !uploadedMediaUrl) {
        mediaUrl = await uploadMedia();
      }
      await createDraftPost(mediaUrl || null);
      setSuccess("Draft saved successfully.");
      setContent("");
      setFile(null);
      setUploadedMediaUrl(null);
      setUploadProgress(0);
    } catch (err: any) {
      setError(err.message || "Failed to save draft.");
    } finally {
      setSubmitting(false);
    }
  };

  const timezone = useMemo(
    () => Intl.DateTimeFormat().resolvedOptions().timeZone,
    []
  );

  const platforms = [
    { id: PLATFORMS.FACEBOOK, label: "Facebook", supported: true },
    { id: PLATFORMS.YOUTUBE, label: "YouTube", supported: false },
    { id: PLATFORMS.INSTAGRAM, label: "Instagram", supported: false },
    { id: "tiktok", label: "TikTok", supported: false },
    { id: "x", label: "X", supported: false },
  ];

  return (
    <PageGate>
      <div className="max-w-6xl mx-auto pt-4 pb-8 space-y-6">
        <div className="grid grid-cols-1 lg:grid-cols-[1.3fr_0.7fr] gap-6">
          <div className="rounded-2xl border border-zinc-800 bg-zinc-900/60 p-6 space-y-6">
            <div>
              <label className="block text-sm font-medium text-zinc-300 mb-2">Caption</label>
              <textarea
                className="w-full min-h-[160px] rounded-lg border border-zinc-800 bg-zinc-950 px-4 py-3 text-sm text-zinc-100 focus:ring-2 focus:ring-emerald-500 focus:outline-none"
                placeholder="Write your post..."
                value={content}
                onChange={(e) => setContent(e.target.value)}
              />
              <div className="mt-2 text-xs text-zinc-500">
                {content.length} characters
              </div>
            </div>

            <div>
              <label className="block text-sm font-medium text-zinc-300 mb-2">Media</label>
              <div className="rounded-lg border border-dashed border-zinc-700 bg-zinc-950 px-4 py-4">
                <div className="flex flex-col gap-3">
                  <input
                    type="file"
                    accept="image/*,video/*"
                    onChange={handleFileChange}
                    className="w-full text-sm text-zinc-400"
                    disabled={uploading || submitting}
                  />
                  {(file || uploadedMediaUrl) && (
                    <div className="space-y-2">
                      <div className="flex items-center justify-between text-xs text-zinc-500">
                        <span>{file?.name || "Uploaded asset"}</span>
                        {uploadedMediaUrl ? <span className="text-emerald-400">Ready</span> : null}
                      </div>
                      {!uploadedMediaUrl && (
                        <button
                          type="button"
                          onClick={handleUploadClick}
                          disabled={uploading}
                          className="text-sm bg-zinc-100 text-zinc-900 px-3 py-1 rounded hover:bg-white transition-colors disabled:opacity-50"
                        >
                          {uploading ? "Uploading..." : "Upload Media"}
                        </button>
                      )}
                      {uploading && (
                        <div className="w-full bg-zinc-800 rounded-full h-2">
                          <div
                            className="bg-emerald-500 h-2 rounded-full transition-all"
                            style={{ width: `${uploadProgress}%` }}
                          />
                        </div>
                      )}
                      {uploadedMediaUrl && (
                        <div className="rounded-lg border border-zinc-800 bg-zinc-950 p-3 text-xs text-zinc-400">
                          Media uploaded and ready for publishing.
                        </div>
                      )}
                    </div>
                  )}
                </div>
              </div>
            </div>

            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-sm font-medium text-zinc-300">Schedule</span>
                <label className="inline-flex items-center gap-2 text-xs text-zinc-400">
                  <input
                    type="checkbox"
                    checked={scheduleEnabled}
                    onChange={(e) => setScheduleEnabled(e.target.checked)}
                    className="h-4 w-4"
                  />
                  Schedule for later
                </label>
              </div>
              {scheduleEnabled && (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div>
                    <label className="block text-xs text-zinc-400 mb-2">Date</label>
                    <input
                      type="date"
                      value={scheduledDate}
                      onChange={(e) => setScheduledDate(e.target.value)}
                      min={localScheduleFields(new Date()).date}
                      className="w-full rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2 text-sm text-zinc-100"
                    />
                  </div>
                  <div>
                    <label className="block text-xs text-zinc-400 mb-2">Time</label>
                    <input
                      type="time"
                      value={scheduledTime}
                      onChange={(e) => setScheduledTime(e.target.value)}
                      className="w-full rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2 text-sm text-zinc-100"
                    />
                  </div>
                </div>
              )}
              <div className="text-xs text-zinc-500">Timezone: {timezone}</div>
            </div>

            <div className="rounded-lg border border-zinc-800 bg-zinc-950">
              <button
                type="button"
                onClick={() => setAdvancedOpen((prev) => !prev)}
                className="w-full flex items-center justify-between px-4 py-3 text-sm text-zinc-300"
              >
                Advanced options
                <span className="text-zinc-500">{advancedOpen ? "−" : "+"}</span>
              </button>
              {advancedOpen && (
                <div className="border-t border-zinc-800 px-4 py-4 text-sm text-zinc-500">
                  UTM tags, first comment, and per-platform overrides will appear here.
                </div>
              )}
            </div>

            {error && (
              <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-4 py-3 text-sm text-rose-200">
                {error}
              </div>
            )}

            {success && (
              <div className="rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-4 py-3 text-sm text-emerald-200">
                {success}
              </div>
            )}

            <div className="flex flex-wrap gap-3">
              <button
                className="flex-1 bg-emerald-500 text-zinc-950 rounded-lg px-6 py-3 hover:bg-emerald-400 transition-colors disabled:opacity-50 disabled:cursor-not-allowed font-semibold"
                onClick={handleSubmit}
                disabled={submitting || uploading}
              >
                {submitting
                  ? scheduleEnabled
                    ? "Scheduling..."
                    : "Publishing..."
                  : scheduleEnabled
                  ? "Schedule post"
                  : "Publish now"}
              </button>
              <button
                type="button"
                className="rounded-lg border border-zinc-700 px-6 py-3 text-sm font-semibold text-zinc-200 hover:border-zinc-500 transition-colors disabled:opacity-50"
                onClick={handleSaveDraft}
                disabled={submitting || uploading}
              >
                Save draft
              </button>
            </div>
          </div>

          <div className="rounded-2xl border border-zinc-800 bg-zinc-900/60 p-6 space-y-6">
            <div>
              <h3 className="text-lg font-semibold text-white">Platforms</h3>
              <p className="text-sm text-zinc-400">Choose where to publish.</p>
            </div>
            <div className="space-y-2">
              {platforms.map((platform) => {
                const connected = connectedPlatforms.includes(platform.id);
                const supported = platform.supported;
                return (
                  <div
                    key={platform.id}
                    className="flex items-center justify-between rounded-lg border border-zinc-800 bg-zinc-950 px-4 py-3 text-sm"
                  >
                    <div>
                      <p className="text-zinc-200">{platform.label}</p>
                      <p className="text-xs text-zinc-500">
                        {supported ? (connected ? "Connected" : "Not connected") : "Coming soon"}
                      </p>
                    </div>
                    <input
                      type="checkbox"
                      className="h-4 w-4"
                      disabled={!supported || !connected}
                      checked={supported && connected}
                      onChange={() => undefined}
                    />
                  </div>
                );
              })}
            </div>

            <div>
              <h3 className="text-lg font-semibold text-white">Preview</h3>
              <div className="flex flex-wrap gap-2">
                {["Facebook", "Instagram", "YouTube", "TikTok", "X"].map((label) => (
                  <button
                    key={label}
                    type="button"
                    onClick={() => setPreviewPlatform(label)}
                    className={`rounded-full px-3 py-1.5 text-xs font-semibold ${
                      previewPlatform === label
                        ? "bg-zinc-100 text-zinc-900"
                        : "border border-zinc-800 text-zinc-300"
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <div className="mt-4 rounded-lg border border-zinc-800 bg-zinc-950 p-4 text-sm text-zinc-400">
                {uploadedMediaUrl ? "Media ready" : "No media selected"} · {content ? "Caption added" : "No caption yet"}
              </div>
              <div className="mt-4 rounded-lg border border-zinc-800 bg-zinc-950 p-4">
                <div className="text-xs text-zinc-500 mb-2">{previewPlatform} Preview</div>
                <div className="rounded-lg border border-zinc-800 bg-zinc-900 px-3 py-3 text-sm text-zinc-200">
                  {content || "Your caption will appear here."}
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </PageGate>
  );
}
