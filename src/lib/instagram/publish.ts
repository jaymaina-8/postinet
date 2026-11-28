import { instagramGraphRequest } from "./client.ts";
import {
  InstagramMediaInput,
  validateInstagramCaption,
  validateInstagramMedia,
  validateTrustedMediaUrl,
} from "./validation.ts";

type ContainerResponse = { id: string };

async function createContainer(
  accountId: string,
  accessToken: string,
  params: Record<string, string>,
) {
  return instagramGraphRequest<ContainerResponse>(`/${accountId}/media`, accessToken, {
    method: "POST",
    params,
  });
}

async function waitForContainer(containerId: string, accessToken: string) {
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const status = await instagramGraphRequest<{ status_code?: string; status?: string }>(
      `/${containerId}`,
      accessToken,
      { params: { fields: "status_code,status" } },
    );
    if (status.status_code === "FINISHED") return;
    if (status.status_code === "ERROR" || status.status_code === "EXPIRED") {
      throw new Error(status.status || "Instagram media processing failed.");
    }
    await new Promise((resolve) => setTimeout(resolve, 3_000));
  }
  throw new Error("Instagram media is still processing. Try again later.");
}

export async function publishInstagramPost(input: {
  accountId: string;
  accessToken: string;
  caption: string;
  media: InstagramMediaInput[];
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
      })
    ).id;
  } else if (kind === "reel") {
    containerId = (
      await createContainer(input.accountId, input.accessToken, {
        media_type: "REELS",
        video_url: media[0].url,
        caption: input.caption,
        share_to_feed: "true",
      })
    ).id;
    await waitForContainer(containerId, input.accessToken);
  } else {
    for (const item of media) {
      const child = await createContainer(input.accountId, input.accessToken, {
        ...(item.type === "video"
          ? { media_type: "VIDEO", video_url: item.url }
          : { image_url: item.url }),
        is_carousel_item: "true",
      });
      childContainerIds.push(child.id);
      if (item.type === "video") await waitForContainer(child.id, input.accessToken);
    }
    containerId = (
      await createContainer(input.accountId, input.accessToken, {
        media_type: "CAROUSEL",
        children: childContainerIds.join(","),
        caption: input.caption,
      })
    ).id;
    await waitForContainer(containerId, input.accessToken);
  }

  const published = await instagramGraphRequest<{ id: string }>(
    `/${input.accountId}/media_publish`,
    input.accessToken,
    { method: "POST", params: { creation_id: containerId } },
  );
  return { providerMediaId: published.id, containerId, childContainerIds, kind };
}
