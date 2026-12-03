type YouTubeTokenRefreshResponse = {
  access_token: string;
  refresh_token?: string;
  expires_in: number;
  token_type: string;
  scope?: string;
};

export class YouTubeRefreshError extends Error {
  readonly reconnectRequired: boolean;
  constructor(reconnectRequired: boolean) {
    super(reconnectRequired ? "YouTube authorization was revoked or expired. Reconnect the channel."
      : "YouTube could not refresh the connection. Try again shortly.");
    this.reconnectRequired = reconnectRequired;
  }
}

export type YouTubeChannelInfo = {
  id: string;
  title: string;
  thumbnailUrl: string | null;
};

export type YouTubeVideoStatus = {
  channelId: string | null;
  channelTitle: string | null;
  thumbnailUrl: string | null;
  uploadStatus: string | null;
  processingStatus: string | null;
  processingFailureReason: string | null;
  rejectionReason: string | null;
  title: string | null;
  privacyStatus: string | null;
  duration: string | null;
};

function getYouTubeClientId(): string | undefined {
  return process.env.GOOGLE_CLIENT_ID?.trim();
}

function getYouTubeClientSecret(): string | undefined {
  return process.env.GOOGLE_CLIENT_SECRET?.trim();
}

export async function refreshYouTubeAccessToken(refreshToken: string) {
  const clientId = getYouTubeClientId();
  const clientSecret = getYouTubeClientSecret();

  if (!clientId || !clientSecret) {
    throw new Error('Missing Google OAuth client configuration');
  }

  const params = new URLSearchParams({
    client_id: clientId,
    client_secret: clientSecret,
    refresh_token: refreshToken,
    grant_type: 'refresh_token',
  });

  const response = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    signal: AbortSignal.timeout(8000),
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      'Accept': 'application/json',
    },
    body: params.toString(),
  });

  const data = (await response.json().catch(() => ({}))) as Partial<YouTubeTokenRefreshResponse> & {
    error?: string;
    error_description?: string;
  };

  if (!response.ok || data.error) {
    throw new YouTubeRefreshError(data.error === "invalid_grant");
  }

  if (typeof data.access_token !== "string" || !data.access_token || !Number.isFinite(data.expires_in) || !data.expires_in || data.expires_in < 0) {
    throw new YouTubeRefreshError(false);
  }

  return {
    accessToken: data.access_token,
    expiresIn: data.expires_in,
    refreshToken: typeof data.refresh_token === "string" ? data.refresh_token : undefined,
  };
}

export async function fetchYouTubeChannel(accessToken: string): Promise<YouTubeChannelInfo> {
  const response = await fetch('https://www.googleapis.com/youtube/v3/channels?part=snippet&mine=true', {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      Accept: 'application/json',
    },
  });

  const data = await response.json();

  if (!response.ok) {
    throw new Error(data?.error?.message || 'Failed to fetch YouTube channel info');
  }

  const channel = data?.items?.[0];
  if (!channel?.id) {
    throw new Error('No YouTube channel found for this account');
  }

  return {
    id: channel.id,
    title: channel?.snippet?.title || 'YouTube Channel',
    thumbnailUrl: channel?.snippet?.thumbnails?.default?.url || channel?.snippet?.thumbnails?.medium?.url || null,
  };
}

export async function fetchYouTubeVideoStatus(
  accessToken: string,
  videoId: string
): Promise<YouTubeVideoStatus> {
  const response = await fetch(
    `https://www.googleapis.com/youtube/v3/videos?part=processingDetails,status,snippet,contentDetails&id=${encodeURIComponent(
      videoId
    )}`,
    {
      method: 'GET',
      signal: AbortSignal.timeout(8000),
      headers: {
        Authorization: `Bearer ${accessToken}`,
        Accept: 'application/json',
      },
    }
  );

  const data = await response.json();

  if (!response.ok) {
    const error = new Error(data?.error?.message || 'Failed to fetch YouTube video status');
    throw Object.assign(error, { status: response.status });
  }

  const video = data?.items?.[0];
  if (!video) {
    throw new Error('YouTube video not found');
  }

  return {
    channelId: video.snippet?.channelId ?? null,
    channelTitle: video.snippet?.channelTitle ?? null,
    thumbnailUrl: video.snippet?.thumbnails?.high?.url ?? video.snippet?.thumbnails?.medium?.url ?? video.snippet?.thumbnails?.default?.url ?? null,
    uploadStatus: video?.status?.uploadStatus || null,
    processingStatus: video?.processingDetails?.processingStatus || null,
    processingFailureReason: video?.processingDetails?.processingFailureReason || video?.status?.failureReason || null,
    rejectionReason: video?.status?.rejectionReason || null,
    title: video?.snippet?.title || null,
    privacyStatus: video?.status?.privacyStatus || null,
    duration: video?.contentDetails?.duration || null,
  };
}
