"""Sinh ảnh test AI "nét" từ ảnh chụp thật.

Vì sao cần: bộ sinh `Generate_ai_metadata_test_images.py` tạo ảnh màu trơn 512x512
nên bị bộ kiểm duyệt đánh giá là ảnh mờ / chụp màn hình và bị loại trước khi
xét tới nhãn AI. Script này lấy ảnh chụp thật (data/image) rồi gắn metadata
Stable Diffusion để có ảnh VỪA nét VỪA bị nhận diện là AI.

Chạy:
    python tools/generate_ai_sharp_test_images.py
"""

from pathlib import Path

from PIL import Image, PngImagePlugin

ROOT = Path(__file__).resolve().parent.parent
SRC_DIR = ROOT / "data" / "image"
OUT = ROOT / "data" / "ai_metadata_test"
OUT.mkdir(parents=True, exist_ok=True)

PARAMS = (
    "a cozy rental room interior, natural light, 4k photo\n"
    "Negative prompt: blurry, low quality, watermark\n"
    "Steps: 30, Sampler: DPM++ 2M Karras, CFG scale: 7, Seed: {seed}, Size: 1024x768, "
    "Model: realisticVisionV60B1_v51VAE"
)

SOURCES = [
    ("15.jpg", "07_sharp_sd_real.png", 111222),
    ("16.jpg", "08_sharp_sd_real2.png", 333444),
]


def main() -> None:
    for src_name, out_name, seed in SOURCES:
        src = SRC_DIR / src_name
        if not src.exists():
            print(f"Bỏ qua (không có {src})")
            continue

        img = Image.open(src).convert("RGB")
        # Thu nhỏ nếu quá lớn để test chạy nhanh, vẫn đủ nét
        img.thumbnail((1280, 1280))

        meta = PngImagePlugin.PngInfo()
        meta.add_text("parameters", PARAMS.format(seed=seed))
        img.save(OUT / out_name, pnginfo=meta)
        print(f"Đã tạo {OUT / out_name} ({img.size[0]}x{img.size[1]})")


if __name__ == "__main__":
    main()
