import { isIP } from "node:net";

export type InstagramMediaInput = {
  url: string;
  type: "image" | "video";
};

export function validateInstagramCaption(caption: string) {
  if (caption.length > 2200) throw new Error("Instagram captions cannot exceed 2,200 characters.");
}

export function getTrustedMediaHosts() {
  const hosts = new Set(
    (process.env.INSTAGRAM_ALLOWED_MEDIA_HOSTS || "")
      .split(",")
      .map((host) => host.trim().toLowerCase())
      .filter(Boolean),
  );
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  if (supabaseUrl) {
    try {
      hosts.add(new URL(supabaseUrl).hostname.toLowerCase());
    } catch {}
  }
  return hosts;
}

export function validateTrustedMediaUrl(value: string, trustedHosts = getTrustedMediaHosts()) {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error("Media URL is invalid.");
  }
  const hostname = url.hostname.toLowerCase();
  if (url.protocol !== "https:" || isIP(hostname) || hostname === "localhost") {
    throw new Error("Media must use a trusted public HTTPS URL.");
  }
  if (!trustedHosts.size || !trustedHosts.has(hostname)) {
    throw new Error("Media URL host is not trusted.");
  }
  return url.toString();
}

export function validateInstagramMedia(media: InstagramMediaInput[]) {
  if (!Array.isArray(media) || media.length < 1 || media.length > 10) {
    throw new Error("Instagram posts require between 1 and 10 media items.");
  }
  if (media.length === 1) return media[0].type === "video" ? "reel" : "image";
  return "carousel";
}

