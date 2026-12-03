import { createAdminClient } from '@/lib/supabase/server';
import {
  UNASSIGNED_CATEGORY_LABEL,
  computeChannelHotnessBaselines,
  computeVideoHotness,
  normalizeHotBadge,
  type ChannelWithSelection,
  type CinemaVideoItem,
  type PrimaryGenreTag,
  type UserCategoryItem,
} from '@/types/workspace';
import type { GenreTag, HotBadge, UserSeriesStatus } from '@/types/database';

const DB_FETCH_BATCH_SIZE = 1000;

export interface LoadedWorkspaceData {
  channels: ChannelWithSelection[];
  categories: UserCategoryItem[];
  videos: CinemaVideoItem[];
  seriesStatuses: Record<string, UserSeriesStatus>;
  watchLaterIds: string[];
  totalVideosCount: number;
  hasMoreVideos: boolean;
  lastSyncedAt: string | null;
}

function normalizeDynamicTags(
  assignedCategories: string[] | null | undefined,
  genreTags: string[] | null | undefined,
  fallbackSingle: string | null | undefined,
): PrimaryGenreTag[] {
  const source =
    Array.isArray(assignedCategories) && assignedCategories.length > 0
      ? assignedCategories
      : Array.isArray(genreTags) && genreTags.length > 0
        ? genreTags
        : fallbackSingle
          ? [fallbackSingle]
          : [];

  const validSet = new Set<PrimaryGenreTag>();
  for (const raw of source) {
    const clean = typeof raw === 'string' ? raw.trim() : '';
    if (!clean) continue;
    validSet.add(clean === '2D' ? 'HH2D' : clean);
  }
  if (validSet.size === 0) {
    validSet.add(UNASSIGNED_CATEGORY_LABEL);
  }
  return Array.from(validSet);
}

interface RawVideoRow {
  video_id: string;
  channel_id: string;
  title: string;
  description?: string | null;
  thumbnail_url: string | null;
  published_at: string;
  duration_seconds: number;
  is_short: boolean;
  video_type: CinemaVideoItem['video_type'];
  detected_genre: CinemaVideoItem['detected_genre'];
  series_name: string | null;
  episode_number: number | null;
  episode_label?: string | null;
  ai_summary?: string | null;
  is_manual_tag?: boolean;
  is_theatrical_movie?: boolean | null;
  theatrical_release_year?: number | null;
  cinema_format?: CinemaVideoItem['cinema_format'];
  cinema_genres?: string[] | null;
  is_unavailable?: boolean | null;
  youtube_playlist_id?: string | null;
  playlist_position?: number | null;
  view_count?: number | null;
  like_count?: number | null;
  comment_count?: number | null;
  hot_badge?: HotBadge;
  hot_score?: number | null;
  is_upcoming?: boolean | null;
  scheduled_start_at?: string | null;
  source_platform?: 'youtube' | 'facebook' | null;
  external_url?: string | null;
  source_hub_url?: string | null;
  imported_by_user_id?: string | null;
  merge_with_youtube?: boolean | null;
  created_at: string;
}

// Chỉ SELECT các cột nhẹ cần thiết cho lưới thẻ phim ngoài màn hình chính
// (loại bỏ cột nặng như description, ai_summary, insight_data; chỉ tải chi tiết khi mở TheaterStage)
const DESIRED_VIDEO_COLUMNS = [
  'video_id',
  'channel_id',
  'title',
  'thumbnail_url',
  'published_at',
  'duration_seconds',
  'is_short',
  'video_type',
  'detected_genre',
  'series_name',
  'episode_number',
  'episode_label',
  'is_manual_tag',
  'is_theatrical_movie',
  'theatrical_release_year',
  'cinema_format',
  'cinema_genres',
  'is_unavailable',
  'youtube_playlist_id',
  'playlist_position',
  'view_count',
  'like_count',
  'comment_count',
  'hot_badge',
  'hot_score',
  'is_upcoming',
  'scheduled_start_at',
  'source_platform',
  'external_url',
  'source_hub_url',
  'imported_by_user_id',
  'merge_with_youtube',
  'created_at',
] as const;

// Cache các cột chưa tồn tại trên DB thực tế để chỉ lược bỏ ĐÚNG cột thiếu (tuyệt đối không bỏ nhầm view_count / youtube_playlist_id / hot_badge)
const missingVideoColumnsCache = new Set<string>();

function extractMissingColumn(errorMessage?: string | null): string | null {
  if (!errorMessage) return null;
  const m1 = errorMessage.match(/column\s+(?:[a-zA-Z0-9_]+\.)?([a-zA-Z0-9_]+)\s+does\s+not\s+exist/i);
  if (m1?.[1]) return m1[1];
  const m2 = errorMessage.match(/Could not find the\s+['"]([a-zA-Z0-9_]+)['"]\s+column/i);
  if (m2?.[1]) return m2[1];
  return null;
}

function buildAvailableVideoSelect(): string {
  return DESIRED_VIDEO_COLUMNS.filter(
    (col) => !missingVideoColumnsCache.has(col),
  ).join(', ');
}

/**
 * Tải KHÔNG GIỚI HẠN toàn bộ kho Phim Chiếu Rạp đã xác minh (`is_theatrical_movie = true` hoặc `[CHIẾU RẠP]`)
 * theo từng lô 1.000 dòng (`.range(from, to)`), hoàn toàn độc lập với danh sách kênh Đã đăng ký.
 */
async function fetchGlobalTheatricalVideos(
  admin: ReturnType<typeof createAdminClient>,
): Promise<RawVideoRow[]> {
  const allRows: RawVideoRow[] = [];
  let from = 0;

  while (true) {
    const to = from + DB_FETCH_BATCH_SIZE - 1;
    let batchData: RawVideoRow[] | null = null;

    for (let attempt = 0; attempt < 12; attempt += 1) {
      const selectStr = buildAvailableVideoSelect();
      const hasTheatricalCol = !missingVideoColumnsCache.has(
        'is_theatrical_movie',
      );

      const baseQuery = admin.from('videos').select(selectStr);
      const filteredQuery = hasTheatricalCol
        ? baseQuery.or(
            'is_theatrical_movie.eq.true,series_name.ilike.%[CHIẾU RẠP]%',
          )
        : baseQuery.ilike('series_name', '%[CHIẾU RẠP]%');

      const res = await filteredQuery
        .order('published_at', { ascending: false })
        .range(from, to);

      if (!res.error) {
        batchData = (res.data ?? []) as unknown as RawVideoRow[];
        break;
      }

      const missingCol = extractMissingColumn(res.error.message);
      if (missingCol && !missingVideoColumnsCache.has(missingCol)) {
        missingVideoColumnsCache.add(missingCol);
        continue;
      }
      break;
    }

    if (!batchData) break;
    allRows.push(...batchData);
    if (batchData.length < DB_FETCH_BATCH_SIZE) break;
    from += DB_FETCH_BATCH_SIZE;
  }

  return allRows;
}

/**
 * Tính nhãn thể loại hiển thị cho từng video:
 * - Video nguồn Facebook (`source_platform === 'facebook'`): ưu tiên lấy trực tiếp `detected_genre` / `category`
 *   đã lưu trên video (nếu khác rỗng và khác 'Chung'), TUYỆT ĐỐI không ánh xạ qua `user_channels.assigned_categories`
 *   của YouTube (tránh bị rơi về '' / 'Chung').
 * - Video YouTube: áp dụng đúng quy tắc Multi-User Dynamic Categories theo `user_channels.assigned_categories`.
 */
export function resolveVideoGenreForUser(
  rawDetectedGenre: string | null | undefined,
  sourcePlatform: string | null | undefined,
  userChannelTags: string[] | undefined,
): string {
  const normalizedRaw =
    String(rawDetectedGenre ?? '').trim() === '2D'
      ? 'HH2D'
      : String(rawDetectedGenre ?? '').trim();

  if (sourcePlatform === 'facebook') {
    if (normalizedRaw && normalizedRaw.toLowerCase() !== 'chung') {
      return normalizedRaw;
    }
    return '';
  }

  if (userChannelTags === undefined) return '';
  if (userChannelTags.length === 0) return '';
  if (userChannelTags.length === 1) return userChannelTags[0];
  if (
    normalizedRaw &&
    userChannelTags.some(
      (t) => t.toLowerCase() === normalizedRaw.toLowerCase(),
    )
  ) {
    return (
      userChannelTags.find(
        (t) => t.toLowerCase() === normalizedRaw.toLowerCase(),
      ) ?? userChannelTags[0]
    );
  }
  return userChannelTags[0];
}
async function fetchAllSelectedVideos(
  admin: ReturnType<typeof createAdminClient>,
  selectedChannelIds: string[],
  initialLimit?: number,
): Promise<{ rows: RawVideoRow[]; hasMore: boolean }> {
  if (selectedChannelIds.length === 0) return { rows: [], hasMore: false };
  const allRows: RawVideoRow[] = [];
  let from = 0;

  if (typeof initialLimit === 'number' && initialLimit > 0) {
    for (let attempt = 0; attempt < 12; attempt += 1) {
      const res = await admin
        .from('videos')
        .select(buildAvailableVideoSelect())
        .in('channel_id', selectedChannelIds)
        .eq('is_short', false)
        .order('published_at', { ascending: false })
        .range(0, initialLimit - 1);

      if (!res.error) {
        const batch = (res.data ?? []) as unknown as RawVideoRow[];
        return { rows: batch, hasMore: batch.length >= initialLimit };
      }

      const missingCol = extractMissingColumn(res.error.message);
      if (missingCol && !missingVideoColumnsCache.has(missingCol)) {
        missingVideoColumnsCache.add(missingCol);
        continue;
      }
      return { rows: [], hasMore: false };
    }
    return { rows: [], hasMore: false };
  }

  while (true) {
    const to = from + DB_FETCH_BATCH_SIZE - 1;
    let batchData: RawVideoRow[] | null = null;

    for (let attempt = 0; attempt < 12; attempt += 1) {
      const res = await admin
        .from('videos')
        .select(buildAvailableVideoSelect())
        .in('channel_id', selectedChannelIds)
        .eq('is_short', false)
        .order('published_at', { ascending: false })
        .range(from, to);

      if (!res.error) {
        batchData = (res.data ?? []) as unknown as RawVideoRow[];
        break;
      }

      const missingCol = extractMissingColumn(res.error.message);
      if (missingCol && !missingVideoColumnsCache.has(missingCol)) {
        missingVideoColumnsCache.add(missingCol);
        continue;
      }
      console.error('[WorkspaceLoader] Lỗi tải full catalog videos:', res.error);
      break;
    }

    if (!batchData) break;
    allRows.push(...batchData);
    if (batchData.length < DB_FETCH_BATCH_SIZE) break;
    from += DB_FETCH_BATCH_SIZE;
  }

  return { rows: allRows, hasMore: false };
}

/**
 * Tải danh sách kênh (`user_channels` + `channels`) và kho video thật thuộc các kênh đang bật.
 * Hỗ trợ Two-Stage Fast Hydration:
 * - Giai đoạn 1 (`options.initialLimit = 90`): tải nhanh 90 video mới nhất cho First Paint < 200ms.
 * - Giai đoạn 2 (không giới hạn): vòng lặp `.range(from, from + 999)` lấy 100% kho 6.000+ video.
 */
export async function loadWorkspaceDataForUser(
  userId: string,
  options?: { initialLimit?: number; viewerUserIdOverride?: string | null },
): Promise<LoadedWorkspaceData> {
  const admin = createAdminClient();
  // Nếu đang tải Shared Catalog cho Bạn bè/Khách (`viewerUserIdOverride` được truyền):
  // - Kho kênh, thể loại, video YouTube & Kho Phim FB lấy từ Admin (`userId`).
  // - Tiến độ xem (`watch_progress`), Theo dõi bộ (`user_series_status`) & Xem sau (`user_watch_later`) gắn chặt theo `personalUserId` (hoặc rỗng nếu Khách).
  const personalUserId =
    options && 'viewerUserIdOverride' in options
      ? options.viewerUserIdOverride
      : userId;

  // Tải toàn bộ Kho Phim FB dùng chung của hệ thống (`source_platform = 'facebook'`) cho mọi người xem
  const fetchSharedFacebookVideos = async (): Promise<RawVideoRow[]> => {
    if (missingVideoColumnsCache.has('source_platform')) return [];
    for (let attempt = 0; attempt < 6; attempt += 1) {
      const res = await admin
        .from('videos')
        .select(buildAvailableVideoSelect())
        .eq('source_platform', 'facebook')
        .order('published_at', { ascending: false })
        .limit(1000);
      if (!res.error) {
        return (res.data ?? []) as unknown as RawVideoRow[];
      }
      const missingCol = extractMissingColumn(res.error.message);
      if (missingCol && !missingVideoColumnsCache.has(missingCol)) {
        missingVideoColumnsCache.add(missingCol);
        if (missingCol === 'source_platform') return [];
        continue;
      }
      return [];
    }
    return [];
  };

  const fetchUserChannels = async (): Promise<
    Array<{
      id: string;
      channel_id: string;
      is_selected: boolean;
      is_subscribed?: boolean | null;
      genre_tag: string;
      genre_tags?: string[] | null;
      assigned_categories?: string[] | null;
    }>
  > => {
    const withAssignedRes = await admin
      .from('user_channels')
      .select(
        'id, channel_id, is_selected, is_subscribed, genre_tag, genre_tags, assigned_categories',
      )
      .eq('user_id', userId);

    if (!withAssignedRes.error) {
      return withAssignedRes.data ?? [];
    }
    const withMultiRes = await admin
      .from('user_channels')
      .select('id, channel_id, is_selected, genre_tag, genre_tags')
      .eq('user_id', userId);
    if (!withMultiRes.error) {
      return withMultiRes.data ?? [];
    }
    const fallbackRes = await admin
      .from('user_channels')
      .select('id, channel_id, is_selected, genre_tag')
      .eq('user_id', userId);
    return fallbackRes.data ?? [];
  };

  const [
    profileRes,
    categoriesRes,
    userChannels,
    globalTheatricalVideos,
    userFacebookVideos,
    progressRes,
    seriesStatusRes,
    watchLaterRes,
  ] = await Promise.all([
    admin
      .from('profiles')
      .select('last_synced_at')
      .eq('id', userId)
      .maybeSingle(),
    admin
      .from('user_categories')
      .select('id, user_id, name, color, sort_order, created_at')
      .eq('user_id', userId)
      .order('sort_order', { ascending: true })
      .order('created_at', { ascending: true }),
    fetchUserChannels(),
    fetchGlobalTheatricalVideos(admin),
    fetchSharedFacebookVideos(),
    personalUserId
      ? admin
          .from('watch_progress')
          .select('video_id, progress_seconds, is_completed, last_watched_at')
          .eq('user_id', personalUserId)
      : Promise.resolve({ data: [], error: null }),
    personalUserId
      ? admin
          .from('user_series_status')
          .select('series_key, status')
          .eq('user_id', personalUserId)
      : Promise.resolve({ data: [], error: null }),
    personalUserId
      ? admin
          .from('user_watch_later')
          .select('video_id')
          .eq('user_id', personalUserId)
          .order('created_at', { ascending: false })
      : Promise.resolve({ data: [], error: null }),
  ]);

  const lastSyncedAt = profileRes.data?.last_synced_at ?? null;

  // Tải bộ thể loại riêng của user (`user_categories`).
  // QUY TẮC CÔ LẬP MULTI-USER:
  // - User mới chưa có dữ liệu (`user_categories` rỗng & `user_channels` rỗng) -> giữ mảng rỗng `[]`,
  //   KHÔNG tự nhồi `Phim AI` hay `HH2D` để user tự quyết định bộ thể loại của riêng mình.
  // - User cũ đã có `user_channels` nhưng chưa có dòng trong `user_categories` -> chỉ suy diễn đúng
  //   các nhãn đang được gắn trên các kênh của chính user đó để giữ nguyên 100% dữ liệu cũ.
  let userCategories: UserCategoryItem[] = [];
  if (!categoriesRes.error) {
    const existingCats = (categoriesRes.data ?? []) as UserCategoryItem[];
    if (existingCats.length > 0) {
      userCategories = existingCats;
    } else if (userChannels.length > 0) {
      const legacyTagSet = new Map<string, string>();
      for (const uc of userChannels) {
        const ucTags = normalizeDynamicTags(
          uc.assigned_categories,
          uc.genre_tags,
          uc.genre_tag,
        );
        for (const t of ucTags) {
          if (!legacyTagSet.has(t.toLowerCase())) {
            legacyTagSet.set(t.toLowerCase(), t);
          }
        }
      }
      if (legacyTagSet.size > 0) {
        const seedRows = Array.from(legacyTagSet.values()).map((name, idx) => ({
          user_id: userId,
          name,
          color:
            name === 'Phim AI'
              ? 'violet'
              : name === 'HH2D'
                ? 'sky'
                : 'emerald',
          sort_order: idx,
        }));
        const seedRes = await admin
          .from('user_categories')
          .insert(seedRows)
          .select('id, name, color, sort_order');
        if (!seedRes.error && Array.isArray(seedRes.data)) {
          userCategories = (seedRes.data as UserCategoryItem[]).sort(
            (a, b) => a.sort_order - b.sort_order,
          );
        } else {
          userCategories = seedRows.map((r, idx) => ({
            id: `derived-${idx}`,
            name: r.name,
            color: r.color,
            sort_order: idx,
          }));
        }
      }
    }
  } else if (userChannels.length > 0) {
    // Fallback an toàn nếu bảng `user_categories` chưa được cấp GRANT: chỉ suy diễn từ chính kênh của user
    const fallbackMap = new Map<string, UserCategoryItem>();
    for (const uc of userChannels) {
      const ucTags = normalizeDynamicTags(
        uc.assigned_categories,
        uc.genre_tags,
        uc.genre_tag,
      );
      for (const t of ucTags) {
        if (!fallbackMap.has(t.toLowerCase())) {
          fallbackMap.set(t.toLowerCase(), {
            id: `derived-${fallbackMap.size}`,
            name: t,
            color:
              t === 'Phim AI' ? 'violet' : t === 'HH2D' ? 'sky' : 'emerald',
            sort_order: fallbackMap.size,
          });
        }
      }
    }
    userCategories = Array.from(fallbackMap.values());
  }

  const allChannelIds = userChannels.map((uc) => uc.channel_id);

  let channelRows: Array<{
    channel_id: string;
    title: string;
    thumbnail_url: string | null;
    custom_url: string | null;
    default_category?: ChannelWithSelection['default_category'];
    websub_status: ChannelWithSelection['websub_status'];
    websub_expires_at: string | null;
    next_page_token?: string | null;
    updated_at: string;
  }> = [];

  if (allChannelIds.length > 0) {
    const channelsWithAll = await admin
      .from('channels')
      .select(
        'channel_id, title, thumbnail_url, custom_url, default_category, websub_status, websub_expires_at, next_page_token, updated_at',
      )
      .in('channel_id', allChannelIds);

    if (channelsWithAll.error) {
      const channelsWithToken = await admin
        .from('channels')
        .select(
          'channel_id, title, thumbnail_url, custom_url, websub_status, websub_expires_at, next_page_token, updated_at',
        )
        .in('channel_id', allChannelIds);

      if (channelsWithToken.error) {
        const channelsFallback = await admin
          .from('channels')
          .select(
            'channel_id, title, thumbnail_url, custom_url, websub_status, websub_expires_at, updated_at',
          )
          .in('channel_id', allChannelIds);
        channelRows = channelsFallback.data ?? [];
      } else {
        channelRows = channelsWithToken.data ?? [];
      }
    } else {
      channelRows = channelsWithAll.data ?? [];
    }
  }

  const channelMap = new Map(channelRows.map((row) => [row.channel_id, row]));

  const mergedChannels: ChannelWithSelection[] = userChannels
    .map((uc) => {
      const ch = channelMap.get(uc.channel_id);
      if (!ch) return null;
      const tags = normalizeDynamicTags(
        uc.assigned_categories,
        uc.genre_tags,
        uc.genre_tag,
      );
      return {
        ...ch,
        is_selected: uc.is_selected,
        genre_tag: (tags[0] ?? UNASSIGNED_CATEGORY_LABEL) as GenreTag,
        genre_tags: tags,
        assigned_categories: tags,
        user_channel_id: uc.id,
      };
    })
    .filter((item): item is NonNullable<typeof item> => item !== null)
    .sort((a, b) => a.title.localeCompare(b.title, 'vi'));

  const selectedChannelIds = mergedChannels
    .filter((c) => c.is_selected)
    .map((c) => c.channel_id);

  // Two-Stage Fast Hydration: chỉ còn 1 truy vấn selectedVideos (7 truy vấn còn lại đã chạy song song ở đợt 1)
  const selectedVideosResult = await fetchAllSelectedVideos(
    admin,
    selectedChannelIds,
    options?.initialLimit,
  );

  const selectedVideos = selectedVideosResult.rows;
  const hasMoreVideos = selectedVideosResult.hasMore;

  const seriesStatuses: Record<string, UserSeriesStatus> = {};
  if (!seriesStatusRes.error && Array.isArray(seriesStatusRes.data)) {
    for (const row of seriesStatusRes.data) {
      if (
        row.series_key &&
        (row.status === 'following' ||
          row.status === 'completed' ||
          row.status === 'hidden')
      ) {
        seriesStatuses[row.series_key] = row.status;
      }
    }
  }

  const watchLaterIds: string[] =
    !watchLaterRes.error && Array.isArray(watchLaterRes.data)
      ? watchLaterRes.data.map((r) => r.video_id)
      : [];

  // Hợp nhất không trùng lặp giữa video thuộc kênh đã chọn, Kho Phim FB của user và kho Phim Chiếu Rạp đã xác minh
  const videoById = new Map<string, RawVideoRow>();
  for (const v of selectedVideos) {
    videoById.set(v.video_id, v);
  }
  for (const v of userFacebookVideos) {
    if (!videoById.has(v.video_id)) {
      videoById.set(v.video_id, v);
    }
  }
  for (const v of globalTheatricalVideos) {
    if (!videoById.has(v.video_id)) {
      videoById.set(v.video_id, v);
    }
  }
  const fetchedVideos = Array.from(videoById.values());

  if (fetchedVideos.length === 0) {
    return {
      channels: mergedChannels,
      categories: userCategories,
      videos: [],
      seriesStatuses,
      watchLaterIds,
      totalVideosCount: 0,
      hasMoreVideos: false,
      lastSyncedAt,
    };
  }

  // Bổ sung thông tin tên kênh cho các Phim Chiếu Rạp từ kênh người dùng chưa subscribe
  const missingChannelIds = Array.from(
    new Set(
      fetchedVideos
        .map((v) => v.channel_id)
        .filter((cid) => !channelMap.has(cid)),
    ),
  );
  if (missingChannelIds.length > 0) {
    const { data: extraChannels } = await admin
      .from('channels')
      .select(
        'channel_id, title, thumbnail_url, custom_url, websub_status, websub_expires_at, updated_at',
      )
      .in('channel_id', missingChannelIds);
    for (const ch of extraChannels ?? []) {
      channelMap.set(ch.channel_id, ch);
    }
  }

  const progressMap = new Map(
    (progressRes.data ?? []).map((p) => [p.video_id, p]),
  );

  // Ánh xạ bộ thể loại riêng của từng kênh theo đúng cấu hình user đang đăng nhập
  const assignedTagsByChannel = new Map<string, string[]>(
    mergedChannels.map((c) => [c.channel_id, c.assigned_categories ?? c.genre_tags]),
  );

  const nowMs = Date.now();
  const hotBaselines = computeChannelHotnessBaselines(fetchedVideos, nowMs);

  const mergedVideos: CinemaVideoItem[] = fetchedVideos
    .filter((v) => v.is_unavailable !== true)
    .map((v) => {
      const progress = progressMap.get(v.video_id);
      const channel = channelMap.get(v.channel_id);
      const storedBadge = normalizeHotBadge(v.hot_badge);
      const storedScore =
        typeof v.hot_score === 'number' && v.hot_score > 0 ? v.hot_score : 0;
      const hasStoredHot = storedBadge !== null || storedScore > 0;
      const fallbackHot = hasStoredHot
        ? null
        : computeVideoHotness(
            {
              published_at: v.published_at,
              view_count: v.view_count,
              like_count: v.like_count,
              comment_count: v.comment_count,
            },
            hotBaselines.get(v.channel_id),
            nowMs,
          );

      const resolvedGenre = resolveVideoGenreForUser(
        v.detected_genre,
        v.source_platform === 'facebook' || v.video_id.startsWith('fb_')
          ? 'facebook'
          : 'youtube',
        assignedTagsByChannel.get(v.channel_id),
      );

      return {
        ...v,
        description: v.description ?? null,
        ai_summary: v.ai_summary ?? null,
        youtube_playlist_id: v.youtube_playlist_id ?? null,
        playlist_position: v.playlist_position ?? null,
        view_count: v.view_count ?? 0,
        like_count: v.like_count ?? 0,
        comment_count: v.comment_count ?? 0,
        hot_badge: hasStoredHot
          ? storedBadge
          : (fallbackHot?.hot_badge ?? null),
        hot_score: hasStoredHot
          ? storedScore
          : (fallbackHot?.hot_score ?? 0),
        is_upcoming: v.is_upcoming === true,
        scheduled_start_at: v.scheduled_start_at ?? null,
        source_platform: v.source_platform === 'facebook' ? 'facebook' : 'youtube',
        external_url: v.external_url ?? null,
        source_hub_url: v.source_hub_url ?? null,
        imported_by_user_id: v.imported_by_user_id ?? null,
        merge_with_youtube: v.merge_with_youtube === true,
        episode_label: v.episode_label ?? null,
        detected_genre: resolvedGenre,
        channel_title: channel?.title ?? v.channel_id,
        progress_seconds: progress?.progress_seconds ?? 0,
        is_completed: progress?.is_completed ?? false,
        last_watched_at: progress?.last_watched_at ?? null,
      };
    });

  return {
    channels: mergedChannels,
    categories: userCategories,
    videos: mergedVideos,
    seriesStatuses,
    watchLaterIds,
    totalVideosCount: mergedVideos.length,
    hasMoreVideos,
    lastSyncedAt,
  };
}

/**
 * Tải riêng Kho Phim FB công khai (Public Read-Only) cho Khách chưa đăng nhập (Guest):
 * - Chỉ trả về các video `source_platform = 'facebook'` do Admin đã import & phân loại (kèm danh mục thể loại đang có trên phim FB).
 * - TUYỆT ĐỐI KHÔNG trả về `user_channels` hay video YouTube riêng tư của Admin.
 */
export async function loadPublicFacebookCatalogForGuest(): Promise<LoadedWorkspaceData> {
  const admin = createAdminClient();

  if (missingVideoColumnsCache.has('source_platform')) {
    return {
      channels: [],
      categories: [],
      videos: [],
      seriesStatuses: {},
      watchLaterIds: [],
      totalVideosCount: 0,
      hasMoreVideos: false,
      lastSyncedAt: null,
    };
  }

  let fbRows: RawVideoRow[] = [];
  for (let attempt = 0; attempt < 6; attempt += 1) {
    const res = await admin
      .from('videos')
      .select(buildAvailableVideoSelect())
      .eq('source_platform', 'facebook')
      .order('published_at', { ascending: false })
      .limit(1000);
    if (!res.error) {
      fbRows = (res.data ?? []) as unknown as RawVideoRow[];
      break;
    }
    const missingCol = extractMissingColumn(res.error.message);
    if (missingCol && !missingVideoColumnsCache.has(missingCol)) {
      missingVideoColumnsCache.add(missingCol);
      if (missingCol === 'source_platform') break;
      continue;
    }
    break;
  }

  const validRows = fbRows.filter((v) => v.is_unavailable !== true);
  const channelIds = Array.from(new Set(validRows.map((v) => v.channel_id)));
  const channelTitleMap = new Map<string, string>();

  if (channelIds.length > 0) {
    const { data: chRows } = await admin
      .from('channels')
      .select('channel_id, title')
      .in('channel_id', channelIds);
    for (const ch of chRows ?? []) {
      channelTitleMap.set(ch.channel_id, ch.title);
    }
  }

  const distinctCategoryNames = new Set<string>();
  const videos: CinemaVideoItem[] = validRows.map((v) => {
    const resolvedGenre = resolveVideoGenreForUser(
      v.detected_genre,
      'facebook',
      undefined,
    );
    if (resolvedGenre) {
      distinctCategoryNames.add(resolvedGenre);
    }

    return {
      ...v,
      description: v.description ?? null,
      ai_summary: v.ai_summary ?? null,
      youtube_playlist_id: v.youtube_playlist_id ?? null,
      playlist_position: v.playlist_position ?? null,
      view_count: v.view_count ?? 0,
      like_count: v.like_count ?? 0,
      comment_count: v.comment_count ?? 0,
      hot_badge: normalizeHotBadge(v.hot_badge),
      hot_score: typeof v.hot_score === 'number' ? v.hot_score : 0,
      is_upcoming: v.is_upcoming === true,
      scheduled_start_at: v.scheduled_start_at ?? null,
      source_platform: 'facebook',
      external_url: v.external_url ?? null,
      source_hub_url: v.source_hub_url ?? null,
      imported_by_user_id: v.imported_by_user_id ?? null,
      merge_with_youtube: false,
      episode_label: v.episode_label ?? null,
      detected_genre: resolvedGenre,
      channel_title: channelTitleMap.get(v.channel_id) ?? 'Facebook Video',
      progress_seconds: 0,
      is_completed: false,
      last_watched_at: null,
    };
  });

  const palette = ['violet', 'sky', 'emerald', 'amber', 'rose', 'cyan'] as const;
  const categories: UserCategoryItem[] = Array.from(distinctCategoryNames).map(
    (name, idx) => ({
      id: `guest-fb-cat-${idx}`,
      name,
      color: palette[idx % palette.length],
      sort_order: idx,
    }),
  );

  return {
    channels: [],
    categories,
    videos,
    seriesStatuses: {},
    watchLaterIds: [],
    totalVideosCount: videos.length,
    hasMoreVideos: false,
    lastSyncedAt: null,
  };
}
