import { NextResponse } from 'next/server';
import { createAdminClient } from '@/lib/supabase/server';
import { verifyBookmarkletToken } from '@/lib/auth/bookmarklet-token';
import {
  getAdminEmail,
  isAdminEmail,
  verifyAdminUser,
} from '@/lib/auth/whitelist';

export type RequireAdminResult =
  | { ok: true; userId: string; email: string }
  | { ok: false; response: NextResponse };

/**
 * Server-side Guard dùng chung cho toàn bộ các API Admin & thao tác Kho Phim FB:
 * - Hỗ trợ phiên đăng nhập Supabase Auth hiện tại và Bookmarklet HMAC token (`X-AniSub-Token` / `Authorization: Bearer`) nếu có.
 * - Đối chiếu nghiêm ngặt email với `process.env.ADMIN_EMAIL` (fallback về email chủ sở hữu mặc định).
 * - Trả về HTTP `403 Forbidden` ngay lập tức nếu người gọi không phải Admin.
 */
export async function requireAdmin(
  request?: Request,
): Promise<RequireAdminResult> {
  if (request) {
    const authHeader = request.headers.get('authorization')?.trim() ?? '';
    const bearer = authHeader.toLowerCase().startsWith('bearer ')
      ? authHeader.slice(7).trim()
      : '';
    const headerToken = request.headers.get('x-anisub-token')?.trim() ?? '';
    const candidateToken = headerToken || bearer;

    if (candidateToken) {
      const tokenUserId = verifyBookmarkletToken(candidateToken);
      if (tokenUserId) {
        const admin = createAdminClient();
        const { data: profile } = await admin
          .from('profiles')
          .select('email')
          .eq('id', tokenUserId)
          .maybeSingle();
        if (profile?.email && isAdminEmail(profile.email)) {
          return {
            ok: true,
            userId: tokenUserId,
            email: profile.email,
          };
        }
        return {
          ok: false,
          response: NextResponse.json(
            {
              error:
                'Chỉ Quản trị viên (Admin) mới có quyền thực hiện thao tác này.',
            },
            { status: 403 },
          ),
        };
      }
    }
  }

  const adminCheck = await verifyAdminUser();
  if (!adminCheck.allowed || !adminCheck.userId) {
    return {
      ok: false,
      response: NextResponse.json(
        {
          error:
            'Chỉ Quản trị viên (Admin) mới có quyền thực hiện thao tác này.',
        },
        { status: 403 },
      ),
    };
  }

  return {
    ok: true,
    userId: adminCheck.userId,
    email: adminCheck.email ?? getAdminEmail(),
  };
}
