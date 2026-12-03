import { requirePublishing } from '../publishing-policy.ts';

import sharp from 'sharp';

export const maxThumbnailSize = 2 * 1024 * 1024;

export function assertThumbnailUrl(value: string, userId: string) {
  const url = new URL(value);
  const base = new URL(process.env.NEXT_PUBLIC_SUPABASE_URL || '');
  if (url.protocol !== 'https:' || url.origin !== base.origin || url.username || url.password ||
      url.search || url.hash || !url.pathname.startsWith(`/storage/v1/object/public/content/${userId}/`) ||
      !/^[\w.-]+$/.test(url.pathname.split('/').at(-1) || '') ||
      url.pathname.split('/').length !== 8) {
    throw new Error('Choose a thumbnail uploaded to your Postinet storage.');
  }
  return url;
}

export async function validateThumbnail(bytes: Buffer, mime: string) {
  if (!bytes.length || bytes.length > maxThumbnailSize || !['image/jpeg', 'image/png'].includes(mime)) {
    throw new Error('Choose a JPG or PNG thumbnail up to 2 MB.');
  }
  try {
    const image = sharp(bytes, { limitInputPixels: 20_000_000, failOn: 'warning' });
    const { format } = await image.metadata();
    if ((mime === 'image/jpeg' ? 'jpeg' : 'png') !== format) throw new Error();
    await image.resize(1, 1).raw().toBuffer();
  } catch {
    throw new Error('The thumbnail is not a valid JPG or PNG image.');
  }
}

export class YouTubeUploadUncertain extends Error {}

export class YouTubeUploadRejected extends Error {
  readonly httpStatus: number;

  constructor(httpStatus: number) {
    super(httpStatus === 401 ? "Reconnect the YouTube channel before retrying."
      : httpStatus === 429 ? "YouTube rate limit reached. Wait before retrying."
      : httpStatus === 400 ? "YouTube rejected the video or its metadata. Review them before retrying."
      : "YouTube could not upload this video. Check the connection and video before retrying.");
    this.httpStatus = httpStatus;
  }
}

type UploadInput = {
  accessToken: string;
  title: string;
  description?: string | null;
  visibility: 'public' | 'unlisted' | 'private';
  mediaUrl: string;
  signal?: AbortSignal;
};

type UploadResult = {
  videoId: string;
};

export async function setYouTubeThumbnail(input: { accessToken: string; videoId: string; thumbnailUrl: string; userId: string }) {
  requirePublishing();
  const image = await fetch(assertThumbnailUrl(input.thumbnailUrl, input.userId), {
    redirect: 'error', signal: AbortSignal.timeout(8000),
  });
  if (!image.ok || !image.body) throw new Error('Could not load the selected thumbnail from storage.');
  const mime = image.headers.get('content-type') || '';
  const reader = image.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxThumbnailSize) throw new Error('Thumbnail exceeds 2 MB.');
      chunks.push(value);
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  const bytes = Buffer.concat(chunks);
  await validateThumbnail(bytes, mime);
  const response = await fetch(
    `https://www.googleapis.com/upload/youtube/v3/thumbnails/set?videoId=${encodeURIComponent(input.videoId)}&uploadType=media`,
    {
      method: 'POST', signal: AbortSignal.timeout(10000),
      headers: { Authorization: `Bearer ${input.accessToken}`, 'Content-Type': mime, Accept: 'application/json' },
      body: new Uint8Array(bytes),
    },
  );
  const data = await response.json().catch(() => null);
  if (!response.ok) {
    const fallback = response.status === 403 ? 'The channel may lack permission to set custom thumbnails.'
      : response.status === 429 ? 'YouTube thumbnail rate limit reached. Try again later.'
      : `YouTube thumbnail upload failed (${response.status}).`;
    throw new Error(fallback);
  }
  if (!Array.isArray(data?.items) || !data.items.some((item: any) =>
    Object.values(item || {}).some((thumbnail: any) => typeof thumbnail?.url === 'string'))) {
    throw new Error('YouTube did not return thumbnail metadata. Check Studio before retrying.');
  }
  return data.items;
}

async function fetchMediaStream(mediaUrl: string, signal?: AbortSignal) {
  const response = await fetch(mediaUrl, { signal, redirect: 'error' });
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
      signal: input.signal ? AbortSignal.any([input.signal, AbortSignal.timeout(20_000)]) : AbortSignal.timeout(20_000),
      headers: {
        Authorization: `Bearer ${input.accessToken}`,
        'Content-Type': 'application/json; charset=UTF-8',
        Accept: 'application/json',
      },
      body: JSON.stringify(metadata),
    }
  );

  if (!initResponse.ok) {
    throw new YouTubeUploadRejected(initResponse.status);
  }

  const uploadUrl = initResponse.headers.get('location');
  if (!uploadUrl) {
    throw new Error('Missing YouTube resumable upload URL');
  }

  const { stream, contentLength, contentType } = await fetchMediaStream(input.mediaUrl, input.signal);
  console.log('[YouTube Upload] init', {
    contentType,
    contentLength,
  });

  const uploadResponse = await fetch(
    uploadUrl,
    {
      method: 'PUT',
      signal: input.signal,
      headers: {
        Authorization: `Bearer ${input.accessToken}`,
        'Content-Type': contentType,
        ...(contentLength ? { 'Content-Length': contentLength } : {}),
      },
      body: stream,
      duplex: 'half',
    } as RequestInit & { duplex: 'half' }
  ).catch(() => { throw new YouTubeUploadUncertain('Upload outcome unknown. Check YouTube Studio before retrying.'); });

  const result = await uploadResponse.json().catch(() => ({}));
  if (uploadResponse.status >= 500 || uploadResponse.status === 408 || uploadResponse.status === 308) {
    throw new YouTubeUploadUncertain('Upload outcome unknown. Check YouTube Studio before retrying.');
  }
  if (!uploadResponse.ok) {
    throw new YouTubeUploadRejected(uploadResponse.status);
  }

  if (typeof result?.id !== 'string' || !result.id.trim()) {
    throw new YouTubeUploadUncertain('YouTube accepted the upload without a video ID. Check YouTube Studio.');
  }

  return { videoId: result.id };
}
