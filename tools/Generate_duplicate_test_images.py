

import argparse
from pathlib import Path

import cv2
import numpy as np
from PIL import Image, ImageDraw, ImageFont

PROJECT_ROOT = Path(__file__).resolve().parent.parent
DEFAULT_SOURCE = PROJECT_ROOT / "data" / "image" / "12.jpg"
OUTPUT_DIR = PROJECT_ROOT / "data" / "duplicate_test"


def save(img_bgr, name):
    out = OUTPUT_DIR / name
    cv2.imwrite(str(out), img_bgr)
    print(f"   ✅ {out.name}")


def make_variants(source_path):
    img = cv2.imread(str(source_path))
    if img is None:
        raise FileNotFoundError(f"Không đọc được ảnh gốc: {source_path}")
    h, w = img.shape[:2]
    print(f"[i] Ảnh gốc: {source_path.name} ({w}x{h})")

    # 1) Bản sao y hệt
    save(img, "01_copy.jpg")

    # 2) Crop 10% viền
    crop = img[int(h * 0.10):int(h * 0.90), int(w * 0.10):int(w * 0.90)]
    save(crop, "02_crop.jpg")

    # 3) Resize 50%
    small = cv2.resize(img, (w // 2, h // 2), interpolation=cv2.INTER_AREA)
    save(small, "03_resize.jpg")

    # 4) Tăng độ sáng
    bright = cv2.convertScaleAbs(img, alpha=1.0, beta=50)
    save(bright, "04_bright.jpg")

    # 5) Watermark chữ
    wm = img.copy()
    overlay = wm.copy()
    cv2.rectangle(overlay, (0, h - 90), (w, h), (0, 0, 0), -1)
    wm = cv2.addWeighted(overlay, 0.55, wm, 0.45, 0)
    cv2.putText(wm, "WATERMARK TEST", (30, h - 35), cv2.FONT_HERSHEY_SIMPLEX, 1.4, (255, 255, 255), 3)
    save(wm, "05_watermark.jpg")

    # 6) Xoay nhẹ 2 độ (nền đen)
    m = cv2.getRotationMatrix2D((w / 2, h / 2), 2.0, 1.0)
    rotated = cv2.warpAffine(img, m, (w, h), borderValue=(0, 0, 0))
    save(rotated, "06_rotate.jpg")

    # 7) Nén JPEG chất lượng thấp
    out = OUTPUT_DIR / "07_recompress.jpg"
    cv2.imwrite(str(out), img, [cv2.IMWRITE_JPEG_QUALITY, 40])
    print(f"   ✅ {out.name}")

    # 8) Ảnh khác hẳn: lấy ảnh khác trong data/image nếu có
    other = None
    for f in sorted((PROJECT_ROOT / "data" / "image").iterdir()):
        if f.is_file() and f != source_path and f.suffix.lower() in {".jpg", ".jpeg", ".png"}:
            other = cv2.imread(str(f))
            break
    if other is not None:
        save(other, "08_different.jpg")
    else:
        # Tự tạo ảnh khác: nhiễu ngẫu nhiên
        noise = np.random.randint(0, 255, (h, w, 3), dtype=np.uint8)
        save(noise, "08_different.jpg")


def main():
    parser = argparse.ArgumentParser(description="Sinh ảnh test cho tool phát hiện ảnh trùng lặp")
    parser.add_argument("--source", type=str, default=str(DEFAULT_SOURCE), help="Ảnh gốc để tạo biến thể")
    args = parser.parse_args()

    OUTPUT_DIR.mkdir(parents=True, exist_ok=True)
    make_variants(Path(args.source))
    print(f"\n[i] Đã tạo {len(list(OUTPUT_DIR.glob('*')))} ảnh test trong: {OUTPUT_DIR}")
    print("    Chạy tool phát hiện trùng lặp: python tools/Duplicate_detection.py")


if __name__ == "__main__":
    main()