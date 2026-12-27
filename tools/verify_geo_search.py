"""
Kiểm chứng ĐỘC LẬP tính năng tìm theo bán kính.

Vì sao cần script riêng: nếu chỉ kiểm tra bằng chính code TypeScript thì một lỗi
công thức haversine sẽ "tự đồng ý với chính nó". Script này:
  1. Gọi API /search thật.
  2. Tự tính lại khoảng cách từ toạ độ trong bảng Addresses (công thức riêng).
  3. So sánh distance_km API trả với khoảng cách tự tính.
  4. Đếm độc lập số tin hợp lệ (bán kính + giá) để kiểm tra độ phủ.
  5. Kiểm tra 100% kết quả có distance_km <= bán kính.

Chạy:
    cd c:\\Users\\TDG\\project2
    python tools/verify_geo_search.py
    python tools/verify_geo_search.py --base-url http://127.0.0.1:3000 --limit 20

Yêu cầu: backend đang chạy + psycopg2 đã cài.
"""

from __future__ import annotations

import argparse
import json
import math
import sys
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

PROJECT_ROOT = Path(__file__).resolve().parent.parent
ENV_FILE = PROJECT_ROOT / "backend" / ".env"

# Windows console mặc định cp1252 -> in tiếng Việt sẽ lỗi. Ép UTF-8.
if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
if hasattr(sys.stderr, "reconfigure"):
    sys.stderr.reconfigure(encoding="utf-8", errors="replace")

# Bộ câu hỏi gắn nhãn — nguồn chuẩn: backend/scripts/geo-cases.ts
# (giữ bản sao ở đây để phép kiểm chứng không phụ thuộc code TypeScript)
GEO_CASES = [
    ("phòng gần Bách Khoa dưới 3 triệu", "radius", 3.0),
    ("cách RMIT 500m", "radius", 0.5),
    ("3-5km quanh Mỹ Đình", "radius", 5.0),
    ("phòng 25m2 gần Bách Khoa", "radius", 3.0),
    ("phòng 30m cách Bách Khoa 2km", "radius", 2.0),
    ("phòng ở Cầu Giấy", "ward", None),
    ("gần địa danh không có trong bảng", "none", None),
    ("bán kính 1km quanh Hồ Gươm", "radius", 1.0),
    ("phòng trong vòng 2 km quanh Keangnam", "radius", 2.0),
    ("phòng gần đại học Bách Khoa cho sinh viên", "radius", 3.0),
    ("phòng quanh chợ Hôm 1,5km", "radius", 1.5),
    ("phòng cách bến xe Giáp Bát 3km", "radius", 3.0),
    ("phòng gần Hồ Tây dưới 5 triệu", "radius", 3.0),
    ("phòng gần Times City 2km có wifi", "radius", 2.0),
    ("phòng ở quận Cầu Giấy", "ward", None),
]

TOLERANCE_KM = 0.05
EARTH_RADIUS_KM = 6371.0


def read_database_url() -> str:
    """Đọc DATABASE_URL trong backend/.env (bỏ ?schema=public)."""
    if not ENV_FILE.exists():
        raise SystemExit(f"Không thấy {ENV_FILE}")

    for line in ENV_FILE.read_text(encoding="utf-8", errors="ignore").splitlines():
        line = line.strip()
        if line.startswith("DATABASE_URL="):
            value = line.split("=", 1)[1].strip().strip('"').strip("'")
            return value.split("?")[0]

    raise SystemExit("Không đọc được DATABASE_URL trong backend/.env")


def haversine_km(lat1: float, lng1: float, lat2: float, lng2: float) -> float:
    p1 = math.radians(lat1)
    p2 = math.radians(lat2)
    dp = math.radians(lat2 - lat1)
    dl = math.radians(lng2 - lng1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * EARTH_RADIUS_KM * math.asin(min(1.0, math.sqrt(a)))


def fetch_json(url: str) -> dict:
    with urllib.request.urlopen(url, timeout=30) as response:
        return json.loads(response.read().decode("utf-8"))


def main() -> int:
    parser = argparse.ArgumentParser(description="Kiểm chứng độc lập tìm theo bán kính")
    parser.add_argument("--base-url", default="http://127.0.0.1:3000")
    parser.add_argument("--limit", type=int, default=20)
    parser.add_argument("--verbose", action="store_true")
    args = parser.parse_args()

    try:
        import psycopg2
    except ImportError:
        raise SystemExit("Thiếu psycopg2. Cài: pip install psycopg2-binary")

    conn = psycopg2.connect(read_database_url())
    conn.set_session(readonly=True)

    total_hits = 0
    distance_errors = 0
    source_errors = 0
    coverage_errors = 0
    radius_violations = 0
    case_failures = 0

    print("=" * 96)
    print(f"Đối chiếu độc lập với API {args.base_url} (limit={args.limit})")
    print("=" * 96)

    try:
        for query, expected_mode, expected_radius in GEO_CASES:
            url = f"{args.base_url}/search?" + urllib.parse.urlencode(
                {"q": query, "limit": args.limit}
            )
            try:
                payload = fetch_json(url)
            except (urllib.error.URLError, json.JSONDecodeError) as exc:
                print(f"\nFAIL | {query}\n     không gọi được API: {exc}")
                case_failures += 1
                continue

            geo = payload.get("geo") or {}
            mode = geo.get("mode")
            radius = geo.get("radius_km")
            center = geo.get("center")
            relaxed = geo.get("relaxed") or []
            hits = payload.get("data") or []

            problems: list[str] = []

            if mode != expected_mode:
                problems.append(f"mode: mong {expected_mode}, nhận {mode}")

            if expected_radius is not None:
                if radius != expected_radius:
                    problems.append(f"radius_km: mong {expected_radius}, nhận {radius}")
                if not center:
                    problems.append("thiếu tâm bán kính")

            if mode != "radius":
                ok = not problems
                if not ok:
                    case_failures += 1
                print(f"\n{'PASS' if ok else 'FAIL'} | {query}\n     mode={mode}")
                for problem in problems:
                    print(f"     LỖI: {problem}")
                continue

            allowed_radius = radius or 0.0
            radius_dropped = any(r.get("field") == "radius_km" and r.get("to") == "không giới hạn"
                                 for r in relaxed)
            for step in relaxed:
                if step.get("field") == "radius_km" and step.get("to") not in (None, "không giới hạn"):
                    allowed_radius = max(allowed_radius, float(step["to"]))

            lat = float(center["lat"])
            lng = float(center["lng"])

            # Kiểm tra từng kết quả bằng toạ độ đọc trực tiếp từ DB
            post_ids = [int(hit["post_id"]) for hit in hits]
            if post_ids:
                with conn.cursor() as cur:
                    cur.execute(
                        """
                        SELECT p."post_id", ad."lat"::float8, ad."lng"::float8, ad."geo_source"
                        FROM "Posts" p
                        JOIN "Rooms" r ON r."room_id" = p."room_id"
                        JOIN "Addresses" ad ON ad."address_id" = r."address_id"
                        WHERE p."post_id" = ANY(%s)
                        """,
                        (post_ids,),
                    )
                    coords = {row[0]: row for row in cur.fetchall()}
            else:
                coords = {}

            for hit in hits:
                total_hits += 1
                post_id = int(hit["post_id"])
                row = coords.get(post_id)
                if row is None:
                    distance_errors += 1
                    problems.append(f"post {post_id} không có toạ độ trong DB")
                    continue

                _, db_lat, db_lng, db_source = row
                independent_km = haversine_km(lat, lng, db_lat, db_lng)
                api_km = hit.get("distance_km")

                if api_km is None:
                    distance_errors += 1
                    problems.append(f"post {post_id} thiếu distance_km")
                elif abs(float(api_km) - independent_km) > TOLERANCE_KM:
                    distance_errors += 1
                    problems.append(
                        f"post {post_id}: API {api_km} km, tự tính {independent_km:.3f} km"
                    )

                if api_km is not None and not radius_dropped and float(api_km) > allowed_radius + 1e-9:
                    radius_violations += 1
                    problems.append(
                        f"post {post_id}: {api_km} km > bán kính {allowed_radius} km"
                    )

                if hit.get("geo_source") != db_source:
                    source_errors += 1
                    problems.append(
                        f"post {post_id}: geo_source API={hit.get('geo_source')} DB={db_source}"
                    )

                # Nhãn hiển thị: tâm phường phải có tiền tố "khoảng"
                display = hit.get("distance_display")
                text = hit.get("distance_text")
                if text is not None:
                    expected_display = f"khoảng {text}" if db_source == "ward_centroid" else text
                    if display != expected_display:
                        source_errors += 1
                        problems.append(
                            f"post {post_id}: distance_display='{display}', "
                            f"mong '{expected_display}'"
                        )

            # Độ phủ: bỏ qua khi đã nới bán kính (tập kết quả khác tập "đúng yêu cầu")
            if not relaxed:
                price_max = (payload.get("filters") or {}).get("price_max")
                with conn.cursor() as cur:
                    cur.execute(
                        """
                        SELECT COUNT(*)::int
                        FROM "Posts" p
                        JOIN "Rooms" r ON r."room_id" = p."room_id"
                        JOIN "Addresses" ad ON ad."address_id" = r."address_id"
                        WHERE 6371 * 2 * ASIN(SQRT(
                                POWER(SIN(RADIANS(ad."lat"::float8 - %s) / 2), 2) +
                                COS(RADIANS(%s)) * COS(RADIANS(ad."lat"::float8)) *
                                POWER(SIN(RADIANS(ad."lng"::float8 - %s) / 2), 2)
                              )) <= %s
                          AND (%s::float8 IS NULL
                               OR COALESCE(r."discount_price", r."original_price")::float8 <= %s)
                        """,
                        (lat, lat, lng, allowed_radius, price_max, price_max),
                    )
                    eligible = cur.fetchone()[0]

                if eligible <= args.limit and eligible != len(hits):
                    coverage_errors += 1
                    problems.append(
                        f"độ phủ: SQL độc lập={eligible}, API trả={len(hits)}"
                    )

            ok = not problems
            if not ok:
                case_failures += 1

            print(
                f"\n{'PASS' if ok else 'FAIL'} | {query}\n"
                f"     tâm={center['name']} ({lat:.4f}, {lng:.4f}) | bán kính={radius} km"
                f"{' (đã nới)' if relaxed else ''} | {len(hits)} kết quả"
            )
            for problem in problems:
                print(f"     LỖI: {problem}")
            if args.verbose:
                for hit in hits[:5]:
                    print(
                        f"       - {hit.get('distance_text') or hit.get('distance_km')} | "
                        f"{hit.get('geo_source')} | {(hit.get('title') or '')[:55]}"
                    )
            if radius_dropped:
                print("     (đã bỏ giới hạn bán kính vì không có kết quả — không kiểm tra khoảng cách)")
    finally:
        conn.close()

    # ── Kiểm tra phân trang: trang 1 và trang 2 không trùng nhau ──
    paging_query = "phòng gần Bách Khoa dưới 3 triệu"
    paging_errors = 0
    try:
        page1 = fetch_json(
            f"{args.base_url}/search?"
            + urllib.parse.urlencode({"q": paging_query, "limit": 10, "offset": 0})
        )
        page2 = fetch_json(
            f"{args.base_url}/search?"
            + urllib.parse.urlencode({"q": paging_query, "limit": 10, "offset": 10})
        )
        ids1 = {int(hit["post_id"]) for hit in page1.get("data") or []}
        ids2 = {int(hit["post_id"]) for hit in page2.get("data") or []}
        overlap = ids1 & ids2
        radius = (page1.get("geo") or {}).get("radius_km")
        outside = [
            hit["post_id"]
            for hit in (page2.get("data") or [])
            if hit.get("distance_km") is not None
            and hit["distance_km"] > (radius or 10**9) + 1e-9
        ]
        paging_ok = not overlap and not outside
        if not paging_ok:
            paging_errors += 1
        print(
            f"\n{'PASS' if paging_ok else 'FAIL'} | phân trang (offset 0 vs 10)\n"
            f"     trang 1: {len(ids1)} tin | trang 2: {len(ids2)} tin | trùng: {len(overlap)}"
        )
        if outside:
            print(f"     LỖI: {len(outside)} tin trang 2 ngoài bán kính")
    except (urllib.error.URLError, json.JSONDecodeError) as exc:
        paging_errors += 1
        print(f"\nFAIL | phân trang: không gọi được API ({exc})")

    print("\n" + "=" * 96)
    print(
        f"KẾT QUẢ: {len(GEO_CASES) - case_failures}/{len(GEO_CASES)} câu PASS | "
        f"{total_hits} kết quả kiểm tra | phân trang: "
        f"{'PASS' if paging_errors == 0 else 'FAIL'}"
    )
    print(
        f"Vi phạm bán kính: {radius_violations} | lệch khoảng cách: {distance_errors} | "
        f"sai geo_source: {source_errors} | thiếu kết quả: {coverage_errors}"
    )
    print("=" * 96)

    return 0 if case_failures == 0 and paging_errors == 0 else 1


if __name__ == "__main__":
    sys.exit(main())
