import { limitApi } from "@/lib/api-limits";
import { NextRequest, NextResponse } from "next/server";
import supabaseAdmin from "@/lib/supabaseAdmin";
import { instagramGraphRequest, InstagramProviderError } from "@/lib/instagram/client";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { disconnectIsolatedProvider, getProviderCredential  } from "@/lib/provider-credentials";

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
    .select("id,platform_account_id,display_name,username,profile_picture_url,connection_status,token_type,token_expires_at,connected_at,last_validated_at,created_at,updated_at")
    .eq("user_id", user.id)
    .eq("platform", "instagram")
    .order("created_at", { ascending: false });
  if (error) return NextResponse.json({ error: "Instagram database migration is required." }, { status: 503 });

  if (request.nextUrl.searchParams.get("validate") === "1") {
    const limited = limitApi("instagram-validation", user.id, 6);
    if (limited) return limited;
    for (const account of data || []) {
      const updateAccount = (values: Record<string, unknown>) => {
        const update = supabaseAdmin.from("platform_accounts").update(values)
          .eq("id", account.id).eq("user_id", user.id).eq("platform", "instagram").eq("connection_status", "connected");
        return account.updated_at == null ? update.is("updated_at", null) : update.eq("updated_at", account.updated_at);
      };
      let credential;
      try {
        credential = await getProviderCredential({ userId: user.id, platform: "instagram", destinationId: account.platform_account_id });
      } catch {
        continue;
      }
      try {
        await instagramGraphRequest(`/${account.platform_account_id}`, credential.accessToken, {
          params: { fields: "id,username" },
        });
        const checkedAt = new Date().toISOString();
        const { data: updated } = await updateAccount({ last_validated_at: checkedAt }).select("id").maybeSingle();
        if (updated) account.last_validated_at = checkedAt;
      } catch (caught) {
        if (caught instanceof InstagramProviderError && caught.code === 190) {
          const { data: updated } = await updateAccount({ connection_status: "reconnect_required" }).select("id").maybeSingle();
          if (updated) account.connection_status = "reconnect_required";
        }
      }
    }
  }

  return NextResponse.json({ accounts: (data || []).map(({ updated_at: _version, ...account }) => account) });
}

export async function DELETE(request: NextRequest) {
  const viewer = await getUser();
  if (!viewer) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const accountId = request.nextUrl.searchParams.get("accountId");
  if (!accountId || accountId.length > 128) return NextResponse.json({ error: "Choose an account." }, { status: 400 });
  try {
    const changed = await disconnectIsolatedProvider(viewer.id, "instagram", accountId);
    return changed ? NextResponse.json({ disconnected: true }) : NextResponse.json({ error: "Account not found." }, { status: 404 });
  } catch {
    return NextResponse.json({ error: "Could not complete disconnect. Refresh the account and try again." }, { status: 409 });
  }
}

