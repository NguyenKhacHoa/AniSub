'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  X,
  Link2,
  Bookmark,
  Loader2,
  Check,
  Copy,
  Sparkles,
  Film,
  AlertTriangle,
  CheckCircle2,
  RefreshCw,
  SlidersHorizontal,
} from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import type {
  ChannelWithSelection,
  CinemaVideoItem,
  UserCategoryItem,
} from '@/types/workspace';

export interface FacebookImportReport {
  totalSubmitted: number;
  importedCount: number;
  primarySeriesTitle: string | null;
  unitLabel: 'Mùa' | 'Phần' | 'Tập';
  failedLinks: Array<{ url: string; reason: string }>;
  duplicateLabels: Array<{ label: string; count: number }>;
  missingNumbers: number[];
  seriesReports?: Array<{
    seriesTitle: string;
    totalEpisodes: number;
    unitLabel: 'Mùa' | 'Phần' | 'Tập';
    duplicateLabels: Array<{ label: string; count: number }>;
    missingNumbers: number[];
  }>;
}

interface FacebookImportModalProps {
  open: boolean;
  onClose: () => void;
  onOpenOrganizer?: () => void;
  existingSeriesTitles: string[];
  userCategories: UserCategoryItem[];
  defaultSeriesTitle?: string;
  onImported: (payload: {
    channels?: ChannelWithSelection[];
    videos?: CinemaVideoItem[];
  }) => void;
}

type ModalTab = 'paste' | 'bookmarklet';

interface ParsedFacebookImportItem {
  url: string;
  title?: string;
  thumbnail?: string;
  author?: string;
  durationSeconds?: number;
  durationText?: string;
}

interface ParsedFacebookInputResult {
  items: ParsedFacebookImportItem[];
  embeddedSeriesTitle?: string;
  isClipboardPayload: boolean;
}

/**
 * Phân tích nội dung dán hàng loạt từ textarea:
 * 1) Ưu tiên nhận diện chuỗi JSON dự phòng từ Bookmarklet (`ANISUB_FB_IMPORT:{...}`).
 * 2) Nếu không, phân tích từng dòng URL thuần hoặc dạng "Mùa 1 - 4: https://www.facebook.com/...".
 */
function parseBulkFacebookInput(rawText: string): ParsedFacebookInputResult {
  const trimmed = rawText.trim();
  const prefixIdx = trimmed.indexOf('ANISUB_FB_IMPORT:');
  if (prefixIdx !== -1) {
    const jsonPart = trimmed.slice(prefixIdx + 'ANISUB_FB_IMPORT:'.length).trim();
    try {
      const parsed = JSON.parse(jsonPart) as
        | { items?: ParsedFacebookImportItem[]; targetSeriesTitle?: string }
        | ParsedFacebookImportItem[];
      const rawItems = Array.isArray(parsed) ? parsed : parsed?.items;
      const embeddedSeriesTitle =
        !Array.isArray(parsed) && typeof parsed?.targetSeriesTitle === 'string'
          ? parsed.targetSeriesTitle.trim() || undefined
          : undefined;
      if (Array.isArray(rawItems)) {
        const cleanItems = rawItems.filter(
          (it): it is ParsedFacebookImportItem =>
            Boolean(it && typeof it.url === 'string' && it.url.trim().length > 0),
        );
        if (cleanItems.length > 0) {
          return {
            items: cleanItems,
            embeddedSeriesTitle,
            isClipboardPayload: true,
          };
        }
      }
    } catch {
      // Fall back to line-by-line URL extraction below
    }
  }

  const lines = rawText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  const items: ParsedFacebookImportItem[] = [];
  for (const line of lines) {
    const urlMatch = line.match(
      /(https?:\/\/(?:www\.|m\.|web\.)?(?:facebook\.com|fb\.watch)\/[^\s|]+)/i,
    );
    if (!urlMatch?.[1]) continue;
    const url = urlMatch[1].replace(/[),.;]+$/, '');
    const titlePart = line
      .replace(urlMatch[0], '')
      .replace(/^[\s|–—-]+|[\s|–—-]+$/g, '')
      .trim();
    items.push({
      url,
      title: titlePart || undefined,
    });
  }
  return { items, isClipboardPayload: false };
}

/**
 * Tạo chuỗi mã JavaScript Bookmarklet vượt 100% CSP (connect-src) của Facebook bằng cơ chế
 * Direct Tab Handoff (#fb_import=...) + Clipboard Fallback (ANISUB_FB_IMPORT:...).
 * KHÔNG gọi fetch() từ facebook.com nên không bao giờ bị lỗi "Failed to fetch".
 */
function buildFacebookBookmarkletCode(origin: string): string {
  const safeOrigin = JSON.stringify(origin);
  const fnBody = `(()=>{var showToast=function(msg,isErr){var el=document.createElement('div');el.textContent=msg;el.style.cssText='position:fixed;bottom:24px;right:24px;z-index:2147483647;max-width:380px;padding:12px 16px;border-radius:12px;font:600 13px/1.4 system-ui,sans-serif;color:#fff;box-shadow:0 12px 30px rgba(0,0,0,.45);background:'+(isErr?'#e11d48':'#059669');document.body.appendChild(el);setTimeout(function(){el.remove();},6000);};Array.from(document.querySelectorAll('div[role="button"],span[role="button"]')).forEach(function(b){var txt=(b.textContent||'').trim().toLowerCase();if(txt==='xem thêm'||txt==='see more'){try{b.click();}catch(e){}}});setTimeout(function(){var cleanUrl=function(u){try{var p=new URL(u,location.origin);var keepV=p.searchParams.get('v');p.search='';if(keepV)p.searchParams.set('v',keepV);p.hash='';return p.toString();}catch(e){return u;}};var pageAuthor=(document.querySelector('h1')&&document.querySelector('h1').textContent||'').replace(/\\s+/g,' ').trim()||document.title.replace(/\\s*\\|\\s*Facebook$/i,'').trim();var readDur=function(root){var v=root&&root.querySelector('video');if(v&&v.duration&&isFinite(v.duration)&&v.duration>10)return{durationSeconds:Math.floor(v.duration)};var txt=(root&&root.textContent||'');var m=txt.match(/\\b(\\d{1,2}:\\d{2}(?::\\d{2})?)\\b/);return m?{durationText:m[1]}:{};};var seen=new Set();var items=[];if(/(videos|watch|reel|posts|share\\/v)/i.test(location.href)){var cur=cleanUrl(location.href);seen.add(cur);var ogImg=document.querySelector('meta[property="og:image"]');var mainCap=(document.querySelector('[data-ad-preview="message"]')&&document.querySelector('[data-ad-preview="message"]').textContent||document.title).replace(/\\s*\\|\\s*Facebook$/i,'').replace(/\\s+/g,' ').trim();var durMain=readDur(document);items.push(Object.assign({url:cur,title:mainCap.slice(0,220),thumbnail:(ogImg&&ogImg.content)||'',author:pageAuthor.slice(0,80)},durMain));}var anchors=Array.from(document.querySelectorAll('a[href*="/videos/"],a[href*="/watch/"],a[href*="/reel/"],a[href*="/posts/"],a[href*="/share/v/"]'));anchors.forEach(function(a){try{var href=cleanUrl(a.href);if(!href||seen.has(href))return;seen.add(href);var card=a.closest('[role="article"]')||a.closest('div[data-pagelet]')||a.parentElement;var t=(a.getAttribute('aria-label')||a.textContent||'').replace(/\\s+/g,' ').trim();if(!t||t.length<4){t=(card&&card.textContent||'').replace(/\\s+/g,' ').trim().slice(0,220);}var imgEl=(a.querySelector('img')||(card&&card.querySelector('img[src*="fbcdn"],img[src*="scontent"]')));var thumb=(imgEl&&imgEl.src&&imgEl.src.indexOf('http')===0)?imgEl.src:'';var authorEl=card&&card.querySelector('h2,h3,strong');var author=(authorEl&&authorEl.textContent||'').replace(/\\s+/g,' ').trim()||pageAuthor;var dur=readDur(card||a);items.push(Object.assign({url:href,title:t.slice(0,220),thumbnail:thumb,author:author.slice(0,80)},dur));}catch(e){}});if(!items.length){showToast('AniSub: Không tìm thấy link video Facebook nào trên trang này.',true);return;}var series=window.prompt('AniSub tìm thấy '+items.length+' video Facebook.\\nBỏ trống để AniSub tự nhận diện tên phim & gom tập (hoặc nhập tên bộ phim để ghi đè):','');if(series===null)return;var payload={items:items,targetSeriesTitle:series.trim()||undefined};var jsonStr=JSON.stringify(payload);var clipText='ANISUB_FB_IMPORT:'+jsonStr;try{if(navigator.clipboard&&navigator.clipboard.writeText){navigator.clipboard.writeText(clipText).catch(function(){});}}catch(e){}var enc=encodeURIComponent(jsonStr);var targetUrl=enc.length<6000?(${safeOrigin}+'/#fb_import='+enc):(${safeOrigin}+'/#fb_import_clipboard=1');var win=window.open(targetUrl,'_blank');if(!win){showToast('AniSub: Trình duyệt chặn mở tab mới! Đã sao chép '+items.length+' video vào Clipboard — hãy mở AniSub và dán (Ctrl+V) vào + Nhập Link FB.',true);return;}if(enc.length<6000){showToast('AniSub: Đã chuyển '+items.length+' video sang tab AniSub để tự động lưu & gom bộ!',false);}else{showToast('AniSub: Lô '+items.length+' video đã được sao chép vào Clipboard — dán (Ctrl+V) vào ô Nhập Link FB ở tab vừa mở!',false);}},180);})();`;
  return `javascript:${encodeURIComponent(fnBody)}`;
}

export function FacebookImportModal({
  open,
  onClose,
  onOpenOrganizer,
  existingSeriesTitles,
  userCategories,
  defaultSeriesTitle = '',
  onImported,
}: FacebookImportModalProps) {
  const [activeTab, setActiveTab] = useState<ModalTab>('paste');
  const [rawUrlsText, setRawUrlsText] = useState('');
  const [seriesInputOverride, setSeriesInputOverride] = useState<{
    base: string;
    value: string;
  } | null>(null);
  const targetSeriesTitle =
    seriesInputOverride && seriesInputOverride.base === defaultSeriesTitle
      ? seriesInputOverride.value
      : defaultSeriesTitle;
  const setTargetSeriesTitle = (val: string) =>
    setSeriesInputOverride({ base: defaultSeriesTitle, value: val });

  const [selectedCategory, setSelectedCategory] = useState('');
  const [isImporting, setIsImporting] = useState(false);
  const [importReport, setImportReport] = useState<FacebookImportReport | null>(
    null,
  );

  const [copiedCode, setCopiedCode] = useState(false);
  const bookmarkletAnchorRef = useRef<HTMLAnchorElement>(null);

  const handleCloseModal = () => {
    setImportReport(null);
    onClose();
  };

  useEffect(() => {
    if (!open) return;
    function handleEsc(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        setImportReport(null);
        onClose();
      }
    }
    window.addEventListener('keydown', handleEsc);
    return () => window.removeEventListener('keydown', handleEsc);
  }, [open, onClose]);

  const parsedInput = useMemo(
    () => parseBulkFacebookInput(rawUrlsText),
    [rawUrlsText],
  );
  const parsedItems = parsedInput.items;

  const bookmarkletHref = useMemo(() => {
    if (typeof window === 'undefined') return '';
    return buildFacebookBookmarkletCode(window.location.origin);
  }, []);

  // Gán thuộc tính href javascript:... qua DOM ref để tránh cảnh báo bảo mật tĩnh của React
  useEffect(() => {
    if (bookmarkletAnchorRef.current && bookmarkletHref) {
      bookmarkletAnchorRef.current.setAttribute('href', bookmarkletHref);
    }
  }, [bookmarkletHref, activeTab, open]);

  if (!open) return null;

  const executeImport = async (
    itemsToImport: ParsedFacebookImportItem[],
    effectiveSeries?: string,
  ) => {
    if (itemsToImport.length === 0 || isImporting) return;

    setIsImporting(true);
    try {
      const res = await fetch('/api/videos/import-facebook', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          items: itemsToImport,
          targetSeriesTitle: effectiveSeries,
          category: selectedCategory || undefined,
        }),
      });
      const payload = (await res.json().catch(() => ({}))) as {
        importedCount?: number;
        summaryMessage?: string;
        warning?: string | null;
        report?: FacebookImportReport;
        channels?: ChannelWithSelection[];
        videos?: CinemaVideoItem[];
        error?: string;
      };

      if (!res.ok) {
        toast.error(payload.error || 'Không thể nhập video từ Facebook.');
        return;
      }

      onImported({ channels: payload.channels, videos: payload.videos });

      const rep = payload.report;
      const hasIssues = Boolean(
        rep &&
          (rep.failedLinks.length > 0 ||
            rep.duplicateLabels.length > 0 ||
            rep.missingNumbers.length > 0 ||
            rep.seriesReports?.some(
              (s) => s.duplicateLabels.length > 0 || s.missingNumbers.length > 0,
            )),
      );

      if (payload.warning) {
        toast.warning(payload.warning);
      } else {
        toast.success(
          payload.summaryMessage ||
            `Đã lưu thành công ${payload.importedCount ?? itemsToImport.length} tập phim từ Facebook!`,
        );
      }

      if (hasIssues && rep) {
        setImportReport(rep);
        setRawUrlsText(rep.failedLinks.map((f) => f.url).join('\n'));
      } else {
        setImportReport(null);
        setRawUrlsText('');
        onClose();
      }
    } catch {
      toast.error('Lỗi kết nối khi nhập danh sách link Facebook.');
    } finally {
      setIsImporting(false);
    }
  };

  const handleBulkImport = async (e: React.FormEvent) => {
    e.preventDefault();
    const effectiveSeriesTitle =
      targetSeriesTitle.trim() || parsedInput.embeddedSeriesTitle || undefined;
    await executeImport(parsedItems, effectiveSeriesTitle);
  };

  const handleRetryFailedLinks = async () => {
    if (!importReport || importReport.failedLinks.length === 0 || isImporting) {
      return;
    }
    const retryItems = importReport.failedLinks.map((f) => ({ url: f.url }));
    const effectiveSeriesTitle =
      targetSeriesTitle.trim() || importReport.primarySeriesTitle || undefined;
    await executeImport(retryItems, effectiveSeriesTitle);
  };

  const handleCopyBookmarklet = async () => {
    if (!bookmarkletHref) return;
    try {
      await navigator.clipboard.writeText(bookmarkletHref);
      setCopiedCode(true);
      toast.success('Đã sao chép mã Bookmarklet — dán vào URL của 1 dấu trang mới!');
      window.setTimeout(() => setCopiedCode(false), 2500);
    } catch {
      toast.error('Không thể sao chép vào clipboard.');
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Nhập nhanh tập phim từ Facebook"
      className="fixed inset-0 z-[60] flex items-center justify-center p-4"
    >
      <div
        onClick={handleCloseModal}
        className="absolute inset-0 bg-black/65 backdrop-blur-sm"
      />

      <div className="relative z-10 flex max-h-[90vh] w-full max-w-xl flex-col overflow-hidden rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] shadow-2xl">
        {/* Header */}
        <div className="flex items-center justify-between gap-3 border-b border-[var(--border-subtle)] px-5 py-3.5">
          <div className="flex items-center gap-2.5">
            <div className="flex size-8 items-center justify-center rounded-lg bg-blue-500/15 text-blue-400">
              <Film className="size-4" />
            </div>
            <div>
              <h2 className="text-sm font-semibold text-[var(--text-primary)]">
                Nhập nhanh tập phim từ Facebook
              </h2>
              <p className="text-[11px] text-[var(--text-secondary)]">
                Tự động lấy tiêu đề, ảnh bìa, tên Fanpage &amp; gom bộ theo mùa/tập
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={handleCloseModal}
            aria-label="Đóng cửa sổ nhập Facebook"
            className="flex size-8 items-center justify-center rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)] cursor-pointer"
          >
            <X className="size-4" />
          </button>
        </div>

        {/* 2 Tab chuyển đổi */}
        <div className="flex items-center gap-1 border-b border-[var(--border-subtle)] bg-[var(--bg-canvas)]/50 px-5 py-2.5">
          <button
            type="button"
            onClick={() => setActiveTab('paste')}
            className={`inline-flex h-8 items-center gap-1.5 rounded-lg px-3 text-xs font-medium transition-colors cursor-pointer ${
              activeTab === 'paste'
                ? 'bg-[var(--accent-primary)] text-[var(--accent-foreground)]'
                : 'text-[var(--text-secondary)] hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)]'
            }`}
          >
            <Link2 className="size-3.5" />
            <span>1. Dán danh sách link FB</span>
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('bookmarklet')}
            className={`inline-flex h-8 items-center gap-1.5 rounded-lg px-3 text-xs font-medium transition-colors cursor-pointer ${
              activeTab === 'bookmarklet'
                ? 'bg-[var(--accent-primary)] text-[var(--accent-foreground)]'
                : 'text-[var(--text-secondary)] hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)]'
            }`}
          >
            <Bookmark className="size-3.5" />
            <span>2. Bookmarklet 1-Click</span>
          </button>
        </div>

        {/* Nội dung Tab */}
        {activeTab === 'paste' ? (
          <form
            onSubmit={handleBulkImport}
            className="flex flex-col gap-3.5 overflow-y-auto p-5"
          >
            {/* Báo cáo chi tiết sau khi nhập (Link lỗi, Trùng nhãn, Khuyết mùa/tập) */}
            {importReport && (
              <div className="flex flex-col gap-2.5 rounded-xl border border-amber-500/40 bg-amber-500/10 p-3.5 text-xs">
                <div className="flex items-start justify-between gap-2">
                  <div className="flex items-center gap-2 font-semibold text-emerald-500 dark:text-emerald-400">
                    <CheckCircle2 className="size-4 shrink-0" />
                    <span>
                      Đã lưu {importReport.importedCount}/{importReport.totalSubmitted} tập
                      {importReport.primarySeriesTitle
                        ? ` vào bộ "${importReport.primarySeriesTitle}"`
                        : ''}
                    </span>
                  </div>
                </div>

                {importReport.missingNumbers.length > 0 && (
                  <div className="flex items-start gap-2 text-amber-600 dark:text-amber-300">
                    <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
                    <span>
                      <strong>
                        Thiếu {importReport.unitLabel}{' '}
                        {importReport.missingNumbers.join(', ')}
                      </strong>{' '}
                      trong dãy số của bộ phim — bạn có thể dán bù link ở ô bên dưới.
                    </span>
                  </div>
                )}

                {importReport.duplicateLabels.length > 0 && (
                  <div className="flex items-start gap-2 text-amber-600 dark:text-amber-300">
                    <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
                    <span>
                      <strong>Trùng nhãn:</strong>{' '}
                      {importReport.duplicateLabels
                        .map((d) => `${d.label} (${d.count} video)`)
                        .join(', ')}
                    </span>
                  </div>
                )}

                {importReport.failedLinks.length > 0 && (
                  <div className="flex flex-col gap-1.5 rounded-lg border border-rose-500/35 bg-rose-500/10 p-2.5">
                    <p className="font-semibold text-rose-500 dark:text-rose-300">
                      {importReport.failedLinks.length} link gặp lỗi / bị Facebook chặn quét:
                    </p>
                    <ul className="max-h-24 space-y-1 overflow-y-auto text-[11px] text-[var(--text-secondary)]">
                      {importReport.failedLinks.map((fl) => (
                        <li key={fl.url} className="truncate">
                          • <span className="font-mono">{fl.url}</span> — {fl.reason}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}

                <div className="flex flex-wrap items-center gap-2 pt-0.5">
                  {importReport.failedLinks.length > 0 && (
                    <Button
                      type="button"
                      size="sm"
                      disabled={isImporting}
                      onClick={() => void handleRetryFailedLinks()}
                      className="h-8 rounded-lg bg-rose-600 px-3 text-xs font-semibold text-white hover:bg-rose-500 cursor-pointer"
                    >
                      <RefreshCw
                        className={`mr-1.5 size-3.5 ${isImporting ? 'animate-spin' : ''}`}
                      />
                      <span>
                        Thử lại {importReport.failedLinks.length} link lỗi
                      </span>
                    </Button>
                  )}

                  {onOpenOrganizer && (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => {
                        handleCloseModal();
                        onOpenOrganizer();
                      }}
                      className="h-8 rounded-lg border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 text-xs font-medium text-[var(--text-primary)] cursor-pointer"
                    >
                      <SlidersHorizontal className="mr-1.5 size-3.5" />
                      <span>Mở Quản lý Bộ &amp; Tập</span>
                    </Button>
                  )}
                </div>
              </div>
            )}

            {/* Ô Dán danh sách link Facebook đặt lên ĐẦU TIÊN và nổi bật nhất */}
            <div>
              <div className="mb-1.5 flex items-center justify-between gap-2">
                <label className="text-xs font-semibold text-[var(--text-primary)]">
                  Dán danh sách link video FB hoặc mã ANISUB_FB_IMPORT
                </label>
                <span className="text-[11px] tabular-nums text-[var(--text-secondary)]">
                  {parsedInput.isClipboardPayload ? (
                    <span className="font-semibold text-emerald-500">
                      Đã nhận gói Bookmarklet ({parsedItems.length} video)
                    </span>
                  ) : (
                    <>
                      Đã nhận diện: <strong>{parsedItems.length}</strong> link hợp lệ
                    </>
                  )}
                </span>
              </div>
              <textarea
                rows={6}
                autoFocus
                value={rawUrlsText}
                onChange={(e) => setRawUrlsText(e.target.value)}
                disabled={isImporting}
                placeholder={`Chỉ cần dán link Facebook (/videos/, /watch/, /reel/, /share/v/, fb.watch):\nhttps://www.facebook.com/fanpage/videos/123456789\nhttps://www.facebook.com/watch/?v=987654321\n(Hoặc dán trực tiếp chuỗi ANISUB_FB_IMPORT:... từ Bookmarklet)`}
                className="w-full resize-none rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3 text-xs leading-relaxed text-[var(--text-primary)] placeholder:text-[var(--text-secondary)] outline-none focus:border-[var(--accent-primary)] disabled:opacity-60"
              />
            </div>

            {/* Tùy chọn nâng cao (Optional): Tên bộ phim & Thể loại */}
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label className="mb-1 block text-[11px] font-medium text-[var(--text-secondary)]">
                  Tên bộ phim (Tùy chọn — bỏ trống để tự lấy &amp; gom tập)
                </label>
                <Input
                  list="anisub-series-datalist"
                  value={targetSeriesTitle}
                  onChange={(e) => setTargetSeriesTitle(e.target.value)}
                  disabled={isImporting}
                  placeholder="Bỏ trống để hệ thống tự nhận diện..."
                  className="h-9 rounded-xl border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-xs text-[var(--text-primary)]"
                />
                <datalist id="anisub-series-datalist">
                  {existingSeriesTitles.slice(0, 120).map((title) => (
                    <option key={title} value={title} />
                  ))}
                </datalist>
              </div>

              <div>
                <label className="mb-1 block text-[11px] font-medium text-[var(--text-secondary)]">
                  Thể loại (Tùy chọn)
                </label>
                <select
                  value={selectedCategory}
                  onChange={(e) => setSelectedCategory(e.target.value)}
                  disabled={isImporting}
                  className="h-9 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 text-xs text-[var(--text-primary)] outline-none focus:border-[var(--accent-primary)]"
                >
                  <option value="">Tự kế thừa / Chưa phân loại</option>
                  {userCategories.map((cat) => (
                    <option key={cat.id || cat.name} value={cat.name}>
                      {cat.name}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {isImporting && (
              <div className="flex items-center gap-2 rounded-xl border border-[var(--accent-primary)]/35 bg-[var(--accent-soft)] px-3 py-2 text-xs font-medium text-[var(--accent-primary)]">
                <Loader2 className="size-3.5 shrink-0 animate-spin" />
                <span>
                  Đang tự động lấy tiêu đề, ảnh bìa và phân tích mùa/tập...
                </span>
              </div>
            )}

            <div className="flex items-center justify-end gap-2 pt-1">
              <Button
                type="button"
                variant="outline"
                onClick={onClose}
                disabled={isImporting}
                className="h-9 rounded-xl border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-4 text-xs text-[var(--text-primary)] cursor-pointer"
              >
                Hủy
              </Button>
              <Button
                type="submit"
                disabled={parsedItems.length === 0 || isImporting}
                className="h-9 rounded-xl bg-[var(--accent-primary)] px-4 text-xs font-semibold text-[var(--accent-foreground)] cursor-pointer"
              >
                {isImporting ? (
                  <>
                    <Loader2 className="mr-1.5 size-3.5 animate-spin" />
                    <span>Đang phân tích &amp; nhập...</span>
                  </>
                ) : (
                  <span>Nhập ngay ({parsedItems.length} link)</span>
                )}
              </Button>
            </div>
          </form>
        ) : (
          <div className="flex flex-col gap-4 p-5">
            <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-4">
              <p className="text-xs font-medium text-[var(--text-primary)]">
                Kéo thả nút bên dưới lên <strong>Thanh Dấu Trang (Bookmarks Bar)</strong> của trình duyệt:
              </p>

              <div className="mt-3 flex flex-wrap items-center gap-2.5">
                <a
                  ref={bookmarkletAnchorRef}
                  href="#bookmarklet"
                  onClick={(e) => {
                    e.preventDefault();
                    toast.info(
                      'Hãy giữ chuột và kéo nút này thả lên Thanh Dấu Trang (Ctrl+Shift+B để hiện thanh dấu trang).',
                    );
                  }}
                  draggable
                  className="inline-flex h-10 items-center gap-2 rounded-xl bg-[var(--accent-primary)] px-4 text-xs font-semibold text-[var(--accent-foreground)] shadow-sm transition-opacity hover:opacity-90 cursor-grab active:cursor-grabbing"
                >
                  <Sparkles className="size-3.5" />
                  <span>📥 Quét FB -&gt; AniSub</span>
                </a>

                <Button
                  type="button"
                  variant="outline"
                  onClick={() => void handleCopyBookmarklet()}
                  disabled={!bookmarkletHref}
                  className="h-10 rounded-xl border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 text-xs text-[var(--text-primary)] cursor-pointer"
                >
                  {copiedCode ? (
                    <Check className="mr-1.5 size-3.5 text-emerald-500" />
                  ) : (
                    <Copy className="mr-1.5 size-3.5" />
                  )}
                  <span>{copiedCode ? 'Đã sao chép' : 'Sao chép mã'}</span>
                </Button>
              </div>
            </div>

            <ol className="flex flex-col gap-2 text-xs text-[var(--text-secondary)]">
              <li>
                <strong className="text-[var(--text-primary)]">Bước 1:</strong>{' '}
                Nhấn <kbd className="rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1.5 py-0.5 font-mono text-[11px]">Ctrl + Shift + B</kbd> để hiện Thanh Dấu Trang, sau đó kéo nút{' '}
                <strong className="text-[var(--text-primary)]">📥 Quét FB -&gt; AniSub</strong> thả lên đó (nếu đã kéo bản cũ, hãy xóa bản cũ và kéo lại bản mới này).
              </li>
              <li>
                <strong className="text-[var(--text-primary)]">Bước 2:</strong>{' '}
                Mở tab Reel / Watch / Fanpage video trên Facebook (cuộn qua các tập bạn muốn lấy).
              </li>
              <li>
                <strong className="text-[var(--text-primary)]">Bước 3:</strong>{' '}
                Bấm vào dấu trang <strong className="text-[var(--text-primary)]">📥 Quét FB -&gt; AniSub</strong> — AniSub sẽ tự mở tab <strong className="text-[var(--text-primary)]">Kho Phim FB</strong> và tự động lưu toàn bộ tập phim qua <code className="rounded bg-[var(--bg-canvas)] px-1 py-0.5 text-[11px]">#fb_import</code> (vượt 100% CSP Facebook, đồng thời tự sao chép dự phòng vào Clipboard nếu lô phim quá lớn).
              </li>
            </ol>
          </div>
        )}
      </div>
    </div>
  );
}
