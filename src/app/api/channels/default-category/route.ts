import { NextResponse } from 'next/server';
import { createAdminClient } from '@/lib/supabase/server';
import { verifyWhitelistedUser } from '@/lib/auth/whitelist';
import { loadWorkspaceDataForUser } from '@/lib/workspace/loader';
import {
  mapDefaultCategoryToGenre,
  type ChannelDefaultCategory,
} from '@/types/workspace';

const UPDATE_CHUNK_SIZE = 200;

/**
 * POST /api/channels/default-category
 * Tầng 1 (Channel Master Lock): Khóa danh mục mặc định (`AUTO` | `HH2D` | `2D` | `PHIM_AI`)
 * cho kênh trong bảng `channels`. Nếu khác `AUTO`, tự động đồng bộ toàn bộ video chưa khóa tay
 * của kênh đó sang đúng danh mục đã khóa mà không cho AI đoán lệch tập.
 */
export async function POST(request: Request) {
  const auth = await verifyWhitelistedUser();
  if (!auth.allowed || !auth.userId) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  }

  let body: {
    channelId?: string;
    defaultCategory?: ChannelDefaultCategory;
    applyToExisting?: boolean;
  };
  try {
    body = (await request.json()) as {
      channelId?: string;
      defaultCategory?: ChannelDefaultCategory;
      applyToExisting?: boolean;
    };
  } catch {
    return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 });
  }

  const channelId = body.channelId?.trim();
  const rawCategory = body.defaultCategory?.trim();
  const applyToExisting = body.applyToExisting !== false;

  if (!channelId || !rawCategory) {
    return NextResponse.json(
      { error: 'Thiếu channelId hoặc defaultCategory không hợp lệ.' },
      { status: 400 },
    );
  }

  const admin = createAdminClient();
  const mappedLegacy = mapDefaultCategoryToGenre(rawCategory);
  const lockedGenre =
    rawCategory === 'AUTO'
      ? null
      : (mappedLegacy ?? rawCategory);
  const warning: string | null = null;

  // 1. Lưu khóa danh mục riêng cho từng user trên `public.user_channels` (không ghi đè cấu hình của user khác)
  if (lockedGenre) {
    const { error: ucErr } = await admin
      .from('user_channels')
      .update({
        assigned_categories: [lockedGenre],
        genre_tag: lockedGenre,
        genre_tags: [lockedGenre],
      } as never)
      .eq('user_id', auth.userId)
      .eq('channel_id', channelId);

    if (ucErr) {
      await admin
        .from('user_channels')
        .update({ genre_tag: lockedGenre, genre_tags: [lockedGenre] })
        .eq('user_id', auth.userId)
        .eq('channel_id', channelId);
    }
  } else {
    // Chế độ AUTO: lấy danh sách thể loại hiện có của user để AI tự phân loại
    const { data: userCats } = await admin
      .from('user_categories')
      .select('name')
      .eq('user_id', auth.userId)
      .order('sort_order', { ascending: true });
    const allCatNames =
      userCats && userCats.length >= 2
        ? userCats.map((c) => c.name)
        : ['Phim AI', 'HH2D'];

    await admin
      .from('user_channels')
      .update({
        assigned_categories: allCatNames,
        genre_tags: allCatNames,
      } as never)
      .eq('user_id', auth.userId)
      .eq('channel_id', channelId);
  }

  // 3. Nếu đã khóa danh mục (khác AUTO) -> đồng bộ toàn bộ video chưa khóa tay của kênh (vượt giới hạn 1.000 dòng bằng .range())
  let updatedVideosCount = 0;
  if (lockedGenre && applyToExisting) {
    const targetIds: string[] = [];
    let from = 0;
    while (true) {
      const { data: rows, error } = await admin
        .from('videos')
        .select('video_id, is_manual_tag')
        .eq('channel_id', channelId)
        .eq('is_short', false)
        .range(from, from + 999);
      if (error || !rows || rows.length === 0) break;
      for (const r of rows) {
        if (!r.is_manual_tag) targetIds.push(r.video_id);
      }
      if (rows.length < 1000) break;
      from += 1000;
    }

    for (let i = 0; i < targetIds.length; i += UPDATE_CHUNK_SIZE) {
      const chunk = targetIds.slice(i, i + UPDATE_CHUNK_SIZE);
      const { error } = await admin
        .from('videos')
        .update({ detected_genre: lockedGenre })
        .in('video_id', chunk);
      if (!error) {
        updatedVideosCount += chunk.length;
      }
    }
  }

  const workspace = await loadWorkspaceDataForUser(auth.userId);

  return NextResponse.json({
    ok: true,
    channelId,
    defaultCategory: rawCategory,
    lockedGenre,
    updatedVideosCount,
    warning,
    channels: workspace.channels,
    videos: workspace.videos,
  });
}
