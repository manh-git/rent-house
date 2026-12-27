# Bộ câu hỏi đánh giá (QA datasets)

Hai file CSV, mỗi file **100 câu hỏi tiếng Việt** kèm **nhãn kỳ vọng** mà bộ trích
xuất bộ lọc phải đọc ra. Dùng để đánh giá & làm regression test cho 2 tính năng
tìm kiếm.

> **Câu hỏi viết NGẮN** như người dùng thật gõ trên điện thoại — chỉ vài từ,
> không cần đủ chủ vị: `khương đình`, `2000000`, `nữ`, `hà đông`,
> `nuôi thú cưng`, `sinh viên`, `wifi ban công`, `2tr5`.

> **Mỗi câu có 2 biến thể**: `query` (có dấu) và `query_no_diacritics` (không dấu,
> kiểu gõ nhanh). Cả hai phải cho **cùng kết quả trích xuất** — nhãn kỳ vọng dùng
> chung. Vì vậy 2 file × 100 câu = **400 ca kiểm tra**.

| File | Tính năng | Cột nhãn |
|---|---|---|
| `data/qa_tim_phong_tro.csv` | Tìm phòng trọ (`GET /search`) | giá, diện tích, số phòng, tiện ích, phường/quận, địa danh |
| `data/qa_tim_ban_o_ghep.csv` | Tìm bạn ở ghép (`GET /roommate-match`) | giới tính, ngân sách, tuổi, phường/quận, lối sống |
| `backend/scripts/geo-cases.ts` | Tìm theo **bán kính** (không phải CSV) | mode, bán kính, nguồn bán kính, tên tâm |

Bộ geo có **15 câu** gắn nhãn (chạy rule-based để tất định), dùng chung cho
`scripts/test-search.ts`, `scripts/test-geo-search.ts` và `tools/verify_geo_search.py`.
Chi tiết: [GEO_SEARCH.md](./GEO_SEARCH.md).

Ô nhãn để **trống = kỳ vọng `null`**. Nhiều giá trị cách nhau bằng `;`.
File ghi UTF-8 BOM để Excel mở đúng tiếng Việt.

### Ví dụ 2 biến thể

| query | query_no_diacritics | nhãn |
|---|---|---|
| `khương đình` | `khuong dinh` | ward = Phường Khương Đình |
| `quận nam từ liêm` | `quan nam tu liem` | district = Nam Từ Liêm (**không** phải giới tính nam) |
| `nuôi thú cưng` | `nuoi thu cung` | lifestyle = nuôi thú cưng |
| `2 triệu rưỡi` | `2 trieu ruoi` | price_max = 2.500.000 |
| `3 triệu trở lên` | `3 trieu tro len` | price_min = 3.000.000 |
| `40m²` | `40m²` | area_min = 40 (ký hiệu ² giữ nguyên) |

---

## 1. `qa_tim_phong_tro.csv` — 100 câu

### Phân bố

| Nhóm | Số câu | Ví dụ câu ngắn |
|---|---|---|
| `giá` | 20 | `2tr5`, `2000000`, `3 triệu trở lên`, `tầm 3 triệu` |
| `khu vực` | 18 | `khương đình`, `hà đông`, `quận cầu giấy` |
| `tiện ích` | 15 | `wifi`, `bãi xe`, `nội thất`, `wifi ban công` |
| `diện tích` | 12 | `25m2`, `20-30m2`, `30m vuông` |
| `địa danh` | 10 | `bách khoa`, `rmit`, `hồ gươm` (chỉ **gợi ý mềm**) |
| `số phòng` | 10 | `2pn 2wc`, `studio`, `2 wc` |
| `kết hợp` | 10 | `cầu giấy 3 triệu`, `láng 30m2 wifi` |
| `ngữ nghĩa` | 5 | `yên tĩnh`, `sạch sẽ`, `gần trường` |

### Cột

| Cột | Ý nghĩa |
|---|---|
| `id` | số thứ tự 1..100 |
| `query` | câu người dùng gõ (ngắn, có dấu) |
| `query_no_diacritics` | cùng câu nhưng **bỏ dấu** (sinh tự động) |
| `category` | nhóm câu hỏi |
| `expect_price_min` / `expect_price_max` | giá thuê (VND/tháng) |
| `expect_area_min` / `expect_area_max` | diện tích (m²) |
| `expect_bedrooms` / `expect_bathrooms` | số phòng ngủ / WC tối thiểu |
| `expect_amenities` | `has_wifi`, `has_air_con`, `has_parking`, `furnished`, `has_balcony` |
| `expect_ward` | tên phường **chính xác như trong bảng `Wards`** |
| `expect_district` | tên quận/huyện |
| `expect_hint_ward` | phường mà địa danh gợi ý (KHÔNG phải lọc cứng) |
| `note` | giải thích điều đang được kiểm tra |

> `expect_ward` và `expect_district` loại trừ nhau: gõ trần `cầu giấy` → phường
> `Phường Cầu Giấy`; gõ `quận cầu giấy` → district (mở rộng thành nhiều phường).

---

## 2. `qa_tim_ban_o_ghep.csv` — 100 câu

### Phân bố

| Nhóm | Số câu | Ví dụ câu ngắn |
|---|---|---|
| `giới tính` | 20 | `nữ`, `bạn nam`, `con trai`, `ở ghép với nữ` |
| `kết hợp` | 20 | `nữ dưới 3 triệu`, `nữ hà đông sinh viên` |
| `ngân sách` | 18 | `2tr5`, `2000000`, `dưới 3 triệu` |
| `khu vực` | 18 | `khương đình`, `hà đông`, `quận đống đa` |
| `tuổi` | 12 | `20-25 tuổi`, `30 tuổi` |
| `lối sống` | 12 | `nuôi mèo`, `sinh viên`, `yên tĩnh`, `gọn gàng` |

### Cột

| Cột | Ý nghĩa |
|---|---|
| `query` | câu người dùng gõ (ngắn, có dấu) |
| `query_no_diacritics` | cùng câu nhưng **bỏ dấu** |
| `expect_gender` | giới tính **người đăng hồ sơ**: `male` / `female` / `other` |
| `expect_accepts_gender` | giới tính hồ sơ **chấp nhận** ở ghép |
| `expect_budget_min` / `expect_budget_max` | ngân sách (VND/tháng) |
| `expect_age_min` / `expect_age_max` | tuổi |
| `expect_ward` / `expect_district` | khu vực |
| `expect_lifestyle` | cụm lối sống không có cột trong DB (chỉ xếp hạng vector) |
| `note` | giải thích |

> **`expect_lifestyle` không liệt kê `ở ghép`** dù nhiều câu có — script kiểm
> tra bỏ qua cụm này để nhãn tập trung vào khác biệt thực sự.

### Hai ca mơ hồ khi bỏ dấu (chỉ test bản có dấu)

| Câu | Bỏ dấu thành | Vì sao mơ hồ |
|---|---|---|
| `sinh viên năm 3` | `sinh vien nam 3` | trùng với "sinh viên nam, 3…" |
| `sinh viên nữ năm 3` | `sinh vien nu nam 3` | trùng với "…nữ nam…" |

Với hai câu này, cột `query_no_diacritics` **để trống** và checker bỏ qua
(`note` trong generator bắt đầu bằng `!`). Đây là giới hạn của tiếng Việt không dấu,
không phải lỗi code — **gõ có dấu luôn phân biệt được**.

---

## 3. Cách chạy

```bash
# Sinh lại CSV (nếu sửa danh sách câu hỏi)
python tools/generate_qa_datasets.py

# Đối chiếu nhãn với bộ trích xuất thật
cd backend
node --env-file=.env --import tsx scripts/check-qa-datasets.ts
node --env-file=.env --import tsx scripts/check-qa-datasets.ts --verbose
node --env-file=.env --import tsx scripts/check-qa-datasets.ts --only=roommate
```

Script dùng **đúng đường chạy của API nhưng tắt LLM** để kết quả tất định:

```
tìm địa danh (landmark) -> che câu
  -> extractFiltersByRules(câu GỐC)
  -> resolveLocation(câu ĐÃ CHE)   // địa danh không thành lọc cứng
```

Kết quả hiện tại:

```
=== BỘ 1: TÌM PHÒNG TRỌ (100 câu -> 200 ca) ===
   Kết quả: 200/200 PASS
=== BỘ 2: TÌM BẠN Ở GHÉP (100 câu -> 198 ca) ===
   Kết quả: 198/198 PASS
```

## 4. Vì sao bộ này có giá trị

Bộ CSV vừa là **tài liệu** (người mới đọc biết hệ thống hiểu những câu gì), vừa là
**regression test**. Sáu bug thật đã bị bắt khi xây bộ này:

| Bug | Triệu chứng | Sửa |
|---|---|---|
| Từ định lượng đứng **sau** số | "3 triệu **trở lên**" → hiểu là tối đa | đọc thêm cửa sổ 24 ký tự **sau** số (`trở lên`/`trở xuống`/`đổ lại`) |
| Chữ số cách quãng bị đọc là thập phân | "dưới **4 triệu 2 phòng ngủ**" → 4.2tr | chỉ coi là thập phân khi đứng **cuối câu** |
| Chỉ xét số đầu tiên | "20-25 tuổi, giá 2tr" → mất giá | quét `matchAll` tới khi gặp số hợp lệ |
| Dò giới tính nam dùng **whitelist từ ngữ cảnh** | "sinh viên **nam**" → không nhận (vì "viên" không nằm trong danh sách `ban\|nguoi\|tim\|can\|cho…`) | **Đọc trên bản GIỮ DẤU**: `năm`/`nằm`/`nắm` được thay bằng token `xxnotnam` TRƯỚC khi bỏ dấu, nên "nam" còn lại chắc chắn là giới tính |
| Key địa danh ngắn bị bỏ | `rmit` đứng một mình → không gợi ý phường | cho phép khi câu **đúng bằng** tên địa danh |
| Thiếu alias địa danh | "gần **Đại học Quốc gia**" → không gợi ý phường | thêm key `dai hoc quoc gia` |

### Cách dò giới tính hiện tại

Vấn đề gốc: `normalizeText()` bỏ dấu làm `năm` → `nam`, trùng với giới tính nam.

Giải pháp: **đánh dấu trước khi bỏ dấu**

```
"sinh viên năm 3"  -> "sinh viên xxnotnam 3"  -> "sinh vien xxnotnam 3"  -> không có "nam"
"sinh viên nữ"     -> "sinh viên xxfemale"    -> "sinh vien xxfemale"     -> female
"sinh viên nam"    -> (không đổi)             -> "sinh vien nam"          -> male
```

Sau đó che địa danh ("Nam Từ Liêm", "Việt Nam") rồi mới dò:

```ts
const FEMALE_RE = /\b(?:xxfemale|nu|con gai|chi em|female)\b/;
const MALE_RE = /\b(?:nam|con trai|male)\b/;
```

Không còn phụ thuộc danh sách từ ngữ cảnh — `sinh viên nam`, `nam ở ghép`,
`thợ điện nam`… đều nhận đúng. Test riêng: `scripts/test-gender-detection.ts` (26 ca).

### Đã kiểm chứng với API thật (có LLM)

```
"nu"                 -> gender=female
"khuong dinh"        -> ward=Phường Khương Đình
"nuoi thu cung"      -> total=2 (xếp hạng ngữ nghĩa)
"sinh vien 2tr5"     -> budget_max=2500000
"ban nam ha dong"    -> gender=male, ward=Phường Hà Đông
"quan nam tu liem"   -> district=Nam Từ Liêm, gender=null  ✅ không nhầm "nam"
"2tr5 wifi"          -> price_max=2500000, amenity=has_wifi
"bach khoa"          -> hint=Phường Bạch Mai
```

## 5. Giới hạn đã biết

- Nhãn phản ánh **hành vi hiện tại** của bộ trích xuất rule-based. Khi bật LLM,
  kết quả có thể khác (LLM đọc tốt hơn các câu lắt léo nhưng chậm hơn).
- Các câu `ngữ nghĩa` / `lối sống` **không kỳ vọng lọc cứng** — chúng được đánh
  giá bằng chất lượng xếp hạng vector, không phải bằng nhãn trong CSV.
- Bộ này **không** đo Recall/MRR của tìm kiếm (cần nhãn `post_id` đúng). Muốn đo,
  cần bổ sung cột `relevant_post_ids` cho từng câu.
