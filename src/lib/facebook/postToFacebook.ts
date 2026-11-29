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

  constructor(message: string, ambiguous: boolean) {
    super(message);
    this.name = 'FacebookProviderError';
    this.ambiguous = ambiguous;
  }
}

const FACEBOOK_GRAPH_API_VERSION = process.env.FACEBOOK_GRAPH_API_VERSION || 'v19.0';
const VIDEO_EXTENSIONS = new Set(['mp4', 'mov', 'webm', 'mkv', 'avi', 'm4v']);

function isVideoUrl(mediaUrl: string): boolean {
  try {
    const { pathname } = new URL(mediaUrl);
    const extension = pathname.split('.').pop()?.toLowerCase();
    return Boolean(extension && VIDEO_EXTENSIONS.has(extension));
  } catch {
    return false;
  }
}

async function postForm(url: string, params: URLSearchParams): Promise<FacebookPostResponse> {
  let response: Response;
  try {
    response = await fetch(`${url}?${params.toString()}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    });
  } catch (error) {
    throw new FacebookProviderError(error instanceof Error ? error.message : 'Facebook request failed', true);
  }
  const data = await response.json().catch(() => ({}));
  if (!response.ok || data.error) {
    const provider = data as FacebookErrorResponse;
    throw new FacebookProviderError(
      `Facebook API error: ${provider.error?.message || response.statusText} (Code: ${provider.error?.code || response.status})`,
      response.status >= 500,
    );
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
  const url = `https://graph.facebook.com/${FACEBOOK_GRAPH_API_VERSION}/${pageId}/videos`;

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
    if (isVideoUrl(imageUrl)) {
      return await postVideoToFacebook(pageId, pageAccessToken, message || '', imageUrl);
    }
    return await postImageToFacebook(pageId, pageAccessToken, message || '', imageUrl);
  }

  // Otherwise, use feed endpoint for text-only post
  return await postTextToFacebook(pageId, pageAccessToken, message);
}











































