'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import Image from 'next/image';
import {
  X,
  RefreshCw,
  Clock,
  Search,
  FolderKanban,
  Tv,
  Loader2,
  Sparkles,
  Check,
  History,
  Plus,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import {
  CATEGORY_COLOR_KEYS,
  CATEGORY_COLOR_PRESETS,
  SUGGESTED_NEW_USER_CATEGORIES,
  getCategoryBadgeStyle,
  type CategoryColorKey,
  type ChannelWithSelection,
  type PrimaryGenreTag,
  type UserCategoryItem,
} from '@/types/workspace';

interface LicensedSuggestedChannel {
  handle: string;
  title: string;
  subtitle: string;
  matchKeywords: string[];
  defaultTags: PrimaryGenreTag[];
}

const LICENSED_ANIME_CHANNELS: LicensedSuggestedChannel[] = [
  {
    handle: '@MuseVietNam',
    title: 'Muse Việt Nam',
    subtitle: 'Anime bản quyền & Movie chiếu rạp Vietsub chính hãng',
    matchKeywords: ['muse viet nam', 'muse việt nam', '@musevietnam'],
    defaultTags: ['HH2D'],
  },
  {
    handle: '@AniOneVietnam',
    title: 'Ani-One Vietnam',
    subtitle: 'Kho Anime & Movie điện ảnh bản quyền miễn phí',
    matchKeywords: ['ani-one vietnam', 'anionevietnam', '@anionevietnam'],
    defaultTags: ['HH2D'],
  },
  {
    handle: '@POPSAnime',
    title: 'POPS Anime',
    subtitle: 'Anime thuyết minh & Vietsub bản quyền tại Việt Nam',
    matchKeywords: ['pops anime', 'popsanime', '@popsanime'],
    defaultTags: ['HH2D'],
  },
];

type VaultTab = 'all' | 'active' | 'suggested';

interface ChannelVaultDrawerProps {
  open: boolean;
  onClose: () => void;
  channels: ChannelWithSelection[];
  userCategories: UserCategoryItem[];
  lastSyncedAt: string | null;
  isSyncing: boolean;
  isReclassifyingAll?: boolean;
  isSyncingAllLibrary?: boolean;
  fullLibrarySyncProgress?: {
    currentIndex: number;
    totalChannels: number;
    channelTitle: string;
    phaseLabel: string;
    processedCount: number;
    newCount: number;
  } | null;
  busyChannelId?: string | null;
  channelSyncProgress?: {
    channelId: string;
    fetchedCount: number;
    newCount: number;
  } | null;
  quickAddingHandle?: string | null;
  focusInputSignal?: number;
  onSyncFromYouTube: () => void;
  onSyncAllActiveChannels?: () => void;
  onReclassifyAll: () => void;
  onToggleChannel: (channelId: string, nextSelected: boolean) => void;
  onToggleChannelGenreTag: (channelId: string, tag: PrimaryGenreTag) => void;
  onCreateCategory?: (
    name: string,
    color: CategoryColorKey,
  ) => Promise<boolean>;
  onUpdateCategory?: (
    id: string,
    name: string,
    color: CategoryColorKey,
  ) => Promise<boolean>;
  onDeleteCategory?: (id: string) => Promise<boolean>;
  onReclassifyChannel: (channelId: string) => void;
  onLoadMoreChannelVideos: (channelId: string) => void;
  onOpenFacebookImport?: () => void;
  onQuickAddChannel?: (
    handleOrUrl: string,
    channelTitle?: string,
    genreTags?: PrimaryGenreTag[],
  ) => Promise<void> | void;
}

function looksLikeChannelHandleOrUrl(raw: string): boolean {
  const s = raw.trim();
  if (!s) return false;
  return (
    s.startsWith('@') ||
    /^https?:\/\//i.test(s) ||
    /youtube\.com\/(channel|c|user|@)/i.test(s) ||
    /^UC[a-zA-Z0-9_-]{20,}$/.test(s)
  );
}

export function ChannelVaultDrawer({
  open,
  onClose,
  channels,
  userCategories,
  lastSyncedAt,
  isSyncing,
  isReclassifyingAll = false,
  isSyncingAllLibrary = false,
  fullLibrarySyncProgress = null,
  busyChannelId = null,
  channelSyncProgress = null,
  quickAddingHandle = null,
  focusInputSignal = 0,
  onSyncFromYouTube,
  onSyncAllActiveChannels,
  onReclassifyAll,
  onToggleChannel,
  onToggleChannelGenreTag,
  onCreateCategory,
  onDeleteCategory,
  onReclassifyChannel,
  onLoadMoreChannelVideos,
  onOpenFacebookImport,
  onQuickAddChannel,
}: ChannelVaultDrawerProps) {
  const [activeTab, setActiveTab] = useState<VaultTab>('all');
  const [searchOrAddInput, setSearchOrAddInput] = useState('');
  const [addCatOpen, setAddCatOpen] = useState(false);
  const [newCategoryName, setNewCategoryName] = useState('');
  const addChannelInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open || !focusInputSignal) return;
    const timer = window.setTimeout(() => {
      addChannelInputRef.current?.focus();
    }, 60);
    return () => window.clearTimeout(timer);
  }, [open, focusInputSignal]);
  const [newCategoryColor, setNewCategoryColor] =
    useState<CategoryColorKey>('violet');
  const [isMutatingCategory, setIsMutatingCategory] = useState(false);
  const [channelAction, setChannelAction] = useState<{
    channelId: string;
    type: 'load_more' | 'reclassify' | 'toggle';
  } | null>(null);
  const addCatRef = useRef<HTMLDivElement>(null);

  const activeChannelAction =
    busyChannelId && channelAction?.channelId === busyChannelId
      ? channelAction.type
      : null;

  useEffect(() => {
    if (!open) return;
    function handleEsc(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        if (addCatOpen) {
          setAddCatOpen(false);
        } else {
          onClose();
        }
      }
    }
    function handleOutside(e: MouseEvent) {
      if (addCatRef.current && !addCatRef.current.contains(e.target as Node)) {
        setAddCatOpen(false);
      }
    }
    window.addEventListener('keydown', handleEsc);
    document.addEventListener('mousedown', handleOutside);
    return () => {
      window.removeEventListener('keydown', handleEsc);
      document.removeEventListener('mousedown', handleOutside);
    };
  }, [open, onClose, addCatOpen]);

  const lastSyncedTimeLabel = useMemo(() => {
    if (!lastSyncedAt) return null;
    const dt = new Date(lastSyncedAt);
    if (Number.isNaN(dt.getTime())) return null;
    const hh = dt.getHours().toString().padStart(2, '0');
    const mm = dt.getMinutes().toString().padStart(2, '0');
    return `${hh}:${mm}`;
  }, [lastSyncedAt]);

  const activeChannels = useMemo(
    () => channels.filter((c) => c.is_selected),
    [channels],
  );

  const displayedChannels = useMemo(() => {
    const base = activeTab === 'active' ? activeChannels : channels;
    const q = searchOrAddInput.trim().toLowerCase();
    if (!q || looksLikeChannelHandleOrUrl(q)) return base;
    return base.filter(
      (c) =>
        c.title.toLowerCase().includes(q) ||
        (c.custom_url?.toLowerCase().includes(q) ?? false),
    );
  }, [activeTab, activeChannels, channels, searchOrAddInput]);

  const showQuickAddButton =
    Boolean(onQuickAddChannel) && looksLikeChannelHandleOrUrl(searchOrAddInput);

  const handleQuickAddSubmit = async () => {
    const trimmed = searchOrAddInput.trim();
    if (!trimmed || !onQuickAddChannel) return;
    const defaultTag = userCategories[0]?.name ? [userCategories[0].name] : [];
    await onQuickAddChannel(trimmed, undefined, defaultTag);
    setSearchOrAddInput('');
  };

  return (
    <div
      aria-hidden={!open}
      className={`fixed inset-0 z-50 flex justify-end transition-opacity ${
        open
          ? 'pointer-events-auto opacity-100 duration-300'
          : 'pointer-events-none opacity-0 duration-200'
      }`}
    >
      {/* Lớp phủ làm mờ nền */}
      <div
        onClick={onClose}
        className="absolute inset-0 bg-black/55 backdrop-blur-md"
      />

      {/* Ngăn kéo trượt ngang gọn gàng, 1 danh sách rộng rãi */}
      <aside
        role="dialog"
        aria-modal="true"
        aria-label="Kho Kênh Đăng Ký YouTube"
        className={`relative z-10 flex h-dvh w-full max-w-3xl flex-col border-l border-[var(--border-subtle)] bg-[var(--bg-surface)] shadow-2xl transition-transform ${
          open
            ? 'translate-x-0 duration-400 ease-[cubic-bezier(0.32,0.72,0,1)]'
            : 'translate-x-full duration-300 ease-[cubic-bezier(0.32,0.72,0,1)]'
        }`}
      >
        {/* 1. HEADER ĐÚNG 1 HÀNG NGANG DUY NHẤT */}
        <header className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] px-3.5 py-3 sm:px-5 sm:py-3.5">
          <div className="flex min-w-0 items-center gap-2.5">
            <div className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-[var(--accent-soft)] text-[var(--accent-primary)]">
              <FolderKanban className="size-4" />
            </div>
            <h2 className="truncate text-base font-semibold text-[var(--text-primary)]">
              Kho Kênh Đăng Ký
            </h2>
            <span
              title={
                lastSyncedTimeLabel
                  ? `Tự động đồng bộ mỗi 3 giờ • Gần nhất lúc ${lastSyncedTimeLabel}`
                  : 'Tự động đồng bộ mỗi 3 giờ'
              }
              className="hidden items-center gap-1 rounded-md border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 text-[11px] font-medium text-emerald-600 dark:text-emerald-300 sm:inline-flex"
            >
              <Clock className="size-3 shrink-0" />
              <span>Sync mỗi 3h</span>
            </span>
          </div>

          <div className="flex items-center gap-1.5">
            {activeChannels.length > 0 && onSyncAllActiveChannels && (
              <Button
                type="button"
                onClick={onSyncAllActiveChannels}
                disabled={
                  isSyncingAllLibrary || isSyncing || isReclassifyingAll
                }
                title="Đồng bộ toàn bộ kho phim của tất cả kênh đang bật"
                className="h-8 rounded-lg bg-[var(--accent-primary)] px-2.5 text-xs font-medium text-[var(--accent-foreground)] hover:opacity-90 cursor-pointer"
              >
                {isSyncingAllLibrary ? (
                  <Loader2 className="mr-1.5 size-3.5 animate-spin" />
                ) : (
                  <History className="mr-1.5 size-3.5" />
                )}
                <span className="hidden sm:inline">
                  {isSyncingAllLibrary
                    ? 'Đang đồng bộ...'
                    : 'Đồng bộ toàn bộ kho phim'}
                </span>
                <span className="sm:hidden">Đồng bộ kho</span>
              </Button>
            )}

            <Button
              type="button"
              variant="outline"
              onClick={onSyncFromYouTube}
              disabled={isSyncing || isSyncingAllLibrary}
              title="Kéo danh sách kênh đăng ký mới nhất từ tài khoản YouTube"
              className="h-8 rounded-lg border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-elevated)] cursor-pointer"
            >
              <RefreshCw
                className={`mr-1.5 size-3.5 ${isSyncing ? 'animate-spin' : ''}`}
              />
              <span className="hidden sm:inline">
                {isSyncing ? 'Đang lấy...' : 'Đồng bộ từ YouTube'}
              </span>
              <span className="sm:hidden">
                {isSyncing ? 'Đang lấy...' : 'YouTube'}
              </span>
            </Button>

            <button
              type="button"
              onClick={onClose}
              aria-label="Đóng Kho Kênh"
              className="flex size-8 items-center justify-center rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)] cursor-pointer"
            >
              <X className="size-4" />
            </button>
          </div>
        </header>

        {/* Thanh tiến độ tổng (chỉ hiện khi đang đồng bộ toàn bộ kho phim) */}
        {fullLibrarySyncProgress && (
          <div className="border-b border-[var(--border-subtle)] bg-[var(--accent-soft)] px-5 py-2.5">
            <div className="flex items-center justify-between gap-2 text-xs">
              <div className="flex min-w-0 items-center gap-2 font-medium text-[var(--text-primary)]">
                <Loader2 className="size-3.5 shrink-0 animate-spin text-[var(--accent-primary)]" />
                <span className="truncate">
                  Kênh {fullLibrarySyncProgress.currentIndex}/
                  {fullLibrarySyncProgress.totalChannels}:{' '}
                  <strong>{fullLibrarySyncProgress.channelTitle}</strong> (
                  {fullLibrarySyncProgress.phaseLabel}) —{' '}
                  {fullLibrarySyncProgress.processedCount} video
                </span>
              </div>
              <span className="shrink-0 font-semibold tabular-nums text-[var(--accent-primary)]">
                {Math.round(
                  (fullLibrarySyncProgress.currentIndex /
                    Math.max(1, fullLibrarySyncProgress.totalChannels)) *
                    100,
                )}
                %
              </span>
            </div>
            <div className="mt-1.5 h-1 w-full overflow-hidden rounded-full bg-[var(--bg-canvas)]">
              <div
                className="h-full rounded-full bg-[var(--accent-primary)] transition-all duration-300"
                style={{
                  width: `${Math.min(
                    100,
                    Math.max(
                      4,
                      Math.round(
                        (fullLibrarySyncProgress.currentIndex /
                          Math.max(1, fullLibrarySyncProgress.totalChannels)) *
                          100,
                      ),
                    ),
                  )}%`,
                }}
              />
            </div>
          </div>
        )}

        {/* 2. THANH THỂ LOẠI MẢNH 1 DÒNG + POPOVER "+ Thêm thể loại" */}
        <div className="flex flex-wrap items-center gap-1.5 border-b border-[var(--border-subtle)] bg-[var(--bg-canvas)]/50 px-3.5 py-2 sm:px-5 sm:py-2.5">
          <span className="mr-1 text-xs font-medium text-[var(--text-secondary)]">
            Thể loại của bạn:
          </span>

          {userCategories.map((cat) => {
            const style = getCategoryBadgeStyle(cat.name, cat.color);
            return (
              <span
                key={cat.id || cat.name}
                className={`group/pill inline-flex h-7 items-center gap-1.5 rounded-lg border px-2 text-xs font-medium ${style.badgeClass}`}
              >
                <span className={`size-1.5 rounded-full ${style.dotClass}`} />
                <span>{cat.name}</span>
                {onDeleteCategory && (
                  <button
                    type="button"
                    disabled={isMutatingCategory}
                    onClick={async () => {
                      if (isMutatingCategory) return;
                      setIsMutatingCategory(true);
                      try {
                        await onDeleteCategory(cat.id);
                      } finally {
                        setIsMutatingCategory(false);
                      }
                    }}
                    title={`Xóa thể loại "${cat.name}"`}
                    aria-label={`Xóa thể loại ${cat.name}`}
                    className="-mr-0.5 rounded p-0.5 opacity-75 transition-opacity hover:bg-black/20 sm:opacity-0 sm:group-hover/pill:opacity-100 focus:opacity-100 cursor-pointer"
                  >
                    <X className="size-3" />
                  </button>
                )}
              </span>
            );
          })}

          {onCreateCategory && (
            <div className="relative" ref={addCatRef}>
              <button
                type="button"
                onClick={() => setAddCatOpen((prev) => !prev)}
                className="inline-flex h-7 items-center gap-1 rounded-lg border border-dashed border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 text-xs font-medium text-[var(--text-primary)] transition-colors hover:border-[var(--accent-primary)] hover:text-[var(--accent-primary)] cursor-pointer"
              >
                <Plus className="size-3.5" />
                <span>Thêm thể loại</span>
              </button>

              {addCatOpen && (
                <div className="absolute left-0 top-9 z-40 w-72 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] p-3 shadow-2xl">
                  <form
                    onSubmit={async (e) => {
                      e.preventDefault();
                      const trimmed = newCategoryName.trim();
                      if (!trimmed || isMutatingCategory) return;
                      setIsMutatingCategory(true);
                      try {
                        const ok = await onCreateCategory(
                          trimmed,
                          newCategoryColor,
                        );
                        if (ok) {
                          setNewCategoryName('');
                          setAddCatOpen(false);
                        }
                      } finally {
                        setIsMutatingCategory(false);
                      }
                    }}
                    className="flex flex-col gap-2.5"
                  >
                    <Input
                      value={newCategoryName}
                      onChange={(e) => setNewCategoryName(e.target.value)}
                      placeholder="Tên thể loại (vd: Anime, Gaming...)"
                      maxLength={40}
                      autoFocus
                      disabled={isMutatingCategory}
                      className="h-8 rounded-lg border-[var(--border-subtle)] bg-[var(--bg-surface)] text-xs text-[var(--text-primary)]"
                    />

                    <div className="flex items-center justify-between gap-2">
                      <div
                        role="radiogroup"
                        aria-label="Chọn màu thể loại"
                        className="flex items-center gap-1"
                      >
                        {CATEGORY_COLOR_KEYS.map((ck) => {
                          const preset = CATEGORY_COLOR_PRESETS[ck];
                          const selected = newCategoryColor === ck;
                          return (
                            <button
                              key={ck}
                              type="button"
                              onClick={() => setNewCategoryColor(ck)}
                              aria-label={`Chọn màu ${ck}`}
                              className={`flex size-5 items-center justify-center rounded-full cursor-pointer ${
                                selected
                                  ? 'ring-2 ring-[var(--accent-primary)] ring-offset-1 ring-offset-[var(--bg-elevated)]'
                                  : 'opacity-70 hover:opacity-100'
                              }`}
                            >
                              <span
                                className={`size-3 rounded-full ${preset.dotClass}`}
                              />
                            </button>
                          );
                        })}
                      </div>

                      <Button
                        type="submit"
                        disabled={!newCategoryName.trim() || isMutatingCategory}
                        className="h-7 rounded-lg bg-[var(--accent-primary)] px-2.5 text-xs font-medium text-[var(--accent-foreground)] cursor-pointer"
                      >
                        {isMutatingCategory ? (
                          <Loader2 className="size-3 animate-spin" />
                        ) : (
                          'Tạo'
                        )}
                      </Button>
                    </div>
                  </form>

                  {/* Chip gợi ý nhanh khi user mới chưa có thể loại */}
                  {userCategories.length === 0 && (
                    <div className="mt-2.5 border-t border-[var(--border-subtle)] pt-2">
                      <p className="mb-1.5 text-[11px] text-[var(--text-secondary)]">
                        Chọn nhanh gợi ý:
                      </p>
                      <div className="flex flex-wrap gap-1">
                        {SUGGESTED_NEW_USER_CATEGORIES.map((sug) => (
                          <button
                            key={sug.name}
                            type="button"
                            disabled={isMutatingCategory}
                            onClick={async () => {
                              if (isMutatingCategory) return;
                              setIsMutatingCategory(true);
                              try {
                                await onCreateCategory(sug.name, sug.color);
                              } finally {
                                setIsMutatingCategory(false);
                              }
                            }}
                            className="inline-flex h-6 items-center gap-1 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 text-[11px] text-[var(--text-secondary)] hover:border-[var(--accent-primary)] hover:text-[var(--text-primary)] cursor-pointer"
                          >
                            <span
                              className={`size-1.5 rounded-full ${CATEGORY_COLOR_PRESETS[sug.color].dotClass}`}
                            />
                            <span>+ {sug.name}</span>
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          <div className="ml-auto flex items-center gap-1.5">
            {onOpenFacebookImport && (
              <button
                type="button"
                onClick={onOpenFacebookImport}
                title="Nhập hàng loạt link video Facebook hoặc cài Bookmarklet 1-Click"
                className="inline-flex h-7 items-center gap-1 rounded-lg border border-blue-500/40 bg-blue-500/10 px-2.5 text-[11px] font-semibold text-blue-500 dark:text-blue-300 transition-colors hover:bg-blue-500/20 cursor-pointer"
              >
                <Plus className="size-3" />
                <span>Bù tập từ FB</span>
              </button>
            )}

            {activeChannels.length > 0 && (
              <button
                type="button"
                disabled={isReclassifyingAll || isSyncing || isSyncingAllLibrary}
                onClick={onReclassifyAll}
                title="Chạy lại Gemini AI chuẩn hóa phân loại cho các kênh đa nhãn"
                className="inline-flex h-7 items-center gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 text-[11px] font-medium text-[var(--text-secondary)] hover:border-[var(--ai-accent)]/50 hover:text-[var(--ai-accent)] disabled:opacity-50 cursor-pointer"
              >
                {isReclassifyingAll ? (
                  <Loader2 className="size-3 animate-spin" />
                ) : (
                  <Sparkles className="size-3" />
                )}
                <span>Chuẩn hóa AI</span>
              </button>
            )}
          </div>
        </div>

        {/* 3. THANH TÌM KIẾM & THÊM KÊNH THỐNG NHẤT + 3 TAB DANH SÁCH */}
        <div className="flex flex-col gap-2.5 border-b border-[var(--border-subtle)] px-3.5 py-2.5 sm:gap-3 sm:px-5 sm:py-3">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (showQuickAddButton) {
                void handleQuickAddSubmit();
              }
            }}
            className="flex items-center gap-2"
          >
            <div className="relative flex-1">
              <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-[var(--text-secondary)]" />
              <Input
                ref={addChannelInputRef}
                value={searchOrAddInput}
                onChange={(e) => setSearchOrAddInput(e.target.value)}
                placeholder="Tìm trong danh sách kênh hoặc dán @handle / URL kênh YouTube mới..."
                className="h-9 rounded-xl border-[var(--border-subtle)] bg-[var(--bg-canvas)] pl-9 pr-8 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-secondary)]"
              />
              {searchOrAddInput && (
                <button
                  type="button"
                  onClick={() => setSearchOrAddInput('')}
                  aria-label="Xóa nội dung tìm kiếm"
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded p-0.5 text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
                >
                  <X className="size-3.5" />
                </button>
              )}
            </div>

            {showQuickAddButton && (
              <Button
                type="submit"
                disabled={Boolean(quickAddingHandle)}
                className="h-9 shrink-0 rounded-xl bg-[var(--accent-primary)] px-3.5 text-xs font-semibold text-[var(--accent-foreground)] cursor-pointer"
              >
                {quickAddingHandle ? (
                  <Loader2 className="mr-1.5 size-3.5 animate-spin" />
                ) : (
                  <Plus className="mr-1.5 size-3.5" />
                )}
                <span>Thêm kênh</span>
              </Button>
            )}
          </form>

          {/* 3 Tab: Tất cả kênh (N) | Đang kích hoạt (M) | Gợi ý kênh */}
          <div
            role="tablist"
            aria-label="Phân loại danh sách kênh"
            className="inline-flex w-fit items-center rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-1"
          >
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'all'}
              onClick={() => setActiveTab('all')}
              className={`rounded-lg px-3 py-1.5 text-xs font-medium transition-colors cursor-pointer ${
                activeTab === 'all'
                  ? 'bg-[var(--accent-primary)] text-[var(--accent-foreground)]'
                  : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
              }`}
            >
              Tất cả kênh ({channels.length})
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'active'}
              onClick={() => setActiveTab('active')}
              className={`rounded-lg px-3 py-1.5 text-xs font-medium transition-colors cursor-pointer ${
                activeTab === 'active'
                  ? 'bg-[var(--accent-primary)] text-[var(--accent-foreground)]'
                  : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
              }`}
            >
              Đang kích hoạt ({activeChannels.length})
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'suggested'}
              onClick={() => setActiveTab('suggested')}
              className={`rounded-lg px-3 py-1.5 text-xs font-medium transition-colors cursor-pointer ${
                activeTab === 'suggested'
                  ? 'bg-[var(--accent-primary)] text-[var(--accent-foreground)]'
                  : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
              }`}
            >
              Gợi ý kênh
            </button>
          </div>
        </div>

        {/* 4. DANH SÁCH THỐNG NHẤT RỘNG RÃI */}
        <div className="flex-1 overflow-y-auto px-5 py-4">
          {activeTab === 'suggested' ? (
            <div className="flex flex-col gap-2.5">
              <p className="mb-1 text-xs text-[var(--text-secondary)]">
                Các kênh Anime bản quyền miễn phí chất lượng cao tại Việt Nam —
                bấm <strong>+ Thêm kênh</strong> để đưa vào rạp phim của bạn.
              </p>
              {LICENSED_ANIME_CHANNELS.map((item) => {
                const alreadyExists = channels.some((c) => {
                  const hay =
                    `${c.title} ${c.custom_url ?? ''}`.toLowerCase();
                  return item.matchKeywords.some((kw) => hay.includes(kw));
                });
                const isAdding = quickAddingHandle === item.handle;

                return (
                  <div
                    key={item.handle}
                    className="flex items-center justify-between gap-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-4 py-3"
                  >
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-medium text-[var(--text-primary)]">
                        {item.title}{' '}
                        <span className="text-xs font-normal text-[var(--text-secondary)]">
                          {item.handle}
                        </span>
                      </p>
                      <p className="mt-0.5 truncate text-xs text-[var(--text-secondary)]">
                        {item.subtitle}
                      </p>
                    </div>

                    {alreadyExists ? (
                      <span className="inline-flex h-8 shrink-0 items-center gap-1 rounded-lg border border-emerald-500/35 bg-emerald-500/15 px-3 text-xs font-medium text-emerald-600 dark:text-emerald-300">
                        <Check className="size-3.5" />
                        <span>Đã có trong kho</span>
                      </span>
                    ) : (
                      <Button
                        type="button"
                        disabled={Boolean(quickAddingHandle) || !onQuickAddChannel}
                        onClick={() =>
                          onQuickAddChannel?.(
                            item.handle,
                            item.title,
                            userCategories[0]?.name
                              ? [userCategories[0].name]
                              : [],
                          )
                        }
                        className="h-8 shrink-0 rounded-lg bg-[var(--accent-primary)] px-3 text-xs font-semibold text-[var(--accent-foreground)] cursor-pointer"
                      >
                        {isAdding ? (
                          <Loader2 className="mr-1.5 size-3.5 animate-spin" />
                        ) : (
                          <Plus className="mr-1.5 size-3.5" />
                        )}
                        <span>{isAdding ? 'Đang thêm...' : 'Thêm kênh'}</span>
                      </Button>
                    )}
                  </div>
                );
              })}
            </div>
          ) : displayedChannels.length === 0 ? (
            <div className="flex min-h-[260px] flex-col items-center justify-center rounded-xl border border-dashed border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-6 text-center">
              <Tv className="size-7 text-[var(--text-secondary)]" />
              <p className="mt-2.5 text-sm font-medium text-[var(--text-primary)]">
                {activeTab === 'active'
                  ? 'Chưa kích hoạt kênh nào'
                  : channels.length === 0
                    ? 'Chưa có kênh nào trong kho của bạn'
                    : 'Không tìm thấy kênh khớp từ khóa'}
              </p>
              <p className="mt-1 max-w-sm text-xs text-[var(--text-secondary)]">
                {activeTab === 'active'
                  ? 'Chuyển sang tab "Tất cả kênh" để bật công tắc các kênh bạn muốn theo dõi.'
                  : 'Bấm "Đồng bộ từ YouTube" ở góc trên hoặc dán @handle / URL kênh YouTube vào ô tìm kiếm.'}
              </p>
            </div>
          ) : (
            <div className="flex flex-col gap-2.5">
              {displayedChannels.map((ch) => {
                const isBusy = busyChannelId === ch.channel_id;
                const isMultiTag = ch.genre_tags.length >= 2;

                return (
                  <div
                    key={ch.channel_id}
                    className={`rounded-xl border transition-colors ${
                      ch.is_selected
                        ? 'border-[var(--accent-primary)]/40 bg-[var(--bg-canvas)]'
                        : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)]/70'
                    }`}
                  >
                    {/* Dòng chính: Avatar + Tên kênh + @handle bên trái | Công tắc Bật/Tắt bên phải */}
                    <div className="flex items-center justify-between gap-3 px-3.5 py-3">
                      <div className="flex min-w-0 flex-1 items-center gap-3">
                        {ch.thumbnail_url ? (
                          <Image
                            src={ch.thumbnail_url}
                            alt={ch.title}
                            width={36}
                            height={36}
                            className="size-9 shrink-0 rounded-full border border-[var(--border-subtle)] object-cover"
                          />
                        ) : (
                          <div className="flex size-9 shrink-0 items-center justify-center rounded-full bg-[var(--bg-elevated)] text-[var(--text-secondary)]">
                            <Tv className="size-4" />
                          </div>
                        )}
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-sm font-medium text-[var(--text-primary)]">
                            {ch.title}
                          </p>
                          <p className="truncate text-xs text-[var(--text-secondary)]">
                            {ch.custom_url || ch.channel_id}
                          </p>
                        </div>
                      </div>

                      <div className="flex items-center gap-2.5">
                        {isBusy && (
                          <Loader2 className="size-4 animate-spin text-[var(--accent-primary)]" />
                        )}
                        <Switch
                          checked={ch.is_selected}
                          disabled={isBusy}
                          onCheckedChange={(checked) =>
                            onToggleChannel(ch.channel_id, checked)
                          }
                          aria-label={`Bật/tắt kênh ${ch.title}`}
                        />
                      </div>
                    </div>

                    {/* Khi kênh đang Bật: trượt mở khu vực chọn thể loại tại chỗ + nút Đồng bộ tập & Quét AI */}
                    {ch.is_selected && (
                      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-subtle)] px-3.5 py-2.5">
                        <div
                          role="group"
                          aria-label={`Chọn thể loại cho kênh ${ch.title}`}
                          className="flex flex-wrap items-center gap-1.5"
                        >
                          {userCategories.length === 0 ? (
                            <span className="text-[11px] text-[var(--text-secondary)]">
                              Chưa có thể loại — bấm &ldquo;+ Thêm thể loại&rdquo;
                              ở thanh trên để gán nhãn cho kênh này.
                            </span>
                          ) : (
                            userCategories.map((cat) => {
                              const isSelectedTag = ch.genre_tags.some(
                                (t) =>
                                  t.toLowerCase() === cat.name.toLowerCase(),
                              );
                              const style = getCategoryBadgeStyle(
                                cat.name,
                                cat.color,
                              );
                              return (
                                <button
                                  key={cat.id || cat.name}
                                  type="button"
                                  disabled={isBusy}
                                  aria-pressed={isSelectedTag}
                                  onClick={() =>
                                    onToggleChannelGenreTag(
                                      ch.channel_id,
                                      cat.name,
                                    )
                                  }
                                  className={`inline-flex h-7 items-center gap-1 rounded-lg border px-2 text-xs font-medium transition-colors cursor-pointer disabled:opacity-60 ${
                                    isSelectedTag
                                      ? `${style.badgeClass} ring-1 ring-current`
                                      : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)]'
                                  }`}
                                >
                                  {isSelectedTag ? (
                                    <Check className="size-3 shrink-0" />
                                  ) : (
                                    <span
                                      className={`size-1.5 shrink-0 rounded-full ${style.dotClass}`}
                                    />
                                  )}
                                  <span>{style.label}</span>
                                </button>
                              );
                            })
                          )}
                        </div>

                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => {
                              setChannelAction({
                                channelId: ch.channel_id,
                                type: 'load_more',
                              });
                              onLoadMoreChannelVideos(ch.channel_id);
                            }}
                            title="Đồng bộ toàn bộ lịch sử tập của kênh này"
                            className="inline-flex h-7 items-center gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 text-[11px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)] disabled:opacity-60 cursor-pointer"
                          >
                            {isBusy && activeChannelAction === 'load_more' ? (
                              <Loader2 className="size-3 animate-spin text-[var(--accent-primary)]" />
                            ) : (
                              <History className="size-3 text-[var(--accent-primary)]" />
                            )}
                            <span>
                              {isBusy &&
                              channelSyncProgress?.channelId === ch.channel_id
                                ? `${channelSyncProgress.fetchedCount} video...`
                                : 'Đồng bộ tập'}
                            </span>
                          </button>

                          {isMultiTag && (
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => {
                                setChannelAction({
                                  channelId: ch.channel_id,
                                  type: 'reclassify',
                                });
                                onReclassifyChannel(ch.channel_id);
                              }}
                              title="Chạy lại Gemini Vision phân loại giữa các nhãn đã chọn"
                              className="inline-flex h-7 items-center gap-1 rounded-lg border border-[var(--ai-accent)]/40 bg-violet-500/10 px-2 text-[11px] font-medium text-[var(--ai-accent)] hover:bg-violet-500/20 disabled:opacity-60 cursor-pointer"
                            >
                              {isBusy && activeChannelAction === 'reclassify' ? (
                                <Loader2 className="size-3 animate-spin" />
                              ) : (
                                <Sparkles className="size-3" />
                              )}
                              <span>Quét AI</span>
                            </button>
                          )}
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </aside>
    </div>
  );
}
