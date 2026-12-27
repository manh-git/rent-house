import os
from pathlib import Path

import cv2


def generate_blurry_versions(image_path, output_dir, kernel_sizes=(3, 5, 9, 15, 21, 31)):
    img = cv2.imread(str(image_path))
    if img is None:
        print(f"Bỏ qua file không đọc được: {image_path}")
        return

    basename = Path(image_path).stem
    output_dir = Path(output_dir)
    output_dir.mkdir(parents=True, exist_ok=True)

    for k in kernel_sizes:
        blurred = cv2.GaussianBlur(img, (k, k), 0)
        out_path = output_dir / f"{basename}_blur{k}{Path(image_path).suffix.lower() or '.jpg'}"
        cv2.imwrite(str(out_path), blurred)
        print(f"Đã tạo: {out_path} (kernel size={k})")


project_root = Path(__file__).resolve().parent.parent
source_dir = project_root / "data" / "image"
output_dir = project_root / "data" / "image_blurred"

if not source_dir.exists():
    raise FileNotFoundError(f"Không tìm thấy thư mục ảnh gốc: {source_dir}")

for image_file in sorted(source_dir.iterdir()):
    if image_file.is_file() and image_file.suffix.lower() in {".jpg", ".jpeg", ".png"}:
        generate_blurry_versions(image_file, output_dir)