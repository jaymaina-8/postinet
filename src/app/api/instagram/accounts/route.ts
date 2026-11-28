import { NextRequest, NextResponse } from "next/server";
import supabaseAdmin from "@/lib/supabaseAdmin";
import { instagramGraphRequest, InstagramProviderError } from "@/lib/instagram/client";
import { createSupabaseServerClient } from "@/lib/supabase/server";

async function getUser() {
  const supabase = await createSupabaseServerClient();
  const { data: { user } } = await supabase.auth.getUser();
  return user;
}

export async function GET(request: NextRequest) {
  const user = await getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { data, error } = await supabaseAdmin
    .from("platform_accounts")
    .select("id,platform_account_id,display_name,username,profile_picture_url,connection_status,token_type,token_expires_at,connected_at,last_validated_at,created_at")
    .eq("user_id", user.id)
    .eq("platform", "instagram")
    .order("created_at", { ascending: false });
  if (error) return NextResponse.json({ error: "Instagram database migration is required." }, { status: 503 });

  if (request.nextUrl.searchParams.get("validate") === "1") {
    for (const account of data || []) {
      const { data: credential } = await supabaseAdmin
        .from("platform_account_credentials")
        .select("access_token")
        .eq("platform_account_id", account.id)
        .eq("user_id", user.id)
        .maybeSingle();
      if (!credential?.access_token) continue;
      try {
        await instagramGraphRequest(`/${account.platform_account_id}`, credential.access_token, {
          params: { fields: "id,username" },
        });
        account.connection_status = "connected";
        account.last_validated_at = new Date().toISOString();
        await supabaseAdmin.from("platform_accounts").update({
          connection_status: account.connection_status,
          last_validated_at: account.last_validated_at,
        }).eq("id", account.id).eq("user_id", user.id);
      } catch (caught) {
        if (caught instanceof InstagramProviderError && caught.code === 190) {
          account.connection_status = "reconnect_required";
          await supabaseAdmin.from("platform_accounts").update({
            connection_status: account.connection_status,
          }).eq("id", account.id).eq("user_id", user.id);
        }
      }
    }
  }

  return NextResponse.json({ accounts: data || [] });
}

export async function DELETE(request: NextRequest) {
  const user = await getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const accountId = request.nextUrl.searchParams.get("accountId");
  if (!accountId) return NextResponse.json({ error: "accountId is required" }, { status: 400 });

  const { data: account } = await supabaseAdmin
    .from("platform_accounts")
    .select("id")
    .eq("id", accountId)
    .eq("user_id", user.id)
    .eq("platform", "instagram")
    .maybeSingle();
  if (!account) return NextResponse.json({ error: "Account not found" }, { status: 404 });

  await supabaseAdmin.from("platform_account_credentials").delete()
    .eq("platform_account_id", account.id).eq("user_id", user.id);
  const { error } = await supabaseAdmin.from("platform_accounts").update({
    connection_status: "disconnected",
    disconnected_at: new Date().toISOString(),
    token_type: null,
    token_expires_at: null,
  }).eq("id", account.id).eq("user_id", user.id);
  if (error) return NextResponse.json({ error: "Disconnect failed" }, { status: 500 });
  return NextResponse.json({ disconnected: true });
}

