const mediaExtension = /\.(?:jpg|jpeg|png|webp|gif|mp4|mov|webm|mkv|avi|m4v)$/i;

export function ownedMediaUrl(value: unknown, owner: string, origin = process.env.NEXT_PUBLIC_SUPABASE_URL): URL | null {
  if (typeof value !== "string" || value.length > 2048 || !origin || !/^[\w-]+$/.test(owner)) return null;
  try {
    const url = new URL(value);
    const prefix = `/storage/v1/object/public/content/${owner}/`;
    const file = url.pathname.slice(prefix.length);
    if (url.protocol === "https:" && url.origin === new URL(origin).origin && !url.username && !url.password &&
        !url.search && !url.hash && url.pathname.startsWith(prefix) && /^[\w.-]+$/.test(file) && mediaExtension.test(file)) return url;
  } catch {}
  return null;
}
