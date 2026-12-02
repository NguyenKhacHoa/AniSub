# 🎬 AniSub — Rạp Chiếu Phim Cá Nhân Hóa Từ Kênh YouTube Của Bạn

> **AniSub** là nền tảng rạp chiếu phim cá nhân hóa giúp bạn chọn lọc riêng các kênh **Phim AI** và **Hoạt Hình 2D (HH2D)** yêu thích từ tài khoản YouTube, tự động gom tập thành từng bộ phim (**Series Playlist**), phân loại thị giác bằng **Gemini Vision**, lưu tiến độ xem thực theo tài khoản và săn thêm kênh mới hợp gu — hoàn toàn không còn quảng cáo rác hay video gợi ý lan man của YouTube.

---

## Mục Lục

- [Phần I: Hướng Dẫn Sử Dụng Dành Cho Người Xem (Bạn Bè)](#phần-i-hướng-dẫn-sử-dụng-dành-cho-người-xem-bạn-bè)
  - [1. AniSub khác gì so với xem trực tiếp trên YouTube?](#1-anisub-khác-gì-so-với-xem-trực-tiếp-trên-youtube)
  - [2. Đăng nhập Google & Xin cấp quyền truy cập (Whitelist)](#2-đăng-nhập-google--xin-cấp-quyền-truy-cập-whitelist)
  - [3. Thiết lập Kho Kênh & Phân loại Phim AI / HH2D](#3-thiết-lập-kho-kênh--phân-loại-phim-ai--hh2d)
  - [4. Cày phim chuẩn rạp chiếu trên Unified Cinema Workspace](#4-cày-phim-chuẩn-rạp-chiếu-trên-unified-cinema-workspace)
  - [5. Khám Phá YouTube — Săn kênh mới đúng gu cá nhân](#5-khám-phá-youtube--săn-kênh-mới-đúng-gu-cá-nhân)
  - [6. Bảng Phím Tắt Nhanh](#6-bảng-phím-tắt-nhanh)
- [Phần II: Hướng Dẫn Cài Đặt, Cấu Hình & Deploy Từ A → Z (Admin / Dev)](#phần-ii-hướng-dẫn-cài-đặt-cấu-hình--deploy-từ-a--z-admin--dev)
  - [1. Kiến trúc hệ thống & Tech Stack](#1-kiến-trúc-hệ-thống--tech-stack)
  - [2. Tạo dự án Google Cloud Console (YouTube Data API v3 & OAuth)](#2-tạo-dự-án-google-cloud-console-youtube-data-api-v3--oauth)
  - [3. Lấy Gemini API Key từ Google AI Studio](#3-lấy-gemini-api-key-từ-google-ai-studio)
  - [4. Thiết lập Supabase (Auth, Redirect URLs & SQL Schema + RLS)](#4-thiết-lập-supabase-auth-redirect-urls--sql-schema--rls)
  - [5. Cấu hình biến môi trường (`.env.local`) & Chạy Local](#5-cấu-hình-biến-môi-trường-envlocal--chạy-local)
  - [6. Deploy lên Vercel & Cập nhật Domain Redirect URI](#6-deploy-lên-vercel--cập-nhật-domain-redirect-uri)
  - [7. Hướng dẫn Quản trị viên duyệt thành viên tại `/admin`](#7-hướng-dẫn-quản-trị-viên-duyệt-thành-viên-tại-admin)

---

# Phần I: Hướng Dẫn Sử Dụng Dành Cho Người Xem (Bạn Bè)

## 1. AniSub khác gì so với xem trực tiếp trên YouTube?

| Trải nghiệm | YouTube mặc định | AniSub |
| :--- | :--- | :--- |
| **Bội thực kênh đăng ký** | Hàng trăm kênh đủ thể loại trộn lẫn | Chỉ hiển thị đúng các kênh **Phim AI / HH2D** bạn chọn bật |
| **Tìm tập cũ / Xem theo bộ** | Phải cuộn tìm từng tập rời rạc | Tự động gom thành **Thẻ Bộ Phim (Series Playlist)**, đảo chiều **Mới nhất ↔ Từ Tập 1** |
| **Bỏ qua YouTube Shorts** | Shorts chen ngang bảng tin | Tự động lọc bỏ 100% YouTube Shorts |
| **Phân biệt Phim AI & HH2D** | Không phân loại | **Gemini Vision** soi ảnh bìa phân tách rõ `Phim AI` và `HH2D`, đổi 1 chạm lan truyền cả bộ |
| **Trải nghiệm cày phim** | Đề xuất lan man, quên tốc độ khi đổi tập | **Khóa tốc độ phát**, **Tua bỏ Intro (`S`)**, **Mini-Player nổi**, **Tóm tắt AI không spoil**, tự động chuyển tập |

## 2. Chế độ Chia sẻ Rạp Chiếu Chung (Admin vs. Bạn bè / Khách) & Đăng nhập Google

AniSub hỗ trợ chia sẻ link trực tiếp cho bạn bè cùng xem trọn vẹn kho phim YouTube & **Kho Phim FB** do Admin tuyển chọn:

1. **Chia sẻ nhanh 1 chạm:** Bấm nút **`🔗 Chia sẻ web`** ở góc dưới thanh điều hướng bên trái (cạnh nút Đổi Theme) để copy link web kèm lời mời gửi ngay cho bạn bè.
2. **Phân quyền rõ ràng (`ADMIN_EMAIL`):**
   - **Admin (Chủ sở hữu):** Có đầy đủ quyền quản trị kho phim (`+ Nhập Link FB`, `Quản lý Bộ & Tập`, `Kho Kênh`, `Đồng bộ`, `Quản trị Admin`).
   - **Bạn bè (Viewer đăng nhập Google) & Khách (Guest chưa đăng nhập):** Được xem toàn bộ **Shared Catalog** (cả YouTube lẫn Kho Phim FB), tìm kiếm, lọc thể loại, dùng Hàng đợi phát, Theo dõi bộ, Xem sau và lưu tiến độ xem cá nhân (tách riêng theo `user_id` nếu đăng nhập Google, hoặc lưu mượt trong `localStorage` ở chế độ Khách). Toàn bộ nút chỉnh sửa/nhập/xóa kho phim bị ẩn trên giao diện và chặn **403 Forbidden** ở tầng Backend API.

## 3. Thiết lập Kho Kênh, Quản Lý Thể Loại Tùy Chỉnh (Multi-User) & Phân Loại Gemini AI

1. Bấm biểu tượng **Kho Kênh** trên thanh điều hướng bên trái (hoặc thanh dưới cùng trên điện thoại).
2. **Tạo & quản lý bộ thể loại riêng (`+ Quản lý thể loại`) & Cô lập dữ liệu Multi-User:**
   - Mỗi tài khoản Whitelist có kho kênh (`user_channels`) và bộ thể loại (`user_categories`) hoàn toàn độc lập: tab **`Đã đăng ký`** chỉ hiển thị video thuộc các kênh do chính user đó bật theo dõi (tuyệt đối không trộn kho Phim Chiếu Rạp toàn cục khi Kho Kênh = 0), và nhãn hiển thị được ánh xạ trực tiếp từ `assigned_categories` của user đó (không fallback về `HH2D` hay `Phim AI` từ bảng `videos` dùng chung).
   - User mới đăng nhập lần đầu bắt đầu sạch sẽ (0 thể loại, không bị tự nhồi `Phim AI`/`HH2D`): ngay trong Kho Kênh có khung gọn để tự gõ tạo thể loại mới hoặc bấm chọn nhanh chip gợi ý (`Anime`, `Gaming`, `Vlog`, `Âm nhạc`, `Review Phim`, `Học tập`).
3. **Thêm nhanh Kênh Anime Bản Quyền Miễn Phí (Nhiều Movie Chiếu Rạp):**
   - Ngay đầu cột trái có mục gợi ý 3 kênh Anime bản quyền chính hãng tại Việt Nam: **Muse Việt Nam** (`@MuseVietNam`), **Ani-One Vietnam** (`@AniOneVietnam`) và **POPS Anime** (`@POPSAnime`), cùng ô nhập `@handle` / URL kênh bất kỳ.
   - Bấm **"Thêm nhanh"** 1 chạm để tự động phân giải kênh thật và đồng bộ toàn bộ video từ YouTube API vào AniSub.
4. Hoặc bấm **"Đồng bộ kênh từ YouTube"** để kéo toàn bộ danh sách kênh bạn đang theo dõi trên YouTube về AniSub, rồi gạt công tắc bật những kênh bạn muốn đưa vào rạp chiếu.
5. Ở cột phải (**Kênh đang kích hoạt**), gắn nhãn thể loại động cho từng kênh từ danh sách thể loại của riêng bạn:
   - **Chọn 0 nhãn:** Video của kênh mang nhãn mặc định `Chung`.
   - **Chọn 1 nhãn:** Gán trực tiếp 100% video của kênh vào nhãn đó (**0 tốn token AI**).
   - **Chọn từ 2 nhãn trở lên:** Gemini Vision tự động phân tích ảnh bìa & tiêu đề theo từng bộ phim (1 đại diện / 1 Series) để phân loại chuẩn xác vào đúng 1 trong các nhãn bạn đã chọn. Thanh lọc ngoài `CommandHub` và `FloatingRail` tự động hiển thị đúng các nhãn của bạn.

## 4. Cày phim chuẩn rạp chiếu trên Unified Cinema Workspace

- **Giao diện tối giản không lặp lại (`FloatingRail` & `CommandHub`):**
  - Cột trái `FloatingRail` chỉ giữ đúng 2 nhóm điều hướng cốt lõi: **Nhóm 1** (`Đã đăng ký`, `Khám phá`, `Phim Chiếu Rạp`) và **Nhóm 2** (`Đang cày dở`, `Xem sau`, `Kho Kênh`).
  - Thanh trên cùng `CommandHub` gọn nhẹ với ô tìm kiếm rộng (`Ctrl + K`), cụm thao tác nhanh (`Kho Kênh`, `Hàng đợi`, `Sync`), và **1 thanh công cụ lọc duy nhất**: thể loại động (`user_categories`) + **`🔥 Phim Hot`** bên trái, cùng 2 Dropdown **`Sắp xếp ▾`** và **`Bộ lọc ▾`** (`Phim Bộ / Phim Full`, `Chỉ hiện phim chưa xem`, `Hiện Trailer`) bên phải.
  - Thẻ phim (`SeriesCard` / `MovieCard`) sạch sẽ: chỉ hiển thị badge cần thiết (`Tập 1–N`, `🔥 Hot`), gộp thông tin phụ thành 1 dòng gọn (`Kênh • Thể loại • Lượt xem • Thời gian đăng`), ẩn các nút `+ Hàng đợi` / `Xem sau` cho tới khi hover.
  - **Kho Kênh Đăng Ký (`ChannelVaultDrawer`) 3 Tab thống nhất:** Header 1 hàng ngang duy nhất, thanh thể loại 1 dòng mảnh kèm Popover `+ Thêm thể loại`, 1 ô tìm kiếm/dán `@handle`/URL thống nhất, và 1 danh sách rộng rãi chia 3 tab (`Tất cả kênh` | `Đang kích hoạt` | `Gợi ý kênh`) hỗ trợ bật kênh & chọn thể loại ngay tại chỗ.
- **Bộ lọc nhanh, Sắp xếp thông minh & Nhãn độ hot tự động (`🔥 Phim Hot` / `⭐ Đáng xem`):** Lọc theo **`Phim AI` / `HH2D`** (khi ở `Đã đăng ký`) hoặc theo thể loại phim rạp an toàn (khi ở `Phim Chiếu Rạp`), hiển thị lượt xem & thời gian đăng trên mọi thẻ phim (`45,2N lượt xem • 1 giờ trước`), tự động chấm độ hot theo vận tốc view + tương tác + điểm AI (hỗ trợ nạp bù toàn bộ kho cũ qua `/api/videos/backfill` 250 video/lượt ngay khi bấm **"Cập nhật tập mới"**), lọc **`🔥 Phim Hot`** / sắp xếp **`Xem nhiều nhất`**, **`Mới nhất`**, **`Dài nhất`**, **`Tên A-Z`**, hoặc bật nút **`Chưa xem`** để ẩn toàn bộ phim đã xem xong ($\ge 90\%$).
- **Thanh "Xem Tiếp" (Continue Watching):** Nằm ngay đầu rạp chiếu (tối đa 6 phim gần nhất đang xem dở), hiển thị thời gian còn lại — bấm vào là tua thẳng đến đúng giây đang dở.
- **Kiến trúc Hiệu năng 60fps, 8-Way Parallel Queries, Lightweight Payload & 0ms Optimistic UI:** Two-Stage Fast Hydration (`< 200ms` First Paint với 90 video mới nhất, khởi chạy song song 8 truy vấn độc lập bằng `Promise.all()`, loại bỏ hoàn toàn cột nặng `description` / `ai_summary` / `insight_data` khi load danh sách ngoài sảnh giúp giảm >70% dung lượng JSON, nạp ngầm 100% kho 6.000+ phim qua `.range(from, from + 999)`), **0ms Optimistic UI** cho mọi thao tác xóa/lưu/bật-tắt kênh (cập nhật ngay lập tức trên màn hình, chạy API ngầm không gọi `router.refresh()`, chỉ rollback khi server báo lỗi), ảnh thumbnail `loading="lazy"` + `decoding="async"`, iframe Facebook lazy-mount kèm Skeleton Loading, **Render cuốn chiếu 30 thẻ/lô (`rootMargin: 800px`)** + `React.memo` + `content-visibility: auto`.
- **Lưu Xem Sau (Bookmark):** Bấm biểu tượng **Bookmark** trên góc thẻ phim hoặc trên trình phát để lưu vào mục **`Xem sau`** trên thanh điều hướng.
- **Trình phát `TheaterStage` 2 cột & AI Cinema Insight:**
  - **Bố cục 2 cột ngang hàng:** Cột trái giữ trình phát video cố định tầm nhìn; cột phải hiển thị **Bảng Phân Tích & Khung Chat AI** (hoặc **Danh Sách Tập Series Playlist**) với thanh cuộn độc lập.
  - **AI Cinema Insight & Trợ lý Hỏi Đáp:** Tự động đọc lời thoại/phụ đề thực tế bên trong video (`Transcript` kèm mốc `[MM:SS]` bấm để tua nhanh), quét 25 bình luận nhiều like nhất từ YouTube, chấm điểm thang **100** (kèm 4 chỉ số *Cốt truyện, Hình ảnh, Âm thanh, Nhịp độ*), tổng hợp *Điểm cộng / Điểm trừ cộng đồng*, và cho phép **Chat hỏi đáp trực tiếp với AI** theo ngữ cảnh tập phim (cache 7 ngày trên Supabase).
  - **Tua bỏ Intro 1 chạm & Tự động bỏ qua Intro/Outro theo bộ:** Các nút `+30s`, **`+60s (Bỏ Intro)`** (phím **`S`**), `+90s` kèm cài đặt **`Nhớ Intro/Outro`** theo từng bộ phim (tự động tua qua Intro đầu tập và chuyển tập trước Outro cuối tập).
  - **Tự động đọc Chapters & Cảnh đắt giá từ cộng đồng (`⚡ Timestamp Highlights`):** Tự trích xuất mục lục Chapters từ mô tả video và tối đa 8 bình luận gắn mốc giờ nhiều like nhất — bấm 1 chạm để nhảy thẳng tới đoạn cao trào.
  - **Hàng đợi phát tức thì (`+ Hàng đợi`) & Lịch công chiếu (`Upcoming Premieres`):** Thêm nhanh phim vào hàng đợi phát liên tục không cần mở, xem đếm ngược thời gian thực tới giờ công chiếu các tập sắp ra mắt.
  - **Kho Phim FB chuyên biệt, Bookmarklet Clipboard + Clean URL & Bộ Test Tự Động (`npm test`):** Không gian **`Kho Phim FB`** ngay trên thanh điều hướng bên trái (đồng bộ 100% `CommandHub`, `SeriesGrid`, `TheaterStage`). Chỉ cần dán link Facebook trần hoặc bấm Bookmarklet 1 dòng **`📥 Quét FB -> AniSub`** — khoanh vùng quét nghiêm ngặt (`[role="dialog"]` → 1 video hiện tại → `[role="main"]`), lọc tên kênh rác (`Đoạn chat`...), ghi `ANISUB_FB_IMPORT:...` vào Clipboard và mở tab AniSub siêu ngắn `/?fb_clipboard=1`. Backend quét theo lô 5 link kèm retry, sinh `video_id = fb_<fbVideoId>` duy nhất không mất phim khi F5, cắt `- Mùa X` & `tóm tắt:...`, chống gộp nhầm giữa các phim khác tên (đặt `"Video Facebook chưa phân loại"` nếu rỗng tên), kế thừa ảnh bìa giữa các tập cùng bộ, không gán thời lượng giả `15:00`, lưu & hiển thị trực tiếp thể loại (`Phim AI`, `HH2D`...) không rơi về `Chung`, hiện **Báo cáo chi tiết sau import** (link lỗi + thử lại, trùng nhãn, khuyết mùa), và được bảo vệ bởi 16 test case Vitest (`npm test` — `tests/facebook-cinema.test.ts`).
  - **Khóa tốc độ phát (`1x` – `2x`):** Chọn tốc độ ưa thích một lần, AniSub tự lưu và giữ nguyên tốc độ đó cho mọi tập kế tiếp khi **Auto-Next**.
  - **Floating Miniplayer (`360x202px`):** Bấm nút **Thu nhỏ**, chuyển sang tab `Khám phá`/`Phim Chiếu Rạp`, hoặc cuộn xuống tìm phim khác — khung video tự thu nhỏ nổi góc dưới bên phải và phát liên tục không tải lại, kèm đầy đủ nút **Phát/Tạm dừng, Tiếp theo, Phóng to, Đóng**.
  - **Điều khiển Media hệ thống:** Hỗ trợ phím Play/Pause/Next/Prev trên bàn phím và màn hình khóa điện thoại qua Web Media Session API.
- **Tự động đồng bộ 24/7 mỗi 3 tiếng (3-Hour Automated Sync Pipeline):** GitHub Actions (`.github/workflows/auto-sync.yml`, lịch `0 */3 * * *`) tự động gọi `/api/cron/auto-sync` (`force-dynamic`, xác thực `CRON_SECRET`, chạy bằng Supabase Service Role không phụ thuộc trình duyệt, báo lỗi HTTP 500 rõ ràng nếu có sự cố) để quét **50 tập mới nhất/kênh** (tự động kế thừa `youtube_playlist_id` cho tập mới của Phim Bộ), kéo **trang cuối YouTube Playlists (50 tập mới nhất)**, cập nhật lượt xem/`🔥 Phim Hot` và quét Phim Chiếu Rạp mỗi 3 tiếng/lần. Trang chủ và API workspace chạy chế độ `force-dynamic` + `Cache-Control: no-store` sắp xếp chuẩn `published_at DESC`.

## 5. Khám Phá YouTube — Săn kênh mới đúng gu cá nhân

1. Chuyển sang không gian **Khám phá YouTube** (biểu tượng La bàn).
2. AI tự học từ lịch sử xem trên AniSub + các video bạn từng bấm Like trên YouTube để đề xuất video từ **những kênh bạn chưa theo dõi** (đã lọc bỏ Shorts).
3. Cuộn xuống cuối trang để hệ thống tự động tải thêm vô hạn (hoặc bấm **"Khám phá thêm phim mới"**).
4. Bấm **"Làm mới gợi ý"** nếu muốn AI sinh bộ từ khóa săn kênh hoàn toàn mới.
5. Thấy kênh hay? Bấm **"+ Đăng ký kênh"** ngay trên thẻ phim để đăng ký thẳng lên YouTube và kéo toàn bộ video của kênh đó vào AniSub.

## 6. Bảng Phím Tắt Nhanh

| Phím tắt | Tác dụng |
| :--- | :--- |
| `Ctrl + K` / `⌘ + K` | Focus nhanh vào ô tìm kiếm phim / kênh |
| `S` | Tua nhanh `+60s` (Bỏ qua Intro) khi đang mở trình phát |
| `T` | Bật / tắt chế độ **Rạp rộng (Theater Wide Mode)** |
| `F` | Bật / tắt **Toàn màn hình (Full Screen)** |
| `Esc` | Đóng trình phát `TheaterStage` |
| Phím Media (`⏯`, `⏭`, `⏮`) | Phát/Dừng, chuyển tập kế tiếp/trước đó (Web Media Session) |

---

# Phần II: Hướng Dẫn Cài Đặt, Cấu Hình & Deploy Từ A → Z (Admin / Dev)

## 1. Kiến trúc hệ thống & Tech Stack

- **Framework:** Next.js 16 (App Router, React 19, TypeScript, Tailwind CSS v4)
- **Database & Auth:** Supabase (PostgreSQL, Row Level Security, Google OAuth)
- **AI Engine:** Google Gemini API (`@google/genai` trên `v1beta` — chuỗi fallback tự động `gemini-2.5-flash` → `gemini-3.5-flash-lite` → `gemini-3.8-flash` với timeout 4.5s/model)
- **Video & Metadata:** YouTube Data API v3 + YouTube IFrame Player API
- **UI & Components:** Radix/Base UI, Lucide Icons, Sonner Toast, 4 bộ Theme CSS Variables (`midnight-void`, `deep-abyss`, `velvet-espresso`, `crisp-daylight`)
- **PWA Standalone App:** Next.js App Router Manifest (`src/app/manifest.ts`), bộ icon PNG `192x192` & `512x512` (`public/icons/`), `src/app/icon.tsx`, `src/app/apple-icon.tsx` và Service Worker pass-through (`public/sw.js` + `PwaRegister.tsx`) cho phép cài đặt ứng dụng độc lập trên Windows/macOS/Android/iOS.

## 2. Tạo dự án Google Cloud Console (YouTube Data API v3 & OAuth)

1. Truy cập [Google Cloud Console](https://console.cloud.google.com/) → Tạo Project mới tên **`AniSub`**.
2. Vào **APIs & Services → Library**, tìm và bấm **Enable** cho **YouTube Data API v3**.
3. Tạo API Key phía server:
   - Vào **APIs & Services → Credentials → Create Credentials → API Key**.
   - Lưu lại làm biến `YOUTUBE_API_KEY`.
4. Cấu hình **OAuth Consent Screen**:
   - Chọn loại **External**, điền App name là `AniSub`, email hỗ trợ là email của bạn.
   - Ở bước **Scopes**, bấm **Add or Remove Scopes** và thêm 2 quyền:
     - `https://www.googleapis.com/auth/youtube.readonly`
     - `https://www.googleapis.com/auth/youtube.force-ssl`
   - **Nếu dùng nội bộ với bạn bè (< 100 người):** Giữ trạng thái ở chế độ **Testing** và vào mục **Test users** thêm từng email Google của bạn bè (không cần qua quy trình Google Verification).
   - **Nếu muốn mở rộng:** Chuyển sang **Publish App** và gửi xác minh OAuth.
5. Tạo **OAuth Client ID**:
   - Vào **Credentials → Create Credentials → OAuth client ID** → Chọn **Web application**.
   - Tại **Authorized redirect URIs**, điền Callback URL từ Supabase Auth:
     ```text
     https://<PROJECT_REF>.supabase.co/auth/v1/callback
     ```
   - Lưu lại **Client ID** và **Client Secret**.

## 3. Lấy Gemini API Key từ Google AI Studio

1. Truy cập [Google AI Studio](https://aistudio.google.com/apikey).
2. Bấm **Create API Key** → Chọn project vừa tạo (hoặc tạo mới).
3. Copy khóa API để điền vào biến `GEMINI_API_KEY`.

## 4. Thiết lập Supabase (Auth, Redirect URLs & SQL Schema + RLS)

### 4.1. Cấu hình Google Auth Provider & Redirect URLs
1. Tạo Project mới trên [Supabase](https://supabase.com/).
2. Vào **Authentication → Providers → Google**:
   - Bật **Enable Sign in with Google**.
   - Dán **Client ID** và **Client Secret** từ Google Cloud Console vào → Bấm **Save**.
3. Vào **Authentication → URL Configuration**:
   - **Site URL:** `http://localhost:3000` (khi deploy đổi thành `https://<your-domain>.vercel.app`).
   - **Redirect URLs:** Thêm cả 2 URL sau:
     ```text
     http://localhost:3000/auth/callback
     https://<your-domain>.vercel.app/auth/callback
     ```

### 4.2. Chạy SQL khởi tạo toàn bộ Database & RLS
Vào **Supabase → SQL Editor → New query**, dán và chạy toàn bộ đoạn SQL sau:

```sql
-- 1. Bảng Whitelist Email được phép truy cập hệ thống
CREATE TABLE IF NOT EXISTS public.allowed_emails (
  email TEXT PRIMARY KEY,
  note TEXT,
  is_active BOOLEAN DEFAULT TRUE,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

ALTER TABLE public.allowed_emails ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Allow authenticated users to check their own email"
  ON public.allowed_emails FOR SELECT
  TO authenticated
  USING (email = auth.jwt() ->> 'email');

-- 2. Bảng Profiles người dùng (Mở rộng từ auth.users)
CREATE TABLE IF NOT EXISTS public.profiles (
  id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  email TEXT NOT NULL,
  full_name TEXT,
  avatar_url TEXT,
  last_synced_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Users can view and update own profile"
  ON public.profiles FOR ALL
  TO authenticated
  USING (auth.uid() = id);

CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS TRIGGER AS $$
BEGIN
  INSERT INTO public.profiles (id, email, full_name, avatar_url)
  VALUES (
    NEW.id,
    NEW.email,
    NEW.raw_user_meta_data->>'full_name',
    NEW.raw_user_meta_data->>'avatar_url'
  )
  ON CONFLICT (id) DO NOTHING;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER;

DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;
CREATE TRIGGER on_auth_user_created
  AFTER INSERT ON auth.users
  FOR EACH ROW EXECUTE FUNCTION public.handle_new_user();

-- 3. Bảng Danh sách Kênh YouTube (Dùng chung toàn hệ thống)
CREATE TABLE IF NOT EXISTS public.channels (
  channel_id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  thumbnail_url TEXT,
  custom_url TEXT,
  websub_status TEXT DEFAULT 'pending',
  websub_expires_at TIMESTAMPTZ,
  next_page_token TEXT,
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

ALTER TABLE public.channels ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Authenticated users can read channels"
  ON public.channels FOR SELECT
  TO authenticated
  USING (TRUE);

-- 4. Bảng Kênh yêu thích của từng User (Đa nhãn Phim AI / HH2D)
CREATE TABLE IF NOT EXISTS public.user_channels (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  channel_id TEXT NOT NULL REFERENCES public.channels(channel_id) ON DELETE CASCADE,
  is_selected BOOLEAN DEFAULT FALSE,
  genre_tag TEXT DEFAULT 'HH2D',
  genre_tags TEXT[] DEFAULT ARRAY['HH2D']::TEXT[],
  created_at TIMESTAMPTZ DEFAULT NOW(),
  UNIQUE(user_id, channel_id)
);

ALTER TABLE public.user_channels ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Users manage own channel selections"
  ON public.user_channels FOR ALL
  TO authenticated
  USING (auth.uid() = user_id);

-- 5. Bảng Videos (Dùng chung toàn hệ thống)
CREATE TABLE IF NOT EXISTS public.videos (
  video_id TEXT PRIMARY KEY,
  channel_id TEXT NOT NULL REFERENCES public.channels(channel_id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  description TEXT,
  thumbnail_url TEXT,
  published_at TIMESTAMPTZ NOT NULL,
  duration_seconds INTEGER DEFAULT 0,
  is_short BOOLEAN DEFAULT FALSE,
  video_type TEXT DEFAULT 'episode',
  detected_genre TEXT,
  series_name TEXT,
  episode_number INTEGER,
  ai_summary TEXT,
  is_manual_tag BOOLEAN DEFAULT FALSE,
  youtube_playlist_id TEXT,
  playlist_position INTEGER,
  view_count BIGINT DEFAULT 0,
  like_count BIGINT DEFAULT 0,
  comment_count BIGINT DEFAULT 0,
  hot_badge TEXT,
  hot_score NUMERIC DEFAULT 0,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_videos_channel_published ON public.videos(channel_id, published_at DESC);
CREATE INDEX IF NOT EXISTS idx_videos_type ON public.videos(video_type, is_short);
CREATE INDEX IF NOT EXISTS idx_videos_playlist ON public.videos(channel_id, youtube_playlist_id, playlist_position);
CREATE INDEX IF NOT EXISTS idx_videos_view_count ON public.videos(view_count DESC);
CREATE INDEX IF NOT EXISTS idx_videos_hot_score ON public.videos(hot_badge, hot_score DESC);

ALTER TABLE public.videos ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Authenticated users can read videos"
  ON public.videos FOR SELECT
  TO authenticated
  USING (TRUE);

-- 6. Bảng Tiến độ xem phim của từng User
CREATE TABLE IF NOT EXISTS public.watch_progress (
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

-- 7. Bảng Đơn xin cấp quyền truy cập (Access Requests)
CREATE TABLE IF NOT EXISTS public.access_requests (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email TEXT NOT NULL UNIQUE,
  full_name TEXT,
  avatar_url TEXT,
  message TEXT,
  status TEXT NOT NULL DEFAULT 'pending',
  reviewed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_access_requests_status ON public.access_requests(status, created_at DESC);

ALTER TABLE public.access_requests ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Users can view own access request"
  ON public.access_requests FOR SELECT
  TO authenticated
  USING (email = auth.jwt() ->> 'email');

-- 8. Bảng Cache đề xuất Khám Phá Cá Nhân Hóa (6 tiếng / user)
CREATE TABLE IF NOT EXISTS public.explore_cache (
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

-- 9. Bảng Trạng thái Theo Dõi / Ẩn Bộ Phim (Series Status)
CREATE TABLE IF NOT EXISTS public.user_series_status (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  channel_id TEXT NOT NULL REFERENCES public.channels(channel_id) ON DELETE CASCADE,
  series_key TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('following', 'completed', 'hidden')),
  updated_at TIMESTAMPTZ DEFAULT NOW(),
  created_at TIMESTAMPTZ DEFAULT NOW(),
  UNIQUE(user_id, series_key)
);

CREATE INDEX IF NOT EXISTS idx_user_series_status_user ON public.user_series_status(user_id, status);

ALTER TABLE public.user_series_status ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Users manage own series status"
  ON public.user_series_status FOR ALL
  TO authenticated
  USING (auth.uid() = user_id);

-- 10. Bảng Danh sách Lưu Xem Sau (Watch Later / Bookmarks)
CREATE TABLE IF NOT EXISTS public.user_watch_later (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  video_id TEXT NOT NULL REFERENCES public.videos(video_id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  UNIQUE(user_id, video_id)
);

CREATE INDEX IF NOT EXISTS idx_user_watch_later_user ON public.user_watch_later(user_id, created_at DESC);

ALTER TABLE public.user_watch_later ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Users manage own watch later"
  ON public.user_watch_later FOR ALL
  TO authenticated
  USING (auth.uid() = user_id);

-- 11. Thêm email Admin đầu tiên vào Whitelist (thay bằng email của bạn)
INSERT INTO public.allowed_emails (email, note, is_active)
VALUES ('email_admin_cua_ban@gmail.com', 'Admin', TRUE)
ON CONFLICT (email) DO NOTHING;
```

## 5. Cấu hình biến môi trường (`.env.local`) & Chạy Local

Tạo file `.env.local` ở thư mục gốc dự án với các biến sau:

| Biến môi trường | Bắt buộc | Mô tả |
| :--- | :---: | :--- |
| `NEXT_PUBLIC_SUPABASE_URL` | Có | URL dự án Supabase (Settings → API → Project URL) |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | Có | Public Anon Key của Supabase |
| `SUPABASE_SERVICE_ROLE_KEY` | Có | Service Role Key (chỉ dùng phía server, **không** để lộ ra client) |
| `YOUTUBE_API_KEY` | Có | API Key của YouTube Data API v3 từ Google Cloud Console |
| `GEMINI_API_KEY` | Có | API Key từ Google AI Studio dùng cho Gemini Vision & Tóm tắt AI |
| `ADMIN_EMAIL` | Có | Email quản trị viên được phép truy cập `/admin` (vd: `ban@gmail.com`) |
| `NEXT_PUBLIC_SITE_URL` | Khuyến nghị | URL chính thức của ứng dụng (vd: `http://localhost:3000` hoặc `https://anisub.vercel.app`) |
| `WEBSUB_HUB_SECRET` | Tùy chọn | Chuỗi bí mật HMAC để xác thực chữ ký từ YouTube WebSub |

Cài đặt dependencies và khởi chạy môi trường phát triển:

```bash
npm install
npm run dev
```

Truy cập `http://localhost:3000`.

## 6. Deploy lên Vercel & Cập nhật Domain Redirect URI

1. Đẩy mã nguồn lên GitHub Repository (đảm bảo `.env.local` đã nằm trong `.gitignore`).
2. Đăng nhập [Vercel](https://vercel.com/) → **Add New Project** → Import repository `AniSub`.
3. Tại mục **Environment Variables**, khai báo đầy đủ tất cả các biến môi trường như bảng trên (cập nhật `NEXT_PUBLIC_SITE_URL` thành domain Vercel, vd: `https://anisub.vercel.app`).
4. Bấm **Deploy** và chờ build hoàn tất.
5. **Bước quan trọng sau khi có domain Vercel:**
   - Vào **Supabase → Authentication → URL Configuration**:
     - Cập nhật **Site URL** thành `https://<your-domain>.vercel.app`.
     - Thêm `https://<your-domain>.vercel.app/auth/callback` vào **Redirect URLs**.
   - Nếu Google OAuth đang ở chế độ **Testing**, nhớ thêm email bạn bè vào **Google Cloud Console → OAuth consent screen → Test users**.

## 7. Hướng dẫn Quản trị viên duyệt thành viên tại `/admin`

- Khi đăng nhập bằng tài khoản khớp `ADMIN_EMAIL`, trên thanh **Floating Rail** bên trái sẽ hiện biểu tượng **Khiên Quản Trị (Admin)** kèm badge đỏ đếm số đơn đang chờ duyệt.
- Truy cập `/admin` để:
  1. **Duyệt đơn xin cấp quyền (`Pending Requests`):** Xem tên, email, lời nhắn của bạn bè → bấm **Phê duyệt** (tự động thêm vào `allowed_emails` với `is_active = true`) hoặc **Từ chối**.
  2. **Quản lý Whitelist (`allowed_emails`):** Chủ động thêm sẵn email bạn bè hoặc bật/tắt quyền truy cập tức thì bằng công tắc `Switch`.
