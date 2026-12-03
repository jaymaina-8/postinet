import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

test("scheduled publishing picks up due posts and skips rows rescheduled after selection", () => {
  const route = readFileSync(
    new URL("../src/app/api/cron/publish-scheduled/route.ts", import.meta.url),
    "utf8",
  );
  const query = route.slice(route.indexOf("const findDue"), route.indexOf("await findDue()"));
  assert.match(query, /\.lte\('scheduled_at', nowIso\)/);
  assert.doesNotMatch(query, /\.gte\('scheduled_at'/);
  const claim = route.slice(route.indexOf("const claim ="), route.indexOf("if (claimError)"));
  assert.match(claim, /\.eq\('scheduled_at', scheduledPost\.scheduled_at\)/);
});

test("concurrent scheduler invocations use a guarded atomic claim", () => {
  const route = readFileSync(
    new URL("../src/app/api/cron/publish-scheduled/route.ts", import.meta.url),
    "utf8",
  );
  const claim = route.slice(route.indexOf("const claim ="), route.indexOf("if (claimError)"));
  assert.match(claim, /\.update\(\{ status: missing \? 'failed' : 'publishing'/);
  assert.match(claim, /\.eq\('status', 'scheduled'\)/);
  assert.match(claim, /\.eq\('published_once', false\)/);
  assert.match(claim, /\.eq\('scheduled_at', scheduledPost\.scheduled_at\)/);
  assert.match(claim, /\.eq\('updated_at', scheduledPost\.updated_at\)/);
  assert.match(claim, /\.maybeSingle\(\)/);
});
