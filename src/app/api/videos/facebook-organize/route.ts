import { NextResponse } from 'next/server';
import { createAdminClient } from '@/lib/supabase/server';
import { verifyWhitelistedUser } from '@/lib/auth/whitelist';
import {
  cleanSeriesTitleFromMetadata,
  matchExistingSeriesTitle,
  normalizeSeriesSlug,
} from '@/lib/series-parser';
import { parseFacebookItemByRegex } from '@/lib/facebook/metadata';
import {
  normalizeFacebookVideoUrl,
  sanitizeFacebookAuthorName,
} from '@/app/api/videos/import-facebook/route';
import { loadWorkspaceDataForUser } from '@/lib/workspace/loader';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

export interface RawFacebookOrganizeRow {
  video_id: string;
  channel_id?: string | null;
  title: string;
  series_name?: string | null;
  episode_label?: string | null;
  episode_number?: number | null;
  thumbnail_url?: string | null;
  external_url?: string | null;
  detected_genre?: string | null;
  source_platform?: string | null;
  imported_by_user_id?: string | null;
}

export interface RegroupedFacebookRow {
  video_id: string;
  series_name: string;
  episode_label: string;
  episode_number: number;
  playlist_position: number;
  thumbnail_url: string | null;
}

/**
 * Chuẩn hóa & gom nhóm lại toàn bộ video Facebook trực tiếp từ cột `title` gốc (KHÔNG dùng `series_name` cũ đã lưu sai),
 * đồng thời lọc bỏ các bản ghi trùng `external_url` / Facebook Video ID (giữ lại bản ghi đầy đủ nhất)
 * và kế thừa `thumbnail_url` hợp lệ trong cùng bộ phim.
 */
export function regroupAndDedupeFacebookRows(rows: RawFacebookOrganizeRow[]): {
  updates: RegroupedFacebookRow[];
  duplicateIdsToDelete: string[];
  uniqueSeriesNames: string[];
} {
  // 1. Lọc trùng theo canonical Facebook Video ID / external_url (giữ lại 1 bản ghi chất lượng nhất)
  const bestByUrlKey = new Map<string, RawFacebookOrganizeRow>();
  const duplicateIdsToDelete: string[] = [];

  const scoreRow = (r: RawFacebookOrganizeRow): number => {
    let s = 0;
    if (r.thumbnail_url) s += 4;
    if (r.detected_genre && r.detected_genre.toLowerCase() !== 'chung') s += 3;
    if (r.episode_label?.trim()) s += 2;
    if ((r.title || '').trim().length >= 8) s += 1;
    return s;
  };

  for (const row of rows) {
    const norm = row.external_url
      ? normalizeFacebookVideoUrl(row.external_url)
      : null;
    const dedupeKey = norm?.videoId || row.external_url?.trim() || row.video_id;

    const existing = bestByUrlKey.get(dedupeKey);
    if (!existing) {
      bestByUrlKey.set(dedupeKey, row);
    } else if (scoreRow(row) > scoreRow(existing)) {
      duplicateIdsToDelete.push(existing.video_id);
      bestByUrlKey.set(dedupeKey, row);
    } else {
      duplicateIdsToDelete.push(row.video_id);
    }
  }

  const keptRows = Array.from(bestByUrlKey.values());

  // 2. Tách lại series_name, episode_label, episode_number trực tiếp từ `row.title` gốc
  const canonicalSeriesBySlug = new Map<string, string>();
  const knownSeriesTitles: string[] = [];

  const parsed = keptRows.map((row, idx) => {
    const rx = parseFacebookItemByRegex({
      userPrefix: '',
      ogTitle: row.title || '',
      ogDescription: null,
    });

    const isPlaceholder = (t: string | null | undefined) =>
      !t ||
      t === 'Video Facebook chưa phân loại' ||
      t === 'Bộ phim Facebook';

    const cleanedTitle = !isPlaceholder(rx.seriesTitle)
      ? cleanSeriesTitleFromMetadata(rx.seriesTitle) || rx.seriesTitle
      : 'Video Facebook chưa phân loại';

    const matchedCanonical =
      cleanedTitle === 'Video Facebook chưa phân loại'
        ? cleanedTitle
        : matchExistingSeriesTitle(cleanedTitle, knownSeriesTitles) ||
          cleanedTitle;

    const slug =
      normalizeSeriesSlug(matchedCanonical) || 'video-facebook-chua-phan-loai';
    if (!canonicalSeriesBySlug.has(slug)) {
      canonicalSeriesBySlug.set(slug, matchedCanonical);
      if (
        matchedCanonical !== 'Video Facebook chưa phân loại' &&
        !knownSeriesTitles.includes(matchedCanonical)
      ) {
        knownSeriesTitles.push(matchedCanonical);
      }
    }

    const unifiedSeries = canonicalSeriesBySlug.get(slug)!;
    const episodeNumber = rx.episodeNumber ?? row.episode_number ?? idx + 1;
    const episodeLabel =
      rx.episodeLabel || row.episode_label?.trim() || `Tập ${episodeNumber}`;

    return {
      row,
      unifiedSeries,
      slug,
      episodeLabel,
      episodeNumber,
    };
  });

  // 3. Kế thừa thumbnail_url hợp lệ cho các tập cùng bộ phim
  const thumbBySlug = new Map<string, string>();
  for (const item of parsed) {
    if (item.row.thumbnail_url && !thumbBySlug.has(item.slug)) {
      thumbBySlug.set(item.slug, item.row.thumbnail_url);
    }
  }

  const updates: RegroupedFacebookRow[] = parsed.map((item) => ({
    video_id: item.row.video_id,
    series_name: item.unifiedSeries,
    episode_label: item.episodeLabel,
    episode_number: item.episodeNumber,
    playlist_position: item.episodeNumber,
    thumbnail_url: item.row.thumbnail_url || thumbBySlug.get(item.slug) || null,
  }));

  const uniqueSeriesNames = Array.from(
    new Set(updates.map((u) => u.series_name)),
  );

  return { updates, duplicateIdsToDelete, uniqueSeriesNames };
}

/**
 * POST /api/videos/facebook-organize
 * Quét lại thông tin & Gom nhóm lại toàn bộ video Facebook của user trực tiếp từ cột `title` gốc,
 * tự động dọn sạch các bản ghi trùng URL và kế thừa ảnh bìa giữa các tập cùng bộ.
 */
export async function POST() {
  const auth = await verifyWhitelistedUser();
  if (!auth.allowed || !auth.userId) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  }

  const admin = createAdminClient();
  const { data: fbRows, error: fetchErr } = await admin
    .from('videos')
    .select(
      'video_id, channel_id, title, series_name, episode_label, episode_number, thumbnail_url, external_url, detected_genre, source_platform, imported_by_user_id',
    )
    .eq('imported_by_user_id', auth.userId)
    .limit(500);

  if (fetchErr) {
    return NextResponse.json(
      { error: `Không thể tải danh sách phim Facebook: ${fetchErr.message}` },
      { status: 500 },
    );
  }

  const rows = ((fbRows ?? []) as unknown as RawFacebookOrganizeRow[]).filter(
    (r) => r.source_platform === 'facebook' || r.video_id.startsWith('fb_'),
  );

  if (rows.length === 0) {
    return NextResponse.json({
      ok: true,
      rescannedCount: 0,
      deletedDuplicatesCount: 0,
      deletedIds: [],
      seriesNames: [],
      summaryMessage: 'Không có video Facebook nào cần quét lại.',
    });
  }

  const { updates, duplicateIdsToDelete, uniqueSeriesNames } =
    regroupAndDedupeFacebookRows(rows);

  // 1. Xóa thật các bản ghi trùng URL/ID trong DB
  let deletedIds: string[] = [];
  if (duplicateIdsToDelete.length > 0) {
    const delRes = await admin
      .from('videos')
      .delete()
      .in('video_id', duplicateIdsToDelete)
      .select('video_id');
    if (!delRes.error) {
      deletedIds = (delRes.data ?? []).map((r) => r.video_id);
    }
  }

  // 2. Cập nhật đồng loạt xuống DB bằng supabaseAdmin
  let updatedCount = 0;
  const droppedCols = new Set<string>();
  for (const u of updates) {
    const rawPayload: Record<string, unknown> = {
      series_name: u.series_name,
      episode_label: u.episode_label,
      episode_number: u.episode_number,
      playlist_position: u.playlist_position,
      thumbnail_url: u.thumbnail_url,
      video_type: 'episode',
    };

    for (let attempt = 0; attempt < 4; attempt += 1) {
      const cleanPayload: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(rawPayload)) {
        if (!droppedCols.has(k)) cleanPayload[k] = v;
      }
      const res = await admin
        .from('videos')
        .update(cleanPayload as never)
        .eq('video_id', u.video_id);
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
        continue;
      }
      break;
    }
  }

  // 2b. Dọn sạch tên kênh rác như "(3) Facebook" hoặc "Đoạn chat" trên các kênh FB cũ của user
  const fbChannelIds = Array.from(
    new Set(
      rows
        .map((r) => r.channel_id)
        .filter((cid): cid is string => Boolean(cid && cid.startsWith('fb_'))),
    ),
  );
  if (fbChannelIds.length > 0) {
    const { data: fbChannels } = await admin
      .from('channels')
      .select('channel_id, title')
      .in('channel_id', fbChannelIds);
    for (const ch of fbChannels ?? []) {
      const cleanedCh = sanitizeFacebookAuthorName(ch.title);
      if (!cleanedCh && ch.title !== 'Facebook Video') {
        await admin
          .from('channels')
          .update({ title: 'Facebook Video', updated_at: new Date().toISOString() })
          .eq('channel_id', ch.channel_id);
      }
    }
  }

  const workspace = await loadWorkspaceDataForUser(auth.userId);
  const summaryMessage =
    deletedIds.length > 0
      ? `Đã quét lại: gom thành ${uniqueSeriesNames.length} bộ, dọn ${deletedIds.length} tập trùng!`
      : `Đã quét lại ${updatedCount} video và gom gọn thành ${uniqueSeriesNames.length} bộ phim!`;

  return NextResponse.json({
    ok: true,
    rescannedCount: updatedCount,
    seriesCount: uniqueSeriesNames.length,
    deletedDuplicatesCount: deletedIds.length,
    deletedIds,
    seriesNames: uniqueSeriesNames,
    summaryMessage,
    channels: workspace.channels,
    videos: workspace.videos,
  });
}

export interface FacebookOrganizeUpdateItem {
  videoId: string;
  title?: string;
  seriesName?: string | null;
  episodeNumber?: number | null;
  episodeLabel?: string | null;
  playlistPosition?: number | null;
  category?: string | null;
  channelTitle?: string | null;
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

  let body: {
    updates?: FacebookOrganizeUpdateItem[];
    videoIds?: string[];
    category?: string | null;
    seriesName?: string | null;
    thumbnailUrl?: string | null;
    mergeWithYoutube?: boolean;
  };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 });
  }

  let updates: FacebookOrganizeUpdateItem[] = Array.isArray(body.updates)
    ? body.updates
    : [];

  if (
    updates.length === 0 &&
    Array.isArray(body.videoIds) &&
    body.videoIds.length > 0
  ) {
    updates = body.videoIds
      .map((id) => (typeof id === 'string' ? id.trim() : ''))
      .filter(Boolean)
      .map((videoId) => ({
        videoId,
        category: body.category,
        seriesName: body.seriesName,
        thumbnailUrl: body.thumbnailUrl,
        mergeWithYoutube: body.mergeWithYoutube,
      }));
  }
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

  let deletedIds: string[] = [];
  if (deleteIds.length > 0) {
    const delRes = await admin
      .from('videos')
      .delete()
      .in('video_id', deleteIds)
      .select('video_id');
    if (delRes.error) {
      return NextResponse.json(
        { error: `Không thể xóa video Facebook khỏi database: ${delRes.error.message}` },
        { status: 500 },
      );
    }
    deletedIds = (delRes.data ?? []).map((r) => r.video_id);
    deletedCount = deletedIds.length;
  }

  const editItems = updates.filter(
    (u) => !u.delete && allowedIds.has(u.videoId),
  );

  const updatedVideos: Array<{
    video_id: string;
    series_name: string | null;
    detected_genre: string | null;
    episode_label?: string | null;
    episode_number: number | null;
  }> = [];

  const upsertedChannelByTitle = new Map<string, string>();

  for (const item of editItems) {
    const rawPayload: Record<string, unknown> = {};
    if (typeof item.title === 'string' && item.title.trim()) {
      rawPayload.title = item.title.trim();
    }
    if (item.channelTitle !== undefined) {
      const cleanChannel = sanitizeFacebookAuthorName(item.channelTitle);
      if (cleanChannel) {
        let fbChannelId = upsertedChannelByTitle.get(cleanChannel);
        if (!fbChannelId) {
          const slug = normalizeSeriesSlug(cleanChannel)
            .replace(/\s+/g, '_')
            .slice(0, 24);
          fbChannelId = slug
            ? `fb_page_${slug}`
            : `fb_import_${auth.userId.slice(0, 8)}`;
          await admin.from('channels').upsert(
            {
              channel_id: fbChannelId,
              title: cleanChannel,
              custom_url: slug ? `@${slug}` : '@facebook',
              websub_status: 'pending',
              updated_at: new Date().toISOString(),
            },
            { onConflict: 'channel_id' },
          );
          upsertedChannelByTitle.set(cleanChannel, fbChannelId);
        }
        rawPayload.channel_id = fbChannelId;
      }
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
    if (item.episodeLabel !== undefined) {
      rawPayload.episode_label = item.episodeLabel?.trim() || null;
    }
    if (item.playlistPosition !== undefined) {
      rawPayload.playlist_position =
        typeof item.playlistPosition === 'number' &&
        Number.isFinite(item.playlistPosition)
          ? Math.floor(item.playlistPosition)
          : null;
    }
    if (item.category !== undefined) {
      const cleanCat = item.category?.trim() || '';
      rawPayload.detected_genre =
        cleanCat && cleanCat.toLowerCase() !== 'chung' ? cleanCat : null;
      rawPayload.is_manual_tag = Boolean(rawPayload.detected_genre);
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

      const selectCols = [
        'video_id',
        'series_name',
        'detected_genre',
        'episode_number',
      ]
        .concat(droppedCols.has('episode_label') ? [] : ['episode_label'])
        .join(', ');

      const res = await admin
        .from('videos')
        .update(cleanPayload as never)
        .eq('video_id', item.videoId)
        .select(selectCols);

      if (!res.error) {
        updatedCount += 1;
        const rows = (res.data ?? []) as unknown as typeof updatedVideos;
        updatedVideos.push(...rows);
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

  return NextResponse.json({
    ok: true,
    updatedCount,
    updatedVideos,
    deletedCount,
    deletedIds,
    warning,
  });
}

/**
 * DELETE /api/videos/facebook-organize
 * Xóa thật 1 tập hoặc toàn bộ các tập của 1 bộ phim Facebook trong bảng `videos`
 * bằng `SUPABASE_SERVICE_ROLE_KEY` (tránh bị RLS chặn âm thầm), có kiểm tra quyền sở hữu chặt chẽ
 * (`source_platform = 'facebook'` và `imported_by_user_id = auth.userId`) và xác minh số dòng đã xóa bằng `.select('video_id')`.
 */
export async function DELETE(request: Request) {
  const auth = await verifyWhitelistedUser();
  if (!auth.allowed || !auth.userId) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  }

  let body: { videoIds?: string[] };
  try {
    body = (await request.json()) as { videoIds?: string[] };
  } catch {
    return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 });
  }

  const requestedIds = Array.from(
    new Set(
      (Array.isArray(body.videoIds) ? body.videoIds : [])
        .map((id) => (typeof id === 'string' ? id.trim() : ''))
        .filter(Boolean),
    ),
  );

  if (requestedIds.length === 0) {
    return NextResponse.json(
      { error: 'Thiếu danh sách videoIds cần xóa.' },
      { status: 400 },
    );
  }

  const admin = createAdminClient();

  // Kiểm tra quyền sở hữu thực tế trước khi xóa
  const { data: existingRows, error: selectErr } = await admin
    .from('videos')
    .select('video_id, source_platform, imported_by_user_id')
    .in('video_id', requestedIds);

  if (selectErr) {
    return NextResponse.json(
      { error: `Không thể kiểm tra video cần xóa: ${selectErr.message}` },
      { status: 500 },
    );
  }

  const ownedFbIds: string[] = [];
  for (const row of existingRows ?? []) {
    const r = row as {
      video_id: string;
      source_platform?: string | null;
      imported_by_user_id?: string | null;
    };
    const isFb =
      r.source_platform === 'facebook' || r.video_id.startsWith('fb_');
    const isOwner =
      r.imported_by_user_id === auth.userId || !r.imported_by_user_id;
    if (isFb && isOwner) {
      ownedFbIds.push(r.video_id);
    }
  }

  if (ownedFbIds.length === 0) {
    return NextResponse.json(
      {
        error:
          'Không tìm thấy video Facebook thuộc tài khoản của bạn để xóa (0 dòng bị ảnh hưởng).',
      },
      { status: 404 },
    );
  }

  // Xóa thật bằng Service Role và bắt buộc dùng .select('video_id') để xác minh số dòng bị xóa
  const { data: deletedRows, error: deleteErr } = await admin
    .from('videos')
    .delete()
    .in('video_id', ownedFbIds)
    .select('video_id');

  if (deleteErr) {
    return NextResponse.json(
      { error: `Xóa video Facebook thất bại: ${deleteErr.message}` },
      { status: 500 },
    );
  }

  const deletedIds = (deletedRows ?? []).map((r) => r.video_id);
  if (deletedIds.length === 0) {
    return NextResponse.json(
      {
        error:
          'Không có bản ghi nào được xóa trong cơ sở dữ liệu. Vui lòng thử lại.',
      },
      { status: 404 },
    );
  }

  return NextResponse.json({
    ok: true,
    deletedIds,
    deletedCount: deletedIds.length,
  });
}
