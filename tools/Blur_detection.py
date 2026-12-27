

import argparse
import os
from pathlib import Path

import cv2

PROJECT_ROOT = Path(__file__).resolve().parent.parent
DEFAULT_SOURCE = PROJECT_ROOT / "data" / "image"
DEFAULT_BLURRED = PROJECT_ROOT / "data" / "image_blurred"
DEFAULT_THRESHOLD = 100.0  # ngưỡng phổ biến cho ảnh ~ 500x500 trở lên

IMAGE_EXTS = {".jpg", ".jpeg", ".png", ".webp", ".bmp"}


def laplacian_variance(image_path):
    """Tính variance của Laplacian cho một ảnh. Trả về (variance, img) hoặc (None, None) nếu lỗi."""
    img = cv2.imread(str(image_path))
    if img is None:
        return None, None
    gray = cv2.cvtColor(img, cv2.COLOR_BGR2GRAY)
    return cv2.Laplacian(gray, cv2.CV_64F).var(), img


def classify(variance, threshold):
    return "NÉT" if variance >= threshold else "MỜ"


def scan_folder(folder, threshold):
    """Quét toàn bộ ảnh trong folder, trả về danh sách (path, variance, label)."""
    results = []
    folder = Path(folder)
    if not folder.exists():
        print(f"[!] Không tìm thấy thư mục: {folder}")
        return results

    for f in sorted(folder.iterdir()):
        if f.is_file() and f.suffix.lower() in IMAGE_EXTS:
            variance, _ = laplacian_variance(f)
            if variance is None:
                print(f"[!] Không đọc được ảnh: {f}")
                continue
            results.append((f, variance, classify(variance, threshold)))
    return results


def print_report(results, title, threshold):
    print(f"\n{'=' * 70}")
    print(f"  {title}  (threshold = {threshold})")
    print(f"{'=' * 70}")
    print(f"{'File':<40} {'Variance':>12} {'Kết luận':>10}")
    print("-" * 70)
    for path, variance, label in results:
        print(f"{path.name:<40} {variance:>12.2f} {label:>10}")
    print("-" * 70)
    sharp = sum(1 for _, _, label in results if label == "NÉT")
    blur = sum(1 for _, _, label in results if label == "MỜ")
    print(f"Tổng: {len(results)} ảnh | NÉT: {sharp} | MỜ: {blur}")


def main():
    parser = argparse.ArgumentParser(description="Phát hiện ảnh mờ bằng Laplacian Variance")
    parser.add_argument("--dir", type=str, default=None,
                        help="Thư mục ảnh cần kiểm tra (mặc định: quét cả ảnh gốc và ảnh mờ)")
    parser.add_argument("--threshold", type=float, default=DEFAULT_THRESHOLD,
                        help=f"Ngưỡng variance để phân loại (mặc định: {DEFAULT_THRESHOLD})")
    args = parser.parse_args()

    if args.dir:
        results = scan_folder(args.dir, args.threshold)
        print_report(results, f"KẾT QUẢ PHÁT HIỆN ẢNH MỜ - {args.dir}", args.threshold)
        return

    # Chế độ so sánh: ảnh gốc (nét) vs ảnh đã làm mờ
    sharp_results = scan_folder(DEFAULT_SOURCE, args.threshold)
    blur_results = scan_folder(DEFAULT_BLURRED, args.threshold)

    print_report(sharp_results, "ẢNH GỐC (data/image) - kỳ vọng: NÉT", args.threshold)
    print_report(blur_results, "ẢNH ĐÃ LÀM MỜ (data/image_blurred) - kỳ vọng: MỜ", args.threshold)

    # Thống kê khoảng cách giữa 2 nhóm để đánh giá ngưỡng
    sharp_vars = [v for _, v, _ in sharp_results]
    blur_vars = [v for _, v, _ in blur_results]

    if sharp_vars and blur_vars:
        min_sharp = min(sharp_vars)
        max_blur = max(blur_vars)
        print(f"\n{'=' * 70}")
        print("  ĐÁNH GIÁ NGƯỠNG")
        print(f"{'=' * 70}")
        print(f"Variance thấp nhất của ảnh NÉT : {min_sharp:.2f}")
        print(f"Variance cao nhất của ảnh MỜ   : {max_blur:.2f}")
        if min_sharp > max_blur:
            print(f"✅ Ngưỡng {args.threshold} phân tách hoàn hảo 2 nhóm "
                  f"(khoảng trống: {min_sharp - max_blur:.2f})")
        else:
            print(f"⚠️  Hai nhóm chồng lấn: ảnh nét thấp nhất ({min_sharp:.2f}) "
                  f"<= ảnh mờ cao nhất ({max_blur:.2f})")
            print(f"   Gợi ý ngưỡng tối ưu nằm giữa: {(min_sharp + max_blur) / 2:.2f}")


if __name__ == "__main__":
    main()