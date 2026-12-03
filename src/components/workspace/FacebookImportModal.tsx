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
  newEpisodesCount?: number;
  skippedExistingCount?: number;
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
  sourcePageUrl?: string;
  isClipboardPayload: boolean;
}

/**
 * Phân tích nội dung dán hàng loạt từ textarea:
 * 1) Ưu tiên nhận diện chuỗi JSON dự phòng từ Bookmarklet (`ANISUB_FB_IMPORT:{...}`).
 * 2) Nếu không, phân tích từng dòng URL thuần hoặc dạng "Mùa 1 - 4: https://www.facebook.com/...".
 */
export function parseBulkFacebookInput(
  rawText: string,
): ParsedFacebookInputResult {
  const trimmed = rawText.trim();
  const prefixIdx = trimmed.indexOf('ANISUB_FB_IMPORT:');
  if (prefixIdx !== -1) {
    const jsonPart = trimmed.slice(prefixIdx + 'ANISUB_FB_IMPORT:'.length).trim();
    try {
      const parsed = JSON.parse(jsonPart) as
        | {
            items?: ParsedFacebookImportItem[];
            targetSeriesTitle?: string;
            sourcePageUrl?: string;
          }
        | ParsedFacebookImportItem[];
      const rawItems = Array.isArray(parsed) ? parsed : parsed?.items;
      const embeddedSeriesTitle =
        !Array.isArray(parsed) && typeof parsed?.targetSeriesTitle === 'string'
          ? parsed.targetSeriesTitle.trim() || undefined
          : undefined;
      const sourcePageUrl =
        !Array.isArray(parsed) && typeof parsed?.sourcePageUrl === 'string'
          ? parsed.sourcePageUrl.trim() || undefined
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
            sourcePageUrl,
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
  const fbUrlRegex =
    /(https?:\/\/(?:[a-z0-9-]+\.)?(?:facebook\.com|fb\.com|fb\.watch)\/[^\s|]+)/gi;
  for (const line of lines) {
    const matches = Array.from(line.matchAll(fbUrlRegex));
    if (matches.length === 0) continue;
    let remainingTitle = line;
    for (const m of matches) {
      remainingTitle = remainingTitle.replace(m[0], ' ');
    }
    const titlePart = remainingTitle
      .replace(/^[\s|–—:-]+|[\s|–—:-]+$/g, '')
      .replace(/\s+/g, ' ')
      .trim();

    for (const m of matches) {
      const url = m[1].replace(/[),.;]+$/, '');
      items.push({
        url,
        title: titlePart || undefined,
      });
    }
  }
  return { items, isClipboardPayload: false };
}

/**
 * Tạo chuỗi mã JavaScript Bookmarklet 1 dòng duy nhất (minified, không xuống dòng) dùng cơ chế
 * Khoanh Vùng Quét Thông Minh (chống vơ nhầm video gợi ý & tên kênh rác "Đoạn chat") + Clipboard + Clean URL (`/?fb_clipboard=1`):
 * - Ưu tiên 1: Đang mở Modal/Dialog (`[role="dialog"]`) chứa link video -> chỉ quét bên trong dialog, để `thumbnail: ''` cho server tự fetch `og:image` riêng từng link.
 * - Ưu tiên 2: Đang ở trang 1 video (`/reel/<id>`, `/watch/?v=<id>`, `/videos/<id>`) -> nếu có bình luận tổng hợp >= 2 link thì quét đúng vùng bình luận (`thumbnail: ''`), ngược lại chỉ lấy đúng 1 video hiện tại (`location.href`), TUYỆT ĐỐI không quét cột gợi ý toàn trang.
 * - Ưu tiên 3: Trang danh sách `/videos` hoặc `/reels` của Fanpage -> chỉ quét trong `[role="main"]` và lọc sạch tên kênh rác (`Đoạn chat`, `Thông báo`, `Trang chủ`...).
 */
export function buildFacebookBookmarkletCode(origin: string): string {
  const safeOrigin = JSON.stringify(origin);
  const fnBody = `(()=>{var t=function(m,e){var d=document.createElement('div');d.textContent=m;d.style.cssText='position:fixed;bottom:24px;right:24px;z-index:2147483647;max-width:400px;padding:12px 16px;border-radius:12px;font:600 13px/1.4 system-ui,sans-serif;color:#fff;box-shadow:0 12px 30px rgba(0,0,0,.45);background:'+(e?'#e11d48':'#059669');document.body.appendChild(d);setTimeout(function(){d.remove();},6000);};var inView=function(el){if(!el||!el.getBoundingClientRect)return false;var r=el.getBoundingClientRect();return r.width>0&&r.height>0&&r.top>=-100&&r.top<window.innerHeight*0.8;};Array.from(document.querySelectorAll('div[role="button"],span[role="button"]')).forEach(function(b){if(!inView(b))return;var x=(b.textContent||'').trim().toLowerCase();if(x==='xem thêm'||x==='see more'){try{b.click();}catch(e){}}});setTimeout(function(){var JUNK=/^(?:\\(\\d+\\)\\s*)?facebook$|^(?:đoạn chat|doan chat|chats?|messenger|thông báo|thong bao|notifications?|trang chủ|trang chu|home|watch|reels?|videos?|bình luận|binh luan|comments?|menu|tìm kiếm|tim kiem|search|theo dõi|đang theo dõi|follow|following|đăng ký|đã xác minh|verified)$/i;var GEN=/^(?:tình báo hàng ngày|góc review|phim hay mỗi ngày|review phim|tóm tắt phim|tổng hợp|full bộ|vietsub|thuyết minh)$/i;var FBM=/^(?:[\\d.,]+\\s*(?:Tr|[KMB])?\\s*(?:lượt xem|views?|cảm xúc|reactions?|lượt thích|likes?|bình luận|comments?|lượt chia sẻ|shares?)\\s*[·•|–—,-]?\\s*)+/i;var isGen=function(s){var c=(s||'').replace(/[\\[\\]()【】]/g,' ').replace(/^[\\s:|–—\\-•·.,!?#@]+|[\\s:|–—\\-•·.,!?#@]+$/g,'').replace(/\\s+/g,' ').trim().toLowerCase();return !c||GEN.test(c);};var sm=function(s){var lines=(s||'').split(/\\r?\\n/);for(var i=0;i<lines.length;i++){var v=lines[i].replace(/\\s+/g,' ').trim();if(!v)continue;v=FBM.test(v)?v.replace(FBM,'').replace(/^[\\s|·•–—,-]+/,'').trim():v;if(!v||isGen(v))continue;return v;}return '';};var ca=function(s){var v=(s||'').replace(/(?:·|•|\\btheo dõi\\b|\\bđang theo dõi\\b|\\bđăng ký\\b|\\bđã xác minh\\b|\\bfollow(?:ing)?\\b|\\bverified\\b)/gi,' ').replace(/\\s+/g,' ').trim();return(!v||v.length<2||JUNK.test(v))?'':v.slice(0,80);};var cu=function(u){try{var p=new URL(u,location.origin);if(/^(?:l|lm)\\.facebook\\.com$/i.test(p.hostname)&&p.pathname.indexOf('/l.php')===0&&p.searchParams.get('u')){p=new URL(p.searchParams.get('u'));}var v=p.searchParams.get('v'),sf=p.searchParams.get('story_fbid'),id=p.searchParams.get('id');p.search='';if(v)p.searchParams.set('v',v);else if(sf){p.searchParams.set('story_fbid',sf);if(id)p.searchParams.set('id',id);}p.hash='';return p.toString();}catch(e){return u;}};var visEl=function(sel,root){return Array.from((root||document).querySelectorAll(sel)).find(inView)||null;};var pickAuthor=function(root){var cands=Array.from((root||document).querySelectorAll('h2 a,h3 a,strong a,a[role="link"]')).filter(function(a){if(!inView(a))return false;var h=a.getAttribute('href')||'';if(/(?:\\/reels?\\/|\\/videos\\/|\\/watch|video\\.php|\\/hashtag\\/|\\/photo\\/|\\/share\\/)/i.test(h))return false;return Boolean(ca(a.textContent));});if(cands.length>0)return ca(cands[0].textContent);var h1=visEl('h1',root||document);return ca(h1&&h1.textContent);};var rd=function(r){var v=visEl('video',r)||((r||document).querySelector('video'));if(v&&v.duration&&isFinite(v.duration)&&v.duration>10)return{durationSeconds:Math.floor(v.duration)};var m=(r&&r.textContent||'').match(/\\b(\\d{1,2}:\\d{2}(?::\\d{2})?)\\b/);return m?{durationText:m[1]}:{};};var SEL='a[href*="/reel/"],a[href*="/reels/"],a[href*="/videos/"],a[href*="/watch"],a[href*="video.php"],a[href*="/share/v/"],a[href*="/share/r/"],a[href*="/share/p/"],a[href*="fb.watch"],a[href*="fb.com/"],a[href*="l.facebook.com/l.php"],a[href*="lm.facebook.com/l.php"]';var FBVID=/(?:\\/reels?\\/\\d|\\/videos\\/[^?]*\\d|\\/watch\\/?\\?v=|video\\.php\\?v=|\\/share\\/[vrp]\\/|fb\\.watch\\/|fb\\.com\\/watch\\?v=)/i;var mainEl=visEl('[role="main"]')||document.querySelector('[role="main"]');var pageAuthor=pickAuthor(mainEl||document);var seen=new Set(),items=[];var addAnchor=function(a,fromDialog,fallbackPoster,ctxAuthor){try{var h=cu(a.href);if(!h||seen.has(h)||!FBVID.test(h))return;seen.add(h);var c=a.closest('[role="article"]')||a.parentElement;var tx=sm(a.getAttribute('aria-label')||a.textContent||'');if(!tx||tx.length<4||/^https?:/i.test(tx))tx=sm((c&&c.innerText||c&&c.textContent||'').slice(0,360)).slice(0,220);var th=fallbackPoster||'';if(!fromDialog){var im=a.querySelector('img')||(c&&c.querySelector('img[src*="fbcdn"],img[src*="scontent"]'));th=(im&&im.src&&im.src.indexOf('http')===0)?im.src:'';}var au=ctxAuthor||(fromDialog?pageAuthor:(pickAuthor(c)||pageAuthor));items.push(Object.assign({url:h,title:tx.slice(0,220),thumbnail:th,author:au},fromDialog?{}:rd(c||a)));}catch(e){}};var dialogs=Array.from(document.querySelectorAll('[role="dialog"]')).filter(function(el){return inView(el)&&el.querySelectorAll(SEL).length>0;});var isSingle=FBVID.test(location.href);if(dialogs.length>0){var dlg=dialogs[dialogs.length-1];var dlgAuthor=pickAuthor(dlg)||pageAuthor;var dlgPosterEl=Array.from(dlg.querySelectorAll('img[src*="fbcdn"],img[src*="scontent"]')).find(function(img){return inView(img)&&(img.naturalWidth>=150||img.width>=150);});var dlgPoster=(dlgPosterEl&&dlgPosterEl.src&&dlgPosterEl.src.indexOf('http')===0)?dlgPosterEl.src:'';Array.from(dlg.querySelectorAll(SEL)).forEach(function(a){addAnchor(a,true,dlgPoster,dlgAuthor);});}else if(isSingle){var cmtBoxes=Array.from(document.querySelectorAll('[aria-label*="Bình luận"],[aria-label*="Comment"]')).filter(function(el){return inView(el)&&el.querySelectorAll(SEL).length>=1;});var cmtLinks=[];cmtBoxes.forEach(function(box){Array.from(box.querySelectorAll(SEL)).forEach(function(a){cmtLinks.push(a);});});if(cmtLinks.length>=2){cmtLinks.forEach(function(a){addAnchor(a,true,'',pageAuthor);});}else{var cur=cu(location.href);seen.add(cur);var visVid=visEl('video');var vidRoot=(visVid&&(visVid.closest('[role="main"]')||visVid.closest('[role="dialog"]')||visVid.parentElement&&visVid.parentElement.parentElement))||mainEl||document;var visCapEl=visEl('[data-ad-preview="message"]',vidRoot)||Array.from(vidRoot.querySelectorAll('span[dir="auto"],div[dir="auto"]')).find(function(el){var s=sm(el.innerText||el.textContent||'');return inView(el)&&s.length>=12&&s.length<=350&&!JUNK.test(s);});var visAuthor=pickAuthor(vidRoot)||pageAuthor;var oi=document.querySelector('meta[property="og:image"]');var visImg=Array.from(vidRoot.querySelectorAll('img[src*="fbcdn"],img[src*="scontent"]')).find(function(img){return inView(img)&&(img.naturalWidth>=150||img.width>=150);});var mc=sm((visCapEl&&(visCapEl.innerText||visCapEl.textContent))||'');items.push(Object.assign({url:cur,title:mc.slice(0,220),thumbnail:(visImg&&visImg.src)||(oi&&oi.content)||'',author:visAuthor},rd(vidRoot)));cmtLinks.forEach(function(a){addAnchor(a,true,'',visAuthor);});}}else if(mainEl){Array.from(mainEl.querySelectorAll(SEL)).forEach(function(a){addAnchor(a,false,'','');});}if(!items.length){t('AniSub: Không tìm thấy link video Facebook nào trong khung nhìn hiện tại.',true);return;}var previewTitle=((items[0]&&items[0].title)||'Video Facebook').slice(0,55);var s=window.prompt('AniSub đã quét "'+previewTitle+'" ('+items.length+' phần).\\nBỏ trống để AniSub tự nhận diện tên phim & gom tập (hoặc nhập tên bộ phim để ghi đè):','');if(s===null)return;var finalName=(s.trim()||previewTitle).slice(0,55);var payload='ANISUB_FB_IMPORT:'+JSON.stringify({items:items,targetSeriesTitle:s.trim()||undefined,sourcePageUrl:cu(location.href)});var go=function(){window.open(${safeOrigin}+'/?fb_clipboard=1','_blank');};if(navigator.clipboard&&navigator.clipboard.writeText){navigator.clipboard.writeText(payload).then(function(){t('AniSub: Đã quét '+finalName+' ('+items.length+' phần) — Đang mở AniSub...',false);go();}).catch(function(){window.prompt('Trình duyệt chặn Clipboard — nhấn Ctrl+C để sao chép rồi dán vào AniSub:',payload);go();});}else{window.prompt('Nhấn Ctrl+C để sao chép dữ liệu rồi dán vào AniSub:',payload);go();}},180);})();`;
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
          sourcePageUrl: parsedInput.sourcePageUrl,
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
                      Đã quét {importReport.totalSubmitted} link → Thêm mới{' '}
                      {importReport.newEpisodesCount ?? importReport.importedCount}{' '}
                      tập, Bỏ qua {importReport.skippedExistingCount ?? 0} tập đã có
                      {importReport.primarySeriesTitle
                        ? ` (${importReport.primarySeriesTitle})`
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
                Bấm vào dấu trang <strong className="text-[var(--text-primary)]">📥 Quét FB -&gt; AniSub</strong> — dữ liệu video sẽ được ghi thẳng vào Clipboard và mở tab AniSub siêu ngắn (<code className="rounded bg-[var(--bg-canvas)] px-1 py-0.5 text-[11px]">/?fb_clipboard=1</code>) để tự động nhận &amp; lưu vào <strong className="text-[var(--text-primary)]">Kho Phim FB</strong> (vượt 100% CSP Facebook và giới hạn độ dài URL).
              </li>
            </ol>
          </div>
        )}
      </div>
    </div>
  );
}
