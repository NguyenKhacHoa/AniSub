import crypto from 'crypto';
import { NextResponse } from 'next/server';
import { createAdminClient } from '@/lib/supabase/server';
import { verifyWhitelistedUser } from '@/lib/auth/whitelist';
import {
  createBookmarkletToken,
  verifyBookmarkletToken,
} from '@/lib/auth/bookmarklet-token';
import { extractSeriesInfo, normalizeSeriesSlug } from '@/lib/series-parser';
import { loadWorkspaceDataForUser } from '@/lib/workspace/loader';

export const dynamic = 'force-dynamic';
export const maxDuration = 30;

const CORS_HEADERS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-AniSub-Token',
};

function withCors(response: NextResponse): NextResponse {
  for (const [k, v] of Object.entries(CORS_HEADERS)) {
    response.headers.set(k, v);
  }
  return response;
}

export async function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: CORS_HEADERS });
}

/**
 * GET /api/videos/import-facebook — Trả về token cá nhân đã ký HMAC để sinh nút Bookmarklet 1-Click cho user đang đăng nhập.
 */
export async function GET() {
  const auth = await verifyWhitelistedUser();
  if (!auth.allowed || !auth.userId) {
    return withCors(NextResponse.json({ error: 'Forbidden' }, { status: 403 }));
  }

  const token = createBookmarkletToken(auth.userId);
  return withCors(
    NextResponse.json({
      token,
      userId: auth.userId,
    }),
  );
}

interface ImportFacebookItemInput {
  url?: string;
  title?: string;
}

/**
 * Chuẩn hóa URL video Facebook (hỗ trợ /videos/, /watch/, /reel/, /posts/, fb.watch) và sinh video_id duy nhất ổn định.
 */
function normalizeFacebookVideoUrl(rawUrl: string): {
  canonicalUrl: string;
  videoId: string;
} | null {
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;

  let parsed: URL;
  try {
    parsed = new URL(
      /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`,
    );
  } catch {
    return null;
  }

  const host = parsed.hostname.toLowerCase();
  const isFacebookDomain =
    host === 'facebook.com' ||
    host.endsWith('.facebook.com') ||
    host === 'fb.watch' ||
    host.endsWith('.fb.watch');
  if (!isFacebookDomain) return null;

  const path = parsed.pathname;
  const watchV = parsed.searchParams.get('v')?.trim();

  // Nhận diện các đường dẫn video hợp lệ của Facebook
  const videoIdMatch =
    path.match(/\/videos\/(?:[^/]+\/)?(\d+)/i) ||
    path.match(/\/reel\/(\d+)/i) ||
    path.match(/\/posts\/([a-zA-Z0-9._-]+)/i);

  const isWatchPath = /\/watch\/?/i.test(path) && Boolean(watchV);
  const isFbWatch = host === 'fb.watch' && path.replace(/\//g, '').length >= 4;

  if (!videoIdMatch && !isWatchPath && !isFbWatch) {
    return null;
  }

  let canonicalUrl: string;
  let stableKey: string;

  if (isWatchPath && watchV) {
    canonicalUrl = `https://www.facebook.com/watch/?v=${encodeURIComponent(watchV)}`;
    stableKey = `watch_${watchV}`;
  } else if (isFbWatch) {
    const slug = path.replace(/^\/+|\/+$/g, '');
    canonicalUrl = `https://fb.watch/${slug}/`;
    stableKey = `fbwatch_${slug}`;
  } else {
    // Bỏ toàn bộ query tracking (?mibextid=..., ?ref=...) để lọc trùng chuẩn xác
    const cleanPath = path.replace(/\/+$/, '');
    canonicalUrl = `https://www.facebook.com${cleanPath}`;
    stableKey = videoIdMatch?.[1] ?? cleanPath;
  }

  const hash = crypto
    .createHash('sha1')
    .update(stableKey)
    .digest('hex')
    .slice(0, 14);
  return {
    canonicalUrl,
    videoId: `fb_${hash}`,
  };
}

function extractEpisodeNumberFromText(text: string): number | null {
  const m = text.match(
    /(?:tập|tap|ep\.?|episode|chương|chuong|phần|phan)\s*0*(\d{1,4})/i,
  );
  if (m?.[1]) {
    const n = Number(m[1]);
    return Number.isFinite(n) && n > 0 ? n : null;
  }
  return null;
}

/**
 * POST /api/videos/import-facebook — Nhập hàng loạt link video Facebook vào AniSub.
 * Hỗ trợ xác thực bằng Session Cookie hoặc Bearer Bookmarklet Token / CRON_SECRET (cho phép gọi CORS từ tab Facebook).
 */
export async function POST(request: Request) {
  let body: {
    items?: ImportFacebookItemInput[];
    targetSeriesTitle?: string;
    targetChannelId?: string;
    category?: string;
    userId?: string;
  };

  try {
    body = (await request.json()) as typeof body;
  } catch {
    return withCors(
      NextResponse.json({ error: 'Dữ liệu JSON không hợp lệ.' }, { status: 400 }),
    );
  }

  // 1. Xác thực người dùng (Session Cookie hoặc Bookmarklet Token / CRON_SECRET)
  let resolvedUserId: string | null = null;
  const authHeader = request.headers.get('authorization') ?? '';
  const bearerToken = authHeader.toLowerCase().startsWith('bearer ')
    ? authHeader.slice(7).trim()
    : (request.headers.get('x-anisub-token')?.trim() ?? '');

  if (bearerToken) {
    const cronSecret = process.env.CRON_SECRET?.trim();
    if (cronSecret && bearerToken === cronSecret && body.userId?.trim()) {
      resolvedUserId = body.userId.trim();
    } else {
      resolvedUserId = verifyBookmarkletToken(bearerToken);
    }
  }

  if (!resolvedUserId) {
    const sessionAuth = await verifyWhitelistedUser();
    if (sessionAuth.allowed && sessionAuth.userId) {
      resolvedUserId = sessionAuth.userId;
    }
  }

  if (!resolvedUserId) {
    return withCors(
      NextResponse.json(
        { error: 'Chưa xác thực hoặc token Bookmarklet không hợp lệ.' },
        { status: 401 },
      ),
    );
  }

  const rawItems = Array.isArray(body.items) ? body.items : [];
  if (rawItems.length === 0) {
    return withCors(
      NextResponse.json(
        { error: 'Vui lòng cung cấp ít nhất 1 đường dẫn video Facebook.' },
        { status: 400 },
      ),
    );
  }

  // 2. Chuẩn hóa & lọc trùng URL Facebook
  const deduped = new Map<
    string,
    { canonicalUrl: string; videoId: string; rawTitle: string }
  >();
  for (const item of rawItems.slice(0, 100)) {
    const urlStr = typeof item?.url === 'string' ? item.url : '';
    const normalized = normalizeFacebookVideoUrl(urlStr);
    if (!normalized) continue;
    if (!deduped.has(normalized.videoId)) {
      deduped.set(normalized.videoId, {
        canonicalUrl: normalized.canonicalUrl,
        videoId: normalized.videoId,
        rawTitle: typeof item?.title === 'string' ? item.title.trim() : '',
      });
    }
  }

  if (deduped.size === 0) {
    return withCors(
      NextResponse.json(
        {
          error:
            'Không tìm thấy link video Facebook hợp lệ (/videos/, /watch/, /reel/, /posts/ hoặc fb.watch).',
        },
        { status: 400 },
      ),
    );
  }

  const admin = createAdminClient();
  const targetSeriesTitle = body.targetSeriesTitle?.trim() || '';
  const requestedCategory = body.category?.trim() || '';

  // 3. Nếu user chọn bộ phim cần ghép vào -> tìm bộ phim YouTube tương ứng để kế thừa channel_id, playlist_id & thumbnail
  let matchedChannelId: string | null = body.targetChannelId?.trim() || null;
  let matchedPlaylistId: string | null = null;
  let matchedThumbnailUrl: string | null = null;
  let matchedGenre: string | null = requestedCategory || null;
  let matchedSeriesName: string | null = targetSeriesTitle || null;

  if (targetSeriesTitle) {
    const targetSlug = normalizeSeriesSlug(targetSeriesTitle);
    const { data: userChannelRows } = await admin
      .from('user_channels')
      .select('channel_id, assigned_categories, genre_tags, genre_tag')
      .eq('user_id', resolvedUserId)
      .eq('is_selected', true);

    const userChannelIds = (userChannelRows ?? []).map((r) => r.channel_id);
    if (userChannelIds.length > 0) {
      const { data: candidateVideos } = await admin
        .from('videos')
        .select(
          'channel_id, title, series_name, youtube_playlist_id, thumbnail_url, detected_genre',
        )
        .in('channel_id', userChannelIds)
        .limit(600);

      for (const row of candidateVideos ?? []) {
        const info = extractSeriesInfo({
          videoId: row.channel_id,
          channelId: row.channel_id,
          title: row.title,
          seriesName: row.series_name,
        });
        const seriesSlug = normalizeSeriesSlug(
          row.series_name || info.seriesTitle,
        );
        if (
          seriesSlug === targetSlug ||
          info.seriesSlug === targetSlug ||
          (row.series_name &&
            row.series_name.toLowerCase() === targetSeriesTitle.toLowerCase())
        ) {
          matchedChannelId = matchedChannelId || row.channel_id;
          matchedPlaylistId = row.youtube_playlist_id ?? null;
          matchedThumbnailUrl = row.thumbnail_url ?? null;
          matchedSeriesName = row.series_name || info.seriesTitle;
          if (!matchedGenre && row.detected_genre) {
            matchedGenre = row.detected_genre;
          }
          break;
        }
      }
    }
  }

  // 4. Nếu chưa gắn vào kênh YouTube nào -> tạo/đảm bảo kênh ảo "Facebook Imports" riêng của user
  if (!matchedChannelId) {
    const fbChannelId = `fb_import_${resolvedUserId.slice(0, 8)}`;
    await admin.from('channels').upsert(
      {
        channel_id: fbChannelId,
        title: 'Facebook Imports',
        custom_url: '@facebook',
        websub_status: 'pending',
        updated_at: new Date().toISOString(),
      },
      { onConflict: 'channel_id' },
    );

    const assignedCats = matchedGenre ? [matchedGenre] : [];
    const ucPayload: Record<string, unknown> = {
      user_id: resolvedUserId,
      channel_id: fbChannelId,
      is_selected: true,
      is_subscribed: true,
      genre_tag: matchedGenre || '',
      genre_tags: assignedCats,
      assigned_categories: assignedCats,
    };

    const ucRes = await admin
      .from('user_channels')
      .upsert(ucPayload as never, { onConflict: 'user_id,channel_id' });

    if (ucRes.error) {
      await admin.from('user_channels').upsert(
        {
          user_id: resolvedUserId,
          channel_id: fbChannelId,
          is_selected: true,
          genre_tag: matchedGenre || '',
          genre_tags: assignedCats,
        } as never,
        { onConflict: 'user_id,channel_id' },
      );
    }

    matchedChannelId = fbChannelId;
  }

  // 5. Chuẩn bị payload UPSERT vào bảng `videos`
  const nowIso = new Date().toISOString();
  const baseTimeMs = Date.now();
  const itemsList = Array.from(deduped.values());

  const rowsToUpsert: Array<Record<string, unknown>> = itemsList.map(
    (entry, idx) => {
      const parsedFromRaw = extractSeriesInfo({
        videoId: entry.videoId,
        channelId: matchedChannelId!,
        title: entry.rawTitle || targetSeriesTitle || `Video Facebook #${idx + 1}`,
        seriesName: matchedSeriesName,
      });

      const epNum = extractEpisodeNumberFromText(entry.rawTitle);

      const finalSeriesName =
        matchedSeriesName ||
        (parsedFromRaw.isStandalone ? null : parsedFromRaw.seriesTitle);

      const finalTitle =
        entry.rawTitle ||
        (finalSeriesName && epNum !== null
          ? `${finalSeriesName} - Tập ${epNum} (Facebook)`
          : finalSeriesName
            ? `${finalSeriesName} - Phần bổ sung #${idx + 1} (Facebook)`
            : `Video Facebook #${idx + 1}`);

      return {
        video_id: entry.videoId,
        channel_id: matchedChannelId!,
        title: finalTitle,
        description: `Nguồn Facebook: ${entry.canonicalUrl}`,
        thumbnail_url: matchedThumbnailUrl,
        published_at: new Date(baseTimeMs + idx * 1000).toISOString(),
        duration_seconds: 900,
        is_short: false,
        video_type: epNum !== null || Boolean(finalSeriesName) ? 'episode' : 'full_movie',
        detected_genre: matchedGenre || null,
        series_name: finalSeriesName,
        episode_number: epNum,
        youtube_playlist_id: matchedPlaylistId,
        is_manual_tag: Boolean(matchedGenre),
        source_platform: 'facebook',
        external_url: entry.canonicalUrl,
        imported_by_user_id: resolvedUserId,
        created_at: nowIso,
      };
    },
  );

  // UPSERT an toàn: tự động lược bỏ cột mới nếu DB chưa kịp chạy SQL ALTER TABLE và trả warning rõ ràng
  let warning: string | null = null;
  const droppedCols = new Set<string>();
  let upsertOk = false;
  let lastErrorMsg = '';

  for (let attempt = 0; attempt < 6; attempt += 1) {
    const cleanRows = rowsToUpsert.map((row) => {
      const copy: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(row)) {
        if (!droppedCols.has(k)) copy[k] = v;
      }
      return copy;
    });

    const res = await admin
      .from('videos')
      .upsert(cleanRows as never, { onConflict: 'video_id' });

    if (!res.error) {
      upsertOk = true;
      break;
    }

    lastErrorMsg = res.error.message;
    const colMatch =
      res.error.message.match(
        /column\s+(?:[a-zA-Z0-9_]+\.)?([a-zA-Z0-9_]+)\s+does\s+not\s+exist/i,
      ) ||
      res.error.message.match(
        /Could not find the\s+['"]([a-zA-Z0-9_]+)['"]\s+column/i,
      );

    if (colMatch?.[1] && !droppedCols.has(colMatch[1])) {
      droppedCols.add(colMatch[1]);
      warning =
        'Bảng videos trên Supabase chưa có cột source_platform / external_url. Vui lòng chạy lệnh SQL ALTER TABLE videos để phát video Facebook.';
      continue;
    }
    break;
  }

  if (!upsertOk) {
    return withCors(
      NextResponse.json(
        {
          error: `Không thể lưu video Facebook vào Supabase: ${lastErrorMsg}`,
        },
        { status: 500 },
      ),
    );
  }

  // Nếu gọi từ giao diện web (không phải Bookmarklet cross-origin), trả kèm workspace mới nhất
  const workspace = await loadWorkspaceDataForUser(resolvedUserId).catch(
    () => null,
  );

  return withCors(
    NextResponse.json({
      ok: true,
      importedCount: rowsToUpsert.length,
      targetSeriesName: matchedSeriesName,
      warning,
      channels: workspace?.channels,
      videos: workspace?.videos,
    }),
  );
}
