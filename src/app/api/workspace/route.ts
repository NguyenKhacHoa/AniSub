import { NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { isAdminEmail } from '@/lib/auth/whitelist';
import {
  loadSharedCatalogForViewer,
  loadWorkspaceDataForUser,
} from '@/lib/workspace/loader';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

export async function GET() {
  let userId: string | null = null;
  let isAdmin = false;

  try {
    const supabase = await createClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (user?.id) {
      userId = user.id;
      isAdmin = isAdminEmail(user.email);
    }
  } catch {
    // Guest fallback
  }

  const data =
    isAdmin && userId
      ? await loadWorkspaceDataForUser(userId)
      : await loadSharedCatalogForViewer(userId);

  return NextResponse.json(data, {
    headers: {
      'Cache-Control': 'no-store, no-cache, must-revalidate',
    },
  });
}
