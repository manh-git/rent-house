"""Kiểm tra nhanh chất lượng CSV tin đăng sinh ra (dùng nội bộ).

Chạy:
    python tools/check_rental_csv.py
    python tools/check_rental_csv.py data/rental_listings_hanoi_500.csv
"""

import collections
import csv
import sys
import unicodedata
from pathlib import Path

DEFAULT_CSV = Path(__file__).resolve().parent.parent / "data" / "rental_listings_hanoi_500.csv"
ENV_FILE = Path(__file__).resolve().parent.parent / "backend" / ".env"

CENTRAL = set(range(1, 34))
INNER_SUBURB = set(range(48, 57)) | {67, 68, 69, 70, 92}


def no_diacritic(text: str) -> str:
    text = text.replace("đ", "d").replace("Đ", "D")
    nfd = unicodedata.normalize("NFD", text)
    return "".join(ch for ch in nfd if unicodedata.category(ch) != "Mn").lower()


def read_db_url():
    for line in ENV_FILE.read_text(encoding="utf-8", errors="ignore").splitlines():
        if line.strip().startswith("DATABASE_URL="):
            return line.split("=", 1)[1].strip().strip('"').strip("'")
    return None


def ward_id_map():
    import psycopg2

    dsn = read_db_url().split("?")[0]
    conn = psycopg2.connect(dsn)
    try:
        with conn.cursor() as cur:
            cur.execute('SELECT ward_name, ward_id FROM "Wards"')
            return dict(cur.fetchall())
    finally:
        conn.close()


def tier(ward_id: int) -> str:
    if ward_id in CENTRAL:
        return "noi thanh"
    if ward_id in INNER_SUBURB:
        return "can noi"
    return "ngoai thanh"


def main() -> None:
    csv_path = Path(sys.argv[1]) if len(sys.argv) > 1 else DEFAULT_CSV
    rows = list(csv.DictReader(csv_path.open(encoding="utf-8-sig")))
    print(f"File: {csv_path}")
    texts = [no_diacritic(r["title"] + " " + r["content"]) for r in rows]

    print(f"rows: {len(rows)} | unique titles: {len({r['title'] for r in rows})} "
          f"| wards: {len({r['ward_name'] for r in rows})}")

    print("\n--- từ khoá ---")
    for kw in ["bach khoa", "keangnam", "ho tay", "gac xep", "nuoi meo", "chung chu",
               "gio giac tu do", "ban cong", "noi that", "wifi", "dieu hoa", "cho de xe"]:
        print(f"   {kw:18s}: {sum(1 for t in texts if kw in t):3d}")

    print("\n--- ban công: boolean vs văn bản ---")
    bal_true = sum(1 for r in rows if r["has_balcony"] == "true")
    bal_text = sum(1 for t in texts if "ban cong" in t)
    print(f"   has_balcony=true: {bal_true} | bài có chữ 'ban cong': {bal_text}")

    print("\n--- phân bố theo khu vực ---")
    wmap = ward_id_map()
    counts = collections.Counter(tier(wmap[r["ward_name"]]) for r in rows)
    for key in ["noi thanh", "can noi", "ngoai thanh"]:
        print(f"   {key:12s}: {counts[key]:3d}")

    print("\n--- phân bố giá ---")
    buckets = collections.Counter()
    for r in rows:
        p = int(r["discount_price"])
        if p < 2_000_000:
            buckets["<2tr"] += 1
        elif p < 3_000_000:
            buckets["2-3tr"] += 1
        elif p < 5_000_000:
            buckets["3-5tr"] += 1
        elif p < 8_000_000:
            buckets["5-8tr"] += 1
        else:
            buckets[">=8tr"] += 1
    for key in ["<2tr", "2-3tr", "3-5tr", "5-8tr", ">=8tr"]:
        print(f"   {key:8s}: {buckets[key]:3d}")

    print("\n--- 6 ví dụ đa dạng giọng ---")
    seen = set()
    for r in rows:
        t = r["title"]
        style = ("upper" if t.isupper() else
                 "emoji" if any(ord(c) > 0x2500 for c in t) else
                 "no_diacritic" if no_diacritic(t) == t.lower() and " " in t and
                 not any(c in t for c in "ăâđêôơưáàảãạ") else
                 "abbrev" if "P trọ" in t or "P." in t else "formal")
        if style in seen:
            continue
        seen.add(style)
        print(f"   [{style:13s}] {t[:78]}")


if __name__ == "__main__":
    main()
