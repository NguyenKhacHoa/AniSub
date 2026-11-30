# DESIGN.md — AniSub (Unified Cinema Workspace)

## 1. Kiến trúc tổng thể (`100dvh`, Zero Mock Data)
- **Unified Cinema Workspace (`src/app/page.tsx`):** Hợp nhất toàn bộ trải nghiệm trên 1 màn hình `100dvh` (`FloatingRail` + Vùng A biến hình `CommandHub`/`TheaterStage` + Vùng B lưới phim sạch + `ChannelVaultDrawer`), không chuyển trang rườm rà và không chứa dữ liệu giả hay ảnh demo.

## 2. Hệ thống 4 Bộ Theme CSS Variables (`src/app/globals.css` & `ThemeProvider.tsx`)
- `midnight-void` *(Mặc định)*: Đen sâu (`#06070A`) + Đỏ điện ảnh (`#E11D48`)
- `deep-abyss`: Xanh thẫm đại dương (`#040B14`) + Xanh ngọc sáng (`#22D3EE`)
- `velvet-espresso`: Than ấm (`#110D0B`) + Vàng hổ phách (`#F59E0B`)
- `pure-light`: Sáng tối giản (`#F4F4F6`) + Xanh ngọc đậm (`#0F766E`)

## 3. Thành phần cốt lõi (`src/components/workspace/`)
- `FloatingRail.tsx`: Thanh điều hướng nổi 64px bên trái (mở rộng được trên Desktop, Bottom Bar trên Mobile) chỉ giữ đúng **2 nhóm điều hướng cốt lõi**: Nhóm 1 (`Đã đăng ký`, `Khám phá`, `Phim Chiếu Rạp`) và Nhóm 2 (`Đang cày dở`, `Xem sau`, `Kho Kênh`), không lặp lại danh sách thể loại ở cột trái.
- `CommandHub.tsx`: Header tối giản không lặp lại 3 tab chuyển không gian — gồm **ô tìm kiếm trung tâm (`Ctrl + K`)** + cụm thao tác nhanh góc phải (`Kho Kênh`, `Hàng đợi`, `Sync`), và **1 thanh công cụ lọc duy nhất** (ẩn khi user mới có `Kho Kênh = 0`): bên trái là thể loại động (`user_categories`) + nút **`🔥 Phim Hot`**, bên phải là 2 Dropdown gọn gàng (**`Sắp xếp ▾`** & **`Bộ lọc ▾`**).
- `SeriesGrid.tsx` & `StructuredCinemaRows.tsx`: Thẻ phim tối giản — chỉ gắn badge thực sự cần thiết trên poster (`Tập 1–N`, `🔥 Hot`), không lặp nhãn `CHIẾU RẠP` trên mọi ảnh bìa; gộp thông tin phụ thành **1 dòng gọn** (`Kênh • Thể loại • Lượt xem • Thời gian đăng`); ẩn nút `+ Hàng đợi` / `Xem sau` cho tới khi hover; kèm Empty State 2 bước rõ ràng cho user mới.
- `TheaterStage.tsx`: Trình phát YouTube IFrame `16:9` 2 cột kèm `AiCinemaInsightPanel`, `TheaterQueuePanel`, Chapters, Intro/Outro Skip và Floating Miniplayer.
- `ChannelVaultDrawer.tsx`: Ngăn kéo trượt ngang gọn gàng với **Header 1 hàng ngang duy nhất** (`Kho Kênh Đăng Ký`, `Sync mỗi 3h`, `Đồng bộ toàn bộ kho phim`, `Đồng bộ từ YouTube`, `X`), **thanh thể loại 1 dòng mảnh** + Popover `+ Thêm thể loại`, **1 ô tìm kiếm / dán `@handle` / URL thống nhất**, và **1 danh sách rộng rãi có 3 tab** (`Tất cả kênh` | `Đang kích hoạt` | `Gợi ý kênh`) hỗ trợ bật kênh & tick chọn thể loại tại chỗ.
