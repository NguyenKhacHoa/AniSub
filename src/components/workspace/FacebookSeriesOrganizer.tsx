'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  X,
  Plus,
  ArrowUp,
  ArrowDown,
  Trash2,
  ListOrdered,
  Save,
  FolderPlus,
  Tv2,
  ImageIcon,
  Link2,
  RefreshCw,
  GitMerge,
  Radio,
  ArrowUpRight,
  AlertTriangle,
  Star,
  Clock,
  Upload,
  Loader2,
} from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import {
  FACEBOOK_UNGROUPED_SERIES_TITLE,
  analyzeSeriesCoverage,
  formatSeriesRangeBadge,
  groupFacebookVideosIntoSeries,
  parseEpisodeInfo,
} from '@/lib/series-parser';
import {
  formatRelativeTimeVi,
  type ChannelWithSelection,
  type CinemaVideoItem,
  type UserCategoryItem,
} from '@/types/workspace';
import type { UserSeriesStatus } from '@/types/database';

interface FacebookSeriesOrganizerProps {
  open: boolean;
  onClose: () => void;
  facebookVideos: CinemaVideoItem[];
  userCategories: UserCategoryItem[];
  seriesStatuses?: Record<string, UserSeriesStatus>;
  onOptimisticDelete?: (videoIds: string[]) => () => void;
  onOptimisticPatch?: (
    updates: Array<{
      videoId: string;
      seriesName: string | null;
      episodeNumber: number | null;
      episodeLabel: string | null;
      playlistPosition: number;
      category: string | null;
      channelTitle?: string | null;
      thumbnailUrl: string | null;
      sourceHubUrl?: string | null;
      mergeWithYoutube: boolean;
    }>,
  ) => () => void;
  onSaved: (payload: {
    channels?: ChannelWithSelection[];
    videos?: CinemaVideoItem[];
    deletedIds?: string[];
  }) => void;
}

interface DraftVideoItem {
  videoId: string;
  title: string;
  seriesName: string;
  episodeNumber: number | null;
  episodeLabel: string;
  playlistPosition: number;
  category: string;
  channelTitle: string;
  thumbnailUrl: string;
  sourceHubUrl: string;
  mergeWithYoutube: boolean;
  deleted: boolean;
}

const UNGROUPED_SERIES_KEY = FACEBOOK_UNGROUPED_SERIES_TITLE;

export function FacebookSeriesOrganizer({
  open,
  onClose,
  facebookVideos,
  userCategories,
  seriesStatuses = {},
  onOptimisticDelete,
  onOptimisticPatch,
  onSaved,
}: FacebookSeriesOrganizerProps) {
  const [drafts, setDrafts] = useState<DraftVideoItem[]>([]);
  const [customSeriesList, setCustomSeriesList] = useState<string[]>([]);
  const [selectedSeries, setSelectedSeries] = useState<string>('');
  const [showRadarPanel, setShowRadarPanel] = useState(false);
  const [radarNowMs] = useState(() => Date.now());
  const [isCreatingNew, setIsCreatingNew] = useState(false);
  const [isMergingSeries, setIsMergingSeries] = useState(false);
  const [mergeTargetSeries, setMergeTargetSeries] = useState('');
  const [newSeriesName, setNewSeriesName] = useState('');
  const [newSeriesCategory, setNewSeriesCategory] = useState('');
  const [newSeriesThumb, setNewSeriesThumb] = useState('');
  const [isRescanning, setIsRescanning] = useState(false);
  const [isRefreshingThumb, setIsRefreshingThumb] = useState(false);
  const [isUploadingThumb, setIsUploadingThumb] = useState(false);
  const [bulkThumbProgress, setBulkThumbProgress] = useState<{
    current: number;
    total: number;
  } | null>(null);
  const thumbFileInputRef = useRef<HTMLInputElement>(null);

  // SINGLE SOURCE OF TRUTH: dùng chung `groupFacebookVideosIntoSeries` với Sảnh Kho Phim FB
  // để số bộ và danh sách tập trong Modal khớp 100% với ngoài Sảnh.
  const buildInitialDrafts = (videos: CinemaVideoItem[]): DraftVideoItem[] => {
    const groups = groupFacebookVideosIntoSeries(videos);
    const result: DraftVideoItem[] = [];
    for (const group of groups) {
      const sortedAsc = [...group.episodes].reverse();
      const groupHubUrl =
        sortedAsc.find((e) => e.video.source_hub_url?.trim())?.video
          .source_hub_url?.trim() || '';
      sortedAsc.forEach((ep, idx) => {
        const v = ep.video;
        const parsedEp = parseEpisodeInfo(v.title, v.episode_number);
        const savedLabel =
          v.episode_label?.trim() ||
          ep.episodeLabel ||
          (parsedEp.hasExplicitMarker ? parsedEp.episodeLabel : '') ||
          `Tập ${v.episode_number ?? idx + 1}`;
        const cleanGroupTitle = group.seriesTitle.trim().replace(/\s+/g, ' ');
        result.push({
          videoId: v.video_id,
          title: v.title,
          seriesName: cleanGroupTitle || UNGROUPED_SERIES_KEY,
          episodeNumber: v.episode_number,
          episodeLabel: savedLabel,
          playlistPosition: v.playlist_position ?? idx + 1,
          category:
            v.detected_genre?.trim() ||
            (group.detectedGenre !== 'Chung' ? group.detectedGenre : ''),
          channelTitle:
            v.channel_title &&
            !/^(?:\(\d+\)\s*)?facebook$/i.test(v.channel_title.trim())
              ? v.channel_title.trim()
              : group.channelTitle &&
                  !/^(?:\(\d+\)\s*)?facebook(?:\s*video)?$/i.test(
                    group.channelTitle.trim(),
                  )
                ? group.channelTitle.trim()
                : '',
          thumbnailUrl:
            v.thumbnail_url?.trim() || group.coverThumbnailUrl?.trim() || '',
          sourceHubUrl: v.source_hub_url?.trim() || groupHubUrl,
          mergeWithYoutube: v.merge_with_youtube === true,
          deleted: false,
        });
      });
    }
    return result;
  };

  // Danh sách Radar Tập Mới: ưu tiên các bộ đang Theo dõi (hoặc toàn bộ nếu chưa bấm theo dõi bộ nào),
  // sắp xếp bộ LÂU NGÀY CHƯA CẬP NHẬT NHẤT lên đầu kèm cảnh báo quá 48h & khuyết tập.
  const radarItems = useMemo(() => {
    const groups = groupFacebookVideosIntoSeries(facebookVideos);
    const followedGroups = groups.filter(
      (g) => seriesStatuses[g.seriesKey] === 'following',
    );
    const sourceList = followedGroups.length > 0 ? followedGroups : groups;
    const nowMs = radarNowMs;
    const FORTY_EIGHT_HOURS = 48 * 60 * 60 * 1000;

    return sourceList
      .map((g) => {
        const lastUpdatedMs = new Date(g.latestPublishedAt).getTime();
        const isStale48h =
          Number.isFinite(lastUpdatedMs) &&
          nowMs - lastUpdatedMs > FORTY_EIGHT_HOURS;
        const coverage = analyzeSeriesCoverage(
          g.seriesTitle,
          g.episodes.map((e) => ({
            episodeLabel: e.video.episode_label || e.episodeLabel,
            episodeNumber: e.video.episode_number,
            title: e.video.title,
          })),
        );
        const hubUrl =
          g.episodes.find((e) => e.video.source_hub_url?.trim())?.video
            .source_hub_url?.trim() ||
          g.latestEpisode.video.external_url ||
          null;

        return {
          seriesKey: g.seriesKey,
          seriesTitle: g.seriesTitle,
          isFollowed: seriesStatuses[g.seriesKey] === 'following',
          rangeBadge: formatSeriesRangeBadge(g),
          totalEpisodes: g.totalEpisodes,
          latestPublishedAt: g.latestPublishedAt,
          lastUpdatedMs: Number.isFinite(lastUpdatedMs) ? lastUpdatedMs : 0,
          isStale48h,
          missingNumbers: coverage.missingNumbers,
          unitLabel: coverage.unitLabel,
          hubUrl,
        };
      })
      .sort((a, b) => a.lastUpdatedMs - b.lastUpdatedMs);
  }, [facebookVideos, seriesStatuses, radarNowMs]);

  useEffect(() => {
    if (!open) return;
    function handleEsc(e: KeyboardEvent) {
      if (e.key === 'Escape') onClose();
    }
    window.addEventListener('keydown', handleEsc);
    return () => window.removeEventListener('keydown', handleEsc);
  }, [open, onClose]);

  const effectiveDrafts = useMemo(
    () => (drafts.length > 0 ? drafts : buildInitialDrafts(facebookVideos)),
    [drafts, facebookVideos],
  );

  // Danh sách toàn bộ tên bộ phim FB (gồm cả bộ mới tạo tay)
  const seriesNames = useMemo(() => {
    const set = new Set<string>();
    for (const d of effectiveDrafts) {
      if (!d.deleted) {
        set.add(d.seriesName || UNGROUPED_SERIES_KEY);
      }
    }
    for (const name of customSeriesList) {
      if (name.trim()) set.add(name.trim());
    }
    return Array.from(set).sort((a, b) => {
      if (a === UNGROUPED_SERIES_KEY) return 1;
      if (b === UNGROUPED_SERIES_KEY) return -1;
      return a.localeCompare(b, 'vi');
    });
  }, [effectiveDrafts, customSeriesList]);

  const activeSeriesName =
    selectedSeries && seriesNames.includes(selectedSeries)
      ? selectedSeries
      : (seriesNames[0] ?? '');

  const activeSeriesVideos = useMemo(() => {
    return effectiveDrafts
      .filter(
        (d) =>
          !d.deleted &&
          (d.seriesName || UNGROUPED_SERIES_KEY) === activeSeriesName,
      )
      .sort((a, b) => {
        if (a.playlistPosition !== b.playlistPosition) {
          return a.playlistPosition - b.playlistPosition;
        }
        return (a.episodeNumber ?? 99999) - (b.episodeNumber ?? 99999);
      });
  }, [effectiveDrafts, activeSeriesName]);

  // Danh sách các bộ phim đang có ảnh tạm Facebook (`fbcdn.net` / `fbsbx.com`) hoặc thiếu ảnh bìa cần khôi phục sang Supabase Storage
  const brokenThumbSeriesList = useMemo(() => {
    const result: string[] = [];
    for (const name of seriesNames) {
      if (!name || name === UNGROUPED_SERIES_KEY) continue;
      const eps = effectiveDrafts.filter(
        (d) => !d.deleted && (d.seriesName || UNGROUPED_SERIES_KEY) === name,
      );
      if (eps.length === 0) continue;
      const thumb = eps.find((e) => e.thumbnailUrl.trim())?.thumbnailUrl.trim() || '';
      if (!thumb || /(?:fbcdn\.net|fbsbx\.com)/i.test(thumb)) {
        result.push(name);
      }
    }
    return result;
  }, [seriesNames, effectiveDrafts]);

  if (!open) return null;

  const ensureDraftsInitialized = (
    updater: (prev: DraftVideoItem[]) => DraftVideoItem[],
  ) => {
    setDrafts((prev) => {
      const base = prev.length > 0 ? prev : buildInitialDrafts(facebookVideos);
      return updater(base);
    });
  };

  const activeCategory = activeSeriesVideos[0]?.category ?? '';
  const activeChannelTitle = activeSeriesVideos[0]?.channelTitle ?? '';
  const activeThumbnail = activeSeriesVideos[0]?.thumbnailUrl ?? '';
  const activeSourceHubUrl = activeSeriesVideos[0]?.sourceHubUrl ?? '';
  const activeMergeWithYoutube =
    activeSeriesVideos.length > 0 &&
    activeSeriesVideos.every((v) => v.mergeWithYoutube);

  const handleRenameActiveSeries = (nextName: string) => {
    const trimmed = nextName.trim();
    if (!trimmed || trimmed === activeSeriesName) return;
    ensureDraftsInitialized((prev) =>
      prev.map((d) =>
        d.seriesName === activeSeriesName ? { ...d, seriesName: trimmed } : d,
      ),
    );
    setCustomSeriesList((prev) =>
      prev.map((n) => (n === activeSeriesName ? trimmed : n)),
    );
    setSelectedSeries(trimmed);
  };

  const handleSeriesCategoryChange = (nextCat: string) => {
    ensureDraftsInitialized((prev) =>
      prev.map((d) =>
        d.seriesName === activeSeriesName ? { ...d, category: nextCat } : d,
      ),
    );
  };

  const handleSeriesChannelTitleChange = (nextChannelTitle: string) => {
    ensureDraftsInitialized((prev) =>
      prev.map((d) =>
        d.seriesName === activeSeriesName
          ? { ...d, channelTitle: nextChannelTitle }
          : d,
      ),
    );
  };

  const handleSeriesThumbnailChange = (nextThumb: string) => {
    ensureDraftsInitialized((prev) =>
      prev.map((d) =>
        d.seriesName === activeSeriesName
          ? { ...d, thumbnailUrl: nextThumb }
          : d,
      ),
    );
  };

  const handleSeriesSourceHubUrlChange = (nextHubUrl: string) => {
    ensureDraftsInitialized((prev) =>
      prev.map((d) =>
        d.seriesName === activeSeriesName
          ? { ...d, sourceHubUrl: nextHubUrl }
          : d,
      ),
    );
  };

  const handleSeriesMergeToggle = (checked: boolean) => {
    ensureDraftsInitialized((prev) =>
      prev.map((d) =>
        d.seriesName === activeSeriesName
          ? { ...d, mergeWithYoutube: checked }
          : d,
      ),
    );
  };

  const handleAutoNumberEpisodes = () => {
    const orderedIds = activeSeriesVideos.map((v) => v.videoId);
    ensureDraftsInitialized((prev) =>
      prev.map((d) => {
        const idx = orderedIds.indexOf(d.videoId);
        if (idx === -1) return d;
        return {
          ...d,
          episodeNumber: idx + 1,
          playlistPosition: idx + 1,
        };
      }),
    );
    toast.success(`Đã đánh số tự động Tập 1 → Tập ${orderedIds.length}`);
  };

  const handleMoveEpisode = (videoId: string, direction: 'up' | 'down') => {
    const list = [...activeSeriesVideos];
    const idx = list.findIndex((v) => v.videoId === videoId);
    const targetIdx = direction === 'up' ? idx - 1 : idx + 1;
    if (idx < 0 || targetIdx < 0 || targetIdx >= list.length) return;

    [list[idx], list[targetIdx]] = [list[targetIdx], list[idx]];
    const posMap = new Map(list.map((v, i) => [v.videoId, i + 1]));

    ensureDraftsInitialized((prev) =>
      prev.map((d) => {
        const nextPos = posMap.get(d.videoId);
        return nextPos !== undefined ? { ...d, playlistPosition: nextPos } : d;
      }),
    );
  };

  const handleEpisodeLabelChange = (videoId: string, nextLabel: string) => {
    ensureDraftsInitialized((prev) =>
      prev.map((d) =>
        d.videoId === videoId ? { ...d, episodeLabel: nextLabel } : d,
      ),
    );
  };

  const handleMergeActiveSeriesInto = (targetSeries: string) => {
    const trimmed = targetSeries.trim();
    if (!trimmed || trimmed === activeSeriesName) return;
    ensureDraftsInitialized((prev) =>
      prev.map((d) =>
        d.seriesName === activeSeriesName ? { ...d, seriesName: trimmed } : d,
      ),
    );
    setCustomSeriesList((prev) => prev.filter((n) => n !== activeSeriesName));
    setSelectedSeries(trimmed);
    setIsMergingSeries(false);
    setMergeTargetSeries('');
    toast.success(
      `Đã gộp "${activeSeriesName}" vào bộ "${trimmed}" — bấm "Lưu thay đổi" để áp dụng.`,
    );
  };

  const handleEpisodeNumberChange = (videoId: string, rawVal: string) => {
    const num = Number(rawVal);
    const parsed =
      rawVal.trim() !== '' && Number.isFinite(num) && num > 0
        ? Math.floor(num)
        : null;
    ensureDraftsInitialized((prev) =>
      prev.map((d) =>
        d.videoId === videoId
          ? {
              ...d,
              episodeNumber: parsed,
              playlistPosition: parsed ?? d.playlistPosition,
            }
          : d,
      ),
    );
  };

  const handleMoveVideoToSeries = (videoId: string, targetSeries: string) => {
    ensureDraftsInitialized((prev) =>
      prev.map((d) =>
        d.videoId === videoId ? { ...d, seriesName: targetSeries } : d,
      ),
    );
  };

  // 0ms Optimistic UI: xóa ngay lập tức trên modal & ngoài sảnh, chạy API DELETE ngầm, chỉ rollback nếu lỗi
  const handleDeleteVideosPermanently = async (
    videoIds: string[],
    label: string,
  ) => {
    if (videoIds.length === 0 || isRescanning) return;
    const prevDrafts = drafts;
    const delSet = new Set(videoIds);

    // 1. Cập nhật tức thì 0ms
    setDrafts((prev) => {
      const base = prev.length > 0 ? prev : buildInitialDrafts(facebookVideos);
      return base.filter((d) => !delSet.has(d.videoId));
    });
    const rollbackOuter = onOptimisticDelete?.(videoIds);
    toast.success(`Đã xóa ${videoIds.length} tập (${label}).`);

    // 2. Chạy API xóa ngầm
    try {
      const res = await fetch('/api/videos/facebook-organize', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ videoIds }),
      });
      const payload = (await res.json().catch(() => ({}))) as {
        deletedIds?: string[];
        error?: string;
      };
      if (!res.ok || !payload.deletedIds?.length) {
        setDrafts(prevDrafts);
        rollbackOuter?.();
        toast.error(payload.error || `Xóa ${label} thất bại — đã khôi phục lại.`);
      }
    } catch {
      setDrafts(prevDrafts);
      rollbackOuter?.();
      toast.error('Lỗi kết nối khi xóa — đã khôi phục lại danh sách.');
    }
  };

  const handleDeleteVideo = (videoId: string) => {
    void handleDeleteVideosPermanently([videoId], '1 tập');
  };

  const handleDeleteActiveSeries = () => {
    const ids = activeSeriesVideos.map((v) => v.videoId);
    if (ids.length === 0) {
      setCustomSeriesList((prev) => prev.filter((n) => n !== activeSeriesName));
      setSelectedSeries('');
      return;
    }
    void handleDeleteVideosPermanently(ids, `bộ "${activeSeriesName}"`);
  };

  const handleCreateNewSeries = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = newSeriesName.trim();
    if (!trimmed) return;
    setCustomSeriesList((prev) =>
      prev.includes(trimmed) ? prev : [...prev, trimmed],
    );
    setSelectedSeries(trimmed);
    setNewSeriesName('');
    setNewSeriesCategory('');
    setNewSeriesThumb('');
    setIsCreatingNew(false);
    toast.success(`Đã tạo bộ phim "${trimmed}" — bạn có thể chuyển tập vào bộ này.`);
  };

  // 0ms Optimistic UI: áp dụng thay đổi lên sảnh & đóng modal ngay lập tức, chạy PATCH ngầm
  const handleSaveAll = async () => {
    if (isRescanning) return;
    const updates = effectiveDrafts
      .filter((d) => !d.deleted)
      .map((d) => ({
        videoId: d.videoId,
        seriesName:
          d.seriesName === UNGROUPED_SERIES_KEY
            ? null
            : d.seriesName.trim().replace(/\s+/g, ' '),
        episodeNumber: d.episodeNumber,
        episodeLabel: d.episodeLabel.trim() || null,
        playlistPosition: d.playlistPosition,
        category: d.category || null,
        channelTitle: d.channelTitle.trim() || null,
        thumbnailUrl: d.thumbnailUrl || null,
        sourceHubUrl: d.sourceHubUrl.trim() || null,
        mergeWithYoutube: d.mergeWithYoutube,
      }));

    // 1. Cập nhật state ngoài sảnh và đóng modal trong 0ms
    const rollbackOuter = onOptimisticPatch?.(updates);
    setDrafts([]);
    toast.success(`Đã lưu cấu trúc bộ & tập (${updates.length} mục)!`);
    onClose();

    // 2. Gom cập nhật cấp Bộ phim (1 lệnh UPDATE duy nhất cho 100% tập của bộ phim) + cập nhật chi tiết tập thay đổi
    const initialById = new Map(facebookVideos.map((v) => [v.video_id, v]));
    const bySeriesMap = new Map<
      string,
      {
        videoIds: string[];
        originalSeriesTitle: string | null;
        seriesName: string | null;
        category: string | null;
        channelTitle: string | null;
        thumbnailUrl: string | null;
        sourceHubUrl: string | null;
        mergeWithYoutube: boolean;
      }
    >();

    for (const u of updates) {
      const key = u.seriesName || UNGROUPED_SERIES_KEY;
      const orig = initialById.get(u.videoId);
      const existing = bySeriesMap.get(key);
      if (!existing) {
        bySeriesMap.set(key, {
          videoIds: [u.videoId],
          originalSeriesTitle: orig?.series_name?.trim() || u.seriesName,
          seriesName: u.seriesName,
          category: u.category,
          channelTitle: u.channelTitle,
          thumbnailUrl: u.thumbnailUrl,
          sourceHubUrl: u.sourceHubUrl,
          mergeWithYoutube: u.mergeWithYoutube,
        });
      } else {
        existing.videoIds.push(u.videoId);
      }
    }

    const seriesUpdates = Array.from(bySeriesMap.values());
    const episodeDiffUpdates = updates.filter((u) => {
      const orig = initialById.get(u.videoId);
      if (!orig) return true;
      return (
        (orig.episode_number ?? null) !== (u.episodeNumber ?? null) ||
        (orig.episode_label?.trim() || null) !== (u.episodeLabel ?? null) ||
        (orig.playlist_position ?? null) !== u.playlistPosition
      );
    });

    // Gửi PATCH lưu ngầm xuống Supabase (1 lệnh bulk UPDATE cho 100% tập mỗi bộ!)
    try {
      const res = await fetch('/api/videos/facebook-organize', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          seriesUpdates,
          updates: episodeDiffUpdates,
        }),
      });

      const payload = (await res.json().catch(() => ({}))) as {
        warning?: string | null;
        error?: string;
      };

      if (!res.ok) {
        rollbackOuter?.();
        toast.error(payload.error || 'Lưu thay đổi thất bại — đã khôi phục lại.');
        return;
      }

      if (payload.warning) {
        toast.warning(payload.warning);
      }
    } catch {
      rollbackOuter?.();
      toast.error('Lỗi kết nối khi lưu — đã khôi phục lại trạng thái trước đó.');
    }
  };

  const applyNewSeriesThumbnailLocally = (
    targetSeriesName: string,
    newUrl: string,
  ) => {
    const targetVideos = effectiveDrafts.filter(
      (d) =>
        !d.deleted &&
        (d.seriesName || UNGROUPED_SERIES_KEY) === targetSeriesName,
    );
    setDrafts((prev) => {
      const base = prev.length > 0 ? prev : effectiveDrafts;
      return base.map((d) =>
        !d.deleted &&
        (d.seriesName || UNGROUPED_SERIES_KEY) === targetSeriesName
          ? { ...d, thumbnailUrl: newUrl }
          : d,
      );
    });
    if (onOptimisticPatch && targetVideos.length > 0) {
      onOptimisticPatch(
        targetVideos.map((d) => ({
          videoId: d.videoId,
          seriesName:
            d.seriesName === UNGROUPED_SERIES_KEY ? null : d.seriesName,
          episodeNumber: d.episodeNumber,
          episodeLabel: d.episodeLabel || null,
          playlistPosition: d.playlistPosition,
          category: d.category || null,
          channelTitle: d.channelTitle || null,
          thumbnailUrl: newUrl,
          sourceHubUrl: d.sourceHubUrl || null,
          mergeWithYoutube: d.mergeWithYoutube,
        })),
      );
    }
  };

  const handleRefreshActiveThumbnail = async () => {
    if (
      !activeSeriesName ||
      activeSeriesName === UNGROUPED_SERIES_KEY ||
      isRefreshingThumb ||
      isUploadingThumb
    ) {
      return;
    }
    setIsRefreshingThumb(true);
    try {
      const res = await fetch('/api/videos/refresh-fb-thumbnail', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ seriesTitle: activeSeriesName }),
      });
      const payload = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        thumbnailUrl?: string;
        updatedCount?: number;
        error?: string;
      };
      if (!res.ok || !payload.thumbnailUrl) {
        toast.error(
          payload.error || 'Không thể lấy lại ảnh bìa mới từ Facebook.',
        );
        return;
      }
      applyNewSeriesThumbnailLocally(activeSeriesName, payload.thumbnailUrl);
      toast.success(
        `Đã khôi phục ảnh bìa vĩnh viễn cho "${activeSeriesName}" (${payload.updatedCount ?? activeSeriesVideos.length} tập)!`,
      );
    } catch {
      toast.error('Lỗi kết nối khi lấy lại ảnh bìa từ Facebook.');
    } finally {
      setIsRefreshingThumb(false);
    }
  };

  const handleBulkRefreshBrokenThumbnails = async () => {
    if (brokenThumbSeriesList.length === 0 || bulkThumbProgress) return;
    const total = brokenThumbSeriesList.length;
    let successCount = 0;
    setBulkThumbProgress({ current: 0, total });

    try {
      for (let i = 0; i < total; i += 1) {
        const seriesTitle = brokenThumbSeriesList[i];
        setBulkThumbProgress({ current: i + 1, total });
        try {
          const res = await fetch('/api/videos/refresh-fb-thumbnail', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ seriesTitle }),
          });
          const payload = (await res.json().catch(() => ({}))) as {
            ok?: boolean;
            thumbnailUrl?: string;
          };
          if (res.ok && payload.thumbnailUrl) {
            applyNewSeriesThumbnailLocally(seriesTitle, payload.thumbnailUrl);
            successCount += 1;
          }
        } catch {
          // Tiếp tục bộ kế tiếp nếu 1 bộ lỗi mạng
        }
      }

      if (successCount > 0) {
        toast.success(
          `Đã khôi phục vĩnh viễn ${successCount}/${total} bộ phim sang Supabase Storage!`,
        );
      } else {
        toast.warning(
          'Facebook không trả về ảnh bìa mới cho các bộ đang lỗi — bạn có thể dán ảnh (Ctrl + V) hoặc bấm "Tải ảnh lên".',
        );
      }
    } finally {
      setBulkThumbProgress(null);
    }
  };

  const handleUploadThumbnailFile = async (file: File) => {
    if (
      !activeSeriesName ||
      activeSeriesName === UNGROUPED_SERIES_KEY ||
      isUploadingThumb
    ) {
      return;
    }
    if (!/^image\/(jpeg|jpg|png|webp)$/i.test(file.type || '')) {
      toast.error('Chỉ hỗ trợ ảnh định dạng .jpg, .png hoặc .webp.');
      return;
    }
    setIsUploadingThumb(true);
    try {
      const formData = new FormData();
      formData.append('seriesTitle', activeSeriesName);
      formData.append('file', file);

      const res = await fetch('/api/videos/refresh-fb-thumbnail', {
        method: 'POST',
        body: formData,
      });
      const payload = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        thumbnailUrl?: string;
        updatedCount?: number;
        error?: string;
      };
      if (!res.ok || !payload.thumbnailUrl) {
        toast.error(payload.error || 'Không thể tải ảnh bìa lên máy chủ.');
        return;
      }
      applyNewSeriesThumbnailLocally(activeSeriesName, payload.thumbnailUrl);
      toast.success(
        `Đã tải & lưu vĩnh viễn ảnh bìa cho "${activeSeriesName}" (${payload.updatedCount ?? activeSeriesVideos.length} tập)!`,
      );
    } catch {
      toast.error('Lỗi kết nối khi tải ảnh bìa lên Supabase Storage.');
    } finally {
      setIsUploadingThumb(false);
      if (thumbFileInputRef.current) {
        thumbFileInputRef.current.value = '';
      }
    }
  };

  const handleThumbnailPaste = (e: React.ClipboardEvent) => {
    const items = Array.from(e.clipboardData?.items ?? []);
    const imgItem = items.find((it) => it.type.startsWith('image/'));
    if (!imgItem) return;
    const file = imgItem.getAsFile();
    if (!file) return;
    e.preventDefault();
    void handleUploadThumbnailFile(file);
  };

  const handleRescanMetadata = async () => {
    if (isRescanning) return;
    setIsRescanning(true);
    try {
      const res = await fetch('/api/videos/facebook-organize', {
        method: 'POST',
      });
      const payload = (await res.json().catch(() => ({}))) as {
        rescannedCount?: number;
        deletedDuplicatesCount?: number;
        deletedIds?: string[];
        summaryMessage?: string;
        channels?: ChannelWithSelection[];
        videos?: CinemaVideoItem[];
        error?: string;
      };
      if (!res.ok) {
        toast.error(payload.error || 'Không thể quét lại thông tin Facebook.');
        return;
      }
      onSaved({
        channels: payload.channels,
        videos: payload.videos,
        deletedIds: payload.deletedIds,
      });
      setDrafts([]);
      toast.success(
        payload.summaryMessage ||
          `Đã quét lại thông tin và gom nhóm ${payload.rescannedCount ?? 0} video Facebook!`,
      );
    } catch {
      toast.error('Lỗi kết nối khi quét lại thông tin Facebook.');
    } finally {
      setIsRescanning(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Quản lý Bộ và Tập phim Facebook"
      className="fixed inset-0 z-[60] flex items-center justify-center p-1.5 sm:p-5"
    >
      <div
        onClick={onClose}
        className="absolute inset-0 bg-black/65 backdrop-blur-sm"
      />

      <div className="relative z-10 flex h-[94dvh] w-full max-w-5xl flex-col overflow-hidden rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] shadow-2xl sm:h-[86dvh]">
        {/* Header 1 dòng gọn gàng */}
        <header className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] px-3 py-2.5 sm:gap-2.5 sm:px-5 sm:py-3.5">
          <div className="flex items-center gap-2.5">
            <div className="flex size-8 items-center justify-center rounded-lg bg-[var(--accent-soft)] text-[var(--accent-primary)]">
              <Tv2 className="size-4" />
            </div>
            <div>
              <h2 className="text-sm font-semibold text-[var(--text-primary)]">
                Quản lý Bộ &amp; Tập — Kho Phim FB
              </h2>
              <p className="text-[11px] text-[var(--text-secondary)]">
                Tạo bộ phim, đánh số tập, đổi thứ tự hoặc nối tập vào bộ YouTube trùng tên
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="outline"
              onClick={() => setShowRadarPanel((prev) => !prev)}
              disabled={radarItems.length === 0}
              title="Radar Tập Mới: theo dõi các bộ lâu ngày chưa cập nhật & mở nhanh Fanpage check tập mới"
              className={`h-9 rounded-xl border px-3 text-xs font-medium cursor-pointer ${
                showRadarPanel
                  ? 'border-amber-500/55 bg-amber-500/15 text-amber-500 dark:text-amber-300'
                  : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-primary)] hover:bg-[var(--bg-elevated)]'
              }`}
            >
              <Radio className="mr-1.5 size-3.5 text-amber-500" />
              <span>Radar Tập Mới ({radarItems.length})</span>
            </Button>

            <Button
              type="button"
              variant="outline"
              onClick={() => void handleBulkRefreshBrokenThumbnails()}
              disabled={
                brokenThumbSeriesList.length === 0 ||
                Boolean(bulkThumbProgress) ||
                isRescanning
              }
              title="Tự động tải lại ảnh bìa mới nhất từ Facebook và lưu vĩnh viễn lên Supabase Storage cho mọi bộ đang dùng link tạm fbcdn.net hoặc thiếu ảnh"
              className="h-9 rounded-xl border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-elevated)] cursor-pointer"
            >
              <RefreshCw
                className={`mr-1.5 size-3.5 text-emerald-500 ${
                  bulkThumbProgress ? 'animate-spin' : ''
                }`}
              />
              <span>
                {bulkThumbProgress
                  ? `Đang khôi phục (${bulkThumbProgress.current}/${bulkThumbProgress.total})...`
                  : `Khôi phục ảnh bị lỗi (${brokenThumbSeriesList.length})`}
              </span>
            </Button>

            <Button
              type="button"
              variant="outline"
              onClick={() => void handleRescanMetadata()}
              disabled={isRescanning || facebookVideos.length === 0}
              title="Tự động lấy lại tiêu đề, ảnh bìa, tên Fanpage từ Facebook và gom các mục Mùa/Tập vào chung 1 bộ phim"
              className="h-9 rounded-xl border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-elevated)] cursor-pointer"
            >
              <RefreshCw
                className={`mr-1.5 size-3.5 text-[var(--accent-primary)] ${
                  isRescanning ? 'animate-spin' : ''
                }`}
              />
              <span>
                {isRescanning
                  ? 'Đang quét lại...'
                  : 'Quét lại thông tin & Gom nhóm'}
              </span>
            </Button>

            <Button
              type="button"
              onClick={() => void handleSaveAll()}
              disabled={isRescanning || effectiveDrafts.length === 0}
              className="h-9 rounded-xl bg-[var(--accent-primary)] px-4 text-xs font-semibold text-[var(--accent-foreground)] cursor-pointer"
            >
              <Save className="mr-1.5 size-3.5" />
              <span>Lưu thay đổi</span>
            </Button>

            <button
              type="button"
              onClick={onClose}
              aria-label="Đóng quản lý bộ phim FB"
              className="flex size-9 items-center justify-center rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)] cursor-pointer"
            >
              <X className="size-4" />
            </button>
          </div>
        </header>

        {/* Bảng Radar Tập Mới (xếp bộ lâu ngày chưa cập nhật nhất lên đầu) */}
        {showRadarPanel && radarItems.length > 0 && (
          <div className="border-b border-[var(--border-subtle)] bg-[var(--bg-canvas)]/80 px-5 py-3">
            <div className="mb-2 flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-xs font-semibold text-[var(--text-primary)]">
                <Radio className="size-3.5 text-amber-500" />
                <span>
                  Radar Tập Mới — Bộ lâu chưa cập nhật nhất xếp lên đầu
                </span>
              </div>
              <span className="text-[11px] text-[var(--text-secondary)]">
                Tô cam khi quá 48 giờ chưa kiểm tra
              </span>
            </div>

            <div className="flex max-h-48 flex-col gap-1.5 overflow-y-auto pr-1">
              {radarItems.map((item) => (
                <div
                  key={item.seriesKey}
                  className={`flex flex-wrap items-center justify-between gap-2 rounded-xl border px-3 py-2 text-xs ${
                    item.isStale48h
                      ? 'border-amber-500/45 bg-amber-500/10'
                      : 'border-[var(--border-subtle)] bg-[var(--bg-surface)]'
                  }`}
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      {item.isFollowed && (
                        <Star className="size-3.5 shrink-0 fill-amber-400 text-amber-400" />
                      )}
                      <button
                        type="button"
                        onClick={() => {
                          setSelectedSeries(item.seriesTitle);
                          setShowRadarPanel(false);
                        }}
                        className="truncate font-semibold text-[var(--text-primary)] hover:text-[var(--accent-primary)] cursor-pointer"
                      >
                        {item.seriesTitle}
                      </button>
                      <span className="rounded bg-[var(--bg-elevated)] px-1.5 py-0.5 text-[10px] font-medium tabular-nums text-[var(--text-secondary)]">
                        {item.rangeBadge} ({item.totalEpisodes} tập)
                      </span>
                      <span
                        className={`inline-flex items-center gap-1 text-[11px] font-medium ${
                          item.isStale48h
                            ? 'text-amber-600 dark:text-amber-300'
                            : 'text-[var(--text-secondary)]'
                        }`}
                      >
                        <Clock className="size-3" />
                        <span>
                          Cập nhật {formatRelativeTimeVi(item.latestPublishedAt)}
                        </span>
                      </span>
                    </div>

                    {item.missingNumbers.length > 0 && (
                      <div className="mt-1 flex items-center gap-1 text-[11px] font-medium text-amber-600 dark:text-amber-300">
                        <AlertTriangle className="size-3 shrink-0" />
                        <span>
                          Khuyết {item.unitLabel}{' '}
                          {item.missingNumbers.slice(0, 8).join(', ')}
                          {item.missingNumbers.length > 8 ? '...' : ''}
                        </span>
                      </div>
                    )}
                  </div>

                  {item.hubUrl ? (
                    <a
                      href={item.hubUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex h-7 shrink-0 items-center gap-1 rounded-lg bg-blue-600 px-2.5 text-[11px] font-semibold text-white transition-colors hover:bg-blue-500"
                    >
                      <ArrowUpRight className="size-3.5" />
                      <span>Mở Fanpage check tập mới</span>
                    </a>
                  ) : (
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedSeries(item.seriesTitle);
                        setShowRadarPanel(false);
                      }}
                      className="inline-flex h-7 shrink-0 items-center gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 text-[11px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
                    >
                      <span>Gắn link Fanpage</span>
                    </button>
                  )}
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Thân 2 cột: Trái (Danh sách Bộ phim FB) | Phải (Cấu hình Bộ & Danh sách Tập) */}
        <div className="grid min-h-0 flex-1 grid-cols-1 overflow-y-auto md:grid-cols-12 md:overflow-hidden">
          {/* CỘT TRÁI: Danh sách Bộ phim FB */}
          <aside className="flex max-h-[28vh] min-h-0 flex-col border-b border-[var(--border-subtle)] bg-[var(--bg-canvas)]/40 p-3 md:col-span-4 md:max-h-none md:border-b-0 md:border-r md:p-3.5">
            <div className="mb-2.5 flex flex-wrap items-center justify-between gap-1.5">
              <span className="text-xs font-semibold text-[var(--text-primary)]">
                Danh sách bộ ({seriesNames.length})
              </span>
              <div className="flex items-center gap-1">
                {seriesNames.length >= 2 && activeSeriesName && (
                  <button
                    type="button"
                    onClick={() => {
                      setIsCreatingNew(false);
                      setIsMergingSeries((prev) => !prev);
                    }}
                    title={`Gộp bộ "${activeSeriesName}" vào một bộ phim khác`}
                    className="inline-flex h-7 items-center gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 text-xs font-medium text-[var(--text-primary)] hover:border-[var(--accent-primary)] hover:text-[var(--accent-primary)] cursor-pointer"
                  >
                    <GitMerge className="size-3.5" />
                    <span>Gộp bộ</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => {
                    setIsMergingSeries(false);
                    setIsCreatingNew((prev) => !prev);
                  }}
                  className="inline-flex h-7 items-center gap-1 rounded-lg border border-dashed border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 text-xs font-medium text-[var(--text-primary)] hover:border-[var(--accent-primary)] hover:text-[var(--accent-primary)] cursor-pointer"
                >
                  <FolderPlus className="size-3.5" />
                  <span>Tạo bộ</span>
                </button>
              </div>
            </div>

            {isMergingSeries && seriesNames.length >= 2 && (
              <div className="mb-3 flex flex-col gap-2 rounded-xl border border-[var(--accent-primary)]/40 bg-[var(--bg-surface)] p-2.5">
                <p className="text-[11px] font-medium text-[var(--text-primary)]">
                  Gộp <strong>{activeSeriesName}</strong> vào bộ:
                </p>
                <select
                  value={mergeTargetSeries}
                  onChange={(e) => setMergeTargetSeries(e.target.value)}
                  className="h-8 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 text-xs text-[var(--text-primary)] outline-none"
                >
                  <option value="">-- Chọn bộ phim đích --</option>
                  {seriesNames
                    .filter((n) => n !== activeSeriesName)
                    .map((n) => (
                      <option key={n} value={n}>
                        {n}
                      </option>
                    ))}
                </select>
                <div className="flex justify-end gap-1.5">
                  <button
                    type="button"
                    onClick={() => {
                      setIsMergingSeries(false);
                      setMergeTargetSeries('');
                    }}
                    className="h-7 rounded-lg px-2 text-xs text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
                  >
                    Hủy
                  </button>
                  <Button
                    type="button"
                    disabled={!mergeTargetSeries}
                    onClick={() =>
                      handleMergeActiveSeriesInto(mergeTargetSeries)
                    }
                    className="h-7 rounded-lg bg-[var(--accent-primary)] px-2.5 text-xs font-medium text-[var(--accent-foreground)] cursor-pointer"
                  >
                    Gộp ngay
                  </Button>
                </div>
              </div>
            )}

            {isCreatingNew && (
              <form
                onSubmit={handleCreateNewSeries}
                className="mb-3 flex flex-col gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2.5"
              >
                <Input
                  value={newSeriesName}
                  onChange={(e) => setNewSeriesName(e.target.value)}
                  placeholder="Tên bộ phim mới..."
                  autoFocus
                  className="h-8 rounded-lg border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-xs"
                />
                <select
                  value={newSeriesCategory}
                  onChange={(e) => setNewSeriesCategory(e.target.value)}
                  className="h-8 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 text-xs text-[var(--text-primary)] outline-none"
                >
                  <option value="">Chọn thể loại (tùy chọn)</option>
                  {userCategories.map((c) => (
                    <option key={c.id || c.name} value={c.name}>
                      {c.name}
                    </option>
                  ))}
                </select>
                <Input
                  value={newSeriesThumb}
                  onChange={(e) => setNewSeriesThumb(e.target.value)}
                  placeholder="URL ảnh bìa (tùy chọn)..."
                  className="h-8 rounded-lg border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-xs"
                />
                <div className="flex justify-end gap-1.5">
                  <button
                    type="button"
                    onClick={() => setIsCreatingNew(false)}
                    className="h-7 rounded-lg px-2 text-xs text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
                  >
                    Hủy
                  </button>
                  <Button
                    type="submit"
                    disabled={!newSeriesName.trim()}
                    className="h-7 rounded-lg bg-[var(--accent-primary)] px-2.5 text-xs font-medium text-[var(--accent-foreground)] cursor-pointer"
                  >
                    <Plus className="mr-1 size-3" />
                    <span>Tạo</span>
                  </Button>
                </div>
              </form>
            )}

            <div className="flex flex-1 flex-col gap-1.5 overflow-y-auto pr-0.5">
              {seriesNames.length === 0 ? (
                <p className="py-8 text-center text-xs text-[var(--text-secondary)]">
                  Chưa có video Facebook nào. Hãy bấm &ldquo;+ Nhập Link FB&rdquo; trước.
                </p>
              ) : (
                seriesNames.map((name) => {
                  const count = effectiveDrafts.filter(
                    (d) =>
                      !d.deleted &&
                      (d.seriesName || UNGROUPED_SERIES_KEY) === name,
                  ).length;
                  const isMerged = effectiveDrafts.some(
                    (d) =>
                      !d.deleted &&
                      (d.seriesName || UNGROUPED_SERIES_KEY) === name &&
                      d.mergeWithYoutube,
                  );
                  const active = name === activeSeriesName;

                  return (
                    <button
                      key={name}
                      type="button"
                      onClick={() => setSelectedSeries(name)}
                      className={`flex items-center justify-between gap-2 rounded-xl border px-3 py-2.5 text-left transition-colors cursor-pointer ${
                        active
                          ? 'border-[var(--accent-primary)] bg-[var(--accent-soft)] text-[var(--text-primary)]'
                          : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)]'
                      }`}
                    >
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-xs font-semibold text-[var(--text-primary)]">
                          {name}
                        </p>
                        <div className="mt-0.5 flex items-center gap-1.5 text-[11px] text-[var(--text-secondary)]">
                          <span>{count} tập</span>
                          {isMerged && (
                            <span className="inline-flex items-center gap-0.5 rounded bg-emerald-500/15 px-1.5 py-0.2 text-[10px] font-medium text-emerald-500">
                              <Link2 className="size-2.5" />
                              Nối YT
                            </span>
                          )}
                        </div>
                      </div>
                    </button>
                  );
                })
              )}
            </div>
          </aside>

          {/* CỘT PHẢI: Chỉnh sửa thông tin Bộ & Phân tập */}
          <div className="flex min-h-0 flex-1 flex-col p-4 md:col-span-8">
            {!activeSeriesName ? (
              <div className="flex flex-1 flex-col items-center justify-center text-center">
                <Tv2 className="size-8 text-[var(--text-secondary)]" />
                <p className="mt-2 text-sm font-medium text-[var(--text-primary)]">
                  Chọn một bộ phim bên trái để phân tập
                </p>
              </div>
            ) : (
              <>
                {/* Khối thông tin Bộ phim */}
                <div className="mb-3.5 grid grid-cols-1 gap-2.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3 sm:grid-cols-12">
                  <div className="sm:col-span-6">
                    <label className="mb-1 block text-[11px] font-medium text-[var(--text-secondary)]">
                      Tên bộ phim
                    </label>
                    <Input
                      key={activeSeriesName}
                      defaultValue={
                        activeSeriesName === UNGROUPED_SERIES_KEY
                          ? ''
                          : activeSeriesName
                      }
                      placeholder="Nhập tên bộ phim..."
                      onBlur={(e) => handleRenameActiveSeries(e.target.value)}
                      className="h-8 rounded-lg border-[var(--border-subtle)] bg-[var(--bg-surface)] text-xs text-[var(--text-primary)]"
                    />
                  </div>

                  <div className="sm:col-span-3">
                    <label className="mb-1 block text-[11px] font-medium text-[var(--text-secondary)]">
                      Thể loại
                    </label>
                    <select
                      value={activeCategory}
                      onChange={(e) =>
                        handleSeriesCategoryChange(e.target.value)
                      }
                      className="h-8 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 text-xs text-[var(--text-primary)] outline-none"
                    >
                      <option value="">Chưa phân loại</option>
                      {userCategories.map((c) => (
                        <option key={c.id || c.name} value={c.name}>
                          {c.name}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="sm:col-span-3">
                    <label className="mb-1 block text-[11px] font-medium text-[var(--text-secondary)]">
                      Tên người đăng / Kênh
                    </label>
                    <Input
                      value={activeChannelTitle}
                      onChange={(e) =>
                        handleSeriesChannelTitleChange(e.target.value)
                      }
                      placeholder="VD: Mễ Lạc Review..."
                      className="h-8 rounded-lg border-[var(--border-subtle)] bg-[var(--bg-surface)] text-xs text-[var(--text-primary)]"
                    />
                  </div>

                  <div
                    className="sm:col-span-6"
                    onPaste={handleThumbnailPaste}
                  >
                    <label className="mb-1 flex items-center justify-between gap-1 text-[11px] font-medium text-[var(--text-secondary)]">
                      <span className="inline-flex items-center gap-1">
                        <ImageIcon className="size-3" />
                        <span>URL ảnh bìa (hỗ trợ Ctrl+V dán ảnh)</span>
                      </span>
                    </label>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Input
                        value={activeThumbnail}
                        onChange={(e) =>
                          handleSeriesThumbnailChange(e.target.value)
                        }
                        placeholder="https://... hoặc bấm Ctrl+V dán ảnh"
                        className="h-8 min-w-[140px] flex-1 rounded-lg border-[var(--border-subtle)] bg-[var(--bg-surface)] text-xs text-[var(--text-primary)]"
                      />
                      <button
                        type="button"
                        disabled={
                          isRefreshingThumb ||
                          isUploadingThumb ||
                          activeSeriesName === UNGROUPED_SERIES_KEY
                        }
                        onClick={() => void handleRefreshActiveThumbnail()}
                        title="Lấy lại ảnh bìa mới nhất từ Facebook và lưu vĩnh viễn lên Supabase Storage"
                        className="inline-flex h-8 shrink-0 items-center gap-1 rounded-lg border border-blue-500/40 bg-blue-500/10 px-2 text-[11px] font-semibold text-blue-500 transition-colors hover:bg-blue-500/20 disabled:opacity-50 dark:text-blue-300 cursor-pointer"
                      >
                        <RefreshCw
                          className={`size-3 ${isRefreshingThumb ? 'animate-spin' : ''}`}
                        />
                        <span>Lấy lại từ FB</span>
                      </button>
                      <input
                        ref={thumbFileInputRef}
                        type="file"
                        accept="image/jpeg,image/png,image/webp"
                        className="hidden"
                        onChange={(e) => {
                          const f = e.target.files?.[0];
                          if (f) void handleUploadThumbnailFile(f);
                        }}
                      />
                      <button
                        type="button"
                        disabled={
                          isUploadingThumb ||
                          isRefreshingThumb ||
                          activeSeriesName === UNGROUPED_SERIES_KEY
                        }
                        onClick={() => thumbFileInputRef.current?.click()}
                        title="Tải ảnh bìa từ máy (.jpg, .png, .webp) lên Supabase Storage"
                        className="inline-flex h-8 shrink-0 items-center gap-1 rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-2 text-[11px] font-semibold text-emerald-600 transition-colors hover:bg-emerald-500/20 disabled:opacity-50 dark:text-emerald-300 cursor-pointer"
                      >
                        {isUploadingThumb ? (
                          <Loader2 className="size-3 animate-spin" />
                        ) : (
                          <Upload className="size-3" />
                        )}
                        <span>Tải ảnh lên</span>
                      </button>
                    </div>
                  </div>

                  <div className="sm:col-span-6">
                    <label className="mb-1 flex items-center gap-1 text-[11px] font-medium text-[var(--text-secondary)]">
                      <Link2 className="size-3" />
                      <span>Link Fanpage / Bài tổng hợp (Radar tập mới)</span>
                    </label>
                    <Input
                      value={activeSourceHubUrl}
                      onChange={(e) =>
                        handleSeriesSourceHubUrlChange(e.target.value)
                      }
                      placeholder="https://www.facebook.com/fanpage/reels..."
                      className="h-8 rounded-lg border-[var(--border-subtle)] bg-[var(--bg-surface)] text-xs text-[var(--text-primary)]"
                    />
                  </div>

                  {/* Công tắc Nối tập vào bộ YouTube trùng tên + Nút Tự đánh số 1 -> N */}
                  <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-subtle)] pt-2.5 sm:col-span-12">
                    <label className="flex items-center gap-2 text-xs font-medium text-[var(--text-primary)] cursor-pointer">
                      <Switch
                        checked={activeMergeWithYoutube}
                        onCheckedChange={handleSeriesMergeToggle}
                        aria-label="Nối tập vào bộ YouTube trùng tên"
                      />
                      <span>Nối tập vào bộ YouTube trùng tên</span>
                    </label>

                    <div className="flex flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        disabled={activeSeriesVideos.length === 0 || isRescanning}
                        onClick={handleAutoNumberEpisodes}
                        className="inline-flex h-7 items-center gap-1.5 rounded-lg border border-[var(--accent-primary)]/45 bg-[var(--accent-soft)] px-2.5 text-xs font-semibold text-[var(--accent-primary)] hover:opacity-90 disabled:opacity-50 cursor-pointer"
                      >
                        <ListOrdered className="size-3.5" />
                        <span>Tự đánh số 1 → N</span>
                      </button>

                      <button
                        type="button"
                        disabled={isRescanning}
                        onClick={handleDeleteActiveSeries}
                        title={`Xóa vĩnh viễn toàn bộ ${activeSeriesVideos.length} tập trong bộ "${activeSeriesName}"`}
                        className="inline-flex h-7 items-center gap-1 rounded-lg border border-rose-500/40 bg-rose-500/10 px-2.5 text-xs font-semibold text-rose-500 dark:text-rose-400 hover:bg-rose-500/20 disabled:opacity-50 cursor-pointer"
                      >
                        <Trash2 className="size-3.5" />
                        <span>Xóa cả bộ</span>
                      </button>
                    </div>
                  </div>
                </div>

                {/* Danh sách tập trong bộ */}
                <div className="flex flex-1 flex-col gap-2 overflow-y-auto pr-0.5">
                  {activeSeriesVideos.length === 0 ? (
                    <div className="flex flex-1 flex-col items-center justify-center rounded-xl border border-dashed border-[var(--border-subtle)] bg-[var(--bg-canvas)]/50 p-6 text-center">
                      <p className="text-xs text-[var(--text-secondary)]">
                        Bộ phim này chưa có tập nào. Hãy chọn video ở bộ khác và
                        dùng dropdown &ldquo;Chuyển sang bộ khác...&rdquo; để gom vào đây.
                      </p>
                    </div>
                  ) : (
                    activeSeriesVideos.map((ep, idx) => (
                      <div
                        key={ep.videoId}
                        className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2"
                      >
                        {/* Ô text Nhãn hiển thị nguyên bản (Mùa 1 - 4, Tập 1 - 25...) + ô số STT sắp xếp */}
                        <div className="flex items-center gap-1.5">
                          <input
                            type="text"
                            value={ep.episodeLabel}
                            onChange={(e) =>
                              handleEpisodeLabelChange(
                                ep.videoId,
                                e.target.value,
                              )
                            }
                            placeholder={`Mùa ${idx + 1} / Tập ${idx + 1}`}
                            aria-label={`Nhãn hiển thị của ${ep.title}`}
                            title="Nhãn hiển thị nguyên bản (vd: Mùa 1 - 4, Mùa 5 - 8, Tập 1 - 25)"
                            className="h-7 w-28 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 text-xs font-semibold text-[var(--text-primary)] outline-none focus:border-[var(--accent-primary)]"
                          />
                          <input
                            type="number"
                            min={1}
                            value={ep.episodeNumber ?? ''}
                            onChange={(e) =>
                              handleEpisodeNumberChange(
                                ep.videoId,
                                e.target.value,
                              )
                            }
                            placeholder={`${idx + 1}`}
                            aria-label={`Số thứ tự sắp xếp của ${ep.title}`}
                            title="Số thứ tự để sắp xếp tăng dần"
                            className="h-7 w-12 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1.5 text-center text-xs tabular-nums text-[var(--text-secondary)] outline-none focus:border-[var(--accent-primary)] focus:text-[var(--text-primary)]"
                          />
                        </div>

                        {/* Tiêu đề tập */}
                        <p
                          title={ep.title}
                          className="min-w-[140px] flex-1 truncate text-xs font-medium text-[var(--text-primary)]"
                        >
                          {ep.title}
                        </p>

                        {/* Chuyển sang bộ khác + Mũi tên Lên/Xuống + Xóa */}
                        <div className="flex items-center gap-1">
                          <select
                            value={ep.seriesName}
                            onChange={(e) =>
                              handleMoveVideoToSeries(
                                ep.videoId,
                                e.target.value,
                              )
                            }
                            aria-label="Chuyển sang bộ khác"
                            className="h-7 max-w-[140px] truncate rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 text-[11px] text-[var(--text-secondary)] outline-none"
                          >
                            {seriesNames.map((sName) => (
                              <option key={sName} value={sName}>
                                {sName}
                              </option>
                            ))}
                          </select>

                          <button
                            type="button"
                            disabled={idx === 0}
                            onClick={() => handleMoveEpisode(ep.videoId, 'up')}
                            title="Di chuyển lên"
                            aria-label="Di chuyển tập lên"
                            className="flex size-7 items-center justify-center rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] disabled:opacity-35 cursor-pointer"
                          >
                            <ArrowUp className="size-3.5" />
                          </button>
                          <button
                            type="button"
                            disabled={idx === activeSeriesVideos.length - 1}
                            onClick={() =>
                              handleMoveEpisode(ep.videoId, 'down')
                            }
                            title="Di chuyển xuống"
                            aria-label="Di chuyển tập xuống"
                            className="flex size-7 items-center justify-center rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] disabled:opacity-35 cursor-pointer"
                          >
                            <ArrowDown className="size-3.5" />
                          </button>

                          <button
                            type="button"
                            onClick={() => handleDeleteVideo(ep.videoId)}
                            title="Xóa tập này khỏi Kho Phim FB"
                            aria-label="Xóa tập"
                            className="flex size-7 items-center justify-center rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:border-rose-500/40 hover:bg-rose-500/15 hover:text-rose-400 cursor-pointer"
                          >
                            <Trash2 className="size-3.5" />
                          </button>
                        </div>
                      </div>
                    ))
                  )}
                </div>
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
