"use client";

import { deliverToDestinations, type DestinationAttempt } from "@/lib/composer-delivery";
import { localScheduleFields, scheduleFromLocalTime, tomorrowLocalDate } from "@/lib/schedule-time";
import { prepareMediaUpload } from "@/lib/prepare-media-upload";
import React, { Suspense, useEffect, useMemo, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import supabase from "@/lib/supabaseClient";
import { PLATFORMS } from "@/lib/platforms";
import { PageGate, usePageScope } from "@/components/PageScope";
import { YouTubeThumbnail } from "@/components/dashboard/YouTubeThumbnail";
import { selectedThumbnail } from "@/lib/youtube/post-state";
import { validateTikTokVideoSelection } from "@/lib/tiktok/media-validation";

const imageTypes = ["image/jpeg", "image/png", "image/gif", "image/webp"];
const videoTypes = ["video/mp4", "video/webm", "video/quicktime"];

type PostMode = "now" | "schedule";
type YouTubeUploadType = "video" | "shorts";
type Destination = {
  platform: string;
  accountId: string;
  name: string | null;
  recordId: string;
};

export default function CreatePage() {
  return <Suspense fallback={<p className="p-6 text-zinc-400">Loading composer...</p>}><CreateFromUrl /></Suspense>;
}

function CreateFromUrl() {
  const draftId = useSearchParams().get("draft");
  return <Composer key={draftId ?? "new"} draftId={draftId} />;
}

function Composer({ draftId }: { draftId: string | null }) {
  const router = useRouter();
  const { accounts } = usePageScope();
  const [selectedDestinations, setSelectedDestinations] = useState<Destination[]>([]);
  const hasYouTube = selectedDestinations.some((dest) => dest.platform === PLATFORMS.YOUTUBE);
  const hasFacebook = selectedDestinations.some((dest) => dest.platform === PLATFORMS.FACEBOOK);
  const hasInstagram = selectedDestinations.some((dest) => dest.platform === PLATFORMS.INSTAGRAM);
  const hasTikTok = selectedDestinations.some((dest) => dest.platform === PLATFORMS.TIKTOK);
  const hasCaptionDestination = hasFacebook || hasInstagram || hasTikTok;

  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [visibility, setVisibility] = useState<"public" | "unlisted" | "private">("private");
  const [caption, setCaption] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [additionalFiles, setAdditionalFiles] = useState<File[]>([]);
  const [thumbnailUrl, setThumbnailUrl] = useState<string | null>(null);
  const [thumbnailUploading, setThumbnailUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState(0);
  const [uploading, setUploading] = useState(false);
  const [uploadedMediaUrl, setUploadedMediaUrl] = useState<string | null>(null);
  const [uploadedMediaItems, setUploadedMediaItems] = useState<Array<{ url: string; type: "image" | "video" }>>([]);
  const [postMode, setPostMode] = useState<PostMode>("now");
  const [uploadType, setUploadType] = useState<YouTubeUploadType>("video");
  const [tiktokMode, setTikTokMode] = useState<"direct" | "inbox">("inbox");
  const [tiktokPrivacy, setTikTokPrivacy] = useState("");
  const [allowComment, setAllowComment] = useState(false);
  const [allowDuet, setAllowDuet] = useState(false);
  const [allowStitch, setAllowStitch] = useState(false);
  const [commercialDisclosure, setCommercialDisclosure] = useState(false);
  const [brandContent, setBrandContent] = useState(false);
  const [brandOrganic, setBrandOrganic] = useState(false);
  const [isAigc, setIsAigc] = useState(false);
  const [musicConfirmed, setMusicConfirmed] = useState(false);
  const [tiktokConsent, setTikTokConsent] = useState(false);
  const [creatorInfo, setCreatorInfo] = useState<any>(null);
  const [tiktokCapabilities, setTikTokCapabilities] = useState<any>(null);
  const [videoDuration, setVideoDuration] = useState<number | null>(null);
  const [localPreviewUrl, setLocalPreviewUrl] = useState<string | null>(null);
  const [scheduledDate, setScheduledDate] = useState("");
  const [scheduledTime, setScheduledTime] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [savingDraft, setSavingDraft] = useState(false);
  const [draftReady, setDraftReady] = useState(!draftId);
  const draftIds = useRef(new Map<string, { id: string; saved: boolean }>());
  const saving = useRef(false);
  const sending = useRef(false);
  const delivery = useRef<{ mode: PostMode; scheduledAt?: string; destinations: Map<string, DestinationAttempt> } | null>(null);

  useEffect(() => {
    if (!draftId) return;
    const controller = new AbortController();
    async function loadDraft() {
      try {
        const response = await fetch(`/api/posts/draft?id=${encodeURIComponent(draftId!)}`, {
          signal: controller.signal, cache: "no-store",
        });
        const body = await response.json();
        if (!response.ok) throw new Error(body.error || "Could not load draft.");
        const draft = body.draft;
        if (controller.signal.aborted) return;
        setSelectedDestinations([{
          platform: draft.platform, accountId: draft.platform_account_id, name: null, recordId: "",
        }]);
        setCaption(draft.content ?? "");
        setTitle(draft.title ?? "");
        setDescription(draft.description ?? "");
        setVisibility(draft.visibility ?? "private");
        setUploadType(draft.yt_upload_type ?? "video");
        setTikTokMode(draft.publishing_mode ?? draft.tiktok_settings?.mode ?? "inbox");
        setTikTokPrivacy(draft.tiktok_settings?.privacyLevel ?? "");
        setVideoDuration(draft.tiktok_settings?.videoDurationSec ?? null);
        setAllowComment(Boolean(draft.tiktok_settings?.allowComment)); setAllowDuet(Boolean(draft.tiktok_settings?.allowDuet)); setAllowStitch(Boolean(draft.tiktok_settings?.allowStitch));
        setCommercialDisclosure(Boolean(draft.tiktok_settings?.brandContent || draft.tiktok_settings?.brandOrganic)); setBrandContent(Boolean(draft.tiktok_settings?.brandContent)); setBrandOrganic(Boolean(draft.tiktok_settings?.brandOrganic)); setIsAigc(Boolean(draft.tiktok_settings?.isAigc)); setMusicConfirmed(Boolean(draft.tiktok_settings?.musicUsageConfirmed)); setTikTokConsent(false);
        setUploadedMediaUrl(draft.media_url);
        setThumbnailUrl(selectedThumbnail(draft.media_items) || null);
        setUploadedMediaItems(draft.media_items?.length ? draft.media_items.filter((item: any) => draft.platform !== "youtube" || item.type === "video") : draft.media_url
          ? [{ url: draft.media_url, type: draft.media_type === "video" ? "video" : "image" }]
          : []);
        setDraftReady(true);
      } catch (error) {
        if (!controller.signal.aborted) setError(error instanceof Error ? error.message : "Could not load draft.");
      }
    }
    void loadDraft();
    return () => controller.abort();
  }, [draftId]);

  const allowedTypes = useMemo(
    () => (hasYouTube || hasTikTok ? videoTypes : [...imageTypes, ...videoTypes]),
    [hasYouTube, hasTikTok]
  );

  useEffect(() => {
    const destination = selectedDestinations.find((item) => item.platform === PLATFORMS.TIKTOK);
    if (!destination) { setCreatorInfo(null); setTikTokCapabilities(null); return; }
    const recordId = destination.recordId || accounts.find((account) => account.platform === PLATFORMS.TIKTOK && account.accountId === destination.accountId)?.recordId;
    if (!recordId) return;
    const controller = new AbortController();
    setTikTokCapabilities(null);
    fetch(`/api/tiktok/creator-info?accountId=${encodeURIComponent(recordId)}`, { signal: controller.signal, cache: "no-store" })
      .then(async (response) => { const body = await response.json(); if (!response.ok) throw new Error(body.error || "Could not load TikTok creator settings."); setCreatorInfo(body.creator); setTikTokCapabilities(body.capabilities); })
      .catch((caught) => { if (!controller.signal.aborted) setError(caught instanceof Error ? caught.message : "Could not load TikTok creator settings."); });
    return () => controller.abort();
  }, [accounts, selectedDestinations]);

  useEffect(() => {
    if (!file || !file.type.startsWith("video/")) { setLocalPreviewUrl(null); return; }
    const url = URL.createObjectURL(file); setLocalPreviewUrl(url); return () => URL.revokeObjectURL(url);
  }, [file]);

  useEffect(() => {
    if (scheduledDate && scheduledTime) return;
    if (!scheduledDate) setScheduledDate(tomorrowLocalDate());
    if (!scheduledTime) setScheduledTime("09:00");
  }, [scheduledDate, scheduledTime]);

  const timezone = useMemo(
    () => Intl.DateTimeFormat().resolvedOptions().timeZone,
    []
  );

  const handleFileChange = (selectedFiles: File[]) => {
    if (!selectedFiles.length) return;
    if ((!hasInstagram || hasTikTok) && selectedFiles.length > 1 || selectedFiles.length > 10) {
      setError(hasInstagram ? "Instagram carousels support up to 10 items." : "Choose one media file for this destination.");
      return;
    }
    const invalidFile = selectedFiles.find((selectedFile) => !allowedTypes.includes(selectedFile.type));
    if (invalidFile) {
      setError(hasYouTube || hasTikTok ? "Unsupported file type. Please upload an MP4, MOV, or WebM video." : "Unsupported file type.");
      setFile(null);
      setAdditionalFiles([]);
      setUploadedMediaUrl(null);
      setUploadedMediaItems([]);
      return;
    }
    if (hasTikTok) {
      const validationError = validateTikTokVideoSelection(selectedFiles[0], { sandbox: tiktokCapabilities?.sandbox !== false });
      if (validationError) {
        setError(validationError); setFile(null); setAdditionalFiles([]); setUploadedMediaUrl(null); setUploadedMediaItems([]); setLocalPreviewUrl(null); return;
      }
    }
    setError(null);
    setVideoDuration(null);
    if ((hasYouTube || hasTikTok) && selectedFiles[0]) {
      const objectUrl = URL.createObjectURL(selectedFiles[0]); const video = document.createElement("video"); video.preload = "metadata";
      video.onloadedmetadata = () => {
        const duration = Number.isFinite(video.duration) ? video.duration : null;
        if (!duration || duration <= 0) { URL.revokeObjectURL(objectUrl); setError("Could not verify the TikTok video duration."); setFile(null); setAdditionalFiles([]); setVideoDuration(null); return; }
        const validationError = hasTikTok ? validateTikTokVideoSelection({ type: selectedFiles[0].type, size: selectedFiles[0].size, durationSec: duration }, { sandbox: tiktokCapabilities?.sandbox !== false, maxDurationSec: creatorInfo?.max_video_post_duration_sec }) : null;
        URL.revokeObjectURL(objectUrl);
        if (validationError) { setError(validationError); setFile(null); setAdditionalFiles([]); setVideoDuration(null); return; }
        setVideoDuration(duration); setError(null);
      };
      video.onerror = () => { URL.revokeObjectURL(objectUrl); setFile(null); setAdditionalFiles([]); setVideoDuration(null); setError("Could not read video metadata. Choose a supported video file."); }; video.src = objectUrl;
    }
    setFile(selectedFiles[0]);
    setAdditionalFiles(selectedFiles.slice(1));
    setUploadedMediaUrl(null);
    setUploadedMediaItems([]);
    setUploadProgress(0);
  };

  const uploadMedia = async () => {
    if (!file) {
      throw new Error("Please select a file to upload.");
    }
    if (hasTikTok) {
      if (!videoDuration) throw new Error("Could not verify the TikTok video duration. Choose the video again.");
      const validationError = validateTikTokVideoSelection({ type: file.type, size: file.size, durationSec: videoDuration }, {
        sandbox: tiktokCapabilities?.sandbox !== false, maxDurationSec: tiktokMode === "direct" ? creatorInfo?.max_video_post_duration_sec : null,
      });
      if (validationError) throw new Error(validationError);
    }

    setUploading(true);
    setUploadProgress(0);

    const { data: { session } } = await supabase.auth.getSession();
    if (!session) {
      throw new Error("Please log in to upload media.");
    }

    const filesToUpload = [file, ...additionalFiles];
    const uploaded: Array<{ url: string; type: "image" | "video" }> = [];
    for (let index = 0; index < filesToUpload.length; index += 1) {
      const selectedFile = filesToUpload[index];
      const data = await prepareMediaUpload(selectedFile, hasTikTok ? "tiktok-video" : undefined);

      await new Promise<void>((resolve, reject) => {
        const xhr = new XMLHttpRequest();
        xhr.open("PUT", data.signedUrl, true);
        xhr.setRequestHeader("Content-Type", selectedFile.type || "application/octet-stream");
        xhr.upload.onprogress = (event) => {
          if (event.lengthComputable) {
            setUploadProgress(Math.round(((index + event.loaded / event.total) / filesToUpload.length) * 100));
          }
        };
        xhr.onload = () => xhr.status >= 200 && xhr.status < 300 ? resolve() : reject(new Error("Upload failed. Please try again."));
        xhr.onerror = () => reject(new Error("Upload failed. Please try again."));
        xhr.send(selectedFile);
      });
      uploaded.push({
        url: data.url,
        type: selectedFile.type.startsWith("video/") ? "video" : "image",
      });
    }

    setUploadedMediaUrl(uploaded[0].url);
    setUploadedMediaItems(uploaded);
    setUploading(false);
    return { primaryUrl: uploaded[0].url, items: uploaded };
  };

  const handleUploadClick = async () => {
    setError(null);
    try {
      await uploadMedia();
    } catch (err: any) {
      setUploading(false);
      setError(err.message || "Failed to upload file.");
    }
  };

  const toggleDestination = (destination: Destination) => {
    setSelectedDestinations((prev) => {
      const exists = prev.some(
        (dest) =>
          dest.platform === destination.platform &&
          dest.accountId === destination.accountId
      );
      if (exists) {
        return prev.filter(
          (dest) =>
            !(
              dest.platform === destination.platform &&
              dest.accountId === destination.accountId
            )
        );
      }
      return [...prev, destination];
    });
  };

  const createDraftPost = async (
    destination: Destination,
    id: string,
    mediaUrl: string | null,
    mediaItems: Array<{ url: string; type: "image" | "video" }>,
  ) => {
    const isYouTubeDestination = destination.platform === PLATFORMS.YOUTUBE;
    const isInstagramDestination = destination.platform === PLATFORMS.INSTAGRAM;
    const isTikTokDestination = destination.platform === PLATFORMS.TIKTOK;
    const type = file?.type?.startsWith("video/") ||
      mediaUrl?.match(/\.(mp4|mov|webm|mkv|avi|m4v)(\?|#|$)/i) ? "video" : "image";
    const primary = mediaUrl ? [{ url: mediaUrl, type }] : [];
    const response = await fetch("/api/posts/draft", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        id,
        platform: destination.platform,
        accountId: destination.accountId,
        editing: false,
        prepareDelivery: true,
        caption: caption.trim(),
        title: title.trim(),
        description: description.trim(),
        visibility,
        uploadType,
        media: isYouTubeDestination ? youtubeMedia(mediaItems) : isInstagramDestination ? mediaItems : primary,
        ...(isTikTokDestination ? {
          tiktokSettings: {
            mode: tiktokMode, privacyLevel: tiktokPrivacy || null, allowComment, allowDuet, allowStitch,
            commercialContent: commercialDisclosure, brandContent, brandOrganic, isAigc, musicUsageConfirmed: musicConfirmed, consent: tiktokConsent, videoDurationSec: videoDuration,
          },
        } : {}),
      }),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok || !data.id) throw new Error(data.error || "Failed to save post.");
  };

  const validateSchedule = () => {
    return scheduleFromLocalTime(scheduledDate, scheduledTime);
  };

  function youtubeMedia(media: Array<{ url: string; type: "image" | "video" }>) {
    return [...media.filter((item) => item.type === "video").slice(0, 1),
      ...(thumbnailUrl ? [{ url: thumbnailUrl, type: "image", role: "thumbnail" }] : [])];
  }

  const handleSaveDraft = async () => {
    if (saving.current || sending.current || submitting || uploading || thumbnailUploading || !draftReady) return;
    if (!selectedDestinations.length) {
      setError("Select a destination before saving a draft.");
      return;
    }
    saving.current = true;
    setSavingDraft(true);
    setError(null);
    setSuccess(null);
    let savedCount = 0;
    try {
      const media = file && !uploadedMediaUrl ? (await uploadMedia()).items : uploadedMediaItems;
      for (const destination of selectedDestinations) {
        const key = JSON.stringify([destination.platform, destination.accountId]);
        let draft = draftIds.current.get(key);
        if (!draft) {
          draft = { id: draftId ?? crypto.randomUUID(), saved: Boolean(draftId) };
          draftIds.current.set(key, draft);
        }
        const response = await fetch("/api/posts/draft", {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            id: draft.id, editing: draft.saved, platform: destination.platform,
            accountId: destination.accountId, caption, title, description, visibility, uploadType,
            media: destination.platform === PLATFORMS.INSTAGRAM ? media :
              destination.platform === PLATFORMS.YOUTUBE ? youtubeMedia(media) : media.slice(0, 1),
            tiktokSettings: destination.platform === PLATFORMS.TIKTOK ? { mode: tiktokMode, privacyLevel: tiktokPrivacy || null, allowComment, allowDuet, allowStitch, commercialContent: commercialDisclosure, brandContent, brandOrganic, isAigc, musicUsageConfirmed: musicConfirmed, consent: false, videoDurationSec: videoDuration } : null,
          }),
        });
        const body = await response.json();
        if (!response.ok) throw new Error(body.error || "Could not save draft.");
        draft.saved = true;
        savedCount += 1;
      }
      setSuccess(savedCount === 1 ? "Draft saved." : `${savedCount} drafts saved.`);
    } catch (error) {
      const message = error instanceof Error ? error.message : "Could not save draft.";
      setError(savedCount ? `${savedCount} drafts saved. ${message}` : message);
    } finally {
      saving.current = false;
      setSavingDraft(false);
      setUploading(false);
    }
  };

  const handleSubmit = async (mode: PostMode) => {
    if (draftId || sending.current || saving.current || thumbnailUploading) return;
    if (delivery.current && delivery.current.mode !== mode) {
      setError("Finish the current submission in its original mode. Check History for any destination already sent.");
      return;
    }
    if (selectedDestinations.length === 0) {
      setError("Select at least one destination before publishing.");
      return;
    }

    if (hasYouTube) {
      if (!title.trim()) {
        setError("Title is required for YouTube.");
        return;
      }
      if (!file && !uploadedMediaUrl) {
        setError("Please upload a video.");
        return;
      }
    }

    if (hasInstagram && !file && !uploadedMediaUrl) {
      setError("Instagram requires an image or video.");
      return;
    }

    if (hasTikTok) {
      if (!file && !uploadedMediaUrl) { setError("TikTok requires a video."); return; }
      if (!videoDuration) { setError("Could not verify the TikTok video duration. Wait for the preview or choose the video again."); return; }
      const capability = tiktokCapabilities?.[tiktokMode];
      if (!capability?.available) { setError(capability?.reason || "This TikTok delivery mode is unavailable. Reload creator settings."); return; }
      if (uploadedMediaUrl && uploadedMediaItems[0]?.type !== "video") { setError("Replace this media with an MP4, MOV, or WebM video for TikTok."); return; }
      if (!tiktokConsent) { setError("Confirm that you want Postinet to send this video to TikTok."); return; }
      if (tiktokMode === "direct" && (!creatorInfo || !tiktokPrivacy)) { setError("Load the creator settings and explicitly choose TikTok privacy."); return; }
      if (tiktokMode === "direct" && videoDuration && creatorInfo?.max_video_post_duration_sec && videoDuration > creatorInfo.max_video_post_duration_sec) { setError(`This creator allows videos up to ${creatorInfo.max_video_post_duration_sec} seconds.`); return; }
      if (caption.length > 2200) { setError("TikTok captions can contain up to 2,200 characters."); return; }
      if (commercialDisclosure && !brandContent && !brandOrganic) { setError("Choose whether the commercial content promotes your brand or a third party."); return; }
      if (tiktokMode === "direct" && brandContent && tiktokPrivacy === "SELF_ONLY") { setError("Branded content cannot use Only me privacy."); return; }
      if (tiktokMode === "direct" && !musicConfirmed) { setError("Accept TikTok's Music Usage Confirmation before Direct Post."); return; }
    }

    if (!hasYouTube && !caption.trim() && !file && !uploadedMediaUrl) {
      setError("Please add a caption or upload media.");
      return;
    }

    sending.current = true;
    setSubmitting(true);
    setError(null);
    setSuccess(null);

    try {
      let mediaUrl = uploadedMediaUrl;
      let mediaItems = uploadedMediaItems;
      if (file && !uploadedMediaUrl) {
        const uploaded = await uploadMedia();
        mediaUrl = uploaded.primaryUrl;
        mediaItems = uploaded.items;
      }

      const batch = delivery.current ?? {
        mode, scheduledAt: mode === "schedule" ? validateSchedule() : undefined,
        destinations: new Map<string, DestinationAttempt>(),
      };
      delivery.current = batch;
      const { completed, incomplete } = await deliverToDestinations(
        selectedDestinations,
        batch.destinations,
        (destination, id) => createDraftPost(destination, id, mediaUrl || null, mediaItems),
        async (destination, id) => {
          const response = await fetch(mode === "schedule" ? "/api/schedule" : `/api/${destination.platform}/post`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ postId: id, platform: destination.platform, scheduledAt: batch.scheduledAt }),
          });
          const body = await response.json().catch(() => null);
          if (!response.ok || !body) throw new Error(body?.error || "Could not confirm the result. Check History.");
          if (mode === "schedule") return "scheduled";
          if (body.status === "failed") return "provider reported a failure. Check History";
          if (body.status === "published") return "published";
          return body.message || "accepted. Check History for status";
        },
      );

      if (completed.length) setSuccess(completed.join(" · "));
      if (incomplete.length) {
        setError(`${incomplete.join(" · ")}. Retrying uses the original saved posts. Check History before starting a new submission.`);
        return;
      }
      if ([...batch.destinations.values()].some((attempt) => !attempt.result)) {
        setError("Some destinations still need attention. Reselect them to resume or check History.");
        return;
      }
      delivery.current = null;
      if (mode === "schedule") {
        router.push("/dashboard/schedule");
        return;
      }

      setTitle("");
      setDescription("");
      setVisibility("private");
      setCaption("");
      setFile(null);
      setAdditionalFiles([]);
      setUploadedMediaUrl(null);
      setUploadedMediaItems([]);
      setUploadProgress(0);
      setCommercialDisclosure(false); setBrandContent(false); setBrandOrganic(false); setIsAigc(false); setMusicConfirmed(false); setTikTokConsent(false); setVideoDuration(null);
    } catch (err: any) {
      setError(err.message || "Something went wrong.");
    } finally {
      sending.current = false;
      setSubmitting(false);
    }
  };

  return (
    <PageGate>
      <div className="max-w-6xl mx-auto pt-4 pb-8 space-y-6 sm:pt-5">
        <div>
          <h1 className="text-3xl font-semibold text-white">{draftId ? "Edit draft" : "Create post"}</h1>
          <p className="text-zinc-400">Publish or schedule for your selected accounts.</p>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-[1.2fr_0.8fr] gap-6">
          <div className="rounded-2xl border border-zinc-800 bg-zinc-900/60 p-6 space-y-6">
            {hasYouTube && (
              <>
                <div>
                  <label className="block text-sm font-medium text-zinc-300 mb-2">Upload type</label>
                  <div className="flex flex-wrap gap-2">
                    {(["video", "shorts"] as YouTubeUploadType[]).map((type) => (
                      <button
                        key={type}
                        type="button"
                        onClick={() => setUploadType(type)}
                        className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors ${
                          uploadType === type
                            ? "bg-emerald-500 text-zinc-950"
                            : "border border-zinc-800 text-zinc-300"
                        }`}
                      >
                        {type === "video" ? "Video" : "Shorts"}
                      </button>
                    ))}
                  </div>
                  {uploadType === "shorts" && (
                    <p className="text-xs text-zinc-500 mt-2">
                      Shorts should be vertical and under 60 seconds.
                    </p>
                  )}
                </div>
                <div>
                  <label className="block text-sm font-medium text-zinc-300 mb-2">Title</label>
                  <input
                    className="w-full rounded-lg border border-zinc-800 bg-zinc-950 px-4 py-3 text-sm text-zinc-100 focus:ring-2 focus:ring-emerald-500 focus:outline-none"
                    placeholder="Video title"
                    value={title}
                    onChange={(e) => setTitle(e.target.value)}
                  />
                </div>
                <div>
                  <label className="block text-sm font-medium text-zinc-300 mb-2">Description (optional)</label>
                  <textarea
                    className="w-full min-h-[120px] rounded-lg border border-zinc-800 bg-zinc-950 px-4 py-3 text-sm text-zinc-100 focus:ring-2 focus:ring-emerald-500 focus:outline-none"
                    placeholder="Add a short description"
                    value={description}
                    onChange={(e) => setDescription(e.target.value)}
                  />
                </div>
                <div>
                  <label className="block text-sm font-medium text-zinc-300 mb-2">Visibility</label>
                  <select
                    className="w-full rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2 text-sm text-zinc-100"
                    value={visibility}
                    onChange={(e) => setVisibility(e.target.value as "public" | "unlisted" | "private")}
                  >
                    <option value="public">Public</option>
                    <option value="unlisted">Unlisted</option>
                    <option value="private">Private</option>
                  </select>
                </div>
                <YouTubeThumbnail url={thumbnailUrl} shorts={uploadType === "shorts"} onChange={setThumbnailUrl}
                  disabled={submitting || savingDraft} onUploading={setThumbnailUploading} />
              </>
            )}
            {hasCaptionDestination && (
              <div>
                <label className="block text-sm font-medium text-zinc-300 mb-2">Caption</label>
                <textarea
                  className="w-full min-h-[160px] rounded-lg border border-zinc-800 bg-zinc-950 px-4 py-3 text-sm text-zinc-100 focus:ring-2 focus:ring-emerald-500 focus:outline-none"
                  placeholder="Write your post..."
                  value={caption}
                  onChange={(e) => setCaption(e.target.value)}
                />
              </div>
            )}

            {hasTikTok && (
              <div className="space-y-4 rounded-xl border border-zinc-800 bg-zinc-950/70 p-4">
                <div><h3 className="font-semibold text-zinc-100">TikTok delivery</h3><p className="text-xs text-zinc-400">Direct Post publishes after processing. Send to TikTok delivers only the video; copy the caption and finish editing and publishing in TikTok.</p></div>
                <div className="flex gap-2">{(["inbox", "direct"] as const).map((mode) => { const capability = tiktokCapabilities?.[mode]; return <button key={mode} type="button" disabled={!capability?.available} title={capability?.reason || undefined} onClick={() => { setTikTokMode(mode); setTikTokPrivacy(""); setTikTokConsent(false); setError(null); }} className={`rounded-lg px-3 py-2 text-xs font-semibold disabled:cursor-not-allowed disabled:opacity-40 ${tiktokMode === mode ? "bg-emerald-500 text-zinc-950" : "border border-zinc-700 text-zinc-300"}`}>{mode === "inbox" ? "Send to TikTok" : "Direct Post"}</button>; })}</div>
                {tiktokCapabilities?.[tiktokMode]?.reason && <p className="text-xs text-amber-300">{tiktokCapabilities[tiktokMode].reason}</p>}
                {tiktokMode === "direct" && <>
                  {creatorInfo ? <div className="flex items-center gap-3 text-sm text-zinc-200">{creatorInfo.creator_avatar_url ? <img src={creatorInfo.creator_avatar_url} alt="" className="h-9 w-9 rounded-full" /> : null}<span>{creatorInfo.creator_nickname || creatorInfo.creator_username}<span className="block text-xs text-zinc-500">Maximum video duration: {creatorInfo.max_video_post_duration_sec}s</span></span></div> : <p className="text-xs text-zinc-500">Loading current creator eligibility…</p>}
                  <label className="block text-sm text-zinc-300">Privacy<select value={tiktokPrivacy} onChange={(event) => { setTikTokPrivacy(event.target.value); if (event.target.value === "SELF_ONLY") setBrandContent(false); }} className="mt-2 w-full rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2" required><option value="">Choose privacy…</option>{(creatorInfo?.privacy_level_options || []).map((option: string) => <option key={option} value={option}>{option.replaceAll("_", " ")}</option>)}</select></label>
                  <div className="grid gap-2 sm:grid-cols-3">{[["Comments", allowComment, setAllowComment, creatorInfo?.comment_disabled], ["Duet", allowDuet, setAllowDuet, creatorInfo?.duet_disabled], ["Stitch", allowStitch, setAllowStitch, creatorInfo?.stitch_disabled]].map(([label, checked, setter, disabled]) => <label key={String(label)} className="flex items-center gap-2 text-sm text-zinc-300"><input type="checkbox" checked={Boolean(checked)} disabled={Boolean(disabled)} onChange={(event) => (setter as React.Dispatch<React.SetStateAction<boolean>>)(event.target.checked)} />{label}</label>)}</div>
                </>}
                <div className="grid gap-2 text-sm text-zinc-300">
                  <label><input type="checkbox" checked={commercialDisclosure} onChange={(e) => { setCommercialDisclosure(e.target.checked); if (!e.target.checked) { setBrandContent(false); setBrandOrganic(false); } }} /> Content disclosure: this video promotes a brand, product, service, or my business</label>
                  {commercialDisclosure && <div className="ml-5 grid gap-2 border-l border-zinc-800 pl-3"><label><input type="checkbox" checked={brandOrganic} onChange={(e) => setBrandOrganic(e.target.checked)} /> Your brand / promotes my own business</label>{brandOrganic && !brandContent && <p className="text-xs text-zinc-500">Your video will be labeled “Promotional content”.</p>}<label><input type="checkbox" checked={brandContent} disabled={tiktokMode === "direct" && tiktokPrivacy === "SELF_ONLY"} onChange={(e) => setBrandContent(e.target.checked)} /> Branded content / paid partnership{tiktokMode === "direct" && tiktokPrivacy === "SELF_ONLY" ? " (unavailable with Only me)" : ""}</label>{brandContent && <p className="text-xs text-zinc-500">Your video will be labeled “Paid partnership”.</p>}</div>}
                  <label><input type="checkbox" checked={isAigc} onChange={(e) => setIsAigc(e.target.checked)} /> AI-generated content</label>{tiktokMode === "direct" && <label><input type="checkbox" checked={musicConfirmed} onChange={(e) => setMusicConfirmed(e.target.checked)} /> By posting, I agree to TikTok&apos;s {brandContent ? "Branded Content Policy and " : ""}Music Usage Confirmation</label>}<label className="font-medium text-zinc-100"><input type="checkbox" checked={tiktokConsent} onChange={(e) => setTikTokConsent(e.target.checked)} /> I own this video or have permission to share it, and I consent to send it to the selected TikTok creator</label>
                </div>
              </div>
            )}

            <div>
              <label className="block text-sm font-medium text-zinc-300 mb-2">
                {hasYouTube || hasTikTok ? "Video" : "Media"}
              </label>
              <div className="rounded-lg border border-dashed border-zinc-700 bg-zinc-950 px-4 py-4">
                <div className="flex flex-col gap-3">
                  <input
                    type="file"
                    accept={hasYouTube || hasTikTok ? "video/mp4,video/webm,video/quicktime" : "image/*,video/*"}
                    multiple={hasInstagram && !hasYouTube && !hasFacebook}
                    onChange={(e) => handleFileChange(Array.from(e.target.files || []))}
                    className="w-full text-sm text-zinc-400"
                    disabled={uploading || submitting}
                  />
                  {(file || uploadedMediaUrl) && (
                    <div className="space-y-2">
                      {(hasTikTok || hasYouTube) && (uploadedMediaUrl || localPreviewUrl) && (!hasTikTok || uploadedMediaItems[0]?.type !== "image") && <video controls preload="metadata" src={uploadedMediaUrl || localPreviewUrl || undefined} onLoadedMetadata={(event) => { const duration = event.currentTarget.duration; if (hasTikTok && Number.isFinite(duration) && duration > 0) setVideoDuration(duration); }} className="max-h-80 w-full rounded-lg bg-black object-contain" />}
                      <div className="flex items-center justify-between text-xs text-zinc-500">
                        <span>{Math.max(additionalFiles.length + 1, uploadedMediaItems.length) > 1
                          ? `${Math.max(additionalFiles.length + 1, uploadedMediaItems.length)} carousel items`
                          : file?.name || "Uploaded asset"}</span>
                        {uploadedMediaUrl && (!hasTikTok || uploadedMediaItems[0]?.type === "video") ? <span className="text-emerald-400">Ready</span> : null}
                        <button type="button" disabled={uploading || submitting || savingDraft} onClick={() => {
                          setFile(null);
                          setAdditionalFiles([]);
                          setUploadedMediaUrl(null);
                          setUploadedMediaItems([]);
                          setUploadProgress(0);
                        }} className="hover:text-zinc-100">Remove media</button>
                      </div>
                      {hasTikTok && uploadedMediaUrl && uploadedMediaItems[0]?.type !== "video" && <p className="text-sm text-rose-300">Replace this media with an MP4, MOV, or WebM video for TikTok.</p>}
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
                    </div>
                  )}
                </div>
              </div>
            </div>

            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-sm font-medium text-zinc-300">Schedule</span>
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() => setPostMode("now")}
                    className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors ${
                      postMode === "now"
                        ? "bg-emerald-500 text-zinc-950"
                        : "border border-zinc-800 text-zinc-300"
                    }`}
                  >
                    Post now
                  </button>
                  <button
                    type="button"
                    onClick={() => setPostMode("schedule")}
                    className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors ${
                      postMode === "schedule"
                        ? "bg-emerald-500 text-zinc-950"
                        : "border border-zinc-800 text-zinc-300"
                    }`}
                  >
                    Schedule
                  </button>
                </div>
              </div>
              {postMode === "schedule" && (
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
              {!draftId && <button
                type="button"
                className="flex-1 bg-emerald-500 text-zinc-950 rounded-lg px-6 py-3 hover:bg-emerald-400 transition-colors disabled:opacity-50 disabled:cursor-not-allowed font-semibold"
                onClick={() => handleSubmit(postMode)}
                disabled={submitting || uploading || thumbnailUploading || savingDraft}
              >
                {submitting ? (postMode === "schedule" ? "Scheduling..." : "Publishing...") : postMode === "schedule" ? "Schedule" : "Post now"}
              </button>}
              <button
                type="button"
                className="rounded-lg border border-zinc-700 px-6 py-3 text-sm font-semibold text-zinc-100 hover:border-zinc-500 disabled:opacity-50"
                onClick={handleSaveDraft}
                disabled={!draftReady || submitting || uploading || thumbnailUploading || savingDraft}
              >
                {savingDraft ? "Saving draft..." : "Save draft"}
              </button>
            </div>
          </div>

          <div className="rounded-2xl border border-zinc-800 bg-zinc-900/60 p-6 space-y-4">
            <div>
              <h3 className="text-lg font-semibold text-white">Destinations</h3>
              <p className="text-sm text-zinc-400">Choose one or more platforms.</p>
            </div>
            <div className="space-y-2">
              {accounts.map((account) => {
                const isSelected = selectedDestinations.some(
                  (dest) =>
                    dest.platform === account.platform &&
                    dest.accountId === account.accountId
                );
                const label = `${account.name || "Account"} · ${
                  account.platform === PLATFORMS.FACEBOOK ? "Facebook" : account.platform === PLATFORMS.INSTAGRAM ? "Instagram" : account.platform === PLATFORMS.TIKTOK ? "TikTok" : "YouTube"
                }`;
                return (
                  <label
                    key={`${account.platform}-${account.accountId}`}
                    className="flex items-center justify-between rounded-lg border border-zinc-800 bg-zinc-950 px-4 py-3 text-sm text-zinc-200"
                  >
                    <span>{label}</span>
                    <input
                      type="checkbox"
                      checked={isSelected}
                      disabled={Boolean(draftId) || savingDraft}
                      onChange={() =>
                        toggleDestination({
                          platform: account.platform,
                          accountId: account.accountId,
                          name: account.name,
                          recordId: account.recordId,
                        })
                      }
                    />
                  </label>
                );
              })}
            </div>
            <div className="rounded-lg border border-zinc-800 bg-zinc-950 p-4 text-sm text-zinc-400">
              {uploadedMediaUrl ? "Media ready" : "No media uploaded"} ·{" "}
              {hasYouTube ? (title ? "Title set" : "Title missing") : caption ? "Caption added" : "Caption missing"}
            </div>
          </div>
        </div>
      </div>
    </PageGate>
  );
}
