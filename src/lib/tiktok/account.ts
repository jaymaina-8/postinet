import supabaseAdmin from "@/lib/supabaseAdmin";
import { getTikTokConfig } from "./config.ts";
import { refreshTikTokToken } from "./client.ts";

export async function getTikTokCredential(userId: string, accountRecordId: string) {
  const { data: account } = await supabaseAdmin.from("platform_accounts")
    .select("id,user_id,platform_account_id,connection_status,granted_scopes,token_expires_at")
    .eq("id", accountRecordId).eq("user_id", userId).eq("platform", "tiktok").maybeSingle();
  if (!account || account.connection_status !== "connected") throw new Error("TikTok account must be reconnected.");
  const { data: credential } = await supabaseAdmin.from("platform_account_credentials")
    .select("access_token,refresh_token,expires_at,scopes")
    .eq("platform_account_id", account.id).eq("user_id", userId).eq("platform", "tiktok").maybeSingle();
  if (!credential?.access_token || !credential.refresh_token) throw new Error("TikTok account must be reconnected.");
  const expires = credential.expires_at ? new Date(credential.expires_at).getTime() : 0;
  if (expires > Date.now() + 5 * 60_000) return { account, accessToken: credential.access_token, scopes: credential.scopes || account.granted_scopes || [] };
  try {
    const config = getTikTokConfig();
    const tokens = await refreshTikTokToken(credential.refresh_token, config);
    const scopes = tokens.scope.split(",").map((item) => item.trim()).filter(Boolean);
    const expiresAt = new Date(Date.now() + tokens.expires_in * 1000).toISOString();
    await supabaseAdmin.from("platform_account_credentials").update({ access_token: tokens.access_token, refresh_token: tokens.refresh_token, scopes, expires_at: expiresAt, updated_at: new Date().toISOString() }).eq("platform_account_id", account.id).eq("user_id", userId);
    await supabaseAdmin.from("platform_accounts").update({ granted_scopes: scopes, token_expires_at: expiresAt, connection_status: "connected", last_validated_at: new Date().toISOString() }).eq("id", account.id).eq("user_id", userId);
    return { account, accessToken: tokens.access_token, scopes };
  } catch (error) {
    await supabaseAdmin.from("platform_accounts").update({ connection_status: "reconnect_required" }).eq("id", account.id).eq("user_id", userId);
    throw error;
  }
}
