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

const BOOKMARKLET_GENERIC_HEADERS = new Set([
  'tình báo hàng ngày',
  'góc review',
  'phim hay mỗi ngày',
  'review phim',
  'tóm tắt phim',
  'tổng hợp',
  'full bộ',
  'vietsub',
  'thuyết minh',
]);

const BOOKMARKLET_FB_METRICS_RE =
  /^(?:[\d.,]+\s*(?:Tr|[KMB])?\s*(?:lượt xem|views?|cảm xúc|reactions?|lượt thích|likes?|bình luận|comments?|lượt chia sẻ|shares?)\s*[·•|–—,-]?\s*)+/i;

const BOOKMARKLET_FB_VIDEO_URL_RE =
  /(?:\/reels?\/\d|\/videos\/[^?]*\d|\/watch\/?\?v=|video\.php\?v=|\/share\/[vrp]\/|fb\.watch\/|fb\.com\/watch\?v=)/i;

const BOOKMARKLET_PLAIN_URL_RE =
  /(https?:\/\/(?:[a-z0-9-]+\.)?(?:facebook\.com|fb\.com|fb\.watch)\/[^\s"'<>|]+)/gi;

function isBookmarkletGenericHeader(raw: string): boolean {
  const cleaned = raw
    .normalize('NFC')
    .replace(/[\[\]()【】<>「」『』]/g, ' ')
    .replace(/^[\s:|–—\-•·.,!?#@★☆🔥⚡🎬📺]+|[\s:|–—\-•·.,!?#@★☆🔥⚡🎬📺]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
  return !cleaned || BOOKMARKLET_GENERIC_HEADERS.has(cleaned);
}

function cleanBookmarkletLine(raw: string): string {
  const v = raw.replace(/\s+/g, ' ').trim();
  if (!v) return '';
  const withoutMetrics = BOOKMARKLET_FB_METRICS_RE.test(v)
    ? v
        .replace(BOOKMARKLET_FB_METRICS_RE, '')
        .replace(/^[\s|·•–—,-]+/, '')
        .trim()
    : v;
  if (!withoutMetrics || isBookmarkletGenericHeader(withoutMetrics)) return '';
  if (/^https?:\/\//i.test(withoutMetrics)) return '';
  return withoutMetrics;
}

function normalizeBookmarkletUrl(rawUrl: string, baseOrigin = 'https://www.facebook.com'): string {
  try {
    let p = new URL(rawUrl, baseOrigin);
    if (
      /^(?:l|lm)\.facebook\.com$/i.test(p.hostname) &&
      p.pathname.toLowerCase().startsWith('/l.php') &&
      p.searchParams.get('u')
    ) {
      p = new URL(p.searchParams.get('u')!);
    }
    const v = p.searchParams.get('v');
    const sf = p.searchParams.get('story_fbid');
    const id = p.searchParams.get('id');
    p.search = '';
    if (v) {
      p.searchParams.set('v', v);
    } else if (sf) {
      p.searchParams.set('story_fbid', sf);
      if (id) p.searchParams.set('id', id);
    }
    p.hash = '';
    return p.toString();
  } catch {
    return rawUrl;
  }
}

export interface BookmarkletDomAnchorLike {
  href: string;
  innerText?: string | null;
  textContent?: string | null;
  getAttribute?: (name: string) => string | null;
  parentElement?: {
    innerText?: string | null;
    textContent?: string | null;
  } | null;
  closest?: (selector: string) => {
    innerText?: string | null;
    textContent?: string | null;
  } | null;
}

export interface BookmarkletDomDocumentLike {
  querySelectorAll: (selector: string) => ArrayLike<BookmarkletDomAnchorLike>;
  body?: {
    innerText?: string | null;
    textContent?: string | null;
  } | null;
}

/**
 * Logic trích xuất toàn bộ link video/phần Facebook từ DOM trang hiện tại (dùng chung cho unit test & chuẩn hóa của Bookmarklet):
 * - Quét toàn bộ thẻ `a[href]` trên trang (bao gồm tab Videos/Reels, bài viết tổng hợp, bình luận, link redirect `l.facebook.com/l.php?u=...`).
 * - Quét thêm các URL Facebook thuần túy nằm trong văn bản text của bài viết/bình luận.
 * - Bỏ qua nhãn chuyên mục (`"Tình Báo Hàng Ngày"`, `"Góc Review"`...) và thống kê (`"166K lượt xem"`), lấy tiêu đề riêng cho từng phần (`Mùa 1`..`Mùa N`).
 * - Nếu tìm được >= 2 link video khác nhau, loại bỏ URL trang hiện tại nếu đó chỉ là bài viết tổng hợp/danh sách.
 */
export function extractFacebookItemsFromDocument(
  doc: BookmarkletDomDocumentLike,
  currentHref: string,
): ParsedFacebookImportItem[] {
  const baseOrigin = (() => {
    try {
      return new URL(currentHref).origin;
    } catch {
      return 'https://www.facebook.com';
    }
  })();

  const isMarkerOnly = (s: string): boolean => {
    const stripped = s
      .replace(
        /\b(?:mùa|mua|season|ss|phần|phan|tập|tap|ep|episode|chương|chuong)\s*\.?\s*\d{1,4}(?:\s*[-–—~&+]\s*(?:(?:mùa|mua|season|ss|phần|phan|tập|tap|ep|episode|chương|chuong)\s*\.?\s*)?\d{1,4})?/gi,
        ' ',
      )
      .replace(/^[\s:|–—\-•·.,!?]+|[\s:|–—\-•·.,!?]+$/g, '')
      .trim();
    return stripped.length < 2;
  };

  // Nhận diện tên Fanpage/tác giả từ thẻ heading/profile link (để gán vào `author` và CẤM dùng làm `series_title`)
  let pageAuthor = '';
  const headingCandidates = Array.from(
    doc.querySelectorAll('h2 a, h3 a, strong a, a[role="link"]'),
  );
  for (const a of headingCandidates) {
    const href = a.href || a.getAttribute?.('href') || '';
    if (BOOKMARKLET_FB_VIDEO_URL_RE.test(href)) continue;
    const rawName = (a.innerText || a.textContent || '')
      .replace(/(?:·|•|\btheo dõi\b|\bđang theo dõi\b|\bđăng ký\b|\bđã xác minh\b|\bfollow(?:ing)?\b|\bverified\b)/gi, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (
      rawName &&
      rawName.length >= 2 &&
      !isBookmarkletGenericHeader(rawName) &&
      !/^(?:\(\d+\)\s*)?facebook$/i.test(rawName)
    ) {
      pageAuthor = rawName.slice(0, 80);
      break;
    }
  }

  const isSameAsAuthor = (text: string): boolean =>
    Boolean(
      pageAuthor &&
        text.normalize('NFC').trim().toLowerCase() ===
          pageAuthor.normalize('NFC').trim().toLowerCase(),
    );

  // Tìm tên phim chung từ caption (bỏ qua chuyên mục "Tình Báo Hàng Ngày", thống kê & tên Fanpage)
  const bodyText = doc.body?.innerText || doc.body?.textContent || '';
  let pageSeriesTitle = '';
  for (const rawLine of bodyText.split(/\r?\n/)) {
    const cleaned = cleanBookmarkletLine(rawLine);
    if (!cleaned || cleaned.length < 4 || isMarkerOnly(cleaned)) continue;
    if (isSameAsAuthor(cleaned)) continue;
    if (/^(?:xem thêm|see more|theo dõi|đang theo dõi|thích|bình luận|chia sẻ)$/i.test(cleaned)) {
      continue;
    }
    pageSeriesTitle = cleaned.slice(0, 140);
    break;
  }

  const seen = new Set<string>();
  const items: ParsedFacebookImportItem[] = [];

  const pushItem = (rawUrl: string, rawTitleCandidate: string) => {
    const normalized = normalizeBookmarkletUrl(rawUrl, baseOrigin);
    if (!normalized || seen.has(normalized) || !BOOKMARKLET_FB_VIDEO_URL_RE.test(normalized)) {
      return;
    }
    seen.add(normalized);

    let bestTitle = '';
    for (const line of rawTitleCandidate.split(/\r?\n/)) {
      const cleaned = cleanBookmarkletLine(
        line.replace(BOOKMARKLET_PLAIN_URL_RE, ' '),
      );
      if (cleaned && !isSameAsAuthor(cleaned)) {
        bestTitle = cleaned;
        break;
      }
    }

    if (bestTitle && isMarkerOnly(bestTitle) && pageSeriesTitle) {
      bestTitle = `${bestTitle} | ${pageSeriesTitle}`;
    } else if (!bestTitle && pageSeriesTitle) {
      bestTitle = pageSeriesTitle;
    }

    items.push({
      url: normalized,
      title: bestTitle.slice(0, 220) || undefined,
      author: pageAuthor || undefined,
    });
  };

  // Gộp thêm chính URL đang mở trước nếu nó là một video/reel cụ thể (không bao giờ thiếu Tập 1)
  const currentNormalized = normalizeBookmarkletUrl(currentHref, baseOrigin);
  if (BOOKMARKLET_FB_VIDEO_URL_RE.test(currentNormalized)) {
    pushItem(currentNormalized, pageSeriesTitle);
  }

  // 1. Quét toàn bộ thẻ a[href] trong khung bài viết + khu vực bình luận (loại trừ cột gợi ý)
  const anchors = Array.from(doc.querySelectorAll('a[href]'));
  for (const a of anchors) {
    if (
      a.closest?.(
        '[role="complementary"], [aria-label*="Gợi ý"], [aria-label*="Up next"], [aria-label*="Suggested"]',
      )
    ) {
      continue;
    }
    const rawHref = a.href || a.getAttribute?.('href') || '';
    if (!rawHref) continue;

    const anchorText = (
      a.innerText ||
      a.getAttribute?.('aria-label') ||
      a.textContent ||
      ''
    ).trim();
    const cleanedAnchor = anchorText
      .split(/\r?\n/)
      .map((l) => cleanBookmarkletLine(l.replace(BOOKMARKLET_PLAIN_URL_RE, ' ')))
      .find((l) => Boolean(l && !isSameAsAuthor(l)));

    let titleSource = cleanedAnchor || '';
    if (!titleSource) {
      const container =
        a.closest?.('[role="article"]') || a.parentElement || null;
      const containerText = (
        container?.innerText ||
        container?.textContent ||
        ''
      ).slice(0, 400);
      const markerLine = containerText
        .split(/\r?\n/)
        .map((l) => cleanBookmarkletLine(l.replace(BOOKMARKLET_PLAIN_URL_RE, ' ')))
        .find((l) =>
          Boolean(
            l &&
              !isSameAsAuthor(l) &&
              /\b(?:mùa|mua|season|ss|phần|phan|tập|tap|ep|episode)\s*\.?\s*\d+/i.test(
                l,
              ),
          ),
        );
      titleSource = markerLine || containerText;
    }

    pushItem(rawHref, titleSource);
  }

  // 2. Quét thêm URL Facebook dạng text thuần trong nội dung bài viết + bình luận
  if (bodyText) {
    for (const line of bodyText.split(/\r?\n/)) {
      const matches = Array.from(line.matchAll(BOOKMARKLET_PLAIN_URL_RE));
      for (const m of matches) {
        const cleanUrl = m[1].replace(/[),.;]+$/, '');
        pushItem(cleanUrl, line);
      }
    }
  }

  // 3. Nếu có >= 2 link video khác nhau, loại bỏ URL trang hiện tại nếu nó chỉ là trang tổng hợp/bài viết
  if (items.length >= 2) {
    const isCompilationHubPage =
      /\/(?:posts|permalink\.php|videos\/?$|reels\/?$)/i.test(
        currentNormalized,
      ) || !BOOKMARKLET_FB_VIDEO_URL_RE.test(currentNormalized);
    if (isCompilationHubPage) {
      return items.filter((it) => it.url !== currentNormalized);
    }
  }

  return items;
}

/**
 * Tạo chuỗi mã JavaScript Bookmarklet 1 dòng duy nhất (minified, không xuống dòng):
 * - Mở rộng phạm vi quét đúng BÀI VIẾT + TOÀN BỘ BÌNH LUẬN (`div[role="dialog"]` nếu đang mở popup,
 *   hoặc `div[role="main"]` khi xem trực tiếp trang `/watch`, `/reel`, `/posts`, `/videos` — chỉ loại trừ cột gợi ý
 *   `[role="complementary"]` / `Gợi ý` / `Up next` / `Suggested`).
 * - Tự động click mở rộng `"Xem thêm"`, `"See more"`, `"Xem thêm bình luận"`, `"View more comments"`, `"Xem các bình luận trước"`,
 *   chờ `350ms` để Facebook render link phần 2, 3... ra DOM rồi mới quét.
 * - Quét tất cả `a[href]` + URL text thuần + gộp thêm `window.location.href` (nếu là video/reel cụ thể) để không bao giờ thiếu Tập 1.
 * - Cấm dùng tên Fanpage (`authorName`, vd `"Mễ Lạc Review"`) làm `series_title`; hiển thị prompt rõ:
 *   `AniSub đã quét được X phần/tập (Kênh: Mễ Lạc Review). Nhập tên bộ phim (hoặc để trống để tự nhận diện):`.
 */
export function buildFacebookBookmarkletCode(origin: string): string {
  const safeOrigin = JSON.stringify(origin);
  const fnBody = `(()=>{var t=function(m,e){var d=document.createElement('div');d.textContent=m;d.style.cssText='position:fixed;bottom:24px;right:24px;z-index:2147483647;max-width:420px;padding:12px 16px;border-radius:12px;font:600 13px/1.4 system-ui,sans-serif;color:#fff;box-shadow:0 12px 30px rgba(0,0,0,.45);background:'+(e?'#e11d48':'#059669');document.body.appendChild(d);setTimeout(function(){d.remove();},6000);};var isVis=function(el){if(!el||!el.getBoundingClientRect)return false;var r=el.getBoundingClientRect();return r.width>40&&r.height>40&&r.bottom>0&&r.top<window.innerHeight;};var EXCL='[role="complementary"],[aria-label*="Gợi ý"],[aria-label*="Up next"],[aria-label*="Suggested"],[aria-label*="Tiếp theo"]';var inExcl=function(el){return Boolean(el&&el.closest&&el.closest(EXCL));};var pickScope=function(){var dlgs=Array.from(document.querySelectorAll('div[role="dialog"],[role="dialog"]')).filter(function(el){return isVis(el)&&(el.querySelectorAll('a[href]').length>0||el.querySelector('video'));});if(dlgs.length>0)return dlgs[dlgs.length-1];var mainEl=document.querySelector('[role="main"]')||document.body;var isDetailOrList=/\\/(?:watch|reels?|posts|videos|video\\.php|permalink\\.php|share\\/[vrp])/i.test(location.pathname+location.search);if(isDetailOrList&&mainEl)return mainEl;if(mainEl){var cy=window.innerHeight*0.45;var arts=Array.from(mainEl.querySelectorAll('div[role="article"]')).filter(function(el){if(!isVis(el)||inExcl(el))return false;var p=el.parentElement&&el.parentElement.closest('div[role="article"]');return !p;});if(arts.length>0){arts.sort(function(a,b){var ra=a.getBoundingClientRect(),rb=b.getBoundingClientRect();return Math.abs((ra.top+ra.bottom)/2-cy)-Math.abs((rb.top+rb.bottom)/2-cy);});return arts[0];}}return mainEl||document;};var rootContainer=pickScope();var EXPAND_RE=/^(?:xem thêm|see more|xem thêm bình luận|view more comments|xem các bình luận trước|view previous comments|xem thêm phản hồi|view more replies)$/i;Array.from(rootContainer.querySelectorAll('div[role="button"],span[role="button"]')).forEach(function(b){if(inExcl(b))return;var x=(b.textContent||'').replace(/\\s+/g,' ').trim().toLowerCase();if(EXPAND_RE.test(x)){try{b.click();}catch(e){}}});setTimeout(function(){var JUNK=/^(?:\\(\\d+\\)\\s*)?facebook$|^(?:đoạn chat|doan chat|chats?|messenger|thông báo|thong bao|notifications?|trang chủ|trang chu|home|watch|reels?|videos?|bình luận|binh luan|comments?|menu|tìm kiếm|tim kiem|search|theo dõi|đang theo dõi|follow|following|đăng ký|đã xác minh|verified|xem thêm|see more|thích|like|chia sẻ|share)$/i;var GEN=/^(?:tình báo hàng ngày|góc review|phim hay mỗi ngày|review phim|tóm tắt phim|tổng hợp|full bộ|vietsub|thuyết minh|tiếp|tiep|end|full|xem tiếp|link|tại đây|hết|cuối|tập cuối)$/i;var FBM=/^(?:[\\d.,]+\\s*(?:Tr|[KMB])?\\s*(?:lượt xem|views?|cảm xúc|reactions?|lượt thích|likes?|bình luận|comments?|lượt chia sẻ|shares?)\\s*[·•|–—,-]?\\s*)+/i;var URLRE=/(https?:\\/\\/(?:[a-z0-9-]+\\.)?(?:facebook\\.com|fb\\.com|fb\\.watch)\\/[^\\s"'<>|]+)/gi;var FBVID=/(?:\\/reels?\\/\\d|\\/videos\\/[^?]*\\d|\\/watch\\/?\\?v=|video\\.php\\?v=|\\/share\\/[vrp]\\/|fb\\.watch\\/|fb\\.com\\/watch\\?v=)/i;var isGen=function(s){var c=(s||'').replace(/[\\[\\]()【】<>「」『』]/g,' ').replace(/^[\\s:|–—\\-•·.,!?#@★☆🔥⚡🎬📺]+|[\\s:|–—\\-•·.,!?#@★☆🔥⚡🎬📺]+$/g,'').replace(/\\s+/g,' ').trim().toLowerCase();return !c||GEN.test(c)||c.replace(/[\\d\\s:|–—\\-•·.,!?#@\\/\\\\+~&]+/g,'').length<4;};var ca=function(s){var v=(s||'').replace(/(?:·|•|\\btheo dõi\\b|\\bđang theo dõi\\b|\\bđăng ký\\b|\\bđã xác minh\\b|\\bfollow(?:ing)?\\b|\\bverified\\b)/gi,' ').replace(/\\s+/g,' ').trim();return(!v||v.length<2||JUNK.test(v))?'':v.slice(0,80);};var cu=function(u){try{var p=new URL(u,location.origin);if(/^(?:l|lm)\\.facebook\\.com$/i.test(p.hostname)&&p.pathname.toLowerCase().indexOf('/l.php')===0&&p.searchParams.get('u')){p=new URL(p.searchParams.get('u'));}var v=p.searchParams.get('v'),sf=p.searchParams.get('story_fbid'),id=p.searchParams.get('id');p.search='';if(v)p.searchParams.set('v',v);else if(sf){p.searchParams.set('story_fbid',sf);if(id)p.searchParams.set('id',id);}p.hash='';return p.toString();}catch(e){return u;}};var pickAuthor=function(root){var cands=Array.from((root||document).querySelectorAll('h2 a,h3 a,strong a,a[role="link"]')).filter(function(a){if(inExcl(a))return false;var h=a.getAttribute('href')||'';if(/(?:\\/reels?\\/|\\/videos\\/|\\/watch|video\\.php|\\/hashtag\\/|\\/photo\\/|\\/share\\/)/i.test(h))return false;return Boolean(ca(a.textContent));});if(cands.length>0)return ca(cands[0].textContent);var h1=(root||document).querySelector('h1');return ca(h1&&h1.textContent);};var activeRoot=pickScope();var pageAuthor=pickAuthor(activeRoot)||pickAuthor(document.querySelector('[role="main"]')||document);var sameAuthor=function(s){return Boolean(pageAuthor&&s&&s.trim().toLowerCase()===pageAuthor.trim().toLowerCase());};var cl=function(s){var v=(s||'').replace(URLRE,' ').replace(/\\s+/g,' ').trim();if(!v)return '';v=FBM.test(v)?v.replace(FBM,'').replace(/^[\\s|·•–—,-]+/,'').trim():v;v=v.replace(/\\(\\s*nội\\s*dung\\s*giải\\s*trí\\s*hư\\s*cấu[\\s\\S]*$/i,' ').replace(/(?:^|[\\s.,;:!?()[\\]–—-])(?:nội\\s*dung\\s*giải\\s*trí\\s*hư\\s*cấu|phù\\s*hợp\\s*khán\\s*giả\\s*từ|bộ\\s*phim\\s*lấy\\s*bối\\s*cảnh|phim\\s*lấy\\s*bối\\s*cảnh|câu\\s*chuyện\\s*kể\\s*về|nội\\s*dung\\s*phim|tóm\\s*tắt\\s*:)[\\s\\S]*$/i,' ').replace(/\\s+/g,' ').trim();if(!v||isGen(v)||JUNK.test(v)||sameAuthor(v)||/^https?:/i.test(v))return '';return v;};var isMarkerOnly=function(s){var st=(s||'').replace(/\\b(?:mùa|mua|season|ss|phần|phan|tập|tap|ep|episode|chương|chuong)\\s*\\.?\\s*\\d{1,4}(?:\\s*[-–—~&+]\\s*(?:(?:mùa|mua|season|ss|phần|phan|tập|tap|ep|episode|chương|chuong)\\s*\\.?\\s*)?\\d{1,4})?/gi,' ').replace(/^[\\s:|–—\\-•·.,!?()\\[\\]]+|[\\s:|–—\\-•·.,!?()\\[\\]]+$/g,'').trim();return st.length<2;};var rd=function(r){var v=(r||document).querySelector('video');if(v&&v.duration&&isFinite(v.duration)&&v.duration>10)return{durationSeconds:Math.floor(v.duration)};var m=(r&&r.textContent||'').match(/\\b(\\d{1,2}:\\d{2}(?::\\d{2})?)\\b/);return m?{durationText:m[1]}:{};};var pageTitle='';var capLines=((activeRoot&&(activeRoot.innerText||activeRoot.textContent))||'').split(/\\r?\\n/);for(var ci=0;ci<capLines.length;ci++){var cand=cl(capLines[ci]);if(cand&&cand.length>=4&&!isMarkerOnly(cand)){pageTitle=cand.slice(0,140);break;}}var seen=new Set(),items=[];var pushUrl=function(rawUrl,rawTitle,thumb,author,durObj){var h=cu(rawUrl);if(!h||seen.has(h)||!FBVID.test(h))return;seen.add(h);var best='';var ls=(rawTitle||'').split(/\\r?\\n/);for(var li=0;li<ls.length;li++){var c=cl(ls[li]);if(c){best=c;break;}}if(best&&isMarkerOnly(best)&&pageTitle)best=best+' | '+pageTitle;else if(!best&&pageTitle)best=pageTitle;items.push(Object.assign({url:h,title:best.slice(0,220),thumbnail:thumb||'',author:author||pageAuthor},durObj||{}));};var curHref=cu(location.href);if(FBVID.test(curHref)){var oi=document.querySelector('meta[property="og:image"]');pushUrl(curHref,pageTitle,(oi&&oi.content)||'',pageAuthor,rd(activeRoot));}Array.from(activeRoot.querySelectorAll('a[href]')).forEach(function(a){try{if(inExcl(a))return;var rawHref=a.href||a.getAttribute('href')||'';if(!rawHref)return;var h=cu(rawHref);if(!FBVID.test(h))return;var c=a.closest('[role="article"]')||a.parentElement;var aText=(a.innerText||a.getAttribute('aria-label')||a.textContent||'').trim();var tx=cl(aText);if(!tx){var cText=((c&&(c.innerText||c.textContent))||'').slice(0,400);var ml=cText.split(/\\r?\\n/).map(cl).find(function(l){return Boolean(l&&/\\b(?:mùa|mua|season|ss|phần|phan|tập|tap|ep|episode)\\s*\\.?\\s*\\d+/i.test(l));});tx=ml||cText;}var im=a.querySelector('img')||(c&&c.querySelector('img[src*="fbcdn"],img[src*="scontent"]'));var th=(im&&im.src&&im.src.indexOf('http')===0)?im.src:'';var au=pickAuthor(c)||pageAuthor;pushUrl(rawHref,tx,th,au,rd(c||a));}catch(e){}});var lines=((activeRoot&&(activeRoot.innerText||activeRoot.textContent))||'').split(/\\r?\\n/);lines.forEach(function(line){var m;URLRE.lastIndex=0;while((m=URLRE.exec(line))!==null){pushUrl(m[1].replace(/[),.;]+$/,''),line,'',pageAuthor,{});}});if(items.length>=2&&(/\\/(?:posts|permalink\\.php|videos\\/?$|reels\\/?$)/i.test(curHref)||!FBVID.test(curHref))){items=items.filter(function(it){return it.url!==curHref;});}if(!items.length){t('AniSub: Không tìm thấy link video Facebook nào trong bài viết/bình luận.',true);return;}var channelHint=pageAuthor?' (Kênh: '+pageAuthor+')':'';var s=window.prompt('AniSub đã quét được '+items.length+' phần/tập'+channelHint+'. Nhập tên bộ phim (hoặc để trống để tự nhận diện):','');if(s===null)return;var payload='ANISUB_FB_IMPORT:'+JSON.stringify({items:items,targetSeriesTitle:s.trim()||undefined,sourcePageUrl:curHref});var go=function(){window.open(${safeOrigin}+'/?fb_clipboard=1','_blank');};if(navigator.clipboard&&navigator.clipboard.writeText){navigator.clipboard.writeText(payload).then(function(){t('Đã quét được '+items.length+' phần/tập! Đang chuyển sang AniSub...',false);go();}).catch(function(){window.prompt('Trình duyệt chặn Clipboard — nhấn Ctrl+C để sao chép rồi dán vào AniSub:',payload);go();});}else{window.prompt('Nhấn Ctrl+C để sao chép dữ liệu rồi dán vào AniSub:',payload);go();}},350);})();`;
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
            <div className="flex items-start gap-2 rounded-xl border border-amber-500/40 bg-amber-500/10 px-3.5 py-2.5 text-xs text-amber-600 dark:text-amber-300">
              <AlertTriangle className="mt-0.5 size-4 shrink-0" />
              <span>
                <strong>Lưu ý cập nhật Bookmarklet:</strong> Nếu vừa cập nhật
                tính năng mới, hãy kéo đè lại nút Bookmarklet mới lên thanh dấu
                trang (hoặc bấm <strong>Copy mã Bookmarklet</strong> để dán đè
                vào Bookmark cũ).
              </span>
            </div>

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
                  className="h-10 rounded-xl border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 text-xs font-medium text-[var(--text-primary)] cursor-pointer"
                >
                  {copiedCode ? (
                    <Check className="mr-1.5 size-3.5 text-emerald-500" />
                  ) : (
                    <Copy className="mr-1.5 size-3.5" />
                  )}
                  <span>
                    {copiedCode ? 'Đã copy mã Bookmarklet' : 'Copy mã Bookmarklet'}
                  </span>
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
