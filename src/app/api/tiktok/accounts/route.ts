import { limitApi } from "@/lib/api-limits";
import { NextRequest, NextResponse } from "next/server";
import supabaseAdmin from "@/lib/supabaseAdmin";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { getTikTokCredential } from "@/lib/tiktok/account";
import { disconnectIsolatedProvider  } from "@/lib/provider-credentials";
import { getTikTokUser, TikTokProviderError } from "@/lib/tiktok/client";

async function user() { const client = await createSupabaseServerClient(); return (await client.auth.getUser()).data.user; }
export async function GET(request: NextRequest) {
  const owner = await user(); if (!owner) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { data, error } = await supabaseAdmin.from("platform_accounts").select("id,platform_account_id,display_name,username,profile_picture_url,connection_status,token_expires_at,connected_at,last_validated_at,granted_scopes,publishing_capabilities,provider_metadata,created_at").eq("user_id", owner.id).eq("platform", "tiktok").order("created_at", { ascending: false });
  if (error) return NextResponse.json({ error: "TikTok database migration is required." }, { status: 503 });
  if (request.nextUrl.searchParams.get("validate") === "1") {
    const limited = limitApi("tiktok-validation", owner.id, 6);
    if (limited) return limited;
    for (const account of data || []) {
      if (account.connection_status !== "connected") continue;
      let observedVersion: string | null | undefined;
      try {
        const credential = await getTikTokCredential(owner.id, account.id);
        observedVersion = credential.account.updated_at ?? null;
        const profile = (await getTikTokUser(credential.accessToken)).data.user;
        if (profile.open_id !== account.platform_account_id) continue;
        const metadata = {
          display_name: profile.display_name || account.display_name,
          profile_picture_url: profile.avatar_url || account.profile_picture_url,
          last_validated_at: new Date().toISOString(),
        };
        const update = supabaseAdmin.from("platform_accounts")
          .update({ ...metadata, updated_at: metadata.last_validated_at }).eq("id", account.id).eq("user_id", owner.id).eq("platform", "tiktok")
          .eq("connection_status", "connected");
        const { data: updated, error: updateError } = await (observedVersion === null
          ? update.is("updated_at", null) : update.eq("updated_at", observedVersion)).select("id").maybeSingle();
        if (!updateError && updated) Object.assign(account, metadata);
      } catch (error) {
        // Contention and transient provider errors don't invalidate a connection.
        if (error instanceof TikTokProviderError && error.reconnectRequired && observedVersion !== undefined) {
          const update = supabaseAdmin.from("platform_accounts").update({ connection_status: "reconnect_required", updated_at: new Date().toISOString() })
            .eq("id", account.id).eq("user_id", owner.id).eq("platform", "tiktok").eq("connection_status", "connected");
          await (observedVersion === null ? update.is("updated_at", null) : update.eq("updated_at", observedVersion));
        }
        const { data: latest } = await supabaseAdmin.from("platform_accounts").select("connection_status")
          .eq("id", account.id).eq("user_id", owner.id).eq("platform", "tiktok").maybeSingle();
        if (latest) account.connection_status = latest.connection_status;
      }
    }
  }
  return NextResponse.json({ accounts: data || [], sandbox: process.env.TIKTOK_SANDBOX !== "false" });
}
export async function DELETE(request: NextRequest) {
  const viewer = await user();
  if (!viewer) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const accountId = request.nextUrl.searchParams.get("accountId");
  if (!accountId || accountId.length > 128) return NextResponse.json({ error: "Choose an account." }, { status: 400 });
  try {
    const changed = await disconnectIsolatedProvider(viewer.id, "tiktok", accountId);
    return changed ? NextResponse.json({ disconnected: true }) : NextResponse.json({ error: "Account not found." }, { status: 404 });
  } catch {
    return NextResponse.json({ error: "Could not complete disconnect. Refresh the account and try again." }, { status: 409 });
  }
}
