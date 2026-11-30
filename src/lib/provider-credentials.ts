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
  refreshExpiresAt: string | null;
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
  refreshExpiresAt?: string | null;
};

function safeCredentialError(message: string): Error {
  return new Error(message);
}

async function resolveOwnedAccount(userId: string, platform: ProviderPlatform, destinationId: string) {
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

  const { data, error } = await supabaseAdmin
    .from("platform_accounts")
    .select("id,user_id,platform,platform_account_id,connection_status,token_expires_at")
    .eq("user_id", userId)
    .eq("platform", platform)
    .eq("platform_account_id", destinationId)
    .maybeSingle();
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
}): Promise<ProviderCredential> {
  const owned = await resolveOwnedAccount(input.userId, input.platform, input.destinationId);
  const parentColumn = owned.kind === "connected_account" ? "connected_account_id" : "platform_account_id";
  const { data: isolated } = await supabaseAdmin
    .from("platform_account_credentials")
    .select("access_token,refresh_token,expires_at,refresh_expires_at,scopes")
    .eq(parentColumn, owned.record.id)
    .eq("user_id", input.userId)
    .eq("platform", input.platform)
    .maybeSingle();

  if (isolated?.access_token) {
    return {
      accountKind: owned.kind,
      accountRecordId: owned.record.id,
      destinationId: input.destinationId,
      accessToken: isolated.access_token,
      refreshToken: isolated.refresh_token || null,
      expiresAt: isolated.expires_at || null,
      refreshExpiresAt: isolated.refresh_expires_at || null,
      scopes: isolated.scopes || [],
      source: "server_only",
    };
  }

  // Temporary Stage D compatibility. Remove only after the completeness query
  // passes and the credential cutover has been verified in production.
  if (input.platform === "facebook") {
    const { data } = await supabaseAdmin
      .from("connected_accounts")
      .select("facebook_page_access_token,expires_at")
      .eq("id", owned.record.id)
      .eq("user_id", input.userId)
      .eq("platform", "facebook")
      .maybeSingle();
    if (data?.facebook_page_access_token) {
      return {
        accountKind: owned.kind,
        accountRecordId: owned.record.id,
        destinationId: input.destinationId,
        accessToken: data.facebook_page_access_token,
        refreshToken: null,
        expiresAt: data.expires_at || null,
        refreshExpiresAt: null,
        scopes: [],
        source: "legacy_transition",
      };
    }
  }

  if (input.platform === "youtube") {
    const { data } = await supabaseAdmin
      .from("platform_accounts")
      .select("access_token,refresh_token,token_expires_at")
      .eq("id", owned.record.id)
      .eq("user_id", input.userId)
      .eq("platform", "youtube")
      .maybeSingle();
    if (data?.access_token || data?.refresh_token) {
      return {
        accountKind: owned.kind,
        accountRecordId: owned.record.id,
        destinationId: input.destinationId,
        accessToken: data.access_token || "",
        refreshToken: data.refresh_token || null,
        expiresAt: data.token_expires_at || null,
        refreshExpiresAt: null,
        scopes: [],
        source: "legacy_transition",
      };
    }
  }

  throw safeCredentialError("Provider account must be reconnected.");
}

export async function upsertProviderCredential(input: CredentialWrite): Promise<boolean> {
  const parentColumn = input.accountKind === "connected_account" ? "connected_account_id" : "platform_account_id";
  const payload = {
    [parentColumn]: input.accountRecordId,
    user_id: input.userId,
    platform: input.platform,
    access_token: input.accessToken,
    refresh_token: input.refreshToken ?? null,
    token_type: input.tokenType ?? null,
    scopes: input.scopes ?? [],
    expires_at: input.expiresAt ?? null,
    refresh_expires_at: input.refreshExpiresAt ?? null,
    updated_at: new Date().toISOString(),
  };
  const { error } = await supabaseAdmin
    .from("platform_account_credentials")
    .upsert(payload, { onConflict: parentColumn });
  if (!error) return true;
  if (input.platform === "facebook" || input.platform === "youtube") return false;
  throw safeCredentialError("Provider credential storage failed.");
}

export async function rotateProviderCredential(input: CredentialWrite): Promise<boolean> {
  const parentColumn = input.accountKind === "connected_account" ? "connected_account_id" : "platform_account_id";
  const { data, error } = await supabaseAdmin
    .from("platform_account_credentials")
    .update({
      access_token: input.accessToken,
      refresh_token: input.refreshToken ?? null,
      token_type: input.tokenType ?? null,
      scopes: input.scopes ?? [],
      expires_at: input.expiresAt ?? null,
      refresh_expires_at: input.refreshExpiresAt ?? null,
      updated_at: new Date().toISOString(),
    })
    .eq(parentColumn, input.accountRecordId)
    .eq("user_id", input.userId)
    .eq("platform", input.platform)
    .select("credential_id")
    .maybeSingle();
  if (!error && data) return true;
  if (input.platform === "facebook" || input.platform === "youtube") return false;
  return upsertProviderCredential(input);
}

export async function deleteProviderCredential(input: {
  userId: string;
  platform: ProviderPlatform;
  accountKind: AccountKind;
  accountRecordId: string;
}) {
  const parentColumn = input.accountKind === "connected_account" ? "connected_account_id" : "platform_account_id";
  const { error } = await supabaseAdmin
    .from("platform_account_credentials")
    .delete()
    .eq(parentColumn, input.accountRecordId)
    .eq("user_id", input.userId)
    .eq("platform", input.platform);
  if (error && input.platform !== "facebook" && input.platform !== "youtube") {
    throw safeCredentialError("Provider credential removal failed.");
  }
}
