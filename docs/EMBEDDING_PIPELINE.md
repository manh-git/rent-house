# 🧠 PIPELINE EMBEDDING NGỮ NGHĨA CHO TIN ĐĂNG

> **Model:** `intfloat/multilingual-e5-small` (384 chiều, đa ngôn ngữ, hỗ trợ tiếng Việt)
> **Lưu trữ:** PostgreSQL 15 + **pgvector 0.8.7** (index HNSW, cosine)
> **Ngày:** 2026-10-24

---

## 1. Kiến trúc

```mermaid
flowchart LR
    A[("Posts + Rooms<br/>+ Features + Wards")] --> B[build_text]
    B --> C["passage: ..."]
    C --> D["E5-small<br/>(384d, normalized)"]
    D --> E[("PostEmbeddings<br/>vector(384)<br/>HNSW cosine")]
    Q["Câu truy vấn"] --> R["query: ..."]
    R --> S[E5-small]
    S --> T["ORDER BY embedding <=> query"]
    E --> T
    T --> U["Top-K tin đăng"]
```

## 2. Quy ước E5 (quan trọng)

Model E5 được huấn luyện với tiền tố bắt buộc:

| Loại | Tiền tố | Dùng ở |
|---|---|---|
| Tài liệu (tin đăng) | `passage: ` | `embedding_pipeline.py` |
| Câu truy vấn | `query: ` | `embedding_search.py` |

Thiếu tiền tố → chất lượng giảm rõ rệt. Vector được **chuẩn hoá L2** (`normalize_embeddings=True`) nên cosine similarity = tích vô hướng.

## 3. Nội dung được embed

Mỗi tin được ghép thành văn bản giàu ngữ nghĩa:

```
{title}
{content}
Địa chỉ: {address_detail}, {ward_name}.
Thông số: diện tích X m2, N phòng ngủ, M phòng tắm, tầng F.
Giá thuê X triệu đồng/tháng.
Tiện ích: wifi, điều hoà, chỗ để xe, nội thất, ban công.
An ninh khu vực: X/5.
Loại tin: rent.
```

## 4. Lược đồ dữ liệu

```prisma
model PostEmbeddings {
  embedding_id Int      @id @default(autoincrement())
  post_id      Int      @unique
  embedding_model String @default("intfloat/multilingual-e5-small")  // model đã sinh vector
  dim          Int      @default(384)
  content_hash String?                        // SHA-256 của text
  embedding    Unsupported("vector(384)")?    // pgvector
  created_at   DateTime @default(now())
  updated_at   DateTime @default(now())
  post         Posts    @relation(fields: [post_id], references: [post_id], onDelete: Cascade)
}
```

Migration: `prisma/migrations/20261024142000_add_post_embeddings/`
Index: `PostEmbeddings_embedding_hnsw_idx` — HNSW `m=16`, `ef_construction=64`, `vector_cosine_ops`.

## 5. Cách chạy

### 5.1 Tải model (một lần)

```bash
python tools/download_embedding_model.py
```
> Script dùng SSL verification tắt để vượt proxy MITM; model lưu ở `models/multilingual-e5-small` (~470 MB, đã nằm trong `.gitignore`).

### 5.2 Sinh & lưu embedding

```bash
# Chỉ xử lý tin CHƯA có vector (WHERE embedding IS NULL) + tin của model cũ
python tools/embedding_pipeline.py

# Xem trước số tin sẽ xử lý (không gọi model)
python tools/embedding_pipeline.py --dry-run

# Chạy lại toàn bộ
python tools/embedding_pipeline.py --rebuild

# Chọn tin cụ thể / giới hạn số lượng
python tools/embedding_pipeline.py --post-ids 1,2,3
python tools/embedding_pipeline.py --limit 20

# Đổi kích thước lô (mặc định 32)
python tools/embedding_pipeline.py --batch-size 32 --device cpu
```

**Cơ chế chọn tin:**

| Điều kiện | Ý nghĩa |
|---|---|
| `e.embedding IS NULL` | Tin chưa từng được nhúng |
| `e.embedding_model IS DISTINCT FROM '<model>'` | Vector do model khác sinh → cần nhúng lại |
| `--rebuild` | Bỏ qua cả hai điều kiện, nhúng lại tất cả |

> Đặt `HF_HUB_OFFLINE=1` nếu mạng có proxy chặn SSL — script tự dùng model cục bộ.

### 5.3 Tìm kiếm ngữ nghĩa

```bash
python tools/embedding_search.py "phòng gần trường đại học có ban công" --top-k 10
python tools/embedding_search.py "trọ giá rẻ cho sinh viên" --ward "Cầu Giấy" --price-max 4000000
python tools/embedding_search.py "căn hộ có điều hoà" --min-score 0.85
python tools/embedding_search.py "phòng yên tĩnh" --json      # 1 dòng JSON, dùng cho API
```

## 6. Kết quả thực nghiệm

### 6.1 Sinh embedding

| Chỉ số | Giá trị |
|---|---|
| Số tin xử lý | **152 / 152** |
| Chiều vector | 384 (khớp `vector(384)` trong DB) |
| Batch size mặc định | **32** |
| Tốc độ (CPU) | **~12.5 tin/s** |
| Thời gian (152 tin) | **12.2 s** |
| Vector NULL | 0 |
| Tin thiếu embedding | 0 |
| Model lưu trong DB | `intfloat/multilingual-e5-small` |

### 6.2 Chất lượng truy vấn

| Truy vấn | Top-1 | Điểm | Đánh giá |
|---|---|---|---|
| "nhà nguyên căn rộng cho gia đình nhiều phòng ngủ" | Nhà trọ nguyên căn 52m² (Nghĩa Đô) | 0.8628 | ✅ đúng loại |
| "căn hộ mini có điều hoà gần trung tâm" | Căn hộ mini 27m² (Ngọc Hà, gần Hồ Tây) | 0.8910 | ✅ đúng loại + vị trí |
| "phòng trọ yên tĩnh có ban công gần trường đại học" | Phòng trọ sinh viên (Yên Nghĩa) | 0.8902 | ✅ đúng ngữ nghĩa |
| "phòng có chỗ để xe máy" | Phòng trọ gác xép (Xuân Phương) | 0.8598 | ✅ |
| "phòng trọ giá rẻ cho sinh viên" + lọc Cầu Giấy, ≤4tr | Phòng khép kín 21m² (Cầu Giấy, 4.0tr) | 0.8658 | ✅ filter chính xác |

**Phân biệt ngữ nghĩa:** truy vấn "nhà nguyên căn" trả về 3/3 tin `Nhà trọ nguyên căn` (52–68m², 9.6–10.1tr), không lẫn phòng trọ nhỏ → model phân biệt tốt loại hình.

## 7. Vận hành

### 7.1 Cập nhật khi tin thay đổi

`content_hash` (SHA-256) được lưu lại để tham chiếu, nhưng **điều kiện chọn tin** là:

```sql
e.embedding IS NULL OR e.embedding_model IS DISTINCT FROM '<model hiện tại>'
```

- Chỉ nhúng tin chưa có vector → chạy lại **không làm lại phần đã xong**.
- Đổi model → các vector mang `embedding_model` cũ tự động được nhúng lại.

### 7.2 Xử lý lỗi theo lô

Mỗi lô được bọc `try/except` riêng:

| Tình huống | Hành vi |
|---|---|
| 1 lô lỗi (DB, dữ liệu, hết bộ nhớ…) | `ROLLBACK` lô đó → ghi `logs/embedding_pipeline.log` → chạy tiếp lô sau |
| Lỗi truy vấn | Ghi log, dừng an toàn (không thể xác định lô tiếp theo) |
| Chạy lại sau lỗi | Tin đã nhúng xong được bỏ qua nhờ điều kiện `embedding IS NULL` |

Kết quả kiểm thử có chủ đích (gắn constraint tạm làm mọi INSERT thất bại):

```
Tin cần xử lý: 5
Lô 1: LỖI -> đã ghi log, chạy tiếp (1 lô lỗi)
Lô 2: LỖI -> đã ghi log, chạy tiếp (2 lô lỗi)
Lô 3: LỖI -> đã ghi log, chạy tiếp (3 lô lỗi)
Lô lỗi: 3 (ảnh hưởng 5 tin — đã ghi log)
```

Gỡ constraint và chạy lại:

```
Tin cần xử lý: 5
Lô 1: 2 tin (id 148..149) | Lô 2: 2 tin (id 150..151) | Lô 3: 1 tin (id 152..152)
Thành công: 5 | Lô lỗi: 0 | Tổng vector DB: 152
```

### 7.3 Kiểm tra khi đổi model

Đánh dấu 1 dòng là `old-model-v1` → `--dry-run` báo:

```
[3/5] Tin cần xử lý: 1
```

Chạy thật → nhúng lại đúng 1 tin, `Vector model khác: 0`.

### 7.4 Cron / hook

- Sau khi tạo/sửa post → `python tools/embedding_pipeline.py --post-ids <id>`
- Hoặc cron 10 phút/lần: pipeline tự bỏ qua tin đã có vector.

### 7.5 Đo hiệu năng index

Với 152 dòng Postgres sẽ chọn sequential scan; từ ~10k dòng HNSW mới có lợi. Có thể kiểm tra:

```sql
SET enable_seqscan = off;
EXPLAIN ANALYZE
SELECT post_id FROM "PostEmbeddings"
ORDER BY embedding <=> (SELECT embedding FROM "PostEmbeddings" LIMIT 1)
LIMIT 10;
```

## 8. Tự động nhúng khi có tin mới (2026-11-04)

Trước đây phải chạy `python tools/embedding_pipeline.py` bằng tay sau mỗi lần thêm tin.
Nay backend tự làm việc đó.

### 8.1 Ba đường kích hoạt

| Đường | Mã | Khi nào |
|---|---|---|
| Tạo tin | `createPostRoom` → `schedulePostEmbedding(post_id)` | Ngay sau khi transaction tạo tin commit |
| Sửa tin | `updatePostRoom` → `schedulePostEmbedding(post_id)` | Nội dung/giá/tiện ích đổi (bỏ qua nếu `content_hash` không đổi) |
| Cron | `cron.schedule('*/5 * * * *')` → `syncPostEmbeddings()` | Nhặt tin bị lỡ (service tắt lúc đăng tin) + quét luân phiên tin cũ |

Module: `backend/src/search/post-embedding.service.ts`.

### 8.2 Cơ chế

1. Dựng lại đúng văn bản như `build_text()` của pipeline Python
   (tiêu đề, nội dung, địa chỉ, thông số, giá, tiện ích, an ninh, loại tin).
2. `content_hash = SHA-256("passage: " + text)` — **có tiền tố**, giống pipeline,
   nên hash do backend sinh trùng khớp hash cũ trong DB (đã kiểm chứng 60/60 tin).
3. Nếu hash trùng và đúng model → **bỏ qua**, không gọi model.
4. Ngược lại gọi `POST /embed` của embedding service (`prefix: "passage"`) rồi
   upsert `PostEmbeddings` bằng `Prisma.sql` với `::vector`.
5. Hàng đợi trong tiến trình: gọi `schedulePostEmbedding()` trả về ngay (≈5ms),
   việc nhúng chạy nền. Lỗi không làm hỏng request đăng tin.

### 8.3 Chạy bù bằng tay

```bash
cd backend
npm run embed:reindex                              # nhúng tin còn thiếu (tối đa 1000)
npm run embed:reindex -- --limit 500
npm run embed:reindex -- --limit 2100 --verify-all # kiểm tra lại toàn bộ hash
```

### 8.4 Cấu hình

| Biến | Mặc định | Ý nghĩa |
|---|---|---|
| `EMBEDDING_SERVICE_URL` | `http://127.0.0.1:8010` | Địa chỉ FastAPI service |
| `EMBEDDING_TIMEOUT_MS` | `5000` | Timeout luồng đọc (tìm kiếm) |
| `EMBEDDING_INDEX_TIMEOUT_MS` | `15000` | Timeout luồng ghi (nhúng tin) |
| `EMBEDDING_AUTO_INDEX` | `true` | `false` = tắt tự động nhúng + tắt cron |

Nếu service tắt, việc đăng tin **vẫn thành công**; cron sẽ nhúng bù khi service bật lại.

### 8.5 Kiểm tra sức khỏe

`GET /search/health` trả thêm khối `embedding_index`:

```json
{ "posts": 2045, "indexed": 2045, "pending": 0,
  "model_mismatch": 0, "model": "intfloat/multilingual-e5-small", "auto_index": true }
```

### 8.6 Kiểm thử

```bash
node --env-file=.env --import tsx scripts/test-auto-embedding.ts    # parity + queue + sync
node --env-file=.env --import tsx scripts/test-post-embedding-e2e.ts # tạo tin thật -> có vector
```

`embedding_service.py` có warm-up nền (`EMBEDDING_WARMUP=false` để tắt) nên request
đầu tiên không còn phải chờ ~150s nạp model.

## 9. Giới hạn đã biết

| Vấn đề | Ghi chú |
|---|---|
| SSL proxy | HuggingFace bị chặn chứng chỉ → tải model thủ công bằng `download_embedding_model.py`, đặt `HF_HUB_OFFLINE=1` |
| CPU-only | torch 2.13.0+cpu; ~12.5 tin/s là đủ cho dữ liệu hiện tại |
| Fine-tune | **Chưa làm** (theo yêu cầu) — sẽ cần cặp (query, positive/negative) |
| API realtime | Mỗi lần gọi CLI phải load model ~13s → cần FastAPI giữ model trong RAM nếu muốn mở endpoint |

## 10. Hướng phát triển

1. ~~**FastAPI embedding service** giữ model trong RAM~~ ✅ đã có (`tools/embedding_service.py`, cổng 8010).
2. **Fine-tune** E5-small trên dữ liệu (query thực tế của người dùng ↔ tin đúng) dùng `MultipleNegativesRankingLoss`.
3. **Hybrid search**: kết hợp BM25/pg_trgm + vector, rerank bằng cross-encoder.
4. **Đánh giá**: xây bộ test 50–100 cặp (query, post_id đúng) → đo Recall@10, MRR.
