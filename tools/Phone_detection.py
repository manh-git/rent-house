

import argparse
import re
from pathlib import Path

import cv2
import pytesseract
from PIL import Image, ImageDraw, ImageFont

PROJECT_ROOT = Path(__file__).resolve().parent.parent
DEFAULT_DIR = PROJECT_ROOT / "data" / "number"
TEST_IMAGE = PROJECT_ROOT / "data" / "test_phone.png"

TESSERACT_CMD = r"C:\Program Files\Tesseract-OCR\tesseract.exe"
TESSDATA_DIR = Path.home() / "AppData" / "Local" / "Tesseract-OCR" / "tessdata"

# Regex số điện thoại Việt Nam (sau khi đã chuẩn hóa bỏ dấu cách/gạch)
VN_MOBILE = re.compile(r"(?<!\d)(?:\+?84|0)(?:3|5|7|8|9)\d{8}(?!\d)")
VN_LANDLINE = re.compile(r"(?<!\d)(?:\+?84|0)2\d{8,9}(?!\d)")
GENERAL = re.compile(r"(?<!\d)\+?\d{9,12}(?!\d)")


def setup_tesseract():
    pytesseract.pytesseract.tesseract_cmd = TESSERACT_CMD
    if TESSDATA_DIR.exists():
        pytesseract.pytesseract.tessdata_dir = str(TESSDATA_DIR)


def normalize(text):
    """Bỏ khoảng trắng, dấu gạch, dấu chấm, ngoặc, gạch chéo để dễ regex."""
    return re.sub(r"[\s\-._()/]", "", text)


def extract_phone_numbers(text):
    """Trích số điện thoại từ text OCR. Trả về list (số, loại)."""
    cleaned = normalize(text)
    found = []
    for m in VN_MOBILE.finditer(cleaned):
        found.append((m.group(), "Di động"))
    for m in VN_LANDLINE.finditer(cleaned):
        found.append((m.group(), "Cố định"))
    # Tổng quát: chỉ lấy số chưa được nhận diện ở trên
    known = {num for num, _ in found}
    for m in GENERAL.finditer(cleaned):
        if m.group() not in known:
            found.append((m.group(), "Tổng quát"))
    # Loại bỏ trùng lặp, giữ thứ tự
    seen, unique = set(), []
    for num, kind in found:
        if num not in seen:
            seen.add(num)
            unique.append((num, kind))
    return unique


def detect_in_image(image_path):
    """OCR 1 ảnh và trả về (raw_text, list[(số, loại)])."""
    img = cv2.imread(str(image_path))
    if img is None:
        return None, []
    # Tiền xử lý: phóng to + xám để OCR tốt hơn
    gray = cv2.cvtColor(img, cv2.COLOR_BGR2GRAY)
    gray = cv2.resize(gray, None, fx=2, fy=2, interpolation=cv2.INTER_CUBIC)
    _, thresh = cv2.threshold(gray, 0, 255, cv2.THRESH_BINARY + cv2.THRESH_OTSU)
    text = pytesseract.image_to_string(thresh, lang="eng+vie", config="--psm 6")
    return text, extract_phone_numbers(text)


def scan_folder(folder):
    results = []
    folder = Path(folder)
    if not folder.exists():
        print(f"[!] Không tìm thấy thư mục: {folder}")
        return results
    for f in sorted(folder.iterdir()):
        if f.is_file() and f.suffix.lower() in {".jpg", ".jpeg", ".png", ".webp", ".bmp"}:
            text, numbers = detect_in_image(f)
            results.append((f, text, numbers))
    return results


def print_report(results, title):
    print(f"\n{'=' * 78}")
    print(f"  {title}")
    print(f"{'=' * 78}")
    for path, text, numbers in results:
        print(f"\n {path.name}")
        if numbers:
            for num, kind in numbers:
                print(f"   {num}  ({kind})")
        else:
            print("    Không tìm thấy số điện thoại")
        if text.strip():
            preview = " ".join(text.split())[:120]
            print(f"   [OCR] {preview}")


def generate_test_image():
    """Tạo ảnh test có số điện thoại (giả lập ảnh quảng cáo phòng trọ)."""
    img = Image.new("RGB", (800, 500), (255, 255, 255))
    draw = ImageDraw.Draw(img)
    try:
        font_title = ImageFont.truetype("arial.ttf", 40)
        font_body = ImageFont.truetype("arial.ttf", 30)
    except OSError:
        font_title = font_body = ImageFont.load_default()

    draw.rectangle([0, 0, 800, 120], fill=(33, 150, 243))
    draw.text((30, 30), "CHO THUE PHONG TRO", fill=(255, 255, 255), font=font_title)
    draw.text((30, 160), "Dia chi: 123 Nguyen Trai, Q1, TP.HCM", fill=(40, 40, 40), font=font_body)
    draw.text((30, 220), "Gia: 3.500.000 VND/thang", fill=(40, 40, 40), font=font_body)
    draw.text((30, 280), "Lien he: 0912 345 678", fill=(220, 0, 0), font=font_body)
    draw.text((30, 340), "Zalo: 0912345678", fill=(40, 40, 40), font=font_body)
    draw.text((30, 400), "Hotline: +84 912 345 678", fill=(40, 40, 40), font=font_body)
    img.save(TEST_IMAGE)
    print(f"[i] Đã tạo ảnh test: {TEST_IMAGE}")


def main():
    parser = argparse.ArgumentParser(description="Phát hiện số điện thoại trong ảnh bằng OCR + Regex")
    parser.add_argument("--dir", type=str, default=None, help="Thư mục ảnh cần kiểm tra")
    parser.add_argument("--test", action="store_true", help="Tự tạo ảnh test rồi kiểm tra")
    args = parser.parse_args()

    setup_tesseract()

    if args.test:
        generate_test_image()
        results = scan_folder(TEST_IMAGE.parent)
        print_report(results, "KẾT QUẢ TEST PHÁT HIỆN SỐ ĐIỆN THOẠI")
        return

    folder = Path(args.dir) if args.dir else DEFAULT_DIR
    results = scan_folder(folder)
    print_report(results, f"KẾT QUẢ PHÁT HIỆN SỐ ĐIỆN THOẠI - {folder}")


if __name__ == "__main__":
    main()