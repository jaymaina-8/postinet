import { NextRequest, NextResponse } from 'next/server';
import supabaseAdmin from '@/lib/supabaseAdmin';
import { createSupabaseServerClient } from '@/lib/supabase/server';

// GET: Fetch posts for the user
export async function GET(req: NextRequest) {
  try {
    const supabase = await createSupabaseServerClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const { searchParams } = new URL(req.url);
    const requestedStatus = searchParams.get('status');
    const status = requestedStatus === 'posted' ? 'published' : requestedStatus;

    let query = supabaseAdmin
      .from('posts')
      .select('*')
      .eq('user_id', user.id)
      .order('created_at', { ascending: false });

    if (status) {
      if (!['draft', 'scheduled', 'publishing', 'uploading', 'published', 'failed', 'cancelled'].includes(status)) {
        return NextResponse.json({ error: 'Unknown post status.' }, { status: 400 });
      }
      query = query.eq('status', status);
    }

    const { data: posts, error } = await query;

    if (error) {
      throw error;
    }

    return NextResponse.json({ posts: posts ?? [] });
  } catch (error: any) {
    console.error('Error fetching posts:');
    return NextResponse.json(
      { error: 'Failed to fetch posts' },
      { status: 500 }
    );
  }
}

