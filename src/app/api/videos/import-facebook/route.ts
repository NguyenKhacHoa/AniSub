import crypto from 'crypto';
import { NextResponse } from 'next/server';
import { createAdminClient } from '@/lib/supabase/server';
import { verifyWhitelistedUser } from '@/lib/auth/whitelist';
import {
  createBookmarkletToken,
  verifyBookmarkletToken,
} from '@/lib/auth/bookmarklet-token';
import {
  cleanSeriesTitleFromMetadata,
  extractSeriesInfo,
  normalizeSeriesSlug,
} from '@/lib/series-parser';
import {
  fetchFacebookOpenGraphMetadata,
  parseFacebookItemByRegex,
  refineFacebookBatchWithGemini,
} from '@/lib/facebook/metadata';
import { loadWorkspaceDataForUser } from '@/lib/workspace/loader';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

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
 * GET /api/videos/import-facebook — Trả về token cá nhân đã ký HMAC để sinh nút Bookmarklet 1-Click.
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
  thumbnail?: string;
  author?: string;
  durationSeconds?: number;
  durationText?: string;
}

/**
 * Parse thời lượng thật từ Bookmarklet (số giây hoặc chuỗi "02:45:10" / "45:10").
 * Nếu không có thời lượng thật -> trả về 0 (tuyệt đối không gán giả 900s / 15:00).
 */
function parseFacebookDurationSeconds(
  durationSeconds?: number,
  durationText?: string,
): number {
  if (
    typeof durationSeconds === 'number' &&
    Number.isFinite(durationSeconds) &&
    durationSeconds > 0
  ) {
    return Math.floor(durationSeconds);
  }
  if (typeof durationText === 'string' && durationText.trim()) {
    const parts = durationText
      .trim()
      .split(':')
      .map((p) => Number.parseInt(p, 10));
    if (parts.every((n) => Number.isFinite(n) && n >= 0)) {
      if (parts.length === 3) {
        return parts[0] * 3600 + parts[1] * 60 + parts[2];
      }
      if (parts.length === 2) {
        return parts[0] * 60 + parts[1];
      }
    }
  }
  return 0;
}

/**
 * Chuẩn hóa URL video Facebook (hỗ trợ /videos/, /watch/, /reel/, /posts/, /share/v/, /share/r/, fb.watch)
 * và sinh video_id duy nhất ổn định.
 */
export function normalizeFacebookVideoUrl(rawUrl: string): {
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

  const videoIdMatch =
    path.match(/\/videos\/(?:[^/]+\/)?(\d+)/i) ||
    path.match(/\/reel\/(\d+)/i) ||
    path.match(/\/posts\/([a-zA-Z0-9._-]+)/i) ||
    path.match(/\/share\/[vr]\/([a-zA-Z0-9._-]+)/i);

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

/**
 * POST /api/videos/import-facebook — Nhập hàng loạt link video Facebook với tự động bóc OG Metadata + gom bộ thông minh.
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
    {
      canonicalUrl: string;
      videoId: string;
      userPrefix: string;
      bookmarkletThumb: string | null;
      bookmarkletAuthor: string | null;
      durationSeconds: number;
    }
  >();

  for (const item of rawItems.slice(0, 60)) {
    const urlStr = typeof item?.url === 'string' ? item.url : '';
    const normalized = normalizeFacebookVideoUrl(urlStr);
    if (!normalized) continue;
    if (!deduped.has(normalized.videoId)) {
      deduped.set(normalized.videoId, {
        canonicalUrl: normalized.canonicalUrl,
        videoId: normalized.videoId,
        userPrefix: typeof item?.title === 'string' ? item.title.trim() : '',
        bookmarkletThumb:
          typeof item?.thumbnail === 'string' && /^https?:\/\//i.test(item.thumbnail.trim())
            ? item.thumbnail.trim()
            : null,
        bookmarkletAuthor:
          typeof item?.author === 'string' && item.author.trim()
            ? item.author.trim()
            : null,
        durationSeconds: parseFacebookDurationSeconds(
          item?.durationSeconds,
          item?.durationText,
        ),
      });
    }
  }

  if (deduped.size === 0) {
    return withCors(
      NextResponse.json(
        {
          error:
            'Không tìm thấy link video Facebook hợp lệ (/videos/, /watch/, /reel/, /posts/, /share/v/ hoặc fb.watch).',
        },
        { status: 400 },
      ),
    );
  }

  // 3. BẮT BUỘC tự động scan từng URL Facebook độc lập bằng OpenGraph Crawler (`facebookexternalhit/1.1`)
  // để lấy og:description, og:title, og:image và tên Fanpage trực tiếp từ bài đăng gốc (kể cả khi user chỉ dán link trần)
  const itemsList = Array.from(deduped.values());
  const enrichedItems = await Promise.all(
    itemsList.map(async (entry, idx) => {
      const og = await fetchFacebookOpenGraphMetadata(entry.canonicalUrl);

      const finalUrl = og.finalUrl || entry.canonicalUrl;
      const thumbnailUrl = entry.bookmarkletThumb || og.ogImage || null;
      const authorName = entry.bookmarkletAuthor || og.authorName || null;
      const ogTitle = og.ogTitle ?? null;
      const ogDescription = og.ogDescription ?? null;

      return {
        index: idx,
        ...entry,
        finalUrl,
        thumbnailUrl,
        authorName,
        ogTitle,
        ogDescription,
      };
    }),
  );

  const optionalTargetSeries = body.targetSeriesTitle?.trim() || '';
  const requestedCategory = body.category?.trim() || '';

  // 4. Phân tích tên bộ phim gốc & nhãn mùa/tập (Regex + Gemini AI batch fallback cho lô nhiều video hoặc tiêu đề phức tạp)
  const regexParsed = enrichedItems.map((it) =>
    parseFacebookItemByRegex({
      userPrefix: it.userPrefix,
      ogTitle: it.ogTitle,
      ogDescription: it.ogDescription,
      fallbackSeriesTitle: optionalTargetSeries || undefined,
    }),
  );

  const needsAiRefine =
    !optionalTargetSeries &&
    (enrichedItems.length >= 2 ||
      regexParsed.some((r) => r.seriesTitle === 'Bộ phim Facebook'));

  const aiParsedMap = needsAiRefine
    ? await refineFacebookBatchWithGemini(
        enrichedItems.map((it) => ({
          index: it.index,
          userPrefix: it.userPrefix,
          ogTitle: it.ogTitle,
          ogDescription: it.ogDescription,
          authorName: it.authorName,
        })),
        optionalTargetSeries || undefined,
      )
    : new Map();

  // Gom nhóm nhất quán theo normalized_series_title (Auto-Grouping)
  const canonicalSeriesBySlug = new Map<string, string>();
  const resolvedItems = enrichedItems.map((it, idx) => {
    const aiItem = aiParsedMap.get(it.index);
    const rxItem = regexParsed[idx];

    const rawSeriesTitle =
      optionalTargetSeries ||
      aiItem?.seriesTitle ||
      rxItem.seriesTitle ||
      it.authorName ||
      'Bộ phim Facebook';

    const slug = normalizeSeriesSlug(rawSeriesTitle) || 'bo-phim-facebook';
    if (!canonicalSeriesBySlug.has(slug)) {
      canonicalSeriesBySlug.set(slug, rawSeriesTitle);
    }
    const unifiedSeriesTitle = canonicalSeriesBySlug.get(slug)!;
    const episodeLabel = aiItem?.episodeLabel || rxItem.episodeLabel || '';
    const episodeNumber = aiItem?.episodeNumber ?? rxItem.episodeNumber ?? null;

    return {
      ...it,
      unifiedSeriesTitle,
      unifiedSeriesSlug: slug,
      episodeLabel,
      episodeNumber,
    };
  });

  // Nếu cả lô có chung 1 Fanpage và một số mục bị thiếu tên phim gốc -> gom chung theo tên phim hợp lệ đầu tiên trong lô
  const firstValidSeries = resolvedItems.find(
    (r) => r.unifiedSeriesTitle !== 'Bộ phim Facebook',
  )?.unifiedSeriesTitle;
  if (firstValidSeries) {
    for (const r of resolvedItems) {
      if (r.unifiedSeriesTitle === 'Bộ phim Facebook') {
        r.unifiedSeriesTitle = firstValidSeries;
        r.unifiedSeriesSlug = normalizeSeriesSlug(firstValidSeries);
      }
    }
  }

  // Kế thừa ảnh bìa đầu tiên có trong lô cho các tập cùng bộ chưa có ảnh bìa
  const thumbBySeriesSlug = new Map<string, string>();
  for (const r of resolvedItems) {
    if (r.thumbnailUrl && !thumbBySeriesSlug.has(r.unifiedSeriesSlug)) {
      thumbBySeriesSlug.set(r.unifiedSeriesSlug, r.thumbnailUrl);
    }
  }

  const admin = createAdminClient();

  // 5. Tạo/cập nhật kênh hiển thị theo tên Fanpage thật (hoặc kế thừa kênh YouTube nếu user chọn ghép)
  const detectedAuthor =
    resolvedItems.find((r) => r.authorName)?.authorName || null;
  let targetChannelId: string | null = body.targetChannelId?.trim() || null;
  let matchedPlaylistId: string | null = null;
  let matchedYoutubeThumb: string | null = null;
  let matchedGenre: string | null = requestedCategory || null;

  if (optionalTargetSeries) {
    const targetSlug = normalizeSeriesSlug(optionalTargetSeries);
    const { data: userChannelRows } = await admin
      .from('user_channels')
      .select('channel_id')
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
        if (seriesSlug === targetSlug || info.seriesSlug === targetSlug) {
          targetChannelId = targetChannelId || row.channel_id;
          matchedPlaylistId = row.youtube_playlist_id ?? null;
          matchedYoutubeThumb = row.thumbnail_url ?? null;
          if (!matchedGenre && row.detected_genre) {
            matchedGenre = row.detected_genre;
          }
          break;
        }
      }
    }
  }

  if (!targetChannelId) {
    const authorSlug = detectedAuthor
      ? normalizeSeriesSlug(detectedAuthor).replace(/\s+/g, '_').slice(0, 24)
      : '';
    const fbChannelId = authorSlug
      ? `fb_page_${authorSlug}`
      : `fb_import_${resolvedUserId.slice(0, 8)}`;

    await admin.from('channels').upsert(
      {
        channel_id: fbChannelId,
        title: detectedAuthor || 'Facebook Video',
        custom_url: detectedAuthor ? `@${authorSlug}` : '@facebook',
        thumbnail_url: resolvedItems[0]?.thumbnailUrl || null,
        websub_status: 'pending',
        updated_at: new Date().toISOString(),
      },
      { onConflict: 'channel_id' },
    );

    targetChannelId = fbChannelId;
  }

  // 6. Sắp xếp theo số tập/mùa tăng dần trước khi lưu để playlist_position chuẩn xác
  const sortedResolved = [...resolvedItems].sort(
    (a, b) => (a.episodeNumber ?? 99999) - (b.episodeNumber ?? 99999),
  );

  const nowIso = new Date().toISOString();
  const baseTimeMs = Date.now();

  const rowsToUpsert: Array<Record<string, unknown>> = sortedResolved.map(
    (entry, idx) => {
      const coverThumb =
        entry.thumbnailUrl ||
        thumbBySeriesSlug.get(entry.unifiedSeriesSlug) ||
        matchedYoutubeThumb ||
        null;

      const displayTitle = entry.episodeLabel
        ? `${entry.unifiedSeriesTitle} — ${entry.episodeLabel}`
        : entry.userPrefix &&
            cleanSeriesTitleFromMetadata(entry.userPrefix).length >= 3
          ? entry.userPrefix
          : `${entry.unifiedSeriesTitle} — Tập ${entry.episodeNumber ?? idx + 1}`;

      const persistedLabel =
        entry.episodeLabel || `Tập ${entry.episodeNumber ?? idx + 1}`;

      return {
        video_id: entry.videoId,
        channel_id: targetChannelId!,
        title: displayTitle,
        description:
          entry.ogDescription || `Nguồn Facebook: ${entry.finalUrl}`,
        thumbnail_url: coverThumb,
        published_at: new Date(baseTimeMs + idx * 1000).toISOString(),
        duration_seconds: entry.durationSeconds || 0,
        is_short: false,
        video_type: 'episode',
        detected_genre: matchedGenre || null,
        series_name: entry.unifiedSeriesTitle,
        episode_number: entry.episodeNumber ?? idx + 1,
        episode_label: persistedLabel,
        playlist_position: entry.episodeNumber ?? idx + 1,
        youtube_playlist_id: matchedPlaylistId,
        is_manual_tag: Boolean(matchedGenre),
        source_platform: 'facebook',
        external_url: entry.finalUrl,
        imported_by_user_id: resolvedUserId,
        merge_with_youtube: Boolean(optionalTargetSeries && matchedPlaylistId),
        created_at: nowIso,
      };
    },
  );

  // UPSERT an toàn: tự động lược bỏ cột mới nếu DB chưa kịp chạy SQL ALTER TABLE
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
        'Bảng videos trên Supabase chưa có đủ cột mở rộng Facebook. Vui lòng chạy lệnh SQL ALTER TABLE videos.';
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

  // Tạo câu tóm tắt trực quan cho người dùng
  const uniqueSeriesNames = Array.from(
    new Set(sortedResolved.map((r) => r.unifiedSeriesTitle)),
  );
  const firstEpLabel = sortedResolved[0]?.episodeLabel || `Tập 1`;
  const lastEpLabel =
    sortedResolved[sortedResolved.length - 1]?.episodeLabel ||
    `Tập ${sortedResolved.length}`;
  const summaryMessage =
    uniqueSeriesNames.length === 1
      ? `Đã nhận diện ${sortedResolved.length} video thuộc bộ "${uniqueSeriesNames[0]}"${
          sortedResolved.length > 1
            ? ` và tự động xếp theo ${firstEpLabel} → ${lastEpLabel}`
            : ''
        }.`
      : `Đã nhận diện ${sortedResolved.length} video thuộc ${uniqueSeriesNames.length} bộ phim (${uniqueSeriesNames.slice(0, 2).join(', ')}) và tự động sắp xếp tập.`;

  const workspace = await loadWorkspaceDataForUser(resolvedUserId).catch(
    () => null,
  );

  return withCors(
    NextResponse.json({
      ok: true,
      importedCount: rowsToUpsert.length,
      seriesNames: uniqueSeriesNames,
      summaryMessage,
      warning,
      channels: workspace?.channels,
      videos: workspace?.videos,
    }),
  );
}
