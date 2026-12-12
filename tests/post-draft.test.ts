import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

test("draft API saves and edits owned destinations without queueing or duplicating posts", async () => {
  type Row = Record<string, unknown>;
  const posts: Row[] = [];
  const destinations: Row[] = [
    { id: "fb", user_id: "owner", platform: "facebook", facebook_page_id: "page" },
    { id: "yt", user_id: "owner", platform: "youtube", platform_account_id: "channel" },
    { id: "ig", user_id: "owner", platform: "instagram", platform_account_id: "profile", connection_status: "connected" },
  ];
  const mock = {
    user: "owner" as string | null,
    from(table: string) {
      const rows = table === "posts" ? posts : destinations;
      const matches: Array<(row: Row) => boolean> = [];
      let insert: Row | undefined;
      let update: Row | undefined;
      let remove = false;
      const query = {
        select() { return query; },
        eq(key: string, value: unknown) { matches.push((row) => row[key] === value); return query; },
        is(key: string) { matches.push((row) => row[key] == null); return query; },
        upsert(row: Row, options: { onConflict: string; ignoreDuplicates: boolean }) {
          assert.deepEqual(options, { onConflict: "id", ignoreDuplicates: true });
          insert = row; return query;
        },
        update(row: Row) { update = row; return query; },
        delete() { remove = true; return query; },
        async maybeSingle() {
          if (insert) {
            if (rows.some((row) => row.id === insert!.id)) return { data: null };
            rows.push(insert);
            return { data: insert };
          }
          const row = rows.find((candidate) => matches.every((fn) => fn(candidate)));
          if (row && update) Object.assign(row, update);
          if (row && remove) rows.splice(rows.indexOf(row), 1);
          return { data: row ?? null };
        },
      };
      return query;
    },
  };
  const globals = globalThis as typeof globalThis & { postDraftTestMock?: typeof mock };
  globals.postDraftTestMock = mock;
  const hooks = registerHooks({
    resolve(specifier, context, nextResolve) {
      if (specifier === "next/server") return nextResolve("next/server.js", context);
      const modules: Record<string, string> = {
        "@/lib/supabaseAdmin": "export default globalThis.postDraftTestMock",
        "@/lib/supabase/server": "export const createSupabaseServerClient = async () => ({auth: {getUser: async () => ({data: {user: globalThis.postDraftTestMock.user ? {id: globalThis.postDraftTestMock.user} : null}})}})",
      };
      if (Object.hasOwn(modules, specifier)) {
        return { shortCircuit: true, url: `data:text/javascript,${encodeURIComponent(modules[specifier])}` };
      }
      if (specifier.startsWith("@/")) {
        return nextResolve(new URL(`../src/${specifier.slice(2)}.ts`, import.meta.url).href, context);
      }
      return nextResolve(specifier, context);
    },
  });
  const previousOrigin = process.env.NEXT_PUBLIC_SUPABASE_URL;
  process.env.NEXT_PUBLIC_SUPABASE_URL = "https://media.example.com";
  try {
    const { GET, PUT, DELETE } = await import("../src/app/api/posts/draft/route.ts");
    const { NextRequest } = await import("next/server");
    const url = "https://postinet.com/api/posts/draft";
    const save = (body: Row) => PUT(new NextRequest(url, { method: "PUT", body: JSON.stringify(body) }));
    const read = (id: string) => GET(new NextRequest(`${url}?id=${id}`));
    const remove = (id: string) => DELETE(new NextRequest(`${url}?id=${id}`, { method: "DELETE" }));
    const base = { caption: "Caption", title: "", description: "Unfinished description", editing: false, media: [] };
    const id = "00000000-0000-4000-8000-000000000001";
    const carousel = [
      { url: "https://media.example.com/storage/v1/object/public/content/owner/cover.jpg", type: "image" },
      { url: "https://media.example.com/storage/v1/object/public/content/owner/clip.mp4", type: "video" },
    ];
    const instagram = { ...base, id, platform: "instagram", accountId: "profile", media: carousel };
    assert.equal((await save(instagram)).status, 201);
    assert.equal((await save({ ...instagram, editing: true, media: [{ ...carousel[0], url: carousel[0].url.replace("/owner/", "/someone-else/") }] })).status, 400);
    assert.equal((await save(instagram)).status, 200);
    assert.equal((await save({ ...base, id: id.slice(0, -1) + "2", platform: "facebook", accountId: "page" })).status, 201);
    const youtube = { ...base, id: id.slice(0, -1) + "3", platform: "youtube", accountId: "channel", media: [...carousel].reverse() };
    assert.equal((await save(youtube)).status, 201);
    assert.equal(posts.length, 3);
    assert.deepEqual(posts[0].media_items, carousel);
    assert.equal(posts[2].description, base.description);
    assert.deepEqual((await (await read(youtube.id)).json()).draft.media_items, [
      carousel[1], { ...carousel[0], role: "thumbnail" },
    ]);
    assert.equal(posts[2].media_url, carousel[1].url);
    assert.ok(posts.every((row) => row.status === "draft" && row.scheduled_at === null && row.published_once === false));
    assert.equal((await save({ ...instagram, editing: true, caption: "Edited" })).status, 200);
    assert.equal((await (await read(id)).json()).draft.content, "Edited");

    mock.user = "someone-else";
    assert.equal((await read(id)).status, 404);
    assert.equal((await remove(id)).status, 404);
    assert.equal((await save({ ...instagram, editing: true })).status, 404);
    mock.user = null;
    assert.equal((await read(id)).status, 401);
    assert.equal((await remove(id)).status, 401);
    assert.equal((await save(instagram)).status, 401);
    mock.user = "owner";
    posts[0].status = "scheduled";
    assert.equal((await save({ ...instagram, editing: true })).status, 404);
    assert.equal((await save(instagram)).status, 409);
    assert.equal(posts[0].status, "scheduled");
    assert.equal((await remove(id)).status, 404);
    assert.equal((await remove(youtube.id)).status, 200);
  } finally {
    if (previousOrigin === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_URL;
    else process.env.NEXT_PUBLIC_SUPABASE_URL = previousOrigin;
    hooks.deregister();
    delete globals.postDraftTestMock;
  }
});
