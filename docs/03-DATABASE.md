# 03 - Thiết kế Cơ sở Dữ liệu (Supabase PostgreSQL)

Chạy toàn bộ đoạn mã SQL dưới đây trong **Supabase SQL Editor** để khởi tạo cấu trúc bảng, phân quyền bảo mật (RLS) và kích hoạt tính năng Realtime.

> **Lưu ý Bảo mật (Security Hardening):**
> - Toàn bộ thao tác ghi/sửa/xóa trên Kho Phim FB dùng chung (`source_platform = 'facebook'`) và quản trị hệ thống đều được khóa chặt ở tầng server bằng `requireAdmin(request)` (đối chiếu `ADMIN_EMAIL`, trả `403 Forbidden` cho non-Admin).
> - `SUPABASE_SERVICE_ROLE_KEY`, `YOUTUBE_API_KEY`, và `CRON_SECRET` tuyệt đối chỉ tồn tại ở Server-side (không dùng tiền tố `NEXT_PUBLIC_`).
> - Toàn bộ văn bản (`title`, `series_name`, `channel_title`, `episode_label`) đều được làm sạch thẻ HTML (`sanitizePlainText`) và URL đều được kiểm tra allowlist hostname (`validateAllowedMediaUrl`) trước khi lưu vào PostgreSQL.
> - **Supabase Storage Bucket (`thumbnails`):** Bucket công khai (`public: true`, giới hạn 5MB/ảnh, định dạng `image/jpeg`, `image/png`, `image/webp`) được tự động khởi tạo bởi `persistThumbnailToStorage` (`src/lib/supabase/storage.ts`) để lưu trữ vĩnh viễn ảnh bìa phim Facebook tại `fb/<series_slug>.<ext>`, tránh lỗi hết hạn chữ ký `oe=` của CDN `fbcdn.net`.

```sql
-- 1. Bảng Whitelist Email được phép truy cập hệ thống
CREATE TABLE public.allowed_emails (
  email TEXT PRIMARY KEY,
  note TEXT,
  is_active BOOLEAN DEFAULT TRUE,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

-- Bật RLS (Chỉ Service Role hoặc Admin mới sửa được)
ALTER TABLE public.allowed_emails ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Allow authenticated users to check their own email"
  ON public.allowed_emails FOR SELECT
  TO authenticated
  USING (email = auth.jwt() ->> 'email');

-- 2. Bảng Profiles người dùng (Mở rộng từ auth.users)
CREATE TABLE public.profiles (
  id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  email TEXT NOT NULL,
  full_name TEXT,
  avatar_url TEXT,
  last_synced_at TIMESTAMPTZ,
  last_cinema_sync_at TIMESTAMPTZ, -- Mốc thời gian Background Auto-Sync kho Phim Chiếu Rạp (chu kỳ 12 giờ)
  created_at TIMESTAMPTZ DEFAULT NOW()
);

-- Migration bổ sung cột last_cinema_sync_at cho bảng profiles:
-- ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS last_cinema_sync_at TIMESTAMPTZ;

ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Users can view and update own profile"
  ON public.profiles FOR ALL
  TO authenticated
  USING (auth.uid() = id);

-- Trigger tự động tạo profile khi user đăng nhập lần đầu
CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS TRIGGER AS $$
BEGIN
  INSERT INTO public.profiles (id, email, full_name, avatar_url)
  VALUES (
    NEW.id,
    NEW.email,
    NEW.raw_user_meta_data->>'full_name',
    NEW.raw_user_meta_data->>'avatar_url'
  );
  RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER;

CREATE TRIGGER on_auth_user_created
  AFTER INSERT ON auth.users
  FOR EACH ROW EXECUTE FUNCTION public.handle_new_user();

-- 3. Bảng Danh sách Kênh YouTube (Dùng chung toàn hệ thống để tránh trùng lặp WebSub)
CREATE TABLE public.channels (
  channel_id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  thumbnail_url TEXT,
  custom_url TEXT,
  is_subscribed BOOLEAN DEFAULT FALSE, -- FALSE cho các kênh phát hiện tự động từ kho Phim Chiếu Rạp để không làm rác danh sách kênh cá nhân
  default_category TEXT DEFAULT 'AUTO', -- Khóa danh mục cấp kênh Tầng 1: 'AUTO' | 'HH2D' | '2D' | 'PHIM_AI'
  websub_status TEXT DEFAULT 'pending', -- 'pending' | 'active' | 'expired'
  websub_expires_at TIMESTAMPTZ,
  next_page_token TEXT, -- Token phân trang YouTube playlistItems
  sync_page_token TEXT, -- Cursor phân trang cho Cursor-Based Chunked Channel Sync (chống Vercel timeout)
  is_fully_synced BOOLEAN DEFAULT FALSE, -- TRUE khi đã vét cạn tới Tập 1 của kênh
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

-- Migration bổ sung cột cho bảng channels:
-- ALTER TABLE public.channels ADD COLUMN IF NOT EXISTS next_page_token TEXT;
-- ALTER TABLE public.channels ADD COLUMN IF NOT EXISTS is_subscribed BOOLEAN DEFAULT FALSE;
-- ALTER TABLE public.channels ADD COLUMN IF NOT EXISTS default_category TEXT DEFAULT 'AUTO';
-- ALTER TABLE public.channels ADD COLUMN IF NOT EXISTS sync_page_token TEXT;
-- ALTER TABLE public.channels ADD COLUMN IF NOT EXISTS is_fully_synced BOOLEAN DEFAULT FALSE;

ALTER TABLE public.channels ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Authenticated users can read channels"
  ON public.channels FOR SELECT
  TO authenticated
  USING (TRUE);

-- 4. Bảng Kênh yêu thích của từng User (Multi-User Whitelist cá nhân & Phân loại thể loại động)
CREATE TABLE public.user_channels (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  channel_id TEXT NOT NULL REFERENCES public.channels(channel_id) ON DELETE CASCADE,
  is_selected BOOLEAN DEFAULT FALSE, -- TRUE = Hiển thị trên bảng tin rạp phim của user
  is_subscribed BOOLEAN DEFAULT FALSE, -- Đồng bộ trạng thái bật kênh riêng theo user
  genre_tag TEXT DEFAULT 'HH2D', -- Nhãn chính đầu tiên (tương thích ngược)
  genre_tags TEXT[] DEFAULT ARRAY['HH2D']::TEXT[], -- Mảng đa nhãn động (tương thích ngược)
  assigned_categories TEXT[] DEFAULT '{}'::TEXT[], -- Danh sách thể loại tùy chỉnh user gán cho kênh
  created_at TIMESTAMPTZ DEFAULT NOW(),
  UNIQUE(user_id, channel_id)
);

-- 4b. Bảng Bộ Thể Loại Tùy Chỉnh của từng User (Multi-User Dynamic Categories — User mới bắt đầu sạch sẽ 0 thể loại, không tự seed Phim AI/HH2D)
CREATE TABLE IF NOT EXISTS public.user_categories (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  color TEXT DEFAULT 'violet',
  sort_order INTEGER DEFAULT 0,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  UNIQUE(user_id, name)
);

ALTER TABLE public.user_categories ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Users manage own categories"
  ON public.user_categories FOR ALL
  TO authenticated
  USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);

GRANT ALL ON public.user_categories TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.user_categories TO authenticated;

ALTER TABLE public.user_channels ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Users manage own channel selections"
  ON public.user_channels FOR ALL
  TO authenticated
  USING (auth.uid() = user_id);

-- 5. Bảng Videos (Lưu video từ WebSub & Kết quả phân loại của Gemini)
CREATE TABLE public.videos (
  video_id TEXT PRIMARY KEY,
  channel_id TEXT NOT NULL REFERENCES public.channels(channel_id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  description TEXT,
  thumbnail_url TEXT,
  published_at TIMESTAMPTZ NOT NULL,
  duration_seconds INTEGER DEFAULT 0,
  is_short BOOLEAN DEFAULT FALSE,
  -- Các trường được phân loại tự động bởi Gemini API:
  video_type TEXT DEFAULT 'episode', -- 'episode' (Tập mới) | 'full_movie' (Phim Full) | 'trailer' (Trailer/Khác)
  detected_genre TEXT, -- 'Phim AI' | 'HH2D'
  series_name TEXT, -- Tên bộ phim trích xuất từ tiêu đề (để gom nhóm các tập)
  episode_number INTEGER, -- Số thứ tự sắp xếp (ví dụ 1, 5, 9, 10)
  episode_label TEXT, -- Nhãn hiển thị nguyên bản của mùa/phần/tập (ví dụ 'Mùa 1 - 4', 'Mùa 5 - 8', 'Tập 1 - 25')
  ai_summary TEXT, -- Cache tóm tắt nội dung từ Gemini
  insight_data JSONB, -- Cache phân tích đa nguồn AI Cinema Insight (thang 100, transcript, bình luận, storyContext)
  is_manual_tag BOOLEAN DEFAULT FALSE, -- TRUE = Người dùng chỉnh tay (AI bỏ qua khi quét lại)
  is_theatrical_movie BOOLEAN DEFAULT FALSE, -- TRUE = Đã xác minh phát hành rạp thực tế qua Google Search Grounding (và isHorrorOrGore = false)
  theatrical_release_year INTEGER, -- Năm công chiếu tại rạp
  cinema_format TEXT, -- 'Anime / Hoạt hình' | 'Phim Người Đóng'
  cinema_genres TEXT[], -- Mảng thể loại an toàn chuẩn xác: {'Hành động','Phiêu lưu','Giả tưởng','Viễn tưởng','Tình cảm','Hài hước','Tâm lý','Võ thuật'}
  youtube_playlist_id TEXT, -- ID Danh sách phát chính thức trên YouTube (Source of Truth cho Series Playlist)
  playlist_position INTEGER, -- Thứ tự tập gốc trong Playlist YouTube (0, 1, 2...)
  view_count BIGINT DEFAULT 0, -- Lượt xem thực tế từ YouTube Data API (part=statistics)
  like_count BIGINT DEFAULT 0, -- Lượt thích thực tế từ YouTube Data API
  comment_count BIGINT DEFAULT 0, -- Số lượng bình luận từ YouTube Data API
  hot_badge TEXT, -- Nhãn độ hot tự động: 'Phim Hot' | 'Đáng xem' | NULL
  hot_score NUMERIC DEFAULT 0, -- Điểm độ hot tính theo vận tốc lượt xem, baseline kênh, tương tác & điểm AI
  is_upcoming BOOLEAN DEFAULT FALSE, -- TRUE khi video là buổi công chiếu sắp ra mắt (`liveBroadcastContent === 'upcoming'`)
  scheduled_start_at TIMESTAMPTZ, -- Thời điểm bắt đầu công chiếu (`liveStreamingDetails.scheduledStartTime`)
  is_unavailable BOOLEAN DEFAULT FALSE, -- TRUE khi video gốc bị xóa/ẩn trên YouTube (thumbnail trả về 120x90)
  source_platform TEXT DEFAULT 'youtube', -- 'youtube' | 'facebook'
  external_url TEXT, -- URL gốc trên Facebook khi source_platform = 'facebook'
  source_hub_url TEXT, -- URL trang Fanpage / bài viết tổng hợp nguồn của bộ phim FB (dùng cho Radar Tập Mới)
  imported_by_user_id UUID REFERENCES public.profiles(id) ON DELETE SET NULL, -- Chủ sở hữu nhập video từ Facebook
  merge_with_youtube BOOLEAN DEFAULT FALSE, -- TRUE = Tự động nối tập FB vào bộ YouTube trùng tên ở tab Đã đăng ký
  created_at TIMESTAMPTZ DEFAULT NOW()
);

-- Migration bổ sung cột cho bảng videos:
-- ALTER TABLE public.videos ADD COLUMN IF NOT EXISTS episode_label TEXT;
-- ALTER TABLE public.videos ADD COLUMN IF NOT EXISTS source_platform TEXT DEFAULT 'youtube';
-- ALTER TABLE public.videos ADD COLUMN IF NOT EXISTS external_url TEXT;
-- ALTER TABLE public.videos ADD COLUMN IF NOT EXISTS source_hub_url TEXT;
-- ALTER TABLE public.videos ADD COLUMN IF NOT EXISTS imported_by_user_id UUID REFERENCES public.profiles(id) ON DELETE SET NULL;
-- ALTER TABLE public.videos ADD COLUMN IF NOT EXISTS merge_with_youtube BOOLEAN DEFAULT FALSE;
-- ALTER TABLE public.videos ADD COLUMN IF NOT EXISTS is_manual_tag BOOLEAN DEFAULT FALSE;
-- ALTER TABLE public.videos ADD COLUMN IF NOT EXISTS insight_data JSONB;
-- ALTER TABLE public.videos ADD COLUMN IF NOT EXISTS is_theatrical_movie BOOLEAN DEFAULT FALSE;
-- ALTER TABLE public.videos ADD COLUMN IF NOT EXISTS theatrical_release_year INTEGER;
-- ALTER TABLE public.videos ADD COLUMN IF NOT EXISTS cinema_format TEXT;
-- ALTER TABLE public.videos ADD COLUMN IF NOT EXISTS cinema_genres TEXT[];
-- ALTER TABLE public.videos ADD COLUMN IF NOT EXISTS youtube_playlist_id TEXT;
-- ALTER TABLE public.videos ADD COLUMN IF NOT EXISTS playlist_position INTEGER;
-- ALTER TABLE public.videos ADD COLUMN IF NOT EXISTS view_count BIGINT DEFAULT 0;
-- ALTER TABLE public.videos ADD COLUMN IF NOT EXISTS like_count BIGINT DEFAULT 0;
-- ALTER TABLE public.videos ADD COLUMN IF NOT EXISTS comment_count BIGINT DEFAULT 0;
-- ALTER TABLE public.videos ADD COLUMN IF NOT EXISTS hot_badge TEXT;
-- ALTER TABLE public.videos ADD COLUMN IF NOT EXISTS hot_score NUMERIC DEFAULT 0;
-- ALTER TABLE public.videos ADD COLUMN IF NOT EXISTS is_upcoming BOOLEAN DEFAULT FALSE;
-- ALTER TABLE public.videos ADD COLUMN IF NOT EXISTS scheduled_start_at TIMESTAMPTZ;
-- ALTER TABLE public.videos ADD COLUMN IF NOT EXISTS is_unavailable BOOLEAN DEFAULT FALSE;

CREATE INDEX idx_videos_channel_published ON public.videos(channel_id, published_at DESC);
CREATE INDEX idx_videos_type ON public.videos(video_type, is_short);

ALTER TABLE public.videos ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Authenticated users can read videos"
  ON public.videos FOR SELECT
  TO authenticated
  USING (TRUE);

-- 6. Bảng Tiến độ xem phim của từng User
CREATE TABLE public.watch_progress (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  video_id TEXT NOT NULL REFERENCES public.videos(video_id) ON DELETE CASCADE,
  progress_seconds INTEGER DEFAULT 0,
  is_completed BOOLEAN DEFAULT FALSE,
  last_watched_at TIMESTAMPTZ DEFAULT NOW(),
  UNIQUE(user_id, video_id)
);

ALTER TABLE public.watch_progress ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Users manage own watch progress"
  ON public.watch_progress FOR ALL
  TO authenticated
  USING (auth.uid() = user_id);

-- 7. Kích hoạt Supabase Realtime cho bảng videos
ALTER PUBLICATION supabase_realtime ADD TABLE public.videos;

-- 8. Bảng Đơn xin cấp quyền truy cập (Access Requests)
CREATE TABLE public.access_requests (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email TEXT NOT NULL UNIQUE,
  full_name TEXT,
  avatar_url TEXT,
  message TEXT,
  status TEXT NOT NULL DEFAULT 'pending', -- 'pending' | 'approved' | 'rejected'
  reviewed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX idx_access_requests_status ON public.access_requests(status, created_at DESC);

ALTER TABLE public.access_requests ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Users can view own access request"
  ON public.access_requests FOR SELECT
  TO authenticated
  USING (email = auth.jwt() ->> 'email');

-- 9. Bảng Cache đề xuất Khám Phá Cá Nhân Hóa (6 tiếng / user)
CREATE TABLE public.explore_cache (
  user_id UUID PRIMARY KEY REFERENCES public.profiles(id) ON DELETE CASCADE,
  keywords TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  items JSONB NOT NULL DEFAULT '[]'::JSONB,
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

ALTER TABLE public.explore_cache ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Users read own explore cache"
  ON public.explore_cache FOR SELECT
  TO authenticated
  USING (auth.uid() = user_id);

-- 10. Bảng Trạng thái Theo Dõi / Ẩn Bộ Phim theo từng User (Series Status)
CREATE TABLE IF NOT EXISTS public.user_series_status (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  channel_id TEXT NOT NULL REFERENCES public.channels(channel_id) ON DELETE CASCADE,
  series_key TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('following', 'completed', 'hidden')),
  intro_seconds INTEGER DEFAULT 0, -- Mốc tự động bỏ qua Intro riêng theo bộ phim (giây)
  outro_seconds INTEGER DEFAULT 0, -- Mốc tự động chuyển tập trước Outro riêng theo bộ phim (giây)
  updated_at TIMESTAMPTZ DEFAULT NOW(),
  created_at TIMESTAMPTZ DEFAULT NOW(),
  UNIQUE(user_id, series_key)
);

-- Migration bổ sung cột Intro/Outro cho user_series_status:
-- ALTER TABLE public.user_series_status ADD COLUMN IF NOT EXISTS intro_seconds INTEGER DEFAULT 0;
-- ALTER TABLE public.user_series_status ADD COLUMN IF NOT EXISTS outro_seconds INTEGER DEFAULT 0;

CREATE INDEX IF NOT EXISTS idx_user_series_status_user ON public.user_series_status(user_id, status);
CREATE INDEX IF NOT EXISTS idx_user_series_status_lookup ON public.user_series_status(user_id, series_key);

ALTER TABLE public.user_series_status ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Users manage own series status" ON public.user_series_status;
CREATE POLICY "Users manage own series status"
  ON public.user_series_status FOR ALL
  TO authenticated
  USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);

-- Index hiệu năng cao cho truy vấn lưới phim & không gian Phim Chiếu Rạp
CREATE INDEX IF NOT EXISTS idx_videos_channel_published ON public.videos(channel_id, published_at DESC);
CREATE INDEX IF NOT EXISTS idx_videos_duration_seconds ON public.videos(duration_seconds);
CREATE INDEX IF NOT EXISTS idx_videos_theatrical_published ON public.videos(is_theatrical_movie, published_at DESC) WHERE is_theatrical_movie = TRUE;
CREATE INDEX IF NOT EXISTS idx_videos_cinema_format ON public.videos(cinema_format) WHERE is_theatrical_movie = TRUE;
CREATE INDEX IF NOT EXISTS idx_videos_cinema_genres ON public.videos USING GIN (cinema_genres) WHERE is_theatrical_movie = TRUE;
CREATE INDEX IF NOT EXISTS idx_videos_playlist ON public.videos(channel_id, youtube_playlist_id, playlist_position);
CREATE INDEX IF NOT EXISTS idx_videos_view_count ON public.videos(view_count DESC);
CREATE INDEX IF NOT EXISTS idx_videos_hot_score ON public.videos(hot_badge, hot_score DESC);

-- 11. Bảng Danh sách Lưu Xem Sau (Watch Later / Bookmarks)
CREATE TABLE public.user_watch_later (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  video_id TEXT NOT NULL REFERENCES public.videos(video_id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  UNIQUE(user_id, video_id)
);

CREATE INDEX idx_user_watch_later_user ON public.user_watch_later(user_id, created_at DESC);

ALTER TABLE public.user_watch_later ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Users manage own watch later"
  ON public.user_watch_later FOR ALL
  TO authenticated
  USING (auth.uid() = user_id);