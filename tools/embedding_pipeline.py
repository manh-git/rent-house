"""
Pipeline sinh & lưu embedding ngữ nghĩa cho tin đăng phòng trọ.

Model: intfloat/multilingual-e5-small (384 chiều, đa ngôn ngữ, tiếng Việt OK)
Lưu trữ: PostgreSQL + pgvector (bảng "PostEmbeddings", index HNSW cosine).

BỐN ĐẶC ĐIỂM VẬN HÀNH:
  1. Chỉ lấy tin CHƯA có vector:  e.embedding IS NULL
     (kèm điều kiện nhúng lại khi đổi model: e.embedding_model <> model hiện tại)
  2. Xử lý theo lô:              --batch-size (mặc định 32)
  3. try/catch từng lô:          lỗi -> ghi log, rollback lô đó, chạy tiếp lô sau.
     Chạy lại không làm lại phần đã xong (keyset pagination theo post_id).
  4. Ghi "embedding_model":      biết vector nào cần nhúng lại khi đổi model.

Quy ước E5 (bắt buộc):
    - Tài liệu (tin đăng) -> tiền tố "passage: "
    - Câu truy vấn         -> tiền tố "query: "

Cách chạy:
    python tools/embedding_pipeline.py                    # chỉ tin chưa có vector
    python tools/embedding_pipeline.py --dry-run          # xem sẽ xử lý bao nhiêu
    python tools/embedding_pipeline.py --batch-size 32
    python tools/embedding_pipeline.py --limit 20
    python tools/embedding_pipeline.py --post-ids 1,2,3
    python tools/embedding_pipeline.py --rebuild          # nhúng lại toàn bộ
"""

import argparse
import hashlib
import os
import re
import sys
import time
import traceback
from datetime import datetime
from pathlib import Path
from urllib.parse import parse_qsl, urlencode, urlparse, urlunparse

import psycopg2
from psycopg2.extras import RealDictCursor, execute_batch

PROJECT_ROOT = Path(__file__).resolve().parent.parent
ENV_FILE = PROJECT_ROOT / "backend" / ".env"
LOG_DIR = PROJECT_ROOT / "logs"
LOG_FILE = LOG_DIR / "embedding_pipeline.log"

DEFAULT_MODEL = "intfloat/multilingual-e5-small"
DEFAULT_BATCH_SIZE = 32
PASSAGE_PREFIX = "passage: "
LOCAL_MODEL_DIR = PROJECT_ROOT / "models" / "multilingual-e5-small"


def resolve_model(model_name: str) -> str:
    """Ưu tiên model đã tải sẵn trong models/ (tránh lỗi SSL của proxy)."""
    if model_name in (DEFAULT_MODEL, "multilingual-e5-small") and LOCAL_MODEL_DIR.exists():
        return str(LOCAL_MODEL_DIR)
    return model_name


def log(message: str, also_print: bool = True) -> None:
    """Ghi log ra file (append) và stdout."""
    LOG_DIR.mkdir(parents=True, exist_ok=True)
    line = f"[{datetime.now():%Y-%m-%d %H:%M:%S}] {message}"
    with LOG_FILE.open("a", encoding="utf-8") as f:
        f.write(line + "\n")
    if also_print:
        print(message)


def get_vector_column_type(conn) -> str:
    """Lấy kiểu thực tế của cột embedding, ví dụ 'vector(384)'."""
    with conn.cursor() as cur:
        cur.execute(
            """
            SELECT format_type(atttypid, atttypmod)
            FROM pg_attribute
            WHERE attrelid = '"PostEmbeddings"'::regclass
              AND attname = 'embedding'
            """
        )
        row = cur.fetchone()
    if not row or not row[0]:
        raise SystemExit(
            'Không tìm thấy cột "embedding" trong bảng "PostEmbeddings". '
            "Hãy chạy migration trước: npx prisma migrate deploy"
        )
    return str(row[0])


def column_dim(column_type: str):
    m = re.search(r"\((\d+)\)", column_type)
    return int(m.group(1)) if m else None


# ---------------------------------------------------------------------------
# Đọc cấu hình
# ---------------------------------------------------------------------------
def read_env(path: Path) -> dict:
    """Đọc file .env đơn giản (KEY=VALUE, bỏ qua comment)."""
    values = {}
    if not path.exists():
        return values
    for line in path.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, _, value = line.partition("=")
        values[key.strip()] = value.strip().strip('"').strip("'")
    return values


def get_database_url() -> str:
    env = read_env(ENV_FILE)
    url = os.environ.get("DATABASE_URL") or env.get("DATABASE_URL")
    if not url:
        raise SystemExit("Không tìm thấy DATABASE_URL trong backend/.env")
    # psycopg2 không hiểu tham số riêng của Prisma (?schema=public)
    parsed = urlparse(url)
    allowed = {"sslmode", "channel_binding", "connect_timeout", "application_name"}
    query = [(k, v) for k, v in parse_qsl(parsed.query) if k in allowed]
    return urlunparse(parsed._replace(query=urlencode(query)))


# ---------------------------------------------------------------------------
# Câu truy vấn
# ---------------------------------------------------------------------------
# Điều kiện chọn tin:
#   - rebuild = true         -> lấy tất cả
#   - chưa có vector         -> e.embedding IS NULL
#   - vector của model khác  -> e.embedding_model IS DISTINCT FROM model
PENDING_CONDITION = """
    (
        %(rebuild)s::boolean
        OR e.embedding IS NULL
        OR e.embedding_model IS DISTINCT FROM %(model)s
    )
"""

FETCH_SQL = f"""
SELECT
    p.post_id,
    COALESCE(p.title, '')            AS title,
    COALESCE(p.content, '')          AS content,
    COALESCE(p.post_type, '')        AS post_type,
    COALESCE(a.detail, '')           AS address_detail,
    COALESCE(w.ward_name, '')        AS ward_name,
    r.original_price,
    r.discount_price,
    f.area_size,
    f.bedrooms,
    f.bathrooms,
    f.floors,
    f.has_wifi,
    f.has_air_con,
    f.has_parking,
    f.furnished,
    f.has_balcony,
    f.neighborhood_safety_score,
    e.embedding_id,
    e.embedding_model
FROM "Posts" p
JOIN "Rooms" r                ON r.room_id = p.room_id
LEFT JOIN "Addresses" a       ON a.address_id = r.address_id
LEFT JOIN "Wards" w           ON w.ward_id = a.ward_id
LEFT JOIN "RoomFeatures" f    ON f.room_id = r.room_id
LEFT JOIN "PostEmbeddings" e  ON e.post_id = p.post_id
WHERE p.post_id > %(last_id)s
  AND (%(post_ids)s::int[] IS NULL OR p.post_id = ANY(%(post_ids)s))
  AND {PENDING_CONDITION}
ORDER BY p.post_id
LIMIT %(batch_size)s;
"""

COUNT_SQL = f"""
SELECT COUNT(*) AS total
FROM "Posts" p
JOIN "Rooms" r                ON r.room_id = p.room_id
LEFT JOIN "PostEmbeddings" e  ON e.post_id = p.post_id
WHERE (%(post_ids)s::int[] IS NULL OR p.post_id = ANY(%(post_ids)s))
  AND {PENDING_CONDITION};
"""

UPSERT_SQL = """
INSERT INTO "PostEmbeddings"
    (post_id, embedding_model, dim, content_hash, embedding, created_at, updated_at)
VALUES (%s, %s, %s, %s, %s::vector, NOW(), NOW())
ON CONFLICT (post_id) DO UPDATE SET
    embedding_model = EXCLUDED.embedding_model,
    dim             = EXCLUDED.dim,
    content_hash    = EXCLUDED.content_hash,
    embedding       = EXCLUDED.embedding,
    updated_at      = NOW()
"""


def build_text(row: dict) -> str:
    """Ghép nội dung tin đăng thành văn bản giàu ngữ nghĩa."""
    parts = [row["title"], row["content"]]

    location = ", ".join(x for x in (row["address_detail"], row["ward_name"]) if x)
    if location:
        parts.append(f"Địa chỉ: {location}.")

    facts = []
    if row["area_size"]:
        facts.append(f"diện tích {float(row['area_size']):g} m2")
    if row["bedrooms"]:
        facts.append(f"{row['bedrooms']} phòng ngủ")
    if row["bathrooms"]:
        facts.append(f"{row['bathrooms']} phòng tắm")
    if row["floors"]:
        facts.append(f"tầng {row['floors']}")
    if facts:
        parts.append("Thông số: " + ", ".join(facts) + ".")

    price = row["discount_price"] or row["original_price"]
    if price:
        parts.append(f"Giá thuê {float(price) / 1_000_000:.1f} triệu đồng/tháng.")

    amenities = []
    if row["has_wifi"]:
        amenities.append("wifi")
    if row["has_air_con"]:
        amenities.append("điều hoà")
    if row["has_parking"]:
        amenities.append("chỗ để xe")
    if row["furnished"]:
        amenities.append("nội thất")
    if row["has_balcony"]:
        amenities.append("ban công")
    if amenities:
        parts.append("Tiện ích: " + ", ".join(amenities) + ".")

    if row["neighborhood_safety_score"]:
        parts.append(f"An ninh khu vực: {row['neighborhood_safety_score']}/5.")

    if row["post_type"]:
        parts.append(f"Loại tin: {row['post_type']}.")

    return "\n".join(p for p in parts if p and p.strip())


def content_hash(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


# ---------------------------------------------------------------------------
# Main
# ---------------------------------------------------------------------------
def main():
    for stream in (sys.stdout, sys.stderr):
        try:
            stream.reconfigure(encoding="utf-8")  # type: ignore[attr-defined]
        except Exception:  # noqa: BLE001
            pass

    parser = argparse.ArgumentParser(description="Sinh & lưu embedding cho tin đăng")
    parser.add_argument("--model", default=DEFAULT_MODEL)
    parser.add_argument("--batch-size", type=int, default=DEFAULT_BATCH_SIZE,
                        help=f"Số tin mỗi lô (mặc định {DEFAULT_BATCH_SIZE})")
    parser.add_argument("--limit", type=int, default=None, help="Số tin tối đa xử lý lần này")
    parser.add_argument("--post-ids", default=None, help="Danh sách post_id, ví dụ 1,2,3")
    parser.add_argument("--rebuild", action="store_true",
                        help="Nhúng lại toàn bộ (bỏ qua điều kiện embedding IS NULL)")
    parser.add_argument("--dry-run", action="store_true", help="Chỉ đếm, không gọi model")
    parser.add_argument("--device", default=None, help="cpu / cuda / mps")
    args = parser.parse_args()

    args.model = resolve_model(args.model)
    # Tên model lưu vào DB luôn là định danh chuẩn trên HuggingFace
    stored_model = DEFAULT_MODEL if args.model == str(LOCAL_MODEL_DIR) else args.model
    batch_size = max(1, args.batch_size)

    post_ids = None
    if args.post_ids:
        post_ids = [int(x) for x in args.post_ids.split(",") if x.strip().isdigit()]

    print("=" * 72)
    print("  PIPELINE SINH EMBEDDING TIN ĐĂNG")
    print("=" * 72)
    print(f"Model           : {stored_model}")
    print(f"Đường dẫn model : {args.model}")
    print(f"Batch size      : {batch_size}")
    print(f"Giới hạn        : {args.limit or 'không giới hạn'}")
    print(f"Rebuild         : {args.rebuild}")
    print(f"Dry run         : {args.dry_run}")
    print()

    # 1) Kết nối DB
    conn = psycopg2.connect(get_database_url())
    conn.autocommit = False
    print("[1/5] Đã kết nối PostgreSQL")

    # 2) Kiểm tra cột vector
    col_type = get_vector_column_type(conn)
    db_dim = column_dim(col_type)
    print(f'[2/5] Cột "PostEmbeddings.embedding" = {col_type}')

    # 3) Đếm số tin cần xử lý (WHERE embedding IS NULL / khác model)
    params = {"post_ids": post_ids, "rebuild": args.rebuild, "model": stored_model}
    with conn.cursor(cursor_factory=RealDictCursor) as cur:
        cur.execute(COUNT_SQL, params)
        pending = int(cur.fetchone()["total"])
    print(f"[3/5] Tin cần xử lý: {pending}")

    if pending == 0:
        print("\nTất cả tin đã có vector của model hiện tại. Dùng --rebuild để nhúng lại.")
        conn.close()
        return

    target = pending if args.limit is None else min(pending, args.limit)
    if args.dry_run:
        print(f"\n[dry-run] Sẽ xử lý {target} tin theo lô {batch_size}. Không gọi model.")
        conn.close()
        return

    # 4) Load model & kiểm tra số chiều khớp cột DB
    print("[4/5] Đang tải model ...")
    t0 = time.time()
    from sentence_transformers import SentenceTransformer

    model = SentenceTransformer(args.model, device=args.device)
    if hasattr(model, "get_embedding_dimension"):
        dim = int(model.get_embedding_dimension())
    else:
        dim = int(model.get_sentence_embedding_dimension())
    print(f"       Đã tải sau {time.time() - t0:.1f}s | chiều vector: {dim}")

    if db_dim is not None and db_dim != dim:
        raise SystemExit(
            f"\n❌ SAI SỐ CHIỀU: cột DB là vector({db_dim}) nhưng model sinh vector({dim}).\n"
            f"   Cần đổi cột trước khi chạy:\n"
            f'   ALTER TABLE "PostEmbeddings" ALTER COLUMN embedding TYPE vector({dim});\n'
            "   (sau đó tạo lại index HNSW)"
        )

    # 5) Xử lý theo lô: keyset pagination + try/catch từng lô
    print("[5/5] Đang sinh embedding ...")
    started = time.time()
    last_id = 0
    processed = 0
    succeeded = 0
    failed_batches = 0
    failed_rows = 0
    batch_no = 0

    while processed < target:
        current_batch = min(batch_size, target - processed)
        fetch_params = {
            "last_id": last_id,
            "post_ids": post_ids,
            "rebuild": args.rebuild,
            "model": stored_model,
            "batch_size": current_batch,
        }

        try:
            with conn.cursor(cursor_factory=RealDictCursor) as cur:
                cur.execute(FETCH_SQL, fetch_params)
                rows = cur.fetchall()
        except Exception as exc:  # noqa: BLE001
            log(f"LỖI TRUY VẤN lô (last_id={last_id}): {exc}")
            conn.rollback()
            failed_batches += 1
            break

        if not rows:
            break

        batch_no += 1
        last_id = rows[-1]["post_id"]
        processed += len(rows)
        ids = [r["post_id"] for r in rows]

        try:
            texts = [PASSAGE_PREFIX + build_text(r) for r in rows]
            vectors = model.encode(
                texts,
                batch_size=current_batch,
                normalize_embeddings=True,
                show_progress_bar=False,
                convert_to_numpy=True,
            )

            payload = []
            for row, text, vec in zip(rows, texts, vectors):
                literal = "[" + ",".join(f"{float(v):.7f}" for v in vec) + "]"
                payload.append((
                    row["post_id"],
                    stored_model,
                    dim,
                    content_hash(text),
                    literal,
                ))

            with conn.cursor() as cur:
                execute_batch(cur, UPSERT_SQL, payload, page_size=current_batch)
            conn.commit()

            succeeded += len(rows)
            elapsed = time.time() - started
            rate = succeeded / elapsed if elapsed > 0 else 0
            print(f"       Lô {batch_no}: {len(rows)} tin (id {ids[0]}..{ids[-1]}) "
                  f"| tổng {succeeded}/{target} | {rate:.2f} tin/s")

        except Exception as exc:  # noqa: BLE001
            # Lỗi 1 lô KHÔNG dừng pipeline: rollback lô này rồi chạy tiếp lô sau.
            conn.rollback()
            failed_batches += 1
            failed_rows += len(rows)
            log(f"LỖI LÔ {batch_no} (post_id {ids[0]}..{ids[-1]}, {len(rows)} tin): {exc}")
            log(traceback.format_exc().strip(), also_print=False)
            print(f"       Lô {batch_no}: LỖI -> đã ghi log, chạy tiếp "
                  f"({failed_batches} lô lỗi)")

    # Tổng kết
    with conn.cursor() as cur:
        cur.execute('SELECT COUNT(*) FROM "PostEmbeddings" WHERE embedding IS NOT NULL')
        total_vectors = cur.fetchone()[0]
        cur.execute(
            'SELECT COUNT(*) FROM "PostEmbeddings" WHERE embedding_model IS DISTINCT FROM %s',
            (stored_model,),
        )
        other_model = cur.fetchone()[0]
    conn.close()

    elapsed = time.time() - started
    print("\n" + "=" * 72)
    print("  HOÀN TẤT")
    print("=" * 72)
    print(f"Đã xử lý         : {processed} tin")
    print(f"Thành công       : {succeeded}")
    print(f"Lô lỗi           : {failed_batches} (ảnh hưởng {failed_rows} tin — đã ghi log)")
    print(f"Tổng vector DB   : {total_vectors}")
    print(f"Vector model khác: {other_model}")
    if elapsed > 0 and succeeded:
        print(f"Thời gian        : {elapsed:.1f}s ({succeeded / elapsed:.2f} tin/s)")
    if failed_batches:
        print("\n⚠️  Chạy lại lệnh cũ để xử lý tiếp các tin lỗi (tin đã xong sẽ được bỏ qua).")
        print(f"   Log: {LOG_FILE}")


if __name__ == "__main__":
    main()
