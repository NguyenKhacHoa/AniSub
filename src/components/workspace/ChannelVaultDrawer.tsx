'use client';

import React, { useEffect, useMemo, useState } from 'react';
import Image from 'next/image';
import {
  X,
  RefreshCw,
  Clock,
  Search,
  Radio,
  FolderKanban,
  Tv,
  Loader2,
  Sparkles,
  Check,
  History,
  Clapperboard,
  Plus,
  Tags,
  Pencil,
  Trash2,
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
  onQuickAddChannel?: (
    handleOrUrl: string,
    channelTitle?: string,
    genreTags?: PrimaryGenreTag[],
  ) => Promise<void> | void;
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
  onSyncFromYouTube,
  onSyncAllActiveChannels,
  onReclassifyAll,
  onToggleChannel,
  onToggleChannelGenreTag,
  onCreateCategory,
  onUpdateCategory,
  onDeleteCategory,
  onReclassifyChannel,
  onLoadMoreChannelVideos,
  onQuickAddChannel,
}: ChannelVaultDrawerProps) {
  const [drawerSearch, setDrawerSearch] = useState('');
  const [quickAddInput, setQuickAddInput] = useState('');
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const [isCategoryManagerOpen, setIsCategoryManagerOpen] = useState(false);
  const [newCategoryName, setNewCategoryName] = useState('');
  const [newCategoryColor, setNewCategoryColor] =
    useState<CategoryColorKey>('violet');
  const [editingCategoryId, setEditingCategoryId] = useState<string | null>(
    null,
  );
  const [editingCategoryName, setEditingCategoryName] = useState('');
  const [editingCategoryColor, setEditingCategoryColor] =
    useState<CategoryColorKey>('violet');
  const [isMutatingCategory, setIsMutatingCategory] = useState(false);
  const [channelAction, setChannelAction] = useState<{
    channelId: string;
    type: 'load_more' | 'reclassify' | 'toggle';
  } | null>(null);

  const activeChannelAction =
    busyChannelId && channelAction?.channelId === busyChannelId
      ? channelAction.type
      : null;

  useEffect(() => {
    if (!open) return;
    const interval = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(interval);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    function handleEsc(e: KeyboardEvent) {
      if (e.key === 'Escape') onClose();
    }
    window.addEventListener('keydown', handleEsc);
    return () => window.removeEventListener('keydown', handleEsc);
  }, [open, onClose]);

  // Tính chính xác mốc chạy kế tiếp của lịch GitHub Actions `0 */3 * * *` (00, 03, 06, 09, 12, 15, 18, 21h UTC)
  const nextCronInfo = useMemo(() => {
    const nowDate = new Date(nowMs);
    const nextUtcHour = Math.floor(nowDate.getUTCHours() / 3) * 3 + 3;
    const nextDate = new Date(
      Date.UTC(
        nowDate.getUTCFullYear(),
        nowDate.getUTCMonth(),
        nowDate.getUTCDate(),
        nextUtcHour,
        0,
        0,
        0,
      ),
    );
    const remainingSec = Math.max(
      0,
      Math.ceil((nextDate.getTime() - nowMs) / 1000),
    );
    const hh = nextDate.getHours().toString().padStart(2, '0');
    const mm = nextDate.getMinutes().toString().padStart(2, '0');
    return {
      timeLabel: `${hh}:${mm}`,
      remainingSec,
    };
  }, [nowMs]);

  const lastSyncedTimeLabel = useMemo(() => {
    if (!lastSyncedAt) return null;
    const dt = new Date(lastSyncedAt);
    if (Number.isNaN(dt.getTime())) return null;
    const hh = dt.getHours().toString().padStart(2, '0');
    const mm = dt.getMinutes().toString().padStart(2, '0');
    return `${hh}:${mm}`;
  }, [lastSyncedAt]);

  const formatCooldown = (totalSec: number) => {
    const h = Math.floor(totalSec / 3600)
      .toString()
      .padStart(2, '0');
    const m = Math.floor((totalSec % 3600) / 60)
      .toString()
      .padStart(2, '0');
    const s = (totalSec % 60).toString().padStart(2, '0');
    return `${h}:${m}:${s}`;
  };

  const filteredChannels = useMemo(() => {
    const q = drawerSearch.trim().toLowerCase();
    if (!q) return channels;
    return channels.filter(
      (c) =>
        c.title.toLowerCase().includes(q) ||
        (c.custom_url?.toLowerCase().includes(q) ?? false),
    );
  }, [channels, drawerSearch]);

  const activeChannels = useMemo(
    () => channels.filter((c) => c.is_selected),
    [channels],
  );

  return (
    <div
      aria-hidden={!open}
      className={`fixed inset-0 z-50 flex justify-end transition-opacity ${
        open
          ? 'pointer-events-auto opacity-100 duration-300'
          : 'pointer-events-none opacity-0 duration-200'
      }`}
    >
      {/* Lớp phủ làm mờ nền phía sau */}
      <div
        onClick={onClose}
        className="absolute inset-0 bg-black/55 backdrop-blur-md"
      />

      {/* Ngăn kéo trượt ngang chiếm 75% màn hình trên Desktop */}
      <aside
        role="dialog"
        aria-modal="true"
        aria-label="Kho Kênh Đăng Ký YouTube"
        className={`relative z-10 flex h-dvh w-full flex-col border-l border-[var(--border-subtle)] bg-[var(--bg-surface)] shadow-2xl transition-transform lg:w-[75vw] ${
          open
            ? 'translate-x-0 duration-500 ease-[cubic-bezier(0.32,0.72,0,1)]'
            : 'translate-x-full duration-350 ease-[cubic-bezier(0.32,0.72,0,1)]'
        }`}
      >
        {/* Header của Drawer */}
        <div className="flex flex-col gap-3 border-b border-[var(--border-subtle)] px-5 py-4">
          <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-center">
            <div className="flex items-center gap-3">
              <div className="flex size-10 items-center justify-center rounded-xl bg-[var(--accent-soft)] text-[var(--accent-primary)]">
                <FolderKanban className="size-5" />
              </div>
              <div>
                <h2 className="text-lg font-semibold text-[var(--text-primary)]">
                  Kho Kênh Đăng Ký (Channel Vault)
                </h2>
                <p className="text-xs text-[var(--text-secondary)]">
                  Chọn 1 hoặc nhiều thể loại cho từng kênh — chọn từ 2 tag trở
                  lên sẽ kích hoạt Gemini AI phân loại từng video
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {onCreateCategory && (
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => setIsCategoryManagerOpen((prev) => !prev)}
                  className={`h-10 rounded-xl px-3.5 text-xs font-medium cursor-pointer ${
                    isCategoryManagerOpen
                      ? 'border-[var(--accent-primary)] bg-[var(--accent-soft)] text-[var(--accent-primary)]'
                      : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-primary)] hover:bg-[var(--bg-elevated)]'
                  }`}
                >
                  <Tags className="mr-1.5 size-4 text-[var(--accent-primary)]" />
                  <span>+ Quản lý thể loại ({userCategories.length})</span>
                </Button>
              )}

              {activeChannels.length > 0 && onSyncAllActiveChannels && (
                <Button
                  type="button"
                  onClick={onSyncAllActiveChannels}
                  disabled={
                    isSyncingAllLibrary || isSyncing || isReclassifyingAll
                  }
                  title="Tự động kéo 100% YouTube Playlists, lịch sử video cũ, lượt xem và chấm độ hot cho toàn bộ các kênh đang kích hoạt"
                  className="h-10 rounded-xl bg-[var(--accent-primary)] px-3.5 text-xs font-semibold text-[var(--accent-foreground)] shadow-sm hover:opacity-90 cursor-pointer"
                >
                  {isSyncingAllLibrary ? (
                    <Loader2 className="mr-1.5 size-4 animate-spin" />
                  ) : (
                    <History className="mr-1.5 size-4" />
                  )}
                  <span>
                    {isSyncingAllLibrary
                      ? 'Đang đồng bộ toàn bộ...'
                      : `Đồng bộ toàn bộ kho phim (${activeChannels.length})`}
                  </span>
                </Button>
              )}

              {activeChannels.length > 0 && (
                <Button
                  type="button"
                  variant="outline"
                  onClick={onReclassifyAll}
                  disabled={
                    isReclassifyingAll || isSyncing || isSyncingAllLibrary
                  }
                  title="Quét lại toàn bộ video của các kênh đang bật bằng Gemini Vision"
                  className="h-10 rounded-xl border-[var(--ai-accent)]/45 bg-violet-500/10 px-3.5 text-xs font-medium text-[var(--ai-accent)] hover:bg-violet-500/20 cursor-pointer"
                >
                  {isReclassifyingAll ? (
                    <Loader2 className="mr-1.5 size-4 animate-spin" />
                  ) : (
                    <Sparkles className="mr-1.5 size-4" />
                  )}
                  <span>
                    {isReclassifyingAll
                      ? 'Đang chuẩn hóa...'
                      : 'Chạy lại chuẩn hóa phân loại'}
                  </span>
                </Button>
              )}

              <div className="inline-flex h-10 items-center gap-1.5 rounded-xl border border-emerald-500/35 bg-emerald-500/10 px-3 text-xs font-medium tabular-nums text-emerald-700 dark:text-emerald-300">
                <Clock className="size-3.5 shrink-0 text-emerald-500" />
                <span>Tự động mỗi 3 giờ</span>
                {lastSyncedTimeLabel && (
                  <span className="text-[var(--text-secondary)]">
                    • Gần nhất: {lastSyncedTimeLabel}
                  </span>
                )}
                <span className="text-[var(--text-secondary)]">
                  • Kế tiếp: {nextCronInfo.timeLabel} (còn{' '}
                  {formatCooldown(nextCronInfo.remainingSec)})
                </span>
              </div>

              <Button
                type="button"
                variant="outline"
                onClick={onSyncFromYouTube}
                disabled={isSyncing || isSyncingAllLibrary}
                className="h-10 rounded-xl border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-4 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-elevated)] cursor-pointer"
              >
                <RefreshCw
                  className={`mr-2 size-4 ${isSyncing ? 'animate-spin' : ''}`}
                />
                <span>
                  {isSyncing ? 'Đang đồng bộ...' : 'Đồng bộ kênh từ YouTube'}
                </span>
              </Button>

              <button
                type="button"
                onClick={onClose}
                aria-label="Đóng Kho Kênh"
                className="flex size-10 items-center justify-center rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
              >
                <X className="size-4" />
              </button>
            </div>
          </div>

          {/* Panel Quản lý thể loại tùy chỉnh (`user_categories`) — tự động mở gọn cho user mới chưa có thể loại nào */}
          {(isCategoryManagerOpen ||
            (userCategories.length === 0 && Boolean(onCreateCategory))) && (
            <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3.5">
              <div className="mb-2.5 flex items-center justify-between gap-2">
                <div>
                  <h3 className="text-xs font-semibold text-[var(--text-primary)]">
                    {userCategories.length === 0
                      ? 'Tạo bộ thể loại riêng cho rạp phim của bạn'
                      : 'Quản lý bộ thể loại riêng của bạn'}
                  </h3>
                  <p className="text-[11px] text-[var(--text-secondary)]">
                    {userCategories.length === 0
                      ? 'Bạn chưa có thể loại nào. Hãy tự gõ tên thể loại muốn phân loại hoặc bấm nhanh vào các gợi ý bên dưới.'
                      : 'Tạo, đổi tên hoặc xóa nhãn tùy ý (Anime, Gaming, Review Phim, Âm nhạc...). Thanh lọc ngoài rạp phim sẽ tự cập nhật theo các nhãn này.'}
                  </p>
                </div>
                {userCategories.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setIsCategoryManagerOpen(false)}
                    aria-label="Đóng quản lý thể loại"
                    className="rounded-lg p-1 text-[var(--text-secondary)] hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)] cursor-pointer"
                  >
                    <X className="size-3.5" />
                  </button>
                )}
              </div>

              {/* Form thêm thể loại mới */}
              {onCreateCategory && (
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
                      }
                    } finally {
                      setIsMutatingCategory(false);
                    }
                  }}
                  className="mb-3 flex flex-wrap items-center gap-2"
                >
                  <Input
                    value={newCategoryName}
                    onChange={(e) => setNewCategoryName(e.target.value)}
                    placeholder="Tên thể loại mới (vd: Anime, Gaming, Vlog, Âm nhạc...)"
                    maxLength={40}
                    disabled={isMutatingCategory}
                    className="h-8 min-w-[200px] flex-1 rounded-lg border-[var(--border-subtle)] bg-[var(--bg-surface)] text-xs text-[var(--text-primary)]"
                  />
                  <div
                    role="radiogroup"
                    aria-label="Chọn màu nhãn"
                    className="flex items-center gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1"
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
                          className={`flex size-5 items-center justify-center rounded-full transition-transform cursor-pointer ${
                            selected
                              ? 'scale-110 ring-2 ring-[var(--accent-primary)] ring-offset-1 ring-offset-[var(--bg-surface)]'
                              : 'opacity-75 hover:opacity-100'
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
                    className="h-8 rounded-lg bg-[var(--accent-primary)] px-3 text-xs font-medium text-[var(--accent-foreground)] cursor-pointer"
                  >
                    {isMutatingCategory ? (
                      <Loader2 className="mr-1 size-3.5 animate-spin" />
                    ) : (
                      <Plus className="mr-1 size-3.5" />
                    )}
                    <span>Thêm nhãn</span>
                  </Button>
                </form>
              )}

              {/* Gợi ý nhanh 1 chạm khi user mới chưa có thể loại nào */}
              {userCategories.length === 0 && onCreateCategory && (
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-[11px] font-medium text-[var(--text-secondary)]">
                    Gợi ý chọn nhanh:
                  </span>
                  {SUGGESTED_NEW_USER_CATEGORIES.map((sug) => {
                    const preset = CATEGORY_COLOR_PRESETS[sug.color];
                    return (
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
                        className="inline-flex h-7 items-center gap-1.5 rounded-lg border border-dashed border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 text-[11px] font-medium text-[var(--text-secondary)] transition-colors hover:border-[var(--accent-primary)]/60 hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)] cursor-pointer disabled:opacity-60"
                      >
                        <span
                          className={`size-2 shrink-0 rounded-full ${preset.dotClass}`}
                        />
                        <span>+ {sug.name}</span>
                      </button>
                    );
                  })}
                </div>
              )}

              {/* Danh sách thể loại hiện có */}
              {userCategories.length > 0 && (
              <div className="flex flex-wrap items-center gap-2">
                {userCategories.map((cat) => {
                  const style = getCategoryBadgeStyle(cat.name, cat.color);
                  const isEditing = editingCategoryId === cat.id;

                  if (isEditing && onUpdateCategory) {
                    return (
                      <form
                        key={cat.id}
                        onSubmit={async (e) => {
                          e.preventDefault();
                          const trimmed = editingCategoryName.trim();
                          if (!trimmed || isMutatingCategory) return;
                          setIsMutatingCategory(true);
                          try {
                            const ok = await onUpdateCategory(
                              cat.id,
                              trimmed,
                              editingCategoryColor,
                            );
                            if (ok) {
                              setEditingCategoryId(null);
                            }
                          } finally {
                            setIsMutatingCategory(false);
                          }
                        }}
                        className="flex flex-wrap items-center gap-1.5 rounded-lg border border-[var(--accent-primary)] bg-[var(--bg-surface)] px-2 py-1"
                      >
                        <input
                          type="text"
                          value={editingCategoryName}
                          onChange={(e) =>
                            setEditingCategoryName(e.target.value)
                          }
                          maxLength={40}
                          autoFocus
                          className="h-6 w-28 rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1.5 text-xs text-[var(--text-primary)] outline-none"
                        />
                        <div className="flex items-center gap-0.5">
                          {CATEGORY_COLOR_KEYS.map((ck) => (
                            <button
                              key={ck}
                              type="button"
                              onClick={() => setEditingCategoryColor(ck)}
                              aria-label={`Đổi màu ${ck}`}
                              className={`flex size-4 items-center justify-center rounded-full cursor-pointer ${
                                editingCategoryColor === ck
                                  ? 'ring-1 ring-[var(--accent-primary)]'
                                  : 'opacity-70'
                              }`}
                            >
                              <span
                                className={`size-2.5 rounded-full ${CATEGORY_COLOR_PRESETS[ck].dotClass}`}
                              />
                            </button>
                          ))}
                        </div>
                        <button
                          type="submit"
                          disabled={isMutatingCategory}
                          aria-label="Lưu thay đổi"
                          className="rounded p-1 text-emerald-500 hover:bg-emerald-500/15 cursor-pointer"
                        >
                          <Check className="size-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => setEditingCategoryId(null)}
                          aria-label="Hủy sửa"
                          className="rounded p-1 text-[var(--text-secondary)] hover:bg-[var(--bg-elevated)] cursor-pointer"
                        >
                          <X className="size-3.5" />
                        </button>
                      </form>
                    );
                  }

                  return (
                    <div
                      key={cat.id}
                      className={`inline-flex h-8 items-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium ${style.badgeClass}`}
                    >
                      <span
                        className={`size-2 shrink-0 rounded-full ${style.dotClass}`}
                      />
                      <span>{cat.name}</span>
                      {onUpdateCategory && (
                        <button
                          type="button"
                          disabled={isMutatingCategory}
                          onClick={() => {
                            setEditingCategoryId(cat.id);
                            setEditingCategoryName(cat.name);
                            setEditingCategoryColor(
                              CATEGORY_COLOR_KEYS.includes(
                                cat.color as CategoryColorKey,
                              )
                                ? (cat.color as CategoryColorKey)
                                : 'violet',
                            );
                          }}
                          title={`Đổi tên hoặc màu cho "${cat.name}"`}
                          className="ml-0.5 rounded p-0.5 opacity-75 hover:bg-black/15 hover:opacity-100 cursor-pointer"
                        >
                          <Pencil className="size-3" />
                        </button>
                      )}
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
                          className="rounded p-0.5 opacity-75 hover:bg-rose-500/20 hover:text-rose-400 hover:opacity-100 cursor-pointer"
                        >
                          <Trash2 className="size-3" />
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
              )}
            </div>
          )}

          {/* Thanh tiến độ tổng trực quan khi chạy Đồng bộ toàn bộ kho phim */}
          {fullLibrarySyncProgress && (
            <div className="rounded-xl border border-[var(--accent-primary)]/35 bg-[var(--accent-soft)] px-3.5 py-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <div className="flex min-w-0 items-center gap-2 font-medium text-[var(--text-primary)]">
                  <Loader2 className="size-3.5 shrink-0 animate-spin text-[var(--accent-primary)]" />
                  <span className="truncate">
                    Đang đồng bộ kênh {fullLibrarySyncProgress.currentIndex}/
                    {fullLibrarySyncProgress.totalChannels}:{' '}
                    <strong>{fullLibrarySyncProgress.channelTitle}</strong> (
                    {fullLibrarySyncProgress.phaseLabel}) — Đã xử lý{' '}
                    {fullLibrarySyncProgress.processedCount} video
                    {fullLibrarySyncProgress.newCount > 0
                      ? ` (+${fullLibrarySyncProgress.newCount} tập mới)`
                      : ''}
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
              <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-[var(--bg-canvas)]">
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
        </div>

        {/* Nội dung 2 cột */}
        <div className="grid min-h-0 flex-1 grid-cols-1 divide-y divide-[var(--border-subtle)] lg:grid-cols-2 lg:divide-x lg:divide-y-0">
          {/* CỘT TRÁI: Danh sách kênh đồng bộ từ YouTube */}
          <div className="flex min-h-0 flex-col p-5">
            <div className="mb-3 flex items-center justify-between gap-2">
              <h3 className="text-sm font-semibold text-[var(--text-primary)]">
                1. Kênh đồng bộ từ YouTube ({channels.length})
              </h3>
              <span className="text-xs text-[var(--text-secondary)]">
                subscriptions.list
              </span>
            </div>

            <div className="relative mb-3">
              <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-[var(--text-secondary)]" />
              <Input
                type="search"
                value={drawerSearch}
                onChange={(e) => setDrawerSearch(e.target.value)}
                placeholder="Tìm kênh đã đồng bộ theo tên hoặc @handle..."
                className="h-10 rounded-xl border-[var(--border-subtle)] bg-[var(--bg-canvas)] pl-9 text-sm text-[var(--text-primary)]"
              />
            </div>

            {/* Mục Gợi ý kênh Anime Bản Quyền Miễn Phí (Nhiều Movie Chiếu Rạp) */}
            {onQuickAddChannel && (
              <div className="mb-3 rounded-xl border border-amber-500/30 bg-[var(--bg-canvas)] p-3">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 text-xs font-semibold text-[var(--text-primary)]">
                    <Clapperboard className="size-3.5 shrink-0 text-amber-500 dark:text-amber-400" />
                    <span>
                      Gợi ý kênh Anime Bản Quyền Miễn Phí (Nhiều Movie Chiếu Rạp)
                    </span>
                  </div>
                </div>

                {/* Ô nhập @handle hoặc URL kênh để thêm trực tiếp */}
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    const val = quickAddInput.trim();
                    if (!val || Boolean(quickAddingHandle)) return;
                    void onQuickAddChannel(val, undefined, ['HH2D']);
                  }}
                  className="mt-2 flex items-center gap-1.5"
                >
                  <Input
                    type="text"
                    value={quickAddInput}
                    onChange={(e) => setQuickAddInput(e.target.value)}
                    placeholder="Nhập @handle hoặc URL kênh (vd: @MuseVietNam)..."
                    className="h-8 flex-1 rounded-lg border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 text-xs text-[var(--text-primary)]"
                  />
                  <Button
                    type="submit"
                    disabled={!quickAddInput.trim() || Boolean(quickAddingHandle)}
                    className="h-8 shrink-0 rounded-lg bg-[var(--accent-primary)] px-2.5 text-xs font-semibold text-[var(--accent-foreground)] hover:opacity-90 cursor-pointer"
                  >
                    {quickAddingHandle &&
                    quickAddingHandle.toLowerCase() ===
                      quickAddInput.trim().toLowerCase() ? (
                      <Loader2 className="mr-1 size-3 animate-spin" />
                    ) : (
                      <Plus className="mr-1 size-3" />
                    )}
                    <span>Thêm kênh</span>
                  </Button>
                </form>

                {/* Danh sách 3 kênh Anime Bản Quyền Chính Hãng */}
                <div className="mt-2.5 grid grid-cols-1 gap-1.5">
                  {LICENSED_ANIME_CHANNELS.map((item) => {
                    const matchedExisting = channels.find((ch) => {
                      const titleLower = ch.title.toLowerCase();
                      const customLower = (ch.custom_url || '').toLowerCase();
                      return item.matchKeywords.some(
                        (kw) =>
                          titleLower.includes(kw) || customLower.includes(kw),
                      );
                    });
                    const isAlreadyActive = Boolean(
                      matchedExisting?.is_selected,
                    );
                    const isThisAdding =
                      quickAddingHandle === item.handle ||
                      (matchedExisting &&
                        busyChannelId === matchedExisting.channel_id);

                    return (
                      <div
                        key={item.handle}
                        className="flex items-center justify-between gap-2.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-2"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5">
                            <span className="truncate text-xs font-semibold text-[var(--text-primary)]">
                              {item.title}
                            </span>
                            <span className="shrink-0 rounded bg-[var(--bg-elevated)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--text-secondary)]">
                              {item.handle}
                            </span>
                          </div>
                          <p className="truncate text-[11px] text-[var(--text-secondary)]">
                            {item.subtitle}
                          </p>
                        </div>

                        {isAlreadyActive ? (
                          <span className="inline-flex h-7 shrink-0 items-center gap-1 rounded-lg border border-emerald-500/35 bg-emerald-500/12 px-2.5 text-[11px] font-semibold text-emerald-600 dark:text-emerald-400">
                            <Check className="size-3" />
                            <span>Đã bật</span>
                          </span>
                        ) : (
                          <button
                            type="button"
                            disabled={
                              Boolean(isThisAdding) ||
                              Boolean(quickAddingHandle)
                            }
                            onClick={() => {
                              setQuickAddInput(item.handle);
                              if (matchedExisting) {
                                onToggleChannel(
                                  matchedExisting.channel_id,
                                  true,
                                );
                              } else {
                                void onQuickAddChannel(
                                  item.handle,
                                  item.title,
                                  item.defaultTags,
                                );
                              }
                            }}
                            className="inline-flex h-7 shrink-0 items-center gap-1 rounded-lg bg-[var(--accent-primary)] px-2.5 text-[11px] font-semibold text-[var(--accent-foreground)] transition-opacity hover:opacity-90 disabled:opacity-60 cursor-pointer"
                          >
                            {isThisAdding ? (
                              <>
                                <Loader2 className="size-3 animate-spin" />
                                <span>Đang đồng bộ...</span>
                              </>
                            ) : (
                              <>
                                <Plus className="size-3" />
                                <span>Thêm nhanh</span>
                              </>
                            )}
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            <div className="flex-1 overflow-y-auto pr-1">
              {filteredChannels.length === 0 ? (
                <div className="flex h-full min-h-[220px] flex-col items-center justify-center rounded-xl border border-dashed border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-6 text-center">
                  <Tv className="size-7 text-[var(--text-secondary)]" />
                  <p className="mt-2.5 text-sm font-medium text-[var(--text-primary)]">
                    Chưa có kênh YouTube nào được đồng bộ
                  </p>
                  <p className="mt-1 max-w-xs text-xs text-[var(--text-secondary)]">
                    Bấm nút &ldquo;Đồng bộ kênh từ YouTube&rdquo; ở góc trên để
                    kéo danh sách kênh đăng ký của bạn về đây.
                  </p>
                </div>
              ) : (
                <div className="flex flex-col gap-2">
                  {filteredChannels.map((ch) => {
                    const isBusy = busyChannelId === ch.channel_id;
                    return (
                      <div
                        key={ch.channel_id}
                        className="flex items-center justify-between gap-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3"
                      >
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

                        <div className="flex items-center gap-2">
                          {isBusy && (
                            <Loader2 className="size-4 animate-spin text-[var(--accent-primary)]" />
                          )}
                          <Switch
                            checked={ch.is_selected}
                            disabled={isBusy}
                            onCheckedChange={(checked) =>
                              onToggleChannel(ch.channel_id, checked)
                            }
                            aria-label={`Kích hoạt kênh ${ch.title}`}
                          />
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>

          {/* CỘT PHẢI: Danh sách kênh đang kích hoạt + Cụm 3 nút Pill Multi-Tag */}
          <div className="flex min-h-0 flex-col p-5">
            <div className="mb-3 flex items-center justify-between gap-2">
              <h3 className="text-sm font-semibold text-[var(--text-primary)]">
                2. Kênh đang kích hoạt trên AniSub ({activeChannels.length})
              </h3>
              <span className="inline-flex items-center gap-1 text-xs text-emerald-500 dark:text-emerald-400">
                <Radio className="size-3" />
                <span>Multi-Tag + AI</span>
              </span>
            </div>

            <div className="flex-1 overflow-y-auto pr-1">
              {activeChannels.length === 0 ? (
                <div className="flex h-full min-h-[220px] flex-col items-center justify-center rounded-xl border border-dashed border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-6 text-center">
                  <Radio className="size-7 text-[var(--text-secondary)]" />
                  <p className="mt-2.5 text-sm font-medium text-[var(--text-primary)]">
                    Chưa kích hoạt kênh nào
                  </p>
                  <p className="mt-1 max-w-xs text-xs text-[var(--text-secondary)]">
                    Gạt công tắc ở cột bên trái để đưa kênh vào rạp phim AniSub
                    và chọn 1 hoặc nhiều thể loại cho kênh.
                  </p>
                </div>
              ) : (
                <div className="flex flex-col gap-2.5">
                  {activeChannels.map((ch) => {
                    const isBusy = busyChannelId === ch.channel_id;
                    const isMultiTag = ch.genre_tags.length >= 2;

                    return (
                      <div
                        key={ch.channel_id}
                        className="flex flex-col gap-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3.5"
                      >
                        <div className="flex items-center justify-between gap-3">
                          <div className="flex min-w-0 flex-1 items-center gap-2.5">
                            {ch.thumbnail_url ? (
                              <Image
                                src={ch.thumbnail_url}
                                alt={ch.title}
                                width={32}
                                height={32}
                                className="size-8 shrink-0 rounded-full border border-[var(--border-subtle)] object-cover"
                              />
                            ) : (
                              <div className="flex size-8 shrink-0 items-center justify-center rounded-full bg-[var(--bg-elevated)] text-[var(--text-secondary)]">
                                <Tv className="size-3.5" />
                              </div>
                            )}
                            <div className="min-w-0 flex-1">
                              <p className="truncate text-sm font-medium text-[var(--text-primary)]">
                                {ch.title}
                              </p>
                              <div className="mt-0.5 flex flex-wrap items-center gap-2 text-[11px] text-[var(--text-secondary)]">
                                <span>WebSub: {ch.websub_status}</span>
                                {ch.genre_tags.length === 0 ? (
                                  <span className="inline-flex items-center rounded border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-1.5 py-0.5 font-medium text-[var(--text-secondary)]">
                                    Nhãn Chung (chưa chọn thể loại)
                                  </span>
                                ) : isMultiTag ? (
                                  <span className="inline-flex items-center gap-1 rounded bg-violet-500/15 px-1.5 py-0.5 font-medium text-[var(--ai-accent)]">
                                    <Sparkles className="size-3" />
                                    <span>
                                      Gemini AI phân loại giữa {ch.genre_tags.length} nhãn
                                    </span>
                                  </span>
                                ) : (
                                  <span className="inline-flex items-center rounded border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-1.5 py-0.5 font-medium text-[var(--text-secondary)]">
                                    Gán trực tiếp 1 nhãn (0 tốn AI)
                                  </span>
                                )}
                              </div>
                            </div>
                          </div>

                          <div className="flex items-center gap-2">
                            {isBusy && (
                              <Loader2 className="size-4 animate-spin text-[var(--accent-primary)]" />
                            )}
                            <Switch
                              checked={ch.is_selected}
                              disabled={isBusy}
                              onCheckedChange={(checked) =>
                                onToggleChannel(ch.channel_id, checked)
                              }
                              aria-label={`Tắt kênh ${ch.title}`}
                            />
                          </div>
                        </div>

                        {/* Cụm nút Pill thể loại động (từ user_categories) + Nút Đồng bộ đủ video / Quét AI lại */}
                        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-subtle)] pt-2.5">
                          <div
                            role="group"
                            aria-label={`Chọn thể loại cho kênh ${ch.title}`}
                            className="flex flex-wrap items-center gap-2"
                          >
                            {userCategories.map((cat) => {
                              const isSelectedTag = ch.genre_tags.some(
                                (t) => t.toLowerCase() === cat.name.toLowerCase(),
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
                                  className={`inline-flex h-8 items-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium transition-colors cursor-pointer disabled:opacity-60 ${
                                    isSelectedTag
                                      ? `${style.badgeClass} ring-1 ring-current`
                                      : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)]'
                                  }`}
                                >
                                  {isSelectedTag ? (
                                    <Check className="size-3.5 shrink-0" />
                                  ) : (
                                    <span
                                      className={`size-2 shrink-0 rounded-full ${style.dotClass}`}
                                    />
                                  )}
                                  <span>{style.label}</span>
                                </button>
                              );
                            })}
                          </div>

                          <div className="flex flex-wrap items-center gap-1.5">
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
                              title="Đồng bộ trọn vẹn toàn bộ video từ Tập 1 đến Tập mới nhất cho kênh này"
                              className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 text-xs font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-elevated)] disabled:opacity-60 cursor-pointer"
                            >
                              {isBusy && activeChannelAction === 'load_more' ? (
                                <Loader2 className="size-3.5 animate-spin text-[var(--accent-primary)]" />
                              ) : (
                                <History className="size-3.5 text-[var(--accent-primary)]" />
                              )}
                              <span>
                                {isBusy &&
                                channelSyncProgress?.channelId === ch.channel_id
                                  ? `Đang đồng bộ tập cũ: đã kéo ${channelSyncProgress.fetchedCount} video...`
                                  : isBusy && activeChannelAction === 'load_more'
                                    ? 'Đang vét lịch sử tập...'
                                    : 'Đồng bộ toàn bộ lịch sử tập'}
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
                                title="Chạy lại Gemini Vision (1 đại diện / 1 Series) cho toàn bộ video của kênh này"
                                className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-[var(--ai-accent)]/40 bg-violet-500/10 px-2.5 text-xs font-medium text-[var(--ai-accent)] transition-colors hover:bg-violet-500/20 disabled:opacity-60 cursor-pointer"
                              >
                                {isBusy && activeChannelAction === 'reclassify' ? (
                                  <Loader2 className="size-3.5 animate-spin" />
                                ) : (
                                  <Sparkles className="size-3.5" />
                                )}
                                <span>
                                  {isBusy && activeChannelAction === 'reclassify'
                                    ? 'Đang quét AI...'
                                    : 'Quét AI lại'}
                                </span>
                              </button>
                            )}
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        </div>
      </aside>
    </div>
  );
}
