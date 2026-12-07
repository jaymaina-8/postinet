import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import type { NextRequest } from "next/server";

test("application handlers share the verified session across onboarding, uploads and admin access", async () => {
  let viewer: string | null = null;
  let profile: Record<string, unknown> | undefined;
  let profileSaveAvailable = true;
  let signedPath = "";
  let adminReads = 0;
  const posts = [
    { id: "processing", user_id: "ordinary", status: "publishing", posted_at: null, scheduled_at: "2026-01-01" },
    { id: "elsewhere", user_id: "other", status: "publishing", posted_at: null, scheduled_at: null },
    { id: "cancelled", user_id: "ordinary", status: "cancelled", posted_at: null, scheduled_at: "2026-01-01" },
  ];
  const fixture = {
    auth: { getUser: async () => ({ data: { user: viewer ? { id: viewer } : null } }) },
    from(table: string) {
      let identity: string | undefined;
      const filters = new Map<string, string>();
      const query = {
        select: () => query,
        eq(key: string, value: string) {
          if (table === "posts") filters.set(key, value);
          else { assert.equal(key, "id"); identity = value; }
          return query;
        },
        maybeSingle: async () => ({ data: profile?.id === identity ? profile : null }),
        single: async () => ({ data: { is_admin: identity === "administrator" } }),
        upsert: async (values: Record<string, unknown>) => {
          if (!profileSaveAvailable) return { error: { code: "", message: "Internal fixture detail" }, status: 503 };
          profile = values;
          return { error: null, status: 201 };
        },
        order: () => query,
        then(resolve: (value: unknown) => void) {
          if (table === "posts") {
            const data = posts.filter((row) => [...filters].every(([key, value]) => row[key as keyof typeof row] === value));
            resolve({ data });
          } else {
            adminReads++;
            resolve({ data: [{ id: "1", title: "Fixture request", votes: 0 }] });
          }
        },
      };
      assert.ok(["user_profile", "feature_requests", "posts"].includes(table));
      return query;
    },
    storage: {
      from(bucket: string) {
        assert.equal(bucket, "content");
        return {
          createSignedUploadUrl: async (path: string, options: { upsert: boolean }) => {
            assert.equal(options.upsert, false);
            signedPath = path;
            return { data: { signedUrl: "https://uploads.example.test/fixture" } };
          },
          getPublicUrl: (path: string) => ({ data: { publicUrl: `https://uploads.example.test/${path}` } }),
        };
      },
    },
  };
  Object.assign(globalThis, { mvpSystemFixture: fixture });
  const modules: Record<string, string> = {
    "@/lib/supabase/server": "export const createSupabaseServerClient = async () => globalThis.mvpSystemFixture;",
    "@/lib/supabaseAdmin": "export default globalThis.mvpSystemFixture;",
  };
  const hooks = registerHooks({ resolve(name, context, next) {
    if (name === "next/server") return next("next/server.js", context);
    if (modules[name]) return { shortCircuit: true, url: "data:text/javascript," + encodeURIComponent(modules[name]) };
    if (name.startsWith("@/")) return next(new URL(`../src/${name.slice(2)}.ts`, import.meta.url).href, context);
    return next(name, context);
  } });
  try {
    const [onboarding, upload, featureRequests, listPosts] = await Promise.all([
      import("../src/app/api/onboarding/route.ts"),
      import("../src/app/api/upload/route.ts"),
      import("../src/app/api/feature-requests/route.ts"),
      import("../src/app/api/posts/route.ts"),
    ]);
    const post = (path: string, body: unknown) => new Request(`https://fixture.example.test${path}`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
    }) as unknown as NextRequest;
    const complete = (body: unknown) => onboarding.POST(post("/api/onboarding", body));
    const signUpload = (body: unknown) => upload.POST(post("/api/upload", body));
    assert.equal((await complete(null)).status, 401);
    assert.equal((await signUpload({ type: "video/mp4", size: 32_000_000 })).status, 401);
    assert.equal((await featureRequests.GET()).status, 401);

    viewer = "ordinary";
    assert.equal((await complete(null)).status, 400);
    assert.equal((await complete({ platforms: ["a".repeat(9000)] })).status, 413);
    const tiktokAnswers = {
      platforms: ["tiktok"], frequency: "multi_daily", goal: "manage_clients", creation_style: "manage_clients",
    };
    profileSaveAvailable = false;
    const unavailable = await complete(tiktokAnswers);
    assert.equal(unavailable.status, 503);
    assert.deepEqual(await unavailable.json(), {
      error: "Onboarding is temporarily unavailable. Please try again in a moment.",
    });
    assert.equal((await (await onboarding.GET()).json()).onboarding_complete, false);
    profileSaveAvailable = true;
    assert.equal((await complete(tiktokAnswers)).status, 200);
    const tiktokProfile = await (await onboarding.GET()).json();
    assert.equal(tiktokProfile.onboarding_complete, true);
    assert.deepEqual(tiktokProfile.onboarding_platforms, tiktokAnswers.platforms);
    assert.equal(tiktokProfile.onboarding_frequency, tiktokAnswers.frequency);
    assert.equal(tiktokProfile.onboarding_goal, tiktokAnswers.goal);
    assert.equal(tiktokProfile.onboarding_creation_style, tiktokAnswers.creation_style);
    assert.equal((await complete({ platforms: ["facebook", "facebook", "testing", "unknown"],
      frequency: "daily", goal: "consistency", creation_style: "raw_content", id: "other", is_admin: true,
    })).status, 200);
    assert.equal(profile?.id, "ordinary");
    assert.equal(profile?.is_admin, undefined);
    assert.deepEqual((await (await onboarding.GET()).json()).onboarding_platforms, ["facebook"]);
    assert.equal((await featureRequests.GET()).status, 403);
    assert.equal(adminReads, 0);
    const list = (query = "") => listPosts.GET(new Request(`https://fixture.example.test/api/posts${query}`) as unknown as NextRequest);
    assert.deepEqual((await (await list()).json()).posts.map((row: { status: string }) => row.status), ["publishing", "cancelled"]);
    assert.deepEqual((await (await list("?status=scheduled")).json()).posts, []);
    assert.deepEqual((await (await list("?status=publishing")).json()).posts.map((row: { id: string }) => row.id), ["processing"]);
    for (const [type, size] of [["video/mp4", 32_000_000], ["image/jpeg", 12_000]] as const) {
      assert.equal((await signUpload({ type, size, userId: "other", path: "other/clip.mp4" })).status, 200);
      assert.match(signedPath, /^ordinary\/[a-f0-9-]+\.(mp4|jpg)$/);
    }
    assert.equal((await signUpload({ type: "text/html", size: 20 })).status, 415);
    assert.equal((await signUpload({ type: "video/mp4", size: 11 * 1024 ** 3 })).status, 413);

    viewer = "administrator";
    assert.equal((await featureRequests.GET()).status, 200);
    assert.equal(adminReads, 1);
    viewer = null;
    assert.equal((await onboarding.GET()).status, 401);
  } finally {
    hooks.deregister();
    Reflect.deleteProperty(globalThis, "mvpSystemFixture");
  }
});
