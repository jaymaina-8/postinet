import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const source = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

test("review SQL checks effective INSERT and UPDATE access to protected flags", () => {
  const sql = source("supabase/recovery-proposals/phase-3b/10_admin_and_templates.sql");
  for (const role of ["anon", "authenticated"]) {
    for (const operation of ["INSERT", "UPDATE"]) {
      for (const [table, column] of [["user_profile", "is_admin"], ["templates", "is_predefined"]]) {
        assert.ok(sql.includes(`has_column_privilege('${role}', 'public.${table}', '${column}', '${operation}')`));
      }
    }
  }
});

test("templates API uses a viewer-scoped client and limits reads by owner", () => {
  const route = source("src/app/api/templates/route.ts");
  assert.doesNotMatch(route, /supabaseAdmin/);
  assert.ok(route.includes("user_id.eq.${user.id}"));
  assert.match(route, /is_predefined\.eq\.true,user_id\.is\.null/);
});

test("YouTube error updates require an owned, claimed post", () => {
  const route = source("src/app/api/youtube/post/route.ts");
  const failure = route.slice(route.lastIndexOf("catch (error"));
  assert.match(failure, /if \(claim\)/);
  assert.match(failure, /savePublishingAttempt\(claim, accepted \?\? failure\)/);
  const save = source("src/lib/publishing-attempt.ts");
  assert.match(save, /\.eq\("id", post\.id\)/);
  assert.match(save, /\.eq\("user_id", post\.user_id\)/);
  assert.match(save, /\.eq\("status", "publishing"\)/);
});

test("Facebook browser consumers use connection metadata without selecting tokens", () => {
  const consumers = [
    "src/app/dashboard/accounts/page.tsx", "src/app/dashboard/debug/page.tsx",
    "src/app/dashboard/generate/page.tsx", "src/app/dashboard/layout.tsx",
    "src/app/dashboard/page.tsx", "src/app/dashboard/profile/page.tsx",
    "src/app/onboarding/page.tsx", "src/components/ConnectFacebookCard.tsx",
    "src/components/PageScope.tsx",
  ];
  for (const path of consumers) {
    const browserSource = source(path);
    assert.match(browserSource, /fetchFacebookAccount/);
    assert.doesNotMatch(browserSource, /facebook_page_access_token|refresh_token/);
  }
  const endpoint = source("src/app/api/facebook/connection/route.ts");
  assert.doesNotMatch(endpoint, /\.select\([^\n]*access_token/);
});
