import { NextRequest, NextResponse } from 'next/server';
import supabaseAdmin from '@/lib/supabaseAdmin';
import { createSupabaseServerClient } from '@/lib/supabase/server';
import { maxThumbnailSize, validateThumbnail } from '@/lib/youtube/upload';

// Next.js App Router configuration for larger file uploads
// This increases the body size limit from the default 1MB to 10GB
export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
// Vercel Hobby plan requires maxDuration to be between 1 and 300 seconds.
// Keep this aligned with `vercel.json` function settings.
export const maxDuration = 300;

export async function POST(req: NextRequest) {
  try {
    // Authenticate user
    const supabase = await createSupabaseServerClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const formData = await req.formData();
    const file = formData.get('file') as File;

    if (!file) {
      return NextResponse.json({ error: 'No file provided' }, { status: 400 });
    }

    // Validate file size (max 10GB)
    const thumbnail = formData.get('purpose') === 'youtube-thumbnail';
    const maxSize = thumbnail ? maxThumbnailSize : 10 * 1024 * 1024 * 1024;
    if (file.size > maxSize) {
      return NextResponse.json(
        { error: thumbnail ? 'Thumbnail exceeds 2 MB.' : 'File size exceeds 10GB limit' },
        { status: 400 }
      );
    }

    const contentType = file.type || 'application/octet-stream';

    // Generate unique filename
    const fileExt = thumbnail ? (contentType === 'image/png' ? 'png' : 'jpg') : file.name.includes('.') ? file.name.split('.').pop() : 'bin';
    const fileName = `${user.id}/${Date.now()}-${Math.random()
      .toString(36)
      .substring(7)}.${fileExt}`;

    // Convert File to ArrayBuffer
    const arrayBuffer = await file.arrayBuffer();
    const buffer = Buffer.from(arrayBuffer);
    if (thumbnail) {
      try {
        await validateThumbnail(buffer, contentType);
      } catch (error) {
        return NextResponse.json({ error: (error as Error).message }, { status: 400 });
      }
    }

    // Upload to Supabase Storage
    const { data: uploadData, error: uploadError } = await supabaseAdmin.storage
      .from('content')
      .upload(fileName, buffer, {
        contentType,
        upsert: false,
      });

    if (uploadError) {
      console.error('Upload error:', uploadError);
      return NextResponse.json(
        { error: 'Failed to upload file', details: uploadError.message },
        { status: 500 }
      );
    }

    // Get public URL
    const { data: urlData } = supabaseAdmin.storage
      .from('content')
      .getPublicUrl(fileName);

    return NextResponse.json({
      success: true,
      url: urlData.publicUrl,
      path: fileName,
      type: contentType,
      size: file.size,
    });
  } catch (error: any) {
    console.error('Upload error:', error);
    return NextResponse.json(
      { error: error.message || 'Failed to upload file' },
      { status: 500 }
    );
  }
}

