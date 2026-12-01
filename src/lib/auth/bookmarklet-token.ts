import crypto from 'crypto';

function getSigningSecret(): string {
  return (
    process.env.CRON_SECRET?.trim() ||
    process.env.SUPABASE_SERVICE_ROLE_KEY?.trim() ||
    'anisub-local-dev-bookmarklet-secret'
  );
}

/**
 * Tạo token cá nhân ký HMAC-SHA256 cho Bookmarklet Facebook (không lộ CRON_SECRET hay Service Role Key).
 */
export function createBookmarkletToken(userId: string): string {
  const payload = Buffer.from(
    JSON.stringify({ uid: userId, v: 1 }),
    'utf8',
  ).toString('base64url');
  const sig = crypto
    .createHmac('sha256', getSigningSecret())
    .update(payload)
    .digest('base64url');
  return `${payload}.${sig}`;
}

/**
 * Xác thực token từ header `Authorization: Bearer <token>` hoặc `X-AniSub-Token`.
 * Trả về `userId` nếu chữ ký hợp lệ, ngược lại trả `null`.
 */
export function verifyBookmarkletToken(token: string): string | null {
  const trimmed = token.trim();
  const dotIdx = trimmed.indexOf('.');
  if (dotIdx <= 0) return null;

  const payload = trimmed.slice(0, dotIdx);
  const sig = trimmed.slice(dotIdx + 1);
  if (!payload || !sig) return null;

  const expectedSig = crypto
    .createHmac('sha256', getSigningSecret())
    .update(payload)
    .digest('base64url');

  const sigBuf = Buffer.from(sig);
  const expectedBuf = Buffer.from(expectedSig);
  if (
    sigBuf.length !== expectedBuf.length ||
    !crypto.timingSafeEqual(sigBuf, expectedBuf)
  ) {
    return null;
  }

  try {
    const decoded = JSON.parse(
      Buffer.from(payload, 'base64url').toString('utf8'),
    ) as { uid?: string };
    return typeof decoded.uid === 'string' && decoded.uid.length > 0
      ? decoded.uid
      : null;
  } catch {
    return null;
  }
}
