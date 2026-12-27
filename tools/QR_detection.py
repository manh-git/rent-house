
import argparse
from pathlib import Path

import cv2
import numpy as np
from PIL import Image, ImageDraw, ImageFont
from pyzbar.pyzbar import decode as zbar_decode

PROJECT_ROOT = Path(__file__).resolve().parent.parent
DEFAULT_DIR = PROJECT_ROOT / "data" / "QR"
TEST_IMAGE = PROJECT_ROOT / "data" / "test_qr.png"

IMAGE_EXTS = {".jpg", ".jpeg", ".png", ".webp", ".bmp"}


def preprocess_variants(img):
    """
    Tạo các biến thể tiền xử lý để tăng khả năng giải mã:
    1. Ảnh gốc (BGR)
    2. Xám + ngưỡng Otsu (tăng tương phản đen/trắng)
    3. CLAHE (tăng tương phản cục bộ — tốt cho QR trên nền phức tạp)
    4. Phóng to 2x (tốt cho QR nhỏ)
    """
    gray = cv2.cvtColor(img, cv2.COLOR_BGR2GRAY)

    # Otsu threshold
    _, otsu = cv2.threshold(gray, 0, 255, cv2.THRESH_BINARY + cv2.THRESH_OTSU)

    # CLAHE
    clahe = cv2.createCLAHE(clipLimit=3.0, tileGridSize=(8, 8))
    clahe_img = clahe.apply(gray)

    # Upscale 2x
    h, w = img.shape[:2]
    upscaled = cv2.resize(img, (w * 2, h * 2), interpolation=cv2.INTER_CUBIC)

    return {
        "original": img,
        "otsu": cv2.cvtColor(otsu, cv2.COLOR_GRAY2BGR),
        "clahe": cv2.cvtColor(clahe_img, cv2.COLOR_GRAY2BGR),
        "upscaled": upscaled,
    }


def _decode_pyzbar(img):
    """Giải mã bằng pyzbar. Trả về list dict."""
    results = []
    try:
        for obj in zbar_decode(img):
            results.append({
                "type": obj.type,
                "data": obj.data.decode("utf-8", errors="replace"),
                "rect": (obj.rect.left, obj.rect.top, obj.rect.width, obj.rect.height),
                "method": "pyzbar",
            })
    except Exception as exc:  # noqa: BLE001
        print(f"   [!] pyzbar lỗi: {exc}")
    return results


def _decode_opencv(img):
    """Giải mã bằng OpenCV QRCodeDetector (hỗ trợ nhiều QR). Trả về list dict."""
    results = []
    try:
        detector = cv2.QRCodeDetector()
        # OpenCV 4.11: detectAndDecodeMulti trả về (retval, decoded_info, points, straight_qrcode)
        result = detector.detectAndDecodeMulti(img)
        if len(result) == 4:
            _, data_list, points_list, _ = result
        else:
            _, data_list, points_list = result
        if data_list is not None and points_list is not None:
            for data, pts in zip(data_list, points_list):
                if not data:
                    continue
                pts = pts.reshape(-1, 2).astype(int)
                x, y = int(pts[:, 0].min()), int(pts[:, 1].min())
                w = int(pts[:, 0].max()) - x
                h = int(pts[:, 1].max()) - y
                results.append({
                    "type": "QRCODE",
                    "data": data,
                    "rect": (x, y, w, h),
                    "method": "opencv",
                })
    except Exception as exc:  # noqa: BLE001
        print(f"   [!] OpenCV lỗi: {exc}")
    return results


def _detect_finder_patterns(img):
    """
    Phát hiện QR KHÔNG giải mã được (hỏng, che khuất, mờ) bằng cách tìm
    3 finder pattern — cấu trúc lồng nhau 3 tầng:
        ô đen ngoài  →  viền trắng  →  ô đen tâm
    Dùng cho mục đích KIỂM DUYỆT: QR không đọc được vẫn phải bị phát hiện.
    Trả về list dict với data = None.
    """
    gray = cv2.cvtColor(img, cv2.COLOR_BGR2GRAY)
    _, thresh = cv2.threshold(gray, 0, 255, cv2.THRESH_BINARY + cv2.THRESH_OTSU)
    contours, hierarchy = cv2.findContours(thresh, cv2.RETR_TREE, cv2.CHAIN_APPROX_SIMPLE)
    if hierarchy is None:
        return []
    hierarchy = hierarchy[0]

    candidates = []
    for i, cnt in enumerate(contours):
        # Finder pattern phải có con VÀ cháu (3 tầng lồng nhau)
        child = hierarchy[i][2]
        if child == -1:
            continue
        grandchild = hierarchy[child][2]
        if grandchild == -1:
            continue

        x, y, w, h = cv2.boundingRect(cnt)
        if w < 15 or h < 15:
            continue
        # Phải gần vuông
        if abs(w - h) > max(w, h) * 0.25:
            continue

        # Tỷ lệ kích thước 3 tầng xấp xỉ 7:5:3 → kiểm tra tâm nằm trong viền
        cx, cy = x + w / 2, y + h / 2
        child_box = cv2.boundingRect(contours[child])
        gx, gy, gw, gh = child_box
        # Tâm ô đen trong phải nằm giữa viền trắng
        if not (gx <= cx <= gx + gw and gy <= cy <= gy + gh):
            continue

        candidates.append((x, y, w, h))

    # Cần ít nhất 2 finder pattern (QR bị che có thể chỉ còn 2 góc)
    # để kết luận có QR. Ảnh thường/ chữ gần như không bao giờ có
    # contour lồng nhau 3 tầng hình vuông tương đồng nên ít báo nhầm.
    if len(candidates) < 2:
        return []

    # Lọc các finder pattern có kích thước tương đồng (QR chuẩn có các ô bằng nhau)
    sizes = sorted(max(c[2], c[3]) for c in candidates)
    median = sizes[len(sizes) // 2]
    similar = [c for c in candidates if abs(max(c[2], c[3]) - median) <= median * 0.5]
    if len(similar) < 2:
        return []

    xs = [c[0] for c in similar]
    ys = [c[1] for c in similar]
    x, y = min(xs), min(ys)
    w = max(c[0] + c[2] for c in similar) - x
    h = max(c[1] + c[3] for c in similar) - y
    return [{
        "type": "QRCODE (không giải mã được)",
        "data": None,
        "rect": (x, y, w, h),
        "method": "finder-pattern",
    }]


def detect_qr(image_path):
    """
    Phát hiện QR trong ảnh với pipeline đa tầng:
    1. pyzbar trên 4 biến thể tiền xử lý
    2. OpenCV QRCodeDetector trên 4 biến thể
    3. Finder pattern detection (bắt QR hỏng/che khuất)
    Trả về list dict: {type, data, rect, method}
    """
    img = cv2.imread(str(image_path))
    if img is None:
        return None

    found = []
    seen = set()  # chống trùng lặp theo (data, rect)

    variants = preprocess_variants(img)
    for name, variant in variants.items():
        for det in _decode_pyzbar(variant) + _decode_opencv(variant):
            key = (det["data"], det["rect"])
            if key not in seen:
                seen.add(key)
                det["variant"] = name
                found.append(det)

    # Nếu không giải mã được gì → tìm finder pattern (QR hỏng/che khuất)
    if not found:
        found = _detect_finder_patterns(img)

    return found


def draw_boxes(image_path, detections, output_path):
    """Vẽ khung quanh QR tìm được và lưu ảnh kết quả."""
    img = cv2.imread(str(image_path))
    for det in detections:
        x, y, w, h = det["rect"]
        cv2.rectangle(img, (x, y), (x + w, y + h), (0, 255, 0), 3)
        data = det["data"] if det["data"] else "(không giải mã được)"
        label = f"{det['type']}: {data[:30]}"
        cv2.putText(img, label, (x, max(y - 10, 20)), cv2.FONT_HERSHEY_SIMPLEX, 0.6, (0, 255, 0), 2)
    cv2.imwrite(str(output_path), img)
    print(f"   [i] Đã lưu ảnh đánh dấu: {output_path}")


def scan_folder(folder, draw=True):
    results = []
    folder = Path(folder)
    if not folder.exists():
        print(f"[!] Không tìm thấy thư mục: {folder}")
        return results
    for f in sorted(folder.iterdir()):
        if f.is_file() and f.suffix.lower() in IMAGE_EXTS:
            detections = detect_qr(f)
            results.append((f, detections))
            if draw and detections:
                out = PROJECT_ROOT / "data" / f"{f.stem}_qr_marked.png"
                draw_boxes(f, detections, out)
    return results


def print_report(results, title):
    print(f"\n{'=' * 78}")
    print(f"  {title}")
    print(f"{'=' * 78}")
    for path, detections in results:
        if detections:
            for det in detections:
                variant = det.get("variant", "")
                v = f" [{variant}]" if variant else ""
                data = det["data"] if det["data"] else "(không giải mã được)"
                print(f" {path.name}  [{det['method']}]{v} {det['type']}: {data}")
        else:
            print(f"❌ {path.name}  Không tìm thấy QR code")


def _make_qr(data, box_size=10):
    import qrcode

    qr = qrcode.QRCode(box_size=box_size, border=2)
    qr.add_data(data)
    qr.make(fit=True)
    return qr.make_image(fill_color="black", back_color="white").convert("RGB")


def generate_test_image():
    """Tạo bộ ảnh test với các tình huống khó khác nhau."""
    import qrcode  # noqa: F401  (giữ import để đảm bảo có sẵn)

    test_dir = PROJECT_ROOT / "data" / "qr_test"
    test_dir.mkdir(parents=True, exist_ok=True)

    # 1) QR dán lên ảnh phòng trọ (trường hợp cơ bản)
    base = Image.new("RGB", (900, 600), (210, 230, 245))
    draw = ImageDraw.Draw(base)
    try:
        font = ImageFont.truetype("arial.ttf", 34)
    except OSError:
        font = ImageFont.load_default()
    draw.rectangle([0, 0, 900, 100], fill=(66, 133, 244))
    draw.text((30, 25), "PHONG TRO 25m2 - GIA RE", fill=(255, 255, 255), font=font)
    draw.text((30, 150), "Gan cho, gan truong, an ninh tot", fill=(50, 50, 50), font=font)
    draw.text((30, 220), "Quet ma QR de xem chi tiet:", fill=(50, 50, 50), font=font)
    base.paste(_make_qr("https://example.com/phong-tro/123"), (550, 150))
    base.save(test_dir / "01_basic.png")

    # 2) QR NHỎ (khó phát hiện)
    small_qr = _make_qr("https://example.com/small", box_size=3)
    base2 = Image.new("RGB", (900, 600), (240, 240, 240))
    base2.paste(small_qr, (700, 450))
    base2.save(test_dir / "02_small.png")

    # 3) QR XOAY 30 độ (khó giải mã)
    rotated = _make_qr("https://example.com/rotated").rotate(30, expand=True, fillcolor="white")
    base3 = Image.new("RGB", (900, 600), (230, 230, 230))
    base3.paste(rotated, (500, 150))
    base3.save(test_dir / "03_rotated.png")

    # 4) QR trên nền phức tạp (nhiều chi tiết, ít tương phản)
    import numpy as np

    noisy = np.random.randint(120, 200, (600, 900, 3), dtype=np.uint8)
    base4 = Image.fromarray(noisy)
    base4.paste(_make_qr("https://example.com/noisy"), (100, 100))
    base4.save(test_dir / "04_noisy.png")

    # 5) QR bị CHE một phần (không giải mã được — vẫn phải phát hiện)
    base5 = Image.new("RGB", (900, 600), (255, 255, 255))
    qr5 = _make_qr("https://example.com/covered")
    base5.paste(qr5, (100, 100))
    draw5 = ImageDraw.Draw(base5)
    draw5.rectangle([100, 100, 300, 200], fill=(255, 0, 0))  # che góc trên trái
    base5.save(test_dir / "05_covered.png")

    print(f"[i] Đã tạo 5 ảnh test QR trong: {test_dir}")
    print("    (basic, small, rotated, noisy, covered)")


def main():
    parser = argparse.ArgumentParser(description="Phát hiện và giải mã QR code trong ảnh")
    parser.add_argument("--dir", type=str, default=None, help="Thư mục ảnh cần kiểm tra")
    parser.add_argument("--test", action="store_true", help="Tự tạo ảnh test có QR rồi kiểm tra")
    parser.add_argument("--no-draw", action="store_true", help="Không lưu ảnh đánh dấu")
    args = parser.parse_args()

    if args.test:
        generate_test_image()
        results = scan_folder(PROJECT_ROOT / "data" / "qr_test", draw=not args.no_draw)
        print_report(results, "KẾT QUẢ TEST PHÁT HIỆN QR CODE (5 tình huống khó)")
        return

    folder = Path(args.dir) if args.dir else DEFAULT_DIR
    results = scan_folder(folder, draw=not args.no_draw)
    print_report(results, f"KẾT QUẢ PHÁT HIỆN QR CODE - {folder}")


if __name__ == "__main__":
    main()