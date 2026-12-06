'use client';

import React, { useEffect, useRef, useState, useTransition } from 'react';
import {
  Search,
  X,
  RefreshCw,
  Sparkles,
  ArrowUpDown,
  SlidersHorizontal,
  ChevronDown,
  Flame,
  FolderKanban,
  ListOrdered,
  Loader2,
  Check,
} from 'lucide-react';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import {
  CINEMA_FORMAT_STYLES,
  getCategoryBadgeStyle,
  type CinemaFormatFilter,
  type GenreFilter,
  type SortOption,
  type TheatricalCategoryFilter,
  type UserCategoryItem,
  type VideoTypeFilter,
  type WorkspaceViewMode,
} from '@/types/workspace';

interface CommandHubProps {
  viewMode: WorkspaceViewMode;
  searchQuery: string;
  onChangeSearch: (value: string) => void;
  videoType: VideoTypeFilter;
  onChangeVideoType: (value: VideoTypeFilter) => void;
  showTrailers: boolean;
  onToggleTrailers: (checked: boolean) => void;
  genreFilter: GenreFilter;
  onChangeGenreFilter: (genre: GenreFilter) => void;
  availableCategories?: UserCategoryItem[];
  selectedChannelCount?: number;
  queueCount?: number;
  onOpenVault?: () => void;
  onOpenQueue?: () => void;
  onOpenFacebookImport?: () => void;
  onOpenFacebookOrganizer?: () => void;
  cinemaFormatFilter?: CinemaFormatFilter;
  onChangeCinemaFormatFilter?: (fmt: CinemaFormatFilter) => void;
  theatricalCategory?: TheatricalCategoryFilter;
  onChangeTheatricalCategory?: (cat: TheatricalCategoryFilter) => void;
  totalTheatricalCount?: number;
  sortBy?: SortOption;
  onChangeSortBy?: (sort: SortOption) => void;
  onlyUnwatched?: boolean;
  onToggleOnlyUnwatched?: (checked: boolean) => void;
  totalMatchingVideos: number;
  exploreKeywords?: string[];
  isLoadingExplore?: boolean;
  onRefreshExplore?: () => void;
  isDeltaSyncing?: boolean;
  onTriggerDeltaSync?: () => void;
}

const CINEMA_FORMAT_PILLS: Array<{ value: CinemaFormatFilter; label: string }> =
  [
    { value: 'all', label: 'Tất cả' },
    { value: 'Anime / Hoạt hình', label: 'Anime / Hoạt hình' },
    { value: 'Phim Người Đóng', label: 'Phim Người Đóng' },
  ];

const THEATRICAL_CATEGORY_PILLS: Array<{
  value: TheatricalCategoryFilter;
  label: string;
}> = [
  { value: 'all', label: 'Tất cả thể loại' },
  { value: 'Hành động', label: 'Hành động' },
  { value: 'Phiêu lưu', label: 'Phiêu lưu' },
  { value: 'Giả tưởng', label: 'Giả tưởng' },
  { value: 'Tình cảm', label: 'Tình cảm' },
  { value: 'Viễn tưởng', label: 'Viễn tưởng' },
  { value: 'Hài hước', label: 'Hài hước' },
  { value: 'Tâm lý', label: 'Tâm lý' },
];

const DROPDOWN_SORT_OPTIONS: Array<{ value: SortOption; label: string }> = [
  { value: 'newest', label: 'Mới nhất' },
  { value: 'most_viewed', label: 'Xem nhiều nhất' },
  { value: 'longest', label: 'Dài nhất' },
  { value: 'title_asc', label: 'Tên A–Z' },
];

const VIDEO_TYPE_OPTIONS: Array<{ value: VideoTypeFilter; label: string }> = [
  { value: 'all', label: 'Tất cả' },
  { value: 'episode', label: 'Phim Bộ' },
  { value: 'full_movie', label: 'Phim Full' },
];

export function CommandHub({
  viewMode,
  searchQuery,
  onChangeSearch,
  videoType,
  onChangeVideoType,
  showTrailers,
  onToggleTrailers,
  genreFilter,
  onChangeGenreFilter,
  availableCategories = [],
  selectedChannelCount = 0,
  queueCount = 0,
  onOpenVault,
  onOpenQueue,
  onOpenFacebookImport,
  onOpenFacebookOrganizer,
  cinemaFormatFilter = 'all',
  onChangeCinemaFormatFilter,
  theatricalCategory = 'all',
  onChangeTheatricalCategory,
  totalTheatricalCount,
  sortBy = 'newest',
  onChangeSortBy,
  onlyUnwatched = false,
  onToggleOnlyUnwatched,
  totalMatchingVideos,
  exploreKeywords = [],
  isLoadingExplore = false,
  onRefreshExplore,
  isDeltaSyncing = false,
  onTriggerDeltaSync,
}: CommandHubProps) {
  const searchRef = useRef<HTMLInputElement>(null);
  const sortMenuRef = useRef<HTMLDivElement>(null);
  const filterMenuRef = useRef<HTMLDivElement>(null);
  const [sortOpen, setSortOpen] = useState(false);
  const [filterOpen, setFilterOpen] = useState(false);
  const [isFilterPending, startFilterTransition] = useTransition();

  useEffect(() => {
    function handleKeyDown(e: KeyboardEvent) {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        searchRef.current?.focus();
      }
      if (e.key === 'Escape') {
        setSortOpen(false);
        setFilterOpen(false);
      }
    }
    function handleOutsideClick(e: MouseEvent) {
      if (
        sortMenuRef.current &&
        !sortMenuRef.current.contains(e.target as Node)
      ) {
        setSortOpen(false);
      }
      if (
        filterMenuRef.current &&
        !filterMenuRef.current.contains(e.target as Node)
      ) {
        setFilterOpen(false);
      }
    }
    window.addEventListener('keydown', handleKeyDown);
    document.addEventListener('mousedown', handleOutsideClick);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      document.removeEventListener('mousedown', handleOutsideClick);
    };
  }, []);

  const isExplore = viewMode === 'explore';
  const isTheatrical = viewMode === 'theatrical';
  const isFacebookSpace = viewMode === 'facebook';
  const isEmptyNewUserSubscribed =
    viewMode === 'cinema' && selectedChannelCount === 0;

  const activeSortLabel =
    DROPDOWN_SORT_OPTIONS.find((o) => o.value === sortBy)?.label ?? 'Mới nhất';

  const activeFilterCount =
    (isTheatrical
      ? (theatricalCategory !== 'all' ? 1 : 0) + (onlyUnwatched ? 1 : 0)
      : (videoType !== 'all' ? 1 : 0) +
        (onlyUnwatched ? 1 : 0) +
        (showTrailers ? 1 : 0));

  return (
    <section
      aria-label="Command Hub — Thanh tìm kiếm và lọc nhanh"
      className="flex flex-col gap-3 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3 sm:px-4 sm:py-3.5"
    >
      {/* Hàng 1: Ô tìm kiếm rộng rãi trung tâm + Cụm thao tác nhanh gọn ở góc phải */}
      <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between sm:gap-2.5">
        <div className="relative w-full min-w-0 sm:min-w-[220px] sm:flex-1 sm:max-w-2xl">
          <Search className="pointer-events-none absolute left-3.5 top-1/2 size-4 -translate-y-1/2 text-[var(--text-secondary)]" />
          <Input
            ref={searchRef}
            type="search"
            value={searchQuery}
            onChange={(e) => onChangeSearch(e.target.value)}
            placeholder={
              isTheatrical
                ? 'Tìm phim chiếu rạp, tên phim, kênh...'
                : isFacebookSpace
                  ? 'Tìm bộ phim hoặc tập trong Kho Phim FB...'
                  : isExplore
                    ? 'Tìm trong video đề xuất...'
                    : 'Tìm nhanh tên phim, tập hoặc kênh đăng ký...'
            }
            aria-label="Tìm kiếm nhanh phim hoặc kênh"
            className="h-10 w-full rounded-xl border-[var(--border-subtle)] bg-[var(--bg-canvas)] pl-10 pr-10 text-base text-[var(--text-primary)] placeholder:text-[var(--text-secondary)] sm:pr-16 sm:text-sm"
          />
          {searchQuery ? (
            <button
              type="button"
              onClick={() => onChangeSearch('')}
              aria-label="Xóa từ khóa tìm kiếm"
              className="absolute right-2.5 top-1/2 flex size-7 -translate-y-1/2 items-center justify-center rounded-md text-[var(--text-secondary)] hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)] cursor-pointer sm:size-6"
            >
              <X className="size-3.5" />
            </button>
          ) : (
            <kbd className="pointer-events-none absolute right-3 top-1/2 hidden -translate-y-1/2 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-1.5 py-0.5 font-mono text-[11px] text-[var(--text-secondary)] sm:inline-block">
              Ctrl + K
            </kbd>
          )}
        </div>

        {/* Cụm thao tác nhanh góc phải (trượt ngang mượt 1 hàng trên mobile) */}
        <div className="scrollbar-clean flex items-center gap-2 overflow-x-auto sm:overflow-visible">
          {isFacebookSpace ? (
            <>
              {onOpenFacebookImport && (
                <button
                  type="button"
                  onClick={onOpenFacebookImport}
                  title="Dán hàng loạt link Facebook hoặc cài Bookmarklet 1-Click"
                  className="inline-flex h-10 items-center gap-1.5 rounded-xl bg-[var(--accent-primary)] px-3.5 text-xs font-semibold text-[var(--accent-foreground)] transition-opacity hover:opacity-90 cursor-pointer"
                >
                  <span>+ Nhập Link FB</span>
                </button>
              )}
              {onOpenFacebookOrganizer && (
                <button
                  type="button"
                  onClick={onOpenFacebookOrganizer}
                  title="Tạo bộ phim, đánh số tập, đổi thứ tự tập và nối sang YouTube"
                  className="inline-flex h-10 items-center gap-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 text-xs font-medium text-[var(--text-primary)] transition-colors hover:border-[var(--accent-primary)]/50 hover:bg-[var(--bg-elevated)] cursor-pointer"
                >
                  <SlidersHorizontal className="size-3.5 text-[var(--accent-primary)]" />
                  <span>Quản lý Bộ &amp; Tập</span>
                </button>
              )}
            </>
          ) : (
            <>
              {onOpenVault && (
                <button
                  type="button"
                  onClick={onOpenVault}
                  title="Mở Kho Kênh Đăng Ký"
                  className="inline-flex h-10 items-center gap-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 text-xs font-medium text-[var(--text-primary)] transition-colors hover:border-[var(--accent-primary)]/50 hover:bg-[var(--bg-elevated)] cursor-pointer"
                >
                  <FolderKanban className="size-3.5 text-[var(--accent-primary)]" />
                  <span className="hidden sm:inline">Kho Kênh</span>
                  {selectedChannelCount > 0 && (
                    <span className="rounded-md bg-[var(--bg-elevated)] px-1.5 py-0.5 text-[11px] font-semibold tabular-nums text-[var(--text-secondary)]">
                      {selectedChannelCount}
                    </span>
                  )}
                </button>
              )}

              {onOpenQueue && (
                <button
                  type="button"
                  onClick={onOpenQueue}
                  title={
                    queueCount > 0
                      ? `Mở Hàng đợi phát (${queueCount} video)`
                      : 'Hàng đợi phát đang trống'
                  }
                  className={`inline-flex h-10 items-center gap-1.5 rounded-xl border px-3 text-xs font-medium transition-colors cursor-pointer ${
                    queueCount > 0
                      ? 'border-[var(--accent-primary)]/50 bg-[var(--accent-soft)] text-[var(--accent-primary)] hover:opacity-90'
                      : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  <ListOrdered className="size-3.5" />
                  <span className="hidden sm:inline">Hàng đợi</span>
                  {queueCount > 0 && (
                    <span className="rounded-md bg-[var(--accent-primary)] px-1.5 py-0.5 text-[11px] font-semibold tabular-nums text-[var(--accent-foreground)]">
                      {queueCount}
                    </span>
                  )}
                </button>
              )}

              {isExplore ? (
                <button
                  type="button"
                  disabled={isLoadingExplore}
                  onClick={onRefreshExplore}
                  title="Làm mới gợi ý khám phá"
                  className="inline-flex h-10 items-center gap-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 text-xs font-medium text-[var(--text-primary)] transition-colors hover:border-[var(--accent-primary)]/50 hover:bg-[var(--bg-elevated)] disabled:opacity-60 cursor-pointer"
                >
                  <RefreshCw
                    className={`size-3.5 text-[var(--accent-primary)] ${
                      isLoadingExplore ? 'animate-spin' : ''
                    }`}
                  />
                  <span>{isLoadingExplore ? 'Đang tìm...' : 'Làm mới'}</span>
                </button>
              ) : (
                onTriggerDeltaSync && (
                  <button
                    type="button"
                    disabled={isDeltaSyncing}
                    onClick={onTriggerDeltaSync}
                    title={
                      isTheatrical
                        ? 'Quét & xác minh thêm Phim Chiếu Rạp mới từ YouTube'
                        : 'Đồng bộ nhanh video mới từ các kênh đang bật'
                    }
                    className="inline-flex h-10 items-center gap-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 text-xs font-medium text-[var(--text-primary)] transition-colors hover:border-[var(--accent-primary)]/50 hover:bg-[var(--bg-elevated)] disabled:opacity-60 cursor-pointer"
                  >
                    <RefreshCw
                      className={`size-3.5 text-[var(--accent-primary)] ${
                        isDeltaSyncing ? 'animate-spin' : ''
                      }`}
                    />
                    <span>{isDeltaSyncing ? 'Đang sync...' : 'Sync'}</span>
                  </button>
                )
              )}
            </>
          )}
        </div>
      </div>

      {/* Hàng 2: 1 thanh công cụ lọc duy nhất (ẩn hoàn toàn khi user mới có Kho Kênh = 0 ở tab Đã đăng ký) */}
      {!isEmptyNewUserSubscribed && (
        <div className="flex flex-col gap-2 border-t border-[var(--border-subtle)] pt-2.5 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between sm:gap-2.5 sm:pt-3">
          {/* BÊN TRÁI: Thể loại động của user + nút nổi bật 🔥 Phim Hot (trượt ngang 1 dòng gọn trên mobile) */}
          {isExplore ? (
            <div className="scrollbar-clean flex flex-nowrap items-center gap-1.5 overflow-x-auto sm:flex-wrap sm:gap-2 sm:overflow-visible">
              <span className="inline-flex shrink-0 items-center gap-1 text-xs font-medium text-[var(--ai-accent)]">
                <Sparkles className="size-3.5" />
                <span>Từ khóa hợp gu:</span>
              </span>
              {exploreKeywords.length > 0 ? (
                exploreKeywords.map((kw) => (
                  <span
                    key={kw}
                    className="shrink-0 whitespace-nowrap rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 py-1 text-xs text-[var(--text-primary)]"
                  >
                    {kw}
                  </span>
                ))
              ) : (
                <span className="shrink-0 text-xs text-[var(--text-secondary)]">
                  Đang học từ lịch sử xem &amp; Like YouTube...
                </span>
              )}
            </div>
          ) : isTheatrical ? (
            <div
              role="group"
              aria-label="Lọc định dạng Phim Chiếu Rạp"
              className="scrollbar-clean flex flex-nowrap items-center gap-1.5 overflow-x-auto sm:flex-wrap sm:overflow-visible"
            >
              {CINEMA_FORMAT_PILLS.map((pill) => {
                const active = cinemaFormatFilter === pill.value;
                const style =
                  pill.value !== 'all' ? CINEMA_FORMAT_STYLES[pill.value] : null;
                return (
                  <button
                    key={pill.value}
                    type="button"
                    aria-pressed={active}
                    onClick={() =>
                      startFilterTransition(() =>
                        onChangeCinemaFormatFilter?.(pill.value),
                      )
                    }
                    className={`inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border px-3 text-xs font-medium transition-colors cursor-pointer ${
                      active
                        ? style
                          ? `${style.badgeClass} ring-1 ring-current`
                          : 'border-[var(--accent-primary)] bg-[var(--accent-primary)] text-[var(--accent-foreground)]'
                        : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)]'
                    }`}
                  >
                    <span>{pill.label}</span>
                  </button>
                );
              })}

              {onChangeSortBy && (
                <button
                  type="button"
                  aria-pressed={sortBy === 'hot'}
                  onClick={() =>
                    startFilterTransition(() =>
                      onChangeSortBy(sortBy === 'hot' ? 'newest' : 'hot'),
                    )
                  }
                  className={`inline-flex h-8 shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border px-3 text-xs font-semibold transition-colors cursor-pointer ${
                    sortBy === 'hot'
                      ? 'border-orange-500/60 bg-orange-500/15 text-orange-500 dark:text-orange-300 ring-1 ring-orange-500/40'
                      : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:border-orange-500/40 hover:text-orange-400'
                  }`}
                >
                  <Flame className="size-3.5 shrink-0" />
                  <span>Phim Hot</span>
                </button>
              )}
            </div>
          ) : (
            <div
              role="group"
              aria-label="Lọc theo thể loại"
              className="scrollbar-clean flex flex-nowrap items-center gap-1.5 overflow-x-auto sm:flex-wrap sm:overflow-visible"
            >
              <button
                type="button"
                aria-pressed={genreFilter === 'all'}
                onClick={() =>
                  startFilterTransition(() => onChangeGenreFilter('all'))
                }
                className={`inline-flex h-8 shrink-0 items-center whitespace-nowrap rounded-lg border px-3 text-xs font-medium transition-colors cursor-pointer ${
                  genreFilter === 'all'
                    ? 'border-[var(--accent-primary)] bg-[var(--accent-primary)] text-[var(--accent-foreground)]'
                    : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)]'
                }`}
              >
                Tất cả
              </button>

              {availableCategories.map((cat) => {
                const active = genreFilter === cat.name;
                const style = getCategoryBadgeStyle(cat.name, cat.color);
                return (
                  <button
                    key={cat.id || cat.name}
                    type="button"
                    aria-pressed={active}
                    onClick={() =>
                      startFilterTransition(() =>
                        onChangeGenreFilter(active ? 'all' : cat.name),
                      )
                    }
                    className={`inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border px-3 text-xs font-medium transition-colors cursor-pointer ${
                      active
                        ? `${style.badgeClass} ring-1 ring-current`
                        : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)]'
                    }`}
                  >
                    <span className={`size-2 rounded-full ${style.dotClass}`} />
                    <span>{cat.name}</span>
                  </button>
                );
              })}

              {onChangeSortBy && (
                <button
                  type="button"
                  aria-pressed={sortBy === 'hot'}
                  onClick={() =>
                    startFilterTransition(() =>
                      onChangeSortBy(sortBy === 'hot' ? 'newest' : 'hot'),
                    )
                  }
                  className={`inline-flex h-8 shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border px-3 text-xs font-semibold transition-colors cursor-pointer ${
                    sortBy === 'hot'
                      ? 'border-orange-500/60 bg-orange-500/15 text-orange-500 dark:text-orange-300 ring-1 ring-orange-500/40'
                      : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:border-orange-500/40 hover:text-orange-400'
                  }`}
                >
                  <Flame className="size-3.5 shrink-0" />
                  <span>Phim Hot</span>
                </button>
              )}
            </div>
          )}

          {/* BÊN PHẢI: 2 nút Dropdown gọn gàng (Sắp xếp ▾ | Bộ lọc ▾) + Bộ đếm nhẹ */}
          <div className="flex items-center justify-between gap-2 sm:justify-end">
            {isFilterPending && (
              <Loader2 className="size-3.5 animate-spin text-[var(--accent-primary)]" />
            )}

            {!isExplore && onChangeSortBy && (
              <div className="relative" ref={sortMenuRef}>
                <button
                  type="button"
                  aria-expanded={sortOpen}
                  onClick={() => {
                    setFilterOpen(false);
                    setSortOpen((prev) => !prev);
                  }}
                  className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 text-xs font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-elevated)] cursor-pointer"
                >
                  <ArrowUpDown className="size-3.5 text-[var(--text-secondary)]" />
                  <span className="hidden sm:inline text-[var(--text-secondary)]">
                    Sắp xếp:
                  </span>
                  <span>{activeSortLabel}</span>
                  <ChevronDown className="size-3.5 text-[var(--text-secondary)]" />
                </button>

                {sortOpen && (
                  <div className="absolute left-0 top-10 z-40 w-44 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] p-1.5 shadow-xl sm:left-auto sm:right-0">
                    {DROPDOWN_SORT_OPTIONS.map((opt) => {
                      const active = sortBy === opt.value;
                      return (
                        <button
                          key={opt.value}
                          type="button"
                          onClick={() => {
                            startFilterTransition(() =>
                              onChangeSortBy(opt.value),
                            );
                            setSortOpen(false);
                          }}
                          className={`flex w-full items-center justify-between rounded-lg px-2.5 py-2 text-xs font-medium transition-colors cursor-pointer ${
                            active
                              ? 'bg-[var(--accent-soft)] text-[var(--accent-primary)]'
                              : 'text-[var(--text-primary)] hover:bg-[var(--bg-surface)]'
                          }`}
                        >
                          <span>{opt.label}</span>
                          {active && <Check className="size-3.5" />}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            )}

            {!isExplore && (
              <div className="relative" ref={filterMenuRef}>
                <button
                  type="button"
                  aria-expanded={filterOpen}
                  onClick={() => {
                    setSortOpen(false);
                    setFilterOpen((prev) => !prev);
                  }}
                  className={`inline-flex h-8 items-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium transition-colors cursor-pointer ${
                    activeFilterCount > 0
                      ? 'border-[var(--accent-primary)]/55 bg-[var(--accent-soft)] text-[var(--accent-primary)]'
                      : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-primary)] hover:bg-[var(--bg-elevated)]'
                  }`}
                >
                  <SlidersHorizontal className="size-3.5" />
                  <span>Bộ lọc</span>
                  {activeFilterCount > 0 && (
                    <span className="rounded-full bg-[var(--accent-primary)] px-1.5 py-0.2 text-[10px] font-bold tabular-nums text-[var(--accent-foreground)]">
                      {activeFilterCount}
                    </span>
                  )}
                  <ChevronDown className="size-3.5 opacity-75" />
                </button>

                {filterOpen && (
                  <div className="absolute right-0 top-10 z-40 flex w-64 max-w-[calc(100vw-2rem)] flex-col gap-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] p-3 shadow-xl">
                    {isTheatrical ? (
                      <div>
                        <p className="mb-1.5 text-[11px] font-semibold uppercase tracking-wide text-[var(--text-secondary)]">
                          Thể loại chiếu rạp
                        </p>
                        <div className="flex flex-wrap gap-1.5">
                          {THEATRICAL_CATEGORY_PILLS.map((pill) => {
                            const active = theatricalCategory === pill.value;
                            return (
                              <button
                                key={pill.value}
                                type="button"
                                onClick={() =>
                                  startFilterTransition(() =>
                                    onChangeTheatricalCategory?.(pill.value),
                                  )
                                }
                                className={`rounded-lg border px-2.5 py-1 text-xs font-medium transition-colors cursor-pointer ${
                                  active
                                    ? 'border-[var(--accent-primary)] bg-[var(--accent-primary)] text-[var(--accent-foreground)]'
                                    : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                                }`}
                              >
                                {pill.label}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    ) : (
                      <div>
                        <p className="mb-1.5 text-[11px] font-semibold uppercase tracking-wide text-[var(--text-secondary)]">
                          Định dạng phim
                        </p>
                        <div className="grid grid-cols-3 gap-1 rounded-lg bg-[var(--bg-canvas)] p-1">
                          {VIDEO_TYPE_OPTIONS.map((opt) => {
                            const active = videoType === opt.value;
                            return (
                              <button
                                key={opt.value}
                                type="button"
                                onClick={() =>
                                  startFilterTransition(() =>
                                    onChangeVideoType(opt.value),
                                  )
                                }
                                className={`rounded-md py-1.5 text-xs font-medium transition-colors cursor-pointer ${
                                  active
                                    ? 'bg-[var(--accent-primary)] text-[var(--accent-foreground)]'
                                    : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                                }`}
                              >
                                {opt.label}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    )}

                    <div className="flex flex-col gap-2.5 border-t border-[var(--border-subtle)] pt-2.5">
                      {onToggleOnlyUnwatched && (
                        <label className="flex items-center justify-between gap-2 text-xs font-medium text-[var(--text-primary)] cursor-pointer">
                          <span>Chỉ hiện phim chưa xem</span>
                          <Switch
                            checked={onlyUnwatched}
                            onCheckedChange={(checked) =>
                              startFilterTransition(() =>
                                onToggleOnlyUnwatched(checked),
                              )
                            }
                            aria-label="Chỉ hiện phim chưa xem"
                          />
                        </label>
                      )}

                      {!isTheatrical && (
                        <label className="flex items-center justify-between gap-2 text-xs font-medium text-[var(--text-primary)] cursor-pointer">
                          <span>Hiện Trailer</span>
                          <Switch
                            checked={showTrailers}
                            onCheckedChange={onToggleTrailers}
                            aria-label="Hiện Trailer"
                          />
                        </label>
                      )}
                    </div>
                  </div>
                )}
              </div>
            )}

            <span className="hidden text-xs tabular-nums text-[var(--text-secondary)] md:inline">
              {isTheatrical
                ? `${totalMatchingVideos}/${totalTheatricalCount ?? totalMatchingVideos} phim`
                : `${totalMatchingVideos} mục`}
            </span>
          </div>
        </div>
      )}
    </section>
  );
}
