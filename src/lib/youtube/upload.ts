import { requirePublishing } from '../publishing-policy.ts';

type UploadInput = {
  accessToken: string;
  title: string;
  description?: string | null;
  visibility: 'public' | 'unlisted' | 'private';
  mediaUrl: string;
};

type UploadResult = {
  videoId: string;
};

export async function setYouTubeThumbnail(input: { accessToken: string; videoId: string; thumbnailUrl: string }) {
  requirePublishing();
  const image = await fetch(input.thumbnailUrl);
  if (!image.ok || !image.body) throw new Error('Failed to fetch the YouTube thumbnail from storage');
  const response = await fetch(
    `https://www.googleapis.com/upload/youtube/v3/thumbnails/set?videoId=${encodeURIComponent(input.videoId)}&uploadType=media`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${input.accessToken}`,
        'Content-Type': image.headers.get('content-type') || 'image/jpeg',
        Accept: 'application/json',
      },
      body: image.body,
      duplex: 'half',
    } as RequestInit & { duplex: 'half' }
  );
  if (!response.ok) {
    const data = await response.json().catch(() => ({}));
    throw new Error(data?.error?.message || `YouTube thumbnail upload failed (${response.status})`);
  }
}

async function fetchMediaStream(mediaUrl: string) {
  const response = await fetch(mediaUrl);
  if (!response.ok || !response.body) {
    throw new Error('Failed to fetch video from storage');
  }

  const contentLength = response.headers.get('content-length');
  const contentType = response.headers.get('content-type') || 'application/octet-stream';

  return {
    stream: response.body,
    contentLength,
    contentType,
  };
}

async function uploadWithRetry(
  uploadUrl: string,
  init: RequestInit & { duplex: 'half' },
  maxAttempts = 3
) {
  let lastError: Error | null = null;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      const response = await fetch(uploadUrl, init as RequestInit & { duplex: 'half' });
      if (response.ok) {
        return response;
      }

      const retryableStatuses = [408, 429, 500, 502, 503, 504];
      const errorBody = await response.json().catch(() => ({}));
      const message = errorBody?.error?.message || `YouTube upload failed (${response.status})`;
      lastError = new Error(message);

      if (!retryableStatuses.includes(response.status) || attempt === maxAttempts) {
        throw lastError;
      }
    } catch (error: any) {
      lastError = error;
      if (attempt === maxAttempts) {
        throw lastError;
      }
    }

    const backoffMs = 1000 * attempt;
    await new Promise((resolve) => setTimeout(resolve, backoffMs));
  }

  throw lastError || new Error('Failed to upload YouTube video');
}

export async function uploadYouTubeVideo(input: UploadInput): Promise<UploadResult> {
  requirePublishing();
  const metadata = {
    snippet: {
      title: input.title,
      description: input.description || '',
    },
    status: {
      privacyStatus: input.visibility,
    },
  };

  const initResponse = await fetch(
    'https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status',
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${input.accessToken}`,
        'Content-Type': 'application/json; charset=UTF-8',
        Accept: 'application/json',
      },
      body: JSON.stringify(metadata),
    }
  );

  if (!initResponse.ok) {
    const errorBody = await initResponse.json().catch(() => ({}));
    throw new Error(errorBody?.error?.message || 'Failed to initialize YouTube upload');
  }

  const uploadUrl = initResponse.headers.get('location');
  if (!uploadUrl) {
    throw new Error('Missing YouTube resumable upload URL');
  }

  const { stream, contentLength, contentType } = await fetchMediaStream(input.mediaUrl);
  console.log('[YouTube Upload] init', {
    contentType,
    contentLength,
  });

  const uploadResponse = await uploadWithRetry(
    uploadUrl,
    {
      method: 'PUT',
      headers: {
        Authorization: `Bearer ${input.accessToken}`,
        'Content-Type': contentType,
        ...(contentLength ? { 'Content-Length': contentLength } : {}),
      },
      body: stream,
      duplex: 'half',
    }
  );

  const result = await uploadResponse.json().catch(() => ({}));
  if (!uploadResponse.ok) {
    throw new Error(result?.error?.message || 'Failed to upload YouTube video');
  }

  if (!result?.id) {
    throw new Error('YouTube upload succeeded but no video ID returned');
  }

  return { videoId: result.id as string };
}
