import { NextRequest, NextResponse } from "next/server";
import supabaseAdmin from "@/lib/supabaseAdmin";
import { getFacebookPages } from "@/lib/facebook/oauth";
import { openPendingFacebookAuthorization } from "@/lib/oauth/flow";
import { PLATFORMS } from "@/lib/platforms";
import { createSupabaseServerClient } from "@/lib/supabase/server";

class PendingFacebookError extends Error {
  readonly status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

async function getPending(request: NextRequest) {
  const supabase = await createSupabaseServerClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) throw new PendingFacebookError("Sign in again before connecting Facebook.", 401);
  const value = request.cookies.get("postinet_fb_pending")?.value;
  let pending;
  try {
    if (!value) throw new Error();
    pending = openPendingFacebookAuthorization(value);
  } catch {
    throw new PendingFacebookError("Facebook Page selection expired. Please reconnect.", 400);
  }
  if (pending.userId !== user.id) throw new PendingFacebookError("Facebook authorization belongs to another account.", 401);
  return { user, pending };
}

export async function GET(request: NextRequest) {
  try {
    const { pending } = await getPending(request);
    const pages = await getFacebookPages(pending.userAccessToken);
    const { data: existing } = await supabaseAdmin
      .from("connected_accounts")
      .select("facebook_page_id")
      .eq("user_id", pending.userId)
      .eq("platform", PLATFORMS.FACEBOOK);
    const connected = new Set((existing || []).map((item) => item.facebook_page_id));
    return NextResponse.json({
      pages: pages.map((page) => ({
        id: page.id,
        name: page.name,
        category: page.category || null,
        pictureUrl: page.picture?.data?.url || null,
        connected: connected.has(page.id),
      })),
    });
  } catch (error) {
    const message = error instanceof PendingFacebookError ? error.message : "Could not load Facebook Pages. Try reconnecting.";
    return NextResponse.json({ error: message }, { status: error instanceof PendingFacebookError ? error.status : 502 });
  }
}

export async function POST(request: NextRequest) {
  try {
    const { pending } = await getPending(request);
    const body = await request.json();
    const requestedIds = Array.isArray(body.pageIds)
      ? [...new Set(body.pageIds.filter((id: unknown): id is string => typeof id === "string" && id.length > 0))]
      : [];
    if (!requestedIds.length) return NextResponse.json({ error: "Select at least one Facebook Page." }, { status: 400 });

    const pages = await getFacebookPages(pending.userAccessToken);
    const selectedPages = pages.filter((page) => requestedIds.includes(page.id));
    if (selectedPages.length !== requestedIds.length || selectedPages.some((page) => !page.access_token)) {
      return NextResponse.json({ error: "One or more selected Pages are no longer authorized." }, { status: 400 });
    }

    for (const page of selectedPages) {
      const { data: existing } = await supabaseAdmin
        .from("connected_accounts")
        .select("id")
        .eq("user_id", pending.userId)
        .eq("platform", PLATFORMS.FACEBOOK)
        .eq("facebook_page_id", page.id)
        .maybeSingle();
      const payload = {
        user_id: pending.userId,
        platform: PLATFORMS.FACEBOOK,
        access_token: pending.userAccessToken,
        refresh_token: null,
        expires_at: pending.expiresAt,
        platform_username: pending.platformUsername,
        facebook_page_id: page.id,
        facebook_page_name: page.name,
        facebook_page_access_token: page.access_token,
        updated_at: new Date().toISOString(),
      };
      const result = existing
        ? await supabaseAdmin.from("connected_accounts").update(payload).eq("id", existing.id)
            .eq("user_id", pending.userId).eq("platform", PLATFORMS.FACEBOOK).eq("facebook_page_id", page.id)
        : await supabaseAdmin.from("connected_accounts").insert(payload);
      if (result.error) {
        if (result.error.message.includes("connected_accounts_user_platform_idx")) {
          return NextResponse.json({
            error: "Facebook multi-Page database migration is required before another Page can be connected.",
            code: "FACEBOOK_MULTI_PAGE_MIGRATION_REQUIRED",
          }, { status: 409 });
        }
        throw result.error;
      }
    }

    const response = NextResponse.json({ success: true, connected: selectedPages.length });
    response.cookies.set("postinet_fb_pending", "", { path: "/api/facebook", maxAge: 0 });
    return response;
  } catch (error) {
    const message = error instanceof PendingFacebookError ? error.message : "Could not connect the selected Facebook Pages. Try again.";
    return NextResponse.json({ error: message }, { status: error instanceof PendingFacebookError ? error.status : 500 });
  }
}
