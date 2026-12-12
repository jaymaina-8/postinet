import supabaseAdmin from "@/lib/supabaseAdmin";
import { assertCredentialAccountIdentity } from "./provider-credential-policy.ts";

export type ProviderPlatform = "facebook" | "instagram" | "youtube" | "tiktok";

type AccountKind = "connected_account" | "platform_account";

export type ProviderCredential = {
  accountKind: AccountKind;
  accountRecordId: string;
  destinationId: string;
  accessToken: string;
  refreshToken: string | null;
  expiresAt: string | number | null;
  updatedAt: string | null;
  scopes: string[];
  source: "server_only" | "legacy_transition";
};

type CredentialWrite = {
  userId: string;
  platform: ProviderPlatform;
  accountKind: AccountKind;
  accountRecordId: string;
  accessToken: string;
  refreshToken?: string | null;
  tokenType?: string | null;
  scopes?: string[];
  expiresAt?: string | null;
};

function safeCredentialError(message: string): Error {
  return new Error(message);
}

async function resolveOwnedAccount(userId: string, platform: ProviderPlatform, destinationId: string, signal?: AbortSignal) {
  if (platform === "facebook") {
    const { data, error } = await supabaseAdmin
      .from("connected_accounts")
      .select("id,user_id,platform,facebook_page_id,expires_at")
      .eq("user_id", userId)
      .eq("platform", platform)
      .eq("facebook_page_id", destinationId)
      .maybeSingle();
    if (error || !data) throw safeCredentialError("Provider destination is unavailable.");
    assertCredentialAccountIdentity(
      { user_id: userId, platform, destination_id: destinationId },
      { user_id: data.user_id, platform: data.platform, destination_id: data.facebook_page_id },
    );
    return { kind: "connected_account" as const, record: data };
  }

  const lookup = supabaseAdmin
    .from("platform_accounts")
    .select("id,user_id,platform,platform_account_id,connection_status,token_expires_at")
    .eq("user_id", userId)
    .eq("platform", platform)
    .eq("platform_account_id", destinationId);
  const { data, error } = await (signal ? lookup.abortSignal(signal) : lookup).maybeSingle();
  if (error || !data) throw safeCredentialError("Provider destination is unavailable.");
  assertCredentialAccountIdentity(
    { user_id: userId, platform, destination_id: destinationId },
    { user_id: data.user_id, platform: data.platform, destination_id: data.platform_account_id },
  );
  if (data.connection_status && data.connection_status !== "connected") {
    throw safeCredentialError("Provider account must be reconnected.");
  }
  return { kind: "platform_account" as const, record: data };
}

export async function getProviderCredential(input: {
  userId: string;
  platform: ProviderPlatform;
  destinationId: string;
  signal?: AbortSignal;
}): Promise<ProviderCredential> {
  const owned = await resolveOwnedAccount(input.userId, input.platform, input.destinationId, input.signal);
  // Facebook and YouTube retain one authoritative writer during rollout.
  if (input.platform === "facebook") {
    const { data } = await supabaseAdmin
      .from("connected_accounts")
      .select("facebook_page_access_token,expires_at,updated_at")
      .eq("id", owned.record.id)
      .eq("user_id", input.userId)
      .eq("platform", "facebook")
      .eq("facebook_page_id", input.destinationId)
      .maybeSingle();
    if (data?.facebook_page_access_token) {
      return {
        accountKind: owned.kind,
        accountRecordId: owned.record.id,
        destinationId: input.destinationId,
        accessToken: data.facebook_page_access_token,
        refreshToken: null,
        expiresAt: data.expires_at || null,
        updatedAt: data.updated_at ?? null,
        scopes: [],
        source: "legacy_transition",
      };
    }
  }

  if (input.platform === "youtube") {
    const { data } = await supabaseAdmin
      .from("platform_accounts")
      .select("access_token,refresh_token,token_expires_at,updated_at,connection_status")
      .eq("id", owned.record.id)
      .eq("user_id", input.userId)
      .eq("platform", "youtube")
      .eq("platform_account_id", input.destinationId)
      .maybeSingle();
    if (data && (!data.connection_status || data.connection_status === "connected") &&
        (data.access_token || data.refresh_token)) {
      return {
        accountKind: owned.kind,
        accountRecordId: owned.record.id,
        destinationId: input.destinationId,
        accessToken: data.access_token || "",
        refreshToken: data.refresh_token || null,
        expiresAt: data.token_expires_at || null,
        updatedAt: data.updated_at ?? null,
        scopes: [],
        source: "legacy_transition",
      };
    }
  }

  if (input.platform === "instagram" || input.platform === "tiktok") {
    const lookup = supabaseAdmin
      .from("platform_account_credentials")
      .select("access_token,refresh_token,expires_at,scopes,updated_at")
      .eq("platform_account_id", owned.record.id)
      .eq("user_id", input.userId)
      .eq("platform", input.platform);
    const { data: isolated } = await (input.signal ? lookup.abortSignal(input.signal) : lookup).maybeSingle();
    if (isolated?.access_token) {
      return {
        accountKind: owned.kind,
        accountRecordId: owned.record.id,
        destinationId: input.destinationId,
        accessToken: isolated.access_token,
        refreshToken: isolated.refresh_token || null,
        expiresAt: isolated.expires_at || null,
        updatedAt: isolated.updated_at ?? null,
        scopes: isolated.scopes || [],
        source: "server_only",
      };
    }
  }

  throw safeCredentialError("Provider account must be reconnected.");
}

export async function upsertProviderCredential(input: CredentialWrite): Promise<boolean> {
  if (input.platform === "facebook" || input.platform === "youtube") {
    // Their parent-row write is mirrored transactionally by the proposed database trigger.
    return false;
  }
  if (input.accountKind !== "platform_account") throw safeCredentialError("Provider credential storage failed.");
  const payload = {
    platform_account_id: input.accountRecordId,
    user_id: input.userId,
    platform: input.platform,
    access_token: input.accessToken,
    refresh_token: input.refreshToken ?? null,
    token_type: input.tokenType ?? null,
    scopes: input.scopes ?? [],
    expires_at: input.expiresAt ?? null,
    updated_at: new Date().toISOString(),
  };
  const { error } = await supabaseAdmin
    .from("platform_account_credentials")
    .upsert(payload, { onConflict: "platform_account_id" });
  if (!error) return true;
  throw safeCredentialError("Provider credential storage failed.");
}

export async function rotateProviderCredential(input: CredentialWrite & { expectedUpdatedAt: string | null }, signal?: AbortSignal): Promise<boolean> {
  if (input.platform === "facebook" || input.platform === "youtube") return false;
  if (input.accountKind !== "platform_account") throw safeCredentialError("Provider credential rotation failed.");
  const update = supabaseAdmin
    .from("platform_account_credentials")
    .update({
      access_token: input.accessToken,
      refresh_token: input.refreshToken ?? null,
      token_type: input.tokenType ?? null,
      scopes: input.scopes ?? [],
      expires_at: input.expiresAt ?? null,
      updated_at: new Date().toISOString(),
    })
    .eq("platform_account_id", input.accountRecordId)
    .eq("user_id", input.userId)
    .eq("platform", input.platform);
  const guarded = input.expectedUpdatedAt === null ? update.is("updated_at", null) : update.eq("updated_at", input.expectedUpdatedAt);
  const { data, error } = await (signal ? guarded.abortSignal(signal) : guarded).select("platform_account_id").maybeSingle();
  if (!error && data) return true;
  throw safeCredentialError("Provider connection changed during refresh. Try again.");
}

export async function updateOwnedYouTubeCredential(
  userId: string, credential: ProviderCredential, changes: {
    access_token?: string; refresh_token?: string; token_expires_at?: string; connection_status?: "connected" | "reconnect_required";
    display_name?: string; profile_picture_url?: string | null; last_validated_at?: string;
  },
) {
  if (credential.accountKind !== "platform_account" || credential.source !== "legacy_transition") {
    throw safeCredentialError("YouTube account is unavailable.");
  }
  const update = supabaseAdmin.from("platform_accounts").update({ ...changes, updated_at: new Date().toISOString() })
    .eq("id", credential.accountRecordId).eq("user_id", userId).eq("platform", "youtube")
    .eq("platform_account_id", credential.destinationId);
  const guarded = credential.updatedAt === null ? update.is("updated_at", null) : update.eq("updated_at", credential.updatedAt);
  const { data, error } = await guarded.select("updated_at").maybeSingle();
  if (error || !data) throw safeCredentialError("YouTube connection changed during refresh. Try again.");
  return data.updated_at ?? null;
}

export async function claimTikTokCredentialRefresh(userId: string, credential: ProviderCredential, signal?: AbortSignal) {
  // Token refresh has a 15-second timeout. Reserve a short interval in the
  // existing row so concurrent server instances don't both rotate the token.
  const now = Date.now();
  if (credential.updatedAt && now - Date.parse(credential.updatedAt) < 30_000) {
    throw safeCredentialError("TikTok credentials are being refreshed. Try again shortly.");
  }
  const update = supabaseAdmin.from("platform_account_credentials").update({ updated_at: new Date(now).toISOString() })
    .eq("platform_account_id", credential.accountRecordId).eq("user_id", userId).eq("platform", "tiktok");
  const guarded = credential.updatedAt === null ? update.is("updated_at", null) : update.eq("updated_at", credential.updatedAt);
  const { data, error } = await (signal ? guarded.abortSignal(signal) : guarded).select("updated_at").maybeSingle();
  if (error || !data?.updated_at) throw safeCredentialError("TikTok connection changed during refresh. Try again.");
  return data.updated_at as string;
}

export async function disconnectIsolatedProvider(userId: string, platform: "instagram" | "tiktok", accountId: string) {
  const current = await supabaseAdmin.from("platform_accounts").select("updated_at")
    .eq("id", accountId).eq("user_id", userId).eq("platform", platform).maybeSingle();
  if (current.error) throw safeCredentialError("Could not check the connection.");
  if (!current.data) return false;
  const credential = await supabaseAdmin.from("platform_account_credentials").select("updated_at")
    .eq("platform_account_id", accountId).eq("user_id", userId).eq("platform", platform).maybeSingle();
  if (credential.error) throw safeCredentialError("Could not check the connection.");
  const now = new Date().toISOString();
  const update = supabaseAdmin.from("platform_accounts").update({ connection_status: "disconnected", disconnected_at: now,
    updated_at: now, token_type: null, token_expires_at: null, granted_scopes: [], publishing_capabilities: {},
  }).eq("id", accountId).eq("user_id", userId).eq("platform", platform);
  const version = current.data.updated_at;
  const changed = await (version == null ? update.is("updated_at", null) : update.eq("updated_at", version)).select("id").maybeSingle();
  if (changed.error || !changed.data) throw safeCredentialError("The connection changed. Refresh and try again.");
  if (credential.data) {
    const remove = supabaseAdmin.from("platform_account_credentials").delete()
      .eq("platform_account_id", accountId).eq("user_id", userId).eq("platform", platform);
    const tokenVersion = credential.data.updated_at;
    const { error } = await (tokenVersion == null ? remove.is("updated_at", null) : remove.eq("updated_at", tokenVersion));
    if (error) throw safeCredentialError("Disconnected, but credential cleanup failed. Try disconnecting again.");
  }
  return true;
}
