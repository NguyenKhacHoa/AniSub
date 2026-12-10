import crypto from 'crypto';
import { NextResponse } from 'next/server';
import { createAdminClient } from '@/lib/supabase/server';
import { requireAdmin } from '@/lib/auth/require-admin';
import { createBookmarkletToken } from '@/lib/auth/bookmarklet-token';
import {
  safeCompareSecret,
  sanitizePlainText,
  validateAllowedMediaUrl,
} from '@/lib/security';
import { persistThumbnailToStorage } from '@/lib/supabase/storage';
import {
  analyzeSeriesCoverage,
  cleanSeriesTitleFromMetadata,
  extractSeriesInfo,
  matchExistingSeriesTitle,
  normalizeSeriesSlug,
  type SeriesCoverageReport,
} from '@/lib/series-parser';
import {
  GENERIC_FB_HEADERS,
  INVALID_SERIES_TITLES,
  extractCleanSeriesName,
  extractRealSeriesTitle,
  fetchFacebookOpenGraphMetadata,
  isGenericFbHeader,
  isInvalidSeriesTitle,
  parseFacebookItemByRegex,
  refineFacebookBatchWithGemini,
  stripLeadingFbMetrics,
} from '@/lib/facebook/metadata';

export {
  GENERIC_FB_HEADERS,
  INVALID_SERIES_TITLES,
  extractCleanSeriesName,
  extractRealSeriesTitle,
  isGenericFbHeader,
  isInvalidSeriesTitle,
  stripLeadingFbMetrics,
};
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
 * GET /api/videos/import-facebook — Trả về token cá nhân đã ký HMAC để sinh nút Bookmarklet 1-Click (chỉ dành cho Admin).
 */
export async function GET(request: Request) {
  const adminGuard = await requireAdmin(request);
  if (!adminGuard.ok) {
    return withCors(adminGuard.response);
  }

  const token = createBookmarkletToken(adminGuard.userId);
  return withCors(
    NextResponse.json({
      token,
      userId: adminGuard.userId,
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

const JUNK_FB_AUTHOR_RE =
  /^(?:\(\d+\)\s*)?facebook$|^(?:đoạn\s*chat|doan\s*chat|chats?|messenger|thông\s*báo|thong\s*bao|notifications?|trang\s*chủ|trang\s*chu|home|watch|reels?|videos?|bình\s*luận|binh\s*luan|comments?|menu|tìm\s*kiếm|tim\s*kiem|search|theo\s*dõi|đang\s*theo\s*dõi|follow(?:ing)?|đăng\s*ký|đã\s*xác\s*minh|verified)$/i;

/**
 * Lọc bỏ các nhãn giao diện rác của Facebook ("(3) Facebook", "Đoạn chat", "Thông báo", "Trang chủ", "Watch", "Reels"...)
 * và loại bỏ các nút hành động dính kèm ("Theo dõi", "Đăng ký", "Đã xác minh", "·") để không bao giờ lưu làm tên kênh hiển thị.
 */
export function sanitizeFacebookAuthorName(
  raw: string | null | undefined,
): string | null {
  const cleaned = (raw ?? '')
    .replace(
      /(?:·|•|\btheo\s*dõi\b|\bđang\s*theo\s*dõi\b|\bđăng\s*ký\b|\bđã\s*xác\s*minh\b|\bfollow(?:ing)?\b|\bverified\b)/gi,
      ' ',
    )
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned || cleaned.length < 2) return null;
  if (JUNK_FB_AUTHOR_RE.test(cleaned)) return null;
  return cleaned.slice(0, 80);
}

/**
 * Bóc tên Fanpage thật từ thẻ `og:title` của Facebook:
 * - "Mễ Lạc Review | Facebook" -> "Mễ Lạc Review"
 * - "Mễ Lạc Review - Facebook" -> "Mễ Lạc Review"
 * - "Mùa 1 - 4 Sơn Hải | Mễ Lạc Review" -> "Mễ Lạc Review"
 */
export function extractFanpageNameFromOgTitle(
  ogTitle: string | null | undefined,
): string | null {
  const raw = (ogTitle ?? '').replace(/\s+/g, ' ').trim();
  if (!raw) return null;

  const withoutFbSuffix = raw
    .replace(/\s*[|\-–—]\s*(?:\(\d+\)\s*)?facebook$/i, '')
    .trim();

  if (withoutFbSuffix.includes('|')) {
    const parts = withoutFbSuffix
      .split('|')
      .map((p) => p.trim())
      .filter(Boolean);
    const candidate = parts[parts.length - 1];
    return sanitizeFacebookAuthorName(candidate);
  }

  return sanitizeFacebookAuthorName(withoutFbSuffix);
}

/**
 * Parse thời lượng thật từ Bookmarklet (số giây hoặc chuỗi "02:45:10" / "45:10").
 * Nếu không có thời lượng thật -> trả về 0 (tuyệt đối không gán giả 900s / 15:00).
 */
export function parseFacebookDurationSeconds(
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
 * Chuẩn hóa 100% các định dạng URL video/reel/share Facebook:
 * - Tự giải mã redirect `l.facebook.com/l.php?u=...` / `lm.facebook.com/l.php?u=...`
 * - Hỗ trợ: `facebook.com/watch/?v=`, `fb.com/watch?v=`, `/video.php?v=`, `/reel/<id>`, `/reels/<id>`,
 *   `/<page>/videos/<id>`, `/share/v/<token>`, `/share/r/<token>`, `/share/p/<token>`, `fb.watch/<token>`, `/posts/<token>`
 * - Xóa sạch query tracking (`mibextid`, `rdid`, `ref`, `__cft__`, `__tn__`...) nhưng giữ tham số định danh (`v`, `story_fbid`, `id`)
 * - Chốt chặn chống trùng ID: fallback sang `fb_hash_<sha256_16>` (tuyệt đối không trả về ID rỗng/mặc định).
 */
export function normalizeFacebookVideoUrl(rawUrl: string): {
  canonicalUrl: string;
  videoId: string;
} | null {
  const initialValidated = validateAllowedMediaUrl(rawUrl, 'facebook');
  if (!initialValidated) return null;

  let parsed = initialValidated;

  // Tự động giải mã link redirect trung gian của Facebook: l.facebook.com/l.php?u=...
  // Sau khi giải mã PHẢI validate lại hostname bằng validateAllowedMediaUrl để chống open-redirect/XSS
  for (let depth = 0; depth < 2; depth += 1) {
    const h = parsed.hostname.toLowerCase();
    if (
      (h === 'l.facebook.com' || h === 'lm.facebook.com') &&
      parsed.pathname.toLowerCase().startsWith('/l.php')
    ) {
      const inner = parsed.searchParams.get('u')?.trim();
      if (!inner) return null;
      const innerValidated = validateAllowedMediaUrl(inner, 'facebook');
      if (!innerValidated) return null;
      parsed = innerValidated;
    } else {
      break;
    }
  }

  const host = parsed.hostname.toLowerCase();

  const path = parsed.pathname;
  const watchV = parsed.searchParams.get('v')?.trim();
  const storyFbid = parsed.searchParams.get('story_fbid')?.trim();
  const pageIdParam = parsed.searchParams.get('id')?.trim();

  const numericVideoMatch =
    path.match(/\/videos\/(?:[^/]+\/)*?(?:vb\.\d+\/)?(\d{5,25})(?:\/|$)/i) ||
    path.match(/\/reels?\/(\d{5,25})(?:\/|$)/i) ||
    path.match(/\/stories\/[^/]+\/(\d{5,25})(?:\/|$)/i);

  const shareMatch = path.match(/\/share\/([vrp])\/([a-zA-Z0-9._-]+)(?:\/|$)/i);
  const postsMatch = path.match(/\/posts\/([a-zA-Z0-9._-]+)(?:\/|$)/i);

  const isWatchPath =
    (/\/watch\/?$/i.test(path) || /\/video\.php$/i.test(path)) &&
    Boolean(watchV);
  const isPermalinkPath = /\/permalink\.php$/i.test(path) && Boolean(storyFbid);
  const isFbWatch = host === 'fb.watch' && path.replace(/\//g, '').length >= 4;

  if (
    !numericVideoMatch &&
    !shareMatch &&
    !postsMatch &&
    !isWatchPath &&
    !isPermalinkPath &&
    !isFbWatch
  ) {
    return null;
  }

  const makeHashId = (seed: string) =>
    `fb_hash_${crypto.createHash('sha256').update(seed).digest('hex').slice(0, 16)}`;

  let canonicalUrl: string;
  let videoId: string;

  if (isWatchPath && watchV) {
    const cleanV = watchV.replace(/[^a-zA-Z0-9_-]/g, '');
    canonicalUrl = `https://www.facebook.com/watch/?v=${encodeURIComponent(watchV)}`;
    videoId = cleanV ? `fb_${cleanV}` : makeHashId(canonicalUrl);
  } else if (numericVideoMatch?.[1]) {
    const cleanPath = path.replace(/\/+$/, '');
    canonicalUrl = `https://www.facebook.com${cleanPath}`;
    videoId = `fb_${numericVideoMatch[1]}`;
  } else if (isFbWatch) {
    const slug = path.replace(/^\/+|\/+$/g, '');
    canonicalUrl = `https://fb.watch/${slug}/`;
    const safeSlug = slug.replace(/[^a-zA-Z0-9_-]/g, '');
    videoId =
      safeSlug.length >= 4 && safeSlug.length <= 32
        ? `fb_w_${safeSlug}`
        : makeHashId(canonicalUrl);
  } else if (shareMatch) {
    const shareType = shareMatch[1].toLowerCase();
    const token = shareMatch[2];
    canonicalUrl = `https://www.facebook.com/share/${shareType}/${token}`;
    const safeToken = token.replace(/[^a-zA-Z0-9_-]/g, '');
    videoId =
      safeToken.length >= 4 && safeToken.length <= 40
        ? `fb_s${shareType}_${safeToken}`
        : makeHashId(canonicalUrl);
  } else if (isPermalinkPath && storyFbid) {
    const qs = new URLSearchParams({ story_fbid: storyFbid });
    if (pageIdParam) qs.set('id', pageIdParam);
    canonicalUrl = `https://www.facebook.com/permalink.php?${qs.toString()}`;
    const cleanFbid = storyFbid.replace(/[^a-zA-Z0-9_-]/g, '');
    videoId =
      cleanFbid.length >= 4 && cleanFbid.length <= 32
        ? `fb_${cleanFbid}`
        : makeHashId(canonicalUrl);
  } else {
    const cleanPath = path.replace(/\/+$/, '');
    canonicalUrl = `https://www.facebook.com${cleanPath}`;
    const rawSlug = (postsMatch?.[1] ?? cleanPath).replace(/[^a-zA-Z0-9_-]/g, '');
    videoId =
      rawSlug.length >= 4 && rawSlug.length <= 36
        ? `fb_${rawSlug}`
        : makeHashId(canonicalUrl);
  }

  return {
    canonicalUrl,
    videoId,
  };
}

export interface ExistingFacebookDbRow {
  video_id: string;
  series_name: string | null;
  detected_genre?: string | null;
  channel_id?: string | null;
  episode_label?: string | null;
  episode_number: number | null;
  thumbnail_url?: string | null;
  source_hub_url?: string | null;
}

export interface DeltaIncomingEpisode {
  videoId: string;
  unifiedSeriesTitle: string;
  unifiedSeriesSlug: string;
  episodeLabel: string;
  episodeNumber: number | null;
  userPrefix: string;
  thumbnailUrl: string | null;
  ogDescription: string | null;
  finalUrl: string;
  durationSeconds: number;
}

/**
 * Chuẩn hóa & gom nhóm tên bộ phim cho cả lô (batch) tập Facebook:
 * - Cắt bỏ disclaimer AI, phần mô tả cốt truyện ("Bộ phim lấy bối cảnh...") và hậu tố mùa/tập/trạng thái.
 * - Các tập có tiêu đề ngắn/nhãn phụ rơi vào `INVALID_SERIES_TITLES` (`(tiếp)`, `(END)`, `(Full)`...)
 *   tuyệt đối không tự tách thành thẻ riêng mà kế thừa tên phim sạch chung của cả lô (hoặc `fallbackBatchTitle`).
 */
export function resolveFacebookBatchSeriesTitles(
  rawTitles: Array<string | null | undefined>,
  fallbackBatchTitle?: string | null,
): string[] {
  const isPlaceholder = (t: string | undefined | null) =>
    !t ||
    t === 'Video Facebook chưa phân loại' ||
    t === 'Phim Facebook (Chưa rõ tên)' ||
    t === 'Bộ phim Facebook' ||
    isInvalidSeriesTitle(t);

  const cleanedPerItem = rawTitles.map((raw) => {
    const c = extractCleanSeriesName(raw);
    return isPlaceholder(c) ? '' : c;
  });

  const cleanFallback = extractCleanSeriesName(fallbackBatchTitle);
  const counts = new Map<string, { display: string; count: number }>();
  let validTotal = 0;

  for (const cand of cleanedPerItem) {
    if (!cand) continue;
    const slug = normalizeSeriesSlug(cand);
    if (!slug) continue;
    validTotal += 1;
    const prev = counts.get(slug);
    if (prev) prev.count += 1;
    else counts.set(slug, { display: cand, count: 1 });
  }

  const sortedVotes = Array.from(counts.values()).sort(
    (a, b) => b.count - a.count || b.display.length - a.display.length,
  );
  const batchMajority =
    (sortedVotes.length > 0 &&
    (sortedVotes.length === 1 || sortedVotes[0].count >= validTotal * 0.5)
      ? sortedVotes[0].display
      : '') ||
    (!isPlaceholder(cleanFallback) ? cleanFallback : '') ||
    'Video Facebook chưa phân loại';

  return cleanedPerItem.map((c) => c || batchMajority);
}

/**
 * SMART DELTA SYNC:
 * - Tập đã có sẵn trong DB (`existingByVideoId.has(videoId)`): GIỮ NGUYÊN 100% metadata Admin đã chỉnh
 *   (`series_name`, `detected_genre`, `channel_id`, `episode_label`, `thumbnail_url`), KHÔNG ghi đè.
 * - Tập mới chưa có trong DB: tự động kế thừa `series_name`, `detected_genre`, `channel_id`, `thumbnail_url`
 *   và `source_hub_url` từ các tập sẵn có của cùng bộ phim đó.
 */
export function planSmartDeltaFacebookRows(params: {
  incoming: DeltaIncomingEpisode[];
  existingRows: ExistingFacebookDbRow[];
  fallbackChannelId: string;
  fallbackGenre: string | null;
  fallbackPlaylistId: string | null;
  fallbackYoutubeThumb: string | null;
  thumbBySeriesSlug: Map<string, string>;
  sourceHubUrl: string | null;
  resolvedUserId: string;
  mergeWithYoutube: boolean;
  nowIso: string;
  baseTimeMs: number;
}): {
  newRowsToInsert: Array<Record<string, unknown>>;
  preservedExistingIds: string[];
  newSeriesNames: string[];
} {
  const existingByVideoId = new Map<string, ExistingFacebookDbRow>();
  const seriesDefaultsBySlug = new Map<
    string,
    {
      seriesName: string;
      detectedGenre: string | null;
      channelId: string | null;
      thumbnailUrl: string | null;
      sourceHubUrl: string | null;
    }
  >();

  for (const row of params.existingRows) {
    existingByVideoId.set(row.video_id, row);
    const sName = (row.series_name || '').trim();
    if (!sName) continue;
    const slug = normalizeSeriesSlug(sName);
    if (!slug) continue;

    const cleanGenre =
      row.detected_genre && row.detected_genre.toLowerCase() !== 'chung'
        ? row.detected_genre.trim()
        : null;
    const cleanChannel = row.channel_id?.trim() || null;
    const cleanThumb = row.thumbnail_url?.trim() || null;
    const cleanHub = row.source_hub_url?.trim() || null;

    const cur = seriesDefaultsBySlug.get(slug);
    if (!cur) {
      seriesDefaultsBySlug.set(slug, {
        seriesName: sName,
        detectedGenre: cleanGenre,
        channelId: cleanChannel,
        thumbnailUrl: cleanThumb,
        sourceHubUrl: cleanHub,
      });
    } else {
      if (!cur.detectedGenre && cleanGenre) cur.detectedGenre = cleanGenre;
      if (!cur.channelId && cleanChannel) cur.channelId = cleanChannel;
      if (!cur.thumbnailUrl && cleanThumb) cur.thumbnailUrl = cleanThumb;
      if (!cur.sourceHubUrl && cleanHub) cur.sourceHubUrl = cleanHub;
    }
  }

  const preservedExistingIds: string[] = [];
  const newRowsToInsert: Array<Record<string, unknown>> = [];
  const newSeriesNameSet = new Set<string>();

  params.incoming.forEach((entry, idx) => {
    if (existingByVideoId.has(entry.videoId)) {
      preservedExistingIds.push(entry.videoId);
      return;
    }

    const inherited = seriesDefaultsBySlug.get(entry.unifiedSeriesSlug);
    const effectiveSeriesName =
      inherited?.seriesName || entry.unifiedSeriesTitle;
    const effectiveGenre = inherited?.detectedGenre || params.fallbackGenre || null;
    const effectiveChannelId =
      inherited?.channelId || params.fallbackChannelId;
    const effectiveThumb =
      entry.thumbnailUrl ||
      inherited?.thumbnailUrl ||
      params.thumbBySeriesSlug.get(entry.unifiedSeriesSlug) ||
      params.fallbackYoutubeThumb ||
      null;
    const effectiveHubUrl =
      params.sourceHubUrl || inherited?.sourceHubUrl || null;

    const safeSeriesName =
      sanitizePlainText(effectiveSeriesName, 200) ||
      'Video Facebook chưa phân loại';
    const persistedLabel =
      sanitizePlainText(
        entry.episodeLabel || `Tập ${entry.episodeNumber ?? idx + 1}`,
        60,
      ) || `Tập ${entry.episodeNumber ?? idx + 1}`;
    const rawDisplayTitle = entry.episodeLabel
      ? `${safeSeriesName} — ${persistedLabel}`
      : entry.userPrefix &&
          cleanSeriesTitleFromMetadata(entry.userPrefix).length >= 3
        ? entry.userPrefix
        : `${safeSeriesName} — Tập ${entry.episodeNumber ?? idx + 1}`;
    const displayTitle =
      sanitizePlainText(rawDisplayTitle, 260) || safeSeriesName;
    const safeDescription = sanitizePlainText(
      entry.ogDescription || `Nguồn Facebook: ${entry.finalUrl}`,
      600,
    );

    newSeriesNameSet.add(safeSeriesName);

    newRowsToInsert.push({
      video_id: entry.videoId,
      channel_id: effectiveChannelId,
      title: displayTitle,
      description: safeDescription,
      thumbnail_url: effectiveThumb,
      published_at: new Date(params.baseTimeMs + idx * 1000).toISOString(),
      duration_seconds: entry.durationSeconds || 0,
      is_short: false,
      video_type: 'episode',
      detected_genre: effectiveGenre,
      series_name: safeSeriesName,
      episode_number: entry.episodeNumber ?? idx + 1,
      episode_label: persistedLabel,
      playlist_position: entry.episodeNumber ?? idx + 1,
      youtube_playlist_id: params.fallbackPlaylistId,
      is_manual_tag: Boolean(effectiveGenre),
      source_platform: 'facebook',
      external_url: entry.finalUrl,
      source_hub_url: effectiveHubUrl,
      imported_by_user_id: params.resolvedUserId,
      merge_with_youtube: params.mergeWithYoutube,
      created_at: params.nowIso,
    });
  });

  return {
    newRowsToInsert,
    preservedExistingIds,
    newSeriesNames: Array.from(newSeriesNameSet),
  };
}

/**
 * POST /api/videos/import-facebook — Nhập hàng loạt link video Facebook với Smart Delta Sync + tự động bóc OG Metadata + gom bộ thông minh.
 */
export async function POST(request: Request) {
  let body: {
    items?: ImportFacebookItemInput[];
    targetSeriesTitle?: string;
    targetChannelId?: string;
    category?: string;
    sourcePageUrl?: string;
    userId?: string;
  };

  try {
    body = (await request.json()) as typeof body;
  } catch {
    return withCors(
      NextResponse.json({ error: 'Dữ liệu JSON không hợp lệ.' }, { status: 400 }),
    );
  }

  // 1. Xác thực quyền Admin qua server-side guard `requireAdmin(request)` (403 Forbidden ngay nếu không phải Admin)
  let resolvedUserId: string | null = null;
  const authHeader = request.headers.get('authorization') ?? '';
  const bearerToken = authHeader.toLowerCase().startsWith('bearer ')
    ? authHeader.slice(7).trim()
    : '';
  const cronSecret = process.env.CRON_SECRET?.trim();

  if (
    cronSecret &&
    bearerToken &&
    safeCompareSecret(bearerToken, cronSecret) &&
    body.userId?.trim()
  ) {
    resolvedUserId = body.userId.trim();
  } else {
    const adminGuard = await requireAdmin(request);
    if (!adminGuard.ok) {
      return withCors(adminGuard.response);
    }
    resolvedUserId = adminGuard.userId;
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

  const invalidLinks: Array<{ url: string; reason: string }> = [];

  for (const item of rawItems.slice(0, 150)) {
    const urlStr = typeof item?.url === 'string' ? item.url.trim() : '';
    if (!urlStr) continue;
    const normalized = normalizeFacebookVideoUrl(urlStr);
    if (!normalized) {
      invalidLinks.push({
        url: urlStr,
        reason: 'Định dạng link Facebook không hợp lệ hoặc không phải link video',
      });
      continue;
    }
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
            'Không tìm thấy link video Facebook hợp lệ (/videos/, /watch/, /reel/, /reels/, /video.php, /share/v/, /share/r/, /share/p/, fb.com hoặc fb.watch).',
          failedLinks: invalidLinks,
        },
        { status: 400 },
      ),
    );
  }

  // 3. BẮT BUỘC tự động scan từng URL Facebook theo lô concurrency = 5 (kèm tự retry 1 lần)
  // để tránh Facebook rate-limit khi nhập hàng loạt 40+ link cùng lúc
  const itemsList = Array.from(deduped.values());
  const totalSubmitted = itemsList.length + invalidLinks.length;
  const failedLinks: Array<{ url: string; reason: string }> = [...invalidLinks];

  type EnrichedFbItem = (typeof itemsList)[number] & {
    index: number;
    finalUrl: string;
    thumbnailUrl: string | null;
    authorName: string | null;
    ogTitle: string | null;
    ogDescription: string | null;
    ogOk: boolean;
  };

  const rawEnriched: EnrichedFbItem[] = [];
  const BATCH_SIZE = 5;

  for (let start = 0; start < itemsList.length; start += BATCH_SIZE) {
    const chunk = itemsList.slice(start, start + BATCH_SIZE);
    const chunkResults = await Promise.all(
      chunk.map(async (entry, offset) => {
        const idx = start + offset;
        const og = await fetchFacebookOpenGraphMetadata(entry.canonicalUrl);
        const finalUrl = og.finalUrl || entry.canonicalUrl;

        // Nếu link rút gọn (fb.watch / share/v) redirect sang URL chứa ID số thật -> nâng cấp videoId chuẩn fb_<id>
        let resolvedVideoId = entry.videoId;
        if (!/^fb_\d{5,25}$/.test(resolvedVideoId)) {
          const redirectedNorm = normalizeFacebookVideoUrl(finalUrl);
          if (redirectedNorm && /^fb_\d{5,25}$/.test(redirectedNorm.videoId)) {
            resolvedVideoId = redirectedNorm.videoId;
          }
        }

        const thumbnailUrl = og.ogImage || entry.bookmarkletThumb || null;
        const authorName =
          sanitizeFacebookAuthorName(entry.bookmarkletAuthor) ||
          sanitizeFacebookAuthorName(og.authorName) ||
          extractFanpageNameFromOgTitle(og.ogTitle) ||
          null;
        const ogTitle = og.ogTitle ?? null;
        const ogDescription = og.ogDescription ?? null;

        if (!og.ok && !entry.userPrefix && !thumbnailUrl) {
          failedLinks.push({
            url: entry.canonicalUrl,
            reason:
              og.errorReason ||
              'Facebook chặn hoặc không trả về thông tin bài đăng',
          });
        }

        return {
          index: idx,
          ...entry,
          videoId: resolvedVideoId,
          finalUrl,
          thumbnailUrl,
          authorName,
          ogTitle,
          ogDescription,
          ogOk: og.ok,
        };
      }),
    );
    rawEnriched.push(...chunkResults);
  }

  // Lọc trùng lần 2 theo videoId sau khi đã giải mã redirect (tránh 2 link fb.watch & reel trỏ cùng 1 video gây lỗi UPSERT)
  const enrichedByVideoId = new Map<string, EnrichedFbItem>();
  for (const item of rawEnriched) {
    if (!enrichedByVideoId.has(item.videoId)) {
      enrichedByVideoId.set(item.videoId, item);
    }
  }
  const enrichedItems = Array.from(enrichedByVideoId.values());

  const admin = createAdminClient();

  // Tải danh sách phim Facebook hiện có của user trong DB để Smart Delta Sync (giữ nguyên metadata cũ, kế thừa cho tập mới) & tính báo cáo độ phủ
  let existingFbRows: ExistingFacebookDbRow[] = [];
  const withHubRes = await admin
    .from('videos')
    .select(
      'video_id, series_name, detected_genre, channel_id, episode_label, episode_number, thumbnail_url, source_hub_url',
    )
    .eq('source_platform', 'facebook')
    .eq('imported_by_user_id', resolvedUserId)
    .limit(2000);

  if (!withHubRes.error) {
    existingFbRows = (withHubRes.data ?? []) as unknown as ExistingFacebookDbRow[];
  } else {
    const fallbackRes = await admin
      .from('videos')
      .select(
        'video_id, series_name, detected_genre, channel_id, episode_label, episode_number, thumbnail_url',
      )
      .eq('source_platform', 'facebook')
      .eq('imported_by_user_id', resolvedUserId)
      .limit(2000);
    existingFbRows = (fallbackRes.data ?? []) as unknown as ExistingFacebookDbRow[];
  }

  const existingSeriesTitles = Array.from(
    new Set(
      existingFbRows
        .map((r) => (r.series_name || '').trim())
        .filter(
          (t) =>
            t.length >= 3 &&
            t !== 'Video Facebook chưa phân loại' &&
            t !== 'Phim Facebook (Chưa rõ tên)' &&
            t !== 'Bộ phim Facebook',
        ),
    ),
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
      authorName: it.authorName,
    }),
  );

  const needsAiRefine =
    !optionalTargetSeries &&
    (enrichedItems.length >= 2 ||
      regexParsed.some(
        (r) =>
          r.seriesTitle === 'Video Facebook chưa phân loại' ||
          r.seriesTitle === 'Bộ phim Facebook',
      ));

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

  // Gom nhóm nhất quán theo normalized_series_title + Majority Vote trong cùng lô + So khớp tiền tố thông minh với bộ phim đã có trong DB
  // TUYỆT ĐỐI không nhận tiêu đề chuyên mục ("Tình Báo Hàng Ngày"...), nhãn trạng thái ("(tiếp)", "(END)") hay tên Fanpage ("Mễ Lạc Review") làm tên phim
  const authorSlugsInBatch = new Set(
    enrichedItems
      .map((it) => (it.authorName ? normalizeSeriesSlug(it.authorName) : ''))
      .filter((s) => s.length >= 2),
  );
  const isPlaceholderOrGeneric = (t: string | undefined | null) =>
    !t ||
    t === 'Video Facebook chưa phân loại' ||
    t === 'Phim Facebook (Chưa rõ tên)' ||
    t === 'Bộ phim Facebook' ||
    isGenericFbHeader(t) ||
    isInvalidSeriesTitle(t) ||
    authorSlugsInBatch.has(normalizeSeriesSlug(t));

  // Tính Majority Vote trên các tiêu đề sạch hợp lệ trong lô hiện tại (dùng để cứu các tập bị dính "(tiếp)" / "(END)" / rỗng)
  let batchMajorityTitle: string | null = null;
  if (!optionalTargetSeries && enrichedItems.length >= 2) {
    const counts = new Map<string, { display: string; count: number }>();
    let validTotal = 0;
    for (let idx = 0; idx < enrichedItems.length; idx += 1) {
      const it = enrichedItems[idx];
      const aiItem = aiParsedMap.get(it.index);
      const rxItem = regexParsed[idx];
      const rawCand =
        (!isPlaceholderOrGeneric(aiItem?.seriesTitle) ? aiItem!.seriesTitle : '') ||
        (!isPlaceholderOrGeneric(rxItem.seriesTitle) ? rxItem.seriesTitle : '');
      const cand = extractCleanSeriesName(rawCand);
      if (!cand || isPlaceholderOrGeneric(cand)) continue;
      const slug = normalizeSeriesSlug(cand);
      if (!slug) continue;
      validTotal += 1;
      const prev = counts.get(slug);
      if (prev) prev.count += 1;
      else counts.set(slug, { display: cand, count: 1 });
    }
    const sortedVotes = Array.from(counts.values()).sort(
      (a, b) => b.count - a.count || b.display.length - a.display.length,
    );
    if (
      sortedVotes.length > 0 &&
      (sortedVotes.length === 1 || sortedVotes[0].count >= validTotal * 0.5)
    ) {
      batchMajorityTitle = sortedVotes[0].display;
    }
  }

  const canonicalSeriesBySlug = new Map<string, string>();
  const batchCanonicalTitles: string[] = [...existingSeriesTitles];

  const resolvedItems = enrichedItems.map((it, idx) => {
    const aiItem = aiParsedMap.get(it.index);
    const rxItem = regexParsed[idx];

    const aiClean = extractCleanSeriesName(aiItem?.seriesTitle);
    const rxClean = extractCleanSeriesName(rxItem.seriesTitle);

    const rawCandidate =
      optionalTargetSeries ||
      (!isPlaceholderOrGeneric(aiClean) ? aiClean : '') ||
      (!isPlaceholderOrGeneric(rxClean) ? rxClean : '') ||
      batchMajorityTitle ||
      'Video Facebook chưa phân loại';

    const cleanedCandidate =
      optionalTargetSeries ||
      (rawCandidate === 'Video Facebook chưa phân loại'
        ? rawCandidate
        : extractCleanSeriesName(
            cleanSeriesTitleFromMetadata(rawCandidate) || rawCandidate,
          ) || rawCandidate);

    // Ưu tiên khớp vào bộ phim đã có trong DB / đã xuất hiện trong lô (khớp chính xác, >= 80% từ khóa hoặc tiền tố >= 18 ký tự)
    const matchedCanonical =
      optionalTargetSeries ||
      (cleanedCandidate === 'Video Facebook chưa phân loại'
        ? cleanedCandidate
        : matchExistingSeriesTitle(cleanedCandidate, batchCanonicalTitles) ||
          cleanedCandidate);

    const slug =
      normalizeSeriesSlug(matchedCanonical) || 'video-facebook-chua-phan-loai';
    if (!canonicalSeriesBySlug.has(slug)) {
      canonicalSeriesBySlug.set(slug, matchedCanonical);
      if (
        matchedCanonical !== 'Video Facebook chưa phân loại' &&
        !batchCanonicalTitles.includes(matchedCanonical)
      ) {
        batchCanonicalTitles.push(matchedCanonical);
      }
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

  // Kế thừa ảnh bìa từ bất kỳ tập nào đã có ảnh trong cùng bộ phim (ưu tiên tập cùng lô -> tập cũ trong DB cùng bộ)
  // Đồng thời tự động tải & lưu ảnh CDN tạm của Facebook (`fbcdn.net`) sang Supabase Storage (`thumbnails`) vĩnh viễn!
  const thumbBySeriesSlug = new Map<string, string>();
  for (const r of resolvedItems) {
    if (r.thumbnailUrl && !thumbBySeriesSlug.has(r.unifiedSeriesSlug)) {
      thumbBySeriesSlug.set(r.unifiedSeriesSlug, r.thumbnailUrl);
    }
  }
  for (const existing of existingFbRows) {
    if (!existing.series_name || !existing.thumbnail_url) continue;
    const existingSlug = normalizeSeriesSlug(existing.series_name);
    if (existingSlug && !thumbBySeriesSlug.has(existingSlug)) {
      thumbBySeriesSlug.set(existingSlug, existing.thumbnail_url);
    }
  }

  // Persist mỗi ảnh bìa đại diện bộ phim lên Supabase Storage 1 lần duy nhất (chạy song song theo bộ)
  await Promise.all(
    Array.from(thumbBySeriesSlug.entries()).map(async ([slug, rawThumb]) => {
      const permanentUrl = await persistThumbnailToStorage(rawThumb, slug);
      if (permanentUrl) {
        thumbBySeriesSlug.set(slug, permanentUrl);
      }
    }),
  );

  // Đồng bộ URL ảnh vĩnh viễn cho các tập trong lô (tránh lưu lại link fbcdn.net tạm thời)
  for (const r of resolvedItems) {
    const persistedSeriesThumb = thumbBySeriesSlug.get(r.unifiedSeriesSlug);
    if (persistedSeriesThumb) {
      r.thumbnailUrl = persistedSeriesThumb;
    }
  }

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
  const cleanSourceHubUrl =
    typeof body.sourcePageUrl === 'string' &&
    /^https?:\/\//i.test(body.sourcePageUrl.trim())
      ? body.sourcePageUrl.trim()
      : null;

  // SMART DELTA SYNC: chỉ chèn tập mới (tự động kế thừa series_name, detected_genre, channel_id, thumbnail_url, source_hub_url từ tập cũ cùng bộ),
  // giữ nguyên 100% metadata Admin đã chỉnh tay trên các tập đã tồn tại trong DB!
  const deltaPlan = planSmartDeltaFacebookRows({
    incoming: sortedResolved,
    existingRows: existingFbRows,
    fallbackChannelId: targetChannelId!,
    fallbackGenre: matchedGenre || null,
    fallbackPlaylistId: matchedPlaylistId,
    fallbackYoutubeThumb: matchedYoutubeThumb,
    thumbBySeriesSlug,
    sourceHubUrl: cleanSourceHubUrl,
    resolvedUserId,
    mergeWithYoutube: Boolean(optionalTargetSeries && matchedPlaylistId),
    nowIso,
    baseTimeMs,
  });

  const rowsToUpsert = deltaPlan.newRowsToInsert;
  const preservedExistingIds = deltaPlan.preservedExistingIds;
  const preservedIdSet = new Set(preservedExistingIds);

  // UPSERT an toàn + BẮT BUỘC kiểm tra dữ liệu thực sự đã lưu trong Supabase qua .select()
  let warning: string | null = null;
  const droppedCols = new Set<string>();
  let upsertOk = rowsToUpsert.length === 0;
  let lastErrorMsg = '';
  let savedRows: Array<{
    video_id: string;
    episode_label?: string | null;
    series_name?: string | null;
    episode_number?: number | null;
  }> = [];

  if (rowsToUpsert.length > 0) {
    for (let attempt = 0; attempt < 6; attempt += 1) {
      const cleanRows = rowsToUpsert.map((row) => {
        const copy: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(row)) {
          if (!droppedCols.has(k)) copy[k] = v;
        }
        return copy;
      });

      const selectCols = ['video_id', 'series_name', 'episode_number']
        .concat(droppedCols.has('episode_label') ? [] : ['episode_label'])
        .join(', ');

      const res = await admin
        .from('videos')
        .upsert(cleanRows as never, { onConflict: 'video_id' })
        .select(selectCols);

      if (!res.error) {
        upsertOk = true;
        savedRows = (res.data ?? []) as unknown as typeof savedRows;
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

  // Đối chiếu từng bản ghi mới đã lưu thành công trong DB (bỏ qua các tập cũ đã được Smart Delta Sync giữ nguyên)
  const savedIdSet = new Set(savedRows.map((r) => r.video_id));
  const failedUrlSet = new Set(failedLinks.map((f) => f.url));
  for (const entry of sortedResolved) {
    if (preservedIdSet.has(entry.videoId)) continue;
    if (!savedIdSet.has(entry.videoId) && !failedUrlSet.has(entry.canonicalUrl)) {
      failedLinks.push({
        url: entry.canonicalUrl,
        reason: 'Bản ghi không được xác nhận lưu trong cơ sở dữ liệu',
      });
      failedUrlSet.add(entry.canonicalUrl);
    }
  }

  const actuallySavedCount = savedRows.length;
  const skippedExistingCount = preservedExistingIds.length;

  // Xây dựng báo cáo độ phủ (Phát hiện trùng nhãn & khuyết mùa/tập) cho từng bộ phim bị ảnh hưởng
  const uniqueSeriesNames = Array.from(
    new Set(
      deltaPlan.newSeriesNames.length > 0
        ? deltaPlan.newSeriesNames
        : sortedResolved.map((r) => r.unifiedSeriesTitle),
    ),
  );

  const seriesReports: SeriesCoverageReport[] = uniqueSeriesNames.map(
    (seriesTitle) => {
      const targetSlug = normalizeSeriesSlug(seriesTitle);
      const mergedByVideoId = new Map<
        string,
        { episodeLabel: string | null; episodeNumber: number | null }
      >();

      for (const existing of existingFbRows) {
        if (
          existing.series_name &&
          normalizeSeriesSlug(existing.series_name) === targetSlug
        ) {
          mergedByVideoId.set(existing.video_id, {
            episodeLabel: existing.episode_label ?? null,
            episodeNumber: existing.episode_number,
          });
        }
      }

      for (const saved of savedRows) {
        const savedSeries = saved.series_name || seriesTitle;
        if (normalizeSeriesSlug(savedSeries) === targetSlug) {
          mergedByVideoId.set(saved.video_id, {
            episodeLabel: saved.episode_label ?? null,
            episodeNumber: saved.episode_number ?? null,
          });
        }
      }

      return analyzeSeriesCoverage(
        seriesTitle,
        Array.from(mergedByVideoId.values()),
      );
    },
  );

  const primaryReport = seriesReports[0] ?? null;
  const report = {
    totalSubmitted,
    importedCount: actuallySavedCount,
    newEpisodesCount: actuallySavedCount,
    skippedExistingCount,
    primarySeriesTitle: primaryReport?.seriesTitle ?? uniqueSeriesNames[0] ?? null,
    unitLabel: primaryReport?.unitLabel ?? ('Mùa' as const),
    failedLinks,
    duplicateLabels: primaryReport?.duplicateLabels ?? [],
    missingNumbers: primaryReport?.missingNumbers ?? [],
    seriesReports,
  };

  // Tạo câu tóm tắt trực quan rõ ràng: Đã quét X link -> Thêm mới Y tập, Bỏ qua Z tập đã có
  const seriesSuffix =
    uniqueSeriesNames.length === 1
      ? ` vào bộ "${uniqueSeriesNames[0]}"`
      : uniqueSeriesNames.length > 1
        ? ` (${uniqueSeriesNames.length} bộ phim)`
        : '';
  const failedSuffix =
    failedLinks.length > 0 ? ` • ${failedLinks.length} link lỗi` : '';
  const summaryMessage = `Đã quét ${totalSubmitted} link → Thêm mới ${actuallySavedCount} tập, Bỏ qua ${skippedExistingCount} tập đã có${seriesSuffix}${failedSuffix}.`;

  const workspace = await loadWorkspaceDataForUser(resolvedUserId).catch(
    () => null,
  );

  return withCors(
    NextResponse.json({
      ok: true,
      importedCount: actuallySavedCount,
      newEpisodesCount: actuallySavedCount,
      skippedExistingCount,
      savedVideos: savedRows,
      seriesNames: uniqueSeriesNames,
      summaryMessage,
      warning,
      report,
      channels: workspace?.channels,
      videos: workspace?.videos,
    }),
  );
}
