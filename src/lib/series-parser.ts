import {
  isTheatricalMovieVideo,
  normalizeHotBadge,
  type CinemaVideoItem,
  type HotBadge,
  type PrimaryGenreTag,
} from '@/types/workspace';

const FORTY_EIGHT_HOURS_MS = 48 * 60 * 60 * 1000;

export interface ParsedEpisodeInfo {
  episodeLabel: string;
  episodeSortNumber: number;
  seasonNumber: number | null;
  episodeStart: number | null;
  episodeEnd: number | null;
  hasExplicitMarker: boolean;
}

export interface SeriesEpisodeItem {
  video: CinemaVideoItem;
  episodeLabel: string;
  episodeSortNumber: number;
  seasonNumber: number | null;
  isNew: boolean;
  isWatched: boolean;
  isInProgress: boolean;
}

export interface SeriesGroup {
  seriesKey: string;
  youtubePlaylistId: string | null;
  seriesTitle: string;
  channelId: string;
  channelTitle: string;
  detectedGenre: PrimaryGenreTag;
  coverThumbnailUrl: string | null;
  totalEpisodes: number;
  totalViews: number;
  hotBadge: HotBadge;
  hotScore: number;
  latestEpisode: SeriesEpisodeItem;
  latestPublishedAt: string;
  episodes: SeriesEpisodeItem[];
  hasNewEpisode: boolean;
  lastWatchedEpisode: SeriesEpisodeItem | null;
  recommendedEpisode: SeriesEpisodeItem;
}

/**
 * Kiểm tra một Bộ phim (SeriesGroup) đã được xác minh là Phim Chiếu Rạp trong DB chưa
 * (Tuyệt đối không tự suy diễn ở frontend theo từ khóa tiêu đề hay thời lượng)
 */
export function isTheatricalSeries(series: SeriesGroup): boolean {
  if (series.detectedGenre === 'Phim AI') return false;
  return series.episodes.some((ep) => isTheatricalMovieVideo(ep.video));
}

/**
 * Chuẩn hóa chuỗi tiếng Việt (Unicode NFC -> bỏ dấu câu thừa -> lowercase không dấu)
 * để gom nhóm 100% các tập của cùng 1 bộ phim vào đúng 1 series_key duy nhất.
 */
export function normalizeSeriesSlug(input: string): string {
  return input
    .normalize('NFC')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[đĐ]/g, 'd')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Kiểm tra video có thuộc loại Phim Full / Tổng hợp / Trọn bộ / Marathon nhiều giờ cần loại khỏi tab Tập mới không
 */
export function isFullMovieTitle(title: string): boolean {
  const normalized = title.toLowerCase();
  // 1. Từ khóa tổng hợp / trọn bộ / full
  if (
    /\b(trọn\s*bộ|tron\s*bo|tổng\s*hợp|tong\s*hop|full\s*bộ|full\s*bo|full\s*phim|full\s*movie|full\s*season|full\s*mùa|full\s*mua|full\s*tập|full\s*tap|tất\s*cả\s*các\s*tập|all\s*episodes|review\s*phim|tóm\s*tắt\s*phim)\b/i.test(
      normalized,
    )
  ) {
    return true;
  }

  // 2. Thời lượng tổng hợp kiểu "8H35", "24 GIỜ", "10 TIẾNG", "3H20P", "2H"
  if (
    /\b\d{1,2}\s*(?:h\d{1,2}p?|giờ|gio|tiếng|tieng)\b/i.test(normalized) ||
    /\[\s*\d{1,2}\s*h(?:\d{1,2})?\s*\]/i.test(normalized) ||
    /(?:^|[\s|(\[-])\d{1,2}h(?:\d{1,2})?(?:$|[\s|)\]-])/i.test(normalized)
  ) {
    return true;
  }

  // 3. Từ "full" đứng độc lập (nhưng không loại "Full HD" ở tập lẻ)
  const withoutFullHd = normalized.replace(/\bfull\s*hd\b/gi, '');
  if (/\bfull\b/i.test(withoutFullHd)) {
    return true;
  }

  return false;
}

/**
 * Kiểm tra tiêu đề có dấu hiệu phân tập / phần / mùa
 */
export function hasEpisodeMarkerInTitle(title: string): boolean {
  return /\b(tập|tap|phần|phan|mùa|mua|season|ss|ep|episode|chương|chuong)\s*\.?\s*\d+/i.test(
    title,
  );
}

/**
 * Điều kiện lọc video vào tab Tập mới (Series Playlist):
 * - Loại bỏ Shorts, Trailer và Phim Chiếu Rạp xác thực
 * - Nếu video nằm trong Danh sách phát chính thức (`youtube_playlist_id`), tin tưởng Source of Truth
 *   từ YouTube Playlist (giữ đủ 100% số tập kể cả tập > 40 phút hoặc tiêu đề đặc biệt)
 * - Video ngoài playlist: loại bỏ Phim Full / Trọn bộ / Marathon và kiểm tra dấu hiệu phân tập
 */
export function isSeriesEpisodeCandidate(video: CinemaVideoItem): boolean {
  if (video.is_short) return false;
  if (video.video_type === 'trailer') return false;
  if (video.is_theatrical_movie === true) return false;

  if (video.youtube_playlist_id && video.youtube_playlist_id.trim().length > 0) {
    return true;
  }

  if (video.video_type === 'full_movie') return false;
  if (isFullMovieTitle(video.title)) return false;

  const parsed = parseEpisodeInfo(video.title, video.episode_number);
  if (
    parsed.episodeStart !== null &&
    parsed.episodeEnd !== null &&
    parsed.episodeEnd - parsed.episodeStart >= 8
  ) {
    return false;
  }

  if (hasEpisodeMarkerInTitle(video.title)) return true;
  if (video.episode_number !== null) return true;
  if (video.video_type === 'episode') return true;

  return false;
}

/**
 * Trích xuất nhãn tập & số thứ tự sắp xếp từ tiêu đề video
 * Hỗ trợ: "Tập 258-259 (Mùa 3)", "TẬP 01-02", "Phần 2 - Tập 10", "SS2 Ep 14", "Chương 5"
 */
export function parseEpisodeInfo(
  title: string,
  fallbackEpisodeNumber: number | null = null,
): ParsedEpisodeInfo {
  const seasonMatch = title.match(
    /(?:^|[^\p{L}\p{N}])((?:mùa|mua|season|ss|phần|phan)\s*\.?\s*(\d{1,2})(?:(?:\s*[-–—~&+]\s*|\s+(?:đến|den|tới|toi|to)\s+)(?:(?:mùa|mua|season|ss|phần|phan)\s*\.?\s*)?(\d{1,2}))?)(?=$|[^\p{L}\p{N}])/iu,
  );
  const seasonKeywordRaw = seasonMatch?.[1] ?? '';
  const seasonNumber = seasonMatch ? Number.parseInt(seasonMatch[2], 10) : null;
  const seasonEndNumber = seasonMatch?.[3]
    ? Number.parseInt(seasonMatch[3], 10)
    : null;
  const isPartKeyword = /^(?:phần|phan)/i.test(seasonKeywordRaw.trim());

  // Tìm số tập (hỗ trợ dải tập như 01-02, 258-259, 10 - 11, 12&13, Tập 10 đến 15, Tập 10 - Tập 15)
  const epMatch = title.match(
    /(?:^|[^\p{L}\p{N}])((?:tập|tap|ep|episode|chương|chuong)\s*\.?\s*(\d{1,4})(?:(?:\s*[-–—~&+]\s*|\s+(?:đến|den|tới|toi|to)\s+)(?:(?:tập|tap|ep|episode|chương|chuong)\s*\.?\s*)?(\d{1,4}))?)(?=$|[^\p{L}\p{N}])/iu,
  );

  if (epMatch) {
    const startNum = Number.parseInt(epMatch[2], 10);
    const endNum = epMatch[3] ? Number.parseInt(epMatch[3], 10) : startNum;
    const isChapter = /^(?:chương|chuong)/i.test(epMatch[1].trim());
    const prefix = isChapter ? 'Chương' : 'Tập';
    const epRangeStr =
      epMatch[3] && endNum !== startNum
        ? `${epMatch[2]}-${epMatch[3]}`
        : `${epMatch[2]}`;

    let episodeLabel = `${prefix} ${epRangeStr}`;
    if (seasonNumber !== null) {
      const seasonStr =
        seasonEndNumber !== null && seasonEndNumber !== seasonNumber
          ? `${seasonNumber}-${seasonEndNumber}`
          : `${seasonNumber}`;
      episodeLabel = isPartKeyword
        ? `Phần ${seasonStr} - ${episodeLabel}`
        : `${episodeLabel} (Mùa ${seasonStr})`;
    }

    const sortBase = Math.max(startNum, endNum);
    const episodeSortNumber =
      seasonNumber !== null ? seasonNumber * 100_000 + sortBase : sortBase;

    return {
      episodeLabel,
      episodeSortNumber,
      seasonNumber,
      episodeStart: startNum,
      episodeEnd: endNum,
      hasExplicitMarker: true,
    };
  }

  // Trường hợp chỉ ghi "Phần X" hoặc "Mùa X" (hoặc dải "Mùa 1 - 4", "Mùa 5 - 8")
  if (seasonNumber !== null) {
    const prefix = isPartKeyword ? 'Phần' : 'Mùa';
    const rangeStr =
      seasonEndNumber !== null && seasonEndNumber !== seasonNumber
        ? `${seasonNumber} - ${seasonEndNumber}`
        : `${seasonNumber}`;
    return {
      episodeLabel: `${prefix} ${rangeStr}`,
      episodeSortNumber: seasonNumber,
      seasonNumber,
      episodeStart: seasonNumber,
      episodeEnd: seasonEndNumber ?? seasonNumber,
      hasExplicitMarker: true,
    };
  }

  // Fallback sang episode_number do AI trích xuất trong DB
  if (fallbackEpisodeNumber !== null && Number.isFinite(fallbackEpisodeNumber)) {
    return {
      episodeLabel: `Tập ${fallbackEpisodeNumber}`,
      episodeSortNumber: fallbackEpisodeNumber,
      seasonNumber: null,
      episodeStart: fallbackEpisodeNumber,
      episodeEnd: fallbackEpisodeNumber,
      hasExplicitMarker: true,
    };
  }

  return {
    episodeLabel: 'Tập mới',
    episodeSortNumber: 0,
    seasonNumber: null,
    episodeStart: null,
    episodeEnd: null,
    hasExplicitMarker: false,
  };
}

/**
 * Làm sạch tên bộ phim gốc: loại bỏ toàn bộ tag đầu câu ("[16+]", "[18+]", "[FULL]", "Mùa 10 |", "Tập 1 - 25 |"),
 * tiền tố/hậu tố chỉ mùa, phần, tập, chất lượng ("Mùa 1 - 4", "Phần 2", "Tập 10-20", "Full", "Thuyết Minh", "Vietsub", "4K")
 * và bỏ đoạn phụ đề mô tả dài phía sau dấu " - " / " – " nếu tên chính đã đủ rõ để mọi link cùng 1 bộ khớp đúng 1 key.
 */
export function cleanSeriesTitleFromMetadata(rawTitle: string): string {
  let cleaned = rawTitle
    .normalize('NFC')
    .replace(/#[^\s#]+/g, ' ')
    .replace(/https?:\/\/\S+/gi, ' ')
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(
      /\((?:16\+|18\+|vietsub|thuyết\s*minh|thuyet\s*minh|full|4k|hd|1080p|engsub|lồng\s*tiếng|mùa\s*\d+[^)]*|phần\s*\d+[^)]*|tập\s*\d+[^)]*)\)/gi,
      ' ',
    );

  // Nếu có phân cách "|" -> chọn đoạn giàu nội dung nhất không phải chỉ mùa/tập/chất lượng
  if (cleaned.includes('|')) {
    const parts = cleaned
      .split('|')
      .map((p) => p.trim())
      .filter(Boolean);
    const meaningful = parts.find(
      (p) =>
        !/^(?:(?:mùa|mua|season|ss|phần|phan|tập|tap|ep|episode|chương|chuong)\s*\.?\s*\d+(?:\s*[-–~&+]\s*\d+)?[\s:–—-]*)+$/i.test(
          p,
        ) &&
        !/^(?:vietsub|thuyết\s*minh|thuyet\s*minh|lồng\s*tiếng|full|4k|hd|facebook|review\s*phim|tóm\s*tắt\s*phim)$/i.test(
          p,
        ),
    );
    if (meaningful) cleaned = meaningful;
  }

  // Cắt bỏ các cụm mô tả nội dung thường gặp ở cuối tiêu đề review/phim ngắn
  cleaned = cleaned
    .replace(/\b(?:tóm\s*tắt|tom\s*tat|review\s*phim|review)\s*:.*$/gi, ' ')
    .replace(
      /\b(?:full\s*thuyết\s*minh|full\s*thuyet\s*minh|tập\s*cuối|tap\s*cuoi)\b.*$/gi,
      ' ',
    )
    .replace(/\b(?:end)\b\s*$/gi, ' ');

  // Loại bỏ các nhãn mùa/phần/tập (kể cả khi đứng cuối sau dấu "-", "," hoặc "|") và hậu tố chất lượng
  cleaned = cleaned
    .replace(
      /\s*[-–—,:•|]?\s*(?:mùa|mua|season|ss|phần|phan|tập|tap|ep|episode|chương|chuong)\s*\.?\s*\d{1,4}(?:\s*[-–~&+]\s*\d{1,4})?\s*$/gi,
      ' ',
    )
    .replace(
      /\b(?:mùa|mua|season|ss|phần|phan|tập|tap|ep|episode|chương|chuong)\s*\.?\s*\d{1,4}(?:\s*[-–~&+]\s*\d{1,4})?\b/gi,
      ' ',
    )
    .replace(
      /\b(?:vietsub|thuyết\s*minh|thuyet\s*minh|lồng\s*tiếng|long\s*tieng|engsub|full\s*hd|full\s*bộ|full\s*tập|full|trọn\s*bộ|tron\s*bo|tổng\s*hợp|tong\s*hop|4k|1080p|720p|60fps|hd|facebook|reel|reels)\b/gi,
      ' ',
    )
    .replace(/^[\s:|–—\-•.,/\\]+|[\s:|–—\-•.,/\\]+$/g, '')
    .replace(/\s{2,}/g, ' ')
    .trim();

  // Nếu còn phụ đề mô tả phía sau dấu "|" mà tên chính phía trước đã dài >= 15 ký tự -> cắt lấy tên chính
  // (Giữ nguyên dấu ":" vì rất nhiều tên phim chứa dấu hai chấm như "Tụ Bảo Tiên Bồn: Tạp Linh Căn...")
  const pipeSplit = cleaned.split(/\s*\|\s+/);
  if (pipeSplit.length >= 2 && pipeSplit[0].trim().length >= 15) {
    cleaned = pipeSplit[0].trim();
  }

  const dashSplit = cleaned.split(/\s+[-–—]\s+/);
  if (dashSplit.length >= 2 && dashSplit[0].trim().length >= 4) {
    cleaned = dashSplit[0].trim();
  }

  return cleaned.replace(/^[\s:|–—\-•.,/\\]+|[\s:|–—\-•.,/\\]+$/g, '').trim();
}

/**
 * So khớp tiền tố / độ tương đồng thông minh giữa tên bộ phim mới với danh sách bộ phim đã có.
 * - Khớp chính xác slug -> gộp.
 * - Khớp bao hàm / tiền tố với phần trùng khớp >= 18 ký tự -> gộp.
 * - Độ tương đồng từ khóa (Jaccard) >= 80% trên tên có >= 3 từ -> gộp.
 * - Khác tên phim (vd "Tro Tàn Cửu Châu" vs "Thái Huyền Thai Châu Truyện") -> TUYỆT ĐỐI trả về null (tách riêng 2 bộ).
 */
export function matchExistingSeriesTitle(
  candidateTitle: string,
  existingTitles: string[],
): string | null {
  const candidateSlug = normalizeSeriesSlug(candidateTitle);
  if (!candidateSlug) return null;

  const candidateTokens = new Set(
    candidateSlug.split(' ').filter((w) => w.length >= 2),
  );

  let bestMatch: { title: string; score: number } | null = null;

  for (const existing of existingTitles) {
    const existingSlug = normalizeSeriesSlug(existing);
    if (!existingSlug) continue;

    if (candidateSlug === existingSlug) {
      return existing;
    }

    const shorterLen = Math.min(candidateSlug.length, existingSlug.length);
    if (
      shorterLen >= 18 &&
      (candidateSlug.includes(existingSlug) ||
        existingSlug.includes(candidateSlug))
    ) {
      const score = 1000 + shorterLen;
      if (!bestMatch || score > bestMatch.score) {
        bestMatch = { title: existing, score };
      }
      continue;
    }

    const existingTokens = new Set(
      existingSlug.split(' ').filter((w) => w.length >= 2),
    );
    if (candidateTokens.size >= 3 && existingTokens.size >= 3) {
      let inter = 0;
      for (const tok of candidateTokens) {
        if (existingTokens.has(tok)) inter += 1;
      }
      const union = candidateTokens.size + existingTokens.size - inter;
      const jaccard = union > 0 ? inter / union : 0;
      if (jaccard >= 0.8) {
        const score = jaccard * 100;
        if (!bestMatch || score > bestMatch.score) {
          bestMatch = { title: existing, score };
        }
      }
    }
  }

  return bestMatch?.title ?? null;
}

export interface SeriesCoverageReport {
  seriesTitle: string;
  totalEpisodes: number;
  unitLabel: 'Mùa' | 'Phần' | 'Tập';
  duplicateLabels: Array<{ label: string; count: number }>;
  missingNumbers: number[];
}

/**
 * Bóc tách dải số bao phủ `[start, end]` từ `episode_label`, `episode_number` và `title`.
 * - Hỗ trợ đầy đủ các biến thể dải gộp: "Mùa 1 - Mùa 3", "Mùa 1-3", "Mùa 4 – Mùa 6",
 *   "Tập 10 đến 15", "Tập 10–15", "Phần 1 tới Phần 3", "1~4".
 * - Nếu `episode_label` chỉ chứa 1 số đơn lẻ (vd "Mùa 1"), tự kiểm tra thêm `title`
 *   để nâng cấp sang dải `[start, end]` nếu `title` có dải bao gồm số đó (vd "Mùa 1 - Mùa 3").
 * - Nếu chỉ có 1 số đơn lẻ, trả về `[n, n]`.
 */
export function extractCoveredEpisodeRange(
  episodeLabel?: string | null,
  episodeNumber?: number | null,
  title?: string | null,
): [number, number] | null {
  const UNIT_RANGE_RE =
    /(?:mùa|mua|season|ss|phần|phan|tập|tap|ep|episode|chương|chuong)\s*\.?\s*(\d{1,4})(?:(?:\s*[-–—~&+]\s*|\s+(?:đến|den|tới|toi|to)\s+)(?:(?:mùa|mua|season|ss|phần|phan|tập|tap|ep|episode|chương|chuong)\s*\.?\s*)?(\d{1,4}))?/iu;
  const BARE_RANGE_RE =
    /^\s*(\d{1,4})(?:(?:\s*[-–—~&+]\s*|\s+(?:đến|den|tới|toi|to)\s+)(\d{1,4}))?\s*$/iu;

  const parseFromText = (
    raw: string | null | undefined,
    allowBare: boolean,
  ): [number, number] | null => {
    const text = (raw || '').trim();
    if (!text) return null;

    const unitMatch = text.match(UNIT_RANGE_RE);
    const match = unitMatch ?? (allowBare ? text.match(BARE_RANGE_RE) : null);
    if (!match) return null;

    const start = Number.parseInt(match[1], 10);
    if (!Number.isFinite(start) || start <= 0) return null;

    const rawEnd = match[2] ? Number.parseInt(match[2], 10) : start;
    if (
      Number.isFinite(rawEnd) &&
      rawEnd >= start &&
      rawEnd - start <= 100
    ) {
      return [start, rawEnd];
    }

    return [start, start];
  };

  const labelRange = parseFromText(episodeLabel, true);
  if (labelRange) {
    // Đã là dải nhiều tập/mùa (start < end) -> dùng trực tiếp
    if (labelRange[1] > labelRange[0]) {
      return labelRange;
    }

    // episodeLabel chỉ có 1 số -> thử kiểm tra title xem có phải video gộp nhiều mùa/tập không
    const titleRange = parseFromText(title, false);
    if (
      titleRange &&
      titleRange[1] > titleRange[0] &&
      labelRange[0] >= titleRange[0] &&
      labelRange[0] <= titleRange[1]
    ) {
      return titleRange;
    }

    return labelRange;
  }

  const titleRange = parseFromText(title, false);
  if (titleRange) {
    return titleRange;
  }

  if (
    typeof episodeNumber === 'number' &&
    Number.isFinite(episodeNumber) &&
    episodeNumber > 0
  ) {
    const n = Math.floor(episodeNumber);
    return [n, n];
  }

  return null;
}

/**
 * Phân tích độ phủ số mùa/phần/tập của một bộ phim theo Dải bao phủ (Range Coverage):
 * - Phát hiện các nhãn bị trùng (ví dụ 2 video cùng gắn "Mùa 6").
 * - Bóc tách toàn bộ dải `[start, end]` của từng video (hỗ trợ "Mùa 1 - Mùa 3", "Mùa 4 – Mùa 6",
 *   "Tập 10 đến 15", "1~4"...) để gom vào `coveredNumbers`, chỉ báo khuyết số `X` nằm giữa
 *   `min(coveredNumbers)` và `max(coveredNumbers)` mà không thuộc `coveredNumbers`.
 */
export function analyzeSeriesCoverage(
  seriesTitle: string,
  episodes: Array<{
    episodeLabel?: string | null;
    episodeNumber?: number | null;
    title?: string | null;
  }>,
): SeriesCoverageReport {
  const labelCounts = new Map<string, { display: string; count: number }>();
  const coveredNumbers = new Set<number>();
  let seasonHits = 0;
  let partHits = 0;

  for (const ep of episodes) {
    const rawLabel = (ep.episodeLabel || '').trim();
    const normLabel = normalizeSeriesSlug(rawLabel);
    if (normLabel) {
      const prev = labelCounts.get(normLabel);
      if (prev) {
        prev.count += 1;
      } else {
        labelCounts.set(normLabel, { display: rawLabel, count: 1 });
      }
    }

    if (/^(?:mùa|mua|season)/i.test(rawLabel)) seasonHits += 1;
    else if (/^(?:phần|phan)/i.test(rawLabel)) partHits += 1;

    const range = extractCoveredEpisodeRange(
      ep.episodeLabel,
      ep.episodeNumber,
      ep.title,
    );
    if (range) {
      const [start, end] = range;
      for (let n = start; n <= end; n += 1) {
        coveredNumbers.add(n);
      }
    }
  }

  const duplicateLabels = Array.from(labelCounts.values())
    .filter((entry) => entry.count >= 2)
    .map((entry) => ({ label: entry.display, count: entry.count }));

  const missingNumbers: number[] = [];
  if (coveredNumbers.size >= 2) {
    const nums = Array.from(coveredNumbers);
    const minN = Math.min(...nums);
    const maxN = Math.max(...nums);
    if (maxN - minN <= 200) {
      for (let n = minN; n <= maxN; n += 1) {
        if (!coveredNumbers.has(n)) {
          missingNumbers.push(n);
        }
      }
    }
  }

  const unitLabel: 'Mùa' | 'Phần' | 'Tập' =
    seasonHits > 0 && seasonHits >= partHits
      ? 'Mùa'
      : partHits > 0
        ? 'Phần'
        : 'Tập';

  return {
    seriesTitle,
    totalEpisodes: episodes.length,
    unitLabel,
    duplicateLabels,
    missingNumbers,
  };
}

/**
 * Tạo nhãn dải tổng hợp chuẩn cho SeriesCard theo đúng loại nhãn nguyên bản của bộ phim:
 * - Bộ chia theo Mùa ("Mùa 1 - 4", "Mùa 5 - 8", "Mùa 9", "Mùa 10") -> "Mùa 1–10" (hoặc "4 mùa"), KHÔNG gắn chữ "Tập".
 * - Bộ chia theo Phần -> "Phần 1–N".
 * - Bộ chia theo Tập -> "Tập 1–N".
 */
export function formatSeriesRangeBadge(series: SeriesGroup): string {
  const labels = series.episodes.map(
    (ep) => ep.video.episode_label?.trim() || ep.episodeLabel || '',
  );

  const seasonNums: number[] = [];
  const partNums: number[] = [];
  const epNums: number[] = [];

  for (const lb of labels) {
    const sm = lb.match(
      /^(?:mùa|mua|season)\s*\.?\s*(\d{1,3})(?:(?:\s*[-–—~&+]\s*|\s+(?:đến|den|tới|toi|to)\s+)(?:(?:mùa|mua|season)\s*\.?\s*)?(\d{1,3}))?/iu,
    );
    if (sm) {
      seasonNums.push(Number.parseInt(sm[1], 10));
      if (sm[2]) seasonNums.push(Number.parseInt(sm[2], 10));
      continue;
    }
    const pm = lb.match(
      /^(?:phần|phan)\s*\.?\s*(\d{1,3})(?:(?:\s*[-–—~&+]\s*|\s+(?:đến|den|tới|toi|to)\s+)(?:(?:phần|phan)\s*\.?\s*)?(\d{1,3}))?/iu,
    );
    if (pm) {
      partNums.push(Number.parseInt(pm[1], 10));
      if (pm[2]) partNums.push(Number.parseInt(pm[2], 10));
      continue;
    }
    const em = lb.match(
      /^(?:tập|tap|ep|episode)\s*\.?\s*(\d{1,4})(?:(?:\s*[-–—~&+]\s*|\s+(?:đến|den|tới|toi|to)\s+)(?:(?:tập|tap|ep|episode)\s*\.?\s*)?(\d{1,4}))?/iu,
    );
    if (em) {
      epNums.push(Number.parseInt(em[1], 10));
      if (em[2]) epNums.push(Number.parseInt(em[2], 10));
    }
  }

  if (seasonNums.length > 0 && seasonNums.length >= partNums.length && seasonNums.length >= epNums.length) {
    const minS = Math.min(...seasonNums);
    const maxS = Math.max(...seasonNums);
    return minS === maxS ? `Mùa ${minS}` : `Mùa ${minS}–${maxS}`;
  }

  if (partNums.length > 0 && partNums.length >= epNums.length) {
    const minP = Math.min(...partNums);
    const maxP = Math.max(...partNums);
    return minP === maxP ? `Phần ${minP}` : `Phần ${minP}–${maxP}`;
  }

  if (epNums.length > 0) {
    const minE = Math.min(...epNums);
    const maxE = Math.max(...epNums);
    return minE === maxE ? `Tập ${minE}` : `Tập ${minE}–${maxE}`;
  }

  return `Tập 1–${series.totalEpisodes}`;
}

/**
 * Kiểm tra 1 đoạn phân cách bởi "|" có phải chỉ là nhãn số tập/kênh/sub không
 */
function isMetadataOnlySegment(segment: string, channelTitle?: string): boolean {
  const trimmed = segment.trim();
  if (!trimmed) return true;

  // Khớp tên kênh
  if (channelTitle) {
    const normSeg = normalizeSeriesSlug(trimmed);
    const normCh = normalizeSeriesSlug(channelTitle);
    if (normSeg && normCh && (normSeg === normCh || normCh.includes(normSeg))) {
      return true;
    }
  }

  // Chỉ chứa số tập / mùa / phần / từ khóa chất lượng
  const stripped = trimmed
    .replace(
      /\b(?:tập|tap|ep|episode|chương|chuong|phần|phan|mùa|mua|season|ss)\s*\.?\s*\d+(?:\s*[-–~&+]\s*\d+)?/gi,
      '',
    )
    .replace(
      /\b(?:vietsub|thuyết\s*minh|thuyet\s*minh|full\s*hd|4k|2k|1080p|720p|hd|sub|raw|engsub|hh3d|hh2d|hoạt\s*hình|phim\s*ai|ai\s*movie|official|anime|review|mới\s*nhất|new|end|cuối|tập\s*cuối)\b/gi,
      '',
    )
    .replace(/[\s\-–—:|•()[\]【】#!?.,/]+/g, '')
    .trim();

  return stripped.length === 0;
}

/**
 * Chuẩn hóa tên gốc bộ phim từ tiêu đề video (Normalized Series Grouping):
 * - Chuẩn hóa Unicode NFC trước khi xử lý
 * - Loại bỏ triệt để mọi tiền tố/hậu tố nhiễu: `Tập \d+(-\d+)?`, `Full( Version)?`, `Thuyết Minh`,
 *   `Vietsub`, `Lồng Tiếng`, `Phần \d+`, `SS\d+`, `Mùa \d+`, `HD`, `1080p`, dấu ngoặc `[...]`, `(...)`, `【...】`,
 *   và tên kênh phía sau dấu `|` hoặc `-`
 */
export function extractSeriesTitle(
  title: string,
  channelTitle?: string,
  fallbackSeriesName?: string | null,
): string {
  const nfcTitle = title.normalize('NFC');

  // 1. Gỡ triệt để mọi thẻ trong ngoặc vuông [...], ngoặc hoa 【...】, và ngoặc tròn (...)
  const cleanedRaw = nfcTitle
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(/【[^】]*】/g, ' ')
    .replace(/\([^)]*\)/g, ' ')
    .trim();

  // 2. Tách theo dấu gạch đứng | ｜ │ ┃ và loại bỏ phân đoạn tên kênh/metadata
  const pipeSegments = cleanedRaw
    .split(/\s*[|｜│┃]\s*/)
    .map((s) => s.trim())
    .filter(Boolean);

  let candidate = '';
  for (const seg of pipeSegments) {
    if (!isMetadataOnlySegment(seg, channelTitle)) {
      candidate = seg;
      break;
    }
  }

  if (!candidate) {
    candidate = pipeSegments[0] ?? cleanedRaw;
  }

  // 2b. Gỡ tên kênh phía sau dấu "-" / "–" / "—" nếu khớp channelTitle
  if (channelTitle) {
    const normChannel = normalizeSeriesSlug(channelTitle);
    const dashParts = candidate.split(/\s+[-–—]\s+/);
    if (dashParts.length > 1 && normChannel) {
      const keptParts = dashParts.filter((part) => {
        const normPart = normalizeSeriesSlug(part);
        return !(
          normPart &&
          (normPart === normChannel || normChannel.includes(normPart))
        );
      });
      if (keptParts.length > 0) {
        candidate = keptParts.join(' - ');
      }
    }
  }

  // 3. Cắt bỏ tiền tố số tập / phần / mùa ở đầu chuỗi
  candidate = candidate.replace(
    /^(?:(?:tập|tap|ep|episode|chương|chuong|phần|phan|mùa|mua|season|ss)\s*\.?\s*\d+(?:\s*[-–~&+]\s*\d+)?\s*[-–—:•]?\s*)+/i,
    '',
  );

  // 4. Cắt bỏ hậu tố số tập từ "Tập X..." hoặc "Ep X..." trở về sau
  candidate = candidate.replace(
    /\s*[-–—:•]?\s*\b(?:tập|tap|ep|episode|chương|chuong)\s*\.?\s*\d+(?:\s*[-–~&+]\s*\d+)?.*$/i,
    '',
  );

  // 4b. Gỡ nhãn mùa / phần ở cuối tên phim (vd: "- Mùa 1", ", Mùa 4", "- Mùa 1 - 4", "Phần 2", "SS2") để gom chung các mùa về 1 bộ
  candidate = candidate.replace(
    /\s*[-–—,:•|]?\s*(?:mùa|mua|phần|phan|season|ss)\s*\.?\s*\d{1,3}(?:\s*[-–~&+]\s*\d{1,3})?.*$/i,
    '',
  );

  // 5. Cắt bỏ tên gốc chữ Hán phụ sau dấu gạch ngang hoặc cuối chuỗi
  candidate = candidate
    .replace(/\s*[-–—~:/]\s*[\u4e00-\u9fff\u3400-\u4dbf\u3000-\u303f\uff00-\uffef].*$/, '')
    .replace(/[\u4e00-\u9fff\u3400-\u4dbf]+/g, ' ');

  // 6. Cắt bỏ hậu tố chất lượng / sub / thuyết minh / lồng tiếng / full version / hashtag
  candidate = candidate
    .replace(/#\S+/g, ' ')
    .replace(
      /\s*[-–—:•]?\s*\b(?:full(?:\s*version)?|vietsub|thuyết\s*minh|thuyet\s*minh|lồng\s*tiếng|long\s*tieng|full\s*hd|4k|2k|1080p|720p|hd|engsub|raw)\b.*$/gi,
      '',
    )
    .replace(/^[\s\-–—:|•,.;!?()[\]]+|[\s\-–—:|•,.;!?()[\]]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim();

  if (candidate.length >= 2) {
    return candidate.normalize('NFC');
  }

  if (fallbackSeriesName?.trim()) {
    return fallbackSeriesName.normalize('NFC').trim();
  }

  return nfcTitle.trim();
}

export interface ExtractedSeriesInfo {
  seriesTitle: string;
  seriesSlug: string;
  seriesKey: string;
  isStandalone: boolean;
}

/**
 * Trích xuất thông tin định danh Bộ Phim (seriesTitle, seriesSlug, seriesKey)
 * dùng chung cho gom nhóm Series Playlist, lan truyền tag thủ công & phân loại AI theo bộ.
 */
export function extractSeriesInfo(params: {
  videoId: string;
  channelId: string;
  title: string;
  channelTitle?: string;
  seriesName?: string | null;
}): ExtractedSeriesInfo {
  const seriesTitle = extractSeriesTitle(
    params.title,
    params.channelTitle,
    params.seriesName,
  );
  const slug = normalizeSeriesSlug(seriesTitle);
  const isStandalone = !slug || slug.length < 2;
  const seriesSlug = isStandalone ? params.videoId : slug;
  const seriesKey = `${params.channelId}::${seriesSlug}`;

  return {
    seriesTitle,
    seriesSlug,
    seriesKey,
    isStandalone,
  };
}

function resolvePrimaryGenre(genre: string | null): PrimaryGenreTag {
  const cleaned = genre?.trim();
  if (!cleaned) return 'Chung';
  if (cleaned === '2D') return 'HH2D';
  return cleaned;
}

/**
 * Gom danh sách video thành các Bộ phim (SeriesGroup[]),
 * Ưu tiên hàng đầu: gom theo `youtube_playlist_id` (Source of Truth chính thức từ YouTube Playlists).
 * Fallback: các video lẻ ngoài playlist mới gom theo tên series chuẩn hóa Unicode NFC.
 */
export function groupVideosIntoSeries(
  videos: CinemaVideoItem[],
  nowMs: number = Date.now(),
): SeriesGroup[] {
  const candidates = videos.filter((v) => isSeriesEpisodeCandidate(v));

  interface Bucket {
    channelId: string;
    channelTitle: string;
    youtubePlaylistId: string | null;
    playlistTitles: string[];
    titles: string[];
    items: SeriesEpisodeItem[];
    videoIds: Set<string>;
  }

  const buckets = new Map<string, Bucket>();
  const playlistKeyByChannelSlug = new Map<string, string>();

  const buildEpisodeItem = (video: CinemaVideoItem): SeriesEpisodeItem => {
    const parsed = parseEpisodeInfo(video.title, video.episode_number);
    const publishedMs = new Date(video.published_at).getTime();
    const isNew =
      Number.isFinite(publishedMs) && nowMs - publishedMs <= FORTY_EIGHT_HOURS_MS;

    const duration = video.duration_seconds;
    const progressRatio = duration > 0 ? video.progress_seconds / duration : 0;
    const isWatched = video.is_completed || progressRatio >= 0.9;
    const isInProgress = !isWatched && video.progress_seconds > 15;

    const explicitSavedLabel = video.episode_label?.trim();
    const episodeLabel = explicitSavedLabel
      ? explicitSavedLabel
      : !parsed.hasExplicitMarker &&
          video.youtube_playlist_id &&
          typeof video.playlist_position === 'number'
        ? `Video #${video.playlist_position + 1}`
        : parsed.episodeLabel;

    return {
      video,
      episodeLabel,
      episodeSortNumber: parsed.episodeSortNumber,
      seasonNumber: parsed.seasonNumber,
      isNew,
      isWatched,
      isInProgress,
    };
  };

  // Pass 1: Nhóm tất cả video có `youtube_playlist_id` trước (Source of Truth chính thức)
  for (const video of candidates) {
    const playlistId = video.youtube_playlist_id?.trim();
    if (!playlistId) continue;

    const seriesKey = `${video.channel_id}::pl::${playlistId}`;
    const info = extractSeriesInfo({
      videoId: video.video_id,
      channelId: video.channel_id,
      title: video.title,
      channelTitle: video.channel_title,
      seriesName: video.series_name,
    });

    const cleanPlaylistTitle =
      video.series_name && !video.series_name.includes('[CHIẾU RẠP]')
        ? extractSeriesTitle(video.series_name, video.channel_title, null)
        : '';

    const epItem = buildEpisodeItem(video);

    let bucket = buckets.get(seriesKey);
    if (!bucket) {
      bucket = {
        channelId: video.channel_id,
        channelTitle: video.channel_title || video.channel_id,
        youtubePlaylistId: playlistId,
        playlistTitles: [],
        titles: [],
        items: [],
        videoIds: new Set<string>(),
      };
      buckets.set(seriesKey, bucket);
    }

    if (!bucket.videoIds.has(video.video_id)) {
      bucket.videoIds.add(video.video_id);
      bucket.items.push(epItem);
    }
    bucket.titles.push(info.seriesTitle);
    if (cleanPlaylistTitle.length >= 2) {
      bucket.playlistTitles.push(cleanPlaylistTitle);
      const plSlug = normalizeSeriesSlug(cleanPlaylistTitle);
      if (plSlug.length >= 2) {
        const slugKey = `${video.channel_id}::${plSlug}`;
        if (!playlistKeyByChannelSlug.has(slugKey)) {
          playlistKeyByChannelSlug.set(slugKey, seriesKey);
        }
      }
    }
    if (!info.isStandalone) {
      if (!playlistKeyByChannelSlug.has(info.seriesKey)) {
        playlistKeyByChannelSlug.set(info.seriesKey, seriesKey);
      }
    }
  }

  // Pass 2: Các video lẻ chưa gắn `youtube_playlist_id` — khớp về Playlist cùng kênh nếu trùng slug,
  // nếu không sẽ gom theo tên series chuẩn hóa Unicode NFC như trước
  for (const video of candidates) {
    if (video.youtube_playlist_id?.trim()) continue;

    const info = extractSeriesInfo({
      videoId: video.video_id,
      channelId: video.channel_id,
      title: video.title,
      channelTitle: video.channel_title,
      seriesName: video.series_name,
    });

    const isFacebook =
      video.source_platform === 'facebook' || video.video_id.startsWith('fb_');

    const matchedPlaylistSeriesKey = !info.isStandalone
      ? playlistKeyByChannelSlug.get(info.seriesKey)
      : undefined;
    // Với phim Facebook: khóa gom nhóm DUY NHẤT là normalized_series_title (`fb::${seriesSlug}`),
    // TUYỆT ĐỐI không ghép channel_id hay category để tránh tách đôi 1 bộ thành 2 thẻ.
    const targetSeriesKey = isFacebook
      ? `fb::${info.seriesSlug}`
      : (matchedPlaylistSeriesKey ?? info.seriesKey);

    const epItem = buildEpisodeItem(video);

    let bucket = buckets.get(targetSeriesKey);
    if (!bucket) {
      bucket = {
        channelId: video.channel_id,
        channelTitle: video.channel_title || video.channel_id,
        youtubePlaylistId: null,
        playlistTitles: [],
        titles: [],
        items: [],
        videoIds: new Set<string>(),
      };
      buckets.set(targetSeriesKey, bucket);
    }

    if (!bucket.videoIds.has(video.video_id)) {
      bucket.videoIds.add(video.video_id);
      bucket.items.push(epItem);
    }
    bucket.titles.push(info.seriesTitle);
  }

  const pickBestTitle = (candidatesTitles: string[]): string | null => {
    const valid = candidatesTitles
      .map((t) => t.trim())
      .filter((t) => t.length >= 2);
    if (valid.length === 0) return null;

    const freq = new Map<string, number>();
    for (const t of valid) {
      freq.set(t, (freq.get(t) ?? 0) + 1);
    }
    return [...freq.entries()].sort((a, b) => {
      if (b[1] !== a[1]) return b[1] - a[1];
      return a[0].length - b[0].length;
    })[0][0];
  };

  const groups: SeriesGroup[] = [];

  for (const [seriesKey, bucket] of buckets.entries()) {
    // Phát hiện chiều sắp xếp thực tế của Playlist YouTube (0=Tập 1..N-1=Tập cuối hay đảo ngược)
    let playlistPosIncreasesWithEp = true;
    if (bucket.youtubePlaylistId) {
      const numberedWithPos = bucket.items
        .filter(
          (ep) =>
            ep.episodeSortNumber > 0 &&
            typeof ep.video.playlist_position === 'number',
        )
        .sort(
          (a, b) =>
            (a.video.playlist_position ?? 0) - (b.video.playlist_position ?? 0),
        );
      if (numberedWithPos.length >= 2) {
        playlistPosIncreasesWithEp =
          numberedWithPos[numberedWithPos.length - 1].episodeSortNumber >=
          numberedWithPos[0].episodeSortNumber;
      }
    }

    const computeSortWeight = (ep: SeriesEpisodeItem): number => {
      if (ep.episodeSortNumber > 0) return ep.episodeSortNumber;
      if (
        bucket.youtubePlaylistId &&
        typeof ep.video.playlist_position === 'number'
      ) {
        return playlistPosIncreasesWithEp
          ? ep.video.playlist_position + 1
          : 1_000_000 - ep.video.playlist_position;
      }
      return 0;
    };

    // Sắp xếp danh sách tập giảm dần (Mới nhất trước): trọng số tập -> vị trí playlist -> ngày đăng
    const sortedDesc = [...bucket.items].sort((a, b) => {
      const aWeight = computeSortWeight(a);
      const bWeight = computeSortWeight(b);
      if (aWeight !== bWeight) {
        return bWeight - aWeight;
      }
      return (
        new Date(b.video.published_at).getTime() -
        new Date(a.video.published_at).getTime()
      );
    });

    const latestEpisode = sortedDesc[0];

    // Tập mới nhất theo thời gian đăng thực tế (phục vụ sắp xếp bộ phim)
    const latestByDate = [...bucket.items].sort(
      (a, b) =>
        new Date(b.video.published_at).getTime() -
        new Date(a.video.published_at).getTime(),
    )[0];

    // Ưu tiên tên Playlist chính thức từ YouTube nếu có, sau đó mới lấy tên ngắn chuẩn hóa
    const displayTitle =
      pickBestTitle(bucket.playlistTitles) ??
      pickBestTitle(bucket.titles) ??
      latestEpisode.video.title;

    // Tổng hợp lượt xem và nhãn độ hot toàn bộ phim
    let totalViews = 0;
    let hotBadge: HotBadge = null;
    let hotScore = 0;
    for (const ep of bucket.items) {
      totalViews += Math.max(0, Number(ep.video.view_count ?? 0) || 0);
      const epScore = Number(ep.video.hot_score ?? 0) || 0;
      if (epScore > hotScore) hotScore = epScore;
      const epBadge = normalizeHotBadge(ep.video.hot_badge);
      if (epBadge === 'Phim Hot') {
        hotBadge = 'Phim Hot';
      } else if (epBadge === 'Đáng xem' && hotBadge !== 'Phim Hot') {
        hotBadge = 'Đáng xem';
      }
    }

    // Tìm tập gần nhất mà user đã xem / đang xem dở (theo số tập cao nhất)
    const watchedOrInProgress = sortedDesc.filter(
      (ep) => ep.isWatched || ep.isInProgress,
    );
    const lastWatchedEpisode = watchedOrInProgress[0] ?? null;

    // Xác định hasNewEpisode:
    // 1) Tập mới nhất đăng trong vòng 48 giờ gần đây, HOẶC
    // 2) Bộ phim có tập mới hơn tập gần nhất mà user đã xem trong watch_progress
    const hasNewerThanWatched =
      lastWatchedEpisode !== null &&
      latestEpisode.video.video_id !== lastWatchedEpisode.video.video_id &&
      (latestEpisode.episodeSortNumber > lastWatchedEpisode.episodeSortNumber ||
        new Date(latestEpisode.video.published_at).getTime() >
          new Date(lastWatchedEpisode.video.published_at).getTime());

    const hasNewEpisode = latestByDate.isNew || hasNewerThanWatched;

    // Chọn tập phù hợp nhất khi user click vào thẻ bộ phim:
    // Ưu tiên 1: Tập đang xem dở mới nhất
    // Ưu tiên 2: Tập kế tiếp sau tập vừa xem xong
    // Ưu tiên 3: Tập mới nhất
    const inProgressEp = sortedDesc.find((ep) => ep.isInProgress);
    let recommendedEpisode: SeriesEpisodeItem = latestEpisode;

    if (inProgressEp) {
      recommendedEpisode = inProgressEp;
    } else if (lastWatchedEpisode && lastWatchedEpisode.isWatched) {
      const sortedAsc = [...sortedDesc].reverse();
      const watchedIdx = sortedAsc.findIndex(
        (ep) => ep.video.video_id === lastWatchedEpisode.video.video_id,
      );
      if (watchedIdx >= 0 && watchedIdx + 1 < sortedAsc.length) {
        recommendedEpisode = sortedAsc[watchedIdx + 1];
      }
    }

    const isJunkSeriesChannel = (name: string | null | undefined) => {
      const s = (name ?? '').trim();
      return (
        !s ||
        /^(?:\(\d+\)\s*)?facebook(?:\s*video|\s*imports?)?$/i.test(s) ||
        /^(?:đoạn\s*chat|watch|reels?)$/i.test(s)
      );
    };

    const bestChannelEp =
      (!isJunkSeriesChannel(latestEpisode.video.channel_title)
        ? latestEpisode
        : sortedDesc.find(
            (ep) => !isJunkSeriesChannel(ep.video.channel_title),
          )) ?? latestEpisode;

    const bestGenreCounts = new Map<string, number>();
    for (const ep of sortedDesc) {
      const g = (ep.video.detected_genre ?? '').trim();
      if (g && g.toLowerCase() !== 'chung') {
        bestGenreCounts.set(g, (bestGenreCounts.get(g) ?? 0) + 1);
      }
    }
    let resolvedSeriesGenre = latestEpisode.video.detected_genre;
    if (bestGenreCounts.size > 0) {
      resolvedSeriesGenre =
        Array.from(bestGenreCounts.entries()).sort((a, b) => b[1] - a[1])[0]?.[0] ??
        resolvedSeriesGenre;
    }

    groups.push({
      seriesKey,
      youtubePlaylistId: bucket.youtubePlaylistId,
      seriesTitle: displayTitle,
      channelId: bestChannelEp.video.channel_id || bucket.channelId,
      channelTitle:
        bestChannelEp.video.channel_title || bucket.channelTitle,
      detectedGenre: resolvePrimaryGenre(resolvedSeriesGenre),
      coverThumbnailUrl:
        latestEpisode.video.thumbnail_url ||
        sortedDesc.find((ep) => Boolean(ep.video.thumbnail_url))?.video
          .thumbnail_url ||
        null,
      totalEpisodes: sortedDesc.length,
      totalViews,
      hotBadge,
      hotScore,
      latestEpisode,
      latestPublishedAt: latestByDate.video.published_at,
      episodes: sortedDesc,
      hasNewEpisode,
      lastWatchedEpisode,
      recommendedEpisode,
    });
  }

  // Ưu tiên bộ có tập mới & bộ vừa đăng tập mới nhất lên đầu
  groups.sort((a, b) => {
    if (a.hasNewEpisode !== b.hasNewEpisode) {
      return a.hasNewEpisode ? -1 : 1;
    }
    return (
      new Date(b.latestPublishedAt).getTime() -
      new Date(a.latestPublishedAt).getTime()
    );
  });

  return groups;
}

export const FACEBOOK_UNGROUPED_SERIES_TITLE = 'Chưa gom bộ (Video lẻ)';

/**
 * Khóa chuẩn hóa duy nhất cho tên bộ phim Facebook:
 * `.trim().toLowerCase().replace(/\s+/g, ' ')` kết hợp bỏ dấu & ký tự đặc biệt thừa (`normalizeSeriesSlug`)
 * để 100% tập có khoảng trắng thừa hoặc lệch hoa/thường luôn rơi vào đúng 1 bộ duy nhất.
 */
export function normalizeFacebookSeriesKey(
  seriesTitle: string | null | undefined,
): string {
  const collapsed = (seriesTitle ?? '').trim().replace(/\s+/g, ' ');
  if (!collapsed) return 'chua-gom-bo-video-le';
  return normalizeSeriesSlug(collapsed) || collapsed.toLowerCase();
}

/**
 * SINGLE SOURCE OF TRUTH cho Kho Phim FB — dùng chung cho CẢ Sảnh `UnifiedCinemaWorkspace` LẪN Modal `FacebookSeriesOrganizer`.
 * - Gom nhóm DUY NHẤT theo `normalizeFacebookSeriesKey(series_name)` (chỉ fallback sang `cleanSeriesTitleFromMetadata(title)` nếu `series_name` trống).
 * - TUYỆT ĐỐI không tách đôi theo `channel_id`, `channel_title`, `category` hay khoảng trắng thừa cuối chuỗi.
 * - Đảm bảo số bộ và danh sách tập ngoài sảnh luôn khớp 100% với Modal Quản lý Bộ & Tập.
 */
export function groupFacebookVideosIntoSeries(
  videos: CinemaVideoItem[],
  nowMs: number = Date.now(),
): SeriesGroup[] {
  const fbVideos = videos.filter(
    (v) =>
      !v.is_unavailable &&
      (v.source_platform === 'facebook' || v.video_id.startsWith('fb_')),
  );

  interface FbBucket {
    canonicalTitle: string;
    items: SeriesEpisodeItem[];
    videoIds: Set<string>;
  }

  const buckets = new Map<string, FbBucket>();

  for (const video of fbVideos) {
    const rawSeriesName = (video.series_name ?? '').trim().replace(/\s+/g, ' ');
    const fallbackFromTitle = rawSeriesName
      ? ''
      : cleanSeriesTitleFromMetadata(video.title || '').trim().replace(/\s+/g, ' ');
    const resolvedTitle =
      rawSeriesName || fallbackFromTitle || FACEBOOK_UNGROUPED_SERIES_TITLE;

    const normKey = normalizeFacebookSeriesKey(resolvedTitle);
    const seriesKey = `fb::${normKey}`;

    const parsed = parseEpisodeInfo(video.title, video.episode_number);
    const publishedMs = new Date(video.published_at).getTime();
    const isNew =
      Number.isFinite(publishedMs) && nowMs - publishedMs <= FORTY_EIGHT_HOURS_MS;
    const duration = video.duration_seconds;
    const progressRatio = duration > 0 ? video.progress_seconds / duration : 0;
    const isWatched = video.is_completed || progressRatio >= 0.9;
    const isInProgress = !isWatched && video.progress_seconds > 15;

    const explicitLabel = video.episode_label?.trim();
    const episodeLabel = explicitLabel
      ? explicitLabel
      : parsed.hasExplicitMarker
        ? parsed.episodeLabel
        : `Tập ${video.episode_number ?? video.playlist_position ?? 1}`;

    const sortNum =
      video.episode_number ??
      (parsed.episodeSortNumber > 0
        ? parsed.episodeSortNumber
        : video.playlist_position ?? 0);

    const epItem: SeriesEpisodeItem = {
      video,
      episodeLabel,
      episodeSortNumber: sortNum,
      seasonNumber: parsed.seasonNumber,
      isNew,
      isWatched,
      isInProgress,
    };

    let bucket = buckets.get(seriesKey);
    if (!bucket) {
      bucket = {
        canonicalTitle: resolvedTitle,
        items: [],
        videoIds: new Set<string>(),
      };
      buckets.set(seriesKey, bucket);
    } else if (
      bucket.canonicalTitle === FACEBOOK_UNGROUPED_SERIES_TITLE &&
      resolvedTitle !== FACEBOOK_UNGROUPED_SERIES_TITLE
    ) {
      bucket.canonicalTitle = resolvedTitle;
    }

    if (!bucket.videoIds.has(video.video_id)) {
      bucket.videoIds.add(video.video_id);
      bucket.items.push(epItem);
    }
  }

  const isJunkChannel = (name: string | null | undefined) => {
    const s = (name ?? '').trim();
    return (
      !s ||
      /^(?:\(\d+\)\s*)?facebook(?:\s*video|\s*imports?)?$/i.test(s) ||
      /^(?:đoạn\s*chat|watch|reels?)$/i.test(s)
    );
  };

  const groups: SeriesGroup[] = [];

  for (const [seriesKey, bucket] of buckets.entries()) {
    if (bucket.items.length === 0) continue;

    // Sắp xếp giảm dần theo episodeSortNumber / playlist_position để khớp quy ước `episodes` của SeriesGroup
    const sortedDesc = [...bucket.items].sort((a, b) => {
      if (a.episodeSortNumber !== b.episodeSortNumber) {
        return b.episodeSortNumber - a.episodeSortNumber;
      }
      const posA = a.video.playlist_position ?? 0;
      const posB = b.video.playlist_position ?? 0;
      if (posA !== posB) return posB - posA;
      return (
        new Date(b.video.published_at).getTime() -
        new Date(a.video.published_at).getTime()
      );
    });

    const latestEpisode = sortedDesc[0];
    const latestByDate = [...sortedDesc].sort(
      (a, b) =>
        new Date(b.video.published_at).getTime() -
        new Date(a.video.published_at).getTime(),
    )[0];

    const bestChannelEp =
      (!isJunkChannel(latestEpisode.video.channel_title)
        ? latestEpisode
        : sortedDesc.find((ep) => !isJunkChannel(ep.video.channel_title))) ??
      latestEpisode;

    const genreCounts = new Map<string, number>();
    for (const ep of sortedDesc) {
      const g = (ep.video.detected_genre ?? '').trim();
      if (g && g.toLowerCase() !== 'chung') {
        genreCounts.set(g, (genreCounts.get(g) ?? 0) + 1);
      }
    }
    const bestGenre =
      genreCounts.size > 0
        ? (Array.from(genreCounts.entries()).sort((a, b) => b[1] - a[1])[0]?.[0] ??
          latestEpisode.video.detected_genre)
        : latestEpisode.video.detected_genre;

    const coverThumbnailUrl =
      latestEpisode.video.thumbnail_url ||
      sortedDesc.find((ep) => Boolean(ep.video.thumbnail_url))?.video
        .thumbnail_url ||
      null;

    const totalViews = sortedDesc.reduce(
      (sum, ep) => sum + (ep.video.view_count ?? 0),
      0,
    );

    const watchedEpisodes = sortedDesc
      .filter((ep) => ep.video.last_watched_at || ep.isWatched || ep.isInProgress)
      .sort((a, b) => {
        const tA = a.video.last_watched_at
          ? new Date(a.video.last_watched_at).getTime()
          : 0;
        const tB = b.video.last_watched_at
          ? new Date(b.video.last_watched_at).getTime()
          : 0;
        if (tA !== tB) return tB - tA;
        return b.episodeSortNumber - a.episodeSortNumber;
      });
    const lastWatchedEpisode = watchedEpisodes[0] ?? null;

    const inProgressEp = sortedDesc.find((ep) => ep.isInProgress);
    let recommendedEpisode = latestEpisode;
    if (inProgressEp) {
      recommendedEpisode = inProgressEp;
    } else if (lastWatchedEpisode && lastWatchedEpisode.isWatched) {
      const sortedAsc = [...sortedDesc].reverse();
      const watchedIdx = sortedAsc.findIndex(
        (ep) => ep.video.video_id === lastWatchedEpisode.video.video_id,
      );
      if (watchedIdx >= 0 && watchedIdx + 1 < sortedAsc.length) {
        recommendedEpisode = sortedAsc[watchedIdx + 1];
      }
    }

    groups.push({
      seriesKey,
      youtubePlaylistId: null,
      seriesTitle: bucket.canonicalTitle,
      channelId: bestChannelEp.video.channel_id,
      channelTitle: bestChannelEp.video.channel_title || 'Facebook Video',
      detectedGenre: resolvePrimaryGenre(bestGenre),
      coverThumbnailUrl,
      totalEpisodes: sortedDesc.length,
      totalViews,
      hotBadge: null,
      hotScore: 0,
      latestEpisode,
      latestPublishedAt: latestByDate.video.published_at,
      episodes: sortedDesc,
      hasNewEpisode: latestByDate.isNew,
      lastWatchedEpisode,
      recommendedEpisode,
    });
  }

  groups.sort(
    (a, b) =>
      new Date(b.latestPublishedAt).getTime() -
      new Date(a.latestPublishedAt).getTime(),
  );

  return groups;
}
