# Tìm kiếm theo bán kính (geo search)

> Trạng thái: đã chạy end-to-end trên dữ liệu thật (2.045 tin).
> Kết quả kiểm thử: **15/15 câu geo PASS, 0 vi phạm bán kính, 0 lệch khoảng cách**.

---

## 1. Nguyên tắc cốt lõi

**LLM chỉ trích TÊN địa điểm và BÁN KÍNH. Toạ độ do code tra bảng.**

Vì sao: LLM sinh toạ độ nghe rất hợp lý (`21.0057, 105.8430`) nhưng thường lệch
vài km, và lỗi này không thể phát hiện bằng mắt. Bảng tra viết tay thì kiểm chứng
được từng điểm một.

```
"phòng gần Bách Khoa bán kính 3km dưới 3 triệu"
   ↓ parser quy tắc + LLM (chỉ trả text + radius_km, KHÔNG có lat/lng)
{ location: { text: "bach khoa", radius_km: 3, mode: "radius" }, price_max: 3000000 }
   ↓ resolve địa điểm → toạ độ (bảng tra)
center = (21.0055, 105.8436), radius = 3 km
   ↓ SQL: lọc giá/tiện ích + hộp bao + haversine
   ↓ xếp hạng: 0.8 × vector + 0.2 × gần (0.4/0.6 nếu chỉ hỏi vị trí)
   ↓ trả distance_km + geo_source cho từng tin
```

---

## 2. Dữ liệu toạ độ

Toạ độ nằm ở `Addresses.lat/lng` (không phải `Posts`) — đúng schema sẵn có.

| Nguồn tin | `geo_source` | Sai số |
|---|---|---|
| Crawl từ nguồn ngoài (`Posts.external_id` dạng số) | `exact` | vài chục mét |
| Sinh từ CSV (`external_id` null, lấy tâm phường ± jitter) | `ward_centroid` | ~0,5–1 km |
| Người dùng tạo trong app (ghim toạ độ) | `exact` (mặc định) | vài chục mét |

Kiểm tra dữ liệu (đã chạy trên DB hiện tại):

```sql
SELECT COUNT(*) AS total,
       COUNT(latitude) AS has_geo,
       MIN(latitude), MAX(latitude), MIN(longitude), MAX(longitude)
FROM "Addresses";
```

Kết quả thực tế: **2.045/2.045 tin có toạ độ**, `1.393 exact + 652 ward_centroid`,
không có `(0,0)`, không có toạ độ ngoài khung Hà Nội (`20.5–21.4`, `105.2–106.2`).

Kiểm tra lại bất cứ lúc nào bằng script:

```powershell
cd backend
npx tsx scripts/check-geo-data.ts --verbose
```

Script kiểm tra: tỷ lệ có toạ độ, toạ độ rác, phân bố `geo_source`, phường chưa có
tâm, và toàn bộ bảng địa danh (toạ độ trong khung + alias không trùng).

Với 2.045 tin chưa cần PostGIS: haversine thuần SQL là đủ. Migration
`20261121000000_add_address_geo_source` thêm cột `geo_source` + index `(lat, lng)`.

---

## 3. Bảng địa danh

`backend/src/search/landmark-map.ts` chứa **50 địa danh** kèm:

```ts
{ name: 'Đại học Bách Khoa Hà Nội',
  keys: ['bach khoa', 'dai hoc bach khoa', 'hust', 'dhbk'],
  kind: 'university',
  lat: 21.0055, lng: 105.8436,
  ward_id: 23, ward_name: 'Phường Bạch Mai' }
```

- Toạ độ tra **Nominatim (OpenStreetMap) ngày 2026-11-21**, mỗi điểm một lần,
  đối chiếu lại với địa chỉ thực tế. Các trường hợp Nominatim trả sai
  (Việt Đức ở Đắk Lắk, Vincom Bà Triệu ở Bạc Liêu, Chợ Mơ ở ngoại thành...)
  đã được tra lại bằng tên đường/số nhà.
- Bao phủ: 18 trường đại học, 4 bệnh viện, 14 địa danh trung tâm, 9 khu đô thị /
  toà nhà, 5 bến xe & sân bay.
- **Quận không ghi cứng toạ độ**: `ward-lookup.ts` lấy trung bình tâm các phường
  thuộc quận (`DISTRICT_WARD_IDS`), đúng như thiết kế.
- **Phường**: tâm phường = `AVG(lat), AVG(lng)` của các `Addresses` thuộc phường
  (cache 10 phút). Bỏ toạ độ rác trước khi tính.

Khớp tên:

1. Alias chính xác (bỏ dấu, lowercase, khớp theo ranh giới từ).
2. Nếu không khớp: **trigram similarity** trong bộ nhớ, ngưỡng `> 0.5`
   (cùng họ thuật toán với `pg_trgm` nhưng không cần round-trip DB cho từng từ).
3. Địa chỉ cụ thể ("số 1 Đại Cồ Việt") **ngoài phạm vi**: chưa geocode, và
   tuyệt đối không gọi dịch vụ ngoài trong mỗi truy vấn.

---

## 4. Bán kính hay phường?

| Câu | Chế độ |
|---|---|
| "phòng ở Cầu Giấy" | **ward** — lọc cứng `ward_id IN (...)` như trước |
| "phòng ở quận Cầu Giấy" | **ward** — expand thành danh sách phường của quận |
| "phòng gần Bách Khoa" | **radius** — mặc định 3 km |
| "cách RMIT 2km" | **radius** — đúng 2 km |
| "bán kính 5km quanh Mỹ Đình" | **radius** — đúng 5 km |

Từ khoá kích hoạt bán kính: `gần`, `quanh`, `xung quanh`, `lân cận`, `cách`,
`bán kính`, `trong vòng`, `khu vực`, `sát`, `cạnh`, `đối diện`,
hoặc có số kèm `km`.

Ở chế độ radius, **không** lọc cứng theo phường: khoảng cách đã chính xác hơn.
Nếu địa danh không tra được -> **không lọc bán kính**, ghi vào
`filters.unmatched_terms` và trả cảnh báo (tránh lọc chết).

---

## 5. Trích bán kính (các bẫy đã xử lý)

Cài đặt tại `backend/src/search/geo.util.ts` → `parseRadiusKm`.

| Câu | Kết quả | Ghi chú |
|---|---|---|
| `gần Bách Khoa` | `null` → mặc định **3 km**, `radius_source: "default"` | |
| `cách RMIT 500m` | **0,5 km** | `m` sau "cách" là khoảng cách |
| `trong vòng 1,5 km` | **1,5 km** | dấu phẩy thập phân |
| `3-5km` | **5 km** | khoảng -> lấy cận **trên** |
| `phòng 25m2` | **không** phải bán kính | `m2`/`m²`/`m vuông` là diện tích |
| `phòng 30m gần Bách Khoa` | **không** phải bán kính | "m" trần trụi = diện tích |
| `phòng 30m cách Bách Khoa 2km` | **2 km** | quét tất cả, bỏ "30m" rồi lấy "2km" |
| `2 cây số` | **2 km** | cách nói miệng |
| `12km` | **10 km** | chặn trần |
| `100m` | **0,3 km** | chặn sàn |

Quy tắc `m`/`mét`: chỉ là khoảng cách khi đứng sau `cách`, `bán kính`,
`trong vòng`, `dưới`, `tối đa` trong ~40 ký tự trước số. `km` không nhập nhằng.

Ngoài ra `parseArea` được sửa để **không** đọc `cách RMIT 500m` thành
`area_min = 500` (dùng chung hàm kiểm tra ngữ cảnh khoảng cách).

---

## 6. Phần LLM

Schema gửi LLM (`filter.schema.ts`) có thêm:

```json
"location": {
  "text": "tên địa điểm người dùng nhắc đến, chưa chuẩn hoá, null nếu không có",
  "radius_km": "số km nếu người dùng nói rõ, null nếu không",
  "mode": "radius | ward | none"
}
```

Quy tắc trong system prompt:

- **Không trả `latitude`/`longitude`** — schema không có trường đó.
- Không bịa địa danh không xuất hiện trong câu.
- `mode = "radius"` chỉ khi có từ khoá khoảng cách hoặc số km.
- "30m", "25m2", "m vuông" là diện tích, không phải bán kính.

Parser quy tắc chạy **trước** và thắng ở các trường số; LLM chỉ lấp chỗ parser
chưa hiểu. Mọi `location.text` LLM trả về vẫn phải **tra bảng** mới ra toạ độ.

---

## 7. Truy vấn SQL và xếp hạng

`hybrid-search.service.ts` dùng CTE `MATERIALIZED` để vector so sánh trên đúng
tập đã lọc (tránh chỉ mục HNSW trả thiếu khi có `WHERE`):

```sql
WITH cand AS MATERIALIZED (
  SELECT p."post_id", ..., ad."geo_source",
         6371 * 2 * ASIN(SQRT(
           POWER(SIN(RADIANS(ad."lat"::float8 - $1) / 2), 2) +
           COS(RADIANS($1)) * COS(RADIANS(ad."lat"::float8)) *
           POWER(SIN(RADIANS(ad."lng"::float8 - $2) / 2), 2)
         )) AS km
  FROM "Posts" p
  JOIN "Rooms" r ON ...
  JOIN "Addresses" ad ON ...
  WHERE ad."lat"::float8 BETWEEN $1 - $3/111.0 AND $1 + $3/111.0   -- hộp bao
    AND ad."lng"::float8 BETWEEN ...                                -- dùng index
    AND 6371 * 2 * ASIN(...) <= $3                                  -- điều kiện thật
    AND COALESCE(r."discount_price", r."original_price") <= $4
)
SELECT *, 1 - (e."embedding" <=> $5) AS similarity
FROM cand c
LEFT JOIN "PostEmbeddings" e ON e."post_id" = c."post_id"
ORDER BY (1 - w) * similarity + w * (1 - km / $3) DESC
LIMIT 10;
```

Trọng số:

| Biến môi trường | Mặc định | Khi nào |
|---|---|---|
| `SEARCH_GEO_DISTANCE_WEIGHT` | `0.2` | câu có cả mô tả tự do |
| `SEARCH_GEO_LOCATION_ONLY_WEIGHT` | `0.6` | câu **chỉ** hỏi vị trí ("gần Bách Khoa") |

"Chỉ hỏi vị trí" được nhận diện bằng cách bỏ tên địa danh, số + đơn vị, từ dừng
(`phòng`, `gần`, `cách`...) rồi xem còn token có nghĩa nào không
(`extraction.location_only`).

Khi embedding service tắt, xếp hạng bằng trigram + khoảng cách — không chết.

---

## 8. Nới lỏng khi rỗng

Thứ tự (dừng ngay khi có kết quả):

1. `price_max × 1.15`
2. `price_max × 1.30`
3. **bán kính × 1.5** (tối đa 10 km)
4. bỏ tiện ích
5. **bỏ giới hạn bán kính** — vẫn tính `distance_km` để UI hiển thị "cách X km"

Response có `meta.relaxed` và `geo.relaxed` (chỉ các bước liên quan bán kính):

```json
{
  "geo": {
    "mode": "radius",
    "center": { "name": "Sân bay Quốc tế Nội Bài", "lat": 21.2189, "lng": 105.8045 },
    "radius_km": 1,
    "radius_source": "explicit",
    "relaxed": [
      { "field": "radius_km", "from": "1", "to": "1.5" },
      { "field": "radius_km", "from": "1.5", "to": "không giới hạn" }
    ]
  }
}
```

UI nên báo: *"Không có phòng trong 1 km, đang hiện trong 1,5 km"* hoặc
*"Không có phòng trong 1 km, đang hiện các tin xa hơn"*.

---

## 9. Response

```json
{
  "code": 1000,
  "query": "phòng gần Bách Khoa dưới 3 triệu",
  "filters": {
    "price_max": 3000000,
    "location": { "text": "bach khoa", "radius_km": null, "mode": "radius" },
    "unmatched_terms": []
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
    "distance_weight": 0.6,
    "relaxed": []
  },
  "extraction": {
    "source": "rules",
    "location_only": true,
    "landmark_hints": [ ... ]
  },
  "meta": { "total": 10, "limit": 10, "offset": 0, "vector_used": true, "warnings": [] },
  "data": [
    {
      "post_id": 1992,
      "title": "Chung cư mini ...",
      "price": 2300000,
      "ward_name": "Phường Bạch Mai",
      "distance_km": 0.28,
      "distance_text": "280 m",
      "distance_display": "khoảng 280 m",
      "geo_source": "ward_centroid"
    }
  ]
}
```

Hiển thị khoảng cách:

- Dưới 1 km: **"850 m"** (`distance_text`).
- Từ 1 km: **"1,2 km"**.
- Tin có `geo_source = "ward_centroid"`: dùng `distance_display` -> **"khoảng 850 m"**
  (sai số 0,5–1 km). Với bán kính 3–5 km vẫn chấp nhận được.

---

## 10. Nối UI (client)

Màn hình chính `client/app/(main)/index.tsx` gọi `/search` khi người dùng gõ ≥ 2 ký tự:

```
gõ câu (debounce 400ms)
  ↓ client/store/search.service.ts  → GET /search?q=...&limit=10&offset=...
  ↓ (kèm bộ lọc UI: price_max, area_min, has_wifi...)
  ↓
SearchSummary   → "Trong bán kính 3 km quanh Đại học Bách Khoa Hà Nội (mặc định)"
                → "Không có phòng trong 3 km — đang hiện các tin xa hơn"
                → "Chưa lọc được: gác xép, nuôi mèo"
SearchResultCard → ảnh, giá, diện tích, số phòng, địa chỉ
                 → "cách 1,2 km" (exact) / "khoảng 850 m · ước tính theo phường"
```

Chi tiết triển khai:

- **Không có `q`** → vẫn dùng danh sách cũ (`/post_room/getlistpost`) như trước.
- **Có `q`** → thay danh sách bằng kết quả `/search`; bộ lọc trong modal được
  truyền thành tham số tường minh (`price_max`, `area_min`, `has_wifi`...).
- **Phân trang**: `limit=10`, `offset=(page-1)*10`. Trang > 1 **không nới lỏng**
  bộ lọc để tránh trùng/thiếu kết quả. Khi `meta.relaxed` khác rỗng, kết quả chỉ
  có 1 trang (`searchHasMore = false`).
- **Bỏ kết quả cũ**: mỗi lần câu đổi, kết quả cũ bị xoá và có cờ `pending`;
  phản hồi của câu cũ bị bỏ qua bằng `requestId` (tránh race khi LLM chậm).
- **Khoảng cách**: `SearchResultCard` tự thêm "cách " cho `exact`, giữ "khoảng "
  cho `ward_centroid`, kèm nhãn "ước tính theo phường".
- **Nới lỏng**: `SearchSummary` hiển thị đủ các bước đã nới:
  bán kính ("đang hiện các tin xa hơn"), giá ("đã mở rộng đến 3,9 triệu"),
  tiện ích, khu vực — để người dùng hiểu vì sao kết quả khác yêu cầu.
- **Rỗng**: gợi ý thử địa danh quen thuộc (Bách Khoa, Hồ Gươm, Mỹ Đình…).

Đã kiểm tra trực tiếp trên bản web (`expo export --platform web`):
nhập "quanh sân bay Nội Bài 1km" → hiện đúng dải cảnh báo và khoảng cách
("cách 4,8 km", "khoảng 6,3 km · ước tính theo phường"), sắp xếp gần nhất trước.

Client dùng typed service [search.service.ts](/C:/Users/TDG/project2/client/store/search.service.ts)
nên response sai hình dạng sẽ bị TypeScript bắt ngay.

---

## 11. Kiểm thử

### TypeScript (33 câu, tất định)

```powershell
cd backend
npx tsx scripts/check-geo-data.ts       # kiểm tra dữ liệu toạ độ + bảng địa danh
npx tsx scripts/test-search.ts          # 18 câu cũ + 15 câu geo
npx tsx scripts/test-geo-search.ts      # parser + trích xuất + tìm kiếm thật
npx tsx scripts/test-geo-search.ts --no-search   # không cần DB
```

`test-geo-search.ts` kiểm tra:

- 15 ca parser thuần (`25m2`, `30m`, `3-5km`, `cây số`, chặn sàn/trần...).
- 15 câu gắn nhãn: `mode`, `radius_km`, `radius_source`, tên tâm.
- **Bất biến 100%**: mọi kết quả có `distance_km <= bán kính` (kể cả sau nới lỏng,
  dùng bán kính đã nới).
- **Độ phủ**: khi số tin hợp lệ ≤ `limit`, API phải trả đủ, so với một truy vấn
  SQL đếm độc lập.

Kết quả hiện tại:

```
KẾT QUẢ: parser 21/21 | trích xuất 15/15 | tìm kiếm 15/15
Vi phạm bán kính: 0 | vi phạm độ phủ: 0 | tổng hit kiểm tra: 227
```

### Python (kiểm chứng độc lập)

```powershell
# cần backend đang chạy
python tools/verify_geo_search.py --limit 20 --verbose
```

Script gọi API thật rồi:

1. Tự tính lại haversine từ toạ độ trong `Addresses` (công thức riêng, không dùng code TS).
2. So sánh với `distance_km` API trả (dung sai 0,05 km).
3. Kiểm tra `geo_source` và `distance_display` khớp DB.
4. Đếm độc lập số tin hợp lệ để kiểm tra độ phủ.
5. Kiểm tra **phân trang**: trang 1 (`offset=0`) và trang 2 (`offset=10`) không trùng nhau.

Kết quả hiện tại:

```
KẾT QUẢ: 15/15 câu PASS | 227 kết quả kiểm tra | phân trang: PASS
Vi phạm bán kính: 0 | lệch khoảng cách: 0 | sai geo_source: 0 | thiếu kết quả: 0
```

### Postman

`docs/postman/TroApp-Search.postman_collection.json` có thêm 4 request geo
(mặc định 3 km, tường minh 500 m, bẫy 25m2, địa danh lạ) kèm assertion.

---

## 11. File liên quan

| File | Vai trò |
|---|---|
| `backend/src/search/geo.util.ts` | Haversine, parse bán kính, format khoảng cách, trọng số |
| `backend/src/search/geo-resolver.ts` | Resolve text → tâm (chỉ từ bảng tra) |
| `backend/src/search/landmark-map.ts` | 50 địa danh + toạ độ + alias + trigram |
| `backend/src/search/ward-lookup.ts` | Tâm phường/quận từ DB (cache 10 phút) |
| `backend/src/search/filter.schema.ts` | Schema `location` (không có toạ độ) |
| `backend/src/search/filters.service.ts` | Ghép rules + LLM, chốt `geo_mode` |
| `backend/src/search/hybrid-search.service.ts` | SQL hộp bao + haversine + xếp hạng |
| `backend/prisma/migrations/20261121000000_add_address_geo_source` | `geo_source` + index |
| `backend/scripts/geo-cases.ts` | 15 câu gắn nhãn dùng chung |
| `backend/scripts/check-geo-data.ts` | Kiểm tra chất lượng dữ liệu toạ độ |
| `backend/scripts/test-geo-search.ts` | Test parser + bất biến + độ phủ |
| `tools/verify_geo_search.py` | Kiểm chứng độc lập qua API + SQL |
| `client/store/search.service.ts` | Client gọi `/search` (typed) |
| `client/components/SearchResultCard.tsx` | Thẻ kết quả + khoảng cách |
| `client/components/SearchSummary.tsx` | Dải thông tin bán kính / nới lỏng |
| `client/app/(main)/index.tsx` | Màn hình chính: browse ↔ tìm kiếm ngữ nghĩa |

---

## 13. Hạn chế & việc tiếp theo

- **Sai số tâm phường 0,5–1 km** với tin sinh từ CSV. Đã có `geo_source` để UI
  nói "khoảng" và để đánh giá tách riêng hai nhóm.
- **Chưa geocode địa chỉ cụ thể** ("số 1 Đại Cồ Việt"). Nếu cần: geocode có cache,
  không gọi dịch vụ ngoài trong mỗi truy vấn.
- **Bảng 50 địa danh** phủ các điểm phổ biến; địa danh mới cần thêm tay (có kiểm chứng).
- **Bản đồ chưa vẽ vòng bán kính**: API đã trả `geo.center` + `geo.radius_km`;
  `OSMMapView` chỉ cần thêm `MapView.Circle`.
- Trọng số 0,8/0,2 (và 0,4/0,6) là điểm khởi đầu; nên chỉnh bằng dữ liệu click.
