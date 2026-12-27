import assert from "node:assert/strict";
import test from "node:test";
import { sessionIdentity, updateRecoveryPassword } from "../src/lib/auth/recovery-session.ts";

const binding = { subject: "fixture-user", sessionId: "recovery" };
const claims = { sub: binding.subject, session_id: binding.sessionId };
function credential(sub = claims.sub, session_id = claims.session_id, generation = 1) {
  const payload = Buffer.from(JSON.stringify({ sub, session_id, generation })).toString("base64url");
  return { user: { id: sub }, access_token: `fixture.${payload}.fixture` };
}
const fresh = credential();
const rotated = credential(claims.sub, claims.session_id, 2);
const ordinary = credential(claims.sub, "normal");
type Read = typeof fresh | null;

async function attempt(first: Read, last: Read, verified = claims, afterVerify?: (lifetime: AbortController) => void) {
  const lifetime = new AbortController();
  let reads = 0, writes = 0;
  const auth = {
    async getSession() { return { data: { session: reads++ ? last : first }, error: null }; },
    async getClaims() {
      afterVerify?.(lifetime);
      return { data: { claims: verified }, error: null };
    },
  } as unknown as Parameters<typeof updateRecoveryPassword>[0];
  const ok = await updateRecoveryPassword(auth, binding, "test-password", lifetime.signal, async (_, init) => {
    writes++;
    assert.ok(new Headers(init.headers).get("Authorization") === `Bearer ${first.access_token}`);
    return new Response(null, { status: 200 });
  });
  return { ok, writes };
}

test("only the verified recovery session can dispatch a password update", async t => {
  // This test file runs in its own Node test process; no network is used.
  process.env.NEXT_PUBLIC_SUPABASE_URL = "https://fixture.invalid";
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "fixture";
  for (const [label, session] of [["original grant", fresh], ["consistent refresh", rotated]] as const) {
    await t.test(label, async () => assert.deepEqual(await attempt(session, session), { ok: true, writes: 1 }));
  }
  const denied = { ok: false, writes: 0 };
  for (const [label, before, after] of [
    ["different account", credential("other", "other-session"), null],
    ["same account, ordinary session", ordinary, ordinary],
    ["signed out before submit", null, null],
    ["sign-out during verification", fresh, null],
    ["replacement during verification", fresh, ordinary],
    ["token changes during final check", fresh, rotated],
    ["missing session ID", credential(claims.sub, ""), null],
  ] as const) {
    await t.test(label, async () => assert.deepEqual(await attempt(before, after), denied));
  }
  await t.test("inconsistent verified refresh claims", async () => {
    assert.deepEqual(await attempt(rotated, rotated, { ...claims, session_id: "different" }), denied);
  });
  await t.test("invalidation while claims verification is pending", async () => {
    assert.deepEqual(await attempt(fresh, fresh, claims, lifetime => lifetime.abort()), denied);
  });
  await t.test("invalid session shape cannot establish a binding", () => {
    assert.equal(sessionIdentity({ ...fresh, user: { id: "other" } }), null);
    assert.equal(sessionIdentity({ ...fresh, access_token: "" }), null);
  });
});
