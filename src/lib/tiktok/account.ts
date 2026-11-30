import supabaseAdmin from "@/lib/supabaseAdmin";
import { getTikTokConfig } from "./config.ts";
import { refreshTikTokToken } from "./client.ts";
import { getProviderCredential, rotateProviderCredential } from "@/lib/provider-credentials";

export async function getTikTokCredential(userId: string, accountRecordId: string) {
  const { data: account } = await supabaseAdmin.from("platform_accounts")
    .select("id,user_id,platform_account_id,connection_status,granted_scopes,token_expires_at")
    .eq("id", accountRecordId).eq("user_id", userId).eq("platform", "tiktok").maybeSingle();
  if (!account || account.connection_status !== "connected") throw new Error("TikTok account must be reconnected.");
  const credential = await getProviderCredential({ userId, platform: "tiktok", destinationId: account.platform_account_id });
  if (!credential.accessToken || !credential.refreshToken) throw new Error("TikTok account must be reconnected.");
  const expires = credential.expiresAt ? new Date(credential.expiresAt).getTime() : 0;
  if (expires > Date.now() + 5 * 60_000) return { account, accessToken: credential.accessToken, scopes: credential.scopes || account.granted_scopes || [] };
  try {
    const config = getTikTokConfig();
    const tokens = await refreshTikTokToken(credential.refreshToken, config);
    const scopes = tokens.scope.split(",").map((item) => item.trim()).filter(Boolean);
    const expiresAt = new Date(Date.now() + tokens.expires_in * 1000).toISOString();
    await rotateProviderCredential({ userId, platform: "tiktok", accountKind: "platform_account", accountRecordId: account.id, accessToken: tokens.access_token, refreshToken: tokens.refresh_token, tokenType: tokens.token_type || "Bearer", scopes, expiresAt, refreshExpiresAt: new Date(Date.now() + tokens.refresh_expires_in * 1000).toISOString() });
    await supabaseAdmin.from("platform_accounts").update({ granted_scopes: scopes, token_expires_at: expiresAt, connection_status: "connected", last_validated_at: new Date().toISOString() }).eq("id", account.id).eq("user_id", userId);
    return { account, accessToken: tokens.access_token, scopes };
  } catch (error) {
    await supabaseAdmin.from("platform_accounts").update({ connection_status: "reconnect_required" }).eq("id", account.id).eq("user_id", userId);
    throw error;
  }
}
