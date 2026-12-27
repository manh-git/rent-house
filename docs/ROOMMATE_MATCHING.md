# Tìm bạn ở ghép (Roommate Matching)

Tính năng ghép bạn ở chung bằng **ngữ nghĩa + lọc cứng**, dựng theo cùng kiến trúc
với tìm kiếm phòng trọ (`docs/HYBRID_SEARCH.md`).

---

## 1. Vì sao cần

Tìm trọ chỉ cần lọc theo giá/diện tích. Tìm **bạn ở ghép** thì quyết định phụ thuộc
vào những thứ không có cột trong DB:

- "mình nuôi mèo, cần bạn yêu động vật"
- "làm việc tại nhà nên cần yên tĩnh ban ngày"
- "sinh viên, ít ở nhà, chỉ cần chỗ ngủ sạch sẽ"

Những cụm này không lọc cứng được nhưng lại là yếu tố quyết định. Vì vậy:

| Loại điều kiện | Cách xử lý |
|---|---|
| Giới tính, ngân sách, tuổi, khu vực | **Lọc cứng** bằng SQL (`WHERE`) |
| Thói quen, tính cách, lối sống | **Xếp hạng** bằng cosine similarity trên embedding |

## 2. Mô hình dữ liệu

### 2.1 Hồ sơ (`RoommateRequests`)

Bổ sung các cột (migration `20261104120000_add_roommate_matching`):

| Cột | Kiểu | Ý nghĩa |
|---|---|---|
| `gender` | TEXT? | Giới tính **của người đăng**: `male` \| `female` \| `other` |
| `age` | INT? | Tuổi người đăng (16–80) |
| `preferred_gender` | TEXT? | Giới tính người đăng **muốn ở ghép**: `male` \| `female` \| `other` \| `any` |
| `occupation` | TEXT? | Nghề nghiệp |
| `move_in_date` | TIMESTAMP? | Dự kiến vào ở |
| `is_active` | BOOLEAN | Hồ sơ còn đang tìm bạn (mặc định `true`) |
| `source` | TEXT | `app` \| `seed` |

> Phân biệt `gender` và `preferred_gender` rất quan trọng: người tìm nêu
> "tìm bạn nữ" thì hồ sơ phải **là nữ** *và* hồ sơ đó **chấp nhận** người nữ.

Các cột sẵn có vẫn dùng: `title`, `budget`, `min_age`, `max_age`, `habits`, `ward_id`, `room_id`.

### 2.2 Embedding (`RoommateEmbeddings`)

```prisma
model RoommateEmbeddings {
  request_id      Int      @unique
  embedding_model String   @default("intfloat/multilingual-e5-small")
  dim             Int      @default(384)
  content_hash    String?
  embedding       Unsupported("vector(384)")?
  request         RoommateRequests @relation(onDelete: Cascade)
}
```

Index HNSW cosine: `m = 16`, `ef_construction = 64`.

## 3. Văn bản dùng để nhúng

`buildRoommateProfileText()` ghép hồ sơ thành văn bản giàu ngữ nghĩa:

```
Nữ sinh viên năm 3 tìm bạn nữ ở ghép gần ĐH Quốc gia
Hồ sơ tìm bạn ở ghép.
Người đăng: Nữ, 20 tuổi, Sinh viên ĐH Quốc gia Hà Nội.
Ngân sách 2.0 triệu đồng/tháng.
Khu vực mong muốn: Phường Cầu Giấy.
Muốn ở ghép với người giới tính nữ, tuổi 18-25.
Dự kiến vào ở: 04/11/2026.
Thói quen sinh hoạt: ... (mô tả tự do).
```

Quy ước E5 giống pipeline phòng trọ:

- Hồ sơ: `passage: ` + text (do embedding service thêm)
- Câu truy vấn: `query: ` + text
- `content_hash = SHA-256("passage: " + text)` — **băm trên chuỗi đã có tiền tố**

## 4. Luồng hoạt động

```mermaid
flowchart TD
    A[Client gõ câu tự nhiên] --> B[extractRoommateFilters - rule-based]
    B --> C{Bộ lọc cứng}
    C --> D[SQL WHERE: gender, budget, age, ward]
    D --> E[ORDER BY embedding <=> query_vector]
    E --> F{Có kết quả?}
    F -- Không --> G[Nới lỏng: budget +15%, +30%, tuổi ±5, bỏ khu vực]
    G --> D
    F -- Có --> H[Trả hits + similarity]
    C -.Không có vector.-> I[Fallback trigram pg_trgm]
```

### 4.1 Trích xuất bộ lọc (rule-based, ~1ms)

`extractRoommateFilters(q)`:

| Tín hiệu | Cách đọc | Ví dụ |
|---|---|---|
| Giới tính | Từ khoá + ngữ cảnh | "bạn **nữ**", "**nam** giới", "con trai" |
| Ngân sách | Dùng chung `parseVietnameseMoney` | "dưới 3 triệu", "2tr5", "2 triệu rưỡi" |
| Tuổi | Regex khoảng đơn | "20-25 tuổi", "dưới 25 tuổi", "trên 20" |
| Khu vực | `resolveLocation` (chỉ lọc cứng khi nêu rõ phường/quận) | "phường Cầu Giấy", "quận Đống Đa" |
| Thói quen | Danh sách từ khoá → `unmatched_terms` | "nuôi mèo", "không hút thuốc", "yên tĩnh" |

**Chống nhầm:** địa danh được "che" trước khi dò giới tính, nên
"Quận **Nam** Từ Liêm" không bị hiểu là giới tính nam.

### 4.2 Nới lỏng khi rỗng

| Mức | Thay đổi |
|---|---|
| 1 | `budget_max × 1.15` |
| 2 | `budget_max × 1.30` |
| 3 | Tuổi ± 5 |
| 4 | Bỏ lọc khu vực |

Mỗi mức ghi vào `meta.relaxed` để client hiển thị "đã nới gì".

## 5. API

### 5.1 `GET /roommate-match`

| Tham số | Mô tả |
|---|---|
| `q` | Câu tự nhiên (tuỳ chọn) |
| `limit` | 1–50 (mặc định 10) |
| `gender` | Ghi đè giới tính hồ sơ cần tìm |
| `me_gender` | Giới tính **của bạn** → lọc hồ sơ chấp nhận giới tính này |
| `budget_min`, `budget_max` | Ngân sách (VND) |
| `age_min`, `age_max` | Tuổi |
| `ward_id` | Phường cụ thể |
| `exclude_user_id` | Loại hồ sơ của chính mình |

```bash
curl "http://127.0.0.1:3000/roommate-match?q=tìm%20bạn%20nữ%20ở%20ghép%20dưới%203%20triệu,%20sạch%20sẽ&limit=5"
```

```json
{
  "code": 1000,
  "filters": { "gender": "female", "budget_max": 3000000, "accepts_gender": "female" },
  "meta": { "total": 5, "vector_used": true, "embedding_ms": 59, "db_ms": 45, "took_ms": 108, "relaxed": [], "warnings": [] },
  "data": [
    { "request_id": 11, "title": "Nữ sinh viên năm 3 tìm bạn nữ ở ghép gần ĐH Quốc gia",
      "gender": "female", "age": 20, "budget": 2000000, "ward_name": "Phường Cầu Giấy",
      "similarity": 0.909, "lexical_score": null }
  ]
}
```

### 5.2 `GET /roommate-match/similar/:requestId?limit=10`

Hồ sơ tương tự một hồ sơ đã có — dùng vector đã lưu, không cần embedding câu hỏi.
Dùng cho mục "Người tương tự" ở màn hình chi tiết.

### 5.3 `GET /roommate-match/health`

```json
{
  "embedding": { "ok": true, "url": "http://127.0.0.1:8010", "detail": "ok | ... | dim=384" },
  "embedding_index": { "profiles": 25, "indexed": 25, "pending": 0, "model_mismatch": 0, "auto_index": true }
}
```

### 5.4 `POST /roommate-match/reindex`

Chạy bù embedding. Body: `{ "missing_limit": 100, "verify_limit": 0 }`.

## 6. Tự động nhúng

Giống pipeline tin đăng — không phải chạy tay:

| Đường | Cơ chế |
|---|---|
| Tạo hồ sơ | `createRoommate` → `scheduleRoommateEmbedding(request_id)` |
| Sửa hồ sơ | `updateRoommate` → nhúng lại; bỏ qua nếu `content_hash` không đổi |
| Cron 5 phút | `syncRoommateEmbeddings()` nhặt hồ sơ `is_active` bị lỡ |
| Khởi động server | Chạy bù 1 lần sau 15s |

Service tắt thì **tạo/sửa hồ sơ vẫn thành công**; cron nhúng bù khi service bật lại.

## 7. Cấu hình

Dùng chung biến môi trường với embedding tin đăng:

| Biến | Mặc định |
|---|---|
| `EMBEDDING_SERVICE_URL` | `http://127.0.0.1:8010` |
| `EMBEDDING_INDEX_TIMEOUT_MS` | `15000` |
| `EMBEDDING_AUTO_INDEX` | `true` (`false` = tắt cả hook lẫn cron) |

## 8. Chạy thử

```bash
# 1. Embedding service (giữ model trong RAM)
python tools/embedding_service.py

# 2. Seed 23 hồ sơ mẫu (đa dạng giới tính/tuổi/khu vực/thói quen)
cd backend
npx tsx scripts/seed-roommate-profiles.ts --clean

# 3. Kiểm thử
node --env-file=.env --import tsx scripts/test-roommate-match.ts
```

Kết quả mong đợi: **25/25 PASS** (5 ca trích xuất, 3 ca index, 14 ca matching, 3 ca similar).

Mẫu câu để thử:

- `tìm bạn nữ ở ghép dưới 3 triệu, sạch sẽ, không hút thuốc`
- `tìm bạn nam ở ghép quận Cầu Giấy, đi làm văn phòng, thích yên tĩnh`
- `cần người ở ghép có nuôi mèo, thích động vật`
- `sinh viên ở ghép giá rẻ dưới 2 triệu`
- `người đi làm thuê căn hộ cao cấp trên 5 triệu, có gym`

## 9. Kết quả đo

| Chỉ số | Giá trị |
|---|---|
| Hồ sơ seed | 23 (+2 có sẵn) |
| Nhúng | 25/25, 0 lỗi |
| Độ trễ có vector | 69–108 ms (embedding 59–66 ms + DB 8–45 ms) |
| Độ trễ lần đầu (LLM không dùng ở đây) | ~500 ms khi service vừa khởi động |
| Similar top-1 (nữ sinh viên) | 0.953 — đúng "sinh viên nữ gần đại học" |

## 10. Lưu ý & giới hạn

- **Chỉ metadata, không đọc nội dung ảnh** — hồ sơ không có ảnh nên không liên quan.
- **`is_active=false` bị loại khỏi cả index lẫn tìm kiếm.** Đóng hồ sơ thay vì xoá
  sẽ giữ được dữ liệu lịch sử.
- **Hồ sơ không ghi giới tính** sẽ không xuất hiện khi có lọc giới tính
  (tránh gợi ý sai). Muốn thấy, bỏ lọc giới tính hoặc cập nhật hồ sơ.
- **Client cũ gửi "Nam"/"Nữ"** vẫn hoạt động: backend chuẩn hoá qua `GENDER_ALIASES`
  và migration `20261104120200_normalize_roommate_genders` đã chuyển dữ liệu cũ.
- Matching hiện **rule-based, không dùng LLM** để trích xuất: các trường lọc hẹp,
  mẫu câu rõ, và độ trễ ~1ms quan trọng hơn cho UX gõ tới đâu lọc tới đó.
- **Chống trùng theo `title`** chỉ áp dụng cho seed; hồ sơ thật không bị chặn.

## 11. Hướng phát triển

1. **Hai chiều**: hiện tại chỉ so hồ sơ với câu hỏi. Có thể tính thêm
   "độ hợp nhau" giữa 2 hồ sơ (đối xứng) bằng trung bình cosine 2 chiều.
2. **Học từ hành vi**: ai nhắn cho ai → tín hiệu để fine-tune E5.
3. **Rerank**: cross-encoder trên top-20 để tăng độ chính xác.
4. **Đánh giá**: bộ test (câu hỏi, request_id đúng) → đo Recall@10 / MRR.
