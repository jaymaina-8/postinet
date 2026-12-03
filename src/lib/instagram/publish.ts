import { InstagramProviderError, instagramGraphRequest } from "./client.ts";
import { setTimeout as delay } from "node:timers/promises";
import {
  type InstagramMediaInput,
  validateInstagramCaption,
  validateInstagramMedia,
  validateTrustedMediaUrl,
} from "./validation.ts";

type ContainerResponse = { id: string };
export class InstagramPublicationUncertain extends Error {}

export function instagramFailureMessage(error: unknown) {
  if (error instanceof InstagramProviderError) {
    if (error.rateLimited) return "Instagram rate limit reached. Wait before retrying.";
    if (error.code === 190) return "Reconnect Instagram before retrying.";
    if (error.transient) return "Instagram is temporarily unavailable. Try again later.";
    return "Instagram rejected the request. Review your account permissions and media.";
  }
  return "Instagram could not prepare the post. Check the media or try again later.";
}

async function createContainer(
  accountId: string,
  accessToken: string,
  params: Record<string, string>,
  signal?: AbortSignal,
) {
  return instagramGraphRequest<ContainerResponse>(`/${accountId}/media`, accessToken, {
    method: "POST",
    params, signal,
  });
}

async function waitForContainer(containerId: string, accessToken: string, signal?: AbortSignal) {
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const status = await instagramGraphRequest<{ status_code?: string; status?: string }>(
      `/${containerId}`,
      accessToken,
      { params: { fields: "status_code,status" }, signal },
    );
    if (status.status_code === "FINISHED") return;
    if (status.status_code === "ERROR" || status.status_code === "EXPIRED") {
      throw new Error("Instagram media processing failed or the container expired.");
    }
    await delay(3_000, undefined, { signal });
  }
  throw new Error("Instagram media is still processing. Try again later.");
}

export async function publishInstagramPost(input: {
  accountId: string;
  accessToken: string;
  caption: string;
  media: InstagramMediaInput[];
  beforePublish?: (containerId: string) => Promise<void>;
  signal?: AbortSignal;
}) {
  validateInstagramCaption(input.caption);
  const kind = validateInstagramMedia(input.media);
  const media = input.media.map((item) => ({
    ...item,
    url: validateTrustedMediaUrl(item.url),
  }));

  let containerId: string;
  const childContainerIds: string[] = [];
  if (kind === "image") {
    containerId = (
      await createContainer(input.accountId, input.accessToken, {
        image_url: media[0].url,
        caption: input.caption,
      }, input.signal)
    ).id;
  } else if (kind === "reel") {
    containerId = (
      await createContainer(input.accountId, input.accessToken, {
        media_type: "REELS",
        video_url: media[0].url,
        caption: input.caption,
        share_to_feed: "true",
      }, input.signal)
    ).id;
    await waitForContainer(containerId, input.accessToken, input.signal);
  } else {
    for (const item of media) {
      const child = await createContainer(input.accountId, input.accessToken, {
        ...(item.type === "video"
          ? { media_type: "VIDEO", video_url: item.url }
          : { image_url: item.url }),
        is_carousel_item: "true",
      }, input.signal);
      childContainerIds.push(child.id);
      if (item.type === "video") await waitForContainer(child.id, input.accessToken, input.signal);
    }
    containerId = (
      await createContainer(input.accountId, input.accessToken, {
        media_type: "CAROUSEL",
        children: childContainerIds.join(","),
        caption: input.caption,
      }, input.signal)
    ).id;
    await waitForContainer(containerId, input.accessToken, input.signal);
  }

  if (typeof containerId !== "string" || !containerId.trim()) throw new Error("Instagram did not create a media container.");
  input.signal?.throwIfAborted();
  await input.beforePublish?.(containerId);
  let published: { id: string };
  try {
    published = await instagramGraphRequest<{ id: string }>(
      `/${input.accountId}/media_publish`,
      input.accessToken,
      { method: "POST", params: { creation_id: containerId }, signal: input.signal },
    );
  } catch (error) {
    if (error instanceof InstagramProviderError && !error.ambiguous) throw error;
    throw new InstagramPublicationUncertain("Instagram publication is unconfirmed.");
  }
  if (typeof published?.id !== "string" || !published.id.trim()) {
    throw new InstagramPublicationUncertain("Instagram did not return a publication identifier.");
  }
  return { providerMediaId: published.id, containerId, childContainerIds, kind };
}

export function instagramPublicationReceipt(receipt: Awaited<ReturnType<typeof publishInstagramPost>>) {
  const now = new Date().toISOString();
  return {
    status: "published", provider_status: "published", published_once: true,
    published_at: now, posted_at: now, provider_post_id: receipt.providerMediaId,
    platform_post_id: receipt.providerMediaId, provider_container_id: receipt.containerId,
    provider_receipt: receipt, error_message: null,
  };
}
