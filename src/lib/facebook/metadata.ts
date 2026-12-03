import { GoogleGenAI, Type } from '@google/genai';
import {
  cleanSeriesTitleFromMetadata,
  parseEpisodeInfo,
} from '@/lib/series-parser';

export interface FacebookOgMetadata {
  finalUrl: string;
  ogTitle: string | null;
  ogDescription: string | null;
  ogImage: string | null;
  authorName: string | null;
  bestTitle: string | null;
  ok: boolean;
  errorReason?: string;
}

const FB_CRAWLER_UA =
  'facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)';

/**
 * Regex CHỈ khớp cụm thống kê tương tác Facebook ở ĐẦU chuỗi (vd: "166K lượt xem · 1,1K cảm xúc").
 * Tuyệt đối không khớp và không làm thay đổi bất kỳ tiêu đề phim bình thường nào.
 */
export const FB_METRICS_PREFIX_REGEX =
  /^(?:[\d.,]+\s*(?:Tr|[KMB])?\s*(?:lượt xem|views?|cảm xúc|reactions?|lượt thích|likes?|bình luận|comments?|lượt chia sẻ|shares?)\s*[·•|–—,-]?\s*)+/i;

/**
 * Danh sách tiêu đề chuyên mục / nhãn chung của Fanpage Facebook tuyệt đối KHÔNG được lấy làm tên phim.
 */
export const GENERIC_FB_HEADERS = [
  'tình báo hàng ngày',
  'góc review',
  'phim hay mỗi ngày',
  'review phim',
  'tóm tắt phim',
  'tổng hợp',
  'full bộ',
  'vietsub',
  'thuyết minh',
] as const;

const GENERIC_FB_HEADER_SET = new Set<string>(
  GENERIC_FB_HEADERS.map((h) => h.normalize('NFC').toLowerCase()),
);

/**
 * Danh sách nhãn phụ / trạng thái ngắn tuyệt đối KHÔNG bao giờ được dùng làm `series_title`.
 */
export const INVALID_SERIES_TITLES = [
  'tiếp',
  'tiep',
  'end',
  'full',
  'xem tiếp',
  'xem tiep',
  'link',
  'tại đây',
  'tai day',
  'hết',
  'het',
  'cuối',
  'cuoi',
  'tập cuối',
  'tap cuoi',
  'phần tiếp',
  'phan tiep',
  'tập tiếp',
  'tap tiep',
] as const;

const INVALID_SERIES_TITLE_SET = new Set<string>(
  INVALID_SERIES_TITLES.map((t) => t.normalize('NFC').toLowerCase()),
);

const EPISODE_MARKER_ONLY_RE =
  /^(?:(?:mùa|mua|season|ss|phần|phan|tập|tap|ep|episode|chương|chuong)\s*\.?\s*\d{1,4}(?:(?:\s*[-–—~&+]\s*|\s+(?:đến|den|tới|toi|to)\s+)(?:(?:mùa|mua|season|ss|phần|phan|tập|tap|ep|episode|chương|chuong)\s*\.?\s*)?\d{1,4})?[\s:|–—\-•·.,()[\]]*)+$/iu;

/**
 * Kiểm tra chuỗi có rơi vào `INVALID_SERIES_TITLES` hay không:
 * - Nhãn trạng thái ngắn: `(tiếp)`, `tiếp`, `(END)`, `END`, `(Full)`, `Full`, `Xem tiếp`, `Link`, `Tại đây`...
 * - Chỉ chứa số mùa/tập/phần: `Mùa 1`, `Tập 5`, `Phần 2`...
 * - Nhãn chuyên mục Fanpage (`GENERIC_FB_HEADERS`).
 * - Chuỗi ngắn dưới 4 ký tự chữ sau khi bỏ dấu ngoặc/số/dấu câu.
 */
export function isInvalidSeriesTitle(raw: string | null | undefined): boolean {
  if (!raw) return true;
  const cleaned = raw
    .normalize('NFC')
    .replace(/[\[\]()【】<>「」『』]/g, ' ')
    .replace(/^[\s:|–—\-•·.,!?#@★☆🔥⚡🎬📺]+|[\s:|–—\-•·.,!?#@★☆🔥⚡🎬📺]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();

  if (!cleaned) return true;
  if (INVALID_SERIES_TITLE_SET.has(cleaned)) return true;
  if (GENERIC_FB_HEADER_SET.has(cleaned)) return true;
  if (EPISODE_MARKER_ONLY_RE.test(cleaned)) return true;

  const lettersOnly = cleaned.replace(/[\d\s:|–—\-•·.,!?#@/\\+~&]+/g, '');
  if (lettersOnly.length < 4) return true;

  return false;
}

/**
 * Chuẩn hóa tên bộ phim sạch từ tiêu đề / caption Facebook (`extractCleanSeriesName`):
 * 1. Lọc tiền tố thống kê tương tác (`166K lượt xem · 1,1K cảm xúc`) và tiêu đề chuyên mục (`Tình Báo Hàng Ngày`).
 * 2. Cắt bỏ hoàn toàn cụm disclaimer AI/độ tuổi (`(Nội dung giải trí hư cấu...`, `Phù hợp khán giả từ...`).
 * 3. Cắt bỏ phần tóm tắt cốt truyện (`Bộ phim lấy bối cảnh...`, `Câu chuyện kể về...`, `Nội dung phim...`, `Tóm tắt:...`).
 * 4. Cắt bỏ hậu tố mùa/tập/trạng thái ở cuối tên phim (`- Mùa 1-5`, `| Mùa 6-9`, `Tập 10`, `(END)`, `(tiếp)`).
 * 5. Nếu kết quả rơi vào `INVALID_SERIES_TITLES` -> trả về `""` để kế thừa tên bộ phim của lô (batch).
 * - Bảo toàn 100% các tên phim bình thường (vd `"Thái Huyền Thai Châu Truyện"`, `"Tụ Bảo Tiên Bồn: Tạp Linh Căn Mới Là BOSS Thật Sự"`).
 */
export function extractCleanSeriesName(rawTitle: string | null | undefined): string {
  if (!rawTitle) return '';

  // Chọn dòng đầu tiên có nghĩa (bỏ qua dòng thống kê & tiêu đề chuyên mục)
  let cleaned = '';
  for (const rawLine of rawTitle.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;
    const withoutMetrics = stripLeadingFbMetrics(trimmed);
    if (!withoutMetrics) continue;
    if (isGenericFbHeader(withoutMetrics)) continue;
    cleaned = stripInlineGenericHeader(withoutMetrics).trim();
    if (cleaned && !isGenericFbHeader(cleaned)) break;
    cleaned = '';
  }

  if (!cleaned) return '';

  // 1. Cắt bỏ cụm disclaimer AI / độ tuổi của Facebook từ điểm xuất hiện trở về sau
  cleaned = cleaned
    .replace(/\(\s*nội\s*dung\s*giải\s*trí\s*hư\s*cấu[\s\S]*$/i, ' ')
    .replace(/(?:^|[\s.,;:!?()[\]–—-])nội\s*dung\s*giải\s*trí\s*hư\s*cấu[\s\S]*$/i, ' ')
    .replace(/\(\s*phù\s*hợp\s*khán\s*giả\s*từ[\s\S]*$/i, ' ')
    .replace(/(?:^|[\s.,;:!?()[\]–—-])phù\s*hợp\s*khán\s*giả\s*từ[\s\S]*$/i, ' ');

  // 2. Cắt bỏ phần mô tả / tóm tắt cốt truyện phía sau tên phim
  cleaned = cleaned.replace(
    /(?:^|[\s.,;:!?()[\]–—-])(?:bộ\s*phim\s*lấy\s*bối\s*cảnh|phim\s*lấy\s*bối\s*cảnh|câu\s*chuyện\s*kể\s*về|nội\s*dung\s*phim|tóm\s*tắt\s*phim|tóm\s*tắt\s*:)[\s\S]*$/i,
    ' ',
  );

  // 3. Cắt bỏ hậu tố trạng thái / mùa / tập ở cuối tên phim (lặp tối đa 3 lần cho nhãn xếp chồng như "- Mùa 1-5 (END)")
  for (let pass = 0; pass < 3; pass += 1) {
    const before = cleaned;
    cleaned = cleaned
      .replace(
        /\s*\(\s*(?:tiếp|tiep|end|full|hết|het|tập\s*cuối|tap\s*cuoi|vietsub|thuyết\s*minh|16\+|18\+)\s*\)\s*$/i,
        ' ',
      )
      .replace(
        /\s*[-–—,:•|]?\s*(?:mùa|mua|season|ss|phần|phan|tập|tap|ep|episode|chương|chuong)\s*\.?\s*\d{1,4}(?:(?:\s*[-–—~&+]\s*|\s+(?:đến|den|tới|toi|to)\s+)(?:(?:mùa|mua|season|ss|phần|phan|tập|tap|ep|episode|chương|chuong)\s*\.?\s*)?\d{1,4})?\s*$/iu,
        ' ',
      )
      .replace(/\s*[-–—|•·,]+\s*(?:end|tiếp|tiep|full|vietsub|thuyết\s*minh)\s*$/i, ' ')
      .replace(/^[\s|–—\-•·,]+|[\s|–—\-•·,]+$/g, '')
      .replace(/\s+/g, ' ')
      .trim();
    if (cleaned === before) break;
  }

  if (isInvalidSeriesTitle(cleaned)) {
    return '';
  }

  return cleaned.normalize('NFC');
}

/**
 * Kiểm tra 1 dòng văn bản có phải chỉ là tiêu đề chuyên mục chung của Fanpage không
 * (không phân biệt hoa thường, sau khi cắt bỏ dấu `:`, `-`, `|`, ngoặc vuông/tròn, ký tự trang trí).
 */
export function isGenericFbHeader(raw: string | null | undefined): boolean {
  if (!raw) return true;
  const cleaned = raw
    .normalize('NFC')
    .replace(/[\[\]()【】<>「」『』]/g, ' ')
    .replace(/^[\s:|–—\-•·.,!?#@★☆🔥⚡🎬📺]+|[\s:|–—\-•·.,!?#@★☆🔥⚡🎬📺]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
  if (!cleaned) return true;
  return GENERIC_FB_HEADER_SET.has(cleaned);
}

/**
 * Cắt bỏ tiền tố chuyên mục nếu nằm cùng 1 dòng với tên phim (vd: "Tình Báo Hàng Ngày | Thủ tiết ba năm...").
 * Nếu dòng không bắt đầu bằng chuyên mục trong `GENERIC_FB_HEADERS` -> trả về nguyên vẹn 100%.
 */
function stripInlineGenericHeader(line: string): string {
  const sepMatch = line.match(/^([^:|–—\-]+?)\s*[:|–—\-]\s*(.+)$/);
  if (sepMatch) {
    const left = sepMatch[1].trim();
    const right = sepMatch[2].trim();
    if (isGenericFbHeader(left) && right.length >= 2) {
      return right;
    }
  }
  return line;
}

/**
 * Trích xuất TÊN PHIM THẬT từ caption / `og:description` / `og:title` / `userPrefix`:
 * - Bỏ qua mọi dòng là thống kê tương tác (`166K lượt xem · 1,1K cảm xúc`) hoặc thuộc `GENERIC_FB_HEADERS`
 *   (như `"Tình Báo Hàng Ngày"`, `"Góc Review"`, `"Phim Hay Mỗi Ngày"`...), lấy ngay dòng tiêu đề có nghĩa tiếp theo.
 * - Bảo toàn 100% tên phim bình thường không dính chuyên mục/thống kê (vd: `"Thái Huyền Thai Châu Truyện"`,
 *   `"Tụ Bảo Tiên Bồn: Tạp Linh Căn Mới Là BOSS Thật Sự"`).
 */
export function extractRealSeriesTitle(params: {
  ogTitle?: string | null;
  ogDescription?: string | null;
  caption?: string | null;
  userPrefix?: string | null;
}): string {
  const sources = [
    params.caption,
    params.ogDescription,
    params.ogTitle,
    params.userPrefix,
  ];

  const isOnlyMarkerOrUrl = (text: string): boolean => {
    if (/^https?:\/\//i.test(text)) return true;
    const stripped = text
      .replace(/#[^\s#]+/g, ' ')
      .replace(
        /\b(?:mùa|mua|season|ss|phần|phan|tập|tap|ep|episode|chương|chuong)\s*\.?\s*\d{1,4}(?:\s*[-–—~&+]\s*\d{1,4})?/gi,
        ' ',
      )
      .replace(/^[\s:|–—\-•·.,!?]+|[\s:|–—\-•·.,!?]+$/g, '')
      .trim();
    return stripped.length < 2;
  };

  for (const src of sources) {
    if (!src) continue;
    const lines = src.split(/\r?\n/);
    for (const rawLine of lines) {
      const trimmed = rawLine.trim();
      if (!trimmed) continue;
      const withoutMetrics = stripLeadingFbMetrics(trimmed);
      if (!withoutMetrics) continue;
      if (isGenericFbHeader(withoutMetrics)) continue;

      const afterInline = stripInlineGenericHeader(withoutMetrics).trim();
      if (!afterInline || isGenericFbHeader(afterInline)) continue;
      if (isOnlyMarkerOrUrl(afterInline)) continue;

      return afterInline;
    }
  }

  return '';
}

/**
 * Lọc chính xác tiền tố thống kê Facebook ở đầu tiêu đề (nếu có).
 * - Nếu chuỗi không bắt đầu bằng cụm thống kê tương tác -> trả về NGUYÊN VẸN 100% không sửa 1 ký tự nào.
 * - Nếu có cụm thống kê ở đầu -> cắt bỏ phần thống kê + dấu phân cách (`|`, `-`, `·`) phía sau nó.
 * - Nếu cả chuỗi chỉ toàn thống kê -> trả về `""` để caller fallback sang `og:description` / caption DOM.
 */
export function stripLeadingFbMetrics(rawText: string): string {
  if (!rawText) return '';
  const trimmedStart = rawText.trimStart();
  if (!FB_METRICS_PREFIX_REGEX.test(trimmedStart)) {
    return rawText;
  }
  return trimmedStart
    .replace(FB_METRICS_PREFIX_REGEX, '')
    .replace(/^[\s|·•–—,-]+/, '')
    .trim();
}

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) =>
      String.fromCodePoint(Number.parseInt(hex, 16)),
    )
    .replace(/&#(\d+);/g, (_, dec) =>
      String.fromCodePoint(Number.parseInt(dec, 10)),
    )
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#039;|&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function extractMetaContent(html: string, key: string): string | null {
  const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const patterns = [
    new RegExp(
      `<meta[^>]+(?:property|name)=["']${escaped}["'][^>]+content=["']([^"']+)["']`,
      'i',
    ),
    new RegExp(
      `<meta[^>]+content=["']([^"']+)["'][^>]+(?:property|name)=["']${escaped}["']`,
      'i',
    ),
  ];
  for (const re of patterns) {
    const match = html.match(re);
    if (match?.[1]?.trim()) {
      return decodeHtmlEntities(match[1].trim());
    }
  }
  return null;
}

function isGenericFacebookText(text: string | null | undefined): boolean {
  if (!text) return true;
  const t = text.trim().toLowerCase();
  if (t.length < 2) return true;
  return (
    t === 'facebook' ||
    t === 'watch' ||
    t === 'video' ||
    t === 'log in or sign up to view' ||
    t.startsWith('log in or sign up') ||
    t.startsWith('đăng nhập facebook') ||
    t.startsWith('see posts, photos and more on facebook')
  );
}

async function fetchFacebookOgOnce(
  rawUrl: string,
): Promise<FacebookOgMetadata> {
  const fallback: FacebookOgMetadata = {
    finalUrl: rawUrl,
    ogTitle: null,
    ogDescription: null,
    ogImage: null,
    authorName: null,
    bestTitle: null,
    ok: false,
  };

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 7000);

  try {
    const res = await fetch(rawUrl, {
      method: 'GET',
      redirect: 'follow',
      signal: controller.signal,
      headers: {
        'User-Agent': FB_CRAWLER_UA,
        Accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.8',
        'Accept-Language': 'vi-VN,vi;q=0.9,en-US;q=0.8,en;q=0.7',
      },
    });

    const finalUrl = res.url || rawUrl;
    if (!res.ok) {
      return {
        ...fallback,
        finalUrl,
        errorReason: `Facebook trả về HTTP ${res.status}`,
      };
    }

    // Chỉ đọc phần <head> + đầu <body> (~140KB) để nhanh và nhẹ RAM
    const fullHtml = (await res.text()).slice(0, 140_000);

    const ogTitleRaw = extractMetaContent(fullHtml, 'og:title');
    const ogDescRaw =
      extractMetaContent(fullHtml, 'og:description') ||
      extractMetaContent(fullHtml, 'description');
    const ogImageRaw =
      extractMetaContent(fullHtml, 'og:image') ||
      extractMetaContent(fullHtml, 'twitter:image');
    const htmlTitleMatch = fullHtml.match(/<title[^>]*>([^<]+)<\/title>/i);
    const htmlTitle = htmlTitleMatch?.[1]
      ? decodeHtmlEntities(htmlTitleMatch[1])
      : null;

    const ogTitleCleaned = ogTitleRaw ? stripLeadingFbMetrics(ogTitleRaw) : '';
    const ogDescCleaned = ogDescRaw ? stripLeadingFbMetrics(ogDescRaw) : '';
    const htmlTitleCleaned = htmlTitle ? stripLeadingFbMetrics(htmlTitle) : '';

    const ogTitle = isGenericFacebookText(ogTitleCleaned)
      ? null
      : ogTitleCleaned;
    const ogDescription = isGenericFacebookText(ogDescCleaned)
      ? null
      : ogDescCleaned;
    const ogImage =
      ogImageRaw && /^https?:\/\//i.test(ogImageRaw) ? ogImageRaw : null;

    let authorName: string | null = null;
    let titleFromOgTitle: string | null = null;

    const primaryHeading =
      ogTitle ||
      (isGenericFacebookText(htmlTitleCleaned) ? null : htmlTitleCleaned);
    if (primaryHeading) {
      const cleanedHeading = primaryHeading
        .replace(/\s*\|\s*Facebook$/i, '')
        .replace(/\s*-\s*Facebook$/i, '')
        .trim();

      if (cleanedHeading.includes('|')) {
        const parts = cleanedHeading
          .split('|')
          .map((p) => p.trim())
          .filter(Boolean);
        if (parts.length >= 2) {
          authorName = parts[parts.length - 1];
          titleFromOgTitle = parts.slice(0, -1).join(' | ');
        } else {
          titleFromOgTitle = cleanedHeading;
        }
      } else if (ogDescription && cleanedHeading.length <= 45) {
        authorName = cleanedHeading;
      } else {
        titleFromOgTitle = cleanedHeading;
      }
    }

    const realBestLine = extractRealSeriesTitle({
      ogDescription,
      ogTitle: titleFromOgTitle || ogTitle,
    });

    const bestTitle =
      (realBestLine && realBestLine.length >= 4
        ? realBestLine.slice(0, 160)
        : null) ||
      titleFromOgTitle ||
      ogTitle ||
      null;

    const hasMetadata = Boolean(bestTitle || ogDescription || ogImage);

    return {
      finalUrl,
      ogTitle,
      ogDescription,
      ogImage,
      authorName,
      bestTitle,
      ok: hasMetadata,
      errorReason: hasMetadata
        ? undefined
        : 'Facebook chặn hoặc không trả về metadata bài viết',
    };
  } catch (err) {
    const isAbort =
      err instanceof Error &&
      (err.name === 'AbortError' || err.message.toLowerCase().includes('abort'));
    return {
      ...fallback,
      errorReason: isAbort
        ? 'Quá thời gian kết nối (Timeout)'
        : 'Lỗi mạng khi quét link Facebook',
    };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Gửi GET tới URL Facebook (tự theo redirect từ fb.watch, /share/v/, /reel/, /watch/?v=)
 * bằng User-Agent `facebookexternalhit/1.1` kèm tự động retry 1 lần nếu Facebook rate-limit/lỗi tạm thời.
 */
export async function fetchFacebookOpenGraphMetadata(
  rawUrl: string,
): Promise<FacebookOgMetadata> {
  const first = await fetchFacebookOgOnce(rawUrl);
  if (first.ok) return first;
  await new Promise((resolve) => setTimeout(resolve, 450));
  const second = await fetchFacebookOgOnce(rawUrl);
  return second.ok ? second : first;
}

export interface ParsedFbBatchItem {
  index: number;
  seriesTitle: string;
  episodeLabel: string;
  episodeNumber: number | null;
}

/**
 * Dùng Gemini AI (batch 1 lần duy nhất cho cả lô) khi tiêu đề Facebook phức tạp hoặc thiếu tên phim gốc
 * để gom chuẩn các mục như "Mùa 1 - 4", "Mùa 5 - 8", "Mùa 9", "Mùa 10" vào đúng 1 bộ phim gốc duy nhất.
 */
export async function refineFacebookBatchWithGemini(
  items: Array<{
    index: number;
    userPrefix: string;
    ogTitle: string | null;
    ogDescription: string | null;
    authorName: string | null;
  }>,
  optionalTargetSeries?: string,
): Promise<Map<number, ParsedFbBatchItem>> {
  const resultMap = new Map<number, ParsedFbBatchItem>();
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey || items.length === 0) return resultMap;

  try {
    const ai = new GoogleGenAI({ apiKey });
    const promptLines = items.map(
      (it) =>
        `- #${it.index}: userLabel="${it.userPrefix}" | ogTitle="${it.ogTitle ?? ''}" | ogDesc="${(it.ogDescription ?? '').slice(0, 180)}" | fanpage="${it.authorName ?? ''}"`,
    );

    const response = await ai.models.generateContent({
      model: 'gemini-2.5-flash',
      contents: [
        `Phân tích danh sách ${items.length} video Facebook sau${
          optionalTargetSeries
            ? ` (gợi ý tên bộ phim: "${optionalTargetSeries}")`
            : ''
        }:\n${promptLines.join('\n')}\n\nNhiệm vụ:\n1. Trích xuất "seriesTitle" là TÊN PHIM GỐC sạch (BỎ hết Mùa 1-4, Phần 2, Tập 10-20, Full, Vietsub, Thuyết Minh, 4K, dấu : hoặc |). Nếu các video rõ ràng thuộc cùng 1 bộ phim (ví dụ Mùa 1-4, Mùa 5-8, Mùa 9, Mùa 10), PHẢI trả về CÙNG MỘT "seriesTitle" giống hệt nhau.\n2. Trích xuất "episodeLabel" (ví dụ: "Mùa 1 - 4", "Mùa 5 - 8", "Mùa 9", "Tập 11") và "episodeNumber" là số bắt đầu (1, 5, 9, 11) để sắp xếp đúng thứ tự.`,
      ],
      config: {
        temperature: 0.1,
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.ARRAY,
          items: {
            type: Type.OBJECT,
            properties: {
              index: { type: Type.INTEGER },
              seriesTitle: { type: Type.STRING },
              episodeLabel: { type: Type.STRING },
              episodeNumber: { type: Type.INTEGER, nullable: true },
            },
            required: ['index', 'seriesTitle', 'episodeLabel'],
          },
        },
      },
    });

    const raw = response.text?.trim();
    if (!raw) return resultMap;

    const parsed = JSON.parse(raw) as ParsedFbBatchItem[];
    if (Array.isArray(parsed)) {
      for (const entry of parsed) {
        if (typeof entry.index === 'number' && entry.seriesTitle?.trim()) {
          resultMap.set(entry.index, {
            index: entry.index,
            seriesTitle: cleanSeriesTitleFromMetadata(entry.seriesTitle) || entry.seriesTitle.trim(),
            episodeLabel: entry.episodeLabel?.trim() || '',
            episodeNumber:
              typeof entry.episodeNumber === 'number' &&
              Number.isFinite(entry.episodeNumber) &&
              entry.episodeNumber > 0
                ? Math.floor(entry.episodeNumber)
                : null,
          });
        }
      }
    }
  } catch {
    // Fallback sang Regex chuẩn hóa nếu Gemini gặp lỗi mạng/quota
  }

  return resultMap;
}

/**
 * Helper chuẩn hóa nhanh bằng Regex cho từng video Facebook (ưu tiên dữ liệu OG vừa scan trực tiếp từ link,
 * chỉ dùng userPrefix làm fallback khi Facebook ẩn caption hoặc thiếu thông tin).
 * Giữ nguyên nguyên văn nhãn mùa/tập ("Mùa 1 - 4", "Mùa 5 - 8", "Tập 1 - 25") — tuyệt đối không đổi "Mùa" thành "Tập".
 */
export function parseFacebookItemByRegex(params: {
  userPrefix: string;
  ogTitle: string | null;
  ogDescription: string | null;
  fallbackSeriesTitle?: string;
  authorName?: string | null;
}): {
  seriesTitle: string;
  episodeLabel: string;
  episodeNumber: number | null;
} {
  const cleanOgTitle = params.ogTitle
    ? stripLeadingFbMetrics(params.ogTitle)
    : '';
  const cleanOgDesc = params.ogDescription
    ? stripLeadingFbMetrics(params.ogDescription)
    : '';
  const cleanUserPrefix = params.userPrefix
    ? stripLeadingFbMetrics(params.userPrefix)
    : '';

  const hadMetricsOnlyTitle = Boolean(
    (params.ogTitle && !cleanOgTitle) ||
      (params.userPrefix && !cleanUserPrefix),
  );

  // Ưu tiên 1: Bóc nhãn mùa/tập nguyên văn từ dữ liệu OG vừa scan từ Facebook (`ogDescription` + `ogTitle`)
  const ogCombined = `${cleanOgDesc} ${cleanOgTitle}`.trim();
  const epFromOg = ogCombined ? parseEpisodeInfo(ogCombined, null) : null;
  // Fallback: chỉ lấy từ userPrefix nếu OG không có nhãn mùa/tập
  const epFromPrefix = cleanUserPrefix
    ? parseEpisodeInfo(cleanUserPrefix, null)
    : null;
  const epInfo = epFromOg?.hasExplicitMarker
    ? epFromOg
    : epFromPrefix?.hasExplicitMarker
      ? epFromPrefix
      : epFromOg ?? epFromPrefix;

  const normalizedAuthor = (params.authorName || '')
    .normalize('NFC')
    .trim()
    .toLowerCase();
  const isSameAsAuthor = (text: string): boolean =>
    Boolean(
      normalizedAuthor &&
        text.normalize('NFC').trim().toLowerCase() === normalizedAuthor,
    );

  // Ưu tiên tên phim thật bỏ qua các dòng tiêu đề chuyên mục ("Tình Báo Hàng Ngày", "Góc Review"...),
  // tiền tố thống kê lượt xem/cảm xúc và TUYỆT ĐỐI không lấy tên Fanpage (`authorName`) làm tên phim
  const realTitleLine = extractRealSeriesTitle({
    ogDescription: params.ogDescription,
    ogTitle:
      params.ogTitle && !isSameAsAuthor(params.ogTitle) ? params.ogTitle : null,
    userPrefix:
      params.userPrefix && !isSameAsAuthor(params.userPrefix)
        ? params.userPrefix
        : null,
  });

  const cleanIfValid = (raw: string): string => {
    if (!raw || isInvalidSeriesTitle(raw) || isSameAsAuthor(raw)) return '';
    const preCleaned = extractCleanSeriesName(raw);
    if (
      !preCleaned ||
      isInvalidSeriesTitle(preCleaned) ||
      isSameAsAuthor(preCleaned)
    ) {
      return '';
    }
    const cleaned = cleanSeriesTitleFromMetadata(preCleaned);
    const finalName = cleaned ? extractCleanSeriesName(cleaned) : preCleaned;
    return finalName &&
      !isInvalidSeriesTitle(finalName) &&
      !isSameAsAuthor(finalName)
      ? finalName
      : '';
  };

  const candidates = [
    params.fallbackSeriesTitle?.trim() || '',
    cleanIfValid(realTitleLine),
    cleanIfValid(cleanOgTitle),
    cleanIfValid(cleanUserPrefix),
  ];

  const seriesTitle =
    candidates.find((c) => c.length >= 2) ||
    params.fallbackSeriesTitle?.trim() ||
    (hadMetricsOnlyTitle
      ? 'Phim Facebook (Chưa rõ tên)'
      : 'Video Facebook chưa phân loại');

  return {
    seriesTitle,
    episodeLabel: epInfo?.hasExplicitMarker ? epInfo.episodeLabel : '',
    episodeNumber:
      epInfo?.episodeStart ??
      (epInfo && epInfo.episodeSortNumber > 0 ? epInfo.episodeSortNumber : null),
  };
}
