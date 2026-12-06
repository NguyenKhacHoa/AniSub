'use client';

import React, { useState, useMemo, useRef, useCallback, useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { FloatingRail } from '@/components/workspace/FloatingRail';
import { CommandHub } from '@/components/workspace/CommandHub';
import { ContinueWatchingShelf } from '@/components/workspace/ContinueWatchingShelf';
import { UpcomingPremieresShelf } from '@/components/workspace/UpcomingPremieresShelf';
import { TheaterStage } from '@/components/workspace/TheaterStage';
import { StructuredCinemaRows } from '@/components/workspace/StructuredCinemaRows';
import { SeriesGrid } from '@/components/workspace/SeriesGrid';
import { ChannelVaultDrawer } from '@/components/workspace/ChannelVaultDrawer';
import { FacebookImportModal } from '@/components/workspace/FacebookImportModal';
import { FacebookSeriesOrganizer } from '@/components/workspace/FacebookSeriesOrganizer';
import { WhitelistModal } from '@/components/workspace/WhitelistModal';
import { YouTubeConsentGuideModal } from '@/components/workspace/YouTubeConsentGuideModal';
import { createClient } from '@/lib/supabase/client';
import {
  extractSeriesInfo,
  groupFacebookVideosIntoSeries,
  groupVideosIntoSeries,
  type SeriesGroup,
} from '@/lib/series-parser';
import {
  UNASSIGNED_CATEGORY_LABEL,
  computeShuffleScore,
  computeViewsPerHour,
  isTheatricalMovieVideo,
  mapDefaultCategoryToGenre,
  mapGenreToDefaultCategory,
  matchesTheatricalSafeCategory,
  normalizeHotBadge,
  resolveCinemaFormat,
  type CategoryColorKey,
  type ChannelDefaultCategory,
  type ChannelWithSelection,
  type CinemaFormatFilter,
  type CinemaVideoItem,
  type GenreFilter,
  type PrimaryGenreTag,
  type SortOption,
  type TheatricalCategoryFilter,
  type UserCategoryItem,
  type VideoTypeFilter,
  type WorkspaceAuthStatus,
  type WorkspaceViewMode,
} from '@/types/workspace';
import type { UserSeriesStatus } from '@/types/database';

const DELTA_SYNC_STORAGE_KEY = 'anisub_last_delta_sync_at';
const DELTA_SYNC_INTERVAL_MS = 3 * 60 * 60 * 1000; // 3 giờ
const CINEMA_DISCOVER_STORAGE_KEY = 'anisub_last_cinema_discover_at';
const CINEMA_DISCOVER_INTERVAL_MS = 3 * 60 * 60 * 1000; // 3 giờ

export interface InitialWorkspaceUser {
  id: string;
  email: string;
  fullName: string | null;
  avatarUrl: string | null;
  lastSyncedAt: string | null;
}

interface UnifiedCinemaWorkspaceProps {
  initialAuthStatus: WorkspaceAuthStatus;
  initialUser: InitialWorkspaceUser | null;
  initialChannels?: ChannelWithSelection[];
  initialCategories?: UserCategoryItem[];
  initialVideos?: CinemaVideoItem[];
  initialSeriesStatuses?: Record<string, UserSeriesStatus>;
  initialWatchLaterIds?: string[];
  initialTotalVideosCount?: number;
  initialHasMoreVideos?: boolean;
  isAdmin?: boolean;
  pendingRequestsCount?: number;
}

/**
 * Xáo trộn ngẫu nhiên Fisher-Yates (không đột biến mảng gốc)
 */
function fisherYatesShuffle<T>(items: T[]): T[] {
  const arr = [...items];
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

/**
 * Xây dựng danh sách gợi ý ở Vùng B khi đang xem 1 video:
 * - Loại bỏ chính video đang phát
 * - Nhóm 1 (Ưu tiên): Tập tiếp theo thuộc cùng `series_name` hoặc cùng kênh (`channel_id`)
 * - Nhóm 2: Cùng thể loại (`detected_genre`) đã xáo trộn ngẫu nhiên
 * - Nhóm 3: Các thể loại khác đã xáo trộn ngẫu nhiên
 */
function buildRecommendationIds(
  pool: CinemaVideoItem[],
  current: CinemaVideoItem,
): string[] {
  const candidates = pool.filter((v) => v.video_id !== current.video_id);

  // Nhóm 1: Cùng series hoặc cùng kênh
  const group1 = candidates
    .filter(
      (v) =>
        (current.series_name && v.series_name === current.series_name) ||
        v.channel_id === current.channel_id,
    )
    .sort((a, b) => {
      if (a.episode_number !== null && b.episode_number !== null) {
        if (current.episode_number !== null) {
          const aIsNext = a.episode_number > current.episode_number ? 0 : 1;
          const bIsNext = b.episode_number > current.episode_number ? 0 : 1;
          if (aIsNext !== bIsNext) return aIsNext - bIsNext;
        }
        return a.episode_number - b.episode_number;
      }
      return (
        new Date(b.published_at).getTime() - new Date(a.published_at).getTime()
      );
    });

  const group1Ids = new Set(group1.map((v) => v.video_id));
  const remaining = candidates.filter((v) => !group1Ids.has(v.video_id));

  // Nhóm 2: Cùng thể loại (Fisher-Yates Shuffle)
  const sameGenre = fisherYatesShuffle(
    remaining.filter(
      (v) =>
        current.detected_genre && v.detected_genre === current.detected_genre,
    ),
  );
  const sameGenreIds = new Set(sameGenre.map((v) => v.video_id));

  // Nhóm 3: Thể loại khác (Fisher-Yates Shuffle)
  const otherGenres = fisherYatesShuffle(
    remaining.filter((v) => !sameGenreIds.has(v.video_id)),
  );

  return [...group1, ...sameGenre, ...otherGenres].map((v) => v.video_id);
}

export function UnifiedCinemaWorkspace({
  initialAuthStatus,
  initialUser,
  initialChannels = [],
  initialCategories = [],
  initialVideos = [],
  initialSeriesStatuses = {},
  initialWatchLaterIds = [],
  initialHasMoreVideos = false,
  isAdmin = false,
  pendingRequestsCount = 0,
}: UnifiedCinemaWorkspaceProps) {
  const router = useRouter();
  const mainScrollRef = useRef<HTMLElement>(null);
  const theaterStageRef = useRef<HTMLDivElement>(null);
  const scrollPositionsRef = useRef<Record<string, number>>({});
  const skipNextScrollRestoreRef = useRef(false);
  const hasTriggeredAutoDeltaRef = useRef(false);
  const hasTriggeredCleanCinemaRef = useRef(false);
  const hasHydratedFullCatalogRef = useRef(false);

  const [authStatus, setAuthStatus] =
    useState<WorkspaceAuthStatus>(initialAuthStatus);
  const [user, setUser] = useState<InitialWorkspaceUser | null>(initialUser);
  const [channels, setChannels] =
    useState<ChannelWithSelection[]>(initialChannels);
  const [userCategories, setUserCategories] =
    useState<UserCategoryItem[]>(initialCategories);

  // Bản đồ màu thể loại (`name -> color`) cho badge trên toàn giao diện
  const categoryColorMap = useMemo(() => {
    const map: Record<string, string> = {};
    for (const cat of userCategories) {
      map[cat.name] = cat.color;
    }
    return map;
  }, [userCategories]);

  // Thanh lọc thể loại trên CommandHub & cột trái FloatingRail
  // CHỈ hiển thị đúng các thể loại có trong `user_categories` của chính user đang đăng nhập.
  const activeChannelCategories = useMemo<UserCategoryItem[]>(
    () => userCategories,
    [userCategories],
  );

  const categoryNames = useMemo(
    () => userCategories.map((c) => c.name),
    [userCategories],
  );
  // Full-Catalog In-Memory Store: giữ 100% toàn bộ video trong kho để lọc tức thì 0ms
  const [allVideos, setAllVideos] = useState<CinemaVideoItem[]>(initialVideos);
  const [seriesStatuses, setSeriesStatuses] = useState<
    Record<string, UserSeriesStatus>
  >(initialSeriesStatuses);
  const [watchLaterList, setWatchLaterList] =
    useState<string[]>(initialWatchLaterIds);
  const watchLaterSet = useMemo(() => new Set(watchLaterList), [watchLaterList]);
  const [isDeltaSyncing, setIsDeltaSyncing] = useState(false);
  const [exploreVideos, setExploreVideos] = useState<CinemaVideoItem[]>([]);
  const [exploreKeywords, setExploreKeywords] = useState<string[]>([]);
  const [explorePage, setExplorePage] = useState<number>(1);
  const [hasMoreExplore, setHasMoreExplore] = useState<boolean>(false);
  const [hasLoadedExplore, setHasLoadedExplore] = useState(false);
  const [isLoadingExplore, setIsLoadingExplore] = useState(false);
  const [isLoadingMoreExplore, setIsLoadingMoreExplore] = useState(false);
  const isLoadingMoreExploreRef = useRef(false);
  const explorePageTokensRef = useRef<Record<string, string>>({});
  const [subscribingChannelId, setSubscribingChannelId] = useState<
    string | null
  >(null);
  const [lastSyncedAt, setLastSyncedAt] = useState<string | null>(
    initialUser?.lastSyncedAt ?? null,
  );
  const [isSyncing, setIsSyncing] = useState(false);
  const [isReclassifyingAll, setIsReclassifyingAll] = useState(false);
  const [busyChannelId, setBusyChannelId] = useState<string | null>(null);
  const [channelSyncProgress, setChannelSyncProgress] = useState<{
    channelId: string;
    fetchedCount: number;
    newCount: number;
  } | null>(null);
  const [unavailableVideoIds, setUnavailableVideoIds] = useState<string[]>([]);
  const unavailableSet = useMemo(
    () => new Set(unavailableVideoIds),
    [unavailableVideoIds],
  );
  const reportedUnavailableRef = useRef<Set<string>>(new Set());

  const [viewMode, setViewMode] = useState<WorkspaceViewMode>('cinema');
  const [searchQuery, setSearchQuery] = useState('');
  const [debouncedSearchQuery, setDebouncedSearchQuery] = useState('');

  // Debounce 250ms cho ô tìm kiếm để gõ phím mượt 60fps trên kho phim lớn
  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedSearchQuery(searchQuery);
    }, 250);
    return () => window.clearTimeout(timer);
  }, [searchQuery]);
  const [videoType, setVideoType] = useState<VideoTypeFilter>('all');
  const [cinemaFormatFilter, setCinemaFormatFilter] =
    useState<CinemaFormatFilter>('all');
  const [theatricalCategory, setTheatricalCategory] =
    useState<TheatricalCategoryFilter>('all');
  const [isLoadingTheatrical, setIsLoadingTheatrical] = useState(false);
  const [isLoadingMoreTheatrical, setIsLoadingMoreTheatrical] = useState(false);
  const isDiscoveringTheatricalRef = useRef(false);
  const theatricalPageTokensRef = useRef<Record<string, string>>({});
  const theatricalRoundRef = useRef<number>(0);
  const [showTrailers, setShowTrailers] = useState(false);
  const [genreFilter, setGenreFilter] = useState<GenreFilter>('all');
  const [sortBy, setSortBy] = useState<SortOption>('newest');
  const [shuffleSeed, setShuffleSeed] = useState<number>(1);
  const [onlyUnwatched, setOnlyUnwatched] = useState(false);

  // Khôi phục trạng thái đảo ngẫu nhiên khi người dùng vừa bấm logo AniSub để tải lại trang mới nhất
  useEffect(() => {
    const rafId = window.requestAnimationFrame(() => {
      try {
        const savedSeed = Number(
          window.sessionStorage.getItem('anisub_shuffle_seed') || '0',
        );
        const autoShuffle =
          window.sessionStorage.getItem('anisub_auto_shuffle') === '1';
        if (Number.isFinite(savedSeed) && savedSeed > 0) {
          setShuffleSeed(savedSeed);
        }
        if (autoShuffle) {
          setSortBy('shuffle');
        }
      } catch {
        // Ignore storage error
      }
    });
    return () => window.cancelAnimationFrame(rafId);
  }, []);

  const handleChangeSortBy = useCallback((nextSort: SortOption) => {
    setSortBy(nextSort);
    try {
      if (nextSort === 'shuffle') {
        const nextSeed = Date.now() ^ Math.floor(Math.random() * 0xffffffff);
        setShuffleSeed(nextSeed);
        window.sessionStorage.setItem('anisub_shuffle_seed', String(nextSeed));
        window.sessionStorage.setItem('anisub_auto_shuffle', '1');
      } else {
        window.sessionStorage.removeItem('anisub_auto_shuffle');
      }
    } catch {
      // Ignore storage error
    }
  }, []);

  // Bấm vào logo / chữ AniSub: lưu seed đảo ngẫu nhiên mới (nếu không khóa sắp xếp) và tải lại toàn trang để nhận bản deploy Vercel mới nhất
  const handleBrandReload = useCallback(() => {
    try {
      if (sortBy === 'shuffle' || sortBy === 'newest') {
        const nextSeed = Date.now() ^ Math.floor(Math.random() * 0xffffffff);
        window.sessionStorage.setItem('anisub_shuffle_seed', String(nextSeed));
        window.sessionStorage.setItem('anisub_auto_shuffle', '1');
      }
    } catch {
      // Ignore storage error
    }
    if (typeof window !== 'undefined') {
      window.location.reload();
    }
  }, [sortBy]);

  const [activeVideoId, setActiveVideoId] = useState<string | null>(null);
  const [activeSeriesKey, setActiveSeriesKey] = useState<string | null>(null);
  const [isPlayerMinimized, setIsPlayerMinimized] = useState(false);
  const [watchQueue, setWatchQueue] = useState<CinemaVideoItem[]>([]);
  const [recommendedOrderIds, setRecommendedOrderIds] = useState<string[]>([]);
  const [isVaultOpen, setIsVaultOpen] = useState(false);
  const [isFbImportOpen, setIsFbImportOpen] = useState(false);
  const [isFbOrganizerOpen, setIsFbOrganizerOpen] = useState(false);
  const [fbImportDefaultSeries, setFbImportDefaultSeries] = useState('');
  const processingFbHashRef = useRef(false);

  // Tự động nhận dữ liệu từ Bookmarklet qua Clipboard + Clean URL (`?fb_clipboard=1`) hoặc URL hash cũ (`#fb_import=...`)
  useEffect(() => {
    async function consumeFacebookBookmarkletHandoff() {
      if (typeof window === 'undefined') return;
      const searchParams = new URLSearchParams(window.location.search);
      const isClipboardQuery = searchParams.get('fb_clipboard') === '1';
      const hash = window.location.hash || '';
      const isHashImport =
        hash.startsWith('#fb_import=') ||
        hash.startsWith('#fb_import_clipboard=');

      if (!isClipboardQuery && !isHashImport) return;
      if (processingFbHashRef.current) return;
      processingFbHashRef.current = true;

      // Xóa sạch query/hash khỏi thanh địa chỉ ngay lập tức để tránh chạy lại khi F5
      try {
        searchParams.delete('fb_clipboard');
        const nextSearch = searchParams.toString();
        window.history.replaceState(
          null,
          '',
          window.location.pathname + (nextSearch ? `?${nextSearch}` : ''),
        );
      } catch {
        // Ignore history error
      }

      setViewMode('facebook');

      let items: Array<{
        url: string;
        title?: string;
        thumbnail?: string;
        author?: string;
        durationSeconds?: number;
        durationText?: string;
      }> = [];
      let targetSeriesTitle: string | undefined;
      let sourcePageUrl: string | undefined;

      if (isClipboardQuery || hash.startsWith('#fb_import_clipboard=')) {
        try {
          const clipText =
            navigator.clipboard && navigator.clipboard.readText
              ? await navigator.clipboard.readText()
              : '';
          const prefixIdx = clipText.indexOf('ANISUB_FB_IMPORT:');
          if (prefixIdx !== -1) {
            const jsonStr = clipText
              .slice(prefixIdx + 'ANISUB_FB_IMPORT:'.length)
              .trim();
            const parsed = JSON.parse(jsonStr) as
              | {
                  items?: typeof items;
                  targetSeriesTitle?: string;
                  sourcePageUrl?: string;
                }
              | typeof items;
            if (Array.isArray(parsed)) {
              items = parsed;
            } else if (parsed && Array.isArray(parsed.items)) {
              items = parsed.items;
              if (typeof parsed.targetSeriesTitle === 'string') {
                targetSeriesTitle =
                  parsed.targetSeriesTitle.trim() || undefined;
              }
              if (typeof parsed.sourcePageUrl === 'string') {
                sourcePageUrl = parsed.sourcePageUrl.trim() || undefined;
              }
            }
          }
        } catch {
          // Trình duyệt chặn quyền đọc Clipboard tự động -> mở sẵn modal để user bấm Ctrl+V
        }

        if (items.length === 0) {
          setFbImportDefaultSeries('');
          setIsFbImportOpen(true);
          toast.info('Bấm Ctrl+V vào ô bên dưới để nhập ngay!', {
            duration: 6000,
          });
          processingFbHashRef.current = false;
          return;
        }
      } else {
        const rawEncoded = hash.slice('#fb_import='.length);
        if (!rawEncoded) {
          processingFbHashRef.current = false;
          return;
        }
        try {
          const parsed = JSON.parse(decodeURIComponent(rawEncoded)) as
            | {
                items?: typeof items;
                targetSeriesTitle?: string;
              }
            | typeof items;
          if (Array.isArray(parsed)) {
            items = parsed;
          } else if (parsed && Array.isArray(parsed.items)) {
            items = parsed.items;
            if (typeof parsed.targetSeriesTitle === 'string') {
              targetSeriesTitle = parsed.targetSeriesTitle.trim() || undefined;
            }
          }
        } catch {
          setFbImportDefaultSeries('');
          setIsFbImportOpen(true);
          toast.info('Bấm Ctrl+V vào ô bên dưới để nhập ngay!', {
            duration: 6000,
          });
          processingFbHashRef.current = false;
          return;
        }
      }

      if (items.length === 0) {
        processingFbHashRef.current = false;
        return;
      }

      // Chống import trùng lặp gói dữ liệu cũ khi F5 hoặc chuyển tab qua `last_imported_fb_hash` trong sessionStorage
      const payloadFingerprint = JSON.stringify({
        urls: items.map((i) => i.url),
        series: targetSeriesTitle || '',
      });
      let hashVal = 0;
      for (let i = 0; i < payloadFingerprint.length; i += 1) {
        hashVal = ((hashVal << 5) - hashVal + payloadFingerprint.charCodeAt(i)) | 0;
      }
      const payloadHash = `fb_${items.length}_${Math.abs(hashVal)}`;
      try {
        if (window.sessionStorage.getItem('last_imported_fb_hash') === payloadHash) {
          processingFbHashRef.current = false;
          return;
        }
      } catch {
        // Ignore sessionStorage errors
      }

      const loadingToastId = toast.loading(
        `Đang nhận ${items.length} video từ Facebook và tự động gom bộ...`,
      );

      try {
        const res = await fetch('/api/videos/import-facebook', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ items, targetSeriesTitle, sourcePageUrl }),
        });
        const payload = (await res.json().catch(() => ({}))) as {
          importedCount?: number;
          seriesNames?: string[];
          seriesTitles?: string[];
          summaryMessage?: string;
          warning?: string | null;
          report?: {
            totalSubmitted?: number;
            importedCount?: number;
            primarySeriesTitle?: string | null;
            unitLabel?: 'Mùa' | 'Phần' | 'Tập';
            failedLinks?: Array<{ url: string; reason: string }>;
            duplicateLabels?: Array<{ label: string; count: number }>;
            missingNumbers?: number[];
          };
          channels?: ChannelWithSelection[];
          videos?: CinemaVideoItem[];
          error?: string;
        };

        toast.dismiss(loadingToastId);

        if (!res.ok) {
          toast.error(
            payload.error || 'Không thể lưu video từ Bookmarklet Facebook.',
          );
          return;
        }

        // Lưu hash đã import và xóa sạch Clipboard ngay lập tức để không bị nhập lại gói cũ khi F5
        try {
          window.sessionStorage.setItem('last_imported_fb_hash', payloadHash);
        } catch {
          // Ignore sessionStorage errors
        }
        try {
          if (navigator.clipboard && navigator.clipboard.writeText) {
            void navigator.clipboard.writeText('').catch(() => {});
          }
        } catch {
          // Ignore clipboard write errors
        }

        if (Array.isArray(payload.channels)) setChannels(payload.channels);
        if (Array.isArray(payload.videos)) setAllVideos(payload.videos);

        const rep = payload.report;
        const missingCount = rep?.missingNumbers?.length ?? 0;
        const dupCount = rep?.duplicateLabels?.length ?? 0;
        const failCount = rep?.failedLinks?.length ?? 0;

        if (payload.warning) {
          toast.warning(payload.warning);
        } else if (missingCount > 0 || dupCount > 0 || failCount > 0) {
          const issues: string[] = [];
          if (missingCount > 0) {
            issues.push(
              `Thiếu ${rep?.unitLabel || 'Mùa'} ${rep!.missingNumbers!.slice(0, 6).join(', ')}`,
            );
          }
          if (dupCount > 0) {
            issues.push(
              `Trùng ${rep!.duplicateLabels!.map((d) => `${d.label} (${d.count})`).slice(0, 3).join(', ')}`,
            );
          }
          if (failCount > 0) {
            issues.push(`${failCount} link lỗi`);
          }
          toast.warning(
            `${payload.summaryMessage || 'Đã lưu video Facebook.'} ⚠️ ${issues.join(' • ')}`,
            {
              duration: 9000,
              action: {
                label: 'Quản lý Bộ & Tập',
                onClick: () => setIsFbOrganizerOpen(true),
              },
            },
          );
        } else {
          const count = payload.importedCount ?? items.length;
          const mainSeries =
            payload.seriesNames?.[0] || payload.seriesTitles?.[0];
          toast.success(
            payload.summaryMessage ||
              (mainSeries
                ? `Đã nhận ${count} phần từ Facebook và tự động gom vào bộ "${mainSeries}"!`
                : `Đã nhận ${count} video từ Facebook vào Kho Phim FB!`),
            { duration: 6000 },
          );
        }
      } catch {
        toast.dismiss(loadingToastId);
        toast.error('Lỗi kết nối khi lưu video từ Facebook.');
      } finally {
        processingFbHashRef.current = false;
      }
    }

    void consumeFacebookBookmarkletHandoff();
    const onHashOrFocus = () => {
      void consumeFacebookBookmarkletHandoff();
    };
    window.addEventListener('hashchange', onHashOrFocus);
    window.addEventListener('focus', onHashOrFocus);
    return () => {
      window.removeEventListener('hashchange', onHashOrFocus);
      window.removeEventListener('focus', onHashOrFocus);
    };
  }, []);

  // Khôi phục Hàng đợi phát tức thì (`watchQueue`) từ sessionStorage
  useEffect(() => {
    const rafId = window.requestAnimationFrame(() => {
      try {
        const raw = window.sessionStorage.getItem('anisub_watch_queue');
        if (raw) {
          const parsed = JSON.parse(raw) as CinemaVideoItem[];
          if (Array.isArray(parsed)) {
            setWatchQueue(parsed.slice(0, 50));
          }
        }
      } catch {
        // Ignore storage error
      }
    });
    return () => window.cancelAnimationFrame(rafId);
  }, []);

  const persistQueue = useCallback((nextQueue: CinemaVideoItem[]) => {
    try {
      window.sessionStorage.setItem(
        'anisub_watch_queue',
        JSON.stringify(nextQueue.slice(0, 50)),
      );
    } catch {
      // Ignore storage error
    }
  }, []);

  const queuedVideoIds = useMemo(
    () => new Set(watchQueue.map((v) => v.video_id)),
    [watchQueue],
  );

  const handleAddToQueue = useCallback(
    (video: CinemaVideoItem) => {
      setWatchQueue((prev) => {
        if (prev.some((v) => v.video_id === video.video_id)) {
          toast.info('Video đã có trong hàng đợi phát');
          return prev;
        }
        const next = [...prev, video];
        persistQueue(next);
        toast.success('Đã thêm vào hàng đợi phát');
        return next;
      });
    },
    [persistQueue],
  );

  const handleRemoveFromQueue = useCallback(
    (videoId: string) => {
      setWatchQueue((prev) => {
        const next = prev.filter((v) => v.video_id !== videoId);
        persistQueue(next);
        return next;
      });
    },
    [persistQueue],
  );

  const handleMoveQueueItem = useCallback(
    (index: number, direction: 'up' | 'down') => {
      setWatchQueue((prev) => {
        const target = direction === 'up' ? index - 1 : index + 1;
        if (target < 0 || target >= prev.length) return prev;
        const copy = [...prev];
        const [moved] = copy.splice(index, 1);
        copy.splice(target, 0, moved);
        persistQueue(copy);
        return copy;
      });
    },
    [persistQueue],
  );

  const handleClearQueue = useCallback(() => {
    setWatchQueue([]);
    persistQueue([]);
    toast.info('Đã xóa toàn bộ hàng đợi phát');
  }, [persistQueue]);
  const [isWhitelistOpen, setIsWhitelistOpen] = useState(false);
  const [isSyncingAllLibrary, setIsSyncingAllLibrary] = useState(false);
  const [fullLibrarySyncProgress, setFullLibrarySyncProgress] = useState<{
    currentIndex: number;
    totalChannels: number;
    channelTitle: string;
    phaseLabel: string;
    processedCount: number;
    newCount: number;
  } | null>(null);

  const currentTabKey =
    viewMode === 'explore'
      ? 'explore'
      : viewMode === 'theatrical'
        ? 'theatrical'
        : viewMode === 'continue'
          ? 'continue'
          : viewMode === 'watch_later'
            ? 'watch_later'
            : videoType === 'episode'
              ? 'episode'
              : videoType === 'full_movie'
                ? 'full'
                : 'all';

  const saveCurrentTabScroll = useCallback(() => {
    const top =
      mainScrollRef.current?.scrollTop ??
      (typeof window !== 'undefined' ? window.scrollY : 0);
    scrollPositionsRef.current[currentTabKey] = top;
  }, [currentTabKey]);

  // Khôi phục đúng vị trí cuộn của từng Tab khi quay trở lại
  useEffect(() => {
    if (skipNextScrollRestoreRef.current) {
      skipNextScrollRestoreRef.current = false;
      return;
    }
    const savedTop = scrollPositionsRef.current[currentTabKey] ?? 0;
    const rafId = requestAnimationFrame(() => {
      if (mainScrollRef.current) {
        mainScrollRef.current.scrollTop = savedTop;
      }
      if (typeof window !== 'undefined' && window.scrollY !== savedTop) {
        window.scrollTo({ top: savedTop, behavior: 'auto' });
      }
    });
    return () => cancelAnimationFrame(rafId);
  }, [currentTabKey]);

  const selectedChannelIds = useMemo(
    () =>
      new Set(channels.filter((c) => c.is_selected).map((c) => c.channel_id)),
    [channels],
  );

  const totalTheatricalCount = useMemo(
    () => allVideos.filter((v) => !v.is_short && isTheatricalMovieVideo(v)).length,
    [allVideos],
  );

  const facebookVideos = useMemo(
    () =>
      allVideos.filter(
        (v) =>
          !v.is_unavailable &&
          !unavailableSet.has(v.video_id) &&
          (v.source_platform === 'facebook' || v.video_id.startsWith('fb_')),
      ),
    [allVideos, unavailableSet],
  );

  const filteredVideos = useMemo(() => {
    const query = debouncedSearchQuery.trim().toLowerCase();
    const matched = allVideos.filter((v) => {
      if (v.is_short || v.is_unavailable || unavailableSet.has(v.video_id)) {
        return false;
      }

      const isFb =
        v.source_platform === 'facebook' || v.video_id.startsWith('fb_');

      // Không gian "Phim Chiếu Rạp" độc lập hoàn toàn với bộ lọc kênh Đã đăng ký
      if (viewMode === 'theatrical') {
        if (!isTheatricalMovieVideo(v)) return false;
        if (
          cinemaFormatFilter !== 'all' &&
          resolveCinemaFormat(v) !== cinemaFormatFilter
        ) {
          return false;
        }
        if (!matchesTheatricalSafeCategory(v, theatricalCategory)) {
          return false;
        }
      } else if (viewMode === 'facebook') {
        // Không gian "Kho Phim FB": chỉ hiển thị các video nguồn Facebook thuộc user hiện tại
        if (!isFb) return false;
        if (videoType === 'episode' && v.video_type !== 'episode') {
          return false;
        }
        if (videoType === 'full_movie' && v.video_type !== 'full_movie') {
          return false;
        }
        if (genreFilter !== 'all' && v.detected_genre !== genreFilter) {
          return false;
        }
      } else {
        if (viewMode === 'watch_later') {
          if (!watchLaterSet.has(v.video_id)) return false;
        } else {
          // Video Facebook chỉ xuất hiện trong tab Đã đăng ký khi bật "Nối tập vào bộ YouTube trùng tên"
          if (isFb) {
            if (!v.merge_with_youtube) return false;
          } else if (!selectedChannelIds.has(v.channel_id)) {
            // Cô lập tuyệt đối tab Đã đăng ký & Đang cày dở theo danh sách kênh của chính user
            return false;
          }
          if (viewMode === 'continue') {
            if (!(v.progress_seconds > 0 && !v.is_completed)) return false;
          } else {
            if (!showTrailers && v.video_type === 'trailer') return false;
            if (videoType === 'episode' && v.video_type !== 'episode') {
              return false;
            }
            if (videoType === 'full_movie' && v.video_type !== 'full_movie') {
              return false;
            }
          }
        }
        if (genreFilter !== 'all' && v.detected_genre !== genreFilter) {
          return false;
        }
      }

      if (onlyUnwatched) {
        const isWatched =
          v.is_completed ||
          (v.duration_seconds > 0 &&
            v.progress_seconds / v.duration_seconds >= 0.9);
        if (isWatched) return false;
      }
      if (query) {
        const matchTitle = v.title.toLowerCase().includes(query);
        const matchSeries =
          v.series_name?.toLowerCase().includes(query) ?? false;
        const matchChannel =
          v.channel_title?.toLowerCase().includes(query) ?? false;
        if (!matchTitle && !matchSeries && !matchChannel) return false;
      }
      return true;
    });

    if (sortBy === 'shuffle') {
      return [...matched].sort(
        (a, b) =>
          computeShuffleScore(a.video_id, shuffleSeed) -
          computeShuffleScore(b.video_id, shuffleSeed),
      );
    }
    if (sortBy === 'hot') {
      const hotOnly = matched.filter(
        (v) => normalizeHotBadge(v.hot_badge) !== null,
      );
      const target = hotOnly.length > 0 ? [...hotOnly] : [...matched];
      const latestTs = target.reduce((max, item) => {
        const ts = new Date(item.published_at).getTime();
        return Number.isFinite(ts) && ts > max ? ts : max;
      }, 0);
      const refNowMs = latestTs > 0 ? latestTs + 3_600_000 : 3_600_000;
      return target.sort((a, b) => {
        const aBadge = normalizeHotBadge(a.hot_badge);
        const bBadge = normalizeHotBadge(b.hot_badge);
        const aHot = aBadge === 'Phim Hot' ? 2 : aBadge === 'Đáng xem' ? 1 : 0;
        const bHot = bBadge === 'Phim Hot' ? 2 : bBadge === 'Đáng xem' ? 1 : 0;
        if (aHot !== bHot) return bHot - aHot;
        const scoreDiff = (b.hot_score ?? 0) - (a.hot_score ?? 0);
        if (Math.abs(scoreDiff) > 0.5) return scoreDiff;
        const aVel = computeViewsPerHour(a.view_count, a.published_at, refNowMs);
        const bVel = computeViewsPerHour(b.view_count, b.published_at, refNowMs);
        if (Math.abs(bVel - aVel) > 0.1) return bVel - aVel;
        const viewDiff = (b.view_count ?? 0) - (a.view_count ?? 0);
        if (viewDiff !== 0) return viewDiff;
        return (
          new Date(b.published_at).getTime() - new Date(a.published_at).getTime()
        );
      });
    }
    if (sortBy === 'most_viewed') {
      return [...matched].sort((a, b) => {
        const viewDiff = (b.view_count ?? 0) - (a.view_count ?? 0);
        if (viewDiff !== 0) return viewDiff;
        return (
          new Date(b.published_at).getTime() - new Date(a.published_at).getTime()
        );
      });
    }
    if (sortBy === 'longest') {
      return [...matched].sort(
        (a, b) => b.duration_seconds - a.duration_seconds,
      );
    }
    if (sortBy === 'title_asc') {
      return [...matched].sort((a, b) => a.title.localeCompare(b.title, 'vi'));
    }
    // Mặc định: Mới nhất (published_at DESC)
    return [...matched].sort(
      (a, b) =>
        new Date(b.published_at).getTime() - new Date(a.published_at).getTime(),
    );
  }, [
    allVideos,
    selectedChannelIds,
    watchLaterSet,
    viewMode,
    cinemaFormatFilter,
    theatricalCategory,
    showTrailers,
    videoType,
    onlyUnwatched,
    genreFilter,
    debouncedSearchQuery,
    sortBy,
    shuffleSeed,
    unavailableSet,
  ]);

  const activeVideo = useMemo(() => {
    if (!activeVideoId) return null;
    return (
      allVideos.find((v) => v.video_id === activeVideoId) ??
      exploreVideos.find((v) => v.video_id === activeVideoId) ??
      null
    );
  }, [allVideos, exploreVideos, activeVideoId]);

  // Gom nhóm toàn bộ video tập lẻ thành các Bộ phim (Series Playlist) ngay trong bộ nhớ
  // - Khi ở Kho Phim FB: chỉ gom các video Facebook của user
  // - Khi ở Đã đăng ký: gom các kênh YouTube đang bật + các tập FB đã bật "Nối tập vào bộ YouTube trùng tên"
  const allSeriesGroups = useMemo(() => {
    const channelVideos = allVideos.filter((v) => {
      if (v.is_unavailable || unavailableSet.has(v.video_id)) return false;
      const isFb =
        v.source_platform === 'facebook' || v.video_id.startsWith('fb_');
      if (viewMode === 'facebook') {
        return isFb;
      }
      if (isFb) {
        return v.merge_with_youtube === true;
      }
      return selectedChannelIds.has(v.channel_id);
    });
    if (viewMode === 'facebook') {
      return groupFacebookVideosIntoSeries(channelVideos);
    }
    return groupVideosIntoSeries(channelVideos);
  }, [allVideos, selectedChannelIds, unavailableSet, viewMode]);

  const filteredSeriesGroups = useMemo(() => {
    const query = debouncedSearchQuery.trim().toLowerCase();
    return allSeriesGroups.filter((series) => {
      if (genreFilter !== 'all' && series.detectedGenre !== genreFilter) {
        return false;
      }
      if (
        onlyUnwatched &&
        series.episodes.length > 0 &&
        series.episodes.every((ep) => ep.isWatched)
      ) {
        return false;
      }
      if (query) {
        const matchSeries = series.seriesTitle.toLowerCase().includes(query);
        const matchChannel = series.channelTitle.toLowerCase().includes(query);
        const matchEp = series.episodes.some((ep) =>
          ep.video.title.toLowerCase().includes(query),
        );
        if (!matchSeries && !matchChannel && !matchEp) return false;
      }
      return true;
    });
  }, [allSeriesGroups, genreFilter, onlyUnwatched, debouncedSearchQuery]);

  const totalSeriesEpisodesCount = useMemo(
    () => filteredSeriesGroups.reduce((acc, s) => acc + s.totalEpisodes, 0),
    [filteredSeriesGroups],
  );

  // Thanh "Xem tiếp" (Continue Watching Shelf): tối đa 6 video xem > 30s và tiến độ < 92%, sắp xếp gần nhất trước
  const continueWatchingVideos = useMemo(() => {
    return allVideos
      .filter((v) => {
        if (v.is_short) return false;
        if (!selectedChannelIds.has(v.channel_id)) {
          return false;
        }
        if (v.is_completed) return false;
        if (v.progress_seconds <= 30) return false;
        if (
          v.duration_seconds > 0 &&
          v.progress_seconds / v.duration_seconds >= 0.92
        ) {
          return false;
        }
        return true;
      })
      .sort((a, b) => {
        const aTime = new Date(a.last_watched_at ?? a.published_at).getTime();
        const bTime = new Date(b.last_watched_at ?? b.published_at).getTime();
        return bTime - aTime;
      })
      .slice(0, 6);
  }, [allVideos, selectedChannelIds]);

  const activeSeries = useMemo(() => {
    if (!activeSeriesKey) return null;
    return (
      allSeriesGroups.find((s) => s.seriesKey === activeSeriesKey) ?? null
    );
  }, [activeSeriesKey, allSeriesGroups]);

  const filteredExploreVideos = useMemo(() => {
    const query = debouncedSearchQuery.trim().toLowerCase();
    return exploreVideos.filter((v) => {
      if (query) {
        const matchTitle = v.title.toLowerCase().includes(query);
        const matchChannel =
          v.channel_title?.toLowerCase().includes(query) ?? false;
        if (!matchTitle && !matchChannel) return false;
      }
      return true;
    });
  }, [exploreVideos, debouncedSearchQuery]);

  // Danh sách hiển thị ở Vùng B:
  // - Khi ở tab Khám phá: hiển thị video đề xuất (loại video đang phát nếu có)
  // - Khi đang xem phim ở tab Đã đăng ký: dùng danh sách gợi ý đã xáo trộn & loại video đang phát
  const displayFeedVideos = useMemo(() => {
    if (viewMode === 'explore') {
      return activeVideo
        ? filteredExploreVideos.filter(
            (v) => v.video_id !== activeVideo.video_id,
          )
        : filteredExploreVideos;
    }

    if (!activeVideo) {
      return filteredVideos;
    }

    const videoMap = new Map(allVideos.map((v) => [v.video_id, v]));
    const ordered: CinemaVideoItem[] = [];
    for (const id of recommendedOrderIds) {
      if (id === activeVideo.video_id) continue;
      const item = videoMap.get(id);
      if (item && !item.is_short) {
        ordered.push(item);
      }
    }
    return ordered;
  }, [
    viewMode,
    activeVideo,
    filteredExploreVideos,
    filteredVideos,
    allVideos,
    recommendedOrderIds,
  ]);

  const nextVideo = useMemo(() => {
    if (!activeVideo || displayFeedVideos.length === 0) return null;
    return displayFeedVideos[0];
  }, [activeVideo, displayFeedVideos]);

  // Chọn video -> cập nhật danh sách gợi ý xáo trộn + tự động cuộn mượt lên Theater Stage
  const handleSelectVideo = useCallback(
    (video: CinemaVideoItem) => {
      skipNextScrollRestoreRef.current = true;
      setIsPlayerMinimized(false);
      setActiveVideoId(video.video_id);
      if (
        activeSeries &&
        !activeSeries.episodes.some((ep) => ep.video.video_id === video.video_id)
      ) {
        setActiveSeriesKey(null);
      }
      const pool = allVideos.filter(
        (v) =>
          !v.is_short &&
          (viewMode === 'theatrical'
            ? isTheatricalMovieVideo(v)
            : selectedChannelIds.has(v.channel_id)),
      );
      setRecommendedOrderIds(buildRecommendationIds(pool, video));

      requestAnimationFrame(() => {
        mainScrollRef.current?.scrollTo({ top: 0, behavior: 'smooth' });
        theaterStageRef.current?.scrollIntoView({
          behavior: 'smooth',
          block: 'start',
        });
      });
    },
    [allVideos, selectedChannelIds, activeSeries, viewMode],
  );

  // Phát 1 video từ Hàng đợi phát (`watchQueue`) đồng thời gỡ khỏi hàng đợi
  const handlePlayFromQueue = useCallback(
    (video: CinemaVideoItem) => {
      handleRemoveFromQueue(video.video_id);
      handleSelectVideo(video);
    },
    [handleRemoveFromQueue, handleSelectVideo],
  );

  // Danh sách tập sắp công chiếu (`is_upcoming = true`) thuộc các kênh đang bật
  const upcomingPremiereVideos = useMemo(() => {
    return allVideos
      .filter(
        (v) => v.is_upcoming === true && selectedChannelIds.has(v.channel_id),
      )
      .sort((a, b) => {
        const aMs = a.scheduled_start_at
          ? new Date(a.scheduled_start_at).getTime()
          : Number.POSITIVE_INFINITY;
        const bMs = b.scheduled_start_at
          ? new Date(b.scheduled_start_at).getTime()
          : Number.POSITIVE_INFINITY;
        return aMs - bMs;
      });
  }, [allVideos, selectedChannelIds]);

  // Chọn 1 Bộ phim (Series Card) -> mở sân khấu TheaterStage ở chế độ Playlist & phát tập phù hợp nhất
  const handleSelectSeries = useCallback(
    (series: SeriesGroup) => {
      skipNextScrollRestoreRef.current = true;
      setIsPlayerMinimized(false);
      const targetVideo = series.recommendedEpisode.video;
      setActiveSeriesKey(series.seriesKey);
      setActiveVideoId(targetVideo.video_id);

      const pool = allVideos.filter(
        (v) => !v.is_short && selectedChannelIds.has(v.channel_id),
      );
      setRecommendedOrderIds(buildRecommendationIds(pool, targetVideo));

      requestAnimationFrame(() => {
        mainScrollRef.current?.scrollTo({ top: 0, behavior: 'smooth' });
        theaterStageRef.current?.scrollIntoView({
          behavior: 'smooth',
          block: 'start',
        });
      });
    },
    [allVideos, selectedChannelIds],
  );

  // Tự động lưu tiến độ xem (UPSERT public.watch_progress) + cập nhật state local tức thì
  const handleSaveWatchProgress = useCallback(
    (videoId: string, progressSeconds: number, durationSeconds: number) => {
      const safeProgress = Math.max(0, Math.floor(progressSeconds));
      const safeDuration = Math.max(0, Math.floor(durationSeconds));
      const isCompleted =
        safeDuration > 0 ? safeProgress / safeDuration >= 0.9 : false;

      const nowIso = new Date().toISOString();
      setAllVideos((prev) =>
        prev.map((v) =>
          v.video_id === videoId
            ? {
                ...v,
                progress_seconds: safeProgress,
                duration_seconds:
                  safeDuration > 0 ? safeDuration : v.duration_seconds,
                is_completed: v.is_completed || isCompleted,
                last_watched_at: nowIso,
              }
            : v,
        ),
      );

      if (authStatus !== 'authenticated') return;

      void fetch('/api/watch-progress', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        keepalive: true,
        body: JSON.stringify({
          videoId,
          progressSeconds: safeProgress,
          durationSeconds: safeDuration,
        }),
      }).catch(() => {
        // Bỏ qua lỗi mạng tạm thời khi tự động lưu ngầm
      });
    },
    [authStatus],
  );

  const loadExploreFeed = useCallback(
    async (forceRefresh = false) => {
      if (authStatus !== 'authenticated') return;
      setIsLoadingExplore(true);
      isLoadingMoreExploreRef.current = false;
      setIsLoadingMoreExplore(false);
      explorePageTokensRef.current = {};

      try {
        const res = await fetch(
          `/api/youtube/explore?page=1${forceRefresh ? '&refresh=true' : ''}`,
        );
        const payload = (await res.json().catch(() => ({}))) as {
          keywords?: string[];
          videos?: CinemaVideoItem[];
          page?: number;
          hasMore?: boolean;
          pageTokens?: Record<string, string>;
          cached?: boolean;
          error?: string;
        };

        if (!res.ok) {
          toast.error(payload.error || 'Không thể tải đề xuất Khám phá.');
          return;
        }

        setExploreKeywords(payload.keywords ?? []);
        setExploreVideos(payload.videos ?? []);
        setExplorePage(payload.page ?? 1);
        setHasMoreExplore(Boolean(payload.hasMore));
        explorePageTokensRef.current = payload.pageTokens ?? {};
        setHasLoadedExplore(true);

        if (forceRefresh) {
          toast.success(
            `Đã làm mới ${payload.videos?.length ?? 0} video đề xuất đúng gu!`,
          );
        }
      } catch {
        toast.error('Lỗi kết nối khi tải đề xuất Khám phá YouTube.');
      } finally {
        setIsLoadingExplore(false);
      }
    },
    [authStatus],
  );

  const handleLoadMoreExplore = useCallback(async () => {
    if (
      isLoadingMoreExploreRef.current ||
      isLoadingExplore ||
      !hasMoreExplore ||
      authStatus !== 'authenticated'
    ) {
      return;
    }

    isLoadingMoreExploreRef.current = true;
    setIsLoadingMoreExplore(true);

    const nextPage = explorePage + 1;
    const recentExcludeIds = exploreVideos
      .slice(-120)
      .map((v) => v.video_id)
      .join(',');

    const params = new URLSearchParams({
      page: String(nextPage),
      refresh: 'false',
    });
    if (Object.keys(explorePageTokensRef.current).length > 0) {
      params.set('pageTokens', JSON.stringify(explorePageTokensRef.current));
    }
    if (recentExcludeIds) {
      params.set('excludeIds', recentExcludeIds);
    }

    try {
      const res = await fetch(`/api/youtube/explore?${params.toString()}`);
      const payload = (await res.json().catch(() => ({}))) as {
        keywords?: string[];
        videos?: CinemaVideoItem[];
        page?: number;
        hasMore?: boolean;
        pageTokens?: Record<string, string>;
        error?: string;
      };

      if (!res.ok) {
        toast.error(payload.error || 'Không thể tải thêm đề xuất Khám phá.');
        if (res.status === 429) {
          setHasMoreExplore(false);
        }
        return;
      }

      const incoming = payload.videos ?? [];
      if (incoming.length > 0) {
        setExploreVideos((prev) => {
          const seen = new Set(prev.map((v) => v.video_id));
          const merged = [...prev];
          for (const item of incoming) {
            if (!seen.has(item.video_id)) {
              seen.add(item.video_id);
              merged.push(item);
            }
          }
          return merged;
        });
      }

      if (payload.keywords && payload.keywords.length > 0) {
        setExploreKeywords((prev) =>
          Array.from(new Set([...prev, ...payload.keywords!])).slice(0, 9),
        );
      }

      setExplorePage(payload.page ?? nextPage);
      setHasMoreExplore(Boolean(payload.hasMore));
      explorePageTokensRef.current = payload.pageTokens ?? {};
    } catch {
      toast.error('Lỗi kết nối khi tải thêm gợi ý Khám phá.');
    } finally {
      isLoadingMoreExploreRef.current = false;
      setIsLoadingMoreExplore(false);
    }
  }, [
    authStatus,
    isLoadingExplore,
    hasMoreExplore,
    explorePage,
    exploreVideos,
  ]);

  const handleChangeViewMode = useCallback(
    (mode: WorkspaceViewMode) => {
      saveCurrentTabScroll();
      // Khi đang phát video và chuyển sang không gian khác (Khám phá / Phim Chiếu Rạp / Xem sau), tự động thu nhỏ thành Floating Miniplayer không ngắt phát
      if (activeVideoId && mode !== viewMode) {
        setIsPlayerMinimized(true);
      }
      setViewMode(mode);
      setIsVaultOpen(false);
      if (mode === 'explore' && !hasLoadedExplore && !isLoadingExplore) {
        void loadExploreFeed(false);
      }
    },
    [
      saveCurrentTabScroll,
      activeVideoId,
      viewMode,
      hasLoadedExplore,
      isLoadingExplore,
      loadExploreFeed,
    ],
  );

  const handleChangeVideoType = useCallback(
    (nextType: VideoTypeFilter) => {
      saveCurrentTabScroll();
      setVideoType(nextType);
    },
    [saveCurrentTabScroll],
  );

  const handleSubscribeChannel = useCallback(
    async (
      channelIdOrHandle: string,
      channelTitle?: string,
      genreTags?: PrimaryGenreTag[],
    ) => {
      const cleanTarget = channelIdOrHandle.trim();
      if (!cleanTarget) return;
      setSubscribingChannelId(cleanTarget);
      try {
        const res = await fetch('/api/youtube/subscribe', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            channelId: cleanTarget,
            handleOrUrl: cleanTarget,
            channelTitle,
            genreTags,
          }),
        });

        const payload = (await res.json().catch(() => ({}))) as {
          channelTitle?: string;
          fetchedVideosCount?: number;
          channels?: ChannelWithSelection[];
          videos?: CinemaVideoItem[];
          code?: string;
          error?: string;
        };

        if (!res.ok) {
          if (payload.code === 'TOKEN_EXPIRED' || res.status === 401) {
            toast.error(
              payload.error ||
                'Token Google đã hết hạn hoặc thiếu quyền đăng ký kênh. Vui lòng đăng nhập lại bằng Google.',
              {
                duration: 8000,
                action: {
                  label: 'Đăng nhập lại',
                  onClick: () => router.push('/login'),
                },
              },
            );
          } else {
            toast.error(payload.error || 'Không thể thêm kênh này.');
          }
          return;
        }

        if (payload.channels) setChannels(payload.channels);
        if (payload.videos) setAllVideos(payload.videos);
        router.refresh();

        toast.success(
          `Đã thêm "${payload.channelTitle || channelTitle || cleanTarget}" & đồng bộ ${payload.fetchedVideosCount ?? 0} video thật từ YouTube vào AniSub!`,
        );
      } catch {
        toast.error('Lỗi kết nối khi thêm kênh YouTube.');
      } finally {
        setSubscribingChannelId(null);
      }
    },
    [router],
  );

  const handleNavigateLogin = () => {
    router.push('/login');
  };

  const handleSignOut = async () => {
    try {
      if (
        process.env.NEXT_PUBLIC_SUPABASE_URL &&
        process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY
      ) {
        const supabase = createClient();
        await supabase.auth.signOut();
      }
      setUser(null);
      setAuthStatus('unauthenticated');
      toast.info('Đã đăng xuất khỏi AniSub.');
      router.push('/login');
      router.refresh();
    } catch {
      toast.error('Không thể đăng xuất lúc này.');
    }
  };

  const [isYtConsentGuideOpen, setIsYtConsentGuideOpen] = useState(false);
  const [isRedirectingToGoogleConsent, setIsRedirectingToGoogleConsent] =
    useState(false);
  const [vaultFocusInputSignal, setVaultFocusInputSignal] = useState(0);

  const requestYouTubeIncrementalAuth = useCallback(async () => {
    setIsRedirectingToGoogleConsent(true);
    try {
      window.sessionStorage.setItem('anisub_resume_yt_sync', '1');
    } catch {
      // Ignore storage errors
    }

    toast.info('Đang mở màn hình cấp quyền đọc danh sách kênh YouTube...');
    try {
      const supabase = createClient();
      const { error } = await supabase.auth.signInWithOAuth({
        provider: 'google',
        options: {
          redirectTo: `${window.location.origin}/auth/callback`,
          scopes: 'https://www.googleapis.com/auth/youtube.readonly',
          queryParams: {
            include_granted_scopes: 'true',
            prompt: 'consent',
          },
        },
      });
      if (error) {
        try {
          window.sessionStorage.removeItem('anisub_resume_yt_sync');
        } catch {
          // Ignore storage errors
        }
        setIsRedirectingToGoogleConsent(false);
        toast.error(`Không thể xin quyền YouTube: ${error.message}`);
      }
    } catch {
      try {
        window.sessionStorage.removeItem('anisub_resume_yt_sync');
      } catch {
        // Ignore storage errors
      }
      setIsRedirectingToGoogleConsent(false);
      toast.error('Không thể khởi tạo phiên cấp quyền YouTube từ Google.');
    }
  }, []);

  const handleSyncFromYouTube = useCallback(
    async (options?: { skipIncrementalAuth?: boolean }) => {
      if (authStatus !== 'authenticated') {
        toast.warning(
          'Vui lòng đăng nhập Google hợp lệ trước khi đồng bộ YouTube.',
        );
        return;
      }

      setIsSyncing(true);
      try {
        let clientProviderToken: string | undefined;
        try {
          const supabase = createClient();
          const {
            data: { session },
          } = await supabase.auth.getSession();
          clientProviderToken = session?.provider_token || undefined;
        } catch {
          clientProviderToken = undefined;
        }

        const res = await fetch('/api/youtube/sync-channels', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            force: true,
            providerToken: clientProviderToken,
          }),
        });

        const payload = (await res.json().catch(() => ({}))) as {
          syncedCount?: number;
          lastSyncedAt?: string;
          channels?: ChannelWithSelection[];
          videos?: CinemaVideoItem[];
          code?: string;
          error?: string;
        };

        if (!res.ok) {
          const needsYouTubePermission =
            res.status === 401 ||
            payload.code === 'TOKEN_EXPIRED' ||
            payload.code === 'INSUFFICIENT_PERMISSIONS' ||
            (res.status === 403 &&
              /insufficientPermissions|youtube\.readonly/i.test(
                payload.error || '',
              ));

          if (needsYouTubePermission) {
            if (!options?.skipIncrementalAuth) {
              // Mở hộp thoại hướng dẫn 2 bước thân thiện trước khi chuyển sang Google
              setIsYtConsentGuideOpen(true);
              return;
            }
            toast.error(
              payload.error ||
                'Chưa có quyền đọc danh sách kênh YouTube. Vui lòng thử lại và chấp nhận quyền truy cập YouTube.',
            );
            return;
          }

          toast.error(payload.error || 'Không thể đồng bộ kênh từ YouTube.');
          return;
        }

        if (payload.channels) {
          setChannels(payload.channels);
        }
        if (payload.videos) {
          setAllVideos(payload.videos);
        }
        if (process.env.NODE_ENV !== 'development' && payload.lastSyncedAt) {
          setLastSyncedAt(payload.lastSyncedAt);
        } else {
          setLastSyncedAt(null);
        }

        toast.success(
          `Đã đồng bộ thành công ${payload.syncedCount ?? 0} kênh đăng ký từ YouTube!`,
        );
      } catch {
        toast.error('Lỗi kết nối máy chủ khi đồng bộ kênh YouTube.');
      } finally {
        setIsSyncing(false);
      }
    },
    [authStatus],
  );

  // Tự động mở Kho Kênh và tiếp tục đồng bộ YouTube sau khi user hoàn tất cấp quyền tăng dần (Incremental Auth)
  const hasCheckedResumeYtSyncRef = useRef(false);
  useEffect(() => {
    if (authStatus !== 'authenticated' || hasCheckedResumeYtSyncRef.current) {
      return;
    }
    hasCheckedResumeYtSyncRef.current = true;

    let shouldResume = false;
    try {
      shouldResume =
        window.sessionStorage.getItem('anisub_resume_yt_sync') === '1';
      if (shouldResume) {
        window.sessionStorage.removeItem('anisub_resume_yt_sync');
      }
    } catch {
      shouldResume = false;
    }

    if (!shouldResume) return;

    const rafId = window.requestAnimationFrame(() => {
      setIsVaultOpen(true);
      void handleSyncFromYouTube({ skipIncrementalAuth: true });
    });
    return () => window.cancelAnimationFrame(rafId);
  }, [authStatus, handleSyncFromYouTube]);

  const persistChannelToggle = async (
    channelId: string,
    isSelected: boolean,
    genreTags: PrimaryGenreTag[],
  ) => {
    setBusyChannelId(channelId);
    const previousChannels = channels;

    setChannels((prev) =>
      prev.map((ch) =>
        ch.channel_id === channelId
          ? {
              ...ch,
              is_selected: isSelected,
              genre_tag: genreTags[0],
              genre_tags: genreTags,
            }
          : ch,
      ),
    );

    try {
      const res = await fetch('/api/channels/toggle', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          channelId,
          isSelected,
          genreTags,
          genreTag: genreTags[0],
        }),
      });

      const payload = (await res.json().catch(() => ({}))) as {
        fetchedVideosCount?: number;
        newVideosCount?: number;
        aiClassified?: boolean;
        warning?: string | null;
        channels?: ChannelWithSelection[];
        videos?: CinemaVideoItem[];
        totalVideosCount?: number;
        hasMoreVideos?: boolean;
        error?: string;
      };

      if (!res.ok) {
        setChannels(previousChannels);
        toast.error(payload.error || 'Không thể cập nhật kênh.');
        return;
      }

      if (payload.channels) {
        setChannels(payload.channels);
      }
      if (payload.videos) {
        setAllVideos(payload.videos);
      }

      if (payload.warning) {
        toast.warning(payload.warning);
      } else if (isSelected) {
        if (genreTags.length >= 2 && payload.aiClassified) {
          toast.success(
            `Gemini Vision đã phân loại ${payload.newVideosCount ?? payload.fetchedVideosCount ?? 0} video mới theo ${genreTags.join(' / ')}!`,
          );
        } else {
          toast.success(
            `Đã cập nhật kênh (${genreTags.join(' / ')}) & đồng bộ ${payload.fetchedVideosCount ?? 0} video (${payload.newVideosCount ?? 0} mới)!`,
          );
        }
      } else {
        toast.info('Đã ẩn kênh khỏi rạp phim AniSub.');
      }
    } catch {
      setChannels(previousChannels);
      toast.error('Lỗi kết nối khi cập nhật kênh.');
    } finally {
      setBusyChannelId(null);
    }
  };

  const handleToggleChannel = (channelId: string, nextSelected: boolean) => {
    const current = channels.find((c) => c.channel_id === channelId);
    const defaultFallback = userCategories[0]?.name
      ? [userCategories[0].name]
      : [];
    const genreTags: PrimaryGenreTag[] =
      current?.genre_tags && current.genre_tags.length > 0
        ? current.genre_tags
        : defaultFallback;
    void persistChannelToggle(channelId, nextSelected, genreTags);
  };

  const handleToggleChannelGenreTag = (
    channelId: string,
    tag: PrimaryGenreTag,
  ) => {
    const current = channels.find((c) => c.channel_id === channelId);
    if (!current) return;

    const currentTags = current.genre_tags ?? [];
    const exists = currentTags.some(
      (t) => t.toLowerCase() === tag.toLowerCase(),
    );

    const nextTags = exists
      ? currentTags.filter((t) => t.toLowerCase() !== tag.toLowerCase())
      : [...currentTags, tag];

    void persistChannelToggle(channelId, current.is_selected, nextTags);
  };

  const handleCreateCategory = useCallback(
    async (name: string, color: CategoryColorKey): Promise<boolean> => {
      try {
        const res = await fetch('/api/categories', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name, color }),
        });
        const payload = (await res.json().catch(() => ({}))) as {
          category?: UserCategoryItem;
          error?: string;
        };
        if (!res.ok || !payload.category) {
          toast.error(payload.error || 'Không thể tạo thể loại mới.');
          return false;
        }
        setUserCategories((prev) => [...prev, payload.category!]);
        toast.success(`Đã thêm thể loại "${payload.category.name}".`);
        return true;
      } catch {
        toast.error('Lỗi kết nối khi tạo thể loại mới.');
        return false;
      }
    },
    [],
  );

  const handleUpdateCategory = useCallback(
    async (
      id: string,
      name: string,
      color: CategoryColorKey,
    ): Promise<boolean> => {
      try {
        const res = await fetch('/api/categories', {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ id, name, color }),
        });
        const payload = (await res.json().catch(() => ({}))) as {
          category?: UserCategoryItem;
          previousName?: string;
          error?: string;
        };
        if (!res.ok || !payload.category) {
          toast.error(payload.error || 'Không thể cập nhật thể loại.');
          return false;
        }
        const updated = payload.category;
        const oldName = payload.previousName;

        setUserCategories((prev) =>
          prev.map((c) => (c.id === updated.id ? updated : c)),
        );

        if (oldName && oldName !== updated.name) {
          setChannels((prev) =>
            prev.map((ch) => {
              const nextTags = (ch.genre_tags ?? []).map((t) =>
                t === oldName ? updated.name : t,
              );
              return {
                ...ch,
                genre_tags: nextTags,
                assigned_categories: nextTags,
                genre_tag: nextTags[0] ?? UNASSIGNED_CATEGORY_LABEL,
              };
            }),
          );
          setAllVideos((prev) =>
            prev.map((v) =>
              v.detected_genre === oldName
                ? { ...v, detected_genre: updated.name }
                : v,
            ),
          );
          setGenreFilter((prev) => (prev === oldName ? updated.name : prev));
        }

        toast.success(`Đã cập nhật thể loại "${updated.name}".`);
        return true;
      } catch {
        toast.error('Lỗi kết nối khi cập nhật thể loại.');
        return false;
      }
    },
    [],
  );

  const handleDeleteCategory = useCallback(async (id: string): Promise<boolean> => {
    try {
      const res = await fetch(`/api/categories?id=${encodeURIComponent(id)}`, {
        method: 'DELETE',
      });
      const payload = (await res.json().catch(() => ({}))) as {
        deletedName?: string;
        error?: string;
      };
      if (!res.ok) {
        toast.error(payload.error || 'Không thể xóa thể loại.');
        return false;
      }
      const deletedName = payload.deletedName;
      setUserCategories((prev) => prev.filter((c) => c.id !== id));

      if (deletedName) {
        setChannels((prev) =>
          prev.map((ch) => {
            const nextTags = (ch.genre_tags ?? []).filter(
              (t) => t !== deletedName,
            );
            return {
              ...ch,
              genre_tags: nextTags,
              assigned_categories: nextTags,
              genre_tag: nextTags[0] ?? UNASSIGNED_CATEGORY_LABEL,
            };
          }),
        );
        setGenreFilter((prev) => (prev === deletedName ? 'all' : prev));
      }

      toast.success(
        deletedName
          ? `Đã xóa thể loại "${deletedName}".`
          : 'Đã xóa thể loại.',
      );
      return true;
    } catch {
      toast.error('Lỗi kết nối khi xóa thể loại.');
      return false;
    }
  }, []);

  const handleReclassifyChannel = async (channelId: string) => {
    const current = channels.find((c) => c.channel_id === channelId);
    if (!current) return;

    setBusyChannelId(channelId);
    try {
      const res = await fetch('/api/channels/reclassify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          channelId,
          genreTags: current.genre_tags,
        }),
      });

      const payload = (await res.json().catch(() => ({}))) as {
        reclassifiedCount?: number;
        channels?: ChannelWithSelection[];
        videos?: CinemaVideoItem[];
        error?: string;
      };

      if (!res.ok) {
        toast.error(payload.error || 'Không thể quét lại phân loại AI.');
        return;
      }

      if (payload.channels) setChannels(payload.channels);
      if (payload.videos) setAllVideos(payload.videos);

      toast.success(
        `Gemini Vision đã phân loại lại ${payload.reclassifiedCount ?? 0} video cho kênh "${current.title}"!`,
      );
    } catch {
      toast.error('Lỗi kết nối khi chạy Quét AI lại.');
    } finally {
      setBusyChannelId(null);
    }
  };

  const handleVideoUnavailable = useCallback(
    (videoId: string) => {
      if (!videoId || reportedUnavailableRef.current.has(videoId)) return;
      reportedUnavailableRef.current.add(videoId);

      // Ẩn ngay thẻ video chết link (120x90 placeholder) trong 0ms
      setUnavailableVideoIds((prev) =>
        prev.includes(videoId) ? prev : [...prev, videoId],
      );

      if (authStatus !== 'authenticated') return;
      void fetch('/api/videos/unavailable', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ videoId }),
        keepalive: true,
      }).catch(() => {});
    },
    [authStatus],
  );

  // Nạp bù thống kê lượt xem (`view_count`), `like_count` và chấm điểm `🔥 Phim Hot` / `⭐ Đáng xem` theo lô 250 video/lượt
  const runStatsBackfillLoop = useCallback(
    async (options?: { channelId?: string; maxRounds?: number }) => {
      const maxRounds = options?.maxRounds ?? 12;
      const toastId = 'anisub-stats-backfill';
      let totalUpdated = 0;
      let totalHot = 0;
      let totalWorth = 0;
      let migrationRequired = false;
      const excludeIds: string[] = [];

      for (let round = 1; round <= maxRounds; round += 1) {
        const res = await fetch('/api/videos/backfill', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            channelId: options?.channelId,
            batchSize: 250,
            excludeIds: excludeIds.slice(-1500),
          }),
        });

        const payload = (await res.json().catch(() => ({}))) as {
          processedCount?: number;
          updatedCount?: number;
          remainingCount?: number;
          hasMore?: boolean;
          hotCount?: number;
          worthWatchingCount?: number;
          processedIds?: string[];
          migrationRequired?: boolean;
          error?: string;
        };

        if (!res.ok) {
          if (payload.migrationRequired) {
            migrationRequired = true;
            toast.warning(
              payload.error ||
                'Vui lòng chạy câu lệnh ALTER TABLE bổ sung cột view_count/hot_badge trên Supabase SQL Editor.',
              { id: toastId, duration: 7000 },
            );
          }
          break;
        }

        const processed = payload.processedCount ?? 0;
        if (processed === 0) break;

        totalUpdated += payload.updatedCount ?? 0;
        totalHot += payload.hotCount ?? 0;
        totalWorth += payload.worthWatchingCount ?? 0;
        if (Array.isArray(payload.processedIds)) {
          excludeIds.push(...payload.processedIds);
        }

        const remaining = payload.remainingCount ?? 0;
        if (payload.hasMore && remaining > 0) {
          toast.loading(
            `Đang nạp bù lượt xem & chấm độ hot: đã xử lý ${totalUpdated} video (còn ${remaining})...`,
            { id: toastId },
          );
        } else {
          break;
        }
      }

      if (!migrationRequired) {
        toast.dismiss(toastId);
      }

      return { totalUpdated, totalHot, totalWorth, migrationRequired };
    },
    [],
  );

  // Helper dùng chung: Đồng bộ trọn bộ 1 kênh theo 3 bước nhỏ gọn (< 3s/lượt, chống treo & chống timeout 100%):
  // (1) Toàn bộ YouTube Playlists (6 playlist/lượt) -> (2) Toàn bộ uploads (3 trang/lượt tới Tập 1) -> (3) Backfill lượt xem & độ hot
  const syncSingleChannelFull = useCallback(
    async (
      channel: ChannelWithSelection,
      onProgress?: (info: {
        phaseLabel: string;
        processedCount: number;
        newCount: number;
      }) => void,
    ): Promise<{
      processedCount: number;
      newCount: number;
      playlistsCount: number;
      backfilledCount: number;
      warning: string | null;
      error: string | null;
    }> => {
      let processedCount = 0;
      let newCount = 0;
      let playlistsCount = 0;
      let lastWarning: string | null = null;

      // PHA 1: Kéo toàn bộ YouTube Playlists chính thức của kênh theo từng lô 6 playlist
      let playlistOffset = 0;
      let hasMorePlaylists = true;
      let plSafety = 0;

      while (hasMorePlaylists && plSafety < 40) {
        plSafety += 1;
        onProgress?.({
          phaseLabel:
            plSafety === 1
              ? 'Đang quét Danh sách phát YouTube'
              : `Playlists (${playlistsCount})`,
          processedCount,
          newCount,
        });

        const res = await fetch('/api/channels/sync', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            channelId: channel.channel_id,
            genreTags: channel.genre_tags,
            mode: 'playlists',
            playlistOffset,
            playlistBatchSize: 6,
          }),
        });

        const payload = (await res.json().catch(() => ({}))) as {
          hasMore?: boolean;
          processedCount?: number;
          upsertedCount?: number;
          fetchedCount?: number;
          newVideosCount?: number;
          playlistsSyncedCount?: number;
          totalPlaylists?: number;
          nextPlaylistOffset?: number;
          warning?: string | null;
          error?: string;
        };

        if (!res.ok) {
          return {
            processedCount,
            newCount,
            playlistsCount,
            backfilledCount: 0,
            warning: lastWarning,
            error: payload.error || 'Lỗi đồng bộ Playlist kênh.',
          };
        }

        processedCount += payload.processedCount ?? payload.fetchedCount ?? 0;
        newCount += payload.newVideosCount ?? 0;
        playlistsCount += payload.playlistsSyncedCount ?? 0;
        if (payload.warning) lastWarning = payload.warning;

        const totalPl = payload.totalPlaylists ?? playlistsCount;
        onProgress?.({
          phaseLabel:
            totalPl > 0
              ? `Playlists ${Math.min(playlistsCount, totalPl)}/${totalPl}`
              : 'Playlists',
          processedCount,
          newCount,
        });

        hasMorePlaylists = Boolean(
          payload.hasMore &&
            typeof payload.nextPlaylistOffset === 'number' &&
            payload.nextPlaylistOffset > playlistOffset,
        );
        playlistOffset = payload.nextPlaylistOffset ?? playlistOffset + 6;
      }

      // PHA 2: Kéo toàn bộ video lẻ qua uploads playlist (3 trang/lượt ~ 150 video, không dừng sớm khi gặp video trùng)
      let nextPageToken: string | null = null;
      let hasMoreUploads = true;
      let isFirstUploadChunk = true;
      let uploadSafety = 0;

      while (hasMoreUploads && uploadSafety < 50) {
        uploadSafety += 1;
        onProgress?.({
          phaseLabel: `Video kênh (lượt ${uploadSafety})`,
          processedCount,
          newCount,
        });

        const res = await fetch('/api/channels/sync', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            channelId: channel.channel_id,
            genreTags: channel.genre_tags,
            mode: 'uploads',
            pageToken: nextPageToken,
            resetCursor: isFirstUploadChunk,
            maxPages: 3,
          }),
        });
        isFirstUploadChunk = false;

        const payload = (await res.json().catch(() => ({}))) as {
          hasMore?: boolean;
          nextPageToken?: string | null;
          processedCount?: number;
          upsertedCount?: number;
          fetchedCount?: number;
          newVideosCount?: number;
          warning?: string | null;
          error?: string;
        };

        if (!res.ok) {
          return {
            processedCount,
            newCount,
            playlistsCount,
            backfilledCount: 0,
            warning: lastWarning,
            error: payload.error || 'Lỗi đồng bộ lịch sử video kênh.',
          };
        }

        processedCount += payload.processedCount ?? payload.fetchedCount ?? 0;
        newCount += payload.newVideosCount ?? 0;
        if (payload.warning) lastWarning = payload.warning;

        onProgress?.({
          phaseLabel: `Video kênh (lượt ${uploadSafety})`,
          processedCount,
          newCount,
        });

        hasMoreUploads = Boolean(payload.hasMore && payload.nextPageToken);
        nextPageToken = payload.nextPageToken ?? null;
      }

      // PHA 3: Nạp bù view_count & chấm hot_badge nếu kênh còn video cũ chưa có thống kê
      onProgress?.({
        phaseLabel: 'Chấm lượt xem & độ hot',
        processedCount,
        newCount,
      });
      const bf = await runStatsBackfillLoop({
        channelId: channel.channel_id,
        maxRounds: 6,
      });

      return {
        processedCount,
        newCount,
        playlistsCount,
        backfilledCount: bf.totalUpdated,
        warning: lastWarning,
        error: null,
      };
    },
    [runStatsBackfillLoop],
  );

  // Đồng bộ toàn bộ lịch sử tập + Playlists + Thống kê cho 1 kênh cụ thể
  const handleLoadMoreChannelVideos = async (channelId: string) => {
    const current = channels.find((c) => c.channel_id === channelId);
    if (!current || isSyncingAllLibrary) return;

    setBusyChannelId(channelId);
    setChannelSyncProgress({ channelId, fetchedCount: 0, newCount: 0 });

    try {
      const result = await syncSingleChannelFull(current, (info) => {
        setChannelSyncProgress({
          channelId,
          fetchedCount: info.processedCount,
          newCount: info.newCount,
        });
      });

      if (result.error) {
        toast.error(result.error);
        return;
      }

      // Sau khi đồng bộ xong kênh, làm mới dữ liệu ngoài màn hình chính ngay lập tức
      const wsRes = await fetch('/api/workspace', { cache: 'no-store' });
      if (wsRes.ok) {
        const wsData = (await wsRes.json().catch(() => ({}))) as {
          channels?: ChannelWithSelection[];
          videos?: CinemaVideoItem[];
        };
        if (Array.isArray(wsData.channels)) setChannels(wsData.channels);
        if (Array.isArray(wsData.videos)) setAllVideos(wsData.videos);
      }

      if (result.warning) {
        toast.warning(result.warning);
      } else {
        toast.success(
          `Đã đồng bộ ${result.processedCount} video (${result.playlistsCount} Playlist, +${result.newCount} mới) cho kênh "${current.title}"!`,
        );
      }
    } catch {
      toast.error('Lỗi kết nối khi đồng bộ toàn bộ lịch sử tập kênh.');
    } finally {
      setBusyChannelId(null);
      setChannelSyncProgress(null);
    }
  };

  // Nút tổng "Đồng bộ toàn bộ kho phim": tự động chạy tuần tự qua 100% các kênh đang kích hoạt
  const handleSyncAllActiveChannels = useCallback(async () => {
    const activeList = channels.filter((c) => c.is_selected);
    if (activeList.length === 0 || isSyncingAllLibrary) return;

    setIsSyncingAllLibrary(true);
    let grandProcessed = 0;
    let grandNew = 0;
    let grandPlaylists = 0;
    let failedChannels = 0;

    try {
      for (let i = 0; i < activeList.length; i += 1) {
        const ch = activeList[i];
        setBusyChannelId(ch.channel_id);
        setFullLibrarySyncProgress({
          currentIndex: i + 1,
          totalChannels: activeList.length,
          channelTitle: ch.title,
          phaseLabel: 'Khởi tạo',
          processedCount: grandProcessed,
          newCount: grandNew,
        });

        const res = await syncSingleChannelFull(ch, (info) => {
          setFullLibrarySyncProgress({
            currentIndex: i + 1,
            totalChannels: activeList.length,
            channelTitle: ch.title,
            phaseLabel: info.phaseLabel,
            processedCount: grandProcessed + info.processedCount,
            newCount: grandNew + info.newCount,
          });
        });

        if (res.error) {
          failedChannels += 1;
        } else {
          grandProcessed += res.processedCount;
          grandNew += res.newCount;
          grandPlaylists += res.playlistsCount;
        }
      }

      // Chạy thêm 1 vòng backfill tổng thể cho các phim chiếu rạp / video còn sót
      await runStatsBackfillLoop({ maxRounds: 6 });

      // Tự động làm mới toàn bộ dữ liệu ngoài màn hình chính ngay lập tức
      const wsRes = await fetch('/api/workspace', { cache: 'no-store' });
      if (wsRes.ok) {
        const wsData = (await wsRes.json().catch(() => ({}))) as {
          channels?: ChannelWithSelection[];
          videos?: CinemaVideoItem[];
        };
        if (Array.isArray(wsData.channels)) setChannels(wsData.channels);
        if (Array.isArray(wsData.videos)) setAllVideos(wsData.videos);
      }
      setLastSyncedAt(new Date().toISOString());

      if (failedChannels > 0) {
        toast.warning(
          `Hoàn tất đồng bộ ${activeList.length - failedChannels}/${activeList.length} kênh (${grandPlaylists} Playlist, ${grandProcessed} video, +${grandNew} mới).`,
        );
      } else {
        toast.success(
          `🎉 Đã đồng bộ trọn bộ ${activeList.length} kênh (${grandPlaylists} Playlist, ${grandProcessed} video, +${grandNew} tập mới)!`,
        );
      }
    } catch {
      toast.error('Lỗi kết nối trong quá trình đồng bộ toàn bộ kho phim.');
    } finally {
      setIsSyncingAllLibrary(false);
      setFullLibrarySyncProgress(null);
      setBusyChannelId(null);
      setChannelSyncProgress(null);
    }
  }, [
    channels,
    isSyncingAllLibrary,
    syncSingleChannelFull,
    runStatsBackfillLoop,
  ]);

  const handleChangeChannelDefaultCategory = useCallback(
    async (channelId: string, defaultCategory: ChannelDefaultCategory) => {
      const prevChannels = channels;
      const prevVideos = allVideos;
      const lockedGenre = mapDefaultCategoryToGenre(defaultCategory);

      // Optimistic UI 0ms: khóa ngay danh mục kênh và đồng bộ các video chưa khóa tay của kênh
      setChannels((prev) =>
        prev.map((ch) =>
          ch.channel_id === channelId
            ? {
                ...ch,
                default_category: defaultCategory,
                ...(lockedGenre
                  ? { genre_tag: lockedGenre, genre_tags: [lockedGenre] }
                  : { genre_tags: ['Phim AI', 'HH2D'] }),
              }
            : ch,
        ),
      );
      if (lockedGenre) {
        setAllVideos((prev) =>
          prev.map((v) =>
            v.channel_id === channelId && !v.is_manual_tag
              ? { ...v, detected_genre: lockedGenre }
              : v,
          ),
        );
      }

      setBusyChannelId(channelId);
      try {
        const res = await fetch('/api/channels/default-category', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            channelId,
            defaultCategory,
            applyToExisting: true,
          }),
        });

        const payload = (await res.json().catch(() => ({}))) as {
          updatedVideosCount?: number;
          channels?: ChannelWithSelection[];
          videos?: CinemaVideoItem[];
          warning?: string | null;
          error?: string;
        };

        if (!res.ok) {
          setChannels(prevChannels);
          setAllVideos(prevVideos);
          toast.error(payload.error || 'Không thể khóa danh mục cho kênh.');
          return;
        }

        if (payload.channels) setChannels(payload.channels);
        if (payload.videos) setAllVideos(payload.videos);

        if (lockedGenre) {
          toast.success(
            `🔒 Đã khóa kênh ở danh mục ${lockedGenre} & đồng bộ ${payload.updatedVideosCount ?? 0} video!`,
          );
        } else {
          toast.info('Đã chuyển kênh sang chế độ phân loại Tự động (AUTO).');
        }
      } catch {
        setChannels(prevChannels);
        setAllVideos(prevVideos);
        toast.error('Lỗi kết nối khi lưu khóa danh mục kênh.');
      } finally {
        setBusyChannelId(null);
      }
    },
    [channels, allVideos],
  );

  const handleCycleVideoGenre = useCallback(
    async (video: CinemaVideoItem, nextGenre: PrimaryGenreTag) => {
      const previousVideos = allVideos;

      // Tính toán optimistic seriesKey để cập nhật tức thì mọi tập cùng bộ đang hiển thị
      const targetInfo = extractSeriesInfo({
        videoId: video.video_id,
        channelId: video.channel_id,
        title: video.title,
        channelTitle: video.channel_title,
        seriesName: video.series_name,
      });

      setAllVideos((prev) =>
        prev.map((v) => {
          if (v.video_id === video.video_id) {
            return { ...v, detected_genre: nextGenre, is_manual_tag: true };
          }
          if (
            !targetInfo.isStandalone &&
            v.channel_id === video.channel_id
          ) {
            const vInfo = extractSeriesInfo({
              videoId: v.video_id,
              channelId: v.channel_id,
              title: v.title,
              channelTitle: v.channel_title,
              seriesName: v.series_name,
            });
            if (vInfo.seriesKey === targetInfo.seriesKey) {
              return { ...v, detected_genre: nextGenre, is_manual_tag: true };
            }
          }
          return v;
        }),
      );

      try {
        const res = await fetch('/api/videos/update-genre', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            videoId: video.video_id,
            detectedGenre: nextGenre,
          }),
        });

        const payload = (await res.json().catch(() => ({}))) as {
          updatedVideoIds?: string[];
          propagatedCount?: number;
          seriesTitle?: string;
          warning?: string | null;
          error?: string;
        };

        if (!res.ok) {
          setAllVideos(previousVideos);
          toast.error(payload.error || 'Không thể đổi nhãn cho video.');
          return;
        }

        const updatedSet = new Set(
          payload.updatedVideoIds?.length
            ? payload.updatedVideoIds
            : [video.video_id],
        );
        const propagatedCount = payload.propagatedCount ?? updatedSet.size;

        setAllVideos((prev) =>
          prev.map((v) =>
            updatedSet.has(v.video_id)
              ? { ...v, detected_genre: nextGenre, is_manual_tag: true }
              : v,
          ),
        );

        if (payload.warning) {
          toast.warning(payload.warning);
        } else {
          // Smart Learn on Manual Fix: cho phép bấm 1 chạm áp dụng luôn làm mặc định cho cả kênh
          toast.success(
            `Đã cập nhật tag ${nextGenre} cho toàn bộ ${propagatedCount} tập của bộ phim`,
            {
              duration: 6000,
              action: {
                label: 'Áp dụng cho cả kênh',
                onClick: () => {
                  void handleChangeChannelDefaultCategory(
                    video.channel_id,
                    mapGenreToDefaultCategory(nextGenre),
                  );
                },
              },
            },
          );
        }
      } catch {
        setAllVideos(previousVideos);
        toast.error('Lỗi kết nối khi lưu nhãn thủ công.');
      }
    },
    [allVideos, handleChangeChannelDefaultCategory],
  );

  const handleReclassifyAll = async () => {
    setIsReclassifyingAll(true);
    try {
      const channelTags: Record<string, PrimaryGenreTag[]> = {};
      for (const ch of channels) {
        if (ch.is_selected) {
          channelTags[ch.channel_id] = ch.genre_tags;
        }
      }

      const res = await fetch('/api/videos/reclassify-all', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ channelTags }),
      });

      const payload = (await res.json().catch(() => ({}))) as {
        totalVideos?: number;
        updatedCount?: number;
        changedCount?: number;
        skippedManualCount?: number;
        aiScannedCount?: number;
        seriesScannedCount?: number;
        warning?: string | null;
        channels?: ChannelWithSelection[];
        videos?: CinemaVideoItem[];
        error?: string;
      };

      if (!res.ok) {
        toast.error(payload.error || 'Không thể quét lại nhãn AI toàn bộ.');
        return;
      }

      if (payload.channels) setChannels(payload.channels);
      if (payload.videos) setAllVideos(payload.videos);
      router.refresh();

      if (payload.warning) {
        toast.warning(payload.warning);
      } else {
        const seriesNote =
          typeof payload.seriesScannedCount === 'number' &&
          payload.seriesScannedCount > 0
            ? `quét ${payload.seriesScannedCount} bộ phim và `
            : '';
        toast.success(
          `Gemini Vision đã ${seriesNote}phân loại lại ${payload.updatedCount ?? 0}/${payload.totalVideos ?? 0} video (đổi nhãn: ${payload.changedCount ?? 0}, khóa thủ công: ${payload.skippedManualCount ?? 0})!`,
        );
      }
    } catch {
      toast.error('Lỗi kết nối khi chạy Quét lại nhãn AI.');
    } finally {
      setIsReclassifyingAll(false);
    }
  };

  const handleResumeContinueVideo = useCallback(
    (video: CinemaVideoItem) => {
      const matchedSeries = allSeriesGroups.find((s) =>
        s.episodes.some((ep) => ep.video.video_id === video.video_id),
      );
      if (matchedSeries) {
        setActiveSeriesKey(matchedSeries.seriesKey);
      }
      handleSelectVideo(video);
    },
    [allSeriesGroups, handleSelectVideo],
  );

  const handleRemoveFromContinue = useCallback(
    async (videoId: string) => {
      const previousVideos = allVideos;
      setAllVideos((prev) =>
        prev.map((v) =>
          v.video_id === videoId
            ? {
                ...v,
                progress_seconds: 0,
                is_completed: false,
                last_watched_at: null,
              }
            : v,
        ),
      );

      if (authStatus !== 'authenticated') return;

      try {
        const res = await fetch('/api/watch-progress', {
          method: 'DELETE',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ videoId }),
        });
        if (!res.ok) {
          setAllVideos(previousVideos);
          toast.error('Không thể xóa khỏi danh sách xem tiếp.');
        }
      } catch {
        setAllVideos(previousVideos);
        toast.error('Lỗi kết nối khi xóa khỏi danh sách xem tiếp.');
      }
    },
    [allVideos, authStatus],
  );

  const handleUpdateSeriesStatus = useCallback(
    async (series: SeriesGroup, nextStatus: UserSeriesStatus | null) => {
      // Optimistic UI 0ms: cập nhật giao diện ngay lập tức, lưu trạng thái cũ để rollback nếu đồng bộ thất bại
      let previousValue: UserSeriesStatus | undefined;
      setSeriesStatuses((prev) => {
        previousValue = prev[series.seriesKey];
        const copy = { ...prev };
        if (nextStatus === null) {
          delete copy[series.seriesKey];
        } else {
          copy[series.seriesKey] = nextStatus;
        }
        return copy;
      });

      // Chế độ Khách (Guest): lưu trạng thái theo dõi/ẩn ngay vào localStorage
      if (authStatus !== 'authenticated') {
        try {
          const nextMap = { ...seriesStatuses };
          if (nextStatus === null) delete nextMap[series.seriesKey];
          else nextMap[series.seriesKey] = nextStatus;
          window.localStorage.setItem(
            'anisub_guest_series_status',
            JSON.stringify(nextMap),
          );
        } catch {
          // Ignore storage errors
        }
        if (nextStatus === 'following') {
          toast.success(`⭐ Đã theo dõi & ghim "${series.seriesTitle}" lên đầu`);
        } else if (nextStatus === 'hidden') {
          toast.info(`Đã ẩn bộ phim "${series.seriesTitle}"`);
        } else {
          toast.info(`Đã khôi phục "${series.seriesTitle}"`);
        }
        return;
      }

      try {
        const res = await fetch('/api/series/status', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            channelId: series.channelId,
            seriesKey: series.seriesKey,
            status: nextStatus,
          }),
        });

        const payload = (await res.json().catch(() => ({}))) as {
          ok?: boolean;
          error?: string;
        };

        if (!res.ok) {
          setSeriesStatuses((prev) => {
            const copy = { ...prev };
            if (previousValue === undefined) {
              delete copy[series.seriesKey];
            } else {
              copy[series.seriesKey] = previousValue;
            }
            return copy;
          });
          toast.error(payload.error || 'Không thể lưu trạng thái bộ phim.');
          return;
        }

        if (nextStatus === 'following') {
          toast.success(`⭐ Đã theo dõi & ghim "${series.seriesTitle}" lên đầu`);
        } else if (nextStatus === 'hidden') {
          toast.info(`Đã ẩn bộ phim "${series.seriesTitle}"`);
        } else {
          toast.info(`Đã khôi phục "${series.seriesTitle}"`);
        }
      } catch {
        setSeriesStatuses((prev) => {
          const copy = { ...prev };
          if (previousValue === undefined) {
            delete copy[series.seriesKey];
          } else {
            copy[series.seriesKey] = previousValue;
          }
          return copy;
        });
        toast.error('Lỗi kết nối khi lưu trạng thái bộ phim.');
      }
    },
    [authStatus, seriesStatuses],
  );

  // Smart Delta Sync + Playlists + Backfill thống kê lượt xem/độ hot (background hoặc thủ công)
  const runDeltaSync = useCallback(
    async (force: boolean) => {
      if (
        authStatus !== 'authenticated' ||
        selectedChannelIds.size === 0 ||
        isDeltaSyncing
      ) {
        return;
      }

      setIsDeltaSyncing(true);
      const syncToastId = force ? 'anisub-delta-sync' : undefined;
      if (force) {
        toast.loading(
          'Đang quét tập mới & đồng bộ Danh sách phát YouTube...',
          { id: syncToastId },
        );
      }

      try {
        const res = await fetch('/api/channels/delta-sync', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ force }),
        });

        const payload = (await res.json().catch(() => ({}))) as {
          skipped?: boolean;
          newVideosCount?: number;
          playlistsSyncedCount?: number;
          syncedChannelsCount?: number;
          videos?: CinemaVideoItem[];
          channels?: ChannelWithSelection[];
          warning?: string | null;
          error?: string;
        };

        if (syncToastId) {
          toast.dismiss(syncToastId);
        }

        if (!res.ok) {
          if (force) {
            toast.error(payload.error || 'Không thể kiểm tra tập mới lúc này.');
          }
          return;
        }

        try {
          window.localStorage.setItem(
            DELTA_SYNC_STORAGE_KEY,
            String(Date.now()),
          );
        } catch {
          // Ignore storage error
        }

        if (payload.channels) {
          setChannels(payload.channels);
        }
        if (Array.isArray(payload.videos) && payload.videos.length > 0) {
          setAllVideos(payload.videos);
        }
        if (force || (payload.newVideosCount ?? 0) > 0) {
          setLastSyncedAt(new Date().toISOString());
        }

        // Khi user chủ động bấm "Cập nhật tập mới": chạy nạp bù thống kê view_count & hot_badge cho kho cũ
        let backfillUpdated = 0;
        let migrationRequired = false;
        if (force) {
          const bf = await runStatsBackfillLoop({ maxRounds: 12 });
          backfillUpdated = bf.totalUpdated;
          migrationRequired = bf.migrationRequired;

          if (backfillUpdated > 0) {
            const wsRes = await fetch('/api/workspace', { cache: 'no-store' });
            if (wsRes.ok) {
              const wsData = (await wsRes.json().catch(() => ({}))) as {
                channels?: ChannelWithSelection[];
                videos?: CinemaVideoItem[];
              };
              if (Array.isArray(wsData.channels)) setChannels(wsData.channels);
              if (Array.isArray(wsData.videos)) setAllVideos(wsData.videos);
            }
          }
        }

        if (migrationRequired) {
          return;
        }

        const newCount = payload.newVideosCount ?? 0;
        const plCount = payload.playlistsSyncedCount ?? 0;
        if (newCount > 0 || backfillUpdated > 0 || (force && plCount > 0)) {
          const parts: string[] = [];
          if (newCount > 0) parts.push(`${newCount} tập mới`);
          if (plCount > 0) parts.push(`${plCount} Playlist YouTube`);
          if (backfillUpdated > 0) {
            parts.push(`lượt xem & độ hot cho ${backfillUpdated} video`);
          }
          toast.success(`🔔 Đã đồng bộ ${parts.join(', ')}!`);
        } else if (force) {
          toast.info('Kho phim đã ở trạng thái mới nhất!');
        }
      } catch {
        if (syncToastId) {
          toast.dismiss(syncToastId);
        }
        if (force) {
          toast.error('Lỗi kết nối khi kiểm tra tập mới.');
        }
      } finally {
        setIsDeltaSyncing(false);
      }
    },
    [authStatus, selectedChannelIds.size, isDeltaSyncing, runStatsBackfillLoop],
  );

  // Tự động dọn sạch các nhãn (Chiếu Rạp) bị gắn nhầm theo heuristic cũ trong DB
  useEffect(() => {
    if (
      hasTriggeredCleanCinemaRef.current ||
      authStatus !== 'authenticated' ||
      allVideos.length === 0
    ) {
      return;
    }

    const hasLegacyMistagged = allVideos.some(
      (v) =>
        typeof v.series_name === 'string' &&
        /\(Chiếu\s*Rạp\)/i.test(v.series_name),
    );

    if (!hasLegacyMistagged) return;
    hasTriggeredCleanCinemaRef.current = true;

    void fetch('/api/admin/clean-cinema-tags', { method: 'POST' })
      .then((res) => {
        if (!res.ok) return;
        setAllVideos((prev) =>
          prev.map((v) => {
            if (
              typeof v.series_name === 'string' &&
              /\(Chiếu\s*Rạp\)/i.test(v.series_name)
            ) {
              return {
                ...v,
                series_name:
                  v.series_name.replace(/\s*\(Chiếu\s*Rạp\)\s*/gi, ' ').trim() ||
                  null,
              };
            }
            return v;
          }),
        );
      })
      .catch(() => {});
  }, [authStatus, allVideos]);

  // Quét tự động / thủ công / tải thêm không giới hạn kho Phim Chiếu Rạp (Incremental Discovery + nextPageToken)
  const runTheatricalDiscover = useCallback(
    async (
      force: boolean,
      showFeedback = false,
      isLoadMore = false,
    ) => {
      if (isDiscoveringTheatricalRef.current) return;
      isDiscoveringTheatricalRef.current = true;

      try {
        await Promise.resolve();
        if (isLoadMore) {
          setIsLoadingMoreTheatrical(true);
        } else {
          setIsLoadingTheatrical(true);
        }

        try {
          window.localStorage.setItem(
            CINEMA_DISCOVER_STORAGE_KEY,
            String(Date.now()),
          );
        } catch {
          // Ignore storage error
        }

        const res = await fetch(
          `/api/cinema/discover${force ? '?force=true' : ''}`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              force,
              pageTokens: theatricalPageTokensRef.current,
              round: theatricalRoundRef.current,
            }),
            keepalive: true,
          },
        );

        const payload = (await res.json().catch(() => ({}))) as {
          discoveredCount?: number;
          totalTheatricalCount?: number;
          nextPageTokens?: Record<string, string>;
          nextRound?: number;
          movies?: CinemaVideoItem[];
          error?: string;
        };

        if (res.ok) {
          if (payload.nextPageTokens) {
            theatricalPageTokensRef.current = payload.nextPageTokens;
          }
          if (typeof payload.nextRound === 'number') {
            theatricalRoundRef.current = payload.nextRound;
          }

          const incoming = payload.movies ?? [];
          if (incoming.length > 0) {
            setAllVideos((prev) => {
              const map = new Map(prev.map((v) => [v.video_id, v]));
              for (const item of incoming) {
                const existing = map.get(item.video_id);
                if (!existing) {
                  map.set(item.video_id, item);
                } else {
                  map.set(item.video_id, {
                    ...existing,
                    ...item,
                    progress_seconds: existing.progress_seconds,
                    is_completed: existing.is_completed,
                    last_watched_at: existing.last_watched_at,
                  });
                }
              }
              return Array.from(map.values());
            });
          }

          // Đồng bộ lại danh sách từ /api/workspace để hiển thị ngay các phim rạp mới mà không cần F5
          const wsRes = await fetch('/api/workspace').catch(() => null);
          if (wsRes && wsRes.ok) {
            const wsData = (await wsRes.json().catch(() => ({}))) as {
              videos?: CinemaVideoItem[];
              channels?: ChannelWithSelection[];
            };
            if (Array.isArray(wsData.videos) && wsData.videos.length > 0) {
              setAllVideos(wsData.videos);
            }
            if (Array.isArray(wsData.channels) && wsData.channels.length > 0) {
              setChannels(wsData.channels);
            }
          }

          if (showFeedback) {
            if ((payload.discoveredCount ?? 0) > 0) {
              toast.success(
                `🎬 Đã săn & xác minh thêm ${payload.discoveredCount} phim chiếu rạp mới (Tổng ${payload.totalTheatricalCount ?? incoming.length} phim)!`,
              );
            } else {
              toast.info(
                `Đã đào sâu thêm trang YouTube mới — Kho hiện có ${payload.totalTheatricalCount ?? incoming.length} phim chiếu rạp đã xác minh.`,
              );
            }
          }
        }
      } catch {
        // Silent background fail — không hiển thị toast lỗi làm phiền người xem
      } finally {
        isDiscoveringTheatricalRef.current = false;
        setIsLoadingTheatrical(false);
        setIsLoadingMoreTheatrical(false);
      }
    },
    [],
  );

  // Giai đoạn 2 (Two-Stage Fast Hydration): Ngay sau khi 30 thẻ đầu tiên đã hiển thị tức thì (< 200ms),
  // âm thầm nạp nốt toàn bộ phần còn lại của kho 6.000+ video qua GET /api/workspace (vượt giới hạn 1.000 dòng PostgREST)
  // và gộp mượt vào RAM để Ctrl+K và Phim Bộ luôn đủ 100% tập mà không làm đơ lần mở trang đầu
  useEffect(() => {
    if (
      hasHydratedFullCatalogRef.current ||
      !initialHasMoreVideos ||
      authStatus !== 'authenticated'
    ) {
      return;
    }

    hasHydratedFullCatalogRef.current = true;
    let cancelled = false;
    let idleId: number | null = null;

    const hydrateRemainingCatalog = async () => {
      if (cancelled) return;
      try {
        const res = await fetch('/api/workspace', { cache: 'no-store' });
        if (!res.ok || cancelled) return;
        const data = (await res.json().catch(() => ({}))) as {
          videos?: CinemaVideoItem[];
          channels?: ChannelWithSelection[];
          categories?: UserCategoryItem[];
        };
        if (cancelled) return;

        if (Array.isArray(data.categories) && data.categories.length > 0) {
          setUserCategories(data.categories);
        }

        if (Array.isArray(data.videos) && data.videos.length > 0) {
          setAllVideos((prev) => {
            const localProgressMap = new Map(
              prev.map((v) => [
                v.video_id,
                {
                  progress_seconds: v.progress_seconds,
                  is_completed: v.is_completed,
                  last_watched_at: v.last_watched_at,
                  ai_summary: v.ai_summary,
                },
              ]),
            );
            return data.videos!.map((item) => {
              const local = localProgressMap.get(item.video_id);
              if (!local) return item;
              return {
                ...item,
                progress_seconds: Math.max(
                  item.progress_seconds,
                  local.progress_seconds,
                ),
                is_completed: item.is_completed || local.is_completed,
                last_watched_at: local.last_watched_at ?? item.last_watched_at,
                ai_summary: local.ai_summary ?? item.ai_summary,
              };
            });
          });
        }

        if (Array.isArray(data.channels) && data.channels.length > 0) {
          setChannels(data.channels);
        }
      } catch {
        // Silent background fail — người dùng vẫn xem mượt 90 video đầu tiên
      }
    };

    const timer = window.setTimeout(() => {
      if (cancelled) return;
      if (typeof window.requestIdleCallback === 'function') {
        idleId = window.requestIdleCallback(
          () => {
            void hydrateRemainingCatalog();
          },
          { timeout: 1200 },
        );
      } else {
        void hydrateRemainingCatalog();
      }
    }, 120);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      if (
        idleId !== null &&
        typeof window.cancelIdleCallback === 'function'
      ) {
        window.cancelIdleCallback(idleId);
      }
    };
  }, [authStatus, initialHasMoreVideos]);

  // Tách luồng chạy ngầm: trì hoãn Background Auto-Sync kho Phim Chiếu Rạp bằng requestIdleCallback / 1500ms
  // để tuyệt đối không làm đứng thanh điều hướng khi người dùng vừa mở app hoặc vừa chuyển tab
  useEffect(() => {
    if (authStatus !== 'authenticated') return;

    const currentTheatricalCount = allVideos.filter((v) =>
      isTheatricalMovieVideo(v),
    ).length;

    let isStaleOrEmpty = currentTheatricalCount === 0;
    try {
      const rawTs = window.localStorage.getItem(CINEMA_DISCOVER_STORAGE_KEY);
      const lastTs = rawTs ? Number(rawTs) : 0;
      if (
        !Number.isFinite(lastTs) ||
        lastTs <= 0 ||
        Date.now() - lastTs >= CINEMA_DISCOVER_INTERVAL_MS
      ) {
        isStaleOrEmpty = true;
      }
    } catch {
      // Fallback sang server check
    }

    const shouldForceNow =
      viewMode === 'theatrical' && currentTheatricalCount === 0;
    if (!shouldForceNow && !isStaleOrEmpty) return;

    let cancelled = false;
    let idleId: number | null = null;
    const scheduleTask = () => {
      if (cancelled) return;
      void runTheatricalDiscover(
        shouldForceNow || currentTheatricalCount === 0,
        false,
      );
    };

    const delayMs = shouldForceNow ? 250 : 1500;
    const timeoutId = window.setTimeout(() => {
      if (cancelled) return;
      if (typeof window.requestIdleCallback === 'function') {
        idleId = window.requestIdleCallback(scheduleTask, { timeout: 2500 });
      } else {
        scheduleTask();
      }
    }, delayMs);

    return () => {
      cancelled = true;
      window.clearTimeout(timeoutId);
      if (
        idleId !== null &&
        typeof window.cancelIdleCallback === 'function'
      ) {
        window.cancelIdleCallback(idleId);
      }
    };
  }, [authStatus, viewMode, allVideos, runTheatricalDiscover]);

  // Khôi phục trạng thái Xem sau & Theo dõi bộ từ localStorage cho Khách (Guest chưa đăng nhập)
  useEffect(() => {
    if (authStatus === 'authenticated') return;
    const rafId = window.requestAnimationFrame(() => {
      try {
        const savedWatchLater = window.localStorage.getItem(
          'anisub_guest_watch_later',
        );
        if (savedWatchLater) {
          const parsed = JSON.parse(savedWatchLater) as string[];
          if (Array.isArray(parsed) && parsed.length > 0) {
            setWatchLaterList(parsed);
          }
        }
        const savedStatuses = window.localStorage.getItem(
          'anisub_guest_series_status',
        );
        if (savedStatuses) {
          const parsed = JSON.parse(savedStatuses) as Record<
            string,
            UserSeriesStatus
          >;
          if (parsed && typeof parsed === 'object') {
            setSeriesStatuses(parsed);
          }
        }
      } catch {
        // Ignore storage errors
      }
    });
    return () => window.cancelAnimationFrame(rafId);
  }, [authStatus]);

  // Tự động chạy ngầm Smart Delta Sync khi mở app (CHỈ chạy cho Admin)
  useEffect(() => {
    if (
      !isAdmin ||
      hasTriggeredAutoDeltaRef.current ||
      authStatus !== 'authenticated' ||
      selectedChannelIds.size === 0
    ) {
      return;
    }

    hasTriggeredAutoDeltaRef.current = true;

    let shouldRun = true;
    try {
      const raw = window.localStorage.getItem(DELTA_SYNC_STORAGE_KEY);
      const lastTs = raw ? Number(raw) : 0;
      if (Number.isFinite(lastTs) && lastTs > 0) {
        if (Date.now() - lastTs < DELTA_SYNC_INTERVAL_MS) {
          shouldRun = false;
        }
      }
    } catch {
      // Fallback sang server cooldown
    }

    if (!shouldRun) return;

    const timer = window.setTimeout(() => {
      void runDeltaSync(false);
    }, 1500);
    return () => window.clearTimeout(timer);
  }, [isAdmin, authStatus, selectedChannelIds.size, runDeltaSync]);

  const handleScrollToMainStage = useCallback(() => {
    mainScrollRef.current?.scrollTo({ top: 0, behavior: 'smooth' });
    theaterStageRef.current?.scrollIntoView({
      behavior: 'smooth',
      block: 'start',
    });
  }, []);

  const handleToggleWatchLater = useCallback(
    async (videoId: string) => {
      const prevList = watchLaterList;
      const alreadySaved = prevList.includes(videoId);
      const nextList = alreadySaved
        ? prevList.filter((id) => id !== videoId)
        : [videoId, ...prevList];

      setWatchLaterList(nextList);

      if (authStatus !== 'authenticated') {
        try {
          window.localStorage.setItem(
            'anisub_guest_watch_later',
            JSON.stringify(nextList),
          );
        } catch {
          // Ignore storage errors
        }
        toast.success(
          alreadySaved
            ? 'Đã bỏ khỏi danh sách Xem sau.'
            : 'Đã lưu vào danh sách Xem sau!',
        );
        return;
      }

      try {
        const res = await fetch('/api/videos/watch-later', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ videoId }),
        });

        const payload = (await res.json().catch(() => ({}))) as {
          saved?: boolean;
          warning?: string | null;
          error?: string;
        };

        if (!res.ok) {
          setWatchLaterList(prevList);
          toast.error(payload.error || 'Không thể cập nhật danh sách Xem sau.');
          return;
        }

        if (payload.warning) {
          toast.warning(payload.warning);
        } else if (payload.saved) {
          toast.success('Đã lưu vào danh sách Xem sau');
        } else {
          toast.info('Đã xóa khỏi danh sách Xem sau');
        }
      } catch {
        setWatchLaterList(prevList);
        toast.error('Lỗi kết nối khi lưu Xem sau.');
      }
    },
    [watchLaterList, authStatus],
  );

  const handleSummaryGenerated = useCallback(
    (videoId: string, aiSummary: string) => {
      setAllVideos((prev) =>
        prev.map((v) =>
          v.video_id === videoId ? { ...v, ai_summary: aiSummary } : v,
        ),
      );
    },
    [],
  );

  return (
    <div className="flex h-dvh w-full flex-col overflow-hidden bg-[var(--bg-canvas)] md:flex-row md:gap-3 md:p-3">
      <FloatingRail
        viewMode={viewMode}
        onChangeViewMode={handleChangeViewMode}
        isVaultOpen={isVaultOpen}
        onOpenVault={() => setIsVaultOpen(true)}
        selectedChannelCount={selectedChannelIds.size}
        watchLaterCount={watchLaterList.length}
        authStatus={authStatus}
        isAdmin={isAdmin}
        pendingRequestsCount={pendingRequestsCount}
        userEmail={user?.email}
        userFullName={user?.fullName}
        userAvatarUrl={user?.avatarUrl}
        onNavigateLogin={handleNavigateLogin}
        onOpenWhitelistModal={() => setIsWhitelistOpen(true)}
        onSignOut={handleSignOut}
        onBrandReload={handleBrandReload}
      />

      <main
        ref={mainScrollRef}
        className="flex min-w-0 flex-1 flex-col gap-3 overflow-x-hidden overflow-y-auto overscroll-y-contain px-2.5 pt-2.5 pb-[calc(4.75rem+env(safe-area-inset-bottom))] md:p-0 md:pr-0.5"
      >
        <div ref={theaterStageRef}>
          {activeVideo && (
            <TheaterStage
              key={activeVideo.video_id}
              video={activeVideo}
              nextVideo={nextVideo}
              activeSeries={activeSeries}
              activeSeriesStatus={
                activeSeries
                  ? (seriesStatuses[activeSeries.seriesKey] ?? null)
                  : null
              }
              onUpdateSeriesStatus={handleUpdateSeriesStatus}
              isWatchLater={watchLaterSet.has(activeVideo.video_id)}
              onToggleWatchLater={handleToggleWatchLater}
              watchQueue={watchQueue}
              onRemoveFromQueue={handleRemoveFromQueue}
              onMoveQueueItem={handleMoveQueueItem}
              onClearQueue={handleClearQueue}
              onPlayFromQueue={handlePlayFromQueue}
              isMinimized={isPlayerMinimized}
              onMinimize={() => setIsPlayerMinimized(true)}
              onExpandFromMini={() => {
                setIsPlayerMinimized(false);
                handleScrollToMainStage();
              }}
              onScrollToMainStage={handleScrollToMainStage}
              isChannelSubscribed={selectedChannelIds.has(
                activeVideo.channel_id,
              )}
              isSubscribingChannel={
                subscribingChannelId === activeVideo.channel_id
              }
              onSubscribeChannel={handleSubscribeChannel}
              onSelectVideo={handleSelectVideo}
              onSaveProgress={handleSaveWatchProgress}
              onSummaryGenerated={handleSummaryGenerated}
              onOpenFacebookImport={
                isAdmin
                  ? (seriesTitle) => {
                      setFbImportDefaultSeries(seriesTitle ?? '');
                      setIsFbImportOpen(true);
                    }
                  : undefined
              }
              onClose={() => {
                setIsPlayerMinimized(false);
                setActiveVideoId(null);
                setActiveSeriesKey(null);
              }}
            />
          )}

          {(!activeVideo || isPlayerMinimized) && (
            <CommandHub
              viewMode={viewMode}
              searchQuery={searchQuery}
              onChangeSearch={setSearchQuery}
              videoType={videoType}
              onChangeVideoType={handleChangeVideoType}
              showTrailers={showTrailers}
              onToggleTrailers={setShowTrailers}
              genreFilter={genreFilter}
              onChangeGenreFilter={setGenreFilter}
              availableCategories={activeChannelCategories}
              selectedChannelCount={selectedChannelIds.size}
              queueCount={watchQueue.length}
              onOpenVault={
                authStatus === 'authenticated'
                  ? () => setIsVaultOpen(true)
                  : undefined
              }
              onOpenFacebookImport={
                isAdmin
                  ? () => {
                      setFbImportDefaultSeries('');
                      setIsFbImportOpen(true);
                    }
                  : undefined
              }
              onOpenFacebookOrganizer={
                isAdmin ? () => setIsFbOrganizerOpen(true) : undefined
              }
              onOpenQueue={() => {
                if (watchQueue.length > 0) {
                  handlePlayFromQueue(watchQueue[0]);
                } else {
                  toast.info(
                    'Hàng đợi phát đang trống — di chuột lên thẻ phim và bấm "+ Hàng đợi" để thêm.',
                  );
                }
              }}
              cinemaFormatFilter={cinemaFormatFilter}
              onChangeCinemaFormatFilter={setCinemaFormatFilter}
              theatricalCategory={theatricalCategory}
              onChangeTheatricalCategory={setTheatricalCategory}
              totalTheatricalCount={totalTheatricalCount}
              sortBy={sortBy}
              onChangeSortBy={handleChangeSortBy}
              onlyUnwatched={onlyUnwatched}
              onToggleOnlyUnwatched={setOnlyUnwatched}
              totalMatchingVideos={
                viewMode === 'cinema' && videoType === 'episode'
                  ? filteredSeriesGroups.length
                  : displayFeedVideos.length
              }
              exploreKeywords={exploreKeywords}
              isLoadingExplore={isLoadingExplore}
              onRefreshExplore={() => void loadExploreFeed(true)}
              isDeltaSyncing={
                viewMode === 'theatrical'
                  ? isLoadingTheatrical || isLoadingMoreTheatrical
                  : isDeltaSyncing
              }
              onTriggerDeltaSync={
                viewMode === 'theatrical'
                  ? authStatus === 'authenticated'
                    ? () => void runTheatricalDiscover(true, true, false)
                    : undefined
                  : authStatus === 'authenticated' &&
                      selectedChannelIds.size > 0
                    ? () => void runDeltaSync(true)
                    : undefined
              }
            />
          )}
        </div>

        {/* Lịch công chiếu sắp ra mắt (`Upcoming Premieres`) — chỉ hiển thị khi có ít nhất 1 video is_upcoming */}
        {(!activeVideo || isPlayerMinimized) &&
          authStatus === 'authenticated' &&
          viewMode === 'cinema' &&
          upcomingPremiereVideos.length > 0 && (
            <UpcomingPremieresShelf
              videos={upcomingPremiereVideos}
              onSelectVideo={handleSelectVideo}
            />
          )}

        {/* Thanh "Xem Tiếp" (Continue Watching Shelf) ngay dưới Command Hub ở tab Tất cả & Tập mới */}
        {(!activeVideo || isPlayerMinimized) &&
          authStatus === 'authenticated' &&
          viewMode === 'cinema' &&
          (videoType === 'all' || videoType === 'episode') &&
          continueWatchingVideos.length > 0 && (
            <ContinueWatchingShelf
              videos={continueWatchingVideos}
              onResumeVideo={handleResumeContinueVideo}
              onRemoveFromContinue={handleRemoveFromContinue}
            />
          )}

        {(authStatus === 'authenticated' || viewMode === 'facebook') &&
        viewMode === 'facebook' &&
        facebookVideos.length === 0 ? (
          <section
            aria-label="Kho Phim FB đang trống"
            className="flex flex-1 flex-col items-center justify-center rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-6 py-16 text-center"
          >
            <h2 className="text-lg font-semibold text-[var(--text-primary)]">
              Kho Phim FB hiện chưa có tập nào
            </h2>
            <p className="mt-1.5 max-w-md text-sm text-[var(--text-secondary)]">
              {isAdmin
                ? 'Dán hàng loạt link video Facebook hoặc dùng nút Bookmarklet 1-Click để gom các tập phim bị cắt trên YouTube vào chung 1 nơi.'
                : 'Quản trị viên chưa thêm phim Facebook nào vào kho chung. Hãy quay lại sau hoặc xem các phim YouTube ở tab Đã đăng ký.'}
            </p>
            {isAdmin && (
              <button
                type="button"
                onClick={() => {
                  setFbImportDefaultSeries('');
                  setIsFbImportOpen(true);
                }}
                className="mt-5 inline-flex h-10 items-center gap-2 rounded-xl bg-[var(--accent-primary)] px-5 text-sm font-semibold text-[var(--accent-foreground)] transition-opacity hover:opacity-90 cursor-pointer"
              >
                <span>+ Nhập Link FB ngay</span>
              </button>
            )}
          </section>
        ) : (authStatus === 'authenticated' &&
            viewMode === 'cinema' &&
            videoType === 'episode' &&
            selectedChannelIds.size > 0) ||
          (viewMode === 'facebook' &&
            videoType !== 'full_movie' &&
            filteredSeriesGroups.length > 0) ? (
          <SeriesGrid
            seriesList={filteredSeriesGroups}
            activeSeriesKey={activeSeriesKey}
            totalEpisodesCount={totalSeriesEpisodesCount}
            seriesStatuses={seriesStatuses}
            categoryColorMap={categoryColorMap}
            sortBy={sortBy}
            shuffleSeed={shuffleSeed}
            queuedVideoIds={queuedVideoIds}
            onAddToQueue={handleAddToQueue}
            onSelectSeries={handleSelectSeries}
            onUpdateSeriesStatus={handleUpdateSeriesStatus}
            onVideoUnavailable={handleVideoUnavailable}
            onOpenVault={
              authStatus === 'authenticated'
                ? () => setIsVaultOpen(true)
                : undefined
            }
          />
        ) : (
          <StructuredCinemaRows
            authStatus={
              viewMode === 'facebook' && facebookVideos.length > 0
                ? 'authenticated'
                : authStatus
            }
            selectedChannelCount={selectedChannelIds.size}
            videos={displayFeedVideos}
            activeVideoId={activeVideo?.video_id ?? null}
            viewMode={viewMode}
            categoryNames={categoryNames}
            categoryColorMap={categoryColorMap}
            isLoadingExplore={isLoadingExplore}
            hasMoreExplore={hasMoreExplore}
            isLoadingMoreExplore={isLoadingMoreExplore}
            onLoadMoreExplore={handleLoadMoreExplore}
            isLoadingTheatrical={isLoadingTheatrical}
            isLoadingMoreTheatrical={isLoadingMoreTheatrical}
            totalTheatricalCount={totalTheatricalCount}
            onRefreshTheatrical={() => void runTheatricalDiscover(true, true, false)}
            onLoadMoreTheatrical={() => void runTheatricalDiscover(true, true, true)}
            selectedChannelIds={selectedChannelIds}
            watchLaterIds={watchLaterSet}
            queuedVideoIds={queuedVideoIds}
            onAddToQueue={handleAddToQueue}
            subscribingChannelId={subscribingChannelId}
            sectionHeading={
              viewMode === 'explore'
                ? 'Khám phá YouTube — Kênh mới hợp gu của bạn'
                : viewMode === 'theatrical'
                  ? 'Phim Chiếu Rạp — Anime/Hoạt Hình & Điện Ảnh Người Đóng'
                  : viewMode === 'facebook'
                    ? 'Kho Phim FB — Phim & Tập bổ sung từ Facebook'
                    : viewMode === 'watch_later'
                      ? `Danh sách Xem sau (${watchLaterList.length})`
                      : activeVideo
                        ? `Đề xuất cùng thể loại [${activeVideo.detected_genre ?? UNASSIGNED_CATEGORY_LABEL}] & Tập tiếp theo`
                        : undefined
            }
            sectionSubtitle={
              viewMode === 'explore'
                ? 'Gợi ý cá nhân hóa từ lịch sử xem & Like YouTube (đã lọc bỏ Shorts, ưu tiên kênh chưa theo dõi)'
                : viewMode === 'theatrical'
                  ? 'Kho phim điện ảnh chiếu rạp tích lũy không giới hạn (65–165 phút), xác minh thực tế qua Google Search Grounding & chặn tuyệt đối Kinh dị'
                  : viewMode === 'facebook'
                    ? 'Quản lý bộ phim, đánh số tập và phát trực tiếp qua trình phát nhúng Facebook'
                    : viewMode === 'watch_later'
                      ? 'Các video bạn đã đánh dấu lưu lại để cày sau — bấm biểu tượng Bookmark để gỡ sau khi xem xong'
                      : activeVideo
                        ? 'Ưu tiên tập kế tiếp cùng bộ/kênh, theo sau là gợi ý cùng thể loại đã làm mới ngẫu nhiên'
                        : undefined
            }
            onSelectVideo={handleSelectVideo}
            onCycleVideoGenre={handleCycleVideoGenre}
            onToggleWatchLater={handleToggleWatchLater}
            onSubscribeChannel={handleSubscribeChannel}
            onVideoUnavailable={handleVideoUnavailable}
            onOpenVault={() => setIsVaultOpen(true)}
            onTriggerGoogleSignIn={handleNavigateLogin}
          />
        )}
      </main>

      <ChannelVaultDrawer
        open={isVaultOpen}
        onClose={() => setIsVaultOpen(false)}
        channels={channels}
        userCategories={userCategories}
        lastSyncedAt={lastSyncedAt}
        isSyncing={isSyncing}
        isReclassifyingAll={isReclassifyingAll}
        isSyncingAllLibrary={isSyncingAllLibrary}
        fullLibrarySyncProgress={fullLibrarySyncProgress}
        busyChannelId={busyChannelId}
        channelSyncProgress={channelSyncProgress}
        quickAddingHandle={subscribingChannelId}
        focusInputSignal={vaultFocusInputSignal}
        onSyncFromYouTube={handleSyncFromYouTube}
        onSyncAllActiveChannels={handleSyncAllActiveChannels}
        onReclassifyAll={handleReclassifyAll}
        onToggleChannel={handleToggleChannel}
        onToggleChannelGenreTag={handleToggleChannelGenreTag}
        onCreateCategory={handleCreateCategory}
        onUpdateCategory={handleUpdateCategory}
        onDeleteCategory={handleDeleteCategory}
        onReclassifyChannel={handleReclassifyChannel}
        onLoadMoreChannelVideos={handleLoadMoreChannelVideos}
        onOpenFacebookImport={
          isAdmin
            ? () => {
                setFbImportDefaultSeries('');
                setIsFbImportOpen(true);
              }
            : undefined
        }
        onQuickAddChannel={handleSubscribeChannel}
      />

      <FacebookImportModal
        open={isFbImportOpen}
        onClose={() => setIsFbImportOpen(false)}
        onOpenOrganizer={() => setIsFbOrganizerOpen(true)}
        existingSeriesTitles={allSeriesGroups.map((s) => s.seriesTitle)}
        userCategories={userCategories}
        defaultSeriesTitle={fbImportDefaultSeries}
        onImported={({ channels: nextChannels, videos: nextVideos }) => {
          if (Array.isArray(nextChannels)) setChannels(nextChannels);
          if (Array.isArray(nextVideos)) setAllVideos(nextVideos);
        }}
      />

      <FacebookSeriesOrganizer
        open={isFbOrganizerOpen}
        onClose={() => setIsFbOrganizerOpen(false)}
        facebookVideos={facebookVideos}
        userCategories={userCategories}
        seriesStatuses={seriesStatuses}
        onOptimisticDelete={(videoIds) => {
          const prevVideos = allVideos;
          const prevQueue = watchQueue;
          const prevActiveId = activeVideoId;
          const prevSeriesKey = activeSeriesKey;
          const delSet = new Set(videoIds);

          setAllVideos((prev) => prev.filter((v) => !delSet.has(v.video_id)));
          setWatchQueue((prev) => prev.filter((v) => !delSet.has(v.video_id)));
          if (activeVideoId && delSet.has(activeVideoId)) {
            setActiveVideoId(null);
            setActiveSeriesKey(null);
          }

          return () => {
            setAllVideos(prevVideos);
            setWatchQueue(prevQueue);
            setActiveVideoId(prevActiveId);
            setActiveSeriesKey(prevSeriesKey);
          };
        }}
        onOptimisticPatch={(updates) => {
          const prevVideos = allVideos;
          const map = new Map(updates.map((u) => [u.videoId, u]));
          setAllVideos((prev) =>
            prev.map((v) => {
              const u = map.get(v.video_id);
              if (!u) return v;
              return {
                ...v,
                series_name: u.seriesName,
                episode_number: u.episodeNumber,
                episode_label: u.episodeLabel,
                playlist_position: u.playlistPosition,
                detected_genre: u.category ? u.category : '',
                channel_title:
                  u.channelTitle && u.channelTitle.trim()
                    ? u.channelTitle.trim()
                    : v.channel_title,
                thumbnail_url: u.thumbnailUrl ?? v.thumbnail_url,
                source_hub_url:
                  u.sourceHubUrl !== undefined
                    ? u.sourceHubUrl
                    : v.source_hub_url,
                merge_with_youtube: u.mergeWithYoutube,
              };
            }),
          );
          return () => {
            setAllVideos(prevVideos);
          };
        }}
        onSaved={({
          channels: nextChannels,
          videos: nextVideos,
          deletedIds,
        }) => {
          if (Array.isArray(deletedIds) && deletedIds.length > 0) {
            const delSet = new Set(deletedIds);
            setAllVideos((prev) => prev.filter((v) => !delSet.has(v.video_id)));
          }
          if (Array.isArray(nextChannels)) setChannels(nextChannels);
          if (Array.isArray(nextVideos)) setAllVideos(nextVideos);
        }}
      />

      <WhitelistModal
        open={isWhitelistOpen}
        onClose={() => setIsWhitelistOpen(false)}
        currentUserEmail={user?.email}
      />

      <YouTubeConsentGuideModal
        open={isYtConsentGuideOpen}
        isRedirecting={isRedirectingToGoogleConsent}
        onClose={() => setIsYtConsentGuideOpen(false)}
        onContinueToGoogle={() => {
          void requestYouTubeIncrementalAuth();
        }}
        onUseManualAdd={() => {
          setIsYtConsentGuideOpen(false);
          setIsVaultOpen(true);
          setVaultFocusInputSignal((prev) => prev + 1);
        }}
      />
    </div>
  );
}
