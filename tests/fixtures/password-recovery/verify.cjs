// Browser/SDK integration fixture. Never contact the configured hosted provider.
const { chromium } = require("playwright");
const { randomUUID, createHash } = require("node:crypto");
const assert = require("node:assert/strict");

const base = "http://127.0.0.1:3137";
const next = "/dashboard/history?view=list";
const user = { id: randomUUID(), email: "fixture@example.test", app_metadata: {}, user_metadata: {} };
const otherUser = { ...user, id: randomUUID(), email: "other@example.test" };
const issued = new Map();
function grant(account) {
  const encode = value => Buffer.from(JSON.stringify(value)).toString("base64url");
  const claims = { sub: account.id, session_id: randomUUID(), exp: Math.floor(Date.now() / 1000) + 3600 };
  const access_token = `${encode({ alg: "HS256" })}.${encode(claims)}.Zml4dHVyZQ`;
  issued.set(`Bearer ${access_token}`, account);
  return { access_token, refresh_token: randomUUID(), expires_in: 3600, token_type: "bearer", user: account };
}
let phase = "startup";

async function run(browser) {
  const ctx = await browser.newContext({ serviceWorkers: "block" });
  const p = await ctx.newPage();
  const links = new Map();
  let delivery, currentPassword, authChannel, exchanges = 0, updates = 0, otp = 0;
  await ctx.route("**/*", async route => {
    const url = new URL(route.request().url());
    if (url.origin === base) {
      if (/^\/(dashboard|api|onboarding)(\/|$)/.test(url.pathname)) return route.fulfill({ contentType: "text/html", body: "<p>Fixture destination</p>" });
      return route.continue();
    }
    const body = route.request().postDataJSON() ?? {};
    if (url.pathname.endsWith("/recover")) {
      const reset = new URL(url.searchParams.get("redirect_to"));
      assert.equal(reset.origin, base);
      assert.equal(reset.pathname, "/auth/reset-password");
      assert.equal(reset.searchParams.get("next"), next);
      const code = randomUUID();
      links.set(code, body.code_challenge);
      reset.searchParams.set("code", code);
      delivery = reset;
      return route.fulfill({ json: {} });
    }
    if (url.pathname.endsWith("/token") && url.searchParams.get("grant_type") === "pkce") {
      authChannel = `sb-${url.hostname.split(".")[0]}-auth-token`;
      exchanges++;
      const expected = links.get(body.auth_code);
      const valid = expected && createHash("sha256").update(body.code_verifier).digest("base64url") === expected;
      links.delete(body.auth_code);
      return valid ? route.fulfill({ json: grant(user) }) : route.fulfill({ status: 400, json: { error_code: "flow_state_expired" } });
    }
    if (url.pathname.endsWith("/verify")) {
      otp++;
      return body.type === "recovery" && body.token_hash === "test-only" ? route.fulfill({ json: grant(user) }) : route.abort();
    }
    if (url.pathname.endsWith("/user")) {
      if (route.request().method() === "PUT") { currentPassword = body.password; updates++; }
      const account = issued.get(route.request().headers().authorization);
      return account ? route.fulfill({ json: account }) : route.fulfill({ status: 401, json: {} });
    }
    if (url.pathname.endsWith("/token") && url.searchParams.get("grant_type") === "password")
      return currentPassword && currentPassword === body.password ? route.fulfill({ json: grant(body.email === otherUser.email ? otherUser : user) }) : route.abort();
    if (url.pathname.endsWith("/user_profile")) return route.fulfill({ json: { onboarded: true } });
    return route.abort();
  });
  async function requestReset() {
    await p.goto(`${base}/auth/forgot-password?next=${encodeURIComponent(next)}`);
    await p.getByLabel("Email", { exact: true }).fill(user.email);
    await p.getByRole("button", { name: "Send reset link" }).click();
    await p.getByRole("heading", { name: "Check your email" }).waitFor();
    return delivery.href;
  }
  const form = p.getByRole("heading", { name: "Choose a new password" });
  phase = "fresh same-host recovery";
  const first = await requestReset();
  await p.goto(first);
  await form.waitFor();
  assert.equal(new URL(p.url()).searchParams.has("code"), false);
  assert.equal(exchanges, 1);
  await p.getByLabel("New password", { exact: true }).fill("ui-fixture-password");
  await p.getByLabel("Confirm new password", { exact: true }).fill("ui-fixture-password");
  await p.getByRole("button", { name: "Update password" }).click();
  await p.getByRole("heading", { name: "Password updated successfully", exact: true }).waitFor();
  assert.equal(updates, 1);
  phase = "sign in with updated password and preserve next";
  await p.getByRole("link", { name: "Sign in", exact: true }).click();
  assert.equal(new URL(p.url()).searchParams.get("next"), next);
  await p.getByLabel("Email", { exact: true }).fill(user.email);
  await p.getByLabel("Password", { exact: true }).fill(currentPassword);
  await p.getByRole("button", { name: "Sign in", exact: true }).click();
  await p.waitForURL(base + next);
  phase = "consumed link and existing normal session";
  await p.goto(first);
  await p.getByRole("link", { name: "Request a new reset link" }).waitFor();
  assert.equal(exchanges, 1);
  await p.goto(`${base}/auth/reset-password`);
  await p.getByRole("link", { name: "Request a new reset link" }).waitFor();
  phase = "expired and different-browser link";
  const expired = await requestReset();
  const other = await browser.newContext({ serviceWorkers: "block" });
  await other.route("**/*", r => new URL(r.request().url()).origin === base ? r.continue() : r.abort());
  const q = await other.newPage();
  await q.goto(expired);
  await q.getByRole("heading", { name: "Open your reset link in the original browser" }).waitFor();
  await other.close();
  links.clear();
  await p.goto(expired);
  await p.getByRole("link", { name: "Request a new reset link" }).waitFor();
  assert.equal(exchanges, 2);
  phase = "recovery OTP";
  await p.goto(`${base}/auth/reset-password?type=recovery&token_hash=test-only`);
  await form.waitFor();
  assert.equal(otp, 1);
  assert.equal(exchanges, 2);
  for (const account of [user, otherUser]) {
    phase = "invalidate open form after ordinary sign-in";
    // First iteration invalidates an OTP form; second invalidates a PKCE form.
    if (account !== user) { await p.goto(await requestReset()); await form.waitFor(); }
    const second = await ctx.newPage();
    await second.goto(`${base}/auth/login`);
    await second.getByLabel("Email", { exact: true }).fill(account.email);
    await second.getByLabel("Password", { exact: true }).fill(currentPassword);
    await second.getByRole("button", { name: "Sign in", exact: true }).click();
    await second.waitForURL(base + "/dashboard");
    await p.getByRole("link", { name: "Request a new reset link" }).waitFor();
    assert.equal(await p.getByRole("button", { name: "Update password" }).count(), 0);
    assert.equal(updates, 1);
    await second.close();
  }
  phase = "signed-out storage without a notification";
  await p.goto(await requestReset());
  await form.waitFor();
  await p.getByLabel("New password", { exact: true }).fill("refused-password");
  await p.getByLabel("Confirm new password", { exact: true }).fill("refused-password");
  await ctx.clearCookies();
  await p.getByRole("button", { name: "Update password" }).click();
  await p.getByRole("link", { name: "Request a new reset link" }).waitFor();
  assert.equal(updates, 1);
  phase = "signed-out notification";
  await p.goto(await requestReset());
  await form.waitFor();
  await ctx.clearCookies();
  await p.evaluate(key => {
    const channel = new BroadcastChannel(key);
    channel.postMessage({ event: "SIGNED_OUT", session: null });
    channel.close();
  }, authChannel);
  await p.getByRole("link", { name: "Request a new reset link" }).waitFor();
  assert.equal(await p.getByRole("button", { name: "Update password" }).count(), 0);
  assert.equal(updates, 1);
  await ctx.close();
}

(async () => {
  const browser = await chromium.launch({ channel: "chrome" });
  try { await run(browser); console.log("Recovery SDK/browser fixture passed."); }
  finally { await browser.close(); }
})().catch(() => { console.error(`Recovery check failed during ${phase}.`); process.exitCode = 1; });
