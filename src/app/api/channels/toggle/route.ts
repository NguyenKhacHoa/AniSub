import { NextResponse } from 'next/server';
import { createAdminClient } from '@/lib/supabase/server';
import { verifyWhitelistedUser } from '@/lib/auth/whitelist';
import { YouTubeApiError } from '@/lib/youtube/api';
import { syncAllChannelVideos } from '@/lib/youtube/channel-sync';
import { loadWorkspaceDataForUser } from '@/lib/workspace/loader';
import {
  UNASSIGNED_CATEGORY_LABEL,
  type PrimaryGenreTag,
} from '@/types/workspace';
import type { GenreTag } from '@/types/database';

function sanitizeDynamicCategories(
  inputTags?: string[],
  fallbackSingle?: string,
  allowEmpty = false,
): PrimaryGenreTag[] {
  const unique = new Set<PrimaryGenreTag>();
  for (const raw of inputTags ?? []) {
    const clean = typeof raw === 'string' ? raw.trim() : '';
    if (clean && clean !== UNASSIGNED_CATEGORY_LABEL) {
      unique.add(clean === '2D' ? 'HH2D' : clean);
    }
  }
  if (unique.size === 0 && fallbackSingle) {
    const clean = fallbackSingle.trim();
    if (clean && clean !== UNASSIGNED_CATEGORY_LABEL) {
      unique.add(clean === '2D' ? 'HH2D' : clean);
    }
  }
  if (unique.size === 0 && !allowEmpty) {
    unique.add(UNASSIGNED_CATEGORY_LABEL);
  }
  return Array.from(unique);
}

export async function POST(request: Request) {
  const auth = await verifyWhitelistedUser();
  if (!auth.allowed || !auth.userId) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  }

  let body: {
    channelId?: string;
    isSelected?: boolean;
    genreTags?: GenreTag[];
    assignedCategories?: string[];
    genreTag?: GenreTag;
  };
  try {
    body = (await request.json()) as {
      channelId?: string;
      isSelected?: boolean;
      genreTags?: GenreTag[];
      assignedCategories?: string[];
      genreTag?: GenreTag;
    };
  } catch {
    return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 });
  }

  const channelId = body.channelId?.trim();
  if (!channelId || typeof body.isSelected !== 'boolean') {
    return NextResponse.json(
      { error: 'Thiếu channelId hoặc isSelected.' },
      { status: 400 },
    );
  }

  const rawCategories = Array.isArray(body.assignedCategories)
    ? body.assignedCategories
    : body.genreTags;
  const assignedCategories = sanitizeDynamicCategories(
    rawCategories,
    body.genreTag,
    Array.isArray(rawCategories) && rawCategories.length === 0,
  );
  const genreTags =
    assignedCategories.length > 0
      ? assignedCategories
      : [UNASSIGNED_CATEGORY_LABEL];
  const primaryGenre: PrimaryGenreTag = genreTags[0];

  const admin = createAdminClient();
  let warningMessage: string | null = null;

  // 1. Lưu is_selected, is_subscribed, assigned_categories, genre_tags, genre_tag riêng cho từng user trong public.user_channels
  const { error: upsertErr } = await admin.from('user_channels').upsert(
    {
      user_id: auth.userId,
      channel_id: channelId,
      is_selected: body.isSelected,
      is_subscribed: body.isSelected,
      assigned_categories: assignedCategories,
      genre_tag: primaryGenre,
      genre_tags: genreTags,
    } as never,
    { onConflict: 'user_id,channel_id' },
  );

  if (upsertErr) {
    // Fallback nếu user chưa có cột is_subscribed / assigned_categories
    const { error: fallback1 } = await admin.from('user_channels').upsert(
      {
        user_id: auth.userId,
        channel_id: channelId,
        is_selected: body.isSelected,
        genre_tag: primaryGenre,
        genre_tags: genreTags,
      },
      { onConflict: 'user_id,channel_id' },
    );

    if (fallback1) {
      const { error: fallback2 } = await admin.from('user_channels').upsert(
        {
          user_id: auth.userId,
          channel_id: channelId,
          is_selected: body.isSelected,
          genre_tag: primaryGenre,
        },
        { onConflict: 'user_id,channel_id' },
      );
      if (fallback2) {
        console.error(
          '[AniSub ToggleChannel] Lỗi cập nhật user_channels:',
          fallback2,
        );
        return NextResponse.json(
          { error: 'Không thể cập nhật trạng thái kênh.' },
          { status: 500 },
        );
      }
      warningMessage =
        'Vui lòng chạy SQL bổ sung cột assigned_categories & genre_tags trên user_channels.';
    }
  }

  let fetchedVideosCount = 0;
  let newVideosCount = 0;
  let aiClassified = false;

  // 2. Khi kênh đang bật (isSelected === true): kéo sạch 100% video từ Tập 1 đến Tập mới nhất (Series-Aware AI)
  if (body.isSelected) {
    if (genreTags.length >= 2 && !process.env.GEMINI_API_KEY?.trim()) {
      return NextResponse.json(
        {
          error:
            'Thiếu GEMINI_API_KEY trong .env.local để phân loại kênh đa nhãn bằng Gemini Vision.',
        },
        { status: 400 },
      );
    }

    try {
      const syncResult = await syncAllChannelVideos({
        channelId,
        genreTags,
      });

      fetchedVideosCount = syncResult.fetchedCount;
      newVideosCount = syncResult.newVideosCount;
      aiClassified = syncResult.aiClassifiedCount > 0;
      if (syncResult.warning) {
        warningMessage = syncResult.warning;
      }
    } catch (err) {
      if (err instanceof YouTubeApiError) {
        if (err.reason === 'quotaExceeded') {
          warningMessage =
            'Đã lưu kênh, nhưng YouTube API tạm hết Quota nên chưa kéo được video mới.';
        } else if (err.reason === 'missing_api_key') {
          warningMessage =
            'Đã lưu kênh, nhưng thiếu YOUTUBE_API_KEY trong .env.local.';
        } else {
          warningMessage = `Đã lưu kênh, nhưng lỗi tải video: ${err.message}`;
        }
      } else {
        console.error('[AniSub ToggleChannel] Lỗi fetch/classify video:', err);
        warningMessage = 'Đã lưu kênh nhưng gặp lỗi khi đồng bộ video.';
      }
    }
  }

  const workspaceData = await loadWorkspaceDataForUser(auth.userId);

  return NextResponse.json({
    channelId,
    isSelected: body.isSelected,
    genreTags,
    fetchedVideosCount,
    newVideosCount,
    aiClassified,
    warning: warningMessage,
    channels: workspaceData.channels,
    videos: workspaceData.videos,
    totalVideosCount: workspaceData.totalVideosCount,
    hasMoreVideos: workspaceData.hasMoreVideos,
  });
}
