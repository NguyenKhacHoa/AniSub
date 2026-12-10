import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  safeCompareSecret,
  sanitizePlainText,
  validateAllowedMediaUrl,
} from '@/lib/security';
import { normalizeFacebookVideoUrl } from '@/app/api/videos/import-facebook/route';

const mockVerifyAdminUser = vi.fn();
const mockVerifyWhitelistedUser = vi.fn();
const mockFrom = vi.fn();

vi.mock('@/lib/auth/whitelist', () => ({
  getAdminEmail: () => 'admin@anisub.dev',
  isAdminEmail: (email: string | null | undefined) =>
    (email ?? '').trim().toLowerCase() === 'admin@anisub.dev',
  verifyAdminUser: (...args: unknown[]) => mockVerifyAdminUser(...args),
  verifyWhitelistedUser: (...args: unknown[]) =>
    mockVerifyWhitelistedUser(...args),
}));

vi.mock('@/lib/supabase/server', () => ({
  createAdminClient: () => ({
    from: (...args: unknown[]) => mockFrom(...args),
  }),
  createClient: async () => ({
    auth: {
      getUser: async () => ({ data: { user: null }, error: null }),
    },
  }),
}));

describe('AniSub Security Hardening — Automated Security Test Suite', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.CRON_SECRET = 'super-secret-cron-token-12345';
  });

  // =========================================================================
  // 1. Khóa chặt phân quyền Admin ở Backend (`requireAdmin`)
  // =========================================================================
  describe('1. Server-side Admin Guard (403 Forbidden cho non-Admin)', () => {
    it('chặn người dùng thường gọi POST /api/videos/import-facebook với HTTP 403 Forbidden', async () => {
      // User đăng nhập hợp lệ nhưng KHÔNG phải Admin
      mockVerifyAdminUser.mockResolvedValue({
        allowed: false,
        isAdmin: false,
        email: 'friend@example.com',
        userId: null,
      });

      const { POST } = await import('@/app/api/videos/import-facebook/route');
      const req = new Request('http://localhost/api/videos/import-facebook', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          items: [{ url: 'https://www.facebook.com/reel/123456789012345' }],
        }),
      });

      const res = await POST(req);
      expect(res.status).toBe(403);
      const data = (await res.json()) as { error?: string };
      expect(data.error).toBeTruthy();
    });

    it('chặn người dùng thường gọi GET /api/videos/import-facebook (sinh token Bookmarklet) với HTTP 403', async () => {
      mockVerifyAdminUser.mockResolvedValue({
        allowed: false,
        isAdmin: false,
        email: 'viewer@example.com',
        userId: null,
      });

      const { GET } = await import('@/app/api/videos/import-facebook/route');
      const req = new Request('http://localhost/api/videos/import-facebook', {
        method: 'GET',
      });

      const res = await GET(req);
      expect(res.status).toBe(403);
    });

    it('chặn người dùng thường gọi POST /api/videos/update-genre trên video Facebook với HTTP 403', async () => {
      mockVerifyWhitelistedUser.mockResolvedValue({
        allowed: true,
        isAdmin: false,
        email: 'viewer@example.com',
        userId: 'viewer-user-1',
      });
      mockFrom.mockImplementation(() => ({
        select: () => ({
          eq: () => ({
            maybeSingle: () =>
              Promise.resolve({
                data: {
                  video_id: 'fb_123456789',
                  channel_id: 'fb_page_demo',
                  title: 'Phim Facebook Demo',
                  series_name: 'Phim Facebook Demo',
                  source_platform: 'facebook',
                },
                error: null,
              }),
          }),
        }),
      }));

      const { POST } = await import('@/app/api/videos/update-genre/route');
      const req = new Request('http://localhost/api/videos/update-genre', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          videoId: 'fb_123456789',
          detectedGenre: 'Phim AI',
        }),
      });

      const res = await POST(req);
      expect(res.status).toBe(403);
    });
  });

  // =========================================================================
  // 2. Bảo vệ Cron Job (`Authorization: Bearer ${CRON_SECRET}` -> 401)
  // =========================================================================
  describe('2. Bảo vệ Cron Job (/api/cron/auto-sync)', () => {
    it('chặn HTTP 401 Unauthorized khi thiếu header Authorization', async () => {
      const { GET } = await import('@/app/api/cron/auto-sync/route');
      const req = new Request('http://localhost/api/cron/auto-sync', {
        method: 'GET',
      });
      const res = await GET(req);
      expect(res.status).toBe(401);
    });

    it('chặn HTTP 401 Unauthorized khi truyền sai CRON_SECRET hoặc giả mạo x-vercel-cron / query ?secret=', async () => {
      const { GET } = await import('@/app/api/cron/auto-sync/route');

      const wrongBearerReq = new Request('http://localhost/api/cron/auto-sync', {
        method: 'GET',
        headers: { Authorization: 'Bearer wrong-secret-token' },
      });
      expect((await GET(wrongBearerReq)).status).toBe(401);

      // Giả mạo header x-vercel-cron hay query ?secret= đều bị chặn 401
      const spoofedReq = new Request(
        'http://localhost/api/cron/auto-sync?secret=super-secret-cron-token-12345',
        {
          method: 'GET',
          headers: { 'x-vercel-cron': '1' },
        },
      );
      expect((await GET(spoofedReq)).status).toBe(401);
    });

    it('safeCompareSecret so sánh hằng thời gian chính xác', () => {
      expect(safeCompareSecret('abc123', 'abc123')).toBe(true);
      expect(safeCompareSecret('abc123', 'abc124')).toBe(false);
      expect(safeCompareSecret('', 'abc123')).toBe(false);
      expect(safeCompareSecret(undefined, 'abc123')).toBe(false);
    });
  });

  // =========================================================================
  // 3. Chống URL Injection & XSS khi import link FB / YouTube
  // =========================================================================
  describe('3. Chống URL Injection & XSS (Allowlist Hostname + Strip HTML)', () => {
    it('từ chối mọi URL độc hại (javascript:, data:, domain giả mạo evil.com/facebook.com, facebook.com.evil.com)', () => {
      const maliciousUrls = [
        'javascript:alert(1)',
        'JAVASCRIPT:alert(document.cookie)',
        'data:text/html,<script>alert(1)</script>',
        'vbscript:msgbox(1)',
        'https://evil.com/facebook.com/reel/1234567890',
        'https://facebook.com.evil.com/reel/1234567890',
        'https://facebook.com@evil.com/reel/1234567890',
        'https://evil.com/youtube.com/@MuseVietNam',
        'https://youtube.com.attacker.net/watch?v=dQw4w9WgXcQ',
      ];

      for (const badUrl of maliciousUrls) {
        expect(validateAllowedMediaUrl(badUrl, 'facebook')).toBeNull();
        expect(validateAllowedMediaUrl(badUrl, 'youtube')).toBeNull();
        expect(normalizeFacebookVideoUrl(badUrl)).toBeNull();
      }

      // Chặn cả open-redirect lồng qua l.facebook.com/l.php?u=javascript:alert(1) hoặc evil.com
      expect(
        normalizeFacebookVideoUrl(
          'https://l.facebook.com/l.php?u=javascript%3Aalert(1)',
        ),
      ).toBeNull();
      expect(
        normalizeFacebookVideoUrl(
          'https://l.facebook.com/l.php?u=https%3A%2F%2Fevil.com%2Fphishing',
        ),
      ).toBeNull();
    });

    it('chấp nhận đúng các domain hợp lệ của Facebook & YouTube', () => {
      expect(
        validateAllowedMediaUrl(
          'https://www.facebook.com/reel/123456789012345',
          'facebook',
        )?.hostname,
      ).toBe('www.facebook.com');
      expect(
        validateAllowedMediaUrl('https://m.facebook.com/watch/?v=999', 'facebook')
          ?.hostname,
      ).toBe('m.facebook.com');
      expect(
        validateAllowedMediaUrl('https://fb.watch/abcXYZ123/', 'facebook')
          ?.hostname,
      ).toBe('fb.watch');
      expect(
        validateAllowedMediaUrl('https://www.youtube.com/@MuseVietNam', 'youtube')
          ?.hostname,
      ).toBe('www.youtube.com');
      expect(
        validateAllowedMediaUrl('https://youtu.be/dQw4w9WgXcQ', 'youtube')
          ?.hostname,
      ).toBe('youtu.be');
    });

    it('sanitizePlainText loại bỏ hoàn toàn thẻ HTML / XSS trước khi lưu DB', () => {
      expect(
        sanitizePlainText(
          '<script>alert("xss")</script><b>Thái Huyền</b> <img src=x onerror=alert(1)> Truyện',
        ),
      ).toBe('Thái Huyền Truyện');
      expect(
        sanitizePlainText('Mễ Lạc <iframe src="evil"></iframe> Review'),
      ).toBe('Mễ Lạc Review');
    });
  });
});
