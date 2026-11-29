import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

test("scheduled publishing picks up due posts and skips rows rescheduled after selection", () => {
  const route = readFileSync(
    new URL("../src/app/api/cron/publish-scheduled/route.ts", import.meta.url),
    "utf8",
  );
  const query = route.slice(route.indexOf("const { data: scheduledPosts"), route.indexOf("if (error)"));
  assert.match(query, /\.lte\('scheduled_at', nowIso\)/);
  assert.doesNotMatch(query, /\.gte\('scheduled_at'/);
  const claim = route.slice(route.indexOf("const { data: claimedPost"), route.indexOf("if (claimError)"));
  assert.match(claim, /\.eq\('scheduled_at', scheduledPost\.scheduled_at\)/);
});

test("concurrent scheduler invocations use a guarded atomic claim", () => {
  const route = readFileSync(
    new URL("../src/app/api/cron/publish-scheduled/route.ts", import.meta.url),
    "utf8",
  );
  const claim = route.slice(route.indexOf("const { data: claimedPost"), route.indexOf("if (claimError)"));
  assert.match(claim, /\.update\(\{ status: 'publishing'/);
  assert.match(claim, /\.eq\('status', 'scheduled'\)/);
  assert.match(claim, /\.eq\('published_once', false\)/);
  assert.match(claim, /\.eq\('scheduled_at', scheduledPost\.scheduled_at\)/);
  assert.match(claim, /\.maybeSingle\(\)/);
});
