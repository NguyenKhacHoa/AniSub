# 02 - Kiến trúc Hệ thống & Luồng Dữ liệu: AniSub

## 1. Sơ đồ luồng dữ liệu tổng thể

```text
[1. Đồng bộ Kênh & Kéo Video]
User bấm Sync -> POST /api/youtube/sync-channels -> YouTube Data API (subscriptions.list)
                                                          │
                                                          ▼
                                               Lưu vào `channels` & `user_channels`
                                                          │
User bật kênh / đăng ký kênh -> POST /api/channels/toggle | /api/youtube/subscribe | /api/channels/load-more
                                                          │
                                                          ▼
             syncAllChannelVideos: Duyệt hết 100% các trang nextPageToken (50 video/trang)
                                                          │
                         ┌────────────────────────────────┴────────────────────────────────┐
                         ▼                                                                 ▼
         [Kế thừa tag theo Series từ DB]                           [Kênh 2 tag -> 1 đại diện / 1 Series]
         (Ưu tiên is_manual_tag = true)                            (Gemini Vision 4 series/batch, hqdefault.jpg,
                                                                    xoay vòng 3 model dự phòng)
                                                                                           │
                                                                                           ▼
                                                                    Lưu vào bảng `videos` (Supabase)

[2. Two-Stage Fast Hydration (< 200ms First Paint) + 8-Way Parallel Queries + Lightweight Payload + 0ms Optimistic UI]
Giai đoạn 1 (SSR < 200ms): HomePage -> loadWorkspaceDataForUser(userId, { initialLimit: 90 }) -> Chạy song song 8 truy vấn độc lập (Promise.all), KHÔNG SELECT cột nặng (description, ai_summary, insight_data -> giảm >70% JSON payload) -> Render ngay 30 thẻ đầu tiên tức thì
                                                          │
                                                          ▼
Giai đoạn 2 (Background RAM Preload): requestIdleCallback -> GET /api/workspace -> Vòng lặp .range(from, from + 999) vượt mốc 1.000 dòng PostgREST lấy 100% kho 6.000+ video vào RAM
                                                          │
                         ┌────────────────────────────────┴────────────────────────────────┐
                         ▼                                                                 ▼
      [Render cuốn chiếu 30 thẻ/lô + loading="lazy" decoding="async"]   [0ms Optimistic UI (Xóa / Lưu / Bật-tắt kênh)]
   (React.memo SeriesCard/MovieCard, iframe Facebook lazy + skeleton,   (Cập nhật state local tức thì 0ms, chạy API ngầm,
    content-visibility: auto, 60fps GPU)                                 không gọi router.refresh(), chỉ rollback khi lỗi)
```

## 2. Danh sách API Routes hiện hành (`src/app/api/`)

Tất cả các API dữ liệu người dùng đều bắt buộc đi qua kiểm tra bảo mật 4 lớp (`verifyWhitelistedUser()`).

| Endpoint | Method | Vai trò |
| :--- | :--- | :--- |
| `/api/videos` | `GET` | Trả về 100% toàn bộ video khớp ngữ cảnh bằng truy vấn phân đoạn `.range()` theo từng lô 1.000 dòng kèm đầy đủ cột `youtube_playlist_id`, `playlist_position`, `view_count`, `like_count`, `comment_count`, `hot_badge`, `hot_score`, `is_theatrical_movie`, `cinema_format`, `cinema_genres`, `is_unavailable`. |
| `/api/videos/backfill` | `POST` | **Stats & Hotness Backfill (`maxDuration = 30`):** Quét toàn bộ video trong Supabase đang thiếu `view_count` (`IS NULL` hoặc `= 0`) theo từng batch **250 video/lượt** (5 request `videos.list` x 50 ID), cập nhật `view_count`, `like_count`, `comment_count`, `published_at`, chấm điểm tốc độ view (`viewsPerHour`) + mặt bằng kênh + AI Insight (`>= 80/100`) để gắn `hot_badge` (`Phim Hot` / `Đáng xem`) và `hot_score`, trả về tiến độ `{ processedCount, updatedCount, remainingCount, hasMore }`. |
| `/api/workspace` | `GET` | **Shared Catalog (Admin + Bạn bè Viewer + Khách Guest):** Admin tải kho của chính mình; Bạn bè đăng nhập Google khác hoặc Khách chưa đăng nhập (`?` / trang chủ `/`) nhận trọn vẹn **Shared Catalog** (YouTube + Phim Chiếu Rạp + toàn bộ Kho Phim FB `source_platform = 'facebook'`) qua `loadSharedCatalogForViewer(viewerUserId)` với `force-dynamic` + `revalidate = 0`. Tiến độ xem (`watch_progress`), Theo dõi bộ (`user_series_status`) và Xem sau (`user_watch_later`) vẫn tách riêng theo `user_id` (hoặc lưu mượt vào `localStorage` cho Khách). |
| `/api/categories` | `GET`/`POST`/`PATCH`/`DELETE` | **Multi-User Dynamic Categories CRUD:** Lấy danh sách thể loại riêng của user (user mới bắt đầu sạch sẽ `[]`, tự tạo hoặc chọn chip gợi ý trong Kho Kênh), tạo thể loại mới (tên + 8 màu preset), đổi tên/đổi màu (tự động lan truyền cập nhật `user_channels.assigned_categories`), và xóa thể loại khỏi tài khoản. |
| `/api/youtube/sync-channels` | `POST` | Đồng bộ danh sách kênh YouTube của user (`subscriptions.list`, cooldown 6 giờ ở production). |
| `/api/channels/toggle` | `POST` | Bật/tắt kênh riêng theo `user_id` trong `user_channels`, lưu mảng nhãn động `assigned_categories` / `genre_tags` (0 nhãn = `Chung`, 1 nhãn = gán thẳng 0 AI, >= 2 nhãn = gọi `classifyVideosMultimodalBatch` với `allowedCategories` động). |
| `/api/channels/default-category` | `POST` | Khóa nhanh 1 thể loại động (hoặc `AUTO`) cho kênh trong `user_channels` của riêng user đang đăng nhập (không ghi đè dữ liệu kênh toàn cục của user khác). |
| `/api/channels/sync` | `POST` | **2-Phase Fast Micro-Batch Channel Sync (`maxDuration = 30`):** Tách 2 pha siêu nhanh (`< 3s/lượt`, chống treo/timeout Vercel 100%): (1) `mode: 'playlists'` kéo cuốn chiếu từng lô 6 YouTube Playlists (`playlists.list` + `playlistItems.list` qua hết `nextPageToken`) gắn chuẩn `youtube_playlist_id`, `playlist_position`, `series_name`; (2) `mode: 'uploads'` kéo tối đa 3 trang `uploads` (~150 video/lượt, không dừng sớm khi gặp video trùng, chỉ dừng khi `nextPageToken` trả về `undefined`) kèm `videos.list?part=snippet,contentDetails,statistics`, chấm `hot_badge`/`hot_score` và tự động lược bỏ động các cột thiếu trên Supabase nếu chưa chạy migration để luôn lưu được video. Trả về `{ phase, processedCount, upsertedCount, newVideosCount, hasMore, nextPageToken, nextPlaylistOffset, totalPlaylists }`. |
| `/api/videos/unavailable` | `POST` | Đánh dấu `videos.is_unavailable = true` khi client phát hiện cả thumbnail thật lẫn `hqdefault.jpg` đều trả về ảnh placeholder xám `120x90` (video đã bị xóa/ẩn trên YouTube). |
| `/api/channels/load-more` | `POST` | Endpoint tương thích ngược gọi đồng bộ lịch sử video của 1 kênh. |
| `/api/cron/auto-sync` | `GET`/`POST` | **3-Hour Automated Sync Pipeline (`force-dynamic`, `maxDuration = 60`, Service Role):** Chạy ngầm 24/7 không cần cookie người dùng và **không áp dụng cooldown/skip** (bảo mật qua `Authorization: Bearer $CRON_SECRET`, kích hoạt mỗi 3 tiếng bởi GitHub Actions `.github/workflows/auto-sync.yml` với lịch `0 */3 * * *`). Hợp nhất 100% kênh đang bật (`user_channels.is_selected = true` + `channels.is_subscribed = true`), thực hiện tuần tự: (1) Quét **50 video mới nhất/kênh** từ `uploads` kèm tự động **kế thừa `youtube_playlist_id`** nếu cùng series đã có Playlist trong DB; (2) Kéo **trang đầu & trang cuối (50 tập mới nhất ở cuối Playlist)** qua `syncChannelPlaylistsTail` để không sót tập mới nằm ở cuối danh sách phát; (3) Cập nhật `view_count`, `like_count`, `comment_count`, `hot_badge`, `is_upcoming`; (4) Quét bổ sung Phim Chiếu Rạp nếu quá 3 tiếng; (5) Trả về **HTTP 500** kèm chi tiết lỗi nếu YouTube/Supabase thất bại thay vì nuốt lỗi trả `200 OK` giả. |
| `/api/channels/delta-sync` | `POST` | Smart Delta Sync (`maxDuration = 30`): quét nhanh 10 video mới nhất/kênh (tự động chạy ngầm khi qua ≥ 3 giờ); khi user chủ động bấm **"Cập nhật tập mới"** (`force: true`), đồng bộ thêm toàn bộ YouTube Playlists chính thức (`syncChannelPlaylistsAll`) của các kênh đang bật, kết hợp gọi cuốn chiếu `/api/videos/backfill` (250 video/lượt) và tự làm mới toàn bộ kho phim trên giao diện ngay lập tức không cần F5. |
| `/api/videos/player-meta` | `GET` | Trích xuất tự động **Chapters** từ mô tả video (`src/lib/youtube/chapters.ts`) và tối đa **8 bình luận gắn mốc giờ (`Timestamp Highlights`)** có lượt thích cao nhất từ `commentThreads.list` (cache 30 phút), phục vụ dải Chapter và `⚡ Cảnh đắt giá từ cộng đồng` trong `TheaterStage`. |
| `/api/series/status` | `POST` | Lưu/xóa trạng thái `following` (⭐ Theo dõi), `completed`, `hidden` (Ẩn bớt) và cài đặt tự động bỏ qua **`intro_seconds` / `outro_seconds`** theo từng bộ phim trong `public.user_series_status`. |
| `/api/videos/watch-later` | `POST` | Toggle thêm/xóa video khỏi danh sách **Lưu Xem Sau** (`public.user_watch_later`). |
| `/api/videos/import-facebook` | `GET`/`POST`/`OPTIONS` | **Facebook Quick-Import (Khoanh vùng Viewport + Cấm lấy `document.title` làm tên kênh + Clipboard & Clean URL `/?fb_clipboard=1` + Batch Concurrency 5 + Chống gộp nhầm & Kế thừa ảnh bìa DB + Báo cáo Khuyết/Trùng Mùa):** Bookmarklet 1 dòng (`📥 Quét FB -> AniSub`) KHÔNG gọi `fetch()`, KHÔNG dùng `document.title` làm tên kênh (tránh `(3) Facebook`), chỉ đọc phần tử hiển thị trong viewport (`inView`), ưu tiên `[role="dialog"]` → đúng 1 video hiện tại → `[role="main"]` Fanpage, bắt tên Fanpage từ `h2 a`/`h3 a`/`strong a`/`a[role="link"]` trong header bài đăng (để rỗng nếu không thấy để server bóc từ `og:title`), ghi `ANISUB_FB_IMPORT:{...}` vào Clipboard rồi mở `/?fb_clipboard=1`. `POST` chuẩn hóa ID `fb_<fbVideoId>`, lọc bỏ `(3) Facebook` / `Đoạn chat` / `Watch` / `Reels` và bóc tên Fanpage từ `og:title` (`"Mễ Lạc Review | Facebook"` → `"Mễ Lạc Review"`), quét theo lô **concurrency = 5** kèm retry, cắt `- Mùa X` / `tóm tắt:...`, chống gộp nhầm, kế thừa ảnh bìa, không gán giả `duration_seconds = 900`, xác nhận lưu thật qua `.upsert(...).select(...)` và trả `report`. |
| `/api/videos/facebook-organize` | `POST`/`PATCH`/`DELETE` | **Quản lý Bộ & Tập Kho Phim FB (Single Source of Truth `groupFacebookVideosIntoSeries`):** Cả Sảnh `UnifiedCinemaWorkspace` lẫn Modal `FacebookSeriesOrganizer` bắt buộc dùng chung duy nhất `groupFacebookVideosIntoSeries(videos)` gom theo `normalizeFacebookSeriesKey(series_name)` (khớp 100% số bộ giữa Sảnh và Modal, không bao giờ tách lẻ do khoảng trắng thừa, `channel_id` hay `category`). `POST` chạy **`Quét lại thông tin & Gom nhóm`** tách lại từ cột `title` gốc, xóa trùng `external_url`/FB ID, dọn tên kênh rác và kế thừa ảnh bìa; `PATCH` hỗ trợ **`seriesUpdates` cập nhật đồng loạt 100% tập trong 1 lệnh `UPDATE` duy nhất**; `DELETE` xóa thật bằng Service Role và trả `404` nếu xóa 0 dòng. Sau khi import từ `?fb_clipboard=1`, client tự xóa Clipboard và lưu `last_imported_fb_hash` vào `sessionStorage` để tuyệt đối không nhập trùng khi F5. Bao phủ bởi `npm test` (`tests/facebook-cinema.test.ts`). |
| `/api/channels/load-more-all` | `POST` | Kéo thêm 50 video cũ/kênh cho tối đa 3 kênh đang bật chưa hết lịch sử YouTube (Giai đoạn 2 của Two-Stage Infinite Scroll). |
| `/api/channels/reclassify` | `POST` | Chạy lại Gemini Vision (1 đại diện / 1 Series) cho toàn bộ video của 1 kênh đa nhãn (bỏ qua `is_manual_tag = true` và kế thừa các bộ đã khóa tay). |
| `/api/videos/reclassify-all` | `POST` | Quét lại nhãn bằng Gemini Vision theo cơ chế **1 đại diện / 1 Series** (4 series / batch) cho toàn bộ kho video chưa khóa tay (`is_manual_tag = false`) của các kênh đang bật. |
| `/api/videos/update-genre` | `POST` | Đổi nhanh nhãn `Phim AI` ↔ `HH2D` 1 chạm, tự động **lan truyền đồng loạt** `detected_genre` và khóa `is_manual_tag = true` cho toàn bộ các tập cùng `(channel_id, seriesKey)`. |
| `/api/videos/summarize` | `POST` | Endpoint tương thích ngược tóm tắt 3 ý chính không spoil và cache vào `ai_summary`. |
| `/api/ai/summary` | `POST` | **AI Cinema Insight (`maxDuration = 30`):** Kết hợp song song 3 nguồn (Metadata + YouTube Transcript rút gọn Đầu-Giữa-Cuối <= 3.500 ký tự kèm `[MM:SS]` + 25 bình luận YouTube nhiều like nhất từ `commentThreads`), gọi `callGeminiWithFallback` (`gemini-2.5-flash` -> `gemini-3.5-flash-lite` -> `gemini-3.8-flash` trên `v1beta`, timeout 4.5s/model, tự động nghỉ `1200ms` và retry `gemini-2.5-flash` nếu cả chuỗi gặp `503`/`429`) chấm điểm thang 100, tự động nâng hạng `hot_badge = 'Đáng xem'` nếu đạt `>= 80/100` (trừ video đã đạt `Phim Hot`) và cache 7 ngày trong `videos.insight_data`. |
| `/api/ai/chat` | `POST` | **AI Cinema Assistant (`maxDuration = 30`):** Hội thoại nhiều lượt theo ngữ cảnh tập phim dựa trên `storyContext` + dữ liệu phân tích + lịch sử tin nhắn, dùng chung `callGeminiWithFallback` (Multi-Model Fallback + Retry `1200ms` khi `503` High Demand + thông báo lỗi tiếng Việt thân thiện qua `formatFriendlyGeminiError`). |
| `/api/watch-progress` | `POST` | Lưu tiến độ xem thời gian thực (`progress_seconds`, `is_completed`) vào `watch_progress`. |
| `/api/youtube/explore` | `GET` | Đề xuất video từ kênh lạ hợp gu hỗ trợ phân trang vô hạn (`?page=1&refresh=false&pageTokens=...&excludeIds=...`): Trang 1 cache 6 tiếng, Trang ≥ 2 dùng `nextPageToken` hoặc mở rộng từ khóa qua Gemini AI, lọc bỏ Shorts (`<= 65s`) và trả về `nextPage`, `hasMore`, `pageTokens`. |
| `/api/youtube/subscribe` | `POST` | Hỗ trợ truyền `channelId` (`UC...`), `@handle` (vd: `@MuseVietNam`, `@AniOneVietnam`, `@POPSAnime`) hoặc URL kênh YouTube; tự động phân giải Channel ID thật qua YouTube Data API v3 (`channels.list?forHandle` / `search.list`), đăng ký kênh và chạy `syncAllChannelVideos` kéo 100% video thật vào AniSub. |
| `/api/cinema/discover` | `GET`/`POST` | **Unlimited Incremental Discovery & Kiểm duyệt Phim Chiếu Rạp:** Quét tích lũy không giới hạn trên YouTube theo 5 từ khóa bao quát cả Anime/Hoạt hình lẫn Phim Người Đóng (`search.list` + `videos.list?part=snippet,contentDetails,statistics`, lưu `nextPageToken`, luân phiên `order`: `relevance` → `date` → `viewCount`, thu thập `view_count`, `like_count`, `comment_count`, chấm `hot_badge`/`hot_score`, mỗi đợt xử lý batch 15–18 ứng viên mới, thời lượng 65–165 phút), áp dụng **Bộ luật Chặn Kinh Dị 2 Lớp (Scoped Anti-Horror Policy chỉ dành riêng cho Phim Chiếu Rạp)** + xác minh phát hành rạp thực tế & phân loại `cinema_format` (`Anime / Hoạt hình` | `Phim Người Đóng`) + `cinema_genres` qua Gemini Google Search Grounding. Kích hoạt tự động qua Background Auto-Sync (12h), Vercel Cron Job (`0 2 * * *`), nút "Cập nhật tập mới" và Infinite Scroll / "Tải thêm phim chiếu rạp". |
| `/api/access-requests` | `GET`/`POST` | Kiểm tra hoặc gửi đơn xin cấp quyền truy cập cho email ngoài Whitelist. |
| `/api/admin/requests` | `GET`/`POST`/`PATCH` | Phê duyệt hoặc từ chối đơn xin truy cập (chỉ dành cho `ADMIN_EMAIL`). |
| `/api/admin/clean-cinema-tags` | `POST` | Quét và gỡ bỏ ngay lập tức các nhãn/cờ `Chiếu Rạp` bị gắn nhầm khỏi toàn bộ video `Phim AI`, video ghép nhiều giờ và video tổng hợp `HH2D` trong Supabase, trả lại đúng danh mục gốc. |
| `/api/whitelist` | `GET`/`POST`/`PATCH`/`DELETE` | Quản lý danh sách email được cấp quyền trong `allowed_emails`. |

## 3. Cấu hình Progressive Web App (PWA Standalone App)
- **Web App Manifest (`src/app/manifest.ts` → `/manifest.webmanifest`):** Khai báo `display: 'standalone'`, `start_url: '/'`, bảng màu thương hiệu `midnight-void` (`background_color: '#06070A'`, `theme_color: '#E11D48'`) và bộ icon `192x192` / `512x512` (`any` & `maskable` trong `public/icons/`).
- **Service Worker (`public/sw.js` + `src/components/providers/PwaRegister.tsx`):** Vòng đời `install` / `activate` gọn nhẹ, cơ chế `fetch` pass-through an toàn (không cache cứng `/api/*` hay `/auth/*` để dữ liệu phim, tiến độ xem và AI Insight luôn realtime), cấu hình header `Cache-Control: no-cache, no-store, must-revalidate` trong `next.config.ts` và bypass xác thực trong `src/proxy.ts` để trình duyệt luôn nhận diện cài đặt hợp lệ.
