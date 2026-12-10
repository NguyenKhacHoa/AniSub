'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Maximize2,
  RectangleHorizontal,
  Minimize2,
  X,
  SkipForward,
  BarChart3,
  Clock,
  CheckCircle2,
  Loader2,
  Plus,
  Check,
  Play,
  ArrowUpDown,
  ListVideo,
  FastForward,
  Gauge,
  Star,
  EyeOff,
  Bookmark,
  ArrowUpRight,
  Pause,
  PictureInPicture2,
  ListOrdered,
  Sparkles,
  Zap,
  SlidersHorizontal,
} from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { AiCinemaInsightPanel } from '@/components/workspace/AiCinemaInsightPanel';
import { TheaterQueuePanel } from '@/components/workspace/TheaterQueuePanel';
import { useYouTubePlayer } from '@/hooks/useYouTubePlayer';
import {
  formatDuration,
  getCategoryBadgeStyle,
  getProgressPercent,
  type CinemaVideoItem,
} from '@/types/workspace';
import type { CinemaInsightData } from '@/types/ai-insight';
import type { SeriesGroup } from '@/lib/series-parser';
import type { UserSeriesStatus } from '@/types/database';
import type { TimestampHighlight, VideoChapter } from '@/lib/youtube/chapters';

const PLAYBACK_RATE_STORAGE_KEY = 'anisub_playback_rate';
const SERIES_SKIP_PREFS_KEY = 'anisub_series_skip_prefs';
const PLAYBACK_RATES = [1, 1.25, 1.5, 1.75, 2] as const;

interface SeriesSkipPref {
  introSeconds: number;
  outroSeconds: number;
}

function readSeriesSkipPref(seriesKey: string): SeriesSkipPref {
  if (typeof window === 'undefined' || !seriesKey) {
    return { introSeconds: 0, outroSeconds: 0 };
  }
  try {
    const raw = window.localStorage.getItem(SERIES_SKIP_PREFS_KEY);
    if (!raw) return { introSeconds: 0, outroSeconds: 0 };
    const parsed = JSON.parse(raw) as Record<string, SeriesSkipPref>;
    const entry = parsed[seriesKey];
    if (entry && typeof entry === 'object') {
      return {
        introSeconds: Math.max(0, Math.min(600, Number(entry.introSeconds) || 0)),
        outroSeconds: Math.max(0, Math.min(600, Number(entry.outroSeconds) || 0)),
      };
    }
  } catch {
    // Ignore storage error
  }
  return { introSeconds: 0, outroSeconds: 0 };
}

function writeSeriesSkipPref(seriesKey: string, pref: SeriesSkipPref): void {
  if (typeof window === 'undefined' || !seriesKey) return;
  try {
    const raw = window.localStorage.getItem(SERIES_SKIP_PREFS_KEY);
    const parsed = raw
      ? (JSON.parse(raw) as Record<string, SeriesSkipPref>)
      : {};
    parsed[seriesKey] = pref;
    window.localStorage.setItem(SERIES_SKIP_PREFS_KEY, JSON.stringify(parsed));
  } catch {
    // Ignore storage error
  }
}

function readSavedPlaybackRate(): number {
  if (typeof window === 'undefined') return 1;
  try {
    const raw = window.localStorage.getItem(PLAYBACK_RATE_STORAGE_KEY);
    const parsed = raw ? Number(raw) : 1;
    if ((PLAYBACK_RATES as readonly number[]).includes(parsed)) {
      return parsed;
    }
  } catch {
    // Ignore localStorage restrictions
  }
  return 1;
}

interface TheaterStageProps {
  video: CinemaVideoItem;
  nextVideo: CinemaVideoItem | null;
  activeSeries?: SeriesGroup | null;
  activeSeriesStatus?: UserSeriesStatus | null;
  onUpdateSeriesStatus?: (
    series: SeriesGroup,
    nextStatus: UserSeriesStatus | null,
  ) => void;
  isWatchLater?: boolean;
  onToggleWatchLater?: (videoId: string) => void;
  watchQueue?: CinemaVideoItem[];
  onRemoveFromQueue?: (videoId: string) => void;
  onMoveQueueItem?: (index: number, direction: 'up' | 'down') => void;
  onClearQueue?: () => void;
  onPlayFromQueue?: (video: CinemaVideoItem) => void;
  isMinimized?: boolean;
  onMinimize?: () => void;
  onExpandFromMini?: () => void;
  onScrollToMainStage?: () => void;
  isChannelSubscribed?: boolean;
  isSubscribingChannel?: boolean;
  onSubscribeChannel?: (channelId: string, channelTitle?: string) => void;
  onSelectVideo: (video: CinemaVideoItem) => void;
  onSaveProgress: (
    videoId: string,
    progressSeconds: number,
    durationSeconds: number,
  ) => void;
  onSummaryGenerated: (videoId: string, aiSummary: string) => void;
  onOpenFacebookImport?: (seriesTitle?: string) => void;
  onClose: () => void;
}

export function TheaterStage({
  video,
  nextVideo,
  activeSeries = null,
  activeSeriesStatus = null,
  onUpdateSeriesStatus,
  isWatchLater = false,
  onToggleWatchLater,
  watchQueue = [],
  onRemoveFromQueue,
  onMoveQueueItem,
  onClearQueue,
  onPlayFromQueue,
  isMinimized = false,
  onMinimize,
  onExpandFromMini,
  onScrollToMainStage,
  isChannelSubscribed = true,
  isSubscribingChannel = false,
  onSubscribeChannel,
  onSelectVideo,
  onSaveProgress,
  onSummaryGenerated,
  onOpenFacebookImport,
  onClose,
}: TheaterStageProps) {
  const playerAnchorRef = useRef<HTMLDivElement>(null);
  const fullscreenContainerRef = useRef<HTMLDivElement>(null);
  const [isTheaterWide, setIsTheaterWide] = useState(false);
  const [isMiniPlayer, setIsMiniPlayer] = useState(false);
  const [showQueuePanel, setShowQueuePanel] = useState(false);
  const [showSkipSettings, setShowSkipSettings] = useState(false);

  const skipPrefKey =
    activeSeries?.seriesKey ||
    video.youtube_playlist_id ||
    `${video.channel_id}::default`;

  const [skipPref, setSkipPref] = useState<SeriesSkipPref>(() =>
    readSeriesSkipPref(skipPrefKey),
  );
  const [introInput, setIntroInput] = useState<string>(() =>
    String(readSeriesSkipPref(skipPrefKey).introSeconds),
  );
  const [outroInput, setOutroInput] = useState<string>(() =>
    String(readSeriesSkipPref(skipPrefKey).outroSeconds),
  );
  const autoSkippedIntroForRef = useRef<string | null>(null);
  const autoSkippedOutroForRef = useRef<string | null>(null);

  const [playerMeta, setPlayerMeta] = useState<{
    videoId: string;
    chapters: VideoChapter[];
    timestampHighlights: TimestampHighlight[];
  }>({
    videoId: video.video_id,
    chapters: [],
    timestampHighlights: [],
  });

  const chapters =
    playerMeta.videoId === video.video_id ? playerMeta.chapters : [];
  const timestampHighlights =
    playerMeta.videoId === video.video_id ? playerMeta.timestampHighlights : [];

  // Tải Chapters (từ description) & Timestamp Highlights (bình luận gắn mốc giờ) theo từng video
  useEffect(() => {
    const controller = new AbortController();
    void fetch(
      `/api/videos/player-meta?videoId=${encodeURIComponent(video.video_id)}`,
      { signal: controller.signal, cache: 'no-store' },
    )
      .then((res) => (res.ok ? res.json() : null))
      .then(
        (
          data: {
            chapters?: VideoChapter[];
            timestampHighlights?: TimestampHighlight[];
          } | null,
        ) => {
          if (!data || controller.signal.aborted) return;
          setPlayerMeta({
            videoId: video.video_id,
            chapters: Array.isArray(data.chapters) ? data.chapters : [],
            timestampHighlights: Array.isArray(data.timestampHighlights)
              ? data.timestampHighlights
              : [],
          });
        },
      )
      .catch(() => {});

    return () => controller.abort();
  }, [video.video_id]);

  const effectiveMiniPlayer = isMinimized || isMiniPlayer;
  const [insightState, setInsightState] = useState<{
    videoId: string;
    open: boolean;
    data: CinemaInsightData | null;
  }>({
    videoId: video.video_id,
    open: false,
    data: null,
  });
  const [isLoadingInsight, setIsLoadingInsight] = useState(false);
  const [isRefreshingInsight, setIsRefreshingInsight] = useState(false);
  const showAiInsight =
    insightState.videoId === video.video_id && insightState.open;
  const insightData =
    insightState.videoId === video.video_id ? insightState.data : null;
  const [isTogglingWatchLater, setIsTogglingWatchLater] = useState(false);
  const [pendingSeriesAction, setPendingSeriesAction] = useState<
    'following' | 'hidden' | null
  >(null);
  const [playlistSortOrder, setPlaylistSortOrder] = useState<'desc' | 'asc'>(
    'asc',
  );
  const [playbackRate, setPlaybackRate] = useState<number>(() =>
    readSavedPlaybackRate(),
  );

  // Theo dõi Vùng A bằng IntersectionObserver để chuyển CSS sang Floating Mini-Player mà KHÔNG unmount YT.Player
  useEffect(() => {
    const anchor = playerAnchorRef.current;
    if (!anchor) return;

    const observer = new IntersectionObserver(
      (entries) => {
        const entry = entries[0];
        if (!entry) return;
        const outOfView = !entry.isIntersecting && !document.fullscreenElement;
        setIsMiniPlayer(outOfView);
      },
      { threshold: 0.15 },
    );

    observer.observe(anchor);
    return () => observer.disconnect();
  }, []);

  // Sắp xếp danh sách tập theo lựa chọn: Mới nhất trước (desc) <-> Từ Tập 1 (asc)
  const orderedSeriesEpisodes = useMemo(() => {
    if (!activeSeries) return [];
    if (playlistSortOrder === 'desc') return activeSeries.episodes;
    return [...activeSeries.episodes].reverse();
  }, [activeSeries, playlistSortOrder]);

  // Tập tiếp theo: Ưu tiên 1 là Hàng đợi phát (`watchQueue[0]`), sau đó tới tập tiếp theo trong Series, cuối cùng là nextVideo
  const nextQueuedVideo = watchQueue.length > 0 ? watchQueue[0] : null;
  const effectiveNextVideo = useMemo(() => {
    if (nextQueuedVideo) return nextQueuedVideo;
    if (activeSeries && activeSeries.episodes.length > 1) {
      const asc = [...activeSeries.episodes].reverse();
      const idx = asc.findIndex((ep) => ep.video.video_id === video.video_id);
      if (idx >= 0 && idx + 1 < asc.length) {
        return asc[idx + 1].video;
      }
      return null;
    }
    return nextVideo;
  }, [nextQueuedVideo, activeSeries, video.video_id, nextVideo]);

  const handleAdvanceToNext = useCallback(() => {
    if (nextQueuedVideo) {
      if (onPlayFromQueue) {
        onPlayFromQueue(nextQueuedVideo);
      } else {
        onSelectVideo(nextQueuedVideo);
      }
      return;
    }
    if (effectiveNextVideo) {
      onSelectVideo(effectiveNextVideo);
    }
  }, [nextQueuedVideo, onPlayFromQueue, effectiveNextVideo, onSelectVideo]);

  // Tập trước đó trong Series (phục vụ Media Session previoustrack)
  const effectivePrevVideo = useMemo(() => {
    if (activeSeries && activeSeries.episodes.length > 1) {
      const asc = [...activeSeries.episodes].reverse();
      const idx = asc.findIndex((ep) => ep.video.video_id === video.video_id);
      if (idx > 0) {
        return asc[idx - 1].video;
      }
    }
    return null;
  }, [activeSeries, video.video_id]);

  const handleVideoEnded = useCallback(() => {
    if (!effectiveNextVideo) return;
    toast.info(
      nextQueuedVideo
        ? `Đang phát video tiếp theo trong Hàng đợi...`
        : `Đang tự động chuyển sang tập tiếp theo...`,
    );
    handleAdvanceToNext();
  }, [effectiveNextVideo, nextQueuedVideo, handleAdvanceToNext]);

  const isFacebookVideo =
    video.source_platform === 'facebook' && Boolean(video.external_url);
  const facebookEmbedUrl =
    isFacebookVideo && video.external_url
      ? `https://www.facebook.com/plugins/video.php?href=${encodeURIComponent(video.external_url)}&show_text=false&autoplay=true`
      : null;
  const [loadedFbUrl, setLoadedFbUrl] = useState<string | null>(null);
  const isFbIframeLoading =
    Boolean(facebookEmbedUrl) && loadedFbUrl !== facebookEmbedUrl;

  const hasRealDuration =
    !isFacebookVideo || (video.duration_seconds !== null && video.duration_seconds > 0);
  const currentEpisodeBadge = useMemo(() => {
    const directLabel = video.episode_label?.trim();
    if (directLabel) return directLabel;
    const matchedEp = activeSeries?.episodes.find(
      (ep) => ep.video.video_id === video.video_id,
    );
    if (matchedEp?.episodeLabel) return matchedEp.episodeLabel;
    if (video.episode_number !== null) return `Tập ${video.episode_number}`;
    return null;
  }, [video.episode_label, video.video_id, video.episode_number, activeSeries]);

  // Tự động lưu tiến độ & trạng thái đã xem cho video Facebook sau 30 giây mở phát (giống luồng watch_progress của YouTube)
  useEffect(() => {
    if (!isFacebookVideo) return;
    const dur = Math.max(1, video.duration_seconds || 1);
    const timer = window.setTimeout(() => {
      onSaveProgress(video.video_id, dur, dur);
    }, 30000);
    return () => window.clearTimeout(timer);
  }, [isFacebookVideo, video.video_id, video.duration_seconds, onSaveProgress]);

  const {
    containerRef,
    currentTime,
    duration,
    isPlaying,
    seekBy,
    seekTo,
    applyPlaybackRate,
    playVideo,
    pauseVideo,
  } = useYouTubePlayer({
    videoId: isFacebookVideo ? '' : video.video_id,
    initialProgressSeconds: video.progress_seconds,
    initialDurationSeconds: video.duration_seconds,
    playbackRate,
    onSaveProgress,
    onEnded: handleVideoEnded,
  });

  // Tự động bỏ qua Intro khi bắt đầu phát tập mới nếu bộ phim đã lưu `introSeconds`
  useEffect(() => {
    if (
      !isPlaying ||
      skipPref.introSeconds <= 0 ||
      autoSkippedIntroForRef.current === video.video_id
    ) {
      return;
    }
    if (video.progress_seconds < skipPref.introSeconds && currentTime < skipPref.introSeconds - 1) {
      autoSkippedIntroForRef.current = video.video_id;
      seekTo(skipPref.introSeconds);
      toast.info(`⏩ Đã tự động bỏ qua Intro (${skipPref.introSeconds}s)`);
    }
  }, [
    isPlaying,
    skipPref.introSeconds,
    video.video_id,
    video.progress_seconds,
    currentTime,
    seekTo,
  ]);

  // Tự động chuyển tập trước Outro khi chạm mốc `duration - outroSeconds`
  useEffect(() => {
    if (
      !isPlaying ||
      skipPref.outroSeconds <= 0 ||
      !effectiveNextVideo ||
      autoSkippedOutroForRef.current === video.video_id
    ) {
      return;
    }
    const effectiveDur = duration > 0 ? duration : video.duration_seconds;
    if (
      effectiveDur > skipPref.outroSeconds + 30 &&
      currentTime >= effectiveDur - skipPref.outroSeconds
    ) {
      autoSkippedOutroForRef.current = video.video_id;
      toast.info(`⏭️ Bỏ qua Outro — chuyển sang tập tiếp theo...`);
      handleAdvanceToNext();
    }
  }, [
    isPlaying,
    skipPref.outroSeconds,
    effectiveNextVideo,
    video.video_id,
    video.duration_seconds,
    duration,
    currentTime,
    handleAdvanceToNext,
  ]);

  const handleSaveSkipPrefs = useCallback(async () => {
    const intro = Math.max(0, Math.min(600, Math.floor(Number(introInput) || 0)));
    const outro = Math.max(0, Math.min(600, Math.floor(Number(outroInput) || 0)));
    const nextPref = { introSeconds: intro, outroSeconds: outro };
    setSkipPref(nextPref);
    setIntroInput(String(intro));
    setOutroInput(String(outro));
    writeSeriesSkipPref(skipPrefKey, nextPref);
    setShowSkipSettings(false);
    toast.success(
      `Đã lưu tự động bỏ qua: Intro ${intro}s • Outro ${outro}s cho bộ phim này`,
    );

    // Đồng bộ ngầm lên bảng user_series_status (không chặn UI)
    void fetch('/api/series/status', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        channelId: video.channel_id,
        seriesKey: skipPrefKey,
        introSeconds: intro,
        outroSeconds: outro,
      }),
    }).catch(() => {});
  }, [introInput, outroInput, skipPrefKey, video.channel_id]);

  // Tích hợp Web Media Session API (navigator.mediaSession) cho phím media & màn hình khóa
  useEffect(() => {
    if (typeof navigator === 'undefined' || !('mediaSession' in navigator)) {
      return;
    }

    const ms = navigator.mediaSession;
    const epSuffix =
      video.episode_number !== null ? ` • Tập ${video.episode_number}` : '';
    const displayTitle = activeSeries
      ? `${activeSeries.seriesTitle}${epSuffix}`
      : video.title;

    try {
      ms.metadata = new MediaMetadata({
        title: displayTitle,
        artist: video.channel_title || 'AniSub Cinema',
        album: activeSeries?.seriesTitle || video.series_name || 'AniSub',
        artwork: [
          {
            src: `https://i.ytimg.com/vi/${video.video_id}/hqdefault.jpg`,
            sizes: '480x360',
            type: 'image/jpeg',
          },
        ],
      });
    } catch {
      // Ignore if MediaMetadata constructor unsupported
    }

    const safeSetHandler = (
      action: MediaSessionAction,
      handler: MediaSessionActionHandler | null,
    ) => {
      try {
        ms.setActionHandler(action, handler);
      } catch {
        // Ignore unsupported action in some browsers
      }
    };

    safeSetHandler('play', () => playVideo());
    safeSetHandler('pause', () => pauseVideo());
    safeSetHandler(
      'nexttrack',
      effectiveNextVideo ? () => onSelectVideo(effectiveNextVideo) : null,
    );
    safeSetHandler(
      'previoustrack',
      effectivePrevVideo ? () => onSelectVideo(effectivePrevVideo) : null,
    );
    safeSetHandler('seekforward', (details) =>
      seekBy(details?.seekOffset ?? 15),
    );
    safeSetHandler('seekbackward', (details) =>
      seekBy(-(details?.seekOffset ?? 15)),
    );

    return () => {
      safeSetHandler('play', null);
      safeSetHandler('pause', null);
      safeSetHandler('nexttrack', null);
      safeSetHandler('previoustrack', null);
      safeSetHandler('seekforward', null);
      safeSetHandler('seekbackward', null);
    };
  }, [
    video.video_id,
    video.title,
    video.episode_number,
    video.channel_title,
    video.series_name,
    activeSeries,
    effectiveNextVideo,
    effectivePrevVideo,
    onSelectVideo,
    playVideo,
    pauseVideo,
    seekBy,
  ]);

  useEffect(() => {
    if (typeof navigator === 'undefined' || !('mediaSession' in navigator)) {
      return;
    }
    try {
      navigator.mediaSession.playbackState = isPlaying ? 'playing' : 'paused';
    } catch {
      // Ignore
    }
  }, [isPlaying]);

  const handleSelectPlaybackRate = useCallback(
    (rate: number) => {
      setPlaybackRate(rate);
      applyPlaybackRate(rate);
      try {
        window.localStorage.setItem(PLAYBACK_RATE_STORAGE_KEY, String(rate));
      } catch {
        // Ignore storage errors
      }
    },
    [applyPlaybackRate],
  );

  const handleSkipIntro = useCallback(
    (seconds: number) => {
      seekBy(seconds);
    },
    [seekBy],
  );

  const handleToggleFullscreen = () => {
    const el = fullscreenContainerRef.current;
    if (!el) return;
    if (document.fullscreenElement) {
      document.exitFullscreen().catch(() => { });
    } else {
      el.requestFullscreen().catch(() => { });
    }
  };

  // Phím tắt F (Full Screen), T (Theater Wide Mode), S (+60s Bỏ Intro), Escape (Đóng trình phát)
  useEffect(() => {
    function handleKeyDown(e: KeyboardEvent) {
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA') return;

      const key = e.key.toLowerCase();
      if (key === 'f') {
        e.preventDefault();
        handleToggleFullscreen();
      } else if (key === 't') {
        e.preventDefault();
        setIsTheaterWide((prev) => !prev);
      } else if (key === 's') {
        e.preventDefault();
        seekBy(60);
      } else if (e.key === 'Escape' && !document.fullscreenElement) {
        onClose();
      }
    }
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [onClose, seekBy]);

  const effectiveDuration = duration > 0 ? duration : video.duration_seconds;
  const progressPercent = getProgressPercent(currentTime, effectiveDuration);
  const isCompletedLive = video.is_completed || progressPercent >= 90;

  const genreStyle = video.detected_genre
    ? getCategoryBadgeStyle(video.detected_genre)
    : null;

  const fetchAiInsight = useCallback(
    async (forceRefresh = false) => {
      const targetVideoId = video.video_id;
      if (forceRefresh) {
        setIsRefreshingInsight(true);
      } else {
        setIsLoadingInsight(true);
      }

      const controller = new AbortController();
      const timeoutId = window.setTimeout(() => controller.abort(), 20000);

      try {
        const res = await fetch('/api/ai/summary', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: controller.signal,
          body: JSON.stringify({
            videoId: targetVideoId,
            title: video.title,
            description: video.description,
            channelTitle: video.channel_title ?? null,
            detectedGenre: video.detected_genre ?? null,
            durationSeconds: video.duration_seconds,
            forceRefresh,
          }),
        });

        const payload = (await res.json().catch(() => ({}))) as {
          insight?: CinemaInsightData;
          cached?: boolean;
          error?: string;
        };

        if (!res.ok || !payload.insight) {
          toast.error(
            payload.error || 'Không thể phân tích tập phim bằng Gemini AI.',
          );
          setInsightState((prev) =>
            prev.videoId === targetVideoId && !prev.data
              ? { ...prev, open: false }
              : prev,
          );
          return;
        }

        setInsightState({
          videoId: targetVideoId,
          open: true,
          data: payload.insight,
        });
        onSummaryGenerated(targetVideoId, payload.insight.overview);
        if (forceRefresh) {
          toast.success('Đã quét lại lời thoại, bình luận & điểm số mới nhất!');
        }
      } catch (err) {
        const isAbort =
          err instanceof Error &&
          (err.name === 'AbortError' || err.name === 'TimeoutError');
        toast.error(
          isAbort
            ? 'Yêu cầu phân tích AI quá 20 giây, vui lòng bấm thử lại.'
            : 'Lỗi kết nối khi gọi Phân tích & Đánh giá AI.',
        );
        setInsightState((prev) =>
          prev.videoId === targetVideoId && !prev.data
            ? { ...prev, open: false }
            : prev,
        );
      } finally {
        window.clearTimeout(timeoutId);
        setIsLoadingInsight(false);
        setIsRefreshingInsight(false);
      }
    },
    [
      video.video_id,
      video.title,
      video.description,
      video.channel_title,
      video.detected_genre,
      video.duration_seconds,
      onSummaryGenerated,
    ],
  );

  const handleToggleAiInsight = async () => {
    if (showAiInsight) {
      setInsightState((prev) => ({
        videoId: video.video_id,
        open: false,
        data: prev.videoId === video.video_id ? prev.data : null,
      }));
      return;
    }

    setInsightState((prev) => ({
      videoId: video.video_id,
      open: true,
      data: prev.videoId === video.video_id ? prev.data : null,
    }));

    if (insightData) return;
    await fetchAiInsight(false);
  };

  return (
    <section
      aria-label="Sân khấu trình chiếu Theater Stage"
      className={
        isMinimized
          ? 'pointer-events-none h-0 overflow-visible border-0 bg-transparent p-0'
          : 'rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2.5 transition-all duration-300 sm:p-4'
      }
    >
      {/* Thanh điều khiển trên cùng của Theater Stage */}
      <div
        className={
          isMinimized
            ? 'hidden'
            : 'mb-2.5 flex flex-wrap items-center justify-between gap-2 sm:mb-3'
        }
      >
        <div className="flex min-w-0 flex-1 items-center gap-1.5 sm:gap-2">
          {genreStyle && (
            <span
              className={`inline-flex shrink-0 items-center gap-1.5 rounded-md border px-2 py-0.5 text-xs font-medium ${genreStyle.badgeClass}`}
            >
              <span className={`size-1.5 rounded-full ${genreStyle.dotClass}`} />
              <span>{genreStyle.label}</span>
            </span>
          )}
          {currentEpisodeBadge && (
            <span className="shrink-0 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-2 py-0.5 text-xs font-medium tabular-nums text-[var(--text-primary)]">
              {currentEpisodeBadge}
            </span>
          )}
          <span className="truncate text-xs text-[var(--text-secondary)]">
            {activeSeries?.seriesTitle ||
              video.series_name ||
              video.channel_title ||
              'Đang trình chiếu'}
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-1 sm:gap-1.5">
          {/* Nút Hàng đợi (N) */}
          <Button
            type="button"
            variant="outline"
            onClick={() => {
              setShowQueuePanel((prev) => !prev);
              if (!showQueuePanel) {
                setInsightState((prev) => ({
                  videoId: video.video_id,
                  open: false,
                  data: prev.videoId === video.video_id ? prev.data : null,
                }));
              }
            }}
            title="Mở / Đóng Hàng đợi phát tức thì"
            className={`h-8 rounded-lg border px-2.5 text-xs font-medium cursor-pointer ${
              showQueuePanel
                ? 'border-[var(--accent-primary)] bg-[var(--accent-soft)] text-[var(--accent-primary)]'
                : watchQueue.length > 0
                  ? 'border-emerald-500/45 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400'
                  : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
            }`}
          >
            <ListOrdered className="size-3.5 sm:mr-1.5" />
            <span className="hidden sm:inline">Hàng đợi ({watchQueue.length})</span>
            {watchQueue.length > 0 && (
              <span className="ml-1 text-[11px] font-bold tabular-nums sm:hidden">
                {watchQueue.length}
              </span>
            )}
          </Button>

          {onToggleWatchLater && (
            <Button
              type="button"
              variant="outline"
              disabled={isTogglingWatchLater}
              onClick={async () => {
                setIsTogglingWatchLater(true);
                try {
                  await Promise.resolve(onToggleWatchLater(video.video_id));
                } finally {
                  setIsTogglingWatchLater(false);
                }
              }}
              title={isWatchLater ? 'Xóa khỏi Xem sau' : 'Lưu vào Xem sau'}
              className={`h-8 rounded-lg border px-2 text-xs font-medium cursor-pointer sm:px-2.5 ${isWatchLater
                ? 'border-amber-500/50 bg-amber-500/15 text-amber-500 dark:text-amber-300'
                : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                }`}
            >
              {isTogglingWatchLater ? (
                <Loader2 className="size-3.5 animate-spin sm:mr-1.5" />
              ) : (
                <Bookmark
                  className={`size-3.5 sm:mr-1.5 ${isWatchLater ? 'fill-current' : ''}`}
                />
              )}
              <span className="hidden sm:inline">
                {isTogglingWatchLater
                  ? 'Đang lưu...'
                  : isWatchLater
                    ? 'Đã lưu'
                    : 'Xem sau'}
              </span>
            </Button>
          )}

          {onMinimize && (
            <Button
              type="button"
              variant="outline"
              onClick={onMinimize}
              title="Thu nhỏ xuống Trình phát nổi (Miniplayer) để lướt chọn phim khác"
              className="h-8 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer sm:px-2.5"
            >
              <PictureInPicture2 className="size-3.5 sm:mr-1.5" />
              <span className="hidden sm:inline">Thu nhỏ</span>
            </Button>
          )}

          <Button
            type="button"
            variant="outline"
            onClick={() => setIsTheaterWide((prev) => !prev)}
            title="Chế độ Rạp rộng (Phím T)"
            className={`hidden h-8 rounded-lg border-[var(--border-subtle)] px-2.5 text-xs font-medium cursor-pointer lg:inline-flex ${isTheaterWide
              ? 'bg-[var(--accent-soft)] text-[var(--accent-primary)] border-[var(--accent-primary)]'
              : 'bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
              }`}
          >
            {isTheaterWide ? (
              <Minimize2 className="mr-1.5 size-3.5" />
            ) : (
              <RectangleHorizontal className="mr-1.5 size-3.5" />
            )}
            <span>{isTheaterWide ? 'Thu gọn (T)' : 'Rạp rộng (T)'}</span>
          </Button>

          <Button
            type="button"
            variant="outline"
            onClick={handleToggleFullscreen}
            title="Toàn màn hình (Phím F)"
            className="h-8 rounded-lg border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer sm:px-2.5"
          >
            <Maximize2 className="size-3.5 sm:mr-1.5" />
            <span className="hidden sm:inline">Full Screen (F)</span>
          </Button>

          <button
            type="button"
            onClick={onClose}
            aria-label="Đóng trình phát (Esc)"
            title="Đóng trình phát (Esc)"
            className="flex size-8 items-center justify-center rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] transition-colors hover:bg-rose-500/15 hover:text-rose-400 cursor-pointer"
          >
            <X className="size-4" />
          </button>
        </div>
      </div>

      {/* Bố cục 2 cột (hoặc bung Rạp rộng 100% khi isTheaterWide = true) */}
      <div
        className={`grid grid-cols-1 gap-4 ${isTheaterWide ? '' : 'lg:grid-cols-12'
          }`}
      >
        {/* CỘT TRÁI: Khung YouTube IFrame Player API 16:9 + Floating Mini-Player (Zero Unmount) + Thanh điều khiển thông minh */}
        <div
          className={`flex flex-col gap-2.5 ${isTheaterWide ? 'w-full' : 'lg:col-span-8'
            }`}
        >
          {/* Anchor cố định giữ chiều cao 16:9 trong layout flow để IntersectionObserver theo dõi */}
          <div
            ref={playerAnchorRef}
            className={
              isMinimized
                ? 'relative h-0 w-0 overflow-visible'
                : 'relative aspect-video w-full rounded-xl border border-[var(--border-subtle)] bg-black/80'
            }
          >
            {effectiveMiniPlayer && !isMinimized && (
              <div className="flex size-full flex-col items-center justify-center gap-2 p-4 text-center">
                <p className="text-xs font-medium text-[var(--text-secondary)]">
                  Đang phát ở Trình phát thu nhỏ góc màn hình
                </p>
                {onScrollToMainStage && (
                  <Button
                    type="button"
                    variant="outline"
                    onClick={onScrollToMainStage}
                    className="h-8 rounded-lg border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 text-xs text-[var(--text-primary)] cursor-pointer"
                  >
                    <ArrowUpRight className="mr-1.5 size-3.5" />
                    <span>Quay lại rạp chính</span>
                  </Button>
                )}
              </div>
            )}

            {/* Container cố định của YT.Player: chỉ chuyển đổi class CSS sang fixed khi thu nhỏ hoặc cuộn qua Vùng A */}
            <div
              ref={fullscreenContainerRef}
              className={
                effectiveMiniPlayer
                  ? 'pointer-events-auto fixed left-2 right-2 bottom-[calc(4.5rem+env(safe-area-inset-bottom))] z-50 flex w-auto flex-col overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] shadow-2xl sm:left-auto sm:right-4 sm:w-[360px] md:bottom-4'
                  : 'relative size-full overflow-hidden rounded-xl bg-black'
              }
            >
              {effectiveMiniPlayer && (
                <div className="flex items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1.5">
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-xs font-semibold text-[var(--text-primary)]">
                      {activeSeries
                        ? `${activeSeries.seriesTitle}${video.episode_number !== null ? ` • Tập ${video.episode_number}` : ''}`
                        : video.title}
                    </p>
                    {watchQueue.length > 0 && (
                      <p className="truncate text-[10px] font-medium text-emerald-500">
                        Hàng đợi: {watchQueue.length} video chờ
                      </p>
                    )}
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    <button
                      type="button"
                      onClick={() => (isPlaying ? pauseVideo() : playVideo())}
                      title={isPlaying ? 'Tạm dừng' : 'Tiếp tục phát'}
                      aria-label={isPlaying ? 'Tạm dừng' : 'Tiếp tục phát'}
                      className="flex size-6 items-center justify-center rounded-md text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)] cursor-pointer"
                    >
                      {isPlaying ? (
                        <Pause className="size-3.5" />
                      ) : (
                        <Play className="size-3.5 fill-current" />
                      )}
                    </button>
                    {effectiveNextVideo && (
                      <button
                        type="button"
                        onClick={handleAdvanceToNext}
                        title={
                          nextQueuedVideo
                            ? 'Phát video kế tiếp trong Hàng đợi'
                            : 'Tập tiếp theo'
                        }
                        aria-label="Video tiếp theo"
                        className="flex size-6 items-center justify-center rounded-md text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)] cursor-pointer"
                      >
                        <SkipForward className="size-3.5" />
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => {
                        if (isMinimized && onExpandFromMini) {
                          onExpandFromMini();
                        } else {
                          onScrollToMainStage?.();
                        }
                      }}
                      title="Phóng to lại TheaterStage"
                      aria-label="Phóng to lại TheaterStage"
                      className="flex size-6 items-center justify-center rounded-md text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)] cursor-pointer"
                    >
                      <Maximize2 className="size-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={onClose}
                      title="Đóng trình phát"
                      aria-label="Đóng trình phát"
                      className="flex size-6 items-center justify-center rounded-md text-[var(--text-secondary)] transition-colors hover:bg-rose-500/15 hover:text-rose-400 cursor-pointer"
                    >
                      <X className="size-3.5" />
                    </button>
                  </div>
                </div>
              )}

              <div
                className={
                  effectiveMiniPlayer
                    ? 'relative aspect-video w-full bg-black'
                    : 'relative size-full bg-black'
                }
              >
                {facebookEmbedUrl ? (
                  <>
                    {isFbIframeLoading && (
                      <div className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-2.5 bg-gradient-to-br from-slate-900 via-slate-950 to-black">
                        <Loader2 className="size-7 animate-spin text-[var(--accent-primary)]" />
                        <p className="text-xs font-medium text-white/75">
                          Đang tải trình phát Facebook...
                        </p>
                      </div>
                    )}
                    <iframe
                      src={facebookEmbedUrl}
                      title={video.title}
                      onLoad={() => setLoadedFbUrl(facebookEmbedUrl)}
                      className={`size-full border-0 transition-opacity duration-300 ${
                        isFbIframeLoading ? 'opacity-0' : 'opacity-100'
                      }`}
                      allow="autoplay; clipboard-write; encrypted-media; picture-in-picture; web-share"
                      allowFullScreen
                    />
                  </>
                ) : (
                  <div ref={containerRef} className="size-full" />
                )}
              </div>
            </div>
          </div>

          {/* Thanh công cụ nhanh: Tua Bỏ Qua Intro (+30s / +60s / +90s), Auto-Skip Intro/Outro, + Bù tập từ FB & Khóa Tốc Độ Phát */}
          <div
            className={
              isMinimized
                ? 'hidden'
                : 'flex flex-col gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2'
            }
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              {isFacebookVideo ? (
                <div className="flex w-full flex-col gap-2">
                  {/* Thanh lối thoát nhanh khi Facebook chặn nhúng video bản quyền/Reel */}
                  {video.external_url && (
                    <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-blue-500/30 bg-blue-500/10 px-2.5 py-1.5">
                      <span className="text-xs text-[var(--text-secondary)]">
                        Nếu Facebook chặn nhúng video bản quyền/Reel, bấm mở trực tiếp:
                      </span>
                      <a
                        href={video.external_url}
                        target="_blank"
                        rel="noopener noreferrer"
                        onClick={() => {
                          const dur = Math.max(1, video.duration_seconds || 1);
                          onSaveProgress(video.video_id, dur, dur);
                          toast.success('Đã mở video gốc & đánh dấu tập này là đã xem!');
                        }}
                        className="inline-flex h-7 shrink-0 items-center gap-1 rounded-lg bg-blue-600 px-3 text-xs font-semibold text-white shadow-xs transition-colors hover:bg-blue-500"
                      >
                        <ArrowUpRight className="size-3.5" />
                        <span>Mở video gốc trên Facebook</span>
                      </a>
                    </div>
                  )}
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="inline-flex h-7 items-center rounded-lg border border-blue-500/35 bg-blue-500/15 px-2.5 text-xs font-semibold text-blue-500 dark:text-blue-300">
                      Nguồn FB
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        const dur = Math.max(1, video.duration_seconds || 1);
                        onSaveProgress(video.video_id, dur, dur);
                        toast.success('Đã đánh dấu tập này là đã xem!');
                      }}
                      className={`inline-flex h-7 items-center gap-1 rounded-lg border px-2.5 text-xs font-medium transition-colors cursor-pointer ${
                        isCompletedLive
                          ? 'border-emerald-500/45 bg-emerald-500/15 text-emerald-500'
                          : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-primary)] hover:bg-[var(--bg-elevated)]'
                      }`}
                    >
                      <Check className="size-3.5" />
                      <span>{isCompletedLive ? 'Đã xem' : 'Đánh dấu đã xem'}</span>
                    </button>
                    {onOpenFacebookImport && (
                      <button
                        type="button"
                        onClick={() =>
                          onOpenFacebookImport(
                            activeSeries?.seriesTitle || video.series_name || '',
                          )
                        }
                        className="inline-flex h-7 items-center gap-1 rounded-lg border border-blue-500/40 bg-blue-500/10 px-2.5 text-xs font-semibold text-blue-500 dark:text-blue-300 hover:bg-blue-500/20 cursor-pointer"
                      >
                        <span>+ Bù tập từ FB</span>
                      </button>
                    )}
                  </div>
                </div>
              ) : (
                /* Cụm nút Tua nhanh bỏ Intro */
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="inline-flex items-center gap-1 text-[11px] font-medium text-[var(--text-secondary)]">
                    <FastForward className="size-3.5 text-[var(--accent-primary)]" />
                    <span className="hidden sm:inline">Tua nhanh:</span>
                  </span>
                  <button
                    type="button"
                    onClick={() => handleSkipIntro(30)}
                    className="inline-flex h-7 items-center rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 text-xs font-medium tabular-nums text-[var(--text-primary)] transition-colors hover:border-[var(--accent-primary)]/60 hover:bg-[var(--bg-elevated)] cursor-pointer"
                  >
                    +30s
                  </button>
                  <button
                    type="button"
                    onClick={() => handleSkipIntro(60)}
                    title="Bỏ qua Intro +60 giây (Phím S)"
                    className="inline-flex h-7 items-center gap-1 rounded-lg border border-[var(--accent-primary)]/45 bg-[var(--accent-soft)] px-2.5 text-xs font-semibold tabular-nums text-[var(--accent-primary)] transition-opacity hover:opacity-90 cursor-pointer"
                  >
                    <span>+60s (Bỏ Intro)</span>
                    <kbd className="hidden rounded bg-black/20 px-1 font-mono text-[10px] sm:inline">
                      S
                    </kbd>
                  </button>
                  <button
                    type="button"
                    onClick={() => handleSkipIntro(90)}
                    className="inline-flex h-7 items-center rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 text-xs font-medium tabular-nums text-[var(--text-primary)] transition-colors hover:border-[var(--accent-primary)]/60 hover:bg-[var(--bg-elevated)] cursor-pointer"
                  >
                    +90s
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowSkipSettings((prev) => !prev)}
                    title="Cài đặt tự động bỏ qua Intro & chuyển tập trước Outro riêng cho bộ phim này"
                    className={`inline-flex h-7 items-center gap-1 rounded-lg border px-2 text-[11px] font-medium transition-colors cursor-pointer ${
                      skipPref.introSeconds > 0 || skipPref.outroSeconds > 0
                        ? 'border-emerald-500/45 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400'
                        : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                    }`}
                  >
                    <SlidersHorizontal className="size-3 shrink-0" />
                    <span>
                      {skipPref.introSeconds > 0 || skipPref.outroSeconds > 0
                        ? `Auto: ${skipPref.introSeconds}s / -${skipPref.outroSeconds}s`
                        : 'Nhớ Intro/Outro'}
                    </span>
                  </button>
                  {onOpenFacebookImport && (
                    <button
                      type="button"
                      onClick={() =>
                        onOpenFacebookImport(
                          activeSeries?.seriesTitle || video.series_name || '',
                        )
                      }
                      title="Bù các tập bị cắt từ Fanpage Facebook vào chung bộ phim này"
                      className="inline-flex h-7 items-center gap-1 rounded-lg border border-blue-500/40 bg-blue-500/10 px-2.5 text-[11px] font-semibold text-blue-500 dark:text-blue-300 transition-colors hover:bg-blue-500/20 cursor-pointer"
                    >
                      <span>+ Bù tập từ FB</span>
                    </button>
                  )}
                </div>
              )}

              {/* Cụm chọn & khóa Tốc độ phát (YouTube) hoặc Gợi ý đổi tốc độ trên khung Facebook (Cross-Origin Iframe) */}
              {isFacebookVideo ? (
                <button
                  type="button"
                  onClick={() =>
                    toast.info(
                      'Trình phát Facebook khóa điều khiển tốc độ từ bên ngoài — hãy bấm biểu tượng bánh răng ⚙️ ở góc dưới khung video để chọn 1.25x / 1.5x / 2x.',
                    )
                  }
                  title="Trình phát Facebook khóa điều khiển tốc độ từ bên ngoài — hãy bấm biểu tượng bánh răng ⚙️ trên khung video để chọn 1.25x / 1.5x / 2x"
                  className="inline-flex min-h-7 items-center gap-1.5 rounded-lg border border-amber-500/35 bg-amber-500/10 px-2.5 py-1 text-left text-[11px] font-medium text-amber-600 transition-colors hover:bg-amber-500/15 dark:text-amber-300 cursor-pointer"
                >
                  <span>⚡ Tua nhanh: Bấm ⚙️ Cài đặt ở góc dưới video FB</span>
                </button>
              ) : (
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="inline-flex items-center gap-1 text-[11px] font-medium text-[var(--text-secondary)]">
                    <Gauge className="size-3.5 text-[var(--accent-primary)]" />
                    <span className="hidden sm:inline">Tốc độ:</span>
                  </span>
                  <div
                    role="group"
                    aria-label="Khóa tốc độ phát video"
                    className="inline-flex items-center rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-0.5"
                  >
                    {PLAYBACK_RATES.map((rate) => {
                      const active = playbackRate === rate;
                      return (
                        <button
                          key={rate}
                          type="button"
                          aria-pressed={active}
                          onClick={() => handleSelectPlaybackRate(rate)}
                          className={`h-6 rounded-md px-2 text-[11px] font-semibold tabular-nums transition-colors cursor-pointer ${active
                            ? 'bg-[var(--accent-primary)] text-[var(--accent-foreground)]'
                            : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                            }`}
                        >
                          {rate}x
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>

            {/* Khung cài đặt gọn Auto-Skip Intro/Outro theo bộ phim */}
            {showSkipSettings && (
              <div className="flex flex-wrap items-center gap-2 border-t border-[var(--border-subtle)] pt-2 text-xs">
                <label className="inline-flex items-center gap-1.5 text-[var(--text-secondary)]">
                  <span>Bỏ qua Intro (giây):</span>
                  <input
                    type="number"
                    min={0}
                    max={600}
                    value={introInput}
                    onChange={(e) => setIntroInput(e.target.value)}
                    className="h-7 w-16 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 text-xs tabular-nums text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none"
                  />
                </label>
                <label className="inline-flex items-center gap-1.5 text-[var(--text-secondary)]">
                  <span>Chuyển tập trước Outro (giây):</span>
                  <input
                    type="number"
                    min={0}
                    max={600}
                    value={outroInput}
                    onChange={(e) => setOutroInput(e.target.value)}
                    className="h-7 w-16 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 text-xs tabular-nums text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none"
                  />
                </label>
                <Button
                  type="button"
                  onClick={() => void handleSaveSkipPrefs()}
                  className="h-7 rounded-md bg-[var(--accent-primary)] px-3 text-xs font-semibold text-[var(--accent-foreground)] hover:opacity-90 cursor-pointer"
                >
                  Lưu mốc bộ này
                </Button>
              </div>
            )}

            {/* Dải Chapters tự động trích xuất từ mô tả video */}
            {chapters.length >= 2 && (
              <div className="flex flex-col gap-1.5 border-t border-[var(--border-subtle)] pt-2">
                <div className="flex items-center gap-1.5 text-[11px] font-semibold text-[var(--text-secondary)]">
                  <Sparkles className="size-3 text-[var(--accent-primary)]" />
                  <span>Mục lục tập / Chapters ({chapters.length})</span>
                </div>
                <div className="flex gap-1.5 overflow-x-auto pb-0.5">
                  {chapters.map((ch, idx) => {
                    const nextStart =
                      idx + 1 < chapters.length
                        ? chapters[idx + 1].startSeconds
                        : Number.POSITIVE_INFINITY;
                    const isCurrentChapter =
                      currentTime >= ch.startSeconds && currentTime < nextStart;

                    return (
                      <button
                        key={`${ch.startSeconds}-${ch.title}`}
                        type="button"
                        onClick={() => seekTo(ch.startSeconds)}
                        title={`Nhảy tới ${ch.timeLabel} — ${ch.title}`}
                        className={`inline-flex shrink-0 items-center gap-1.5 rounded-lg border px-2 py-1 text-[11px] transition-colors cursor-pointer ${
                          isCurrentChapter
                            ? 'border-[var(--accent-primary)] bg-[var(--accent-soft)] font-semibold text-[var(--accent-primary)]'
                            : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:border-[var(--accent-primary)]/50 hover:text-[var(--text-primary)]'
                        }`}
                      >
                        <span className="font-mono font-semibold tabular-nums text-[var(--accent-primary)]">
                          {ch.timeLabel}
                        </span>
                        <span className="max-w-[160px] truncate">{ch.title}</span>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Dải thẻ Highlight từ bình luận gắn mốc giờ cộng đồng */}
            {timestampHighlights.length > 0 && (
              <div className="flex flex-col gap-1.5 border-t border-[var(--border-subtle)] pt-2">
                <div className="flex items-center gap-1.5 text-[11px] font-semibold text-amber-500 dark:text-amber-300">
                  <Zap className="size-3.5 shrink-0 fill-current" />
                  <span>Cảnh đắt giá từ cộng đồng</span>
                </div>
                <div className="flex gap-1.5 overflow-x-auto pb-0.5">
                  {timestampHighlights.map((item) => (
                    <button
                      key={`${item.seconds}-${item.author}`}
                      type="button"
                      onClick={() => seekTo(item.seconds)}
                      title={`${item.author}: ${item.quote}`}
                      className="inline-flex max-w-[260px] shrink-0 items-center gap-1.5 rounded-lg border border-amber-500/35 bg-amber-500/10 px-2.5 py-1 text-left text-[11px] text-[var(--text-primary)] transition-colors hover:border-amber-400 hover:bg-amber-500/20 cursor-pointer"
                    >
                      <span className="shrink-0 font-mono font-bold tabular-nums text-amber-600 dark:text-amber-300">
                        {item.timeLabel}
                      </span>
                      <span className="truncate">— &ldquo;{item.quote}&rdquo;</span>
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>

          {/* Khi mở AI Insight ở cột phải: giữ Tiêu đề, Tiến độ & Nút hành động ngay dưới trình phát */}
          {showAiInsight && (
            <div className="flex flex-col gap-2.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3.5 py-3">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0 flex-1">
                  <h1 className="line-clamp-2 text-sm font-semibold leading-snug text-[var(--text-primary)] sm:text-base">
                    {video.title}
                  </h1>
                  <div className="mt-1 flex flex-wrap items-center gap-2 text-[11px] tabular-nums text-[var(--text-secondary)]">
                    <span className="inline-flex items-center gap-1">
                      <Clock
                        className={`size-3 ${
                          isPlaying
                            ? 'text-[var(--accent-primary)]'
                            : 'text-[var(--text-secondary)]'
                        }`}
                      />
                      <span>
                        {hasRealDuration
                          ? `${formatDuration(currentTime)} / ${formatDuration(effectiveDuration)} (${progressPercent}%)`
                          : 'Nguồn FB'}
                      </span>
                    </span>
                    {isCompletedLive && (
                      <span className="inline-flex items-center gap-1 font-medium text-emerald-500 dark:text-emerald-400">
                        <CheckCircle2 className="size-3" />
                        <span>Đã xem</span>
                      </span>
                    )}
                  </div>
                </div>

                <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                  {!isChannelSubscribed && onSubscribeChannel && (
                    <Button
                      type="button"
                      disabled={isSubscribingChannel}
                      onClick={() =>
                        onSubscribeChannel(
                          video.channel_id,
                          video.channel_title,
                        )
                      }
                      className="h-8 rounded-lg bg-[var(--accent-primary)] px-2.5 text-xs font-semibold text-[var(--accent-foreground)] hover:opacity-90 cursor-pointer"
                    >
                      {isSubscribingChannel ? (
                        <Loader2 className="mr-1.5 size-3.5 animate-spin" />
                      ) : (
                        <Plus className="mr-1.5 size-3.5" />
                      )}
                      <span>
                        {isSubscribingChannel
                          ? 'Đang đăng ký...'
                          : 'Đăng ký kênh'}
                      </span>
                    </Button>
                  )}

                  {effectiveNextVideo && (
                    <Button
                      type="button"
                      onClick={() => onSelectVideo(effectiveNextVideo)}
                      className="h-8 rounded-lg bg-[var(--accent-primary)] px-2.5 text-xs font-medium text-[var(--accent-foreground)] hover:opacity-90 cursor-pointer"
                    >
                      <span>Tập tiếp theo</span>
                      <SkipForward className="ml-1.5 size-3.5" />
                    </Button>
                  )}
                </div>
              </div>

              <div className="h-1 w-full overflow-hidden rounded-full bg-[var(--bg-elevated)]">
                <div
                  className="h-full bg-[var(--accent-primary)] transition-[width] duration-300"
                  style={{ width: `${progressPercent}%` }}
                />
              </div>

              <p className="text-[11px] text-[var(--text-secondary)]">
                Tự động lưu tiến độ mỗi 10s • <kbd className="font-mono">S</kbd>{' '}
                Bỏ Intro (+60s) • <kbd className="font-mono">F</kbd> Toàn màn
                hình • <kbd className="font-mono">T</kbd> Rạp rộng •{' '}
                <kbd className="font-mono">Esc</kbd> Đóng
              </p>
            </div>
          )}
        </div>

        {/* CỘT PHẢI (~33% trên Desktop, chiều cao khớp cột trái): Hàng đợi / AI Insight & Chat / Playlist Bộ phim / Thông tin video lẻ */}
        {isMinimized ? null : showQueuePanel ? (
          <div
            className={`${
              isTheaterWide ? 'w-full' : 'lg:relative lg:col-span-4'
            }`}
          >
            <div
              className={`${
                isTheaterWide
                  ? 'h-[480px]'
                  : 'h-[480px] lg:absolute lg:inset-0 lg:h-auto'
              }`}
            >
              <TheaterQueuePanel
                queue={watchQueue}
                onPlayItem={(item) => {
                  if (onPlayFromQueue) {
                    onPlayFromQueue(item);
                  } else {
                    onSelectVideo(item);
                  }
                }}
                onRemoveItem={(vid) => onRemoveFromQueue?.(vid)}
                onMoveItem={(idx, dir) => onMoveQueueItem?.(idx, dir)}
                onClearQueue={() => onClearQueue?.()}
                onClosePanel={() => setShowQueuePanel(false)}
              />
            </div>
          </div>
        ) : showAiInsight ? (
          <div
            className={`${
              isTheaterWide ? 'w-full' : 'lg:relative lg:col-span-4'
            }`}
          >
            <div
              className={`${
                isTheaterWide
                  ? 'h-[540px]'
                  : 'h-[540px] lg:absolute lg:inset-0 lg:h-auto'
              }`}
            >
              <AiCinemaInsightPanel
                key={video.video_id}
                video={video}
                insight={insightData}
                isLoading={isLoadingInsight}
                isRefreshing={isRefreshingInsight}
                hasSeriesPlaylist={Boolean(activeSeries)}
                onRefresh={() => void fetchAiInsight(true)}
                onClosePanel={() =>
                  setInsightState((prev) => ({
                    videoId: video.video_id,
                    open: false,
                    data: prev.videoId === video.video_id ? prev.data : null,
                  }))
                }
                onSeekToSeconds={seekTo}
              />
            </div>
          </div>
        ) : activeSeries ? (
          <div
            className={`${isTheaterWide
              ? 'w-full'
              : 'lg:relative lg:col-span-4'
              }`}
          >
            <div
              className={`flex flex-col overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] ${isTheaterWide
                ? 'max-h-[420px]'
                : 'max-h-[420px] lg:absolute lg:inset-0 lg:max-h-none'
                }`}
            >
              {/* Header Playlist */}
              <div className="shrink-0 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3.5 py-3">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5 text-[11px] font-medium text-[var(--accent-primary)]">
                      <ListVideo className="size-3.5 shrink-0" />
                      <span>Danh sách phát • {activeSeries.totalEpisodes} tập</span>
                    </div>
                    <h1 className="mt-0.5 line-clamp-1 text-sm font-semibold text-[var(--text-primary)]">
                      {activeSeries.seriesTitle}
                    </h1>
                  </div>

                  <div className="flex shrink-0 items-center gap-1">
                    {onUpdateSeriesStatus && (
                      <>
                        <button
                          type="button"
                          disabled={pendingSeriesAction !== null}
                          onClick={async () => {
                            setPendingSeriesAction('following');
                            try {
                              await Promise.resolve(
                                onUpdateSeriesStatus(
                                  activeSeries,
                                  activeSeriesStatus === 'following'
                                    ? null
                                    : 'following',
                                ),
                              );
                            } finally {
                              setPendingSeriesAction(null);
                            }
                          }}
                          title={
                            activeSeriesStatus === 'following'
                              ? 'Bỏ theo dõi bộ phim'
                              : 'Theo dõi & ghim bộ phim lên đầu'
                          }
                          className={`inline-flex h-7 items-center gap-1 rounded-lg border px-2 text-[11px] font-medium transition-colors disabled:opacity-60 cursor-pointer ${activeSeriesStatus === 'following'
                            ? 'border-amber-500/50 bg-amber-500/15 text-amber-500 dark:text-amber-300'
                            : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)]'
                            }`}
                        >
                          {pendingSeriesAction === 'following' ? (
                            <Loader2 className="size-3 shrink-0 animate-spin" />
                          ) : (
                            <Star
                              className={`size-3 shrink-0 ${activeSeriesStatus === 'following'
                                ? 'fill-current'
                                : ''
                                }`}
                            />
                          )}
                          <span className="hidden sm:inline">
                            {pendingSeriesAction === 'following'
                              ? 'Đang lưu...'
                              : activeSeriesStatus === 'following'
                                ? 'Đang theo dõi'
                                : 'Theo dõi'}
                          </span>
                        </button>
                        <button
                          type="button"
                          disabled={pendingSeriesAction !== null}
                          onClick={async () => {
                            setPendingSeriesAction('hidden');
                            try {
                              await Promise.resolve(
                                onUpdateSeriesStatus(
                                  activeSeries,
                                  activeSeriesStatus === 'hidden'
                                    ? null
                                    : 'hidden',
                                ),
                              );
                            } finally {
                              setPendingSeriesAction(null);
                            }
                          }}
                          title={
                            activeSeriesStatus === 'hidden'
                              ? 'Hiện lại bộ phim'
                              : 'Ẩn bớt bộ phim này khỏi danh sách chính'
                          }
                          className={`inline-flex h-7 items-center justify-center rounded-lg border px-2 text-[11px] font-medium transition-colors disabled:opacity-60 cursor-pointer ${activeSeriesStatus === 'hidden'
                            ? 'border-rose-500/45 bg-rose-500/15 text-rose-400'
                            : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)]'
                            }`}
                        >
                          {pendingSeriesAction === 'hidden' ? (
                            <Loader2 className="size-3 shrink-0 animate-spin" />
                          ) : (
                            <EyeOff className="size-3 shrink-0" />
                          )}
                        </button>
                      </>
                    )}
                    <button
                      type="button"
                      onClick={() =>
                        setPlaylistSortOrder((prev) =>
                          prev === 'desc' ? 'asc' : 'desc',
                        )
                      }
                      title="Đảo chiều sắp xếp danh sách tập"
                      className="inline-flex h-7 shrink-0 items-center gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 text-[11px] font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)] cursor-pointer"
                    >
                      <ArrowUpDown className="size-3 shrink-0" />
                      <span>
                        {playlistSortOrder === 'desc'
                          ? 'Mới nhất'
                          : 'Từ Tập 1'}
                      </span>
                    </button>
                  </div>
                </div>

                {/* Tiến độ thời gian thực gọn + Nút Tập tiếp theo & Tóm tắt AI */}
                <div className="mt-2.5 flex flex-col gap-2">
                  <div className="flex items-center justify-between gap-2 text-[11px]">
                    <span className="inline-flex items-center gap-1 font-medium tabular-nums text-[var(--text-secondary)]">
                      <Clock
                        className={`size-3 ${isPlaying
                          ? 'text-[var(--accent-primary)]'
                          : 'text-[var(--text-secondary)]'
                          }`}
                      />
                      <span>
                        {hasRealDuration
                          ? `${formatDuration(currentTime)} / ${formatDuration(effectiveDuration)} (${progressPercent}%)`
                          : 'Nguồn FB'}
                      </span>
                    </span>
                    {isCompletedLive && (
                      <span className="inline-flex items-center gap-1 font-medium text-emerald-500 dark:text-emerald-400">
                        <CheckCircle2 className="size-3" />
                        <span>Đã xem</span>
                      </span>
                    )}
                  </div>

                  <div className="h-1 w-full overflow-hidden rounded-full bg-[var(--bg-elevated)]">
                    <div
                      className="h-full bg-[var(--accent-primary)] transition-[width] duration-300"
                      style={{ width: `${progressPercent}%` }}
                    />
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5">
                    {effectiveNextVideo && (
                      <Button
                        type="button"
                        onClick={() => onSelectVideo(effectiveNextVideo)}
                        className="h-8 flex-1 rounded-lg bg-[var(--accent-primary)] px-2.5 text-xs font-medium text-[var(--accent-foreground)] hover:opacity-90 cursor-pointer"
                      >
                        <span>Tập tiếp theo</span>
                        <SkipForward className="ml-1.5 size-3.5" />
                      </Button>
                    )}

                    <Button
                      type="button"
                      variant="outline"
                      disabled={isLoadingInsight || isRefreshingInsight}
                      onClick={() => void handleToggleAiInsight()}
                      aria-expanded={showAiInsight}
                      className={`h-8 rounded-lg border px-2.5 text-xs font-medium cursor-pointer ${
                        isLoadingInsight || isRefreshingInsight || !effectiveNextVideo
                          ? 'w-full'
                          : 'flex-1'
                      } ${showAiInsight
                          ? 'border-teal-500/55 bg-teal-500/12 text-teal-600 dark:text-teal-300'
                          : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-primary)] hover:border-teal-500/45 hover:bg-[var(--bg-elevated)]'
                        }`}
                    >
                      {isLoadingInsight || isRefreshingInsight ? (
                        <Loader2 className="mr-1.5 size-3.5 shrink-0 animate-spin text-teal-500 dark:text-teal-400" />
                      ) : (
                        <BarChart3 className="mr-1.5 size-3.5 shrink-0 text-teal-500 dark:text-teal-400" />
                      )}
                      <span className="truncate">
                        {isLoadingInsight || isRefreshingInsight
                          ? 'Đang đọc nội dung phim & quét bình luận...'
                          : 'Phân tích & Đánh giá AI'}
                      </span>
                    </Button>
                  </div>
                </div>
              </div>

              {/* Danh sách tập cuộn dọc */}
              <div
                role="listbox"
                aria-label={`Danh sách tập phim ${activeSeries.seriesTitle}`}
                className="min-h-0 flex-1 overflow-y-auto p-2"
              >
                <div className="flex flex-col gap-1.5">
                  {orderedSeriesEpisodes.map((ep) => {
                    const isCurrent = ep.video.video_id === video.video_id;
                    const epPercent = getProgressPercent(
                      ep.video.progress_seconds,
                      ep.video.duration_seconds,
                    );

                    return (
                      <button
                        key={ep.video.video_id}
                        type="button"
                        role="option"
                        aria-selected={isCurrent}
                        onClick={() => onSelectVideo(ep.video)}
                        className={`group flex w-full items-center gap-2.5 rounded-lg border px-2.5 py-2 text-left transition-colors cursor-pointer ${isCurrent
                          ? 'border-[var(--accent-primary)] bg-[var(--accent-soft)]'
                          : 'border-transparent bg-[var(--bg-surface)]/70 hover:border-[var(--border-subtle)] hover:bg-[var(--bg-elevated)]'
                          }`}
                      >
                        {/* Biểu tượng trạng thái: ▶ đang phát / ✓ đã xem / chấm tròn */}
                        <div className="flex size-6 shrink-0 items-center justify-center rounded-md bg-[var(--bg-canvas)]">
                          {isCurrent ? (
                            <Play className="ml-0.5 size-3.5 fill-current text-[var(--accent-primary)]" />
                          ) : ep.isWatched ? (
                            <CheckCircle2 className="size-3.5 text-emerald-500 dark:text-emerald-400" />
                          ) : (
                            <span className="size-1.5 rounded-full bg-[var(--text-secondary)]/60" />
                          )}
                        </div>

                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5">
                            <span
                              className={`truncate text-xs font-semibold ${isCurrent
                                ? 'text-[var(--accent-primary)]'
                                : 'text-[var(--text-primary)]'
                                }`}
                            >
                              {ep.episodeLabel}
                            </span>

                            {ep.isNew && (
                              <span className="shrink-0 rounded bg-[var(--accent-primary)] px-1.5 py-0.2 text-[10px] font-bold text-[var(--accent-foreground)]">
                                MỚI
                              </span>
                            )}
                          </div>

                          <p className="mt-0.5 line-clamp-1 text-[11px] text-[var(--text-secondary)]">
                            {ep.video.title}
                          </p>

                          {ep.isInProgress && !isCurrent && epPercent > 0 && (
                            <div className="mt-1 h-1 w-full overflow-hidden rounded-full bg-[var(--bg-elevated)]">
                              <div
                                className="h-full bg-[var(--accent-primary)]"
                                style={{ width: `${epPercent}%` }}
                              />
                            </div>
                          )}
                        </div>

                        {ep.video.source_platform === 'facebook' &&
                        (!ep.video.duration_seconds ||
                          ep.video.duration_seconds <= 0) ? (
                          <span className="shrink-0 rounded border border-blue-500/30 bg-blue-500/10 px-1.5 py-0.5 text-[10px] font-medium text-blue-500 dark:text-blue-300">
                            Nguồn FB
                          </span>
                        ) : (
                          <span className="shrink-0 text-[11px] tabular-nums text-[var(--text-secondary)]">
                            {formatDuration(ep.video.duration_seconds)}
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>
          </div>
        ) : (
          <div
            className={`flex flex-col justify-between gap-4 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-4 ${isTheaterWide ? 'w-full' : 'lg:col-span-4'
              }`}
          >
            <div>
              <h1 className="text-base font-semibold leading-snug text-[var(--text-primary)] sm:text-lg">
                {video.title}
              </h1>

              {/* Bộ đếm tiến độ thời gian thực đồng bộ từng giây */}
              <div className="mt-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <span className="inline-flex items-center gap-1.5 font-medium tabular-nums text-[var(--text-primary)]">
                    <Clock
                      className={`size-3.5 ${isPlaying
                        ? 'text-[var(--accent-primary)]'
                        : 'text-[var(--text-secondary)]'
                        }`}
                    />
                    <span>
                      {hasRealDuration
                        ? `${formatDuration(currentTime)} / ${formatDuration(effectiveDuration)} (${progressPercent}%)`
                        : 'Nguồn FB'}
                    </span>
                  </span>
                  {isCompletedLive && (
                    <span className="inline-flex items-center gap-1 text-[11px] font-medium text-emerald-500 dark:text-emerald-400">
                      <CheckCircle2 className="size-3.5" />
                      <span>Đã xem</span>
                    </span>
                  )}
                </div>

                <div
                  role="progressbar"
                  aria-valuenow={progressPercent}
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-label="Tiến độ xem thời gian thực"
                  className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-[var(--bg-elevated)]"
                >
                  <div
                    className="h-full bg-[var(--accent-primary)] transition-[width] duration-300"
                    style={{ width: `${progressPercent}%` }}
                  />
                </div>
              </div>

              {video.description && (
                <p className="mt-3 line-clamp-3 text-xs leading-relaxed text-[var(--text-secondary)] text-pretty">
                  {video.description}
                </p>
              )}

              {/* Nút hành động: Đăng ký kênh (nếu từ Khám phá) + Tập tiếp theo + Tóm tắt nhanh bằng AI */}
              <div className="mt-4 flex flex-col gap-2">
                {!isChannelSubscribed && onSubscribeChannel ? (
                  <Button
                    type="button"
                    disabled={isSubscribingChannel}
                    onClick={() =>
                      onSubscribeChannel(video.channel_id, video.channel_title)
                    }
                    className="h-10 w-full rounded-xl bg-[var(--accent-primary)] text-sm font-semibold text-[var(--accent-foreground)] hover:opacity-90 cursor-pointer"
                  >
                    {isSubscribingChannel ? (
                      <Loader2 className="mr-2 size-4 animate-spin" />
                    ) : (
                      <Plus className="mr-2 size-4" />
                    )}
                    <span>
                      {isSubscribingChannel
                        ? 'Đang đăng ký & kéo video...'
                        : 'Đăng ký & Thêm vào AniSub'}
                    </span>
                  </Button>
                ) : (
                  isChannelSubscribed &&
                  onSubscribeChannel && (
                    <div className="inline-flex h-8 items-center justify-center gap-1.5 rounded-lg border border-emerald-500/35 bg-emerald-500/10 px-3 text-xs font-medium text-emerald-600 dark:text-emerald-400">
                      <Check className="size-3.5" />
                      <span>Đã theo dõi kênh này</span>
                    </div>
                  )
                )}

                {effectiveNextVideo && (
                  <Button
                    type="button"
                    onClick={() => onSelectVideo(effectiveNextVideo)}
                    className="h-10 w-full rounded-xl bg-[var(--accent-primary)] text-sm font-medium text-[var(--accent-foreground)] hover:opacity-90 cursor-pointer"
                  >
                    <span>Tập tiếp theo</span>
                    <SkipForward className="ml-2 size-4" />
                  </Button>
                )}

                <Button
                  type="button"
                  variant="outline"
                  disabled={isLoadingInsight || isRefreshingInsight}
                  onClick={() => void handleToggleAiInsight()}
                  aria-expanded={showAiInsight}
                  className={`h-10 w-full rounded-xl border text-sm font-medium cursor-pointer ${showAiInsight
                    ? 'border-teal-500/55 bg-teal-500/12 text-teal-600 dark:text-teal-300'
                    : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-primary)] hover:border-teal-500/45 hover:bg-[var(--bg-elevated)]'
                    }`}
                >
                  {isLoadingInsight || isRefreshingInsight ? (
                    <Loader2 className="mr-2 size-4 animate-spin text-teal-500 dark:text-teal-400" />
                  ) : (
                    <BarChart3 className="mr-2 size-4 text-teal-500 dark:text-teal-400" />
                  )}
                  <span>
                    {isLoadingInsight || isRefreshingInsight
                      ? 'Đang đọc nội dung phim & quét bình luận...'
                      : 'Phân tích & Đánh giá AI'}
                  </span>
                </Button>
              </div>
            </div>

            <p className="border-t border-[var(--border-subtle)] pt-3 text-[11px] text-[var(--text-secondary)]">
              Tự động lưu tiến độ mỗi 10s • <kbd className="font-mono">S</kbd>{' '}
              Bỏ Intro (+60s) • <kbd className="font-mono">F</kbd> Toàn màn hình
              • <kbd className="font-mono">T</kbd> Rạp rộng •{' '}
              <kbd className="font-mono">Esc</kbd> Đóng
            </p>
          </div>
        )}
      </div>
    </section>
  );
}
