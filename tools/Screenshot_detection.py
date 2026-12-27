
import argparse
from pathlib import Path

import cv2
import numpy as np
from PIL import Image, ImageDraw, ImageFont

PROJECT_ROOT = Path(__file__).resolve().parent.parent
DEFAULT_DIR = PROJECT_ROOT / "data" / "image"
TEST_IMAGE = PROJECT_ROOT / "data" / "test_screenshot.png"
THRESHOLD = 0.5

IMAGE_EXTS = {".jpg", ".jpeg", ".png", ".webp", ".bmp"}


def horizontal_ui_score(image):
    """Measure broad, nearly uniform UI bands even when a screen embeds photos."""
    height, width = image.shape[:2]
    scale = min(1.0, 480 / width, 960 / height)
    if scale < 1:
        image = cv2.resize(image, (max(1, round(width * scale)), max(1, round(height * scale))),
                           interpolation=cv2.INTER_AREA)

    # Look for horizontal spans covering about one third of the image width.
    span = max(3, round(image.shape[1] * 0.35))
    kernel = cv2.getStructuringElement(cv2.MORPH_RECT, (span, 1))
    local_range = cv2.dilate(image, kernel) - cv2.erode(image, kernel)
    flat_spans = local_range.max(axis=2) <= 6

    # Require a second contrasting flat color, as in a toolbar over a page background.
    # This keeps a single large uniform region from supplying all the evidence.
    colors = image[flat_spans].astype(np.int32) // 16
    buckets = colors[:, 0] * 256 + colors[:, 1] * 16 + colors[:, 2]
    counts = np.bincount(buckets, minlength=4096)
    major = int(counts.argmax())
    candidates = np.flatnonzero(counts >= 0.015 * flat_spans.size)
    major_color = np.array([major // 256, major // 16 % 16, major % 16])
    palette = np.column_stack((candidates // 256, candidates // 16 % 16, candidates % 16))
    if not (np.abs(palette - major_color).max(axis=1) >= 3).any():
        return 0.0

    rows_with_band = np.mean(flat_spans.mean(axis=1) >= 0.25)
    return float(min(1.0, rows_with_band / 0.40))


def analyze_image(image_path):
    """Tính các đặc trưng của ảnh. Trả về dict hoặc None nếu lỗi."""
    img = cv2.imread(str(image_path))
    if img is None:
        return None

    # 1) Số màu duy nhất (lấy mẫu 1/16 pixel) — đặc trưng mạnh nhất:
    #    screenshot ~ vài trăm, ảnh chụp thật ~ hàng chục nghìn
    sample = img[::4, ::4].reshape(-1, 3)
    unique_colors = len(np.unique(sample, axis=0))

    # 2) Mức nhiễu: chênh lệch trung bình giữa ảnh gốc và ảnh làm mịn
    gray = cv2.cvtColor(img, cv2.COLOR_BGR2GRAY)
    blurred = cv2.GaussianBlur(gray, (5, 5), 0)
    noise = float(np.mean(np.abs(gray.astype(np.float32) - blurred.astype(np.float32))))

    # 3) Tỷ lệ gradient trung bình (5..50): ảnh chụp có bóng đổ/ánh sáng
    #    mượt => nhiều gradient trung bình; screenshot gần như không có
    lap = cv2.Laplacian(gray, cv2.CV_64F)
    abs_lap = np.abs(lap)
    mid_gradient = float(np.mean((abs_lap >= 5) & (abs_lap < 50)))

    # 4) Tỷ lệ vùng phẳng (gradient gần bằng 0)
    flat_ratio = float(np.mean(abs_lap < 5))

    return {
        "unique_colors": unique_colors,
        "noise": noise,
        "mid_gradient": mid_gradient,
        "flat_ratio": flat_ratio,
        "ui_band_score": horizontal_ui_score(img),
    }


def screenshot_score(features):
    """Tổng hợp các đặc trưng thành điểm screenshot (0..1)."""
    # Screenshot: rất ít màu duy nhất (UI phẳng)
    s_color = 1.0 - min(features["unique_colors"] / 3000.0, 1.0)
    # Screenshot: ít nhiễu cảm biến
    s_noise = 1.0 - min(features["noise"] / 3.0, 1.0)
    # Screenshot: gần như không có gradient trung bình (bóng đổ mượt)
    s_midgrad = 1.0 - min(features["mid_gradient"] / 0.20, 1.0)
    # Screenshot: nhiều vùng phẳng
    s_flat = features["flat_ratio"]

    global_score = 0.35 * s_color + 0.30 * s_midgrad + 0.20 * s_noise + 0.15 * s_flat
    return max(global_score, features.get("ui_band_score", 0.0))


def classify(score, threshold=THRESHOLD):
    return "SCREENSHOT" if score >= threshold else "PHOTO"


def scan_folder(folder, threshold):
    results = []
    folder = Path(folder)
    if not folder.exists():
        print(f"[!] Không tìm thấy thư mục: {folder}")
        return results
    for f in sorted(folder.iterdir()):
        if f.is_file() and f.suffix.lower() in IMAGE_EXTS:
            features = analyze_image(f)
            if features is None:
                print(f"[!] Không đọc được ảnh: {f}")
                continue
            score = screenshot_score(features)
            results.append((f, score, classify(score, threshold), features))
    return results


def print_report(results, title, threshold):
    print(f"\n{'=' * 78}")
    print(f"  {title}  (threshold = {threshold})")
    print(f"{'=' * 78}")
    print(f"{'File':<38} {'Score':>7} {'Kết luận':>12} {'Màu':>8} {'Nhiễu':>7} {'GradTB':>8} {'Phẳng':>7}")
    print("-" * 78)
    for path, score, label, feat in results:
        print(f"{path.name:<38} {score:>7.3f} {label:>12} "
              f"{feat['unique_colors']:>8} {feat['noise']:>7.2f} "
              f"{feat['mid_gradient']:>8.3f} {feat['flat_ratio']:>7.3f}")
    print("-" * 78)
    n_shot = sum(1 for _, _, label, _ in results if label == "SCREENSHOT")
    n_photo = sum(1 for _, _, label, _ in results if label == "PHOTO")
    print(f"Tổng: {len(results)} ảnh | SCREENSHOT: {n_shot} | PHOTO: {n_photo}")


def generate_test_screenshot():
    """Tạo 1 ảnh giả lập screenshot (UI phẳng + chữ) để test."""
    img = Image.new("RGB", (720, 1280), (245, 245, 245))
    draw = ImageDraw.Draw(img)
    # Thanh trạng thái + header
    draw.rectangle([0, 0, 720, 90], fill=(33, 150, 243))
    draw.rectangle([0, 90, 720, 130], fill=(255, 255, 255))
    # Các khối nội dung phẳng
    draw.rectangle([30, 160, 690, 320], fill=(255, 255, 255), outline=(220, 220, 220))
    draw.rectangle([30, 350, 690, 510], fill=(255, 255, 255), outline=(220, 220, 220))
    draw.rectangle([30, 540, 690, 700], fill=(255, 255, 255), outline=(220, 220, 220))
    # Nút bấm
    draw.rounded_rectangle([250, 760, 470, 840], radius=20, fill=(33, 150, 243))
    # Thanh điều hướng dưới
    draw.rectangle([0, 1180, 720, 1280], fill=(255, 255, 255))
    draw.rectangle([60, 1200, 180, 1260], fill=(200, 200, 200))
    draw.rectangle([300, 1200, 420, 1260], fill=(200, 200, 200))
    draw.rectangle([540, 1200, 660, 1260], fill=(200, 200, 200))
    # Chữ giả lập
    try:
        font = ImageFont.truetype("arial.ttf", 28)
    except OSError:
        font = ImageFont.load_default()
    draw.text((40, 100), "Tin nhan", fill=(60, 60, 60), font=font)
    draw.text((40, 180), "Xin chao, day la tin nhan thu nhat", fill=(80, 80, 80), font=font)
    draw.text((40, 370), "Toi dang o nha, ban o dau?", fill=(80, 80, 80), font=font)
    draw.text((40, 560), "Hen gap luc 7h toi nhe!", fill=(80, 80, 80), font=font)
    draw.text((285, 780), "Gui tin nhan", fill=(255, 255, 255), font=font)
    img.save(TEST_IMAGE)
    print(f"[i] Đã tạo ảnh test screenshot: {TEST_IMAGE}")


def main():
    parser = argparse.ArgumentParser(description="Phát hiện ảnh chụp màn hình vs ảnh chụp thường")
    parser.add_argument("--dir", type=str, default=None, help="Thư mục ảnh cần kiểm tra")
    parser.add_argument("--threshold", type=float, default=THRESHOLD, help="Ngưỡng điểm screenshot")
    parser.add_argument("--test", action="store_true", help="Tự tạo ảnh test rồi kiểm tra")
    args = parser.parse_args()

    if args.test:
        generate_test_screenshot()
        results = scan_folder(TEST_IMAGE.parent, args.threshold)
        print_report(results, "KẾT QUẢ TEST (screenshot giả lập + ảnh thật)", args.threshold)
        return

    folder = Path(args.dir) if args.dir else DEFAULT_DIR
    results = scan_folder(folder, args.threshold)
    print_report(results, f"KẾT QUẢ PHÂN LOẠI - {folder}", args.threshold)


if __name__ == "__main__":
    main()
