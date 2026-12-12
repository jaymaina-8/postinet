"use client";

/**
 * History: Your posts with creator-friendly labels. Filter from URL ?filter= supported.
 * Retry shown only when post is actually retryable (e.g. failed).
 */
import React, { Suspense, useEffect, useState } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import supabase from '@/lib/supabaseClient';
import { formatError } from '@/lib/utils';
import { PageGate, usePageScope } from '@/components/PageScope';
import { PostPreview, YouTubePostActions } from "@/components/dashboard/PostMedia";
import { PublicationRecovery } from "@/components/dashboard/PublicationRecovery";
import { publicationProgress, RecoveryPost, tikTokPublicationLabel } from "@/lib/publication-status";
import { PLATFORMS } from '@/lib/platforms';

interface Post extends RecoveryPost {
  id: string;
  content: string | null;
  title?: string | null;
  media_url: string | null;
  platform: string | null;
  platform_account_id?: string | null;
  published_once?: boolean | null;
  ai_caption: string | null;
  ai_hashtags: string | null;
  scheduled_at: string | null;
  posted_at: string | null;
  platform_post_id: string | null;
  provider_post_id: string | null;
  youtube_video_id?: string | null;
  yt_processing_status?: string | null;
  yt_upload_status?: string | null;
  yt_failure_reason?: string | null;
  error_message?: string | null;
  provider_status?: string | null;
  publishing_mode?: string | null;
  tiktok_settings?: { mode?: string; privacyLevel?: string } | null;
  provider_receipt?: any;
  metrics: any;
  created_at: string;
  status: 'draft' | 'scheduled' | 'published' | 'failed' | 'cancelled' | 'publishing' | 'uploading';
}

type FilterValue = 'all' | 'draft' | 'scheduled' | 'published' | 'failed';
const historyFields = "id,content,title,media_url,media_type,media_items,platform,platform_account_id,published_once,ai_caption,ai_hashtags,scheduled_at,posted_at,platform_post_id,provider_post_id,youtube_video_id,yt_upload_type,yt_processing_status,yt_upload_status,yt_failure_reason,error_message,provider_status,provider_container_id,publishing_mode,provider_receipt,tiktok_settings,metrics,created_at,status";

function HistoryPageContent() {
  const searchParams = useSearchParams();
  const { selectedAccount, accounts } = usePageScope();
  const [posts, setPosts] = useState<Post[]>([]);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState<FilterValue>(() => {
    const f = searchParams.get('filter');
    if (f === 'draft' || f === 'scheduled' || f === 'published' || f === 'failed') return f;
    return 'all';
  });

  useEffect(() => {
    const f = searchParams.get('filter');
    if (f === 'draft' || f === 'scheduled' || f === 'published' || f === 'failed') setFilter(f);
  }, [searchParams]);

  useEffect(() => {
    if (selectedAccount) {
      fetchPosts();
    }
  }, [filter, selectedAccount]);

  async function fetchPosts() {
    try {
      setLoading(true);
      const { data: { session } } = await supabase.auth.getSession();
      if (!session) {
        return;
      }

      // Build query
      let query = supabase
        .from('posts')
        .select(historyFields)
        .order('created_at', { ascending: false });

      if (selectedAccount?.accountId) {
        query = query.eq('platform_account_id', selectedAccount.accountId);
        query = query.eq('platform', selectedAccount.platform);
      }

      // Apply filter
      if (filter === 'draft') {
        query = query.eq('status', 'draft');
      } else if (filter === 'scheduled') {
        query = query.eq('status', 'scheduled');
      } else if (filter === 'published') {
        query = query.eq('status', 'published');
      } else if (filter === 'failed') {
        query = query.eq('status', 'failed');
      }

      const { data, error } = await query;

      // If error is about missing columns, fetch all posts without filters
      if (error && (error.message?.includes('scheduled_at') || error.message?.includes('posted_at') || error.code === '42703')) {
        console.warn('Missing columns detected, fetching all posts. Please run db/supabase_migrations.sql');
        const { data: allData, error: allError } = await supabase
          .from('posts')
          .select(historyFields)
          .order('created_at', { ascending: false });
        
        if (allError) throw allError;
        
        // Add default values for missing columns
        const postsWithDefaults = (allData || [])
          .filter((post) => {
            if (!selectedAccount?.accountId) return true;
            return (
              post.platform_account_id === selectedAccount.accountId &&
              post.platform === selectedAccount.platform
            );
          })
          .map(post => ({
            ...post,
            scheduled_at: post.scheduled_at || null,
            posted_at: post.posted_at || null,
          }));
        
        const postsWithStatus = postsWithDefaults.map(post => {
          let status: 'draft' | 'scheduled' | 'published' | 'failed' | 'cancelled' | 'publishing' | 'uploading' = 'draft';
          if (post.status === 'failed') {
            status = 'failed';
          } else if (post.status === 'cancelled') {
            status = 'cancelled';
          } else if (post.status === 'publishing') {
            status = 'publishing';
          } else if (post.status === 'uploading') {
            status = 'uploading';
          } else if (post.posted_at) {
            status = 'published';
          } else if (post.scheduled_at) {
            status = 'scheduled';
          }
          return { ...post, status };
        });
        
        setPosts(postsWithStatus);
        return;
      }

      if (error) {
        throw error;
      }

      // Add status to each post
      const postsWithStatus = (data || []).map(post => {
        let status: 'draft' | 'scheduled' | 'published' | 'failed' | 'cancelled' | 'publishing' | 'uploading' = 'draft';
        if (post.status === 'failed') {
          status = 'failed';
        } else if (post.status === 'cancelled') {
          status = 'cancelled';
        } else if (post.status === 'publishing') {
          status = 'publishing';
        } else if (post.status === 'uploading') {
          status = 'uploading';
        } else if (post.posted_at) {
          status = 'published';
        } else if (post.scheduled_at) {
          status = 'scheduled';
        }

        return {
          ...post,
          status,
        };
      });

      setPosts(postsWithStatus);
    } catch (error: any) {
      const errorInfo = formatError(error);
      console.error('Error fetching posts:', errorInfo);
      console.error('Raw error object:', error);
    } finally {
      setLoading(false);
    }
  }

  function formatDate(dateString: string | null) {
    if (!dateString) return 'N/A';
    return new Date(dateString).toLocaleString();
  }

  // Creator-friendly labels
  const statusLabels: Record<string, string> = {
    draft: 'Needs finishing',
    scheduled: 'Going out',
    published: 'Live',
    failed: 'Needs attention',
    cancelled: 'Cancelled',
    publishing: 'Publishing…',
    uploading: 'Uploading…',
  };
  function getStatusBadge(post: Post) {
    const { status, provider_status: providerStatus } = post;
    const styles: Record<string, string> = {
      draft: 'bg-zinc-500/20 text-zinc-300 border border-zinc-500/30',
      scheduled: 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/30',
      published: 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/30',
      failed: 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/30',
      cancelled: 'bg-zinc-500/20 text-zinc-300 border border-zinc-500/30',
      publishing: 'bg-blue-500/20 text-blue-300 border border-blue-500/30',
      uploading: 'bg-blue-500/20 text-blue-300 border border-blue-500/30',
    };
    const label = post.platform === PLATFORMS.TIKTOK
      ? tikTokPublicationLabel(
        status, providerStatus, post.publishing_mode ?? post.tiktok_settings?.mode,
        post.provider_receipt?.tiktok?.privacy_level ?? post.tiktok_settings?.privacyLevel,
      )
      : publicationProgress(status, providerStatus) ?? statusLabels[status] ?? status;
    return (
      <span className={`px-2 py-1 rounded text-xs font-medium ${styles[status] || styles.draft}`}>
        {label}
      </span>
    );
  }

  function getPlatformBadge(platform: string | null) {
    const styles = {
      facebook: 'bg-blue-500/20 text-blue-200 border border-blue-500/30',
      youtube: 'bg-red-500/20 text-red-200 border border-red-500/30',
      instagram: 'bg-pink-500/20 text-pink-200 border border-pink-500/30',
      tiktok: 'bg-cyan-500/20 text-cyan-100 border border-cyan-500/30',
    };
    const key = platform || 'facebook';
    return (
      <span className={`px-2 py-1 rounded text-xs font-medium ${styles[key as keyof typeof styles] || styles.facebook}`}>
        {key.charAt(0).toUpperCase() + key.slice(1)}
      </span>
    );
  }

  return (
    <PageGate>
      {/* Previous structure: filter tabs followed by full-width content cards. */}
      <div className="max-w-6xl mx-auto pt-4 pb-8">
        <div className="mb-6">
          <h1 className="text-2xl sm:text-3xl font-semibold text-white mb-2">Your posts</h1>
          <p className="text-zinc-400 text-sm">Drafts, scheduled, and published content.</p>
        </div>

      {/* Filters - creator-friendly labels */}
      <div className="mb-6 flex flex-wrap gap-2">
        {([
          { value: 'all' as const, label: 'All' },
          { value: 'draft' as const, label: 'Needs finishing' },
          { value: 'scheduled' as const, label: 'Going out' },
          { value: 'published' as const, label: 'Live' },
          { value: 'failed' as const, label: 'Needs attention' },
        ]).map(({ value, label }) => (
          <button
            key={value}
            onClick={() => setFilter(value)}
            className={`px-4 py-2 rounded-lg text-sm font-medium transition-colors ${
              filter === value
                ? 'bg-emerald-500 text-zinc-950'
                : 'border border-zinc-800 text-zinc-300 hover:border-zinc-600'
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {/* Posts List */}
      {loading ? (
        <div className="text-center py-12 text-zinc-500">Loading posts...</div>
      ) : posts.length === 0 ? (
        <div className="text-center py-12">
          <p className="text-zinc-400 text-lg">No posts found</p>
          <p className="text-zinc-500 text-sm mt-2">
            {filter === 'all'
              ? 'Start creating content to see it here'
              : `No ${statusLabels[filter] ?? filter} posts yet`}
          </p>
        </div>
      ) : (
        <div className="space-y-4">
          {posts.map((post) => (
            <div
              key={post.id}
              className="bg-zinc-900/60 rounded-xl border border-zinc-800 p-4 sm:p-5 hover:border-zinc-700 transition-colors"
            >
              <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
                <div className="flex items-start gap-4">
                  <PostPreview post={post} />
                  <div className="space-y-2">
                    <div className="flex flex-wrap items-center gap-2">
                      {getPlatformBadge(post.platform)}
                      {getStatusBadge(post)}
                      <span className="text-xs text-zinc-500">Created: {formatDate(post.created_at)}</span>
                      {post.scheduled_at && (
                        <span className="text-xs text-zinc-500">Scheduled: {formatDate(post.scheduled_at)}</span>
                      )}
                      {post.posted_at && (
                        <span className="text-xs text-zinc-500">Published: {formatDate(post.posted_at)}</span>
                      )}
                    </div>
                    <p className="text-zinc-100">{post.title || post.content || "Untitled post"}</p>
                    {post.status === "draft" && post.platform_account_id && post.published_once === false &&
                      !post.provider_post_id && !post.platform_post_id && (
                        <div className="flex gap-3"><Link href={`/dashboard/create?draft=${encodeURIComponent(post.id)}`}
                          className="text-sm text-emerald-300 hover:underline">Edit draft</Link>
                        <button type="button" className="text-sm text-rose-300 hover:underline" onClick={async () => {
                          if (!confirm("Delete this draft? Uploaded files stay in Storage.")) return;
                          try {
                            const response = await fetch(`/api/posts/draft?id=${encodeURIComponent(post.id)}`, { method: "DELETE" });
                            if (!response.ok) throw new Error();
                            await fetchPosts();
                          } catch {
                            alert("Could not delete the draft. Refresh History and try again.");
                          }
                        }}>Delete draft</button></div>
                    )}
                    <YouTubePostActions post={post} refresh={fetchPosts} channel={accounts.find((account) =>
                      account.platform === "youtube" && account.accountId === post.platform_account_id)?.name} />
                    {post.platform === PLATFORMS.TIKTOK && <div className="flex flex-wrap items-center gap-3 text-xs">
                      <span className="text-zinc-400">{post.publishing_mode === "inbox" ? "Send to TikTok" : "Direct Post"}{post.provider_status ? ` · ${post.provider_status.replaceAll("_", " ")}` : ""}</span>
                      {post.publishing_mode === "inbox" && (post.provider_status === "awaiting_creator_action" || post.provider_receipt?.tiktok?.status === "SEND_TO_USER_INBOX") && <span className="text-amber-300">Delivered to TikTok inbox; not yet published</span>}
                      {post.content && <button type="button" className="text-emerald-300 hover:underline" onClick={() => navigator.clipboard.writeText(post.content || "")}>Copy caption</button>}
                      {post.provider_receipt?.tiktok?.provider_url && (post.publishing_mode !== "inbox" || post.provider_receipt?.tiktok?.status === "PUBLISH_COMPLETE") && <a className="text-emerald-300 hover:underline" href={post.provider_receipt.tiktok.provider_url} target="_blank" rel="noreferrer">{post.provider_receipt?.tiktok?.privacy_level === "SELF_ONLY" ? "Open private TikTok video" : "View published video"}</a>}
                    </div>}
                    <PublicationRecovery post={post} refresh={fetchPosts} />
                    {(post.status === "failed" || post.provider_status === "outcome_unknown") && (
                      <p className="text-sm text-rose-300">
                        {post.error_message || "Failed to publish. Please review your connection and try again."}
                      </p>
                    )}
                  </div>
                </div>
                {post.platform !== "youtube" && (post.provider_post_id || post.platform_post_id) && (
                  <div className="text-xs text-zinc-500">Post ID: {post.provider_post_id || post.platform_post_id}</div>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
      </div>
    </PageGate>
  );
}

export default function HistoryPage() {
  return (
    <Suspense fallback={<div className="max-w-6xl mx-auto pt-4 pb-8"><p className="text-zinc-500 text-sm">Loading…</p></div>}>
      <HistoryPageContent />
    </Suspense>
  );
}
