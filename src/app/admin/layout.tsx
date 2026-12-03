import Link from "next/link";
import { redirect } from "next/navigation";
import { ReactNode } from "react";
import supabaseAdmin from "@/lib/supabaseAdmin";
import { createSupabaseServerClient } from "@/lib/supabase/server";

/** Enforce administrator access before any admin page is rendered. */
export default async function AdminLayout({ children }: { children: ReactNode }) {
  const supabase = await createSupabaseServerClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect("/auth/login");

  const { data: profile } = await supabaseAdmin
    .from("user_profile")
    .select("is_admin")
    .eq("id", user.id)
    .maybeSingle();
  if (profile?.is_admin !== true) redirect("/dashboard");

  return (
    <div className="min-h-screen bg-zinc-950 text-zinc-100">
      <header className="border-b border-zinc-800 bg-zinc-900/50">
        <div className="mx-auto max-w-6xl px-4 sm:px-6 py-4 flex items-center justify-between">
          <div className="flex items-center gap-6">
            <Link href="/admin" className="text-sm font-semibold text-white hover:text-emerald-400 transition-colors">Admin</Link>
            <nav>
              <Link href="/admin/feature-requests" className="text-sm font-medium text-zinc-400 hover:text-zinc-200 transition-colors">Feature requests</Link>
            </nav>
          </div>
          <Link href="/dashboard" className="text-sm text-zinc-400 hover:text-zinc-200">Back to app</Link>
        </div>
      </header>
      <main className="mx-auto max-w-6xl px-4 sm:px-6 py-6">{children}</main>
    </div>
  );
}
