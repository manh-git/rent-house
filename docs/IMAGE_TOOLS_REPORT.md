# 📊 BÁO CÁO TỔNG HỢP: CÁC THUẬT TOÁN XỬ LÝ ẢNH

> **Dự án:** MyRoommate - Hệ thống phát hiện & kiểm duyệt ảnh
> **Ngày:** 2026-10-04
> **Môi trường:** Python 3.12.6 · OpenCV 4.11.0 · Pillow 12.2.0 · imagehash · pyzbar · pytesseract (Tesseract 5.4.0)

---

## 📑 MỤC LỤC

1. [Tổng quan hệ thống](#1-tổng-quan-hệ-thống)
2. [Tool 1: Tạo ảnh mờ - Gaussian Blur](#2-tool-1-tạo-ảnh-mờ---gaussian-blur)
3. [Tool 2: Phát hiện ảnh mờ - Laplacian Variance](#3-tool-2-phát-hiện-ảnh-mờ---laplacian-variance)
4. [Tool 3: Phân biệt Screenshot vs Ảnh chụp](#4-tool-3-phân-biệt-screenshot-vs-ảnh-chụp)
5. [Tool 4: Phát hiện số điện thoại - OCR + Regex](#5-tool-4-phát-hiện-số-điện-thoại---ocr--regex)
6. [Tool 5: Phát hiện QR code - pyzbar + OpenCV](#6-tool-5-phát-hiện-qr-code---pyzbar--opencv)
7. [Tool 6: Phát hiện ảnh trùng lặp - Perceptual Hash](#7-tool-6-phát-hiện-ảnh-trùng-lặp---perceptual-hash)
8. [Kết quả thực nghiệm tổng hợp](#8-kết-quả-thực-nghiệm-tổng-hợp)
9. [Quy trình kiểm duyệt ảnh đề xuất](#9-quy-trình-kiểm-duyệt-ảnh-đề-xuất)

---

## 1. TỔNG QUAN HỆ THỐNG

Hệ thống gồm **7 tool** phục vụ kiểm duyệt ảnh đăng tải trên nền tảng phòng trọ:

```mermaid
flowchart LR
    A[Ảnh tải lên] --> B[Tool 2: Kiểm tra độ mờ]
    A --> C[Tool 3: Screenshot vs Photo]
    A --> D[Tool 4: Số điện thoại]
    A --> E[Tool 5: QR code]
    A --> F[Tool 6: Ảnh trùng lặp]
    B --> G[Kết luận kiểm duyệt]
    C --> G
    D --> G
    E --> G
    F --> G
```

| # | Tool | File | Thuật toán | Mục đích |
|---|------|------|-----------|----------|
| 1 | Tạo ảnh mờ | `tools/Blur_image.py` | Gaussian Blur | Sinh dữ liệu test |
| 2 | Phát hiện ảnh mờ | `tools/Blur_detection.py` | Laplacian Variance | Chặn ảnh mờ |
| 3 | Screenshot vs Photo | `tools/Screenshot_detection.py` | Đặc trưng màu + gradient | Chặn ảnh chụp màn hình |
| 4 | Số điện thoại | `tools/Phone_detection.py` | OCR (Tesseract) + Regex | Chặn ảnh chứa SĐT |
| 5 | QR code | `tools/QR_detection.py` | pyzbar + OpenCV | Chặn ảnh chứa QR |
| 6 | Sinh ảnh test trùng lặp | `tools/Generate_duplicate_test_images.py` | Biến đổi ảnh | Sinh dữ liệu test |
| 7 | Ảnh trùng lặp | `tools/Duplicate_detection.py` | pHash/dHash/aHash/wHash | Chặn ảnh đăng lại |

---

## 2. TOOL 1: TẠO ẢNH MỜ - GAUSSIAN BLUR

**File:** `tools/Blur_image.py`

### 2.1 Nguyên lý

Gaussian Blur làm mờ ảnh bằng cách **lấy trung bình có trọng số** của các pixel lân cận, trọng số theo phân phối Gaussian:

$$G(x, y) = \frac{1}{2\pi\sigma^2} e^{-\frac{x^2 + y^2}{2\sigma^2}}$$

Mỗi pixel mới = tổng có trọng số của các pixel trong cửa sổ `k×k`:

$$I'(x, y) = \sum_{i=-k/2}^{k/2} \sum_{j=-k/2}^{k/2} G(i, j) \cdot I(x+i, y+j)$$

### 2.2 Tham số

- **Kernel sizes:** `[3, 5, 9, 15, 21, 31]` — kernel càng lớn → ảnh càng mờ
- **σ = 0:** OpenCV tự tính σ từ kernel: `σ = 0.3 × ((k−1) × 0.5 − 1) + 0.8`

### 2.3 Cách dùng

```bash
python tools/Blur_image.py
```

Đọc ảnh từ `data/image/`, xuất ra `data/image_blurred/{tên}_blur{k}.jpg` (6 mức mờ/ảnh).

---

## 3. TOOL 2: PHÁT HIỆN ẢNH MỜ - LAPLACIAN VARIANCE

**File:** `tools/Blur_detection.py`

### 3.1 Nguyên lý

**Laplacian** là đạo hàm bậc 2, đo tốc độ thay đổi của cường độ pixel — phản ánh **độ sắc nét của cạnh**:

$$\nabla^2 f = \frac{\partial^2 f}{\partial x^2} + \frac{\partial^2 f}{\partial y^2}$$

Trong OpenCV, dùng kernel 3×3:

```
[ 0  1  0 ]
[ 1 -4  1 ]
[ 0  1  0 ]
```

**Variance của Laplacian** = phương sai của toàn bộ giá trị Laplacian trên ảnh:

$$\text{Var}(\nabla^2 f) = \frac{1}{N}\sum_{i=1}^{N} \left( L_i - \bar{L} \right)^2$$

| Loại ảnh | Variance | Ý nghĩa |
|----------|----------|---------|
| Ảnh nét | **Cao** | Nhiều cạnh sắc → Laplacian biến thiên mạnh |
| Ảnh mờ | **Thấp** | Cạnh bị làm mịn → Laplacian gần như hằng số |

### 3.2 Ngưỡng phân loại

```python
DEFAULT_THRESHOLD = 100.0
# variance >= 100 → NÉT
# variance <  100 → MỜ
```

**Cơ sở chọn ngưỡng 100** (đo thực tế trên bộ ảnh):

| Nhóm | Variance đo được |
|------|------------------|
| Ảnh gốc nét (8 ảnh) | 257.13 → 733.01 |
| Ảnh mờ (30 ảnh) | 1.39 → 87.22 |
| **Khoảng trống** | **169.91** (87.22 → 257.13) |

Ngưỡng 100 nằm giữa khoảng trống → **phân tách hoàn hảo 100%**.

### 3.3 Cách dùng

```bash
python tools/Blur_detection.py                          # so sánh 2 nhóm
python tools/Blur_detection.py --dir data/image_blurred # quét 1 thư mục
python tools/Blur_detection.py --threshold 150          # đổi ngưỡng
```

### 3.4 Lưu ý

- Ngưỡng **phụ thuộc kích thước ảnh** — ảnh càng lớn variance càng cao. Với ảnh nhỏ (< 500px) nên hạ ngưỡng xuống ~50.
- Nên chuẩn hóa ảnh về cùng kích thước trước khi so sánh.

---

## 4. TOOL 3: PHÂN BIỆT SCREENSHOT VS ẢNH CHỤP

**File:** `tools/Screenshot_detection.py`

### 4.1 Nguyên lý

Dựa trên **4 đặc trưng thị giác** khác biệt giữa 2 loại ảnh:

| Đặc trưng | Screenshot | Ảnh chụp thật |
|-----------|-----------|---------------|
| **Số màu duy nhất** | Rất ít (UI phẳng, ~100-300) | Rất nhiều (gradient, ~10.000-18.000) |
| **Gradient trung bình** (|Laplacian| ∈ [5,50)) | Gần bằng 0 (0.017) | Cao (0.29-0.50) — bóng đổ, ánh sáng mượt |
| **Nhiễu cảm biến** | Thấp | Cao (JPEG noise, sensor noise) |
| **Vùng phẳng** (|Laplacian| < 5) | Rất cao (~0.96) | Thấp hơn (~0.43-0.69) |

### 4.2 Công thức điểm

```python
s_color  = 1 - min(unique_colors / 3000, 1)   # ít màu → điểm cao
s_midgrad = 1 - min(mid_gradient / 0.20, 1)   # ít gradient → điểm cao
s_noise  = 1 - min(noise / 3.0, 1)            # ít nhiễu → điểm cao
s_flat   = flat_ratio                          # nhiều vùng phẳng → điểm cao

score = 0.35*s_color + 0.30*s_midgrad + 0.20*s_noise + 0.15*s_flat
# score >= 0.5 → SCREENSHOT
```

### 4.3 Kết quả thực nghiệm

| Ảnh | Score | Kết luận |
|-----|-------|----------|
| Screenshot giả lập | **0.883** | ✅ SCREENSHOT |
| 8 ảnh chụp thật | 0.065 → 0.180 | ✅ PHOTO (8/8) |

**Khoảng trống phân tách: 0.703** — rất an toàn.

### 4.4 Cách dùng

```bash
python tools/Screenshot_detection.py            # quét data/image
python tools/Screenshot_detection.py --test     # tự tạo ảnh test
python tools/Screenshot_detection.py --dir <dir>
```

---

## 5. TOOL 4: PHÁT HIỆN SỐ ĐIỆN THOẠI - OCR + REGEX

**File:** `tools/Phone_detection.py`

### 5.1 Nguyên lý

**2 bước:**

1. **OCR (Optical Character Recognition)** — Tesseract 5.4.0 đọc chữ từ ảnh:
   - Chuyển xám → phóng to 2× (tăng độ chính xác) → ngưỡng Otsu
   - Ngôn ngữ: `eng+vie`
   - PSM 6 (giả định 1 khối text đều)

2. **Regex** — khớp mẫu số điện thoại Việt Nam trên text đã chuẩn hóa (bỏ khoảng trắng, `-`, `.`, `(`, `)`, `/`):

```regex
# Di động: 03x/05x/07x/08x/09x (10 số)
(?<!\d)(?:\+?84|0)(?:3|5|7|8|9)\d{8}(?!\d)

# Cố định: 02x... (10-11 số)
(?<!\d)(?:\+?84|0)2\d{8,9}(?!\d)

# Tổng quát: dãy 9-12 chữ số
(?<!\d)\+?\d{9,12}(?!\d)
```

`(?<!\d)` / `(?!\d)` = lookbehind/lookahead chặn số nằm giữa dãy số dài hơn (tránh khớp nhầm ngày tháng, mã số).

### 5.2 Kết quả thực nghiệm

| Ảnh test | Số phát hiện | Loại |
|----------|-------------|------|
| `0912 345 678` (có khoảng trắng) | `0912345678` | ✅ Di động |
| `+84 912 345 678` | `+84912345678` | ✅ Di động |
| Ảnh screenshot không có SĐT | — | ✅ Không báo sai |

### 5.3 Cách dùng

```bash
python tools/Phone_detection.py            # quét data/image
python tools/Phone_detection.py --test     # tự tạo ảnh test
```

### 5.4 Hạn chế

- OCR nhạy cảm với font lạ, ảnh nghiêng, chữ nhỏ → nên kết hợp tiền xử lý (deskew, tăng tương phản).
- Số viết tay khó nhận diện hơn số in.

---

## 6. TOOL 5: PHÁT HIỆN QR CODE - PYZBAR + OPENCV

**File:** `tools/QR_detection.py`

### 6.1 Nguyên lý

**2 tầng giải mã:**

1. **pyzbar** (ZBar engine) — chính:
   - Tìm 3 **finder pattern** (hình vuông ở 3 góc QR) để định vị
   - Giải mã module đen/trắng → chuỗi bit → nội dung
   - Hỗ trợ nhiều loại mã: QR, EAN, Code128...

2. **OpenCV QRCodeDetector** — dự phòng khi pyzbar không tìm thấy:
   - `detectAndDecode()` dùng thuật toán phát hiện + giải mã tích hợp

### 6.2 Kết quả thực nghiệm

| Ảnh test | Kết quả |
|----------|---------|
| QR dán lên ảnh phòng trọ | ✅ `https://example.com/phong-tro/123` (pyzbar) |
| Ảnh thường không QR | ✅ Không báo sai |

Tool còn **vẽ khung xanh** quanh QR tìm được và lưu ảnh đánh dấu `*_qr_marked.png`.

### 6.3 Cách dùng

```bash
python tools/QR_detection.py            # quét data/image
python tools/QR_detection.py --test     # tự tạo ảnh test có QR
python tools/QR_detection.py --no-draw  # không lưu ảnh đánh dấu
```

---

## 7. TOOL 6: PHÁT HIỆN ẢNH TRÙNG LẶP - PERCEPTUAL HASH

**File:** `tools/Duplicate_detection.py` + `tools/Generate_duplicate_test_images.py`

### 7.1 Nguyên lý

**Perceptual hash (pHash)** biến ảnh thành **chuỗi 64 bit** mô tả "cấu trúc thị giác". Ảnh giống nhau → hash gần nhau (Hamming distance nhỏ).

Hệ thống dùng **4 loại hash** bổ trợ nhau:

| Hash | Cách tính | Đặc điểm |
|------|-----------|----------|
| **pHash** (chính) | Resize 32×32 → DCT → lấy 8×8 tần số thấp → so với trung bình | Bền với resize, nén, sáng |
| **dHash** | So sánh độ sáng pixel kề nhau theo hàng | Bền với thay đổi màu |
| **aHash** | So sánh từng pixel với giá trị trung bình | Đơn giản, nhanh |
| **wHash** | Biến đổi wavelet (Haar) | Bền với nhiễu |

**Hamming distance** = số bit khác nhau giữa 2 hash:

$$d(H_1, H_2) = \sum_{i=1}^{64} [H_1[i] \neq H_2[i]]$$

### 7.2 Ngưỡng phân loại (dùng pHash)

| Khoảng cách | Kết luận | Ví dụ |
|-------------|----------|-------|
| ≤ 5 | **TRÙNG** | Bản sao y hệt, re-save |
| ≤ 10 | **GẦN GIỐNG** | Crop, resize, sáng, watermark nhẹ |
| ≤ 20 | **TƯƠNG TỰ** | Cùng chủ đề, khác góc chụp |
| > 20 | **KHÁC** | Ảnh khác hẳn |

### 7.3 Bộ ảnh test (8 biến thể)

`Generate_duplicate_test_images.py` tạo từ 1 ảnh gốc:

| # | Biến thể | Thao tác |
|---|----------|----------|
| 01 | copy | Re-save y hệt |
| 02 | crop | Cắt 10% viền |
| 03 | resize | Thu nhỏ 50% |
| 04 | bright | Tăng độ sáng +50 |
| 05 | watermark | Chèn chữ đen mờ |
| 06 | rotate | Xoay 2° |
| 07 | recompress | Nén JPEG quality 40 |
| 08 | different | Ảnh khác hẳn (đối chứng) |

### 7.4 Cách dùng

```bash
# Bước 1: sinh ảnh test
python tools/Generate_duplicate_test_images.py

# Bước 2: so cặp trong thư mục
python tools/Duplicate_detection.py

# So 1 ảnh với thư mục
python tools/Duplicate_detection.py --query data/image/12.jpg --dir data/duplicate_test
```

---

## 8. KẾT QUẢ THỰC NGHIỆM TỔNG HỢP

| Tool | Test case | Kết quả | Độ chính xác |
|------|-----------|---------|--------------|
| Laplacian Variance | 8 ảnh nét + 30 ảnh mờ | 38/38 đúng | **100%** |
| Screenshot detection | 1 screenshot + 8 photos | 9/9 đúng | **100%** |
| Phone detection | 2 SĐT trong ảnh test | 2/2 tìm thấy | **100%** |
| QR detection | 1 QR dán trên ảnh | 1/1 giải mã | **100%** |
| pHash duplicate | 8 biến thể (28 cặp) | 28/28 đúng | **100%** |

### Kết quả chi tiết pHash (28 cặp so sánh)

| Cặp so sánh | pHash | Kết luận | Đúng? |
|-------------|-------|----------|-------|
| Gốc vs copy | 0 | TRÙNG | ✅ |
| Gốc vs resize 50% | 0 | TRÙNG | ✅ |
| Gốc vs recompress q40 | 0 | TRÙNG | ✅ |
| Gốc vs bright +50 | 4 | TRÙNG | ✅ |
| Gốc vs rotate 2° | 6 | GẦN GIỐNG | ✅ |
| Gốc vs watermark | 8 | GẦN GIỐNG | ✅ |
| Gốc vs crop 10% | 10 | GẦN GIỐNG | ✅ |
| Gốc vs ảnh khác | 28 | KHÁC | ✅ |

> **Nhận xét:** pHash phân tách hoàn hảo — mọi biến thể của cùng 1 ảnh đều ≤ 10 (TRÙNG/GẦN GIỐNG), ảnh khác hẳn luôn ≥ 28 (KHÁC). Khoảng trống phân tách: **18** (từ 10 → 28).

---

## 9. QUY TRÌNH KIỂM DUYỆT ẢNH ĐỀ XUẤT

Kết hợp các tool thành pipeline kiểm duyệt tự động khi người dùng đăng ảnh:

```mermaid
flowchart TD
    U[Ảnh người dùng tải lên] --> S1{Laplacian Variance<br/>>= 100?}
    S1 -- Không --> R1[❌ Từ chối: Ảnh mờ]
    S1 -- Có --> S2{Screenshot score<br/>< 0.5?}
    S2 -- Không --> R2[❌ Từ chối: Ảnh chụp màn hình]
    S2 -- Có --> S3{OCR + Regex<br/>có số điện thoại?}
    S3 -- Có --> R3[❌ Từ chối: Chứa SĐT]
    S3 -- Không --> S4{pyzbar/OpenCV<br/>có QR code?}
    S4 -- Có --> R4[❌ Từ chối: Chứa QR]
    S4 -- Không --> S5{pHash vs CSDL ảnh<br/>distance <= 10?}
    S5 -- Có --> R5[❌ Từ chối: Ảnh trùng lặp]
    S5 -- Không --> OK[✅ Duyệt ảnh]
```

### Độ phức tạp tính toán

| Tool | Chi phí | Ghi chú |
|------|---------|---------|
| Laplacian Variance | O(N) | Rất nhanh, chạy đầu tiên |
| Screenshot | O(N) | Nhanh |
| OCR | Trung bình | Tesseract ~0.5-2s/ảnh |
| QR | O(N) | Nhanh |
| pHash | O(N log N) | Cần so với CSDL hash (dùng chỉ mục) |

**Khuyến nghị:** chạy theo thứ tự chi phí tăng dần để loại ảnh xấu sớm nhất có thể.

---

## 10. TÍCH HỢP VÀO BACKEND (KIỂM DUYỆT ẢNH KHI ĐĂNG PHÒNG)

### 10.1 Kiến trúc

Ảnh của người bán được client tải trực tiếp lên **Cloudinary** (unsigned preset), backend chỉ nhận về **URL**. Vì vậy cầu nối giữa Node và Python hoạt động như sau:

```mermaid
flowchart LR
    A[Client tải ảnh lên Cloudinary] --> B[POST /post_room/rooms<br/>image_urls array]
    B --> C[moderatePostImages]
    C --> D[Tải từng URL về file tạm]
    D --> E[spawn python<br/>tools/validate_image.py]
    E --> F{Kết quả JSON}
    F -- hợp lệ --> G[Lưu vào Media]
    F -- không đạt --> H[Không lưu + thông báo cho người bán]
```

### 10.2 Các thành phần mới

| Thành phần | Đường dẫn | Vai trò |
|-----------|-----------|---------|
| Validator Python | `tools/validate_image.py` | Nhận 1 ảnh, chạy 5 tool, xuất JSON |
| Tiện ích Node | `backend/src/utils/image_validation.util.ts` | Tải URL → gọi Python → parse JSON, giới hạn song song |
| Service kiểm duyệt | `backend/src/post_rooms/services/image-moderation.service.ts` | Lọc ảnh hợp lệ, gửi thông báo |
| Tích hợp | `backend/src/post_rooms/services/room.services.ts` | Hook vào `createPostRoom` + `updatePostRoom` |
| Script test | `backend/scripts/test-image-moderation.ts` | Kiểm thử util bằng CLI |

### 10.3 Cơ chế phát hiện trùng lặp (pHash)

- Mỗi ảnh **hợp lệ** sau khi đăng được lưu `phash` vào `data/image_hashes.json`.
- Lần đăng sau, ảnh mới được so pHash với toàn bộ CSDL; nếu **Hamming distance ≤ 10** → coi là trùng lặp và bị loại.

### 10.4 Thông báo & xử lý

- Ảnh không đạt → **loại khỏi bài đăng** (không lưu vào bảng `Media`).
- Người bán nhận **notification** (`type: 'image_rejected'`) qua Socket.io, kèm danh sách ảnh và lý do.
- Phản hồi API bổ sung trường `rejected_images` để client hiển thị inline.

### 10.5 Cấu hình (biến môi trường tùy chọn)

| Biến | Mặc định | Ý nghĩa |
|------|----------|---------|
| `PYTHON_BIN` | `python` | Đường dẫn Python |
| `IMAGE_VALIDATION_TIMEOUT_MS` | `60000` | Timeout mỗi ảnh |
| `IMAGE_VALIDATION_CONCURRENCY` | `3` | Số ảnh kiểm tra song song |

### 10.6 Kết quả test end-to-end

| Ảnh | Kết quả | Lý do |
|-----|---------|-------|
| `12.jpg` (phòng thật, nét) | ✅ HỢP LỆ | — |
| `12_blur31.jpg` | ❌ KHÔNG ĐẠT | Ảnh bị mờ; ảnh chụp màn hình |
| `01_basic.png` (có QR) | ❌ KHÔNG ĐẠT | Chứa mã QR; ảnh chụp màn hình |
| `test_phone.png` | ❌ KHÔNG ĐẠT | Chứa số điện thoại |
| `12.jpg` (đã có trong CSDL hash) | ❌ KHÔNG ĐẠT | Ảnh trùng lặp (distance = 0) |

> **Hiệu năng:** ~3.5 giây cho 4 ảnh (chạy song song 3 luồng).

> **Cơ chế an toàn (fail-open):** nếu Python/OCR gặp sự cố, ảnh được coi là hợp lệ để không chặn oan người dùng.

---

## 11. TỰ KHAI BÁO ẢNH AI + NHÃN TRÊN TIN ĐĂNG

### 11.1 Mục tiêu

- Người đăng **tự khai báo** ảnh nào do AI tạo (không chặn đăng bài).
- Hệ thống **đối chiếu metadata** (C2PA / EXIF / XMP) để phát hiện ảnh AI.
- Tin đăng hiển thị **nhãn minh bạch**: “Ảnh do AI tạo”.

> Ảnh AI **không bị từ chối** — chỉ được gắn nhãn. Khác với 5 kiểm tra ở mục 10 (mờ, screenshot, SĐT, QR, trùng lặp).

### 11.2 Tool phát hiện: `tools/ai_image_detection.py`

Đọc metadata theo 3 tầng ưu tiên:

| Tầng | Công cụ | Ghi chú |
|------|---------|---------|
| 1 | `c2patool` | Chuẩn Content Credentials; `digitalSourceType = trainedAlgorithmicMedia` |
| 2 | `exiftool` | Đọc đầy đủ EXIF / XMP / IPTC (`-j -G1 -a -u`) |
| 3 | PIL (nội bộ) | EXIF + PNG `tEXt/iTXt` + XMP — **không cần cài thêm** |

**Dấu hiệu nhận diện:**

| Dấu hiệu | Độ tin cậy |
|----------|-----------|
| C2PA `digitalSourceType = trainedAlgorithmicMedia` | 0.99 |
| XMP/IPTC `DigitalSourceType` tương tự | 0.98 |
| Prompt Automatic1111 (`Steps:`, `Sampler:`, `CFG scale:`) | 0.97 |
| Workflow ComfyUI (`nodes` / `class_type`) | 0.95 |
| Tên công cụ AI (Midjourney, DALL·E, Firefly, Imagen, FLUX…) | 0.90 |
| Có trường prompt dài nhưng không khớp mẫu | 0.70 |

> **Đã bỏ cờ tự khai báo (2026-11-04).** Người đăng không còn nút “Ảnh AI?” —
> nhãn “Ảnh do AI tạo” chỉ do hệ thống tự phát hiện qua metadata.

**Không** đánh dấu “Adobe Photoshop” là AI (chỉ là công cụ chỉnh sửa).

### 11.3 Lưu trữ (Prisma)

```prisma
model Posts {
  has_ai_images Boolean @default(false)   // có ít nhất 1 ảnh AI
}

model Media {
  ai_declared   Boolean @default(false)   // DEPRECATED — luôn false
  ai_detected   Boolean @default(false)   // phát hiện qua metadata (nguồn duy nhất)
  ai_confidence Float?
  ai_generator  String?                   // Midjourney, Stable Diffusion...
  ai_signals    Json?                     // danh sách dấu hiệu
}
```

Migration: `20261024035652_add_ai_image_labels`.
Cột `ai_declared` được giữ để tương thích dữ liệu cũ nhưng không còn được ghi giá trị `true`.

### 11.4 Luồng dữ liệu

```mermaid
flowchart LR
    A[Client chọn ảnh] --> B[Upload Cloudinary]
    B --> C[Gửi image_urls]
    C --> D[moderatePostImages]
    D --> E[Python: validate_image.py]
    E --> F{Có ảnh chụp thật?}
    F -- Có --> G[Lưu Media.ai_detected + Posts.has_ai_images]
    F -- Không, toàn ảnh AI --> H[Hủy bài + thông báo lỗi]
    G --> I[Hiển thị nhãn “Ảnh do AI tạo”]
```

Client chỉ gửi `image_urls`. Không còn trường `ai_image_flags`.

### 11.5 Hiển thị trên ứng dụng

| Vị trí | Nội dung |
|--------|----------|
| Màn hình đăng/sửa tin | Bảng “Luật ảnh bài đăng” (không còn nút khai báo) |
| Chi tiết tin đăng | Nhãn “Ảnh do AI tạo” trên từng ảnh có `ai_detected` |
| Chi tiết tin đăng | Banner cảnh báo: “Hình ảnh có thể không phản ánh chính xác hiện trạng thực tế” |

### 11.6 Kết quả test

| Ảnh test | Kết quả | Công cụ |
|----------|---------|---------|
| `01_stable_diffusion.png` | 🤖 AI (0.97) | Stable Diffusion |
| `02_comfyui.png` | 🤖 AI (0.95) | ComfyUI |
| `03_midjourney.jpg` | 🤖 AI (0.90) | Midjourney |
| `04_xmp_c2pa.png` | 🤖 AI (0.98) | digitalSourceType |
| `05_normal_photoshop.png` | 🖼️ Ảnh thường | — |
| `06_sharp_ai.png` (ảnh thật + metadata AI) | 🤖 AI (1.00) | Khai báo + metadata |

> **Độ chính xác: 6/6.**

### 11.7 Cài thêm (tùy chọn) để tăng độ chính xác

```bash
# exiftool: đọc đầy đủ EXIF/XMP/IPTC
winget install exiftool

# c2patool: đọc Content Credentials (OpenAI, Adobe, Leica...)
# tải từ https://github.com/contentauth/c2pa-rs/releases
```

Khi chưa cài, hệ thống vẫn hoạt động nhờ bộ đọc PIL nội bộ.

### 11.8 Lưu ý quan trọng về Cloudinary

Cloudinary **mặc định loại bỏ metadata** khi trả ảnh qua `secure_url` (`strip_metadata=true`).
Vì vậy backend có thể **không đọc được** EXIF/XMP gốc của ảnh đã upload.

**Khắc phục (chọn 1):**
1. Bật giữ metadata trong Cloudinary: upload với `strip_metadata=false` (hoặc cấu hình upload preset).
2. Đọc metadata **phía client** bằng `expo-image-picker` (`exif: true`) và gửi kèm.
3. Dựa vào **tự khai báo** của người đăng (luôn hoạt động).

---

*Báo cáo được tạo tự động từ kết quả thực nghiệm trên bộ dữ liệu `data/image` (8 ảnh) và `data/image_blurred` (30 ảnh).*