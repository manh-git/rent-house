# Tìm kiếm Hybrid: LLM trích xuất bộ lọc + lọc SQL + xếp hạng vector

> Trạng thái: đã chạy được end-to-end. LLM là **tuỳ chọn** — chưa cấu hình API key thì
> hệ thống tự dùng bộ trích xuất rule-based (vẫn trả đúng schema, vẫn tìm được).

---

## 1. Kiến trúc

```
Người dùng: "phòng dưới 3 triệu gần Bách Khoa, có gác xép, cho nuôi mèo"
        │
        ▼
┌─────────────────────────────────────────────────────────────────────┐
│ filters.service.ts  (điều phối)                                     │
│  1. landmark-map.ts   → "gần Bách Khoa" ⇒ toạ độ Bách Khoa (tra bảng)│
│                          (che câu để không khớp nhầm tên phường)    │
│  2. vn-extract.util.ts → đọc số tiền / diện tích / bán kính         │
│  3. ward-lookup.ts     → "phường X"/"quận Y" ⇒ ward_id (từ DB)      │
│  4. geo-resolver.ts    → text + radius ⇒ tâm + bán kính (KHÔNG LLM) │
│  5. llm-filter.service → structured output + validate zod           │
│  6. merge              → LLM thiếu thì lấy của luật; vị trí tin DB  │
└─────────────────────────────────────────────────────────────────────┘
        │  SearchFilters + ResolvedGeo (JSON có cấu trúc, không toạ độ tự do)
        ▼
┌─────────────────────────────────────────────────────────────────────┐
│ hybrid-search.service.ts                                            │
│  1. embedding.client  → vector câu hỏi (FastAPI giữ model trong RAM)│
│  2. SQL: WHERE <điều kiện> + hộp bao + haversine <= bán kính        │
│          ORDER BY w×vector + (1-w)×gần (hoặc boost phường gợi ý)     │
│  3. Rỗng? → giá +15% → +30% → bán kính ×1.5 → bỏ tiện ích → bỏ vị trí│
│  4. Không có vector? → xếp hạng trigram (pg_trgm) + khoảng cách     │
└─────────────────────────────────────────────────────────────────────┘
        │
        ▼
GET /search  → { filters, geo, extraction, meta, data }
```

> Tìm theo bán kính: xem [GEO_SEARCH.md](./GEO_SEARCH.md).

### File

| File | Vai trò |
|---|---|
| `backend/src/search/types.ts` | Kiểu dữ liệu dùng chung |
| `backend/src/search/filter.schema.ts` | Zod schema + JSON Schema gửi LLM |
| `backend/src/search/vn-extract.util.ts` | Đọc số tiền/diện tích/số phòng/bán kính |
| `backend/src/search/geo.util.ts` | Haversine, parse bán kính, format khoảng cách |
| `backend/src/search/geo-resolver.ts` | Resolve tên địa điểm → tâm (chỉ tra bảng) |
| `backend/src/search/landmark-map.ts` | Bảng tra địa danh → toạ độ + phường, quận → phường |
| `backend/src/search/ward-lookup.ts` | Tra phường + tâm phường/quận trong DB (cache 10 phút) |
| `backend/src/search/llm-filter.service.ts` | Gọi LLM (OpenAI-compatible) + validate |
| `backend/src/search/filters.service.ts` | Điều phối + hiệu chỉnh |
| `backend/src/search/embedding.client.ts` | Gọi embedding service |
| `backend/src/search/hybrid-search.service.ts` | SQL + vector + khoảng cách + nới lỏng |
| `backend/src/search/search.controller.ts` | HTTP handler |
| `backend/src/search/search.route.ts` | Route `/search` |
| `tools/embedding_service.py` | FastAPI giữ model embedding trong RAM |
| `backend/scripts/test-search.ts` | Test 33 câu hỏi mẫu (18 cũ + 15 geo) |
| `backend/scripts/test-geo-search.ts` | Test parser bán kính + bất biến + độ phủ |
| `client/store/search.service.ts` | Client gọi `/search` (typed) |
| `client/components/SearchResultCard.tsx` | Thẻ kết quả + khoảng cách |
| `client/components/SearchSummary.tsx` | Dải thông tin bán kính / nới lỏng |
| `docs/postman/TroApp-Search.postman_collection.json` | Collection Postman |

---

## 2. Những điểm KHÔNG phù hợp với dự án hiện tại

Đây là các điểm trong đề bài không khớp với DB/schema thực tế, kèm cách xử lý đã chọn.

| # | Đề bài nói | Thực tế trong dự án | Đã xử lý thế nào |
|---|---|---|---|
| 1 | `pet_allowed: true` | **Không có cột nào** trong `RoomFeatures`. Chỉ có: `has_wifi, has_air_con, has_parking, furnished, has_balcony` | Đưa `nuôi mèo` vào `unmatched_terms` + `semantic_query`. Vector search vẫn tìm được tin có nhắc "cho nuôi thú cưng" trong nội dung |
| 2 | `amenities: ["gác xép"]` | "Gác xép" **chỉ là văn bản tự do** trong `Posts.title/content`, không có cột | `amenities` chỉ nhận 5 giá trị whitelist. "Gác xép" → `unmatched_terms` + `semantic_query` |
| 3 | `district: "Hai Bà Trưng"` | **Không có bảng quận/huyện**. Chỉ có `Wards` (126 phường/xã, mô hình 2 cấp sau sáp nhập 2025) | Bảng tra tay `DISTRICT_WARD_IDS` map quận → danh sách `ward_id`. "quận X" ⇒ lọc cứng `ward_id IN (...)` |
| 4 | `SELECT ... FROM listings` | Tên bảng là `Posts` + `Rooms` + `Addresses` + `Wards` + `RoomFeatures` + `PostEmbeddings` | Viết SQL join đúng schema thật |
| 5 | `price <= $2` | Có `original_price` **và** `discount_price`. Lọc `original_price` sẽ bỏ sót tin đang giảm giá | Dùng `COALESCE(discount_price, original_price)` |
| 6 | Gọi API LLM | **Chưa có API key nào** trong `.env`, backend chưa có SDK LLM | Client OpenAI-compatible tự viết (không thêm SDK), bật bằng env. Chưa có key ⇒ rule-based |
| 7 | Vector search trong Node | Embedding là Python (`sentence_transformers`), CLI load model ~13s | Thêm `tools/embedding_service.py` (FastAPI) giữ model trong RAM → ~40ms/query |
| 8 | `zod` hoặc `ajv` | Chưa cài | Đã cài `zod@4` |
| 9 | BM25 / full-text | Chưa có; đã có `pg_trgm` + `unaccent` | Dùng trigram làm **fallback** khi embedding service chết. Rerank để sau |

### Về "gần Bách Khoa"

Đề bài gợi ý ánh xạ sang quận bằng bảng tra. Nhưng ánh xạ **cứng** "Bách Khoa → quận Hai Bà Trưng"
rất dễ ra 0 kết quả. Cách xử lý hiện tại:

- `ward_name` / `district_name`: **chỉ** điền khi người dùng ghi rõ tên phường/quận → lọc **cứng**.
- Địa danh ("gần Bách Khoa", "gần Keangnam"): chuyển sang **chế độ bán kính** — tra toạ độ
  địa danh trong bảng (`landmark-map.ts`) rồi lọc `haversine <= 3 km` (mặc định).
  Không đoán toạ độ bằng LLM. Chi tiết: [GEO_SEARCH.md](./GEO_SEARCH.md).
- Vẫn cộng `SEARCH_WARD_BOOST` (mặc định 0.05) cho phường gợi ý từ địa danh khi xếp hạng.
- Kèm `"gần Phường Bạch Mai"` vào `semantic_query` để vector search hiểu.

Nhờ vậy kết quả không bao giờ rỗng oan: nếu không có tin trong bán kính, hệ thống
nới bán kính ×1.5 rồi bỏ giới hạn bán kính (vẫn trả `distance_km` để UI báo).

---

## 3. Cách chạy

```powershell
# 1. DB + Redis
cd backend
docker compose up -d

# 2. Embedding service (cửa sổ riêng, giữ chạy)
cd c:\Users\TDG\project2
$env:HF_HUB_OFFLINE="1"
python tools/embedding_service.py       # http://127.0.0.1:8010

# 3. Backend (cửa sổ riêng)
cd backend
npm run dev                             # http://localhost:3000

# 4. Thử
curl "http://localhost:3000/search?q=phòng dưới 3 triệu gần Bách Khoa&limit=5"
```

Kiểm tra thành phần:

```powershell
curl http://localhost:3000/search/health
```

---

## 4. Cấu hình

### Trạng thái hiện tại (đã bật LLM, 2026-11-01)

```ini
LLM_BASE_URL=https://generativelanguage.googleapis.com/v1beta/openai/
LLM_API_KEY=<key của bạn>
LLM_MODEL=gemini-3.1-flash-lite
LLM_TIMEOUT_MS=4000
LLM_TEMPERATURE=0
LLM_MAX_TOKENS=500
LLM_REASONING_EFFORT=minimal
LLM_COOLDOWN_MS=60000
```

**Lưu ý về model:** `gemini-2.5-flash` đã bị Google khoá với tài khoản mới
(`404: This model is no longer available to new users`). Đã đo thực tế với schema
thật (4.6KB, enum 126 phường) để chọn model:

| Model | reasoning_effort | Độ trễ | Kết quả |
|---|---|---|---|
| **gemini-3.1-flash-lite** | minimal | **~1.1s** | ✅ đúng |
| gemini-3.1-flash-lite | (mặc định) | ~1.1s | ✅ đúng |
| gemini-3.5-flash-lite | minimal | ~1.4s | ✅ đúng |
| gemini-flash-lite-latest | minimal | ~1.4s | ✅ đúng |
| gemini-flash-lite-latest | (mặc định) | 2.4–12s | ⚠️ rất biến động |
| gemini-3.8-flash | none | 41s | ✅ nhưng quá chậm |
| gemini-flash-latest | — | 503 | ❌ quá tải |

`reasoning_effort: "none"` bị một số model từ chối (`400: invalid argument`) —
dùng `minimal` hoặc bỏ trống.

### Đo độ trễ thực tế

| Bước | Thời gian |
|---|---|
| Trích xuất bằng LLM (cache miss) | 1.1 – 3.1s |
| Trích xuất (cache hit) | **0ms** |
| Embedding câu hỏi | 10 – 40ms |
| SQL + vector | 5 – 60ms |
| **Tổng (cache miss)** | **~1.5 – 3.5s** |
| **Tổng (cache hit)** | **~60 – 100ms** |

Vì LLM nằm trên đường tới hạn, đã thêm 3 lớp bảo vệ:

1. **Cache trích xuất** (`SEARCH_FILTER_CACHE_TTL_MS`, mặc định 10 phút,
   `SEARCH_FILTER_CACHE_LIMIT` = 300 mục). Cùng một câu hỏi gõ lại → 0ms.
2. **Timeout cứng** `LLM_TIMEOUT_MS=4000` → chậm quá thì bỏ, dùng rule-based.
3. **Circuit breaker**: gặp `429` (hết quota) hoặc `503` (quá tải) thì tạm nghỉ
   `LLM_COOLDOWN_MS=60000`, các request sau dùng rule-based ngay lập tức thay vì
   chờ 4s vô ích. Trạng thái xem ở `GET /search/health`.

### Giới hạn quota (đo thực tế)

Free tier của Gemini: **~16 request liên tiếp rồi trả 429**. Đo bằng
`node --env-file=.env scripts/check-llm-rate-limit.mjs 18`:

```
#1..#16  200 OK    (600–1300ms)
#17      429       You exceeded your current quota
#18      429
```

Với cache + circuit breaker, người dùng thật hiếm khi chạm trần này. Nếu cần
dùng nhiều, bật billing hoặc chuyển sang Groq/Ollama (cùng code, chỉ đổi env).

### Cấu hình cho nhà cung cấp khác

Một client duy nhất chạy được với mọi endpoint OpenAI-compatible:

```ini
# Groq (nhanh, có free tier rộng hơn)
LLM_BASE_URL=https://api.groq.com/openai/v1
LLM_MODEL=llama-3.3-70b-versatile

# Ollama (local, không cần key, không giới hạn)
LLM_BASE_URL=http://127.0.0.1:11434/v1
LLM_MODEL=qwen2.5:7b

# Tắt LLM hoàn toàn
LLM_ENABLED=false
```

### Script kiểm tra

```powershell
cd backend
node --env-file=.env scripts/test-llm-connection.mjs      # kết nối + structured output
node --env-file=.env scripts/list-llm-models.mjs          # liệt kê model khả dụng
node --env-file=.env scripts/bench-llm-models.mjs         # so sánh model
node --env-file=.env --import tsx scripts/bench-llm-real.ts   # đo với schema thật
node --env-file=.env scripts/check-llm-rate-limit.mjs 18  # đo quota
```

### Biến môi trường đầy đủ

| Biến | Mặc định | Ý nghĩa |
|---|---|---|
| `LLM_ENABLED` | (tự bật nếu có key) | `false` để tắt hẳn LLM |
| `LLM_BASE_URL` | `https://api.openai.com/v1` | Endpoint OpenAI-compatible |
| `LLM_API_KEY` | — | Key (Ollama không cần) |
| `LLM_MODEL` | `gpt-4o-mini` | Tên model |
| `LLM_TIMEOUT_MS` | `12000` | Timeout cứng mỗi lần gọi |
| `LLM_TEMPERATURE` | `0` | Nên giữ 0 để ổn định |
| `LLM_MAX_TOKENS` | `500` | Chặn trần độ dài JSON |
| `LLM_REASONING_EFFORT` | (trống) | `minimal` để giảm độ trễ model thinking |
| `LLM_COOLDOWN_MS` | `60000` | Thời gian nghỉ sau 429/503 |
| `SEARCH_FILTER_CACHE_TTL_MS` | `600000` | TTL cache trích xuất (10 phút) |
| `SEARCH_FILTER_CACHE_LIMIT` | `300` | Số câu hỏi cache tối đa |
| `EMBEDDING_SERVICE_URL` | `http://127.0.0.1:8010` | FastAPI embedding service |
| `EMBEDDING_TIMEOUT_MS` | `5000` | Timeout gọi embedding |
| `SEARCH_WARD_BOOST` | `0.05` | Điểm cộng cho phường gợi ý từ địa danh |
| `SEARCH_GEO_DISTANCE_WEIGHT` | `0.2` | Trọng số điểm khoảng cách khi câu có mô tả tự do |
| `SEARCH_GEO_LOCATION_ONLY_WEIGHT` | `0.6` | Trọng số khoảng cách khi câu chỉ hỏi vị trí |

### `GET /search/health`

Trả trạng thái LLM (kể cả circuit breaker) và embedding service:

```json
{
  "code": 1000,
  "llm": {
    "configured": true,
    "available": true,
    "model": "gemini-3.1-flash-lite",
    "base_url": "https://generativelanguage.googleapis.com/v1beta/openai/",
    "cooldown_active": false,
    "cooldown_remaining_ms": 0,
    "last_error": null
  },
  "embedding": { "ok": true, "url": "http://127.0.0.1:8010", "detail": "..." }
}
```

---

## 5. API

### `GET /search`

| Tham số | Kiểu | Mặc định | Ghi chú |
|---|---|---|---|
| `q` | string | — | **Bắt buộc**, ≥ 2 ký tự. Alias: `query` |
| `limit` | int | 10 | 1..50 |
| `offset` | int | 0 | 0..500. Dùng để phân trang; trang > 1 **không** nới lỏng bộ lọc |
| `price_min` / `price_max` | number | — | Bộ lọc tường minh từ UI (gộp với câu chữ, lấy điều kiện chặt hơn) |
| `area_min` / `area_max` | number | — | Diện tích (m²) |
| `bedrooms` / `bathrooms` | int | — | Số phòng tối thiểu |
| `has_wifi`, `has_air_con`, `has_parking`, `furnished`, `has_balcony` | bool | — | `true` để bắt buộc tiện ích |
| `amenities` | string | — | Danh sách phân tách bằng dấu phẩy (cùng whitelist trên) |

> Bộ lọc tường minh được gộp với kết quả trích xuất từ `q`:
> giá/diện tích lấy điều kiện **chặt hơn**, tiện ích lấy **hợp**.
>
> Màn hình chính của client đã dùng endpoint này khi người dùng gõ ≥ 2 ký tự
> (xem [GEO_SEARCH.md](./GEO_SEARCH.md) mục 10).

**Response**

```json
{
  "code": 1000,
  "query": "phòng dưới 3 triệu gần Bách Khoa, có gác xép, cho nuôi mèo",
  "filters": {
    "price_max": 3000000,
    "price_min": null,
    "area_min": null,
    "area_max": null,
    "bedrooms": null,
    "bathrooms": null,
    "ward_name": null,
    "district_name": null,
    "amenities": [],
    "post_type": null,
    "semantic_query": "gần Phường Bạch Mai. gac xep, cho nuoi meo",
    "unmatched_terms": ["gac xep", "cho nuoi meo"],
    "location": { "text": "bach khoa", "radius_km": null, "mode": "radius" }
  },
  "geo": {
    "mode": "radius",
    "center": {
      "name": "Đại học Bách Khoa Hà Nội",
      "lat": 21.0055,
      "lng": 105.8436,
      "kind": "landmark",
      "ward_name": "Phường Bạch Mai"
    },
    "radius_km": 3,
    "radius_source": "default",
    "distance_weight": 0.2,
    "relaxed": []
  },
  "extraction": {
    "source": "rules",
    "notes": ["Chưa cấu hình LLM (LLM_API_KEY/LLM_BASE_URL) — đang dùng rule-based"],
    "landmark_hints": [
      {
        "matched_term": "bach khoa",
        "name": "Đại học Bách Khoa Hà Nội",
        "kind": "university",
        "lat": 21.0055,
        "lng": 105.8436,
        "ward_id": 23,
        "ward_name": "Phường Bạch Mai",
        "confidence": 0.95
      }
    ],
    "ward_ids": null,
    "location_only": false,
    "took_ms": 28
  },
  "meta": {
    "total": 5,
    "limit": 5,
    "vector_used": true,
    "embedding_ms": 40,
    "db_ms": 25,
    "took_ms": 94,
    "relaxed": [],
    "warnings": []
  },
  "data": [
    {
      "post_id": 69,
      "title": "Chính chủ cho thuê Phòng trọ sinh viên 21m² tại Bạch Mai, Hai Bà Trưng",
      "price": 2700000,
      "ward_name": "Phường Hai Bà Trưng",
      "address_detail": "Số 12 Bạch Mai, Phường Bạch Mai, Hà Nội",
      "area_size": 21,
      "bedrooms": 1,
      "bathrooms": 1,
      "has_ai_images": false,
      "thumbnail": "https://res.cloudinary.com/.../a.jpg",
      "similarity": 0.8593,
      "lexical_score": null,
      "distance_km": 1.24,
      "distance_text": "1,2 km",
      "distance_display": "1,2 km",
      "geo_source": "exact"
    }
  ]
}
```

`source`: `llm` | `llm+correction` | `rules`.

---

## 6.1. Lọc theo giới tính người thuê

Tin đăng (`Posts`) **không có cột giới tính**, nên bộ lọc này đọc câu chữ của tin:

- Câu hỏi được phân tích bởi `extractGenderIntent` (rule-based, ưu tiên hơn LLM):
  - `phòng cho nam`, `nam ở ghép`, `ưu tiên nam`, `cho 1 bạn nam` → `gender = "male"`
  - `phòng cho nữ`, `ưu tiên nữ thuê`, `ở ghép nữ` → `gender = "female"`
  - `nam nữ đều được`, `không giới hạn giới tính`, hoặc không nhắc tới → `null`
- Khi `gender = "male"`, SQL loại các tin có cụm **chỉ dành cho nữ**:
  `ưu tiên nữ`, `chỉ cho nữ`, `cho nữ thuê`, `nữ thuê`, `ở ghép nữ`, `bạn nữ`, `phòng nữ`, `con gái`
  (và ngược lại với `female`).
- So khớp trên `lower(immutable_unaccent(title || ' ' || content))` → bắt được cả tin viết không dấu.
- Cụm giới tính đã xử lý **không còn** nằm trong `unmatched_terms`.
- Nếu nới lỏng đến bước bỏ giới tính, `meta.relaxed` có `{field:"gender"}` và UI hiện
  "Đã bỏ yêu cầu về giới tính để có thêm kết quả".

Lưu ý: đây là lọc theo **câu chữ**, không phải thuộc tính có cấu trúc. Tin không ghi giới tính
vẫn được coi là phù hợp cho cả hai.

---

## 6. Cách đọc số tiếng Việt

Cài đặt trong `vn-extract.util.ts`, được kiểm thử tự động:

| Câu | Kết quả |
|---|---|
| `3 triệu`, `3tr`, `3 tr` | `price_max = 3.000.000` |
| `3 triệu rưỡi`, `3tr5`, `3 triệu 5` | `price_max = 3.500.000` |
| `3,5 triệu`, `3.5 triệu` | `price_max = 3.500.000` |
| `3.500.000`, `3 500 000`, `2.500.000đ` | `price_max = 3.500.000` / `2.500.000` |
| `300k`, `300 nghìn` | `price_max = 300.000` |
| `dưới 3 triệu`, `tối đa`, `không quá`, `đổ lại` | chỉ `price_max` |
| `trên 2 triệu`, `tối thiểu`, `trở lên` | chỉ `price_min` |
| `khoảng 2-3 triệu`, `từ 2 đến 3 triệu` | `price_min = 2tr`, `price_max = 3tr` |
| `từ 5 triệu đến 10 triệu`, `5tr đến 10tr` | `price_min = 5tr`, `price_max = 10tr` (đơn vị ở **cả hai** bên) |
| `từ 5 đến 10 triệu` | `price_min = 5tr`, `price_max = 10tr` (đơn vị chỉ ở bên phải) |
| `từ 500k đến 1 triệu` | `price_min = 500.000`, `price_max = 1.000.000` (đơn vị khác nhau) |
| `từ 5.000.000 đến 10.000.000` | `price_min/max` = 5tr / 10tr (số trần trụi ≥ 100.000) |
| `phòng 3 triệu` (không có từ định lượng) | `price_max = 3.000.000` (ngân sách) |
| `25m2`, `25 m²` | `area_min = 25` |
| `20-30m2`, `từ 10m2 đến 30m2`, `10 đến 30 m2` | `area_min`/`area_max` tương ứng |
| `cách Bách Khoa 2km`, `gần RMIT 500m` | **bán kính** 2 km / 0,5 km (không phải giá/diện tích) |
| `2 phòng ngủ`, `2pn` | `bedrooms = 2` |

Số được kẹp về khoảng hợp lý: giá `100.000 – 500.000.000`, diện tích `5 – 1000 m²`,
số phòng `1 – 20`, bán kính `0,3 – 10 km`. Nếu LLM trả `price_min > price_max` thì tự đảo.

> Lưu ý: `1km` từng bị đọc thành `1k = 1.000đ` (và `3-5km` thành 3.000–5.000đ).
> Đã sửa bằng cách bỏ qua đơn vị dính vào từ dài hơn (`k` + `m`), và `m`/`mét`
> chỉ là khoảng cách khi đứng sau "cách/bán kính/trong vòng".

> Khoảng hai đầu (`từ 5 triệu đến 10 triệu`, `từ 10m2 đến 30m2`): mỗi số mang
> đơn vị riêng, bên thiếu thì mượn bên kia. Trước đây `10m2 đến 30m2` bị đọc
> thành **2–30 m²** (số `2` trong `m2` bị coi là cận dưới) và `từ 5 triệu đến
> 10 triệu` chỉ còn `price_max = 5tr`. Đã sửa và thêm ca hồi quy trong
> `scripts/test-search.ts` (chạy `--with-search` còn kiểm tra mọi tin trả về nằm
> trong khoảng giá/diện tích đã lọc).

### Hậu kiểm LLM

Sau khi zod validate, `filters.service.ts` còn sửa:

- Số liệu LLM trả `null` mà luật tìm được → lấy của luật.
- `ward_name`/`district_name` LLM trả mà **không có trong DB** → bỏ (chống bịa).
- `amenities` → hợp của LLM và luật (luật bắt được cả khi LLM bỏ sót).
- `ward_name`/`district_name` → ưu tiên kết quả resolve từ DB.
- `location.radius_km`/`location.text` → ưu tiên kết quả của luật; text LLM trả
  vẫn phải **tra bảng** mới ra toạ độ.

Khi có sửa, `source = "llm+correction"` và lý do được ghi vào `extraction.notes`.

---

## 7. Chiến lược khi bộ lọc quá chặt

`hybrid-search.service.ts` thử lần lượt, dừng ngay khi có kết quả:

| Mức | Thay đổi | `meta.relaxed` |
|---|---|---|
| 0 | Đúng như trích xuất | `[]` |
| 1 | `price_max × 1.15` | `[{field:"price_max", from, to}]` |
| 2 | `price_max × 1.30` | như trên |
| 3 | **bán kính × 1.5** (tối đa 10 km) | thêm `{field:"radius_km", from, to}` |
| 4 | Bỏ lọc `amenities` | thêm `{field:"amenities"}` |
| 5 | Bỏ lọc giới tính (`gender`) | thêm `{field:"gender"}` |
| 6 | Bỏ lọc vị trí (`ward_ids`) | thêm `{field:"ward_id"}` |
| 7 | Bỏ giới hạn bán kính (vẫn trả `distance_km`) | thêm `{field:"radius_km", to:"không giới hạn"}` |

Khi đã nới, `meta.warnings` có câu giải thích để hiển thị lên UI, ví dụ:

> Không có kết quả đúng yêu cầu — đã nới: giá lên 1.3 triệu, bỏ lọc khu vực.

> Không có kết quả đúng yêu cầu — đã nới: bán kính lên 1,5 km, bỏ giới hạn bán kính.

---

## 8. Test

### Script 33 câu hỏi mẫu

```powershell
cd backend
npx tsx scripts/check-geo-data.ts             # dữ liệu toạ độ + bảng địa danh
npx tsx scripts/test-search.ts                # chỉ kiểm tra trích xuất (18 cũ + 15 geo)
npx tsx scripts/test-search.ts --with-search  # + chạy SQL/vector thật
npx tsx scripts/test-search.ts --verbose      # + in notes/fallback
npx tsx scripts/test-geo-search.ts            # parser bán kính + bất biến + độ phủ
npx tsx scripts/test-geo-search.ts --no-search
```

Kiểm chứng độc lập bằng Python (cần backend đang chạy):

```powershell
python tools/verify_geo_search.py --limit 20 --verbose
```

Kết quả hiện tại:

```
KẾT QUẢ: 33/33 PASS | schema lỗi: 0 | bịa phường: 0
KẾT QUẢ (geo): parser 21/21 | trích xuất 15/15 | tìm kiếm 15/15
Vi phạm bán kính: 0 | vi phạm độ phủ: 0 | tổng hit kiểm tra: 227
```

Script kiểm tra 4 thứ cho mỗi câu:
1. Bộ lọc parse lại được bằng zod (đúng schema).
2. `ward_name` nếu có phải tồn tại trong bảng `Wards` (không bịa).
3. Các giá trị kỳ vọng (giá, diện tích, tiện ích, phường/quận) khớp.
4. Với 15 câu geo: `geo_mode`, `radius_km`, `radius_source`, tên tâm khớp —
   và mọi kết quả có `distance_km <= bán kính`.

### Postman

Import `docs/postman/TroApp-Search.postman_collection.json` — 12 request kèm assertion
(trong đó 4 request cho bán kính).

---

## 9. Giới hạn hiện tại & việc tiếp theo

- **Chưa có LLM key** → mới chạy rule-based. Rule-based không hiểu được câu phức tạp
  ("phòng cho 2 nữ sinh, ưu tiên yên tĩnh, gần chợ") — chỉ bắt được số liệu và tiện ích.
  Bật LLM sẽ cải thiện phần `semantic_query` và `unmatched_terms`.
- **Chưa có BM25 / rerank**: vector là xếp hạng chính, trigram chỉ là fallback.
  Nếu cần chính xác hơn: lấy top-50 bằng vector rồi rerank bằng
  `immutable_unaccent` + `pg_trgm` (`similarity()`) hoặc cross-encoder.
- **Embedding service phải chạy riêng**. Nếu tắt, tìm kiếm vẫn hoạt động nhưng
  chuyển sang trigram và `meta.warnings` sẽ báo.
- **Chưa cache kết quả theo filter**. Với 2.045 tin thì không cần; khi dữ liệu lớn nên cache.
- **`ward_boost` là hằng số**. Có thể học trọng số từ log click sau này.
- **Phân trang**: `offset` tối đa 500. Kết quả đã nới lỏng chỉ có 1 trang
  (trang sau sẽ dùng bộ lọc gốc nên không khớp).
- **Bán kính**: xem hạn chế & độ chính xác toạ độ trong [GEO_SEARCH.md](./GEO_SEARCH.md).
