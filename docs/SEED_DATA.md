# Dữ liệu mẫu (seed data) cho tin đăng cho thuê trọ

## Vì sao dùng dữ liệu sinh tự động, không cào web

Các trang rao vặt (Chợ Tốt / Nhà Tốt, Batdongsan, Phongtro123, Muaban...) **không** được dùng
để cào dữ liệu vào dự án này:

| Vấn đề | Chi tiết |
|---|---|
| **Điều khoản sử dụng** | Các site này cấm thu thập dữ liệu tự động trong ToS. |
| **Chặn kỹ thuật** | `nhatot.com` và `gateway.chotot.com` nằm sau Cloudflare, trả về lỗi TLS khi gọi trực tiếp. Vượt qua là né cơ chế kiểm soát truy cập — không làm. |
| **Bản quyền** | Nội dung tin đăng do từng người bán viết, sao chép hàng loạt là vi phạm. |
| **Chất lượng** | Dữ liệu thật thường thiếu trường (không có diện tích, không có toạ độ), trùng lặp nhiều, không đúng schema. |

Dữ liệu sinh tự động giải quyết tất cả: hợp pháp, tái lập được, đúng schema, và **đa dạng hơn**
dữ liệu thật (nhiều "giọng" tin đăng để test tìm kiếm/embedding).

Nếu sau này bạn có nguồn dữ liệu hợp pháp (dataset có giấy phép, hoặc tự thu thập thủ công),
dùng luôn script import ở dưới — nó đọc CSV theo schema cố định.

---

## Sinh dữ liệu

```powershell
cd c:\Users\TDG\project2
$env:PYTHONIOENCODING="utf-8"

# 150 tin (mặc định), ghi đè file cũ
python tools/generate_rental_listings_csv.py

# 500 tin, seed khác, file riêng
python tools/generate_rental_listings_csv.py --count 500 --seed 2027 `
    --out data/rental_listings_hanoi_500.csv
```

Script đọc `DATABASE_URL` từ `backend/.env` để lấy **toàn bộ 126 phường/xã** trong bảng `Wards`
và toạ độ centroid của từng phường (từ các `Addresses` đã có). Phường chưa có địa chỉ nào thì
dùng toạ độ dự phòng theo nhóm quận (`DISTRICT_FALLBACK_COORDS`).

### Đặc điểm dữ liệu sinh

| Thuộc tính | Giá trị |
|---|---|
| Số phường phủ | 117–126 tuỳ seed (toàn bộ danh sách có sẵn) |
| Phân bố khu vực | nội thành ~55%, cận nội thành ~10%, ngoại thành ~35% |
| Loại phòng | 11 loại (khép kín, gác xép, căn hộ mini, studio, ở ghép, nguyên căn, ...) |
| Độ dài mô tả | 850–1100 ký tự, 5 đoạn |
| Giá | 1.2tr – 10tr, chia bucket hợp lý theo khu vực |
| Ảnh | 2–5 ảnh `picsum.photos` (URL công khai, hiển thị được ngay) |
| Chủ trọ | `vuanh0038@gmail.com` (user 5) và `user2` (user 10) |

### 6 "giọng" tin đăng

Tỉ lệ được cấu hình trong `VOICES`:

| Giọng | Tỉ lệ | Ví dụ tiêu đề |
|---|---|---|
| `owner` (chính chủ) | 34% | `Cho thuê Phòng trọ khép kín 22m² tại Bạch Mai, gần chợ Mơ, giá 3tr` |
| `agent` (môi giới) | 22% | `[Còn phòng] Phòng trọ sinh viên 18m² Nghĩa Đô, chỉ 2tr` |
| `abbrev` (viết tắt) | 16% | `P trọ 39m2 full NT gần siêu thị, 5tr` |
| `no_diacritic` (không dấu) | 12% | `Nha tro nguyen can gia re 6tr/thang gan cong vien` |
| `upper` (viết hoa) | 9% | `PHÒNG TRỌ 18M2 HỒNG HÀ - FULL NỘI THẤT - 4 TRIỆU` |
| `emoji` | 7% | `🔑 Phòng trọ có ban công 29m² Đại La - 4tr, ở ngay 🏡` |

Sự đa dạng này rất có giá trị khi test: embedding model và bộ lọc phải xử lý được cả
văn bản có dấu, không dấu, viết tắt và emoji.

### Từ khoá có sẵn để test tìm kiếm

Các khái niệm **không có cột trong DB** được cài vào nội dung để test nhánh `unmatched_terms`:

`gác xép`, `nuôi mèo`, `chung chủ`/`không chung chủ`, `giờ giấc tự do`, `gần chợ`,
`gần trường`, `nội thất`, `ban công`, `wifi`, `điều hoà`, `chỗ để xe`

`has_balcony` được đảm bảo khớp với nội dung: phòng không có ban công thì không nhắc
"ban công" trong mô tả, và loại phòng "Phòng trọ có ban công" luôn có `has_balcony = true`.

---

## Import vào database

```powershell
cd backend

# Xem trước
npx tsx scripts/import-rental-listings.ts --file ../data/rental_listings_hanoi_500.csv --dry-run

# Import thật
npx tsx scripts/import-rental-listings.ts --file ../data/rental_listings_hanoi_500.csv
```

- **Idempotent**: bỏ qua tin đã tồn tại (so khớp `title`), nên chạy lại không bị nhân đôi.
- Mỗi tin tạo trong 1 transaction: `Addresses` → `Rooms` → `RoomFeatures` → `Posts` → `Media`.
- **Bỏ qua kiểm duyệt ảnh** (script seed, không đi qua `moderatePostImages`) — ảnh `picsum`
  không bị coi là trùng lặp.
- Chủ trọ lấy theo `owner_email` trong CSV, fallback về user role 2 đầu tiên.

## Embedding cho dữ liệu mới

Tìm kiếm vector cần vector cho từng tin. Pipeline chỉ xử lý tin **chưa có** embedding:

```powershell
cd c:\Users\TDG\project2
$env:HF_HUB_OFFLINE="1"
python tools/embedding_pipeline.py
```

Kết quả lần chạy 500 tin: **500/500 thành công, 0 lỗi, 6.68 tin/s (~75s)**.

## Kiểm tra chất lượng CSV

```powershell
python tools/check_rental_csv.py
python tools/check_rental_csv.py data/rental_listings_hanoi_500.csv
```

In ra: số dòng, tiêu đề trùng, số phường, độ phủ từ khoá, đối chiếu `has_balcony` với văn bản,
phân bố khu vực/giá, và ví dụ của từng giọng tin đăng.

---

## Trạng thái database hiện tại (2026-11-01)

| Bảng | Số dòng |
|---|---|
| `Posts` | 652 |
| `Rooms` | 652 |
| `Media` | 2207 |
| `PostEmbeddings` (có vector) | 652 / 652 |
| Phường có tin | 117 |

Giá thuê trải từ 1.200.000đ đến 10.700.000đ/tháng.
