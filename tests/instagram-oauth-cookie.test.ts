import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import type { NextRequest } from "next/server";

type Outcome = "success" | "provider-error" | "session-error";

test("Instagram OAuth callback expires the original cookie on every outcome", async () => {
  const env = {
    NODE_ENV: "production",
    INSTAGRAM_APP_ID: "123",
    INSTAGRAM_APP_SECRET: "mock-secret",
    INSTAGRAM_CONFIG_ID: "456",
    INSTAGRAM_REDIRECT_URI: "https://postinet.com/api/instagram/callback",
    NEXT_PUBLIC_APP_URL: "https://postinet.com",
  };
  const saved = Object.entries(env).map(([key]) => [key, process.env[key]] as const);
  Object.assign(process.env, env);
  const mocked = globalThis as typeof globalThis & { instagramCookieTestOutcome?: Outcome };
  const mockModules: Record<string, string> = {
    "@/lib/supabase/server": `
      export async function createSupabaseServerClient() {
        if (globalThis.instagramCookieTestOutcome === "session-error") throw Error("mock");
        return { auth: { getUser: async () => ({ data: { user: { id: "test-user" } } }) } };
      }`,
    "@/lib/instagram/client": `
      export async function exchangeInstagramCode() {
        globalThis.instagramCookieTestExchanges = (globalThis.instagramCookieTestExchanges || 0) + 1;
        if (globalThis.instagramCookieTestOutcome === "provider-error") throw Error("mock");
        return { access_token: "mock-token" };
      }
      export async function discoverInstagramAccounts() { return [{ id: "account" }]; }`,
    "@/lib/supabaseAdmin": `
      export default { from: (table) => ({
        upsert: () => table === "platform_accounts"
          ? { select: () => ({ single: async () => ({ data: { id: "record" } }) }) }
          : Promise.resolve({ error: null })
      }) };`,
  };
  const hooks = registerHooks({
    resolve(specifier, context, nextResolve) {
      if (specifier === "next/server") return nextResolve("next/server.js", context);
      if (Object.hasOwn(mockModules, specifier)) {
        return { shortCircuit: true, url: `data:text/javascript,${encodeURIComponent(mockModules[specifier])}` };
      }
      if (specifier.startsWith("@/")) {
        return nextResolve(new URL(`../src/${specifier.slice(2)}.ts`, import.meta.url).href, context);
      }
      return nextResolve(specifier, context);
    },
  });

  try {
    const auth = await import("../src/app/api/instagram/auth-url/route.ts");
    const callback = await import("../src/app/api/instagram/callback/route.ts");
    const { NextRequest: Request } = await import("next/server");
    const original = await auth.GET(new Request("https://postinet.com/api/instagram/auth-url"));
    const initialCookie = original.headers.get("set-cookie");
    assert.ok(initialCookie);
    assert.match(initialCookie, /Max-Age=600/i);
    const { url } = await original.json();
    const state = new URL(url).searchParams.get("state");
    assert.ok(state);

    const scenarios: Array<[name: string, outcome: Outcome, params: Record<string, string>, redirectParam: string]> = [
      ["success", "success", { state, code: "mock-code" }, "instagram"],
      ["cancelled", "success", { error: "access_denied" }, "instagram_error"],
      ["invalid state", "success", { state: "invalid", code: "mock-code" }, "instagram_error"],
      ["missing code", "success", { state }, "instagram_error"],
      ["provider failure", "provider-error", { state, code: "mock-code" }, "instagram_error"],
      ["session failure", "session-error", { state, code: "mock-code" }, "instagram_error"],
    ];
    for (const [name, outcome, params, redirectParam] of scenarios) {
      mocked.instagramCookieTestOutcome = outcome;
      const target = new URL(env.INSTAGRAM_REDIRECT_URI);
      target.search = new URLSearchParams(params).toString();
      const response = await callback.GET(new Request(target, {
        headers: { cookie: initialCookie.split(";")[0] },
      }) as NextRequest);
      const redirect = response.headers.get("location");
      assert.ok(redirect && new URL(redirect).searchParams.has(redirectParam), name);
      const expired = response.headers.get("set-cookie");
      assert.ok(expired, name);
      assert.match(expired, /^postinet_instagram_oauth=;/i, name);
      assert.match(expired, /Max-Age=0(?:;|$)/i, name);
      assert.match(expired, /Expires=Thu, 01 Jan 1970 00:00:00 GMT/i, name);
      for (const attr of ["Path=/api/instagram/callback", "HttpOnly", "SameSite=Lax", "Secure"]) {
        assert.ok(initialCookie.toLowerCase().split("; ").includes(attr.toLowerCase()), attr);
        assert.ok(expired.toLowerCase().split("; ").includes(attr.toLowerCase()), `${name}: ${attr}`);
      }
    }
    const exchangeCount = Reflect.get(globalThis, "instagramCookieTestExchanges");
    mocked.instagramCookieTestOutcome = "success";
    const repeated = new URL(env.INSTAGRAM_REDIRECT_URI);
    repeated.search = new URLSearchParams({ code: "mock-code", state }).toString();
    const replay = await callback.GET(new Request(repeated) as NextRequest);
    assert.ok(new URL(replay.headers.get("location")!).searchParams.has("instagram_error"));
    assert.equal(Reflect.get(globalThis, "instagramCookieTestExchanges"), exchangeCount);
    assert.equal(exchangeCount, 2, "Only valid state and session reach provider exchange");
  } finally {
    hooks.deregister();
    delete mocked.instagramCookieTestOutcome;
    Reflect.deleteProperty(globalThis, "instagramCookieTestExchanges");
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});
