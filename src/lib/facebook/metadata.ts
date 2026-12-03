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

    const firstDescLine = ogDescription
      ? ogDescription.split(/\r?\n|\.\s/)[0]?.trim().slice(0, 160) || null
      : null;

    const bestTitle =
      (firstDescLine && firstDescLine.length >= 6 ? firstDescLine : null) ||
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

  // Ưu tiên tên phim gốc trích từ OG (`ogDescription` -> `ogTitle`) trước, rồi mới tới userPrefix fallback
  const descFirstLine = cleanOgDesc
    ? stripLeadingFbMetrics(cleanOgDesc.split(/\r?\n/)[0] ?? '')
    : '';
  const candidates = [
    params.fallbackSeriesTitle?.trim() || '',
    descFirstLine ? cleanSeriesTitleFromMetadata(descFirstLine) : '',
    cleanOgTitle ? cleanSeriesTitleFromMetadata(cleanOgTitle) : '',
    cleanUserPrefix ? cleanSeriesTitleFromMetadata(cleanUserPrefix) : '',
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
