import { NextResponse } from 'next/server';
import { createAdminClient } from '@/lib/supabase/server';
import { requireAdmin } from '@/lib/auth/require-admin';
import { fetchFacebookOpenGraphMetadata } from '@/lib/facebook/metadata';
import { normalizeSeriesSlug } from '@/lib/series-parser';
import { sanitizePlainText } from '@/lib/security';
import {
  persistThumbnailToStorage,
  uploadThumbnailBufferToStorage,
} from '@/lib/supabase/storage';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const ALLOWED_IMAGE_MIME = new Set([
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/webp',
]);
const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;

/**
 * POST /api/videos/refresh-fb-thumbnail (Chỉ dành cho Admin)
 * - Chế độ 1 (JSON `{ seriesTitle }`): Quét lại `og:image` mới nhất từ URL gốc Facebook của bộ phim,
 *   lưu vĩnh viễn lên Supabase Storage (`thumbnails`) và cập nhật `thumbnail_url` cho toàn bộ các tập của bộ đó.
 * - Chế độ 2 (`multipart/form-data` gồm `file` + `seriesTitle`): Upload trực tiếp file ảnh (hoặc ảnh dán `Ctrl + V`)
 *   lên bucket `thumbnails` và cập nhật `thumbnail_url` cho toàn bộ các tập của bộ đó.
 * - Giữ nguyên 100% tên phim, số tập, thể loại và tên kênh.
 */
export async function POST(request: Request) {
  const adminGuard = await requireAdmin(request);
  if (!adminGuard.ok) {
    return adminGuard.response;
  }

  const contentType = request.headers.get('content-type') || '';
  const admin = createAdminClient();

  // CHẾ ĐỘ 2: Upload file ảnh trực tiếp từ máy hoặc dán clipboard (Ctrl + V)
  if (contentType.toLowerCase().includes('multipart/form-data')) {
    let formData: FormData;
    try {
      formData = await request.formData();
    } catch {
      return NextResponse.json(
        { error: 'Dữ liệu biểu mẫu tải ảnh không hợp lệ.' },
        { status: 400 },
      );
    }

    const rawSeriesTitle = String(formData.get('seriesTitle') ?? '').trim();
    const seriesTitle = sanitizePlainText(rawSeriesTitle, 200);
    const fileEntry = formData.get('file');

    if (!seriesTitle) {
      return NextResponse.json(
        { error: 'Thiếu tên bộ phim (seriesTitle).' },
        { status: 400 },
      );
    }
    if (!(fileEntry instanceof File)) {
      return NextResponse.json(
        { error: 'Vui lòng chọn hoặc dán một tệp ảnh hợp lệ (.jpg, .png, .webp).' },
        { status: 400 },
      );
    }

    const mime = (fileEntry.type || 'image/jpeg').toLowerCase();
    if (!ALLOWED_IMAGE_MIME.has(mime)) {
      return NextResponse.json(
        { error: 'Chỉ hỗ trợ ảnh định dạng .jpg, .png hoặc .webp.' },
        { status: 400 },
      );
    }
    if (fileEntry.size === 0 || fileEntry.size > MAX_UPLOAD_BYTES) {
      return NextResponse.json(
        { error: 'Dung lượng ảnh phải lớn hơn 0 và tối đa 5MB.' },
        { status: 400 },
      );
    }

    const slug = normalizeSeriesSlug(seriesTitle) || 'fb_series';
    const arrayBuf = await fileEntry.arrayBuffer();
    const publicUrl = await uploadThumbnailBufferToStorage({
      buffer: arrayBuf,
      contentType: mime,
      keyPrefix: slug,
      bustCache: true,
    });

    if (!publicUrl) {
      return NextResponse.json(
        {
          error:
            'Không thể tải ảnh lên Supabase Storage (kiểm tra SUPABASE_SERVICE_ROLE_KEY và quyền Storage).',
        },
        { status: 500 },
      );
    }

    const { data: updatedRows, error: updateErr } = await admin
      .from('videos')
      .update({ thumbnail_url: publicUrl })
      .eq('source_platform', 'facebook')
      .eq('series_name', seriesTitle)
      .select('video_id');

    if (updateErr) {
      return NextResponse.json(
        { error: `Lỗi cập nhật ảnh bìa xuống DB: ${updateErr.message}` },
        { status: 500 },
      );
    }

    return NextResponse.json({
      ok: true,
      seriesTitle,
      thumbnailUrl: publicUrl,
      updatedCount: updatedRows?.length ?? 0,
    });
  }

  // CHẾ ĐỘ 1: Khôi phục ảnh bìa từ Facebook OG (`{ seriesTitle }`)
  let body: { seriesTitle?: string };
  try {
    body = (await request.json()) as { seriesTitle?: string };
  } catch {
    return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 });
  }

  const seriesTitle = sanitizePlainText(body.seriesTitle, 200);
  if (!seriesTitle) {
    return NextResponse.json(
      { error: 'Thiếu tên bộ phim (seriesTitle).' },
      { status: 400 },
    );
  }

  // Lấy toàn bộ tập thuộc bộ phim này (ưu tiên tập đầu tiên để quét og:image)
  const { data: episodes, error: fetchErr } = await admin
    .from('videos')
    .select('video_id, external_url, series_name, playlist_position, episode_number')
    .eq('source_platform', 'facebook')
    .eq('series_name', seriesTitle)
    .order('playlist_position', { ascending: true })
    .limit(200);

  if (fetchErr) {
    return NextResponse.json(
      { error: `Không thể truy vấn DB: ${fetchErr.message}` },
      { status: 500 },
    );
  }

  const rows = (episodes ?? []) as Array<{
    video_id: string;
    external_url: string | null;
    series_name: string | null;
  }>;

  if (rows.length === 0) {
    return NextResponse.json(
      { error: `Không tìm thấy tập phim Facebook nào thuộc bộ "${seriesTitle}".` },
      { status: 404 },
    );
  }

  const candidateUrls = rows
    .map((r) => r.external_url?.trim())
    .filter((u): u is string => Boolean(u && /^https?:\/\//i.test(u)))
    .slice(0, 3);

  let freshOgImage: string | null = null;
  for (const url of candidateUrls) {
    const og = await fetchFacebookOpenGraphMetadata(url);
    if (og.ogImage) {
      freshOgImage = og.ogImage;
      break;
    }
  }

  if (!freshOgImage) {
    return NextResponse.json(
      {
        error:
          'Facebook không trả về thẻ og:image mới cho bộ phim này. Bạn có thể dùng nút "📤 Tải ảnh lên" hoặc dán ảnh (Ctrl + V).',
      },
      { status: 422 },
    );
  }

  const slug = normalizeSeriesSlug(seriesTitle) || rows[0].video_id;
  const permanentUrl = await persistThumbnailToStorage(freshOgImage, slug, {
    bustCache: true,
  });

  const targetIds = rows.map((r) => r.video_id);
  const { data: updatedRows, error: updateErr } = await admin
    .from('videos')
    .update({ thumbnail_url: permanentUrl })
    .in('video_id', targetIds)
    .select('video_id');

  if (updateErr) {
    return NextResponse.json(
      { error: `Lỗi cập nhật ảnh bìa mới: ${updateErr.message}` },
      { status: 500 },
    );
  }

  return NextResponse.json({
    ok: true,
    seriesTitle,
    thumbnailUrl: permanentUrl,
    updatedCount: updatedRows?.length ?? targetIds.length,
  });
}
