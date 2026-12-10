import crypto from 'crypto';
import { createAdminClient } from '@/lib/supabase/server';

export const THUMBNAILS_BUCKET = 'thumbnails';
const MAX_THUMBNAIL_BYTES = 5 * 1024 * 1024; // 5MB
const BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

let bucketEnsured = false;

export function isTemporaryFacebookImageUrl(
  url: string | null | undefined,
): boolean {
  if (!url) return false;
  try {
    const host = new URL(url.trim()).hostname.toLowerCase();
    return (
      host === 'fbcdn.net' ||
      host.endsWith('.fbcdn.net') ||
      host === 'fbsbx.com' ||
      host.endsWith('.fbsbx.com')
    );
  } catch {
    return false;
  }
}

export function isAlreadyPermanentThumbnailUrl(
  url: string | null | undefined,
): boolean {
  if (!url) return false;
  const trimmed = url.trim();
  try {
    const parsed = new URL(trimmed);
    const host = parsed.hostname.toLowerCase();
    if (
      host === 'i.ytimg.com' ||
      host === 'yt3.ggpht.com' ||
      host === 'yt3.googleusercontent.com'
    ) {
      return true;
    }
    if (
      parsed.pathname.includes('/storage/v1/object/public/') &&
      (host.endsWith('.supabase.co') ||
        (process.env.NEXT_PUBLIC_SUPABASE_URL &&
          trimmed.startsWith(process.env.NEXT_PUBLIC_SUPABASE_URL.trim())))
    ) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

function sanitizeStorageKey(keyPrefix: string): string {
  const cleaned = keyPrefix
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[đĐ]/g, 'd')
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 64);
  return (
    cleaned ||
    `poster_${crypto.createHash('sha256').update(keyPrefix || String(Date.now())).digest('hex').slice(0, 12)}`
  );
}

async function ensureThumbnailsBucket(
  admin: ReturnType<typeof createAdminClient>,
): Promise<void> {
  if (bucketEnsured) return;
  try {
    const { error } = await admin.storage.createBucket(THUMBNAILS_BUCKET, {
      public: true,
      fileSizeLimit: MAX_THUMBNAIL_BYTES,
      allowedMimeTypes: ['image/jpeg', 'image/png', 'image/webp'],
    });
    if (
      !error ||
      /already\s*exists|duplicate/i.test(error.message || '')
    ) {
      bucketEnsured = true;
    }
  } catch {
    // Bỏ qua nếu bucket đã tồn tại hoặc storage trả lỗi tạm thời
  }
}

/**
 * Upload trực tiếp buffer ảnh lên Supabase Storage bucket công khai `thumbnails`
 * tại đường dẫn `fb/${keyPrefix}.${ext}` (`upsert: true`) và trả về `publicUrl` vĩnh viễn.
 */
export async function uploadThumbnailBufferToStorage(params: {
  buffer: ArrayBuffer | Uint8Array | Buffer;
  contentType: string;
  keyPrefix: string;
  bustCache?: boolean;
}): Promise<string | null> {
  const normalizedType = params.contentType.toLowerCase().split(';')[0].trim();
  const ext =
    normalizedType === 'image/png'
      ? 'png'
      : normalizedType === 'image/webp'
        ? 'webp'
        : 'jpg';
  const safeContentType =
    ext === 'png'
      ? 'image/png'
      : ext === 'webp'
        ? 'image/webp'
        : 'image/jpeg';

  const bytes =
    params.buffer instanceof Uint8Array
      ? params.buffer
      : new Uint8Array(params.buffer);
  if (bytes.byteLength === 0 || bytes.byteLength > MAX_THUMBNAIL_BYTES) {
    return null;
  }

  try {
    const admin = createAdminClient();
    await ensureThumbnailsBucket(admin);

    const safeKey = sanitizeStorageKey(params.keyPrefix);
    const objectPath = `fb/${safeKey}.${ext}`;

    const { error: uploadErr } = await admin.storage
      .from(THUMBNAILS_BUCKET)
      .upload(objectPath, bytes, {
        contentType: safeContentType,
        cacheControl: '31536000',
        upsert: true,
      });

    if (uploadErr) {
      return null;
    }

    const { data } = admin.storage
      .from(THUMBNAILS_BUCKET)
      .getPublicUrl(objectPath);
    if (!data?.publicUrl) return null;

    return params.bustCache
      ? `${data.publicUrl}?v=${Date.now()}`
      : data.publicUrl;
  } catch {
    return null;
  }
}

/**
 * Lưu trữ ảnh bìa vĩnh viễn lên Supabase Storage (`thumbnails`):
 * - Nếu `imageUrl` đã thuộc Supabase Storage hoặc YouTube (`i.ytimg.com`) -> trả về nguyên vẹn.
 * - Nếu `imageUrl` là link CDN tạm của Facebook (`fbcdn.net` / `fbsbx.com`) -> tải ảnh về,
 *   tự tạo bucket `thumbnails` (`public: true`) nếu chưa có, upload vào `fb/${keyPrefix}.jpg` (`upsert: true`)
 *   và trả về `publicUrl` vĩnh viễn.
 * - Nếu lỗi mạng/storage -> fallback về `imageUrl` gốc để không làm gián đoạn luồng import.
 */
export async function persistThumbnailToStorage(
  imageUrl: string,
  keyPrefix: string,
  options?: { bustCache?: boolean },
): Promise<string> {
  const trimmed = (imageUrl ?? '').trim();
  if (!trimmed) return '';

  if (isAlreadyPermanentThumbnailUrl(trimmed)) {
    return trimmed;
  }

  if (!isTemporaryFacebookImageUrl(trimmed)) {
    return trimmed;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);

  try {
    const res = await fetch(trimmed, {
      method: 'GET',
      redirect: 'follow',
      signal: controller.signal,
      headers: {
        'User-Agent': BROWSER_UA,
        Accept: 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8',
      },
    });

    if (!res.ok) {
      return trimmed;
    }

    const contentType = res.headers.get('content-type') || 'image/jpeg';
    if (!contentType.toLowerCase().startsWith('image/')) {
      return trimmed;
    }

    const arrayBuf = await res.arrayBuffer();
    if (arrayBuf.byteLength === 0 || arrayBuf.byteLength > MAX_THUMBNAIL_BYTES) {
      return trimmed;
    }

    const permanentUrl = await uploadThumbnailBufferToStorage({
      buffer: arrayBuf,
      contentType,
      keyPrefix,
      bustCache: options?.bustCache,
    });

    return permanentUrl || trimmed;
  } catch {
    return trimmed;
  } finally {
    clearTimeout(timer);
  }
}
