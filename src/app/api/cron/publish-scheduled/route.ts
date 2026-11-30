import { NextResponse } from 'next/server';
import crypto from 'crypto';
import supabaseAdmin from '@/lib/supabaseAdmin';
import { PLATFORMS } from '@/lib/platforms';
import { FacebookProviderError, postToFacebook } from '@/lib/facebook/postToFacebook';
import { refreshYouTubeAccessToken } from '@/lib/youtube/client';
import { YouTubeUploadUncertain, uploadYouTubeVideo } from '@/lib/youtube/upload';
import { reconcileYouTube, reconciliationFields } from '@/lib/youtube/reconcile';
import { InstagramProviderError } from '@/lib/instagram/client';
import { publishInstagramPost } from '@/lib/instagram/publish';
import { deliverTikTokPost } from '@/lib/tiktok/delivery';
import { reconcileTikTokPost } from '@/lib/tiktok/reconcile';
import { tikTokDirectPostEnabled, tikTokUploadEnabled } from '@/lib/tiktok/config';
import { getProviderCredential, rotateProviderCredential } from '@/lib/provider-credentials';

/**
 * Cron is stateless; scheduling is database-driven.
 * Exactly-once is enforced via atomic claim + terminal states.
 * This endpoint is safe to run repeatedly.
 */
function isAuthorized(request: Request) {
  const authHeader = request.headers.get('Authorization');
  const secret = process.env.CRON_SECRET;
  return Boolean(secret && authHeader === `Bearer ${secret}`);
}

function getMediaKind(mediaUrl?: string | null) {
  if (!mediaUrl) {
    return 'none';
  }
  const lower = mediaUrl.toLowerCase();
  if (lower.match(/\.(mp4|mov|webm|mkv|avi|m4v)(\?|#|$)/)) {
    return 'video';
  }
  if (lower.match(/\.(jpg|jpeg|png|gif|webp)(\?|#|$)/)) {
    return 'image';
  }
  return 'unknown';
}

import { publishingUnavailable } from "@/lib/publishing-policy";

export async function POST(request: Request) {
  const unavailable = publishingUnavailable();
  if (unavailable) return unavailable;
  if (!process.env.CRON_SECRET) {
    console.error('[CRON] Missing CRON_SECRET configuration');
    return NextResponse.json(
      { ok: false, error: 'Invalid environment configuration' },
      { status: 500 }
    );
  }

  if (!isAuthorized(request)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const runId = crypto.randomUUID();
  const startIso = new Date().toISOString();
  console.log(`[CRON] run_id=${runId} now_utc=${startIso} start`);

  try {
    const nowIso = new Date().toISOString();
    const pending = await supabaseAdmin.from('posts').select(reconciliationFields)
      .eq('platform', PLATFORMS.YOUTUBE)
      .in('status', ['publishing', 'published'])
      .or('youtube_video_id.not.is.null,provider_post_id.not.is.null,platform_post_id.not.is.null')
      .or('status.eq.publishing,provider_receipt->youtube->>thumbnailStatus.eq.applying,provider_receipt->youtube->>thumbnailStatus.eq.waiting')
      .or('yt_last_checked_at.is.null,yt_last_checked_at.lt.' + new Date(Date.now() - 60_000).toISOString())
      .order('yt_last_checked_at', { ascending: true, nullsFirst: true }).limit(5);
    if (pending.error) console.error('[CRON] YouTube reconciliation lookup failed');
    const reconciled = await Promise.allSettled((pending.data || []).map(async (post) => {
      try {
        return await reconcileYouTube(post);
      } catch {
        console.error(`[CRON] YouTube reconciliation deferred for ${post.id}`);
      }
    }));
    const youtubePublishedCount = reconciled.filter((item) => item.status === 'fulfilled' && item.value?.transitioned).length;
    const tiktokPending = await supabaseAdmin.from('posts').select('id,user_id,platform_account_id,provider_post_id,publishing_mode,tiktok_settings')
      .eq('platform', PLATFORMS.TIKTOK).eq('status', 'publishing').not('provider_post_id', 'is', null)
      .or('provider_last_checked_at.is.null,provider_last_checked_at.lt.' + new Date(Date.now() - 60_000).toISOString()).limit(10);
    const tiktokReconciled = await Promise.allSettled((tiktokPending.data || []).map((post: any) => reconcileTikTokPost(post)));
    const tiktokPublishedCount = tiktokReconciled.filter((item) => item.status === 'fulfilled' && item.value.transitioned).length;

    const { data: scheduledPosts, error } = await supabaseAdmin
      .from('posts')
      .select(
        `
        id,
        user_id,
        scheduled_at,
        platform,
        platform_account_id,
        published_once,
        content,
        media_url,
        media_items,
        title,
        description,
        visibility,
        status
      `
      )
      .eq('status', 'scheduled')
      .eq('published_once', false)
      .in('platform', [PLATFORMS.FACEBOOK, PLATFORMS.YOUTUBE, PLATFORMS.INSTAGRAM, PLATFORMS.TIKTOK])
      // A delayed or missed cron invocation must still pick up every due post.
      .lte('scheduled_at', nowIso)
      .order('scheduled_at', { ascending: true });

    if (error) {
      throw error;
    }

    if (!scheduledPosts || scheduledPosts.length === 0) {
      console.log(
        `[CRON] run_id=${runId} now_utc=${new Date().toISOString()} selected_count=0 claimed_count=0 youtube_published_count=0 youtube_failed_count=0 fb_published_count=0 fb_failed_count=0`
      );
      return NextResponse.json({
        ok: true,
        processed: 0,
        published: youtubePublishedCount + tiktokPublishedCount,
        failed: 0,
        run_id: runId,
        tiktok_published_count: tiktokPublishedCount,
      });
    }

    const eligibleCount = scheduledPosts.length;
    let claimedCount = 0;
    let youtubeAcceptedCount = 0;
    let youtubeFailedCount = 0;
    let fbPublishedCount = 0;
    let fbFailedCount = 0;
    let instagramPublishedCount = 0;
    let instagramFailedCount = 0;
    let tiktokAcceptedCount = 0;
    let tiktokFailedCount = 0;

    for (const scheduledPost of scheduledPosts) {
      const tiktokSettings = scheduledPost.platform === PLATFORMS.TIKTOK
        ? await supabaseAdmin.from('posts').select('publishing_mode,publishing_consent_at,tiktok_settings')
          .eq('id', scheduledPost.id).eq('status', 'scheduled').eq('scheduled_at', scheduledPost.scheduled_at).maybeSingle()
        : null;
      if (tiktokSettings && (!tiktokSettings.data ||
          (tiktokSettings.data.publishing_mode === 'direct' ? !tikTokDirectPostEnabled() : !tikTokUploadEnabled()))) continue;
      const processedAt = new Date().toISOString();
      const { data: claimedPost, error: claimError } = await supabaseAdmin
        .from('posts')
        .update({ status: 'publishing', updated_at: processedAt,
          ...(tiktokSettings ? { provider_status: 'uploading' } : {}) })
        .eq('id', scheduledPost.id)
        .eq('status', 'scheduled')
        .eq('published_once', false)
        .is('provider_post_id', null).is('youtube_video_id', null).is('platform_post_id', null)
        .eq('scheduled_at', scheduledPost.scheduled_at)
        .select('id')
        .maybeSingle();

      if (claimError) {
        throw claimError;
      }

      if (!claimedPost) {
        continue;
      }

      claimedCount += 1;
      const mediaKind = getMediaKind(scheduledPost?.media_url);
      console.log(
        `[CRON] run_id=${runId} now_utc=${processedAt} post_id=${scheduledPost.id} media=${mediaKind} platform=${scheduledPost.platform}`
      );

      if (scheduledPost.published_once) {
        const { error: updateError } = await supabaseAdmin
          .from('posts')
          .update({
            status: 'published',
            updated_at: processedAt,
          })
          .eq('id', scheduledPost.id);
        if (updateError) {
          throw updateError;
        }
        continue;
      }

      if (scheduledPost.platform === PLATFORMS.FACEBOOK) {
        const pageId = scheduledPost.platform_account_id;
        if (!pageId) {
          const { error: updateError } = await supabaseAdmin
            .from('posts')
            .update({
              status: 'failed',
              error_message: 'Missing Facebook Page ID for scheduled post',
              updated_at: processedAt,
            })
            .eq('id', scheduledPost.id);
          if (updateError) {
            throw updateError;
          }
          fbFailedCount += 1;
          continue;
        }

        const { data: connection, error: connectionError } = await supabaseAdmin
          .from('connected_accounts')
          .select('id')
          .eq('user_id', scheduledPost.user_id)
          .eq('platform', PLATFORMS.FACEBOOK)
          .eq('facebook_page_id', pageId)
          .single();

        if (connectionError || !connection) {
          const { error: updateError } = await supabaseAdmin
            .from('posts')
            .update({
              status: 'failed',
              error_message: 'Facebook Page connection not found',
              updated_at: processedAt,
            })
            .eq('id', scheduledPost.id);
          if (updateError) {
            throw updateError;
          }
          fbFailedCount += 1;
          continue;
        }

        let credential;
        try {
          credential = await getProviderCredential({ userId: scheduledPost.user_id, platform: 'facebook', destinationId: pageId });
        } catch {
          await supabaseAdmin.from('posts').update({ status: 'failed', error_message: 'Facebook Page must be reconnected', updated_at: processedAt }).eq('id', scheduledPost.id).eq('user_id', scheduledPost.user_id);
          fbFailedCount += 1;
          continue;
        }

        if (credential.expiresAt && new Date(credential.expiresAt).getTime() < Date.now()) {
          const { error: updateError } = await supabaseAdmin
            .from('posts')
            .update({
              status: 'failed',
              error_message: 'Facebook Page access token expired',
              updated_at: processedAt,
            })
            .eq('id', scheduledPost.id);
          if (updateError) {
            throw updateError;
          }
          fbFailedCount += 1;
          continue;
        }

        const message = (scheduledPost.content || '').trim();
        const imageUrl = scheduledPost.media_url || undefined;

        try {
          const postResult = await postToFacebook({
            pageId,
            pageAccessToken: credential.accessToken,
            message,
            imageUrl,
          });

          const { error: postUpdateError } = await supabaseAdmin
            .from('posts')
            .update({
              status: 'published',
              error_message: null,
              published_once: true,
              posted_at: processedAt,
              published_at: processedAt,
              provider_post_id: postResult.id,
              platform_post_id: postResult.id,
              updated_at: processedAt,
            })
            .eq('id', scheduledPost.id);
          if (postUpdateError) {
            throw postUpdateError;
          }

          fbPublishedCount += 1;
        } catch (postError: any) {
          console.error(
            `[CRON] run_id=${runId} now_utc=${processedAt} publish_failed post_id=${scheduledPost.id} error=${postError?.message || 'unknown'}`
          );
          const { error: postUpdateError } = await supabaseAdmin
            .from('posts')
            .update({
              status: postError instanceof FacebookProviderError && postError.ambiguous ? 'publishing' : 'failed',
              error_message: postError?.message || 'Failed to publish to Facebook',
              updated_at: processedAt,
            })
            .eq('id', scheduledPost.id);
          if (postUpdateError) {
            throw postUpdateError;
          }
          fbFailedCount += 1;
        }
        continue;
      }

      if (scheduledPost.platform === PLATFORMS.INSTAGRAM) {
        const { data: account } = await supabaseAdmin
          .from('platform_accounts')
          .select('id, platform_account_id, connection_status')
          .eq('user_id', scheduledPost.user_id)
          .eq('platform', PLATFORMS.INSTAGRAM)
          .eq('platform_account_id', scheduledPost.platform_account_id || '')
          .maybeSingle();
        let credential = null;
        if (account && account.connection_status === 'connected') {
          try { credential = await getProviderCredential({ userId: scheduledPost.user_id, platform: 'instagram', destinationId: account.platform_account_id }); }
          catch { credential = null; }
        }

        if (!account || account.connection_status !== 'connected' || !credential?.accessToken) {
          await supabaseAdmin.from('posts').update({
            status: 'failed',
            provider_status: 'reconnect_required',
            error_message: 'Instagram account must be reconnected',
            updated_at: processedAt,
          }).eq('id', scheduledPost.id);
          instagramFailedCount += 1;
          continue;
        }

        const storedMedia = Array.isArray(scheduledPost.media_items)
          ? scheduledPost.media_items
          : scheduledPost.media_url
            ? [{ url: scheduledPost.media_url, type: mediaKind === 'video' ? 'video' : 'image' }]
            : [];
        try {
          const receipt = await publishInstagramPost({
            accountId: account.platform_account_id,
            accessToken: credential.accessToken,
            caption: scheduledPost.content || '',
            media: storedMedia,
          });
          await supabaseAdmin.from('posts').update({
            status: 'published',
            provider_status: 'published',
            error_message: null,
            published_once: true,
            posted_at: processedAt,
            published_at: processedAt,
            provider_post_id: receipt.providerMediaId,
            platform_post_id: receipt.providerMediaId,
            provider_container_id: receipt.containerId,
            provider_receipt: receipt,
            updated_at: processedAt,
          }).eq('id', scheduledPost.id);
          instagramPublishedCount += 1;
        } catch (postError) {
          const providerError = postError instanceof InstagramProviderError ? postError : null;
          await supabaseAdmin.from('posts').update({
            status: providerError?.ambiguous ? 'publishing' : 'failed',
            provider_status: providerError?.ambiguous ? 'outcome_unknown' : 'failed',
            error_message: postError instanceof Error ? postError.message : 'Instagram publishing failed',
            provider_receipt: providerError ? {
              code: providerError.code,
              subcode: providerError.subcode,
              transient: providerError.transient,
              rate_limited: providerError.rateLimited,
              ambiguous: providerError.ambiguous,
            } : null,
            updated_at: processedAt,
          }).eq('id', scheduledPost.id);
          instagramFailedCount += 1;
        }
        continue;
      }

      if (scheduledPost.platform === PLATFORMS.TIKTOK) {
        try {
          await deliverTikTokPost({ ...scheduledPost, ...tiktokSettings?.data });
          tiktokAcceptedCount += 1;
        } catch {
          tiktokFailedCount += 1;
        }
        continue;
      }

      if (scheduledPost.platform !== PLATFORMS.YOUTUBE) {
        const { error: updateError } = await supabaseAdmin
          .from('posts')
          .update({
            status: 'failed',
            error_message: 'Unsupported platform for scheduled publishing',
            updated_at: processedAt,
          })
          .eq('id', scheduledPost.id);
        if (updateError) {
          throw updateError;
        }
        youtubeFailedCount += 1;
        continue;
      }

      if (!scheduledPost.platform_account_id) {
        const { error: updateError } = await supabaseAdmin
          .from('posts')
          .update({
            status: 'failed',
            error_message: 'Missing YouTube channel ID for scheduled post',
            updated_at: processedAt,
          })
          .eq('id', scheduledPost.id);
        if (updateError) {
          throw updateError;
        }
        youtubeFailedCount += 1;
        continue;
      }

      const { data: account, error: accountError } = await supabaseAdmin
        .from('platform_accounts')
        .select('id, platform_account_id')
        .eq('user_id', scheduledPost.user_id)
        .eq('platform', PLATFORMS.YOUTUBE)
        .eq('platform_account_id', scheduledPost.platform_account_id)
        .single();

      let youtubeCredential = null;
      if (!accountError && account) {
        try { youtubeCredential = await getProviderCredential({ userId: scheduledPost.user_id, platform: 'youtube', destinationId: account.platform_account_id }); }
        catch { youtubeCredential = null; }
      }

      if (accountError || !account || !youtubeCredential?.refreshToken) {
        const { error: updateError } = await supabaseAdmin
          .from('posts')
          .update({
            status: 'failed',
            error_message: 'YouTube channel connection not found',
            updated_at: processedAt,
          })
          .eq('id', scheduledPost.id);
        if (updateError) {
          throw updateError;
        }
        youtubeFailedCount += 1;
        continue;
      }

      let youtubeAccepted = false;
      try {
        const { accessToken, expiresIn } = await refreshYouTubeAccessToken(youtubeCredential.refreshToken);
        const tokenExpiresAt = new Date(Date.now() + expiresIn * 1000).toISOString();

        await supabaseAdmin
          .from('platform_accounts')
          .update({ access_token: accessToken, token_expires_at: tokenExpiresAt })
          .eq('id', account.id);
        await rotateProviderCredential({
          userId: scheduledPost.user_id, platform: 'youtube', accountKind: 'platform_account', accountRecordId: account.id,
          accessToken, refreshToken: youtubeCredential.refreshToken, tokenType: 'Bearer', expiresAt: tokenExpiresAt,
        });

        if (!scheduledPost.media_url) {
          throw new Error('Missing video for YouTube publish');
        }

        if (!scheduledPost.title) {
          throw new Error('Missing title for YouTube publish');
        }

        const uploadResult = await uploadYouTubeVideo({
          accessToken,
          title: scheduledPost.title,
          description: scheduledPost.description || '',
          visibility: (scheduledPost.visibility || 'private') as 'public' | 'unlisted' | 'private',
          mediaUrl: scheduledPost.media_url,
        });
        youtubeAccepted = true;
        const { error: acceptanceError } = await supabaseAdmin.from('posts').update({
          status: 'publishing',
          published_once: true,
          provider_post_id: uploadResult.videoId,
          platform_post_id: uploadResult.videoId,
          youtube_video_id: uploadResult.videoId,
          yt_upload_status: 'uploaded',
          yt_last_checked_at: null,
          updated_at: new Date().toISOString(),
        }).eq('id', scheduledPost.id).eq('status', 'publishing');
        if (acceptanceError) throw new Error('YouTube accepted the upload but the receipt could not be saved.');
        youtubeAcceptedCount += 1;
      } catch (postError: any) {
        console.error(
          `[CRON] run_id=${runId} now_utc=${processedAt} publish_failed post_id=${scheduledPost.id} error=${postError?.message || 'unknown'}`
        );
        const { error: postUpdateError } = await supabaseAdmin
          .from('posts')
          .update({
            status: youtubeAccepted || postError instanceof YouTubeUploadUncertain ? 'publishing' : 'failed',
            error_message: postError?.message || 'Failed to publish to YouTube',
            updated_at: processedAt,
          })
          .eq('id', scheduledPost.id).eq('published_once', false);
        if (postUpdateError) {
          throw postUpdateError;
        }

        youtubeFailedCount += 1;
      }
    }

    console.log(
      `[CRON] run_id=${runId} now_utc=${new Date().toISOString()} selected_count=${eligibleCount} claimed_count=${claimedCount} youtube_published_count=${youtubePublishedCount} youtube_failed_count=${youtubeFailedCount} fb_published_count=${fbPublishedCount} fb_failed_count=${fbFailedCount}`
    );

    return NextResponse.json({
      ok: true,
      processed: claimedCount,
      published: youtubePublishedCount + fbPublishedCount + instagramPublishedCount + tiktokPublishedCount,
      failed: youtubeFailedCount + fbFailedCount + instagramFailedCount + tiktokFailedCount,
      run_id: runId,
      youtube_accepted_count: youtubeAcceptedCount,
      youtube_published_count: youtubePublishedCount,
      youtube_failed_count: youtubeFailedCount,
      fb_published_count: fbPublishedCount,
      fb_failed_count: fbFailedCount,
      instagram_published_count: instagramPublishedCount,
      instagram_failed_count: instagramFailedCount,
      tiktok_accepted_count: tiktokAcceptedCount,
      tiktok_published_count: tiktokPublishedCount,
      tiktok_failed_count: tiktokFailedCount,
    });
  } catch (error: any) {
    console.error('[CRON] Scheduled publish error:', error);
    return NextResponse.json(
      { ok: false, error: error.message || 'Failed to publish scheduled posts' },
      { status: 500 }
    );
  }
}
