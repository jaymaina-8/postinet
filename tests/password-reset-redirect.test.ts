import assert from "node:assert/strict";
import test from "node:test";
import { getRecoveryRedirectUrl } from "../src/lib/auth-utils.ts";

test("recovery returns to the requesting origin and keeps the destination as a single parameter", () => {
  const next = "/dashboard/history?view=list&sort=new";
  for (const origin of ["http://localhost:3000", "http://127.0.0.1:3137", "https://postinet.com"]) {
    const url = new URL(getRecoveryRedirectUrl(origin, next));
    assert.equal(url.origin, origin);
    assert.equal(url.pathname, "/auth/reset-password");
    assert.deepEqual([...url.searchParams], [["next", next]]);
    assert.equal(new URL(getRecoveryRedirectUrl(origin, "https://elsewhere.example")).searchParams.get("next"), "/dashboard");
  }
});
