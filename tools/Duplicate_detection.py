
import argparse
from pathlib import Path

import imagehash
from PIL import Image

PROJECT_ROOT = Path(__file__).resolve().parent.parent
DEFAULT_DIR = PROJECT_ROOT / "data" / "duplicate_test"

IMAGE_EXTS = {".jpg", ".jpeg", ".png", ".webp", ".bmp"}

# Ngưỡng phân loại (pHash)
DUP_THRESHOLD = 5
NEAR_THRESHOLD = 10
SIMILAR_THRESHOLD = 20


def compute_hashes(image_path):
    """Tính 4 loại hash cho 1 ảnh. Trả về dict hoặc None nếu lỗi."""
    try:
        img = Image.open(image_path).convert("RGB")
        return {
            "pHash": imagehash.phash(img),
            "dHash": imagehash.dhash(img),
            "aHash": imagehash.average_hash(img),
            "wHash": imagehash.whash(img),
        }
    except Exception as exc:  # noqa: BLE001
        print(f"[!] Lỗi đọc ảnh {image_path}: {exc}")
        return None


def classify(distance):
    if distance <= DUP_THRESHOLD:
        return "TRÙNG"
    if distance <= NEAR_THRESHOLD:
        return "GẦN GIỐNG"
    if distance <= SIMILAR_THRESHOLD:
        return "TƯƠNG TỰ"
    return "KHÁC"


def load_folder_hashes(folder):
    """Đọc hash của toàn bộ ảnh trong thư mục. Trả về list (path, hashes)."""
    entries = []
    folder = Path(folder)
    if not folder.exists():
        print(f"[!] Không tìm thấy thư mục: {folder}")
        return entries
    for f in sorted(folder.iterdir()):
        if f.is_file() and f.suffix.lower() in IMAGE_EXTS:
            hashes = compute_hashes(f)
            if hashes:
                entries.append((f, hashes))
    return entries


def compare_pair(h1, h2):
    """So sánh 2 bộ hash, trả về (pHash_dist, dHash_dist, aHash_dist, wHash_dist)."""
    return (
        h1["pHash"] - h2["pHash"],
        h1["dHash"] - h2["dHash"],
        h1["aHash"] - h2["aHash"],
        h1["wHash"] - h2["wHash"],
    )


def print_pair(path_a, path_b, dists, label):
    p, d, a, w = dists
    print(f"{label:<12} {path_a.name:<32} vs {path_b.name:<32} "
          f"pHash={p:>3} dHash={d:>3} aHash={a:>3} wHash={w:>3}")


def compare_all(entries):
    """So sánh tất cả cặp trong danh sách."""
    print(f"\n{'=' * 100}")
    print(f"  SO SÁNH CẶP TRONG THƯ MỤC ({len(entries)} ảnh)")
    print(f"{'=' * 100}")
    for i in range(len(entries)):
        for j in range(i + 1, len(entries)):
            path_a, h_a = entries[i]
            path_b, h_b = entries[j]
            dists = compare_pair(h_a, h_b)
            label = classify(dists[0])
            print_pair(path_a, path_b, dists, label)


def compare_query(query_path, entries):
    """So 1 ảnh query với toàn bộ ảnh trong thư mục."""
    q_hashes = compute_hashes(query_path)
    if q_hashes is None:
        return
    print(f"\n{'=' * 100}")
    print(f"  SO SÁNH ẢNH QUERY: {query_path.name} VỚI THƯ MỤC ({len(entries)} ảnh)")
    print(f"{'=' * 100}")
    for path, hashes in entries:
        dists = compare_pair(q_hashes, hashes)
        label = classify(dists[0])
        print_pair(query_path, path, dists, label)


def main():
    parser = argparse.ArgumentParser(description="Phát hiện ảnh trùng lặp bằng perceptual hash")
    parser.add_argument("--dir", type=str, default=None, help="Thư mục ảnh (mặc định: data/duplicate_test)")
    parser.add_argument("--query", type=str, default=None, help="1 ảnh cần so sánh với thư mục")
    args = parser.parse_args()

    folder = Path(args.dir) if args.dir else DEFAULT_DIR
    entries = load_folder_hashes(folder)
    if not entries:
        print("Không có ảnh nào để so sánh.")
        return

    if args.query:
        compare_query(Path(args.query), entries)
    else:
        compare_all(entries)


if __name__ == "__main__":
    main()