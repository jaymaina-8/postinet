import { NextResponse } from 'next/server';
import { createSupabaseServerClient } from '@/lib/supabase/server';

/**
 * GET: Debug endpoint to check Facebook OAuth configuration
 * This helps diagnose configuration issues
 */
export async function GET() {
  try {
    const supabase = await createSupabaseServerClient();
    const { data: { user }, error } = await supabase.auth.getUser();
    if (error || !user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    const config = {
      hasAppId: !!process.env.FACEBOOK_APP_ID,
      hasAppSecret: !!process.env.FACEBOOK_APP_SECRET,
    };

    return NextResponse.json({
      status: 'ok',
      config,
      message: 'Facebook OAuth configuration check',
    });
  } catch {
    return NextResponse.json({ error: 'Facebook configuration check failed' }, { status: 500 });
  }
}
