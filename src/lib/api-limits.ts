const buckets = new Map<string, { until: number; count: number }>();

export function limitApi(bucket: string, identity: string, limit: number, windowMs = 60_000) {
  const now = Date.now();
  const key = `${bucket}:${identity}`;
  let entry = buckets.get(key);
  if (!entry || entry.until <= now) {
    for (const [name, value] of buckets) if (value.until <= now) buckets.delete(name);
    if (buckets.size >= 4096) return Response.json({ error: "Service busy. Try again shortly." }, { status: 429, headers: { "Retry-After": "60" } });
    entry = { until: now + windowMs, count: 0 };
    buckets.set(key, entry);
  }
  if (++entry.count > limit) {
    return Response.json({ error: "Too many requests. Try again shortly." }, {
      status: 429, headers: { "Retry-After": String(Math.ceil((entry.until - now) / 1000)) },
    });
  }
}

export async function boundedBody(request: Request, maxBytes: number): Promise<ArrayBuffer> {
  if (Number(request.headers.get("content-length")) > maxBytes) throw new RangeError("Request is too large.");
  const reader = request.body?.getReader();
  if (!reader) return new ArrayBuffer(0);
  const parts: Uint8Array[] = [];
  let size = 0;
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) {
      void reader.cancel().catch(() => {});
      throw new RangeError("Request is too large.");
    }
    parts.push(value);
  }
  const result = new Uint8Array(size);
  let offset = 0;
  for (const part of parts) {
    result.set(part, offset);
    offset += part.byteLength;
  }
  return result.buffer;
}

export function isCrossOriginApi(request: Request) {
  const origin = request.headers.get("origin");
  return request.headers.get("sec-fetch-site") === "cross-site" ||
    (origin !== null && origin !== new URL(request.url).origin);
}
