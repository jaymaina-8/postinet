import { after, NextResponse } from 'next/server';
import { timingSafeEqual } from 'node:crypto';
import supabaseAdmin from '@/lib/supabaseAdmin';
import { FacebookProviderError, facebookPublicationReceipt, postToFacebook } from '@/lib/facebook/postToFacebook';
import { refreshYouTubeAccessToken, YouTubeRefreshError } from '@/lib/youtube/client';
import { YouTubeUploadRejected, YouTubeUploadUncertain, uploadYouTubeVideo } from '@/lib/youtube/upload';
import { reconcileYouTube, reconciliationFields } from '@/lib/youtube/reconcile';
import { InstagramProviderError } from '@/lib/instagram/client';
import { instagramFailureMessage, InstagramPublicationUncertain, instagramPublicationReceipt, publishInstagramPost } from '@/lib/instagram/publish';
import { publishingFailure, savePublishingAttempt } from '@/lib/publishing-attempt';
import { metaPublicationFields, reconcileMetaPublication } from '@/lib/meta-publication';
import { deliverTikTokPost } from '@/lib/tiktok/delivery';
import { reconcileTikTokPost, tikTokReconciliationFields } from '@/lib/tiktok/reconcile';
import { tikTokDirectPostEnabled, tikTokUploadEnabled } from '@/lib/tiktok/config';
import { getProviderCredential, updateOwnedYouTubeCredential } from '@/lib/provider-credentials';
import { publishingUnavailable } from '@/lib/publishing-policy';
import { ownedMediaUrl } from '@/lib/owned-media';
import { ReconciliationError } from '@/lib/reconciliation-error';

const batchSize = 8;
const runBudgetMs = 240_000;
const recoveryAgeMs = 10 * 60_000;
const dbTimeout = () => AbortSignal.timeout(8_000);
const allowance = { facebook: 45_000, instagram: 75_000, youtube: 140_000, tiktok: 215_000 };
type Platform = keyof typeof allowance;
type ScheduledPost = Parameters<typeof deliverTikTokPost>[0] & {
  platform: Platform; scheduled_at: string; updated_at: string | null;
  media_type: string | null; media_items: Parameters<typeof publishInstagramPost>[0]['media'] | null;
  title: string | null; description: string | null; visibility: string | null;
};
type Outcome = { state: 'published' | 'processing' | 'failed' | 'uncertain'; rateLimited?: boolean };

function isAuthorized(request: Request, secret: string) {
  const received = Buffer.from(request.headers.get('Authorization') || '');
  const expected = Buffer.from(`Bearer ${secret}`);
  return received.length === expected.length && timingSafeEqual(received, expected);
}

async function reconcileAccepted(runId: string) {
  const cutoff = new Date(Date.now() - 60_000).toISOString();
  const meta = async (platform: 'facebook' | 'instagram') => {
    const { data, error } = await supabaseAdmin.from('posts').select(metaPublicationFields)
      .eq('platform', platform).eq('status', 'publishing')
      .not(platform === 'facebook' ? 'provider_post_id' : 'provider_container_id', 'is', null)
      .or('provider_last_checked_at.is.null,provider_last_checked_at.lt.' + cutoff)
      .order('provider_last_checked_at', { ascending: true, nullsFirst: true }).order('id').limit(1).abortSignal(dbTimeout());
    if (error) throw new ReconciliationError('candidate_query', 'Could not select Meta reconciliation candidates.');
    if (!data?.[0]) return null;
    const result = await reconcileMetaPublication(data[0]);
    return { status: result.status, transitioned: result.status === 'published' };
  };
  const youtube = async () => {
    const pending = await supabaseAdmin.from('posts').select(reconciliationFields)
      .eq('platform', 'youtube').in('status', ['publishing', 'published'])
      .or('youtube_video_id.not.is.null,provider_post_id.not.is.null,platform_post_id.not.is.null')
      .or('status.eq.publishing,provider_receipt->youtube->>thumbnailStatus.eq.applying,provider_receipt->youtube->>thumbnailStatus.eq.waiting')
      .or('provider_receipt->youtube->>statusCheckPaused.is.null,provider_receipt->youtube->>statusCheckPaused.neq.true')
      .or('yt_last_checked_at.is.null,yt_last_checked_at.lt.' + cutoff)
      .order('yt_last_checked_at', { ascending: true, nullsFirst: true }).order('id').limit(1).abortSignal(dbTimeout());
    if (pending.error) throw new ReconciliationError('candidate_query', 'Could not select YouTube reconciliation candidates.');
    const post = pending.data?.[0];
    return post ? await reconcileYouTube(post) : null;
  };
  const tiktok = async () => {
    const pending = await supabaseAdmin.from('posts').select(tikTokReconciliationFields)
      .eq('platform', 'tiktok').eq('status', 'publishing').not('provider_post_id', 'is', null)
      .or('provider_last_checked_at.is.null,provider_last_checked_at.lt.' + cutoff)
      .order('provider_last_checked_at', { ascending: true, nullsFirst: true }).order('id').limit(1).abortSignal(dbTimeout());
    if (pending.error) throw new ReconciliationError('candidate_query', 'Could not select TikTok reconciliation candidates.');
    if (!pending.data?.[0]) return null;
    const result = await reconcileTikTokPost(pending.data[0]);
    return { ...result, status: ['published', 'failed'].includes(result.status) ? result.status : 'publishing' };
  };
  const tasks = { facebook: () => meta('facebook'), instagram: () => meta('instagram'), youtube, tiktok };
  const results = await Promise.allSettled(Object.entries(tasks).map(async ([platform, check]) => {
    try {
      return await check();
    } catch (error) {
      console.warn(JSON.stringify({ event: 'scheduler.reconciliation_deferred', run_id: runId, platform,
        category: error instanceof ReconciliationError ? error.category : 'status_check' }));
      throw error;
    }
  }));
  const completed = results.flatMap((item) => item.status === 'fulfilled' && item.value ? [item.value] : []);
  return {
    checked: completed.length, published: completed.filter((item) => item.transitioned).length,
    processing: completed.filter((item) => item.status === 'publishing').length,
    failed: completed.filter((item) => item.status === 'failed').length,
    deferred: results.filter((item) => item.status === 'rejected').length,
  };
}

async function recoverInterrupted() {
  const staleBefore = new Date(Date.now() - recoveryAgeMs).toISOString();
  const withoutReceipt = <T extends { is: (column: string, value: null) => T }>(query: T) =>
    query.is('provider_post_id', null).is('platform_post_id', null).is('youtube_video_id', null).is('provider_container_id', null);
  const listing = withoutReceipt(supabaseAdmin.from('posts').select('id,user_id,platform,provider_status,updated_at')
    .eq('status', 'publishing').eq('published_once', false).not('scheduled_at', 'is', null));
  const { data, error } = await listing.or('provider_status.is.null,provider_status.neq.outcome_unknown')
    .or(`updated_at.lt.${staleBefore},and(updated_at.is.null,scheduled_at.lt.${staleBefore})`)
    .order('updated_at', { ascending: true, nullsFirst: true }).order('id').limit(batchSize).abortSignal(dbTimeout());
  if (error) throw error;
  const counts = { retryable: 0, unconfirmed: 0, deferred: 0 };
  // One statement per row keeps version checks atomic against the original worker.
  for (const post of data ?? []) {
    const beforeSubmit = post.provider_status === 'scheduled_preparing';
    const update = withoutReceipt(supabaseAdmin.from('posts').update({
      ...publishingFailure(!beforeSubmit, 'The previous scheduler run stopped before submission. You can retry this post.'),
      updated_at: new Date().toISOString(),
    }).eq('id', post.id).eq('user_id', post.user_id).eq('platform', post.platform)
      .eq('status', 'publishing').eq('published_once', false));
    const stage = post.provider_status === null ? update.is('provider_status', null) : update.eq('provider_status', post.provider_status);
    const { data: saved, error: writeError } = await (post.updated_at === null
      ? stage.is('updated_at', null) : stage.eq('updated_at', post.updated_at)).abortSignal(dbTimeout()).select('id').maybeSingle();
    if (writeError) counts.deferred += 1;
    else if (saved) counts[beforeSubmit ? 'retryable' : 'unconfirmed'] += 1;
  }
  return counts;
}

async function deliverScheduled(post: ScheduledPost, version: string): Promise<Outcome> {
  if (post.platform === 'tiktok') {
    try {
      await deliverTikTokPost(post);
      return { state: 'processing' };
    } catch (error) {
      return { state: error instanceof Error && 'uncertain' in error && error.uncertain ? 'uncertain' : 'failed',
        rateLimited: error instanceof Error && 'status' in error && error.status === 429 };
    }
  }

  if (!post.platform_account_id) throw new Error('Missing destination after claim');
  const attempt = { ...post, platform_account_id: post.platform_account_id };
  let submitting = false;
  let accepted: Record<string, unknown> | undefined;
  let reconnect = false;
  const submit = async (extra: Record<string, unknown> = {}) => {
    await savePublishingAttempt(attempt, { ...extra, provider_status: 'submitting' }, version);
    submitting = true;
  };

  try {
    if ((post.media_url && !ownedMediaUrl(post.media_url, post.user_id)) ||
        (post.platform === 'instagram' && Array.isArray(post.media_items) && post.media_items.some((item) => !ownedMediaUrl(item?.url, post.user_id)))) {
      await savePublishingAttempt(attempt, publishingFailure(false, 'Use media uploaded to your Postinet account.', 'failed'), version);
      return { state: 'failed' };
    }
    const credential = await getProviderCredential({
      userId: post.user_id, platform: post.platform, destinationId: attempt.platform_account_id,
    }).catch(() => {
      reconnect = true;
      throw new Error('Destination credentials unavailable.');
    });
    if (post.platform !== 'youtube' && (!credential.accessToken ||
      (credential.expiresAt && new Date(credential.expiresAt).getTime() <= Date.now()))) {
      reconnect = true;
      throw new Error('Destination credentials expired.');
    }

    if (post.platform === 'facebook') {
      await submit();
      const receipt = await postToFacebook({
        pageId: attempt.platform_account_id, pageAccessToken: credential.accessToken,
        message: (post.content || '').trim(), imageUrl: post.media_url || undefined,
      });
      accepted = facebookPublicationReceipt(receipt, post.media_url);
    } else if (post.platform === 'instagram') {
      const receipt = await publishInstagramPost({
        accountId: attempt.platform_account_id, accessToken: credential.accessToken, caption: post.content || '',
        media: Array.isArray(post.media_items) && post.media_items.length ? post.media_items : post.media_url
          ? [{ url: post.media_url, type: post.media_type === 'video' || /\.(mp4|mov|webm|mkv|avi|m4v)([?#]|$)/i.test(post.media_url) ? 'video' : 'image' }] : [],
        beforePublish: async (id) => {
          const latest = await getProviderCredential({ userId: post.user_id, platform: 'instagram', destinationId: attempt.platform_account_id }).catch(() => null);
          if (latest?.accessToken !== credential.accessToken || latest.updatedAt !== credential.updatedAt) {
            reconnect = true;
            throw new Error('Instagram connection changed.');
          }
          await submit({ provider_container_id: id });
        },
        signal: AbortSignal.timeout(55_000),
      });
      accepted = instagramPublicationReceipt(receipt);
    } else {
      if (!credential.refreshToken) {
        reconnect = true;
        throw new Error('The YouTube channel must be reconnected.');
      }
      if (!post.media_url || !post.title) {
        await savePublishingAttempt(attempt, publishingFailure(false, 'A video and title are required for YouTube.', 'failed'), version);
        return { state: 'failed' };
      }
      const token = await refreshYouTubeAccessToken(credential.refreshToken);
      await updateOwnedYouTubeCredential(post.user_id, credential, {
        access_token: token.accessToken, token_expires_at: new Date(Date.now() + token.expiresIn * 1000).toISOString(),
        ...(token.refreshToken ? { refresh_token: token.refreshToken } : {}),
      });
      await submit();
      const receipt = await uploadYouTubeVideo({
        accessToken: token.accessToken, title: post.title, description: post.description || '',
        visibility: post.visibility === 'public' || post.visibility === 'unlisted' ? post.visibility : 'private',
        mediaUrl: post.media_url, signal: AbortSignal.timeout(110_000),
      });
      accepted = {
        status: 'publishing', provider_status: 'processing', published_once: true,
        provider_post_id: receipt.videoId, platform_post_id: receipt.videoId, youtube_video_id: receipt.videoId,
        yt_upload_status: 'uploaded', yt_last_checked_at: null,
      };
    }
    await savePublishingAttempt(attempt, accepted);
    return { state: accepted.status === 'published' ? 'published' : 'processing' };
  } catch (error) {
    if (accepted) {
      await savePublishingAttempt(attempt, accepted);
      return { state: accepted.status === 'published' ? 'published' : 'processing' };
    }
    const uncertain = submitting && (error instanceof InstagramPublicationUncertain ||
      error instanceof YouTubeUploadUncertain || error instanceof FacebookProviderError && error.ambiguous);
    reconnect ||= error instanceof YouTubeRefreshError && error.reconnectRequired ||
      error instanceof YouTubeUploadRejected && error.httpStatus === 401 || error instanceof InstagramProviderError && error.code === 190 ||
      error instanceof FacebookProviderError && error.reconnectRequired;
    const rateLimited = error instanceof YouTubeUploadRejected && error.httpStatus === 429 ||
      error instanceof FacebookProviderError && error.rateLimited || error instanceof InstagramProviderError && error.rateLimited;
    const permanent = error instanceof YouTubeUploadRejected && error.httpStatus === 400 ||
      error instanceof FacebookProviderError && !error.ambiguous && !error.rateLimited ||
      error instanceof InstagramProviderError && !error.transient && !error.rateLimited;
    const message = reconnect ? 'Reconnect the destination account before retrying.' :
      post.platform === 'instagram' ? instagramFailureMessage(error) :
      error instanceof FacebookProviderError || error instanceof YouTubeUploadRejected || error instanceof YouTubeRefreshError ? error.message :
      'Publishing failed. Review the destination and media before retrying.';
    await savePublishingAttempt(attempt, publishingFailure(uncertain, message, reconnect ? 'reconnect_required' : permanent ? 'failed' : 'retryable_failure'),
      submitting ? undefined : version);
    return { state: uncertain ? 'uncertain' : 'failed', rateLimited };
  }
}

export async function POST(request: Request) {
  const unavailable = publishingUnavailable();
  if (unavailable) return unavailable;
  const secret = process.env.CRON_SECRET;
  if (!secret) return NextResponse.json({ ok: false, error: 'Invalid scheduler configuration' }, { status: 500 });
  if (!isAuthorized(request, secret)) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  const runId = crypto.randomUUID();
  after(() => runScheduler(runId));
  return NextResponse.json({ ok: true, accepted: true, run_id: runId }, { status: 202 });
}

async function runScheduler(runId: string) {
  const startedAt = Date.now();
  const nowIso = new Date(startedAt).toISOString();
  console.info(JSON.stringify({ event: 'scheduler.started', run_id: runId, at: nowIso }));
  const report = {
    run_id: runId, due_count: null as number | null, selected_count: 0, processed: 0,
    published: 0, processing: 0, failed: 0, skipped: 0, uncertain_count: 0, worker_error_count: 0,
    reconciliation: null as Awaited<ReturnType<typeof reconcileAccepted>> | null,
    recovery: null as Awaited<ReturnType<typeof recoverInterrupted>> | null,
  };
  let ok = true;
  const maintenance = Promise.allSettled([reconcileAccepted(runId), recoverInterrupted()]);
  try {
    const direct = tikTokDirectPostEnabled();
    const inbox = tikTokUploadEnabled();
    const findDue = () => {
      const query = supabaseAdmin.from('posts').select(
        'id,user_id,scheduled_at,platform,platform_account_id,content,media_url,media_type,media_items,title,description,visibility,updated_at,publishing_mode,publishing_consent_at,tiktok_settings',
        { count: 'exact' },
      ).eq('status', 'scheduled').eq('published_once', false)
        .is('provider_post_id', null).is('platform_post_id', null).is('youtube_video_id', null)
        .in('platform', direct || inbox ? ['facebook', 'instagram', 'youtube', 'tiktok'] : ['facebook', 'instagram', 'youtube'])
        .lte('scheduled_at', nowIso).order('scheduled_at').order('id').limit(batchSize).abortSignal(dbTimeout());
      if (direct !== inbox) {
        const mode = direct ? 'direct' : 'inbox';
        return query.or(`platform.neq.tiktok,publishing_mode.eq.${mode},and(publishing_mode.is.null,tiktok_settings->>mode.eq.${mode})`);
      }
      return query;
    };
    const { data: scheduledPosts, count, error } = await findDue();
    if (error) throw new Error('Due post query failed.');
    report.due_count = count;
    report.selected_count = scheduledPosts?.length ?? 0;
    const rateLimited = new Set<Platform>();

    for (const scheduledPost of (scheduledPosts ?? []) as ScheduledPost[]) {
      if (rateLimited.has(scheduledPost.platform) ||
          Date.now() + allowance[scheduledPost.platform] + 10_000 > startedAt + runBudgetMs) {
        report.skipped += 1;
        continue;
      }
      try {
        const processedAt = new Date().toISOString();
        const missing = !scheduledPost.platform_account_id;
        const claim = supabaseAdmin.from('posts').update({ status: missing ? 'failed' : 'publishing', updated_at: processedAt,
          provider_status: missing ? 'failed' : scheduledPost.platform === 'tiktok' ? 'uploading' : 'scheduled_preparing',
          error_message: missing ? 'The scheduled post has no destination.' : null,
          ...(scheduledPost.platform === 'instagram' ? { provider_container_id: null } : {}),
        }).eq('id', scheduledPost.id).eq('user_id', scheduledPost.user_id).eq('platform', scheduledPost.platform)
          .eq('status', 'scheduled').eq('published_once', false)
          .is('provider_post_id', null).is('youtube_video_id', null).is('platform_post_id', null)
          .eq('scheduled_at', scheduledPost.scheduled_at);
        const destinationClaim = scheduledPost.platform_account_id === null
          ? claim.is('platform_account_id', null) : claim.eq('platform_account_id', scheduledPost.platform_account_id);
        const { data: claimedPost, error: claimError } = await (scheduledPost.updated_at
          ? destinationClaim.eq('updated_at', scheduledPost.updated_at) : destinationClaim.is('updated_at', null))
          .abortSignal(dbTimeout()).select('updated_at').maybeSingle();
        if (claimError) throw claimError;
        if (!claimedPost) {
          report.skipped += 1;
          continue;
        }
        report.processed += 1;
        const outcome = missing ? { state: 'failed' as const } : await deliverScheduled(scheduledPost, claimedPost.updated_at);
        if (outcome.rateLimited || outcome.state === 'uncertain') rateLimited.add(scheduledPost.platform);
        if (outcome.state === 'uncertain') report.uncertain_count += 1;
        else report[outcome.state] += 1;
      } catch {
        report.worker_error_count += 1;
      }
    }
  } catch {
    ok = false;
  }
  const [reconciled, recovery] = await maintenance;
  if (reconciled.status === 'fulfilled') report.reconciliation = reconciled.value;
  if (recovery.status === 'fulfilled') report.recovery = recovery.value;
  if (recovery.status === 'rejected') report.worker_error_count += 1;
  const result = { ok, ...report,
    deferred_count: report.due_count === null ? null : Math.max(0, report.due_count - report.selected_count),
    published: report.published + (report.reconciliation?.published ?? 0),
    duration_ms: Date.now() - startedAt,
  };
  console.info(JSON.stringify({ event: 'scheduler.completed', ...result }));
}
