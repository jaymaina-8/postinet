import { INSTAGRAM_GRAPH_BASE } from "./config.ts";

export type InstagramAccount = {
  id: string;
  username?: string;
  name?: string;
  profile_picture_url?: string;
};

type MetaErrorBody = {
  error?: {
    message?: string;
    type?: string;
    code?: number;
    error_subcode?: number;
    is_transient?: boolean;
    fbtrace_id?: string;
  };
};

export class InstagramProviderError extends Error {
  code?: number;
  subcode?: number;
  transient: boolean;
  rateLimited: boolean;
  ambiguous: boolean;

  constructor(message: string, options: Partial<InstagramProviderError> = {}) {
    super(message);
    this.name = "InstagramProviderError";
    this.code = options.code;
    this.subcode = options.subcode;
    this.transient = options.transient ?? false;
    this.rateLimited = options.rateLimited ?? false;
    this.ambiguous = options.ambiguous ?? false;
  }
}

async function parseResponse<T>(response: Response): Promise<T> {
  const body = (await response.json().catch(() => null)) as (T & MetaErrorBody) | null;
  if (!response.ok || body?.error) {
    const error = body?.error;
    throw new InstagramProviderError(error?.message || `Meta request failed (${response.status})`, {
      code: error?.code,
      subcode: error?.error_subcode,
      transient: Boolean(error?.is_transient) || response.status >= 500,
      rateLimited: response.status === 429 || error?.code === 4 || error?.code === 80002,
    });
  }
  if (!body) throw new Error("Meta returned an incomplete response.");
  return body;
}

export async function instagramGraphRequest<T>(
  path: string,
  accessToken: string,
  init: { method?: "GET" | "POST"; params?: Record<string, string>; signal?: AbortSignal } = {},
) {
  const url = new URL(`${INSTAGRAM_GRAPH_BASE}/${path.replace(/^\//, "")}`);
  const params = new URLSearchParams(init.params);
  params.set("access_token", accessToken);
  const method = init.method || "GET";
  if (method === "GET") url.search = params.toString();

  try {
    const response = await fetch(url, {
      method,
      headers: {
        Accept: "application/json",
        ...(method === "POST" ? { "Content-Type": "application/x-www-form-urlencoded" } : {}),
      },
      body: method === "POST" ? params.toString() : undefined,
      signal: init.signal ? AbortSignal.any([init.signal, AbortSignal.timeout(30_000)]) : AbortSignal.timeout(30_000),
    });
    try {
      return await parseResponse<T>(response);
    } catch (error) {
      if (error instanceof InstagramProviderError && method === "POST" && (response.status >= 500 || response.status === 408)) {
        error.ambiguous = true;
      }
      throw error;
    }
  } catch (error) {
    if (error instanceof InstagramProviderError) throw error;
    throw new InstagramProviderError("The Instagram request outcome is unknown", {
      transient: true,
      ambiguous: method === "POST",
    });
  }
}

export async function exchangeInstagramCode(code: string, redirectUri: string, appId: string, appSecret: string) {
  const url = new URL(`${INSTAGRAM_GRAPH_BASE}/oauth/access_token`);
  url.search = new URLSearchParams({
    client_id: appId,
    client_secret: appSecret,
    redirect_uri: redirectUri,
    code,
  }).toString();
  const response = await fetch(url, { signal: AbortSignal.timeout(15_000) });
  return parseResponse<{ access_token: string; token_type?: string; expires_in?: number }>(response);
}

export async function discoverInstagramAccounts(accessToken: string) {
  const result = await instagramGraphRequest<{ data?: InstagramAccount[] }>(
    "/me/assigned_instagram_accounts",
    accessToken,
    { params: { fields: "id,username,name,profile_picture_url", limit: "100" } },
  );
  return result.data || [];
}

