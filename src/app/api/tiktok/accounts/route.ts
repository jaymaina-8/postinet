import { NextRequest, NextResponse } from "next/server";
import supabaseAdmin from "@/lib/supabaseAdmin";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { getTikTokCredential } from "@/lib/tiktok/account";
import { deleteProviderCredential } from "@/lib/provider-credentials";
import { getTikTokUser } from "@/lib/tiktok/client";

async function user() { const client = await createSupabaseServerClient(); return (await client.auth.getUser()).data.user; }
export async function GET(request: NextRequest) {
  const owner = await user(); if (!owner) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { data, error } = await supabaseAdmin.from("platform_accounts").select("id,platform_account_id,display_name,username,profile_picture_url,connection_status,token_expires_at,connected_at,last_validated_at,granted_scopes,publishing_capabilities,provider_metadata,created_at").eq("user_id", owner.id).eq("platform", "tiktok").order("created_at", { ascending: false });
  if (error) return NextResponse.json({ error: "TikTok database migration is required." }, { status: 503 });
  if (request.nextUrl.searchParams.get("validate") === "1") for (const account of data || []) try { const credential = await getTikTokCredential(owner.id, account.id); const profile = (await getTikTokUser(credential.accessToken)).data.user; if (profile.open_id !== account.platform_account_id) throw new Error("Account mismatch"); account.connection_status = "connected"; account.display_name = profile.display_name || account.display_name; account.profile_picture_url = profile.avatar_url || account.profile_picture_url; account.last_validated_at = new Date().toISOString(); await supabaseAdmin.from("platform_accounts").update({ connection_status: "connected", display_name: account.display_name, profile_picture_url: account.profile_picture_url, last_validated_at: account.last_validated_at }).eq("id", account.id).eq("user_id", owner.id); } catch { account.connection_status = "reconnect_required"; }
  return NextResponse.json({ accounts: data || [], sandbox: process.env.TIKTOK_SANDBOX !== "false" });
}
export async function DELETE(request: NextRequest) {
  const owner = await user(); if (!owner) return NextResponse.json({ error: "Unauthorized" }, { status: 401 }); const id = request.nextUrl.searchParams.get("accountId"); if (!id) return NextResponse.json({ error: "accountId is required" }, { status: 400 });
  const { data: account } = await supabaseAdmin.from("platform_accounts").select("id").eq("id", id).eq("user_id", owner.id).eq("platform", "tiktok").maybeSingle(); if (!account) return NextResponse.json({ error: "Account not found" }, { status: 404 });
  await deleteProviderCredential({ userId: owner.id, platform: "tiktok", accountKind: "platform_account", accountRecordId: id });
  await supabaseAdmin.from("platform_accounts").update({ connection_status: "disconnected", disconnected_at: new Date().toISOString(), token_expires_at: null, granted_scopes: [], publishing_capabilities: {} }).eq("id", id).eq("user_id", owner.id);
  return NextResponse.json({ disconnected: true });
}
