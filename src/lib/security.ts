import crypto from 'crypto';

export const ALLOWED_FACEBOOK_HOSTS = new Set<string>([
  'facebook.com',
  'www.facebook.com',
  'm.facebook.com',
  'web.facebook.com',
  'mbasic.facebook.com',
  'l.facebook.com',
  'lm.facebook.com',
  'fb.com',
  'www.fb.com',
  'fb.watch',
  'www.fb.watch',
]);

export const ALLOWED_YOUTUBE_HOSTS = new Set<string>([
  'youtube.com',
  'www.youtube.com',
  'm.youtube.com',
  'youtu.be',
  'www.youtu.be',
]);

const DANGEROUS_SCHEME_RE = /^\s*(?:javascript|data|vbscript|file|blob):/i;

/**
 * Validate nghiêm ngặt URL đầu vào bằng `new URL(...)`:
 * - Từ chối mọi giao thức nguy hiểm (`javascript:`, `data:`, `vbscript:`, `file:`) hoặc không phải `http:` / `https:`.
 * - Đối chiếu chính xác `parsed.hostname` với danh sách domain hợp lệ (chống `evil.com/facebook.com` hay `facebook.com.evil.com`).
 */
export function validateAllowedMediaUrl(
  rawUrl: string | null | undefined,
  platform: 'facebook' | 'youtube' | 'any' = 'any',
): URL | null {
  const trimmed = (rawUrl ?? '').trim();
  if (!trimmed || DANGEROUS_SCHEME_RE.test(trimmed)) {
    return null;
  }

  let parsed: URL;
  try {
    const withProtocol = /^https?:\/\//i.test(trimmed)
      ? trimmed
      : /^[a-z][a-z0-9+.-]*:/i.test(trimmed)
        ? trimmed // giữ nguyên scheme lạ để chặn ở bước kiểm tra protocol bên dưới
        : `https://${trimmed}`;
    parsed = new URL(withProtocol);
  } catch {
    return null;
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return null;
  }

  // Từ chối URL có credentials nhúng (`https://facebook.com@evil.com`)
  if (parsed.username || parsed.password) {
    return null;
  }

  const host = parsed.hostname.toLowerCase();
  const isFacebook = ALLOWED_FACEBOOK_HOSTS.has(host);
  const isYouTube = ALLOWED_YOUTUBE_HOSTS.has(host);

  if (platform === 'facebook' && !isFacebook) return null;
  if (platform === 'youtube' && !isYouTube) return null;
  if (platform === 'any' && !isFacebook && !isYouTube) return null;

  return parsed;
}

/**
 * Loại bỏ hoàn toàn thẻ HTML (`<script>...</script>`, `<style>...</style>`, `<...>`)
 * và ký tự điều khiển ẩn trước khi lưu văn bản (`title`, `series_title`, `channel_title`) vào database.
 */
export function sanitizePlainText(
  input: string | null | undefined,
  maxLength = 300,
): string {
  if (!input) return '';
  return input
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]*>/g, ' ')
    .replace(/[<>]/g, '')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLength);
}

/**
 * So sánh chuỗi bí mật theo thời gian hằng (constant-time) chống timing attack cho `CRON_SECRET`.
 */
export function safeCompareSecret(
  provided: string | null | undefined,
  expected: string | null | undefined,
): boolean {
  if (!provided || !expected) return false;
  const a = Buffer.from(provided, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}
