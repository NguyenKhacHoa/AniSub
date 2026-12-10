import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  analyzeSeriesCoverage,
  cleanSeriesTitleFromMetadata,
  extractCoveredEpisodeRange,
  groupFacebookVideosIntoSeries,
  groupVideosIntoSeries,
  matchExistingSeriesTitle,
  parseEpisodeInfo,
} from '@/lib/series-parser';
import {
  extractCleanSeriesName,
  extractRealSeriesTitle,
  isGenericFbHeader,
  isInvalidSeriesTitle,
  parseFacebookItemByRegex,
  stripLeadingFbMetrics,
} from '@/lib/facebook/metadata';
import { resolveVideoGenreForUser } from '@/lib/workspace/loader';
import {
  extractFanpageNameFromOgTitle,
  normalizeFacebookVideoUrl,
  parseFacebookDurationSeconds,
  planSmartDeltaFacebookRows,
  resolveFacebookBatchSeriesTitles,
  sanitizeFacebookAuthorName,
} from '@/app/api/videos/import-facebook/route';
import {
  buildFacebookBookmarkletCode,
  extractFacebookItemsFromDocument,
  parseBulkFacebookInput,
} from '@/components/workspace/FacebookImportModal';
import type { CinemaVideoItem } from '@/types/workspace';

// Mock Auth & Supabase Admin cho các test API route facebook-organize
const mockVerifyWhitelistedUser = vi.fn();
const mockFrom = vi.fn();

vi.mock('@/lib/auth/whitelist', () => ({
  getAdminEmail: () => 'hoa590472@gmail.com',
  isAdminEmail: (email: string | null | undefined) =>
    (email ?? '').trim().toLowerCase() === 'hoa590472@gmail.com',
  verifyWhitelistedUser: (...args: unknown[]) =>
    mockVerifyWhitelistedUser(...args),
  verifyAdminUser: (...args: unknown[]) =>
    mockVerifyWhitelistedUser(...args),
}));

vi.mock('@/lib/supabase/server', () => ({
  createAdminClient: () => ({
    from: (...args: unknown[]) => mockFrom(...args),
  }),
}));

describe('AniSub Facebook Cinema — Automated Test Suite', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  // =========================================================================
  // 1. Test Parser & Gom nhóm (Series Title, Prefix Match, Episode Label, URL ID)
  // =========================================================================
  describe('1. Parser & Gom nhóm Bộ Phim Facebook', () => {
    it('giữ nguyên nhãn "Mùa 5 - 8" và tách sạch tên phim "[16+] Mùa 5 - 8 | Sơn Hải Tàng Khư..."', () => {
      const raw = '[16+] Mùa 5 - 8 | Sơn Hải Tàng Khư - Full Thuyết Minh';
      const parsedEp = parseEpisodeInfo(raw);
      expect(parsedEp.episodeLabel).toBe('Mùa 5 - 8');
      expect(parsedEp.episodeStart).toBe(5);
      expect(parsedEp.episodeEnd).toBe(8);

      const rx = parseFacebookItemByRegex({
        userPrefix: '',
        ogTitle: raw,
        ogDescription: null,
      });
      expect(rx.episodeLabel).toBe('Mùa 5 - 8');
      expect(rx.episodeNumber).toBe(5);
      expect(rx.seriesTitle).toBe('Sơn Hải Tàng Khư');
    });

    it('cắt bỏ phụ đề "tóm tắt: Tiêu Trần" và tự gộp tiền tố vào bộ phim gốc đã có', () => {
      const baseTitle =
        'Tro Tàn Cửu Châu Ta Xuyên Không Về Cổ Đại Dùng Kiến Thức Hiện Đại Xoay Chuyển Càn Khôn';
      const dirtyTitle = `${baseTitle} tóm tắt: Tiêu Trần`;

      const cleaned = cleanSeriesTitleFromMetadata(dirtyTitle);
      expect(cleaned).toBe(baseTitle);

      const matched = matchExistingSeriesTitle(dirtyTitle, [baseTitle]);
      expect(matched).toBe(baseTitle);

      // Ngay cả khi chuỗi dài hơn có thêm mô tả sau tên gốc -> vẫn khớp tiền tố >= 18 ký tự
      const longerVariant = `${baseTitle} Phần Kết Cực Mãn Nhãn`;
      expect(matchExistingSeriesTitle(longerVariant, [baseTitle])).toBe(
        baseTitle,
      );
    });

    it('cắt bỏ hậu tố "- Mùa 1", "- Mùa 4", ", Mùa 2" ở cuối tên phim để gom về chung 1 bộ duy nhất', () => {
      const m1 = parseFacebookItemByRegex({
        userPrefix: '',
        ogTitle: 'Thái Huyền Thai Châu Truyện - Mùa 1',
        ogDescription: null,
      });
      const m4 = parseFacebookItemByRegex({
        userPrefix: '',
        ogTitle: 'Thái Huyền Thai Châu Truyện - Mùa 4',
        ogDescription: null,
      });
      const m2Comma = parseFacebookItemByRegex({
        userPrefix: '',
        ogTitle: 'Thái Huyền Thai Châu Truyện, Mùa 2',
        ogDescription: null,
      });

      expect(m1.seriesTitle).toBe('Thái Huyền Thai Châu Truyện');
      expect(m1.episodeLabel).toBe('Mùa 1');
      expect(m4.seriesTitle).toBe('Thái Huyền Thai Châu Truyện');
      expect(m4.episodeLabel).toBe('Mùa 4');
      expect(m2Comma.seriesTitle).toBe('Thái Huyền Thai Châu Truyện');
      expect(m2Comma.episodeLabel).toBe('Mùa 2');
    });

    it('chống gộp nhầm 2 bộ phim khác tên (Tro Tàn Cửu Châu vs Thái Huyền Thai Châu Truyện) và đặt tên tạm khi rỗng', () => {
      const s1 =
        'Tro Tàn Cửu Châu Ta Xuyên Không Về Cổ Đại Dùng Kiến Thức Hiện Đại Xoay Chuyển Càn Khôn';
      const s2 = 'Thái Huyền Thai Châu Truyện';
      expect(matchExistingSeriesTitle(s2, [s1])).toBeNull();
      expect(matchExistingSeriesTitle(s1, [s2])).toBeNull();

      // URL không có tiêu đề -> đặt tên tạm "Video Facebook chưa phân loại"
      const unnamed = parseFacebookItemByRegex({
        userPrefix: '',
        ogTitle: null,
        ogDescription: null,
      });
      expect(unnamed.seriesTitle).toBe('Video Facebook chưa phân loại');

      // Giữ nguyên dải "Tập 1-25" không bị cắt mất
      const epRange = parseFacebookItemByRegex({
        userPrefix: '',
        ogTitle: 'Tập 1 - 25 | Kiếm Lai Thuyết Minh',
        ogDescription: null,
      });
      expect(epRange.episodeLabel).toBe('Tập 1-25');
      expect(epRange.episodeNumber).toBe(1);
      expect(epRange.seriesTitle).toBe('Kiếm Lai');
    });

    it('lọc bỏ các tên kênh UI rác của Facebook ("(3) Facebook", "Đoạn chat", "Watch", "Reels") và bóc chuẩn tên Fanpage từ og:title', () => {
      expect(sanitizeFacebookAuthorName('(3) Facebook')).toBeNull();
      expect(sanitizeFacebookAuthorName('(12) Facebook')).toBeNull();
      expect(sanitizeFacebookAuthorName('Facebook')).toBeNull();
      expect(sanitizeFacebookAuthorName('Đoạn chat')).toBeNull();
      expect(sanitizeFacebookAuthorName('Thông báo')).toBeNull();
      expect(sanitizeFacebookAuthorName('Watch')).toBeNull();
      expect(sanitizeFacebookAuthorName('Reels')).toBeNull();
      expect(sanitizeFacebookAuthorName('Mễ Lạc Review · Theo dõi')).toBe(
        'Mễ Lạc Review',
      );
      expect(sanitizeFacebookAuthorName('Rạp Phim Hoạt Hình 2D')).toBe(
        'Rạp Phim Hoạt Hình 2D',
      );

      expect(extractFanpageNameFromOgTitle('Mễ Lạc Review | Facebook')).toBe(
        'Mễ Lạc Review',
      );
      expect(extractFanpageNameFromOgTitle('Mễ Lạc Review - Facebook')).toBe(
        'Mễ Lạc Review',
      );
      expect(
        extractFanpageNameFromOgTitle('Mùa 1 - 4 Sơn Hải | Mễ Lạc Review'),
      ).toBe('Mễ Lạc Review');
      expect(extractFanpageNameFromOgTitle('(3) Facebook')).toBeNull();
    });

    it('stripLeadingFbMetrics: bảo toàn 100% tiêu đề phim bình thường và lọc sạch tiền tố thống kê Facebook ở đầu', () => {
      // Nhóm 1: Tiêu đề bình thường -> PHẢI giữ nguyên 100% từng ký tự
      const normalTitles = [
        'Thái Huyền Thai Châu Truyện',
        'Tụ Bảo Tiên Bồn: Tạp Linh Căn Mới Là BOSS Thật Sự',
        'Võ Phu Bám Đất, Ai Dạy Hắn Luyện Kiếm Ngự Không Thế Này',
        'Ngạo Cốt Cũng Hóa Nhu Tình',
      ];
      for (const title of normalTitles) {
        expect(stripLeadingFbMetrics(title)).toBe(title);
      }

      // Nhóm 2: Tiêu đề dính cụm thống kê Facebook ở đầu -> lọc sạch phần thống kê, giữ tên phim
      expect(
        stripLeadingFbMetrics(
          '166K lượt xem · 1,1K cảm xúc | Xưởng Đen Phế Thổ: Bắt Đầu Từ Chế Tạo Đạn Cấp Một',
        ),
      ).toBe('Xưởng Đen Phế Thổ: Bắt Đầu Từ Chế Tạo Đạn Cấp Một');

      // Chuỗi chỉ chứa thống kê -> trả về rỗng
      expect(stripLeadingFbMetrics('166K lượt xem · 1,1K cảm xúc')).toBe('');

      // Fallback sang og:description khi og:title chỉ chứa chuỗi thống kê
      const fallbackFromDesc = parseFacebookItemByRegex({
        userPrefix: '',
        ogTitle: '166K lượt xem · 1,1K cảm xúc',
        ogDescription:
          'Mùa 1 - 3 | Xưởng Đen Phế Thổ: Bắt Đầu Từ Chế Tạo Đạn Cấp Một',
      });
      expect(fallbackFromDesc.seriesTitle).not.toContain('lượt xem');
      expect(fallbackFromDesc.seriesTitle).not.toContain('cảm xúc');
      expect(fallbackFromDesc.seriesTitle).toContain('Xưởng Đen Phế Thổ');

      // Khi cả og:title chỉ có thống kê và không có og:description -> trả về tên tạm an toàn, KHÔNG trả về chuỗi thống kê
      const metricsOnly = parseFacebookItemByRegex({
        userPrefix: '',
        ogTitle: '166K lượt xem · 1,1K cảm xúc',
        ogDescription: null,
      });
      expect(metricsOnly.seriesTitle).toBe('Phim Facebook (Chưa rõ tên)');
      expect(metricsOnly.seriesTitle).not.toContain('lượt xem');
    });

    it('extractRealSeriesTitle: bỏ qua tiêu đề chuyên mục ("Tình Báo Hàng Ngày") lấy dòng tên phim thật, và bảo toàn 100% các bộ bình thường', () => {
      // Nhận diện đúng các nhãn chuyên mục Fanpage
      expect(isGenericFbHeader('Tình Báo Hàng Ngày')).toBe(true);
      expect(isGenericFbHeader('Góc Review:')).toBe(true);
      expect(isGenericFbHeader('Phim Hay Mỗi Ngày')).toBe(true);
      expect(isGenericFbHeader('Thủ tiết ba năm, phu quân Nguyên Anh đã trở về')).toBe(false);

      // Bỏ qua dòng đầu "Tình Báo Hàng Ngày" -> lấy ngay dòng tên phim thật
      const captionWithGenericHeader =
        'Tình Báo Hàng Ngày\nThủ tiết ba năm, phu quân Nguyên Anh đã trở về\nTập 1 - Vietsub';
      expect(
        extractRealSeriesTitle({ caption: captionWithGenericHeader }),
      ).toBe('Thủ tiết ba năm, phu quân Nguyên Anh đã trở về');

      const parsedGeneric = parseFacebookItemByRegex({
        userPrefix: '',
        ogTitle: 'Tình Báo Hàng Ngày',
        ogDescription: captionWithGenericHeader,
      });
      expect(parsedGeneric.seriesTitle).toBe(
        'Thủ tiết ba năm, phu quân Nguyên Anh đã trở về',
      );
      expect(parsedGeneric.episodeLabel).toBe('Tập 1');

      // Bảo toàn 100% các tên phim bình thường (kể cả có dấu hai chấm ":")
      const intact1 = 'Thái Huyền Thai Châu Truyện';
      const intact2 = 'Tụ Bảo Tiên Bồn: Tạp Linh Căn Mới Là BOSS Thật Sự';
      expect(extractRealSeriesTitle({ ogTitle: intact1 })).toBe(intact1);
      expect(extractRealSeriesTitle({ ogTitle: intact2 })).toBe(intact2);
      expect(
        parseFacebookItemByRegex({
          userPrefix: '',
          ogTitle: intact1,
          ogDescription: null,
        }).seriesTitle,
      ).toBe(intact1);
      expect(
        parseFacebookItemByRegex({
          userPrefix: '',
          ogTitle: intact2,
          ogDescription: null,
        }).seriesTitle,
      ).toBe(intact2);
    });

    it('bắt đủ 100% 10 định dạng link Facebook (kể cả fb.com, /reels/, /video.php, /share/v|r|p/, fb.watch, l.facebook.com) với 10 videoId duy nhất không trùng lặp', () => {
      const tenRawLinks = [
        'https://www.facebook.com/watch/?v=100000000001&mibextid=abc&rdid=xyz',
        'https://fb.com/watch?v=100000000002&ref=sharing',
        'https://www.facebook.com/reel/200000000003/?s=single_unit&__cft__[0]=abc',
        'https://www.facebook.com/reels/200000000004/?mibextid=123',
        'https://www.facebook.com/melacreview/videos/300000000005/?__tn__=k',
        'https://www.facebook.com/video.php?v=400000000006&ref=embed',
        'https://www.facebook.com/share/v/1AbCdEfGh7/?mibextid=wwXIfr',
        'https://www.facebook.com/share/r/1XyZwVuTs8/?mibextid=wwXIfr',
        'https://fb.watch/kLmNoPqR9/?mibextid=v7YzmG',
        'https://l.facebook.com/l.php?u=https%3A%2F%2Fwww.facebook.com%2Fshare%2Fp%2F1PqRsTuVw10%2F%3Fmibextid%3Dabc&h=AT0xyz',
      ];

      // 1) Kiểm tra ô dán hàng loạt (parseBulkFacebookInput) bắt đủ 10/10 link
      const bulkParsed = parseBulkFacebookInput(tenRawLinks.join('\n'));
      expect(bulkParsed.items).toHaveLength(10);

      // 2) Kiểm tra chuẩn hóa URL & sinh 10 videoId hoàn toàn khác nhau, sạch tracking params
      const normalizedList = bulkParsed.items.map((it) =>
        normalizeFacebookVideoUrl(it.url),
      );
      expect(normalizedList.every((n) => n !== null)).toBe(true);

      const ids = normalizedList.map((n) => n!.videoId);
      expect(ids.every((id) => id.startsWith('fb_') && id.length >= 8)).toBe(
        true,
      );
      expect(new Set(ids).size).toBe(10);

      // Xác nhận query tracking bị xóa sạch nhưng tham số v= được giữ nguyên
      expect(normalizedList[0]!.canonicalUrl).toBe(
        'https://www.facebook.com/watch/?v=100000000001',
      );
      expect(normalizedList[1]!.canonicalUrl).toBe(
        'https://www.facebook.com/watch/?v=100000000002',
      );
      expect(normalizedList[9]!.canonicalUrl).toBe(
        'https://www.facebook.com/share/p/1PqRsTuVw10',
      );
    });

    it('Bookmarklet DOM extractor quét đủ 8 thẻ <a href> (Mùa 1..Mùa 8), bỏ qua nút "Tình Báo Hàng Ngày" và gắn đúng tên phim chuẩn', () => {
      const mockAnchors = [
        {
          href: 'https://www.facebook.com/tinhbaohangngay',
          innerText: 'Tình Báo Hàng Ngày',
        },
        {
          href: 'https://www.facebook.com/reel/800000000001/?mibextid=abc',
          innerText: 'Mùa 1',
        },
        {
          href: 'https://www.facebook.com/reel/800000000002/?mibextid=abc',
          innerText: 'Mùa 2',
        },
        {
          href: 'https://www.facebook.com/watch/?v=800000000003&ref=sharing',
          innerText: 'Mùa 3',
        },
        {
          href: 'https://www.facebook.com/fanpage/videos/800000000004/',
          innerText: 'Mùa 4',
        },
        {
          href: 'https://www.facebook.com/share/v/1SeasonFive05/?mibextid=xyz',
          innerText: 'Mùa 5',
        },
        {
          href: 'https://fb.watch/seasonSix06/?mibextid=xyz',
          innerText: 'Mùa 6',
        },
        {
          href: 'https://l.facebook.com/l.php?u=https%3A%2F%2Fwww.facebook.com%2Freel%2F800000000007%2F%3Fmibextid%3Dabc&h=AT1',
          innerText: 'Mùa 7',
        },
        {
          href: 'https://www.facebook.com/reels/800000000008/',
          innerText: 'Mùa 8',
        },
      ];

      const mockDoc = {
        querySelectorAll: (sel: string) =>
          sel === 'a[href]' ? mockAnchors : [],
        body: {
          innerText:
            'Tình Báo Hàng Ngày\n166K lượt xem · 1,1K cảm xúc\nThủ tiết ba năm, phu quân Nguyên Anh đã trở về\nMùa 1\nMùa 2\nMùa 3\nMùa 4\nMùa 5\nMùa 6\nMùa 7\nMùa 8',
        },
      };

      const extracted = extractFacebookItemsFromDocument(
        mockDoc,
        'https://www.facebook.com/tinhbaohangngay/posts/pfbid02summaryPost',
      );

      expect(extracted).toHaveLength(8);
      extracted.forEach((item, idx) => {
        const expectedSeason = `Mùa ${idx + 1}`;
        expect(item.title).toContain(expectedSeason);
        expect(item.title).toContain(
          'Thủ tiết ba năm, phu quân Nguyên Anh đã trở về',
        );
        expect(item.title).not.toContain('Tình Báo Hàng Ngày');
        expect(item.title).not.toContain('166K lượt xem');
      });

      // Xác nhận mã Bookmarklet sinh ra quét trực tiếp toàn bộ document (loại thanh nav/banner và cột gợi ý khi > 1 link)
      const bmCode = decodeURIComponent(
        buildFacebookBookmarkletCode('https://ani-sub-silk.vercel.app'),
      );
      expect(bmCode).toContain("document.querySelectorAll('a[href]')");
      expect(bmCode).toContain('div[role="banner"]');
      expect(bmCode).toContain('phần/tập! Đang chuyển sang AniSub...');
    });

    it('Cao Vũ 4 biến thể ("(tiếp)", "(END)", dính disclaimer AI, dính "Bộ phim lấy bối cảnh...") đều gom đúng 1 bộ duy nhất và giữ nguyên 100% các bộ cũ', () => {
      // 1. Nhãn trạng thái ngắn phải bị loại khỏi series_title
      expect(isInvalidSeriesTitle('(tiếp)')).toBe(true);
      expect(isInvalidSeriesTitle('(END)')).toBe(true);
      expect(isInvalidSeriesTitle('(Full)')).toBe(true);
      expect(isInvalidSeriesTitle('Mùa 3')).toBe(true);
      expect(isInvalidSeriesTitle('Cao Vũ: Tôi Trở Thành Võ Giả Toàn Hệ')).toBe(
        false,
      );

      // 2. Cắt sạch disclaimer AI & mô tả "Bộ phim lấy bối cảnh..."
      expect(
        extractCleanSeriesName(
          'Cao Vũ: Tôi Trở Thành Võ Giả Toàn Hệ (Nội dung giải trí hư cấu hỗ trợ bởi AI • Phù hợp khán giả từ 16 tuổi) Bộ phim lấy bối cảnh tại một thế giới song song...',
        ),
      ).toBe('Cao Vũ: Tôi Trở Thành Võ Giả Toàn Hệ');
      expect(
        extractCleanSeriesName(
          'Cao Vũ: Tôi Trở Thành Võ Giả Toàn Hệ Bộ phim lấy bối cảnh tại một thế giới song song...',
        ),
      ).toBe('Cao Vũ: Tôi Trở Thành Võ Giả Toàn Hệ');
      expect(extractCleanSeriesName('(tiếp)')).toBe('');
      expect(extractCleanSeriesName('(END)')).toBe('');

      // 3. Gom cả 4 biến thể trong cùng 1 lô về ĐÚNG 1 series_title duy nhất
      const batchResolved = resolveFacebookBatchSeriesTitles(
        [
          '(tiếp)',
          '(END)',
          'Cao Vũ: Tôi Trở Thành Võ Giả Toàn Hệ (Nội dung giải trí hư cấu hỗ trợ bởi AI • Phù hợp khán giả từ 16 tuổi) Bộ phim lấy bối cảnh...',
          'Cao Vũ: Tôi Trở Thành Võ Giả Toàn Hệ Bộ phim lấy bối cảnh tại một thế giới song song...',
        ],
        'Cao Vũ: Tôi Trở Thành Võ Giả Toàn Hệ',
      );
      expect(batchResolved).toEqual([
        'Cao Vũ: Tôi Trở Thành Võ Giả Toàn Hệ',
        'Cao Vũ: Tôi Trở Thành Võ Giả Toàn Hệ',
        'Cao Vũ: Tôi Trở Thành Võ Giả Toàn Hệ',
        'Cao Vũ: Tôi Trở Thành Võ Giả Toàn Hệ',
      ]);
      expect(new Set(batchResolved).size).toBe(1);

      // 4. Bảo toàn 100% các bộ phim bình thường đang có
      expect(extractCleanSeriesName('Thái Huyền Thai Châu Truyện')).toBe(
        'Thái Huyền Thai Châu Truyện',
      );
      expect(
        extractCleanSeriesName(
          'Tụ Bảo Tiên Bồn: Tạp Linh Căn Mới Là BOSS Thật Sự',
        ),
      ).toBe('Tụ Bảo Tiên Bồn: Tạp Linh Căn Mới Là BOSS Thật Sự');
    });

    it('Bài viết kênh "Mễ Lạc Review" (1 video chính + 4 link trong bình luận): quét đủ 5 phần, channel_title = "Mễ Lạc Review", tuyệt đối không lấy tên kênh làm series_title', () => {
      const headingLinks = [
        {
          href: 'https://www.facebook.com/melacreview',
          innerText: 'Mễ Lạc Review',
        },
      ];
      const commentAnchors = [
        {
          href: 'https://www.facebook.com/melacreview',
          innerText: 'Mễ Lạc Review',
        },
        {
          href: 'https://www.facebook.com/reel/900000000002/?mibextid=abc',
          innerText: 'Phần 2',
        },
        {
          href: 'https://www.facebook.com/reel/900000000003/?mibextid=abc',
          innerText: 'Phần 3',
        },
        {
          href: 'https://www.facebook.com/watch/?v=900000000004&ref=sharing',
          innerText: 'Phần 4',
        },
        {
          href: 'https://fb.watch/meLacPart5/',
          innerText: 'Phần 5',
        },
      ];

      const mockDoc = {
        querySelectorAll: (sel: string) => {
          if (sel === 'a[href]') return commentAnchors;
          if (sel.includes('h2 a')) return headingLinks;
          return [];
        },
        body: {
          innerText:
            'Mễ Lạc Review\nThủ tiết ba năm, phu quân Nguyên Anh đã trở về\nPhần 2\nPhần 3\nPhần 4\nPhần 5',
        },
      };

      const extracted = extractFacebookItemsFromDocument(
        mockDoc,
        'https://www.facebook.com/reel/900000000001/',
      );

      // 1 video chính (location.href) + 4 link trong bình luận = ĐỦ 5 PHẦN
      expect(extracted).toHaveLength(5);
      expect(extracted[0].url).toBe(
        'https://www.facebook.com/reel/900000000001/',
      );
      for (const item of extracted) {
        expect(item.author).toBe('Mễ Lạc Review');
        expect(item.title).toContain(
          'Thủ tiết ba năm, phu quân Nguyên Anh đã trở về',
        );
        expect(item.title?.toLowerCase()).not.toBe('mễ lạc review');
      }

      // Backend parser: cấm tuyệt đối lấy authorName ("Mễ Lạc Review") làm seriesTitle
      const backendParsed = parseFacebookItemByRegex({
        userPrefix: 'Mễ Lạc Review',
        ogTitle: 'Mễ Lạc Review',
        ogDescription: 'Thủ tiết ba năm, phu quân Nguyên Anh đã trở về - Phần 1',
        authorName: 'Mễ Lạc Review',
      });
      expect(backendParsed.seriesTitle).toBe(
        'Thủ tiết ba năm, phu quân Nguyên Anh đã trở về',
      );
      expect(backendParsed.seriesTitle.toLowerCase()).not.toBe('mễ lạc review');

      // Kiểm tra mã Bookmarklet có prompt gợi ý (Kênh: ...) và tự mở rộng bình luận chờ 350ms
      const bmCode = decodeURIComponent(
        buildFacebookBookmarkletCode('https://ani-sub-silk.vercel.app'),
      );
      expect(bmCode).toContain(' (Kênh: ');
      expect(bmCode).toContain('xem thêm bình luận');
      expect(bmCode).toContain(',350);');
    });

    it('sinh video_id duy nhất fb_<fbVideoId> cho mọi định dạng URL Facebook', () => {
      const reel = normalizeFacebookVideoUrl(
        'https://www.facebook.com/reel/123456789012345/?s=single_unit',
      );
      const watch = normalizeFacebookVideoUrl(
        'https://www.facebook.com/watch/?v=987654321098765',
      );
      const video = normalizeFacebookVideoUrl(
        'https://www.facebook.com/fanpage/videos/555666777888999/',
      );
      const fbWatch = normalizeFacebookVideoUrl('https://fb.watch/abcXYZ123/');

      expect(reel?.videoId).toBe('fb_123456789012345');
      expect(watch?.videoId).toBe('fb_987654321098765');
      expect(video?.videoId).toBe('fb_555666777888999');
      expect(fbWatch?.videoId).toBe('fb_w_abcXYZ123');
      expect(
        new Set([reel?.videoId, watch?.videoId, video?.videoId, fbWatch?.videoId])
          .size,
      ).toBe(4);
    });
  });

  // =========================================================================
  // 2. Test Phát hiện Thiếu & Trùng Mùa
  // =========================================================================
  describe('2. Báo cáo Thiếu Mùa & Trùng Nhãn', () => {
    it('phát hiện chính xác khuyết Mùa 5 và trùng Mùa 6 (2 video) trong lô 1–40', () => {
      const episodes: Array<{ episodeLabel: string; episodeNumber: number }> = [];
      for (let i = 1; i <= 40; i += 1) {
        if (i === 5) continue; // Khuyết Mùa 5
        episodes.push({ episodeLabel: `Mùa ${i}`, episodeNumber: i });
      }
      // Thêm 1 bản trùng Mùa 6 -> tổng 40 phần tử nhưng thiếu 5 và dư 6
      episodes.push({ episodeLabel: 'Mùa 6', episodeNumber: 6 });

      const report = analyzeSeriesCoverage('Tro Tàn Cửu Châu', episodes);
      expect(report.unitLabel).toBe('Mùa');
      expect(report.missingNumbers).toEqual([5]);
      expect(report.duplicateLabels).toEqual([{ label: 'Mùa 6', count: 2 }]);
    });

    it('hỗ trợ dải gộp "Mùa 1 - 4", "Mùa 5 - 8", "Mùa 10" và phát hiện khuyết Mùa 9', () => {
      const report = analyzeSeriesCoverage('Sơn Hải Tàng Khư', [
        { episodeLabel: 'Mùa 1 - 4', episodeNumber: 1 },
        { episodeLabel: 'Mùa 5 - 8', episodeNumber: 5 },
        { episodeLabel: 'Mùa 10', episodeNumber: 10 },
      ]);
      expect(report.missingNumbers).toEqual([9]);
      expect(report.duplicateLabels).toEqual([]);
    });

    it('Dải bao phủ (Range Coverage): "Mùa 1 - Mùa 3", "Mùa 4 - Mùa 6", "Mùa 7", "Mùa 8" trả về mảng thiếu rỗng [] và chỉ báo khuyết Mùa 7 khi thực sự thiếu', () => {
      // Kiểm tra trực tiếp helper extractCoveredEpisodeRange với nhiều định dạng dải
      expect(extractCoveredEpisodeRange('Mùa 1 - Mùa 3', 1)).toEqual([1, 3]);
      expect(extractCoveredEpisodeRange('Mùa 4 – Mùa 6', 4)).toEqual([4, 6]);
      expect(extractCoveredEpisodeRange('Mùa 1-3', 1)).toEqual([1, 3]);
      expect(extractCoveredEpisodeRange('Tập 10 đến 15', 10)).toEqual([10, 15]);
      expect(extractCoveredEpisodeRange('1~4', 1)).toEqual([1, 4]);
      expect(extractCoveredEpisodeRange('Mùa 7', 7)).toEqual([7, 7]);
      // Nếu episode_label chỉ lưu 1 số nhưng title chứa dải "Mùa 1 - Mùa 3" -> tự nâng cấp dải
      expect(
        extractCoveredEpisodeRange(
          'Mùa 1',
          1,
          'Sơn Hải Tàng Khư Mùa 1 - Mùa 3 Full Thuyết Minh',
        ),
      ).toEqual([1, 3]);

      // Đủ 1..8 qua các video gộp -> 0 báo lỗi giả
      const fullReport = analyzeSeriesCoverage('Sơn Hải Tàng Khư', [
        { episodeLabel: 'Mùa 1 - Mùa 3', episodeNumber: 1 },
        { episodeLabel: 'Mùa 4 - Mùa 6', episodeNumber: 4 },
        { episodeLabel: 'Mùa 7', episodeNumber: 7 },
        { episodeLabel: 'Mùa 8', episodeNumber: 8 },
      ]);
      expect(fullReport.unitLabel).toBe('Mùa');
      expect(fullReport.missingNumbers).toEqual([]);

      // Thiếu Mùa 7 -> chỉ báo đúng [7], không báo giả 2, 3, 5, 6
      const missing7Report = analyzeSeriesCoverage('Sơn Hải Tàng Khư', [
        { episodeLabel: 'Mùa 1 - Mùa 3', episodeNumber: 1 },
        { episodeLabel: 'Mùa 4 - Mùa 6', episodeNumber: 4 },
        { episodeLabel: 'Mùa 8', episodeNumber: 8 },
      ]);
      expect(missing7Report.unitLabel).toBe('Mùa');
      expect(missing7Report.missingNumbers).toEqual([7]);
    });
  });

  // =========================================================================
  // 3. Test Cập nhật & Hiển thị Thể loại Phim AI cho Kho Phim FB
  // =========================================================================
  describe('3. Lưu & Hiển thị Thể loại (Phim AI) cho Kho Phim FB', () => {
    it('ưu tiên lấy trực tiếp thể loại "Phim AI" của video Facebook, không rơi về "Chung" khi thiếu user_channels', () => {
      expect(resolveVideoGenreForUser('Phim AI', 'facebook', undefined)).toBe(
        'Phim AI',
      );
      expect(resolveVideoGenreForUser('HH2D', 'facebook', [])).toBe('HH2D');
      expect(resolveVideoGenreForUser('Chung', 'facebook', undefined)).toBe('');
      // Video YouTube không có trong user_channels vẫn giữ cô lập rỗng
      expect(resolveVideoGenreForUser('Phim AI', 'youtube', undefined)).toBe('');
    });

    it('groupVideosIntoSeries giữ nguyên detectedGenre = "Phim AI" cho thẻ phim FB', () => {
      const fbVideo: CinemaVideoItem = {
        video_id: 'fb_111222333',
        channel_id: 'fb_page_demo',
        channel_title: 'Fanpage Demo',
        title: 'Sơn Hải Tàng Khư — Mùa 1 - 4',
        description: null,
        thumbnail_url: 'https://example.com/thumb.jpg',
        published_at: new Date().toISOString(),
        duration_seconds: 0,
        is_short: false,
        video_type: 'episode',
        detected_genre: 'Phim AI',
        series_name: 'Sơn Hải Tàng Khư',
        episode_number: 1,
        episode_label: 'Mùa 1 - 4',
        youtube_playlist_id: null,
        playlist_position: 1,
        ai_summary: null,
        is_manual_tag: true,
        source_platform: 'facebook',
        external_url: 'https://www.facebook.com/reel/111222333',
        imported_by_user_id: 'user-1',
        merge_with_youtube: false,
        progress_seconds: 0,
        is_completed: false,
        last_watched_at: null,
        created_at: new Date().toISOString(),
      };

      const groups = groupVideosIntoSeries([fbVideo]);
      expect(groups).toHaveLength(1);
      expect(groups[0].detectedGenre).toBe('Phim AI');
    });

    it('kế thừa thumbnail_url từ tập có ảnh trong cùng bộ và không bao giờ sinh duration_seconds = 900 giả', () => {
      const ep1WithThumb: CinemaVideoItem = {
        video_id: 'fb_201',
        channel_id: 'fb_page_demo',
        channel_title: 'Fanpage Demo',
        title: 'Tro Tàn Cửu Châu — Mùa 1',
        description: null,
        thumbnail_url: 'https://scontent.xx.fbcdn.net/real-poster.jpg',
        published_at: '2026-01-01T00:00:00.000Z',
        duration_seconds: 0,
        is_short: false,
        video_type: 'episode',
        detected_genre: 'Phim AI',
        series_name: 'Tro Tàn Cửu Châu',
        episode_number: 1,
        episode_label: 'Mùa 1',
        youtube_playlist_id: null,
        playlist_position: 1,
        ai_summary: null,
        is_manual_tag: true,
        source_platform: 'facebook',
        external_url: 'https://www.facebook.com/reel/201',
        imported_by_user_id: 'user-1',
        merge_with_youtube: false,
        progress_seconds: 0,
        is_completed: false,
        last_watched_at: null,
        created_at: '2026-01-01T00:00:00.000Z',
      };
      const ep40NoThumb: CinemaVideoItem = {
        ...ep1WithThumb,
        video_id: 'fb_240',
        title: 'Tro Tàn Cửu Châu — Mùa 40',
        thumbnail_url: null,
        published_at: '2026-01-40T00:00:00.000Z'.replace('40', '20'),
        episode_number: 40,
        episode_label: 'Mùa 40',
        playlist_position: 40,
        external_url: 'https://www.facebook.com/reel/240',
      };

      const groups = groupVideosIntoSeries([ep1WithThumb, ep40NoThumb]);
      expect(groups).toHaveLength(1);
      expect(groups[0].coverThumbnailUrl).toBe(
        'https://scontent.xx.fbcdn.net/real-poster.jpg',
      );

      // Thời lượng thiếu -> phải là 0, tuyệt đối không phải 900 (15:00)
      expect(parseFacebookDurationSeconds(undefined, undefined)).toBe(0);
      expect(parseFacebookDurationSeconds(0, '')).toBe(0);
      expect(parseFacebookDurationSeconds(undefined, '02:45:10')).toBe(9910);
      expect(parseFacebookDurationSeconds(5400, undefined)).toBe(5400);
    });

    it('PATCH /api/videos/facebook-organize cập nhật đúng videoIds và trả về detected_genre: "Phim AI"', async () => {
      mockVerifyWhitelistedUser.mockResolvedValue({
        allowed: true,
        userId: 'user-1',
      });

      const updatedRow = {
        video_id: 'fb_111222333',
        series_name: 'Sơn Hải Tàng Khư',
        detected_genre: 'Phim AI',
        episode_label: 'Mùa 1 - 4',
        episode_number: 1,
      };

      mockFrom.mockImplementation(() => ({
        select: () => ({
          in: () =>
            Promise.resolve({
              data: [
                {
                  video_id: 'fb_111222333',
                  source_platform: 'facebook',
                  imported_by_user_id: 'user-1',
                },
              ],
              error: null,
            }),
        }),
        update: (payload: Record<string, unknown>) => ({
          eq: () => ({
            select: () =>
              Promise.resolve({
                data: [{ ...updatedRow, ...payload }],
                error: null,
              }),
          }),
        }),
      }));

      const { PATCH } = await import('@/app/api/videos/facebook-organize/route');
      const req = new Request('http://localhost/api/videos/facebook-organize', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          updates: [
            {
              videoId: 'fb_111222333',
              seriesName: 'Sơn Hải Tàng Khư',
              category: 'Phim AI',
              episodeLabel: 'Mùa 1 - 4',
              episodeNumber: 1,
            },
          ],
        }),
      });

      const res = await PATCH(req);
      expect(res.status).toBe(200);
      const data = (await res.json()) as {
        ok: boolean;
        updatedCount: number;
        updatedVideos: Array<{ video_id: string; detected_genre: string }>;
      };
      expect(data.ok).toBe(true);
      expect(data.updatedCount).toBe(1);
      expect(data.updatedVideos[0].detected_genre).toBe('Phim AI');
    });
  });

  // =========================================================================
  // 4. Test Xóa Bộ / Tập (Kiểm tra deletedCount > 0 & 404 nếu xóa 0 dòng)
  // =========================================================================
  describe('4. Xóa Bộ / Tập Facebook (DELETE /api/videos/facebook-organize)', () => {
    it('xác nhận xóa thành công với deletedCount > 0', async () => {
      mockVerifyWhitelistedUser.mockResolvedValue({
        allowed: true,
        userId: 'user-1',
      });

      mockFrom.mockImplementation(() => ({
        select: () => ({
          in: () =>
            Promise.resolve({
              data: [
                {
                  video_id: 'fb_101',
                  source_platform: 'facebook',
                  imported_by_user_id: 'user-1',
                },
                {
                  video_id: 'fb_102',
                  source_platform: 'facebook',
                  imported_by_user_id: 'user-1',
                },
              ],
              error: null,
            }),
        }),
        delete: () => ({
          in: () => ({
            select: () =>
              Promise.resolve({
                data: [{ video_id: 'fb_101' }, { video_id: 'fb_102' }],
                error: null,
              }),
          }),
        }),
      }));

      const { DELETE } = await import(
        '@/app/api/videos/facebook-organize/route'
      );
      const req = new Request('http://localhost/api/videos/facebook-organize', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ videoIds: ['fb_101', 'fb_102'] }),
      });

      const res = await DELETE(req);
      expect(res.status).toBe(200);
      const data = (await res.json()) as {
        ok: boolean;
        deletedCount: number;
        deletedIds: string[];
      };
      expect(data.ok).toBe(true);
      expect(data.deletedCount).toBe(2);
      expect(data.deletedIds).toEqual(['fb_101', 'fb_102']);
    });

    it('trả về 404 nếu DB xóa 0 dòng (không nuốt lỗi âm thầm)', async () => {
      mockVerifyWhitelistedUser.mockResolvedValue({
        allowed: true,
        userId: 'user-1',
      });

      mockFrom.mockImplementation(() => ({
        select: () => ({
          in: () =>
            Promise.resolve({
              data: [
                {
                  video_id: 'fb_999',
                  source_platform: 'facebook',
                  imported_by_user_id: 'user-1',
                },
              ],
              error: null,
            }),
        }),
        delete: () => ({
          in: () => ({
            select: () => Promise.resolve({ data: [], error: null }),
          }),
        }),
      }));

      const { DELETE } = await import(
        '@/app/api/videos/facebook-organize/route'
      );
      const req = new Request('http://localhost/api/videos/facebook-organize', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ videoIds: ['fb_999'] }),
      });

      const res = await DELETE(req);
      expect(res.status).toBe(404);
    });

    it('chặn 403 Forbidden khi người dùng không phải Admin gọi PATCH/DELETE /api/videos/facebook-organize', async () => {
      mockVerifyWhitelistedUser.mockResolvedValue({
        allowed: false,
        isAdmin: false,
        userId: null,
      });

      const { PATCH, DELETE } = await import(
        '@/app/api/videos/facebook-organize/route'
      );

      const patchRes = await PATCH(
        new Request('http://localhost/api/videos/facebook-organize', {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ videoIds: ['fb_1'], category: 'Phim AI' }),
        }),
      );
      expect(patchRes.status).toBe(403);

      const delRes = await DELETE(
        new Request('http://localhost/api/videos/facebook-organize', {
          method: 'DELETE',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ videoIds: ['fb_1'] }),
        }),
      );
      expect(delRes.status).toBe(403);
    });
  });

  // =========================================================================
  // 5. Test Giải mã Bookmarklet Payload tiếng Việt & Cấu trúc Bookmarklet
  // =========================================================================
  describe('5. Giải mã Bookmarklet Payload & Cơ chế Clipboard + Clean URL', () => {
    it('giải mã chuẩn xác chuỗi ANISUB_FB_IMPORT:... tiếng Việt có dấu', () => {
      const payloadStr =
        'ANISUB_FB_IMPORT:' +
        JSON.stringify({
          targetSeriesTitle: 'Sơn Hải Tàng Khư',
          items: [
            {
              url: 'https://www.facebook.com/reel/123456789012345',
              title: '[16+] Mùa 5 - 8 | Sơn Hải Tàng Khư — Thuyết Minh Full',
              thumbnail: 'https://scontent.xx.fbcdn.net/cover.jpg',
              author: 'Rạp Phim Hoạt Hình 2D',
              durationText: '02:15:30',
            },
          ],
        });

      const parsed = parseBulkFacebookInput(payloadStr);
      expect(parsed.isClipboardPayload).toBe(true);
      expect(parsed.embeddedSeriesTitle).toBe('Sơn Hải Tàng Khư');
      expect(parsed.items).toHaveLength(1);
      expect(parsed.items[0].title).toBe(
        '[16+] Mùa 5 - 8 | Sơn Hải Tàng Khư — Thuyết Minh Full',
      );
      expect(parsed.items[0].author).toBe('Rạp Phim Hoạt Hình 2D');
      expect(parsed.items[0].durationText).toBe('02:15:30');
    });

    it('sinh mã Bookmarklet 1 dòng sạch, không dùng fetch() và mở URL /?fb_clipboard=1', () => {
      const code = buildFacebookBookmarkletCode('https://anisub.vercel.app');
      expect(code.startsWith('javascript:')).toBe(true);
      expect(code.includes('\n')).toBe(false);
      const decoded = decodeURIComponent(code.slice('javascript:'.length));
      expect(decoded).toContain('/?fb_clipboard=1');
      expect(decoded).toContain('ANISUB_FB_IMPORT:');
      expect(decoded).toContain('div[role="banner"]');
      expect(decoded).toContain('[role="main"]');
      expect(decoded).toContain("document.querySelectorAll('a[href]')");
      expect(decoded).toContain('document.body.innerText');
      expect(decoded).toContain('đoạn chat');
      expect(decoded).not.toContain('document.title');
      expect(decoded).not.toContain('fetch(');
    });
  });

  // =========================================================================
  // 6. Test Quét lại thông tin & Gom nhóm (regroupAndDedupeFacebookRows)
  // =========================================================================
  describe('6. Quét lại thông tin & Gom nhóm (Tách từ title gốc & Lọc trùng URL)', () => {
    it('tách lại chuẩn từ cột title gốc (bỏ qua series_name cũ sai), dọn trùng external_url và kế thừa thumbnail_url', async () => {
      const { regroupAndDedupeFacebookRows } = await import(
        '@/app/api/videos/facebook-organize/route'
      );

      const rows = [
        {
          video_id: 'fb_old_hash_1',
          title: 'Thái Huyền Thai Châu Truyện - Mùa 1',
          series_name: 'Thái Huyền Thai Châu Truyện - Mùa 1', // series_name cũ bị lưu sai
          episode_label: 'Tập 1',
          episode_number: 1,
          thumbnail_url: 'https://scontent.xx.fbcdn.net/thai-huyen-cover.jpg',
          external_url: 'https://www.facebook.com/reel/100001',
          detected_genre: 'Phim AI',
        },
        {
          // Bản ghi trùng cùng URL reel/100001 nhưng thiếu thumbnail & thể loại -> phải bị dọn!
          video_id: 'fb_dup_hash_1',
          title: 'Thái Huyền Thai Châu Truyện - Mùa 1',
          series_name: 'Đoạn chat',
          episode_label: null,
          episode_number: 1,
          thumbnail_url: null,
          external_url: 'https://www.facebook.com/reel/100001/?s=single_unit',
          detected_genre: null,
        },
        {
          video_id: 'fb_old_hash_4',
          title: 'Thái Huyền Thai Châu Truyện - Mùa 4',
          series_name: 'Thái Huyền Thai Châu Truyện - Mùa 4', // series_name cũ bị tách bộ
          episode_label: null,
          episode_number: 4,
          thumbnail_url: null, // Phải tự kế thừa ảnh từ Mùa 1!
          external_url: 'https://www.facebook.com/reel/100004',
          detected_genre: 'Phim AI',
        },
      ];

      const result = regroupAndDedupeFacebookRows(rows);
      expect(result.duplicateIdsToDelete).toEqual(['fb_dup_hash_1']);
      expect(result.uniqueSeriesNames).toEqual(['Thái Huyền Thai Châu Truyện']);
      expect(result.updates).toHaveLength(2);

      const u1 = result.updates.find((u) => u.video_id === 'fb_old_hash_1');
      const u4 = result.updates.find((u) => u.video_id === 'fb_old_hash_4');
      expect(u1?.series_name).toBe('Thái Huyền Thai Châu Truyện');
      expect(u1?.episode_label).toBe('Mùa 1');
      expect(u4?.series_name).toBe('Thái Huyền Thai Châu Truyện');
      expect(u4?.episode_label).toBe('Mùa 4');
      expect(u4?.thumbnail_url).toBe(
        'https://scontent.xx.fbcdn.net/thai-huyen-cover.jpg',
      );
    });
  });

  // =========================================================================
  // 7. Test Cập nhật 36/36 tập đồng loạt & Gom nhóm chỉ theo normalized_series_title
  // =========================================================================
  describe('7. Bộ phim 36 tập: Cập nhật đồng loạt 100% tập & Không bao giờ tách đôi theo channel/category', () => {
    it('gom 36 tập cùng series_title về đúng 1 thẻ dù tập lẻ khác channel_title ("(3) Facebook") hay category ("Chung")', () => {
      const episodes36: CinemaVideoItem[] = Array.from({ length: 36 }, (_, i) => {
        const epNum = i + 1;
        const isUpdated = epNum <= 8;
        return {
          video_id: `fb_36_${epNum}`,
          channel_id: isUpdated ? 'fb_page_me_lac_review' : 'fb_page_3_facebook',
          channel_title: isUpdated ? 'Mễ Lạc Review' : '(3) Facebook',
          title: `Thái Huyền Thai Châu Truyện — Mùa ${epNum}`,
          description: null,
          thumbnail_url: 'https://scontent.xx.fbcdn.net/thai-huyen.jpg',
          published_at: new Date(2026, 0, epNum).toISOString(),
          duration_seconds: 0,
          is_short: false,
          video_type: 'episode',
          detected_genre: isUpdated ? 'Phim AI' : '',
          series_name: 'Thái Huyền Thai Châu Truyện',
          episode_number: epNum,
          episode_label: `Mùa ${epNum}`,
          youtube_playlist_id: null,
          playlist_position: epNum,
          ai_summary: null,
          is_manual_tag: isUpdated,
          source_platform: 'facebook',
          external_url: `https://www.facebook.com/reel/${1000 + epNum}`,
          imported_by_user_id: 'user-1',
          merge_with_youtube: false,
          progress_seconds: 0,
          is_completed: false,
          last_watched_at: null,
          created_at: new Date(2026, 0, epNum).toISOString(),
        };
      });

      const groups = groupVideosIntoSeries(episodes36);
      expect(groups).toHaveLength(1);
      expect(groups[0].totalEpisodes).toBe(36);
      expect(groups[0].seriesTitle).toBe('Thái Huyền Thai Châu Truyện');
      expect(groups[0].channelTitle).toBe('Mễ Lạc Review');
      expect(groups[0].detectedGenre).toBe('Phim AI');
    });

    it('PATCH /api/videos/facebook-organize với seriesUpdates cập nhật 36/36 tập trong 1 lệnh UPDATE duy nhất', async () => {
      mockVerifyWhitelistedUser.mockResolvedValue({
        allowed: true,
        userId: 'user-1',
      });

      const all36Ids = Array.from({ length: 36 }, (_, i) => `fb_36_${i + 1}`);
      let bulkUpdateCalls = 0;

      mockFrom.mockImplementation((table: string) => {
        if (table === 'channels') {
          return {
            upsert: () => Promise.resolve({ error: null }),
          };
        }
        return {
          select: () => ({
            in: () =>
              Promise.resolve({
                data: all36Ids.map((id) => ({
                  video_id: id,
                  source_platform: 'facebook',
                  imported_by_user_id: 'user-1',
                })),
                error: null,
              }),
            eq: () => ({
              eq: () => ({
                eq: () =>
                  Promise.resolve({
                    data: all36Ids.map((id) => ({ video_id: id })),
                    error: null,
                  }),
              }),
            }),
          }),
          update: (payload: Record<string, unknown>) => ({
            in: (_col: string, ids: string[]) => ({
              select: () => {
                bulkUpdateCalls += 1;
                return Promise.resolve({
                  data: ids.map((id) => ({
                    video_id: id,
                    series_name: payload.series_name,
                    detected_genre: payload.detected_genre,
                    channel_id: payload.channel_id,
                    episode_number: 1,
                  })),
                  error: null,
                });
              },
            }),
          }),
        };
      });

      const { PATCH } = await import('@/app/api/videos/facebook-organize/route');
      const req = new Request('http://localhost/api/videos/facebook-organize', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          seriesUpdates: [
            {
              videoIds: all36Ids,
              originalSeriesTitle: 'Thái Huyền Thai Châu Truyện',
              seriesName: 'Thái Huyền Thai Châu Truyện',
              category: 'Phim AI',
              channelTitle: 'Mễ Lạc Review',
            },
          ],
          updates: [],
        }),
      });

      const res = await PATCH(req);
      expect(res.status).toBe(200);
      const data = (await res.json()) as {
        ok: boolean;
        updatedCount: number;
        updatedVideos: Array<{
          video_id: string;
          detected_genre: string;
          channel_id: string;
        }>;
      };
      expect(data.ok).toBe(true);
      expect(bulkUpdateCalls).toBe(1);
      expect(data.updatedCount).toBe(36);
      expect(data.updatedVideos).toHaveLength(36);
      expect(
        data.updatedVideos.every(
          (v) =>
            v.detected_genre === 'Phim AI' &&
            v.channel_id === 'fb_page_me_lac_review',
        ),
      ).toBe(true);
    });
  });

  // =========================================================================
  // 8. Test Single Source of Truth (73 tập = đúng 3 bộ trên cả Sảnh & Modal)
  // =========================================================================
  describe('8. Single Source of Truth groupFacebookVideosIntoSeries (73 tập -> đúng 3 bộ)', () => {
    it('gom chính xác 73 tập (1 + 32 + 40, kể cả khi Mùa 6 có khoảng trắng thừa ở cuối series_name và title khác) thành ĐÚNG 3 bộ', () => {
      const makeFbEp = (
        id: string,
        seriesName: string,
        title: string,
        epNum: number,
      ): CinemaVideoItem => ({
        video_id: id,
        channel_id: 'fb_page_me_lac_review',
        channel_title: 'Mễ Lạc Review',
        title,
        description: null,
        thumbnail_url: 'https://scontent.xx.fbcdn.net/cover.jpg',
        published_at: new Date(2026, 0, 1 + (epNum % 28)).toISOString(),
        duration_seconds: 0,
        is_short: false,
        video_type: 'episode',
        detected_genre: 'Phim AI',
        series_name: seriesName,
        episode_number: epNum,
        episode_label: `Mùa ${epNum}`,
        youtube_playlist_id: null,
        playlist_position: epNum,
        ai_summary: null,
        is_manual_tag: true,
        source_platform: 'facebook',
        external_url: `https://www.facebook.com/reel/${id}`,
        imported_by_user_id: 'user-1',
        merge_with_youtube: false,
        progress_seconds: 0,
        is_completed: false,
        last_watched_at: null,
        created_at: new Date(2026, 0, 1).toISOString(),
      });

      const all73: CinemaVideoItem[] = [];
      // Bộ 1: 1 tập
      all73.push(
        makeFbEp('fb_s1_1', 'Sơn Hải Tàng Khư', 'Sơn Hải Tàng Khư — Mùa 1', 1),
      );
      // Bộ 2: 32 tập
      for (let i = 1; i <= 32; i += 1) {
        all73.push(
          makeFbEp(
            `fb_s2_${i}`,
            'Thái Huyền Thai Châu Truyện',
            `Thái Huyền Thai Châu Truyện — Mùa ${i}`,
            i,
          ),
        );
      }
      // Bộ 3: 40 tập (cố tình cho Mùa 6 dính khoảng trắng thừa ở cuối series_name & title rút gọn khác!)
      const fullSeries3 =
        'Tro Tàn Cửu Châu Ta Xuyên Không Về Cổ Đại Dùng Kiến Thức Hiện Đại Xoay Chuyển Càn Khôn';
      for (let i = 1; i <= 40; i += 1) {
        const isSeason6 = i === 6;
        all73.push(
          makeFbEp(
            `fb_s3_${i}`,
            isSeason6 ? `${fullSeries3}   ` : fullSeries3,
            isSeason6 ? 'Tro Tàn Cửu Châu — Mùa 6' : `${fullSeries3} — Mùa ${i}`,
            i,
          ),
        );
      }

      expect(all73).toHaveLength(73);
      const groups = groupFacebookVideosIntoSeries(all73);
      expect(groups).toHaveLength(3);
      const counts = groups.map((g) => g.totalEpisodes).sort((a, b) => a - b);
      expect(counts).toEqual([1, 32, 40]);
    });
  });

  // =========================================================================
  // 9. Test Smart Delta Sync (38 tập gồm 36 cũ + 2 mới -> không ghi đè tập cũ, kế thừa Phim AI + Mễ Lạc Review)
  // =========================================================================
  describe('9. Smart Delta Sync (Không ghi đè tập cũ & Tự động kế thừa metadata cho tập mới)', () => {
    it('import 38 tập (36 tập đã có với Phim AI + Mễ Lạc Review): giữ nguyên 36 tập cũ và 2 tập mới tự động nhận đúng Phim AI + Mễ Lạc Review + source_hub_url', () => {
      const seriesTitle = 'Thái Huyền Thai Châu Truyện';
      const existing36 = Array.from({ length: 36 }, (_, i) => ({
        video_id: `fb_delta_${i + 1}`,
        series_name: seriesTitle,
        detected_genre: 'Phim AI',
        channel_id: 'fb_page_me_lac_review',
        episode_label: `Mùa ${i + 1}`,
        episode_number: i + 1,
        thumbnail_url: 'https://scontent.xx.fbcdn.net/thai-huyen-cover.jpg',
        source_hub_url: 'https://www.facebook.com/melacreview/reels',
      }));

      const incoming38 = Array.from({ length: 38 }, (_, i) => ({
        videoId: `fb_delta_${i + 1}`,
        unifiedSeriesTitle: seriesTitle,
        unifiedSeriesSlug: 'thai huyen thai chau truyen',
        episodeLabel: `Mùa ${i + 1}`,
        episodeNumber: i + 1,
        userPrefix: '',
        thumbnailUrl: null,
        ogDescription: null,
        finalUrl: `https://www.facebook.com/reel/${5000 + i + 1}`,
        durationSeconds: 0,
      }));

      const plan = planSmartDeltaFacebookRows({
        incoming: incoming38,
        existingRows: existing36,
        fallbackChannelId: 'fb_import_default',
        fallbackGenre: null,
        fallbackPlaylistId: null,
        fallbackYoutubeThumb: null,
        thumbBySeriesSlug: new Map(),
        sourceHubUrl: 'https://www.facebook.com/melacreview/reels',
        resolvedUserId: 'admin-1',
        mergeWithYoutube: false,
        nowIso: '2026-12-03T14:00:00.000Z',
        baseTimeMs: Date.now(),
      });

      // 36 tập cũ được giữ nguyên 100%, không nằm trong newRowsToInsert
      expect(plan.preservedExistingIds).toHaveLength(36);
      // Chỉ có đúng 2 tập mới (Mùa 37 & Mùa 38) được chèn vào DB
      expect(plan.newRowsToInsert).toHaveLength(2);
      expect(plan.newRowsToInsert.map((r) => r.video_id)).toEqual([
        'fb_delta_37',
        'fb_delta_38',
      ]);

      // Cả 2 tập mới tự động kế thừa Phim AI, Mễ Lạc Review (fb_page_me_lac_review), thumbnail_url & source_hub_url
      for (const row of plan.newRowsToInsert) {
        expect(row.series_name).toBe(seriesTitle);
        expect(row.detected_genre).toBe('Phim AI');
        expect(row.channel_id).toBe('fb_page_me_lac_review');
        expect(row.thumbnail_url).toBe(
          'https://scontent.xx.fbcdn.net/thai-huyen-cover.jpg',
        );
        expect(row.source_hub_url).toBe(
          'https://www.facebook.com/melacreview/reels',
        );
      }
    });
  });
});
