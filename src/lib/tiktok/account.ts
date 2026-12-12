import supabaseAdmin from "@/lib/supabaseAdmin";
import { getTikTokConfig } from "./config.ts";
import { refreshTikTokToken, TikTokProviderError } from "./client.ts";
import { tiktokSignal } from "./deadline.ts";
import { claimTikTokCredentialRefresh, getProviderCredential, rotateProviderCredential } from "@/lib/provider-credentials";

export async function getTikTokCredential(userId: string, accountRecordId: string, parent?: AbortSignal) {
  const signal = parent ? tiktokSignal(25_000, parent) : undefined;
  const lookup = supabaseAdmin.from("platform_accounts")
    .select("id,user_id,platform_account_id,connection_status,granted_scopes,token_expires_at,updated_at")
    .eq("id", accountRecordId).eq("user_id", userId).eq("platform", "tiktok");
  const { data: account } = await (signal ? lookup.abortSignal(signal) : lookup).maybeSingle();
  if (!account || account.connection_status !== "connected") throw new Error("TikTok account must be reconnected.");
  const credential = await getProviderCredential({ userId, platform: "tiktok", destinationId: account.platform_account_id, signal });
  if (credential.accountRecordId !== account.id) throw new Error("TikTok connection changed. Try again.");
  if (!credential.accessToken || !credential.refreshToken) throw new Error("TikTok account must be reconnected.");
  const expires = credential.expiresAt ? new Date(credential.expiresAt).getTime() : 0;
  if (expires > Date.now() + 5 * 60_000) return { account, accessToken: credential.accessToken, scopes: credential.scopes || account.granted_scopes || [] };
  const config = getTikTokConfig();
  const expectedUpdatedAt = await claimTikTokCredentialRefresh(userId, credential, signal);
  const updateAccount = (values: Record<string, unknown>) => {
    const update = supabaseAdmin.from("platform_accounts").update(values)
      .eq("id", account.id).eq("user_id", userId).eq("platform", "tiktok").eq("connection_status", "connected");
    const guarded = account.updated_at == null ? update.is("updated_at", null) : update.eq("updated_at", account.updated_at);
    return signal ? guarded.abortSignal(signal) : guarded;
  };
  try {
    const tokens = await refreshTikTokToken(credential.refreshToken, config, signal);
    if (tokens.open_id !== account.platform_account_id) throw new Error("TikTok account identity changed. Reconnect the account.");
    const scopes = tokens.scope.split(",").map((item) => item.trim()).filter(Boolean);
    const expiresAt = new Date(Date.now() + tokens.expires_in * 1000).toISOString();
    await rotateProviderCredential({ userId, platform: "tiktok", accountKind: "platform_account", accountRecordId: account.id, accessToken: tokens.access_token, refreshToken: tokens.refresh_token, tokenType: tokens.token_type || "Bearer", scopes, expiresAt, expectedUpdatedAt }, signal);
    const validatedAt = new Date().toISOString();
    const { data, error } = await updateAccount({ granted_scopes: scopes, token_expires_at: expiresAt, last_validated_at: validatedAt, updated_at: validatedAt })
      .select("updated_at").maybeSingle();
    if (error || !data) throw new Error("TikTok connection changed during refresh. Try again.");
    return { account: { ...account, updated_at: data.updated_at }, accessToken: tokens.access_token, scopes };
  } catch (error) {
    if (error instanceof TikTokProviderError && error.reconnectRequired) {
      if (Date.now() - Date.parse(expectedUpdatedAt) < 30_000) {
        await updateAccount({ connection_status: "reconnect_required", updated_at: new Date().toISOString() });
      }
      throw new Error("TikTok authorization expired or was revoked. Reconnect the account.");
    }
    throw new Error("TikTok could not refresh this connection. Try again shortly.");
  }
}
