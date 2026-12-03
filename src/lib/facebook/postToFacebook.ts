/**
 * Facebook Graph API posting helper
 * Handles posting text and images to Facebook Pages
 */

import { requirePublishing } from '../publishing-policy.ts';

export interface FacebookPostOptions {
  pageId: string;
  pageAccessToken: string;
  message: string;
  imageUrl?: string;
}

export interface FacebookPostResponse {
  id: string;
  post_id?: string;
}

export interface FacebookErrorResponse {
  error: {
    message: string;
    type: string;
    code: number;
    error_subcode?: number;
  };
}

export class FacebookProviderError extends Error {
  readonly ambiguous: boolean;
  readonly reconnectRequired: boolean;
  readonly rateLimited: boolean;

  constructor(message: string, ambiguous: boolean, options: { reconnectRequired?: boolean; rateLimited?: boolean } = {}) {
    super(message);
    this.name = 'FacebookProviderError';
    this.ambiguous = ambiguous;
    this.reconnectRequired = Boolean(options.reconnectRequired);
    this.rateLimited = Boolean(options.rateLimited);
  }
}

const FACEBOOK_GRAPH_API_VERSION = process.env.FACEBOOK_GRAPH_API_VERSION || 'v19.0';
const VIDEO_EXTENSIONS = new Set(['mp4', 'mov', 'webm', 'mkv', 'avi', 'm4v']);

export function isFacebookVideoUrl(mediaUrl: string): boolean {
  try {
    const { pathname } = new URL(mediaUrl);
    const extension = pathname.split('.').pop()?.toLowerCase();
    return Boolean(extension && VIDEO_EXTENSIONS.has(extension));
  } catch {
    return false;
  }
}

export function facebookPublicationReceipt(receipt: FacebookPostResponse, mediaUrl?: string | null) {
  const processing = Boolean(mediaUrl && isFacebookVideoUrl(mediaUrl));
  const id = receipt.post_id || receipt.id;
  const now = new Date().toISOString();
  return {
    status: processing ? "publishing" : "published",
    provider_status: processing ? "processing" : "published",
    provider_post_id: processing ? receipt.id : id,
    platform_post_id: id,
    provider_receipt: { facebook: { id: receipt.id, kind: processing ? "video" : "post" } },
    published_once: true,
    posted_at: processing ? null : now,
    published_at: processing ? null : now,
    error_message: null,
  };
}

async function postForm(url: string, params: URLSearchParams): Promise<FacebookPostResponse> {
  let response: Response;
  try {
    response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: params,
      signal: AbortSignal.timeout(30_000),
    });
  } catch (error) {
    throw new FacebookProviderError('Facebook did not confirm the publication.', true);
  }
  const data = await response.json().catch(() => ({}));
  if (!response.ok || data?.error) {
    const provider = data as FacebookErrorResponse;
    const reconnectRequired = provider?.error?.code === 190 || response.status === 401;
    const rateLimited = response.status === 429 || [4, 17, 32, 613].includes(provider?.error?.code);
    throw new FacebookProviderError(
      reconnectRequired ? 'Reconnect the Facebook Page before retrying.'
        : rateLimited
          ? 'Facebook rate limit reached. Wait before retrying.'
          : 'Facebook rejected the request. Check the Page permissions and media.',
      response.status >= 500 || response.status === 408,
      { reconnectRequired, rateLimited },
    );
  }
  if (typeof data?.id !== 'string' || !data.id.trim()) {
    throw new FacebookProviderError('Facebook did not return a publication identifier.', true);
  }
  return data as FacebookPostResponse;
}

/**
 * Post text-only content to Facebook Page
 */
async function postTextToFacebook(
  pageId: string,
  pageAccessToken: string,
  message: string
): Promise<FacebookPostResponse> {
  const url = `https://graph.facebook.com/${FACEBOOK_GRAPH_API_VERSION}/${pageId}/feed`;
  
  const params = new URLSearchParams({
    message: message,
    access_token: pageAccessToken,
  });

  return postForm(url, params);
}

/**
 * Post image with caption to Facebook Page
 */
async function postImageToFacebook(
  pageId: string,
  pageAccessToken: string,
  caption: string,
  imageUrl: string
): Promise<FacebookPostResponse> {
  const url = `https://graph.facebook.com/${FACEBOOK_GRAPH_API_VERSION}/${pageId}/photos`;
  
  const params = new URLSearchParams({
    url: imageUrl,
    caption: caption,
    access_token: pageAccessToken,
  });

  return postForm(url, params);
}

/**
 * Post video with description to Facebook Page
 */
async function postVideoToFacebook(
  pageId: string,
  pageAccessToken: string,
  description: string,
  videoUrl: string
): Promise<FacebookPostResponse> {
  const url = `https://graph-video.facebook.com/${FACEBOOK_GRAPH_API_VERSION}/${pageId}/videos`;

  const params = new URLSearchParams({
    file_url: videoUrl,
    description: description,
    access_token: pageAccessToken,
  });

  return postForm(url, params);
}

/**
 * Post content to Facebook Page
 * Automatically chooses text-only or image post based on imageUrl
 */
export async function postToFacebook(
  options: FacebookPostOptions
): Promise<FacebookPostResponse> {
  const { pageId, pageAccessToken, message, imageUrl } = options;
  requirePublishing();

  if (!pageId) {
    throw new Error('Facebook Page ID is required');
  }

  if (!pageAccessToken) {
    throw new Error('Facebook Page access token is required');
  }

  if (!message && !imageUrl) {
    throw new Error('Either message or imageUrl must be provided');
  }

  // If media URL exists, choose image or video endpoint
  if (imageUrl) {
    if (isFacebookVideoUrl(imageUrl)) {
      return await postVideoToFacebook(pageId, pageAccessToken, message || '', imageUrl);
    }
    return await postImageToFacebook(pageId, pageAccessToken, message || '', imageUrl);
  }

  // Otherwise, use feed endpoint for text-only post
  return await postTextToFacebook(pageId, pageAccessToken, message);
}











































