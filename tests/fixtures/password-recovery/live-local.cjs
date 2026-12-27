// Local SMTP acceptance. No calls to the project's configured hosted Auth service.
const { chromium } = require("playwright");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");

const app = "http://127.0.0.1:3137";
const auth = "http://127.0.0.1:55499";
const inbox = "http://127.0.0.1:55498";
const dest = "/dashboard/history?view=list";
const email = `reset-${randomUUID()}@example.test`;
const newPassword = randomUUID();
let phase = "disposable local signup";

async function run(browser) {
  const signup = await fetch(auth + "/signup", { method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, password: randomUUID() }) });
  assert(signup.ok);
  const ctx = await browser.newContext({ serviceWorkers: "block" });
  const p = await ctx.newPage();
  p.on("framenavigated", frame => {
    const url = new URL(frame.url());
    if (url.origin === app && url.pathname === "/auth/reset-password" && url.searchParams.has("code"))
      receivedCode = true;
  });
  let exchanges = 0, updates = 0, passwordGrants = 0, receivedCode = false;
  const tokens = new Set();
  await ctx.route("**/*", async route => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.origin === app) {
      if (/^\/(?:dashboard|onboarding|api)(?:\/|$)/.test(url.pathname))
        return route.fulfill({ contentType: "text/html", body: "Local destination" });
      return route.continue();
    }
    if (url.origin === auth && url.pathname === "/verify") return route.continue();
    if (url.pathname.endsWith("/rest/v1/user_profile")) return route.fulfill({ json: { onboarded: true } });
    if (!url.pathname.startsWith("/auth/v1/")) return route.abort();
    const path = url.pathname.slice("/auth/v1".length);
    if (path === "/recover") {
      const redirect = new URL(url.searchParams.get("redirect_to"));
      assert(redirect.origin === app && redirect.pathname === "/auth/reset-password" && redirect.searchParams.get("next") === dest);
    }
    const headers = { "Content-Type": "application/json", "X-Supabase-Api-Version": "2024-01-01" };
    const bearer = req.headers().authorization?.replace(/^Bearer /, "");
    if (tokens.has(bearer)) headers.Authorization = "Bearer " + bearer;
    const response = await fetch(auth + path + url.search, { method: req.method(), headers, body: req.postData() ?? undefined, redirect: "error" });
    if (["/recover", "/token", "/user"].includes(path)) console.log(`Local Auth ${req.method()} ${path}: ${response.status}`);
    const body = await response.text();
    if (path === "/token" && response.ok) {
      tokens.add(JSON.parse(body).access_token);
      if (url.searchParams.get("grant_type") === "pkce") exchanges++;
      if (url.searchParams.get("grant_type") === "password") passwordGrants++;
    }
    if (path === "/user" && req.method() === "PUT" && response.ok) updates++;
    return route.fulfill({ status: response.status, contentType: "application/json", body });
  });
  const seen = new Set();
  async function openMail({ expire = false } = {}) {
    await p.goto(`${app}/auth/forgot-password?next=${encodeURIComponent(dest)}`);
    await p.getByLabel("Email", { exact: true }).fill(email);
    await p.getByRole("button", { name: "Send reset link" }).click();
    await p.getByRole("heading", { name: "Check your email" }).waitFor();
    phase = expire ? "collecting expiry test mail" : "collecting fresh mail";
    let message;
    for (let n = 0; n < 30 && !message; n++) {
      const list = await (await fetch(`${inbox}/api/v1/search?query=${encodeURIComponent(`to:${email}`)}`)).json();
      message = list.messages?.find(m => !seen.has(m.ID));
      if (!message) await new Promise(resolve => setTimeout(resolve, 300));
    }
    assert(message);
    seen.add(message.ID);
    const mail = await (await fetch(`${inbox}/api/v1/message/${message.ID}`)).json();
    if (expire) await new Promise(resolve => setTimeout(resolve, 15000));
    // Render the actual captured message in the requesting browser context.
    await p.goto("about:blank");
    await p.setContent(mail.HTML);
    const link = p.locator(`a[href^="${auth}/verify"]`).first();
    const href = await link.getAttribute("href");
    phase = expire ? "expired SMTP link verification" : "fresh SMTP link verification";
    await link.evaluate(el => el.removeAttribute("target"));
    await link.click();
    return href;
  }
  phase = "SMTP recovery request and fresh link";
  const usedLink = await openMail();
  await p.getByRole("heading", { name: "Choose a new password" }).waitFor({ timeout: 10000 }).catch(async err => {
    for (const heading of ["Open your reset link in the original browser", "This reset link can't be used", "Application error"]) {
      if (await p.getByText(heading, { exact: true }).count()) console.error("Displayed state:", heading);
    }
    throw err;
  });
  assert(receivedCode && exchanges === 1);
  assert.equal(new URL(p.url()).searchParams.get("next"), dest);
  phase = "password update";
  await p.getByLabel("New password", { exact: true }).fill(newPassword);
  await p.getByLabel("Confirm new password", { exact: true }).fill(newPassword);
  await p.getByRole("button", { name: "Update password" }).click();
  await p.getByRole("heading", { name: "Password updated successfully", exact: true }).waitFor();
  assert.equal(updates, 1);
  phase = "new password sign-in";
  await p.getByRole("link", { name: "Sign in", exact: true }).click();
  await p.getByLabel("Email", { exact: true }).fill(email);
  await p.getByLabel("Password", { exact: true }).fill(newPassword);
  await p.getByRole("button", { name: "Sign in", exact: true }).click();
  await p.waitForURL(app + dest);
  assert.equal(passwordGrants, 1);
  phase = "reused email link";
  await p.goto(usedLink);
  await p.getByRole("link", { name: "Request a new reset link" }).waitFor();
  phase = "expired email link";
  await openMail({ expire: true });
  await p.getByRole("link", { name: "Request a new reset link" }).waitFor();
  assert.equal(exchanges, 1);
  console.log("Local GoTrue + Mailpit: received email, PKCE exchange, password update, new-password sign-in, safe destination, reused and expired email checks passed.");
  await ctx.close();
}
(async () => {
  const browser = await chromium.launch({ channel: "chrome" });
  try { await run(browser); } finally { await browser.close(); }
})().catch(() => { console.error(`Local acceptance failed during ${phase}.`); process.exitCode = 1; });
