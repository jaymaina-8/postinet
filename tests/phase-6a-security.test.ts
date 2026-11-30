import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { assertCredentialAccountIdentity } from "../src/lib/provider-credential-policy.ts";

const source = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

test("credential identity rejects cross-user, cross-platform and cross-account substitution", () => {
  const expected = { user_id: "owner-a", platform: "youtube", destination_id: "channel-a" };
  assert.doesNotThrow(() => assertCredentialAccountIdentity(expected, { ...expected }));
  for (const actual of [
    { ...expected, user_id: "owner-b" },
    { ...expected, platform: "tiktok" },
    { ...expected, destination_id: "channel-b" },
    null,
  ]) assert.throws(() => assertCredentialAccountIdentity(expected, actual));
});

test("server credential store verifies owner, platform and destination before token reads", () => {
  const helper = source("src/lib/provider-credentials.ts");
  assert.match(helper, /import supabaseAdmin from "@\/lib\/supabaseAdmin"/);
  assert.match(helper, /\.eq\("user_id", userId\)/);
  assert.match(helper, /\.eq\("platform", platform\)/);
  assert.match(helper, /\.eq\("facebook_page_id", destinationId\)/);
  assert.match(helper, /\.eq\("platform_account_id", destinationId\)/);
  assert.match(helper, /source: "legacy_transition"/);
});

test("all provider publishing paths use the isolated credential helper", () => {
  for (const path of [
    "src/app/api/facebook/post/route.ts",
    "src/app/api/instagram/post/route.ts",
    "src/app/api/youtube/post/route.ts",
    "src/lib/tiktok/account.ts",
    "src/app/api/cron/publish-scheduled/route.ts",
  ]) assert.match(source(path), /getProviderCredential/);
});

test("account APIs do not serialize selected credential columns", () => {
  for (const path of [
    "src/app/api/facebook/connection/route.ts",
    "src/app/api/instagram/accounts/route.ts",
    "src/app/api/youtube/connection/route.ts",
    "src/app/api/tiktok/accounts/route.ts",
  ]) {
    const route = source(path);
    assert.doesNotMatch(route, /\.select\("[^"]*(access_token|refresh_token|facebook_page_access_token)/);
  }
});

test("admin pages and API are protected server-side", () => {
  const layout = source("src/app/admin/layout.tsx");
  const api = source("src/app/api/feature-requests/route.ts");
  assert.doesNotMatch(layout, /^"use client"/);
  assert.match(layout, /createSupabaseServerClient/);
  assert.match(layout, /profile\?\.is_admin !== true/);
  assert.match(api, /supabaseAdmin[\s\S]*\.select\("is_admin"\)[\s\S]*\.eq\("id", user\.id\)/);
});

test("migration separates additive backfill, revocation and guarded cleanup", () => {
  const additive = source("supabase/recovery-proposals/phase-6a/10_add_server_only_credential_parents.sql");
  const backfill = source("supabase/recovery-proposals/phase-6a/20_backfill_facebook_youtube_credentials.sql");
  const boundary = source("supabase/recovery-proposals/phase-6a/30_enforce_browser_security_boundary.sql");
  const cleanup = source("supabase/recovery-proposals/phase-6a/40_optional_legacy_credential_cleanup.sql");
  assert.match(additive, /connected_account_id uuid/);
  assert.match(additive, /foreign key \(connected_account_id\)/);
  assert.match(backfill, /on conflict \(connected_account_id\) do nothing/i);
  assert.match(backfill, /on conflict \(platform_account_id\) do nothing/i);
  assert.match(boundary, /revoke select, insert, update, delete on public\.connected_accounts, public\.platform_accounts/i);
  assert.match(boundary, /has_column_privilege\('authenticated', 'public\.user_profile', 'is_admin', 'UPDATE'\)/);
  assert.match(cleanup, /raise exception 'Stage G requires separate explicit approval'/);
});
