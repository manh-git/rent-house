"""
Tìm kiếm ngữ nghĩa tin đăng bằng embedding (pgvector + E5).

Quy ước E5: câu truy vấn dùng tiền tố "query: ".

Cách chạy:
    python tools/embedding_search.py "phòng gần trường đại học có ban công"
    python tools/embedding_search.py "trọ giá rẻ cho sinh viên" --top-k 10
    python tools/embedding_search.py "căn hộ có điều hoà" --ward "Cầu Giấy" --price-max 5000000
    python tools/embedding_search.py "phòng yên tĩnh" --min-score 0.75
"""

import argparse
import json
import os
import sys
from pathlib import Path
from urllib.parse import parse_qsl, urlencode, urlparse, urlunparse

import psycopg2
from psycopg2.extras import RealDictCursor

PROJECT_ROOT = Path(__file__).resolve().parent.parent
ENV_FILE = PROJECT_ROOT / "backend" / ".env"
DEFAULT_MODEL = "intfloat/multilingual-e5-small"
QUERY_PREFIX = "query: "
LOCAL_MODEL_DIR = PROJECT_ROOT / "models" / "multilingual-e5-small"


def resolve_model(model_name: str) -> str:
    """Ưu tiên model đã tải sẵn trong models/."""
    if model_name in (DEFAULT_MODEL, "multilingual-e5-small") and LOCAL_MODEL_DIR.exists():
        return str(LOCAL_MODEL_DIR)
    return model_name


def read_env(path: Path) -> dict:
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


SEARCH_SQL = """
SELECT
    p.post_id,
    p.title,
    w.ward_name,
    COALESCE(r.discount_price, r.original_price) AS price,
    f.area_size,
    1 - (e.embedding <=> %(vec)s::vector) AS score
FROM "PostEmbeddings" e
JOIN "Posts" p        ON p.post_id = e.post_id
JOIN "Rooms" r        ON r.room_id = p.room_id
LEFT JOIN "Addresses" a ON a.address_id = r.address_id
LEFT JOIN "Wards" w    ON w.ward_id = a.ward_id
LEFT JOIN "RoomFeatures" f ON f.room_id = r.room_id
WHERE (%(ward)s::text IS NULL OR w.ward_name ILIKE %(ward)s)
  AND (%(price_max)s::numeric IS NULL
       OR COALESCE(r.discount_price, r.original_price) <= %(price_max)s)
ORDER BY e.embedding <=> %(vec)s::vector
LIMIT %(top_k)s;
"""


def format_price(price) -> str:
    if price is None:
        return "?"
    return f"{float(price) / 1_000_000:.1f} tr"


def main():
    for stream in (sys.stdout, sys.stderr):
        try:
            stream.reconfigure(encoding="utf-8")  # type: ignore[attr-defined]
        except Exception:  # noqa: BLE001
            pass

    parser = argparse.ArgumentParser(description="Tìm kiếm ngữ nghĩa tin đăng")
    parser.add_argument("query", help="Câu truy vấn tiếng Việt")
    parser.add_argument("--top-k", type=int, default=10)
    parser.add_argument("--model", default=DEFAULT_MODEL)
    parser.add_argument("--device", default=None)
    parser.add_argument("--ward", default=None, help="Lọc theo phường (ILIKE)")
    parser.add_argument("--price-max", type=float, default=None, help="Giá tối đa (VND)")
    parser.add_argument("--min-score", type=float, default=None, help="Chỉ in kết quả >= điểm này")
    parser.add_argument("--json", action="store_true", help="Xuất JSON (dùng để tích hợp API)")
    args = parser.parse_args()
    args.model = resolve_model(args.model)

    # Chế độ JSON: không in log, chỉ in 1 dòng JSON ra stdout
    log = (lambda *a, **k: None) if args.json else print

    log("=" * 80)
    log(f"  TRUY VẤN: {args.query}")
    log("=" * 80)
    from sentence_transformers import SentenceTransformer

    model = SentenceTransformer(args.model, device=args.device)
    vec = model.encode(
        [QUERY_PREFIX + args.query],
        normalize_embeddings=True,
        convert_to_numpy=True,
        show_progress_bar=False,
    )[0]
    literal = "[" + ",".join(f"{float(v):.7f}" for v in vec) + "]"

    # 2) Tìm trong pgvector
    conn = psycopg2.connect(get_database_url())
    try:
        with conn.cursor(cursor_factory=RealDictCursor) as cur:
            cur.execute(SEARCH_SQL, {
                "vec": literal,
                "top_k": args.top_k,
                "ward": f"%{args.ward}%" if args.ward else None,
                "price_max": args.price_max,
            })
            rows = cur.fetchall()
    finally:
        conn.close()

    if not rows:
        if args.json:
            print(json.dumps({"query": args.query, "results": []}, ensure_ascii=False))
        else:
            print("Không tìm thấy kết quả phù hợp.")
        return

    if args.json:
        out = [
            {
                "post_id": r["post_id"],
                "title": r["title"],
                "ward_name": r["ward_name"],
                "price": float(r["price"]) if r["price"] is not None else None,
                "area_size": float(r["area_size"]) if r["area_size"] is not None else None,
                "score": round(float(r["score"]), 4),
            }
            for r in rows
            if args.min_score is None or float(r["score"]) >= args.min_score
        ]
        print(json.dumps({"query": args.query, "results": out}, ensure_ascii=False))
        return

    shown = 0
    for i, row in enumerate(rows, 1):
        score = float(row["score"])
        if args.min_score is not None and score < args.min_score:
            continue
        shown += 1
        area = f"{float(row['area_size']):g}m²" if row["area_size"] else "?m²"
        print(f"\n{i:2d}. [{score:.4f}] {row['title']}")
        print(f"    {row['ward_name'] or '?'} | {area} | {format_price(row['price'])}/tháng | post_id={row['post_id']}")

    print(f"\nHiển thị {shown}/{len(rows)} kết quả.")


if __name__ == "__main__":
    main()
