import { NextResponse } from 'next/server';
import { createAdminClient } from '@/lib/supabase/server';
import { verifyWhitelistedUser } from '@/lib/auth/whitelist';
import { loadWorkspaceDataForUser } from '@/lib/workspace/loader';

export const dynamic = 'force-dynamic';
export const maxDuration = 30;

export interface FacebookOrganizeUpdateItem {
  videoId: string;
  title?: string;
  seriesName?: string | null;
  episodeNumber?: number | null;
  playlistPosition?: number | null;
  category?: string | null;
  thumbnailUrl?: string | null;
  mergeWithYoutube?: boolean;
  delete?: boolean;
}

/**
 * PATCH /api/videos/facebook-organize
 * Lưu hàng loạt thay đổi cho Kho Phim FB: đổi tên bộ, cập nhật số tập (`episode_number`),
 * thứ tự (`playlist_position`), thể loại (`detected_genre`), ảnh bìa (`thumbnail_url`),
 * công tắc nối sang YouTube (`merge_with_youtube`), chuyển video sang bộ khác hoặc xóa video.
 */
export async function PATCH(request: Request) {
  const auth = await verifyWhitelistedUser();
  if (!auth.allowed || !auth.userId) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  }

  let body: { updates?: FacebookOrganizeUpdateItem[] };
  try {
    body = (await request.json()) as { updates?: FacebookOrganizeUpdateItem[] };
  } catch {
    return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 });
  }

  const updates = Array.isArray(body.updates) ? body.updates : [];
  if (updates.length === 0) {
    return NextResponse.json(
      { error: 'Không có thay đổi nào để lưu.' },
      { status: 400 },
    );
  }

  const admin = createAdminClient();
  const droppedCols = new Set<string>();
  let warning: string | null = null;
  let updatedCount = 0;
  let deletedCount = 0;

  const targetIds = updates
    .map((u) => u.videoId?.trim())
    .filter((id): id is string => Boolean(id));

  // Xác minh chỉ cho phép chỉnh sửa video nguồn Facebook thuộc user hiện tại
  const { data: existingRows } = await admin
    .from('videos')
    .select('video_id, source_platform, imported_by_user_id')
    .in('video_id', targetIds);

  const allowedIds = new Set<string>();
  for (const row of existingRows ?? []) {
    const r = row as {
      video_id: string;
      source_platform?: string | null;
      imported_by_user_id?: string | null;
    };
    const isFb =
      r.source_platform === 'facebook' || r.video_id.startsWith('fb_');
    const isOwner =
      !r.imported_by_user_id || r.imported_by_user_id === auth.userId;
    if (isFb && isOwner) {
      allowedIds.add(r.video_id);
    }
  }

  const deleteIds = updates
    .filter((u) => u.delete === true && allowedIds.has(u.videoId))
    .map((u) => u.videoId);

  if (deleteIds.length > 0) {
    const delRes = await admin.from('videos').delete().in('video_id', deleteIds);
    if (!delRes.error) {
      deletedCount = deleteIds.length;
    }
  }

  const editItems = updates.filter(
    (u) => !u.delete && allowedIds.has(u.videoId),
  );

  for (const item of editItems) {
    const rawPayload: Record<string, unknown> = {};
    if (typeof item.title === 'string' && item.title.trim()) {
      rawPayload.title = item.title.trim();
    }
    if (item.seriesName !== undefined) {
      rawPayload.series_name = item.seriesName?.trim() || null;
    }
    if (item.episodeNumber !== undefined) {
      rawPayload.episode_number =
        typeof item.episodeNumber === 'number' &&
        Number.isFinite(item.episodeNumber) &&
        item.episodeNumber > 0
          ? Math.floor(item.episodeNumber)
          : null;
      rawPayload.video_type =
        rawPayload.episode_number !== null || rawPayload.series_name
          ? 'episode'
          : 'full_movie';
    }
    if (item.playlistPosition !== undefined) {
      rawPayload.playlist_position =
        typeof item.playlistPosition === 'number' &&
        Number.isFinite(item.playlistPosition)
          ? Math.floor(item.playlistPosition)
          : null;
    }
    if (item.category !== undefined) {
      rawPayload.detected_genre = item.category?.trim() || null;
      rawPayload.is_manual_tag = Boolean(item.category?.trim());
    }
    if (item.thumbnailUrl !== undefined) {
      rawPayload.thumbnail_url = item.thumbnailUrl?.trim() || null;
    }
    if (typeof item.mergeWithYoutube === 'boolean') {
      rawPayload.merge_with_youtube = item.mergeWithYoutube;
    }

    if (Object.keys(rawPayload).length === 0) continue;

    for (let attempt = 0; attempt < 5; attempt += 1) {
      const cleanPayload: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(rawPayload)) {
        if (!droppedCols.has(k)) cleanPayload[k] = v;
      }
      if (Object.keys(cleanPayload).length === 0) break;

      const res = await admin
        .from('videos')
        .update(cleanPayload as never)
        .eq('video_id', item.videoId);

      if (!res.error) {
        updatedCount += 1;
        break;
      }

      const colMatch =
        res.error.message.match(
          /column\s+(?:[a-zA-Z0-9_]+\.)?([a-zA-Z0-9_]+)\s+does\s+not\s+exist/i,
        ) ||
        res.error.message.match(
          /Could not find the\s+['"]([a-zA-Z0-9_]+)['"]\s+column/i,
        );

      if (colMatch?.[1] && !droppedCols.has(colMatch[1])) {
        droppedCols.add(colMatch[1]);
        warning = `Một số cột mở rộng (${colMatch[1]}) chưa tồn tại trên Supabase. Hãy chạy lệnh SQL ALTER TABLE videos để lưu đầy đủ.`;
        continue;
      }
      break;
    }
  }

  const workspace = await loadWorkspaceDataForUser(auth.userId);

  return NextResponse.json({
    ok: true,
    updatedCount,
    deletedCount,
    warning,
    channels: workspace.channels,
    videos: workspace.videos,
  });
}
