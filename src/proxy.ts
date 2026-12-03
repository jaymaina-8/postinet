import { createServerClient } from "@supabase/ssr";
import { NextRequest, NextResponse } from "next/server";
import { isCrossOriginApi } from "./lib/api-limits.ts";

export async function proxy(request: NextRequest) {
  if (request.nextUrl.pathname.startsWith("/api/")) {
    const mutates = !["GET", "HEAD", "OPTIONS"].includes(request.method);
    const sensitiveRead = /\/(?:auth-url|creator-info)$/.test(request.nextUrl.pathname) ||
      request.nextUrl.searchParams.get("validate") === "1";
    if ((mutates || sensitiveRead) && isCrossOriginApi(request)) {
      return NextResponse.json({ error: "Cross-origin request denied." }, { status: 403 });
    }
    if (mutates && request.nextUrl.pathname !== "/api/upload" &&
        Number(request.headers.get("content-length")) > 128 * 1024) {
      return NextResponse.json({ error: "Request is too large." }, { status: 413 });
    }
    return NextResponse.next();
  }
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  let response = NextResponse.next({ request });
  const login = () => {
    const destination = new URL("/auth/login", request.url);
    destination.searchParams.set("next", request.nextUrl.pathname + request.nextUrl.search);
    const redirect = NextResponse.redirect(destination);
    for (const cookie of response.cookies.getAll()) redirect.cookies.set(cookie);
    redirect.headers.set("Cache-Control", "private, no-store");
    return redirect;
  };
  if (!url || !key) return login();

  try {
    const supabase = createServerClient(url, key, {
      cookies: {
        getAll: () => request.cookies.getAll(),
        setAll: (updates) => {
          for (const { name, value } of updates) request.cookies.set(name, value);
          response = NextResponse.next({ request });
          for (const { name, value, options } of updates) response.cookies.set(name, value, options);
        },
      },
    });
    const { data: { user }, error } = await supabase.auth.getUser();
    if (error || !user) return login();
    response.headers.set("Cache-Control", "private, no-store");
    return response;
  } catch {
    return login();
  }
}

export const config = { matcher: ["/dashboard/:path*", "/admin/:path*", "/onboarding/:path*", "/api/:path*"] };
