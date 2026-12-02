import React from 'react';
import { createAdminClient, createClient } from '@/lib/supabase/server';
import { isAdminEmail } from '@/lib/auth/whitelist';
import {
  loadPublicFacebookCatalogForGuest,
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
            // Mỗi user đăng nhập tải 100% kênh/video YouTube & tiến độ RIÊNG của chính họ + Kho Phim FB công khai
            const workspaceData = await loadWorkspaceDataForUser(user.id, {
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
        // Chế độ Khách (Guest): chỉ tải Kho Phim FB công khai (tab YouTube hiển thị trống kèm lời mời đăng nhập Google)
        try {
          const guestFbData = await loadPublicFacebookCatalogForGuest();
          initialChannels = guestFbData.channels;
          initialCategories = guestFbData.categories;
          initialVideos = guestFbData.videos;
          initialTotalVideosCount = guestFbData.totalVideosCount;
          initialHasMoreVideos = guestFbData.hasMoreVideos;
        } catch (guestErr) {
          console.error('[HomePage] Lỗi tải Kho Phim FB cho Khách:', guestErr);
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
