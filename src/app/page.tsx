import React from 'react';
import { createAdminClient, createClient } from '@/lib/supabase/server';
import { isAdminEmail, isEmailAllowed } from '@/lib/auth/whitelist';
import {
  loadSharedCatalogForViewer,
  loadWorkspaceDataForUser,
} from '@/lib/workspace/loader';
import {
  UnifiedCinemaWorkspace,
  type InitialWorkspaceUser,
} from '@/components/workspace/UnifiedCinemaWorkspace';
import type {
  ChannelWithSelection,
  CinemaVideoItem,
  UserCategoryItem,
  WorkspaceAuthStatus,
} from '@/types/workspace';
import type { UserSeriesStatus } from '@/types/database';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

export default async function HomePage() {
  let authStatus: WorkspaceAuthStatus = 'unauthenticated';
  let initialUser: InitialWorkspaceUser | null = null;
  let isAdmin = false;
  let pendingRequestsCount = 0;
  let initialChannels: ChannelWithSelection[] = [];
  let initialCategories: UserCategoryItem[] = [];
  let initialVideos: CinemaVideoItem[] = [];
  let initialSeriesStatuses: Record<string, UserSeriesStatus> = {};
  let initialWatchLaterIds: string[] = [];
  let initialTotalVideosCount = 0;
  let initialHasMoreVideos = false;

  const isSupabaseConfigured = Boolean(
    process.env.NEXT_PUBLIC_SUPABASE_URL &&
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY,
  );

  if (isSupabaseConfigured) {
    try {
      const supabase = await createClient();
      const {
        data: { user },
      } = await supabase.auth.getUser();

      if (user?.email) {
        isAdmin = isAdminEmail(user.email);
        const allowed = isAdmin || (await isEmailAllowed(user.email, supabase));
        authStatus = 'authenticated';

        let profile: {
          full_name: string | null;
          avatar_url: string | null;
          last_synced_at: string | null;
        } | null = null;
        try {
          const { data } = await supabase
            .from('profiles')
            .select('full_name, avatar_url, last_synced_at')
            .eq('id', user.id)
            .maybeSingle();
          profile = data;
        } catch {
          profile = null;
        }

        const meta = user.user_metadata as
          | {
              full_name?: string;
              name?: string;
              avatar_url?: string;
              picture?: string;
            }
          | undefined;

        initialUser = {
          id: user.id,
          email: user.email,
          fullName:
            profile?.full_name ?? meta?.full_name ?? meta?.name ?? null,
          avatarUrl:
            profile?.avatar_url ?? meta?.avatar_url ?? meta?.picture ?? null,
          lastSyncedAt: profile?.last_synced_at ?? null,
        };

        if (process.env.SUPABASE_SERVICE_ROLE_KEY) {
          try {
            // Admin tải kho của chính mình; Bạn bè (kể cả Google account mới) xem trọn vẹn Shared Catalog của Admin + tiến độ cá nhân
            const workspaceData =
              isAdmin && allowed
                ? await loadWorkspaceDataForUser(user.id, {
                    initialLimit: 90,
                  })
                : await loadSharedCatalogForViewer(user.id, {
                    initialLimit: 90,
                  });
            initialChannels = workspaceData.channels;
            initialCategories = workspaceData.categories;
            initialVideos = workspaceData.videos;
            initialSeriesStatuses = workspaceData.seriesStatuses;
            initialWatchLaterIds = workspaceData.watchLaterIds;
            initialTotalVideosCount = workspaceData.totalVideosCount;
            initialHasMoreVideos = workspaceData.hasMoreVideos;
            if (workspaceData.lastSyncedAt) {
              initialUser.lastSyncedAt = workspaceData.lastSyncedAt;
            }
          } catch (loadErr) {
            console.error('[HomePage] Lỗi tải workspaceData:', loadErr);
          }

          if (isAdmin) {
            try {
              const admin = createAdminClient();
              const { count } = await admin
                .from('access_requests')
                .select('id', { count: 'exact', head: true })
                .eq('status', 'pending');
              pendingRequestsCount = count ?? 0;
            } catch {
              pendingRequestsCount = 0;
            }
          }
        }
      } else if (process.env.SUPABASE_SERVICE_ROLE_KEY) {
        // Chế độ Khách (Guest): cho phép xem trọn vẹn Shared Catalog (YouTube + Kho Phim FB), lưu tiến độ bằng localStorage
        try {
          const sharedData = await loadSharedCatalogForViewer(null, {
            initialLimit: 90,
          });
          initialChannels = sharedData.channels;
          initialCategories = sharedData.categories;
          initialVideos = sharedData.videos;
          initialTotalVideosCount = sharedData.totalVideosCount;
          initialHasMoreVideos = sharedData.hasMoreVideos;
        } catch (guestErr) {
          console.error('[HomePage] Lỗi tải Shared Catalog cho Khách:', guestErr);
        }
      }
    } catch {
      authStatus = 'unauthenticated';
    }
  }

  return (
    <UnifiedCinemaWorkspace
      initialAuthStatus={authStatus}
      initialUser={initialUser}
      initialChannels={initialChannels}
      initialCategories={initialCategories}
      initialVideos={initialVideos}
      initialSeriesStatuses={initialSeriesStatuses}
      initialWatchLaterIds={initialWatchLaterIds}
      initialTotalVideosCount={initialTotalVideosCount}
      initialHasMoreVideos={initialHasMoreVideos}
      isAdmin={isAdmin}
      pendingRequestsCount={pendingRequestsCount}
    />
  );
}
