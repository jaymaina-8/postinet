import { boundedBody, limitApi } from "@/lib/api-limits";
import { NextRequest, NextResponse } from 'next/server';
import supabaseAdmin from '@/lib/supabaseAdmin';
import { PLATFORMS, isValidPlatform } from '@/lib/platforms';
import { canRetryPublication } from '@/lib/publication-status';
import { parseScheduledInstant, scheduleLeadTimeMs } from '@/lib/schedule-time';
import { createSupabaseServerClient } from '@/lib/supabase/server';

// GET: Fetch scheduled posts for the user
export async function GET(req: NextRequest) {
  try {
    const supabase = await createSupabaseServerClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const fields = 'id, content, title, description, media_url, media_type, media_items, provider_receipt, provider_status, provider_container_id, published_once, platform, platform_account_id, scheduled_at, updated_at, status, error_message, visibility, youtube_video_id, provider_post_id, platform_post_id, yt_upload_type, yt_processing_status, yt_upload_status, yt_failure_reason';
    const fetchScheduled = (projection: string) => supabaseAdmin
      .from('posts')
      .select(projection)
      .eq('user_id', user.id)
      .not('scheduled_at', 'is', null)
      .order('scheduled_at', { ascending: true });
    let { data: scheduledPosts, error } = await fetchScheduled(fields + ',publishing_mode');
    if (error?.code === '42703' || error?.code === 'PGRST204') {
      ({ data: scheduledPosts, error } = await fetchScheduled(fields));
    }

    if (error) {
      throw error;
    }

    return NextResponse.json({ scheduledPosts });
  } catch (error: any) {
    console.error('Error fetching scheduled posts:');
    return NextResponse.json(
      { error: 'Failed to fetch scheduled posts' },
      { status: 500 }
    );
  }
}

// POST: Schedule a new post
import { publishingUnavailable } from "@/lib/publishing-policy";
import { tikTokDirectPostEnabled, tikTokUploadEnabled } from '@/lib/tiktok/config';
import { getProviderCredential } from '@/lib/provider-credentials';

export async function POST(req: NextRequest) {
  const unavailable = publishingUnavailable();
  if (unavailable) return unavailable;
  try {
    const supabase = await createSupabaseServerClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const limited = limitApi("schedule", user.id, 30);
    if (limited) return limited;
    const body = await boundedBody(req, 128 * 1024)
      .then((bytes) => JSON.parse(new TextDecoder().decode(bytes))).catch(() => null);
    if (!body || typeof body !== 'object') return NextResponse.json({ error: 'Invalid schedule request.' }, { status: 400 });
    const scheduledAtInput = body.scheduled_at ?? body.scheduledAt;
    const { postId, platform = PLATFORMS.FACEBOOK } = body;

    if (!postId || !scheduledAtInput) {
      return NextResponse.json(
        { error: 'postId and scheduled_at are required' },
        { status: 400 }
      );
    }

    // Validate platform
    if (!isValidPlatform(platform)) {
      return NextResponse.json(
        { error: `Invalid platform: ${platform}` },
        { status: 400 }
      );
    }

    // Validate scheduledAt is valid and in the future
    const scheduledDate = parseScheduledInstant(scheduledAtInput);
    if (!scheduledDate) {
      return NextResponse.json(
        { error: 'scheduled_at must be a valid ISO timestamp with an explicit time zone' },
        { status: 400 }
      );
    }

    const scheduledAtUtc = scheduledDate.toISOString();

    // Verify the post belongs to the user
    const { data: post, error: postError } = await supabaseAdmin
      .from('posts')
      .select('id, user_id, platform, platform_account_id, status, scheduled_at, updated_at, published_once, provider_status, provider_post_id, platform_post_id, youtube_video_id')
      .eq('id', postId)
      .eq('user_id', user.id)
      .single();

    if (postError || !post) {
      return NextResponse.json(
        { error: 'Post not found or access denied' },
        { status: 404 }
      );
    }

    if (post.platform !== platform) {
      return NextResponse.json({ error: 'Post platform does not match its destination' }, { status: 409 });
    }
    if (body.expectedUpdatedAt !== undefined && (post.status !== 'scheduled' || body.expectedUpdatedAt !== post.updated_at)) {
      return NextResponse.json({ error: 'The schedule has changed. Refresh Calendar before rescheduling.' }, { status: 409 });
    }
    if (post.scheduled_at && Date.parse(post.scheduled_at) === Date.parse(scheduledAtUtc) &&
        ['scheduled', 'publishing', 'published'].includes(post.status)) {
      return NextResponse.json({ scheduledPost: post });
    }
    if (post.status === 'failed' && !canRetryPublication(post)) {
      return NextResponse.json({ error: 'Review the previous publication in History before rescheduling.' }, { status: 409 });
    }
    if (scheduledDate.getTime() < Date.now() + scheduleLeadTimeMs) {
      return NextResponse.json({ error: 'Scheduled time must be at least 2 minutes in the future' }, { status: 400 });
    }
    let platformAccountId = post.platform_account_id;

    if (platform === PLATFORMS.FACEBOOK) {
      const { data: connection, error: connectionError } = await supabaseAdmin
        .from('connected_accounts')
        .select('facebook_page_id')
        .eq('user_id', user.id)
        .eq('platform', PLATFORMS.FACEBOOK)
        .eq('facebook_page_id', platformAccountId || '')
        .maybeSingle();

      if (connectionError || !connection) {
        return NextResponse.json(
          { error: 'Facebook Page connection required to schedule posts' },
          { status: 400 }
        );
      }

      const credential = await getProviderCredential({ userId: user.id, platform: 'facebook', destinationId: connection.facebook_page_id });
      if (credential.expiresAt && new Date(credential.expiresAt).getTime() < Date.now()) {
        return NextResponse.json(
          { error: 'Facebook access token expired. Please reconnect your account.' },
          { status: 400 }
        );
      }

      platformAccountId = connection.facebook_page_id;
    } else if (platform === PLATFORMS.YOUTUBE) {
      const { data: account, error: accountError } = await supabaseAdmin
        .from('platform_accounts')
        .select('platform_account_id')
        .eq('user_id', user.id)
        .eq('platform', PLATFORMS.YOUTUBE)
        .eq('platform_account_id', platformAccountId || '')
        .maybeSingle();

      if (accountError || !account) {
        return NextResponse.json(
          { error: 'YouTube channel connection required to schedule posts' },
          { status: 400 }
        );
      }

      const credential = await getProviderCredential({ userId: user.id, platform: 'youtube', destinationId: account.platform_account_id });
      if (!credential.refreshToken) return NextResponse.json({ error: 'YouTube channel must be reconnected before scheduling' }, { status: 400 });

      platformAccountId = account.platform_account_id;
    } else if (platform === PLATFORMS.INSTAGRAM) {
      const { data: account, error: accountError } = await supabaseAdmin
        .from('platform_accounts')
        .select('id, platform_account_id, connection_status')
        .eq('user_id', user.id)
        .eq('platform', PLATFORMS.INSTAGRAM)
        .eq('platform_account_id', platformAccountId || '')
        .maybeSingle();

      if (accountError || !account || account.connection_status !== 'connected') {
        return NextResponse.json(
          { error: 'Connected Instagram account required to schedule posts' },
          { status: 400 }
        );
      }

      try {
        await getProviderCredential({ userId: user.id, platform: 'instagram', destinationId: account.platform_account_id });
      } catch {
        return NextResponse.json(
          { error: 'Instagram account must be reconnected before scheduling' },
          { status: 400 }
        );
      }

      platformAccountId = account.platform_account_id;
    } else if (platform === PLATFORMS.TIKTOK) {
      const { data: account, error: accountError } = await supabaseAdmin.from('platform_accounts')
        .select('id,platform_account_id,connection_status,granted_scopes').eq('user_id', user.id).eq('platform', PLATFORMS.TIKTOK)
        .eq('platform_account_id', platformAccountId || '').maybeSingle();
      if (accountError || !account || account.connection_status !== 'connected') return NextResponse.json({ error: 'Connected TikTok account required to schedule delivery' }, { status: 400 });
      let credential;
      try { credential = await getProviderCredential({ userId: user.id, platform: 'tiktok', destinationId: account.platform_account_id }); }
      catch { return NextResponse.json({ error: 'TikTok account must be reconnected before scheduling' }, { status: 400 }); }
      const { data: settings } = await supabaseAdmin.from('posts').select('publishing_mode,publishing_consent_at,tiktok_settings').eq('id', postId).eq('user_id', user.id).maybeSingle();
      const requiredScope = settings?.publishing_mode === 'direct' ? 'video.publish' : 'video.upload';
      if (settings?.publishing_mode === 'direct' ? !tikTokDirectPostEnabled() : !tikTokUploadEnabled()) return NextResponse.json({ error: settings?.publishing_mode === 'direct' ? 'TikTok Direct Post is disabled' : 'Send to TikTok is disabled' }, { status: 503 });
      if (!settings?.publishing_consent_at || settings?.tiktok_settings?.consent !== true) return NextResponse.json({ error: 'Explicit TikTok delivery consent is required before scheduling' }, { status: 400 });
      if (!(credential.scopes.length ? credential.scopes : account.granted_scopes || []).includes(requiredScope)) return NextResponse.json({ error: `Reconnect TikTok and grant ${requiredScope}` }, { status: 400 });
      platformAccountId = account.platform_account_id;
    }

    const nowIso = new Date().toISOString();

    const scheduleUpdate = supabaseAdmin
      .from('posts')
      .update({
        scheduled_at: scheduledAtUtc,
        platform,
        platform_account_id: platformAccountId,
        status: 'scheduled',
        provider_status: null,
        published_once: false,
        published_at: null,
        error_message: null,
        updated_at: nowIso,
      })
      .eq('id', postId)
      .eq('user_id', user.id)
      .eq('platform', post.platform)
      .eq('platform_account_id', platformAccountId || '')
      .eq('published_once', false)
      .is('provider_post_id', null).is('youtube_video_id', null).is('platform_post_id', null)
      .in('status', body.expectedUpdatedAt === undefined ? ['draft', 'scheduled', 'cancelled', 'failed'] : ['scheduled']);
    const { data: scheduledPost, error: scheduleError } = await (post.updated_at
      ? scheduleUpdate.eq('updated_at', post.updated_at) : scheduleUpdate.is('updated_at', null))
      .select()
      .maybeSingle();

    if (scheduleError || !scheduledPost) {
      return NextResponse.json(
        { error: 'Post is unavailable for scheduling' },
        { status: 409 }
      );
    }

    return NextResponse.json({ scheduledPost });
  } catch (error: any) {
    console.error('Error scheduling post:');
    return NextResponse.json(
      { error: 'Failed to schedule post' },
      { status: 500 }
    );
  }
}

// DELETE: Cancel a scheduled post
export async function DELETE(req: NextRequest) {
  try {
    const supabase = await createSupabaseServerClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const { searchParams } = new URL(req.url);
    const scheduledPostId = searchParams.get('id');

    if (!scheduledPostId) {
      return NextResponse.json(
        { error: 'Scheduled post ID is required' },
        { status: 400 }
      );
    }

    const nowIso = new Date().toISOString();

    // Update status to cancelled
    const version = searchParams.get('version');
    const cancellation = supabaseAdmin
      .from('posts')
      .update({ status: 'cancelled', updated_at: nowIso })
      .eq('id', scheduledPostId)
      .eq('user_id', user.id)
      .eq('status', 'scheduled')
      .eq('published_once', false).is('provider_post_id', null).is('platform_post_id', null).is('youtube_video_id', null);
    const { data, error } = await (version === '' ? cancellation.is('updated_at', null) :
      version === null ? cancellation : cancellation.eq('updated_at', version)).select('id').maybeSingle();

    if (error) {
      throw error;
    }

    if (!data) {
      return NextResponse.json(
        { error: 'The schedule has changed or publishing has started. Refresh Calendar.' },
        { status: 409 }
      );
    }

    return NextResponse.json({ success: true });
  } catch (error: any) {
    console.error('Error cancelling scheduled post:');
    return NextResponse.json(
      { error: 'Failed to cancel scheduled post' },
      { status: 500 }
    );
  }
}

