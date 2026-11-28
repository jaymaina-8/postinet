const required = [
  "INSTAGRAM_APP_ID",
  "INSTAGRAM_APP_SECRET",
  "INSTAGRAM_TEST_ACCESS_TOKEN",
  "INSTAGRAM_TEST_ACCOUNT_ID",
];

for (const key of required) {
  if (!process.env[key]?.trim()) {
    throw new Error(`Missing ${key}`);
  }
}

const graphVersion = process.env.INSTAGRAM_GRAPH_API_VERSION?.trim() || "v27.0";
const baseUrl = `https://graph.facebook.com/${graphVersion}`;
const token = process.env.INSTAGRAM_TEST_ACCESS_TOKEN.trim();
const appId = process.env.INSTAGRAM_APP_ID.trim();
const appSecret = process.env.INSTAGRAM_APP_SECRET.trim();
const expectedAccountId = process.env.INSTAGRAM_TEST_ACCOUNT_ID.trim();

function safeError(body) {
  if (!body?.error) return null;
  return {
    code: body.error.code,
    subcode: body.error.error_subcode ?? null,
    type: body.error.type ?? null,
    message: body.error.message,
  };
}

async function graphGet(path, params) {
  const url = new URL(`${baseUrl}${path}`);
  for (const [key, value] of Object.entries(params)) {
    url.searchParams.set(key, value);
  }
  const response = await fetch(url, {
    headers: { Accept: "application/json" },
    signal: AbortSignal.timeout(15_000),
  });
  const body = await response.json();
  return { ok: response.ok, status: response.status, body };
}

let debug = await graphGet("/debug_token", {
  input_token: token,
  access_token: `${appId}|${appSecret}`,
});
let introspectionMethod = "app_token";
if (!debug.ok) {
  const fallback = await graphGet("/debug_token", {
    input_token: token,
    access_token: token,
  });
  if (fallback.ok) {
    debug = fallback;
    introspectionMethod = "same_token_fallback";
  }
}
const info = debug.body?.data ?? {};

const me = await graphGet("/me", {
  fields: "id,name",
  access_token: token,
});

const assigned = await graphGet("/me/assigned_instagram_accounts", {
  fields: "id,username,name,profile_picture_url",
  limit: "100",
  access_token: token,
});

const permissions = await graphGet("/me/permissions", {
  access_token: token,
});
const grantedPermissions = Array.isArray(permissions.body?.data)
  ? permissions.body.data
      .filter((permission) => permission.status === "granted")
      .map((permission) => permission.permission)
      .sort()
  : [];

const accounts = Array.isArray(assigned.body?.data)
  ? assigned.body.data.map((account) => ({
      id_matches_expected: account.id === expectedAccountId,
      username: account.username ?? null,
      display_name: account.name ?? null,
      has_profile_picture: Boolean(account.profile_picture_url),
    }))
  : [];

console.log(
  JSON.stringify(
    {
      graph_version: graphVersion,
      debug: {
        introspection_method: introspectionMethod,
        ok: debug.ok,
        status: debug.status,
        is_valid: Boolean(info.is_valid),
        type: info.type ?? null,
        app_matches: String(info.app_id ?? "") === appId,
        expires_at: info.expires_at ?? null,
        data_access_expires_at: info.data_access_expires_at ?? null,
        scopes: info.scopes ?? grantedPermissions,
        error: safeError(debug.body),
      },
      me: {
        ok: me.ok,
        status: me.status,
        has_id: Boolean(me.body?.id),
        error: safeError(me.body),
      },
      assigned_accounts: {
        ok: assigned.ok,
        status: assigned.status,
        count: accounts.length,
        accounts,
        error: safeError(assigned.body),
      },
      permissions: {
        ok: permissions.ok,
        status: permissions.status,
        granted: grantedPermissions,
        error: safeError(permissions.body),
      },
    },
    null,
    2,
  ),
);
