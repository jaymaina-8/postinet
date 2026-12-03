import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import { boundedBody, isCrossOriginApi, limitApi } from "../src/lib/api-limits.ts";
import { ownedMediaUrl } from "../src/lib/owned-media.ts";

test("only exact owned Storage media paths are accepted", () => {
  const base = "https://media.example.test";
  const path = "/storage/v1/object/public/content/owner/";
  assert.equal(ownedMediaUrl(base + path + "media-1.MP4", "owner", base)?.hostname, "media.example.test");
  for (const url of [
    base + path.replace("owner/", "other/") + "clip.mp4",
    base + path + "%2Fclip.mp4", base + path + "../other/clip.mp4", base + path + "sub/clip.mp4",
    base + path + "clip.mp4?redirect=any", base + path + "unsafe.svg",
    "https://other.example.test" + path + "clip.mp4", "http://media.example.test" + path + "clip.mp4",
  ]) assert.equal(ownedMediaUrl(url, "owner", base), null);
});

test("API guards isolate origins, bound streamed input and throttle per account", async () => {
  const request = (headers?: HeadersInit) => new Request("https://app.example.test/api/upload", { headers });
  assert.equal(isCrossOriginApi(request({ Origin: "https://app.example.test" })), false);
  assert.equal(isCrossOriginApi(request({ Origin: "https://other.example.test" })), true);
  assert.equal(isCrossOriginApi(request({ "Sec-Fetch-Site": "cross-site" })), true);
  assert.equal(isCrossOriginApi(request()), false);
  const stream = new ReadableStream<Uint8Array>({ start(controller) {
    controller.enqueue(new Uint8Array(5));
    controller.enqueue(new Uint8Array(5));
    controller.close();
  } });
  const req = new Request("https://app.example.test", { method: "POST", body: stream, duplex: "half" } as RequestInit);
  await assert.rejects(boundedBody(req, 8), RangeError);
  assert.equal(limitApi("test", "owner", 1), undefined);
  assert.equal(limitApi("test", "owner", 1)?.status, 429);
  assert.equal(limitApi("test", "other", 1), undefined);
});

test("disconnect closes the owned account first and preserves a replacement credential", async () => {
  const account = { id: "row", platform: "instagram", user_id: "owner", platform_account_id: "destination", updated_at: "old", connection_status: "connected" };
  let credential = { platform_account_id: "row", platform: "instagram", user_id: "owner", updated_at: "token-1" };
  const db = {
    from(table: string) {
      const predicates: Array<(row: Record<string, unknown>) => boolean> = [];
      let values: Record<string, unknown> | undefined;
      const query = {
        select: () => query,
        eq: (key: string, value: unknown) => {
          predicates.push((row) => row[key] === value);
          return query;
        },
        update(patch: Record<string, unknown>) { values = patch; return query; },
        delete() {
          assert.equal(account.connection_status, "disconnected");
          credential = { ...credential, updated_at: "token-2" };
          return query;
        },
        async maybeSingle() {
          const row = table === "platform_accounts" ? account : credential;
          if (!predicates.every((predicate) => predicate(row))) return { data: null };
          if (values) Object.assign(row, values);
          return { data: { ...row } };
        },
        then(resolve: (result: unknown) => void) {
          assert.equal(predicates.every((predicate) => predicate(credential)), false);
          resolve({ error: null });
        },
      };
      return query;
    },
  };
  Object.assign(globalThis, { hardeningDisconnectDb: db });
  const hooks = registerHooks({ resolve(name, context, next) {
    if (name === "@/lib/supabaseAdmin") return { shortCircuit: true, url: "data:text/javascript,export default globalThis.hardeningDisconnectDb" };
    return next(name, context);
  } });
  try {
    const { disconnectIsolatedProvider } = await import("../src/lib/provider-credentials.ts");
    assert.equal(await disconnectIsolatedProvider("other", "instagram", "row"), false);
    assert.equal(account.connection_status, "connected");
    assert.equal(await disconnectIsolatedProvider("owner", "instagram", "row"), true);
    assert.equal(account.connection_status, "disconnected");
    assert.equal(credential.updated_at, "token-2");
    const { getProviderCredential } = await import("../src/lib/provider-credentials.ts");
    await assert.rejects(getProviderCredential({ userId: "owner", platform: "instagram", destinationId: "destination" }), /reconnected/);
  } finally {
    hooks.deregister();
    Reflect.deleteProperty(globalThis, "hardeningDisconnectDb");
  }
});
