import { NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import {
  loadPublicFacebookCatalogForGuest,
  loadWorkspaceDataForUser,
} from '@/lib/workspace/loader';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

export async function GET() {
  let userId: string | null = null;

  try {
    const supabase = await createClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (user?.id) {
      userId = user.id;
    }
  } catch {
    // Guest fallback
  }

  // User đăng nhập: 100% YouTube & tiến độ riêng theo userId + Kho Phim FB công khai
  // Khách chưa đăng nhập: chỉ trả về Kho Phim FB công khai (KHÔNG lộ kênh/video YouTube của Admin)
  const data = userId
    ? await loadWorkspaceDataForUser(userId)
    : await loadPublicFacebookCatalogForGuest();

  return NextResponse.json(data, {
    headers: {
      'Cache-Control': 'no-store, no-cache, must-revalidate',
    },
  });
}
