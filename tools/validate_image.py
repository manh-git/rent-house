"""
Kiểm duyệt MỘT ảnh bằng các tool phân tích ảnh của dự án.

Script này gọi trực tiếp các hàm phân tích từ:
    - Blur_detection.py       (Laplacian Variance)
    - Screenshot_detection.py (phân biệt ảnh chụp màn hình)
    - Phone_detection.py      (OCR + Regex số điện thoại)
    - QR_detection.py         (pyzbar + OpenCV)
    - Duplicate_detection.py  (pHash so với CSDL hash)

Kết quả được in ra stdout dưới dạng MỘT dòng JSON duy nhất:

    {
      "valid": false,
      "reasons": ["Ảnh bị mờ (độ nét 45.2 < 100)", "Ảnh chứa mã QR"],
      "checks": {
        "blur":       {"passed": false, "variance": 45.2, "threshold": 100.0},
        "screenshot": {"passed": true,  "score": 0.12,   "threshold": 0.5},
        "phone":      {"passed": true,  "phones": []},
        "qr":         {"passed": true,  "qr_codes": []},
        "duplicate":  {"passed": true,  "phash": "ab12...", "match": null}
      },
      "phash": "ab12..."
    }

Cách dùng:
    python tools/validate_image.py --image path/to/image.jpg
    python tools/validate_image.py --image path/to/image.jpg --hash-db data/image_hashes.json
    python tools/validate_image.py --image path/to/image.jpg --blur-threshold 120 --screenshot-threshold 0.6

Exit code 0 = chạy xong (bất kể ảnh hợp lệ hay không).
Exit code 1 = lỗi nghiêm trọng (không đọc được ảnh / không import được tool).
"""

import argparse
import contextlib
import json
import sys
from pathlib import Path

# Cho phép import các module tool cùng thư mục
sys.path.insert(0, str(Path(__file__).resolve().parent))

import Blur_detection          # noqa: E402
import Duplicate_detection     # noqa: E402
import Phone_detection         # noqa: E402
import QR_detection            # noqa: E402
import Screenshot_detection    # noqa: E402
import ai_image_detection      # noqa: E402

# Ngưỡng mặc định
DEFAULT_BLUR_THRESHOLD = 100.0
DEFAULT_SCREENSHOT_THRESHOLD = 0.5
DEFAULT_DUPLICATE_THRESHOLD = 10  # Hamming distance pHash

# Nội dung văn bản tiếng Việt cho từng loại lỗi
REASON_LABELS = {
    "unreadable": "Không đọc được ảnh",
}


def _load_hash_db(hash_db_path):
    """Đọc CSDL hash (JSON array). Trả về list hoặc [] nếu lỗi/không có."""
    if not hash_db_path:
        return []
    p = Path(hash_db_path)
    if not p.exists():
        return []
    try:
        # utf-8-sig để đọc được cả file có BOM (do PowerShell tạo) lẫn không BOM
        data = json.loads(p.read_text(encoding="utf-8-sig"))
        return data if isinstance(data, list) else []
    except Exception:  # noqa: BLE001
        return []


def validate_image(
    image_path,
    hash_db_path=None,
    blur_threshold=DEFAULT_BLUR_THRESHOLD,
    screenshot_threshold=DEFAULT_SCREENSHOT_THRESHOLD,
    duplicate_threshold=DEFAULT_DUPLICATE_THRESHOLD,
    declared_ai=False,
):
    """Kiểm tra 1 ảnh. Trả về dict kết quả."""
    img = Path(image_path)
    reasons = []
    checks = {}

    if not img.exists():
        return {
            "valid": False,
            "reasons": [f"Không tìm thấy ảnh: {img}"],
            "checks": {},
            "fatal": True,
        }

    # ------------------------------------------------------------------
    # 1) ĐỘ MỜ — Laplacian Variance
    # ------------------------------------------------------------------
    variance, raw = Blur_detection.laplacian_variance(img)
    if variance is None or raw is None:
        return {
            "valid": False,
            "reasons": ["Không đọc được định dạng ảnh"],
            "checks": {},
            "fatal": True,
        }
    blur_ok = float(variance) >= float(blur_threshold)
    checks["blur"] = {
        "passed": blur_ok,
        "variance": round(float(variance), 2),
        "threshold": float(blur_threshold),
    }
    if not blur_ok:
        reasons.append(
            f"Ảnh bị mờ (độ nét {variance:.1f} < ngưỡng {blur_threshold})"
        )

    # ------------------------------------------------------------------
    # 2) ẢNH CHỤP MÀN HÌNH
    # ------------------------------------------------------------------
    try:
        features = Screenshot_detection.analyze_image(img)
        if features is not None:
            score = Screenshot_detection.screenshot_score(features)
            shot_ok = float(score) < float(screenshot_threshold)
            checks["screenshot"] = {
                "passed": shot_ok,
                "score": round(float(score), 3),
                "threshold": float(screenshot_threshold),
            }
            if not shot_ok:
                reasons.append(
                    f"Ảnh chụp màn hình (điểm {score:.2f} ≥ ngưỡng {screenshot_threshold})"
                )
        else:
            checks["screenshot"] = {"passed": True, "error": "không phân tích được"}
    except Exception as exc:  # noqa: BLE001
        # Fail-open: không chặn ảnh nếu bộ kiểm tra gặp sự cố
        checks["screenshot"] = {"passed": True, "error": str(exc)}

    # ------------------------------------------------------------------
    # 3) SỐ ĐIỆN THOẠI — OCR + Regex
    # ------------------------------------------------------------------
    try:
        Phone_detection.setup_tesseract()
        _, phone_numbers = Phone_detection.detect_in_image(img)
        phones = [num for num, _kind in (phone_numbers or [])]
        phone_ok = len(phones) == 0
        checks["phone"] = {"passed": phone_ok, "phones": phones}
        if not phone_ok:
            reasons.append("Ảnh chứa số điện thoại: " + ", ".join(phones))
    except Exception as exc:  # noqa: BLE001
        checks["phone"] = {"passed": True, "error": str(exc)}

    # ------------------------------------------------------------------
    # 4) QR CODE
    # ------------------------------------------------------------------
    try:
        qr_detections = QR_detection.detect_qr(img) or []
        # Khử trùng lặp (nhiều biến thể tiền xử lý có thể giải mã cùng 1 QR)
        seen_codes = []
        for d in qr_detections:
            data = d.get("data")
            if data and data not in seen_codes:
                seen_codes.append(data)
        qr_ok = len(qr_detections) == 0
        checks["qr"] = {"passed": qr_ok, "qr_codes": seen_codes}
        if not qr_ok:
            reasons.append("Ảnh chứa mã QR code")
    except Exception as exc:  # noqa: BLE001
        checks["qr"] = {"passed": True, "error": str(exc)}

    # ------------------------------------------------------------------
    # 5) TRÙNG LẶP — pHash so với CSDL
    # ------------------------------------------------------------------
    phash_hex = None
    try:
        hashes = Duplicate_detection.compute_hashes(img)
        if hashes is not None:
            phash_obj = hashes["pHash"]
            phash_hex = str(phash_obj)
            match = None
            for entry in _load_hash_db(hash_db_path):
                entry_hash = entry.get("phash") if isinstance(entry, dict) else None
                if not entry_hash:
                    continue
                try:
                    import imagehash

                    distance = imagehash.hex_to_hash(entry_hash) - phash_obj
                except Exception:  # noqa: BLE001
                    continue
                if distance <= duplicate_threshold and (match is None or distance < match["distance"]):
                    match = {"distance": int(distance), "url": entry.get("url")}
            dup_ok = match is None
            checks["duplicate"] = {
                "passed": dup_ok,
                "phash": phash_hex,
                "threshold": int(duplicate_threshold),
                "match": match,
            }
            if not dup_ok:
                reasons.append(
                    f"Ảnh trùng lặp với ảnh đã đăng (khoảng cách {match['distance']} ≤ {duplicate_threshold})"
                )
        else:
            checks["duplicate"] = {"passed": True, "error": "không tính được hash"}
    except Exception as exc:  # noqa: BLE001
        checks["duplicate"] = {"passed": True, "error": str(exc)}

    # ------------------------------------------------------------------
    # 6) NHẬN DIỆN ẢNH AI QUA METADATA (thông tin, KHÔNG chặn ảnh)
    #    - Người đăng có thể tự khai báo (declared_ai)
    #    - Hệ thống đọc C2PA/EXIF/XMP để phát hiện dấu hiệu AI
    # ------------------------------------------------------------------
    try:
        ai_info = ai_image_detection.detect_ai_metadata(img, declared=declared_ai)
        is_ai = bool(ai_info.get("detected_ai"))
        checks["ai"] = {
            "passed": True,  # không phải điều kiện từ chối
            "is_ai": is_ai,
            "declared": bool(ai_info.get("declared_ai")),
            "detected": bool(ai_info.get("detected_ai")),
            "confidence": ai_info.get("confidence", 0.0),
            "generator": ai_info.get("generator"),
            "signals": ai_info.get("signals", []),
            "metadata_source": ai_info.get("metadata_source"),
            "undeclared_ai": is_ai and not declared_ai,
        }
    except Exception as exc:  # noqa: BLE001
        checks["ai"] = {
            "passed": True,
            "is_ai": bool(declared_ai),
            "declared": bool(declared_ai),
            "detected": False,
            "confidence": 1.0 if declared_ai else 0.0,
            "generator": None,
            "signals": [],
            "error": str(exc),
        }

    return {
        "valid": len(reasons) == 0,
        "reasons": reasons,
        "checks": checks,
        "phash": phash_hex,
    }


def main():
    # Đảm bảo stdout/stderr luôn là UTF-8 (khi gọi qua pipe từ Node,
    # Windows mặc định dùng cp1252 gây lỗi mã hóa tiếng Việt).
    for stream in (sys.stdout, sys.stderr):
        try:
            stream.reconfigure(encoding="utf-8")  # type: ignore[attr-defined]
        except Exception:  # noqa: BLE001
            pass

    parser = argparse.ArgumentParser(description="Kiểm duyệt 1 ảnh và xuất JSON")
    parser.add_argument("--image", required=True, help="Đường dẫn ảnh cần kiểm tra")
    parser.add_argument("--hash-db", default=None, help="File JSON chứa CSDL hash để phát hiện trùng lặp")
    parser.add_argument("--blur-threshold", type=float, default=DEFAULT_BLUR_THRESHOLD)
    parser.add_argument("--screenshot-threshold", type=float, default=DEFAULT_SCREENSHOT_THRESHOLD)
    parser.add_argument("--duplicate-threshold", type=int, default=DEFAULT_DUPLICATE_THRESHOLD)
    parser.add_argument("--declared-ai", action="store_true",
                        help="Người đăng tự khai báo ảnh này do AI tạo")
    args = parser.parse_args()

    real_stdout = sys.stdout
    # Chuyển mọi print của các tool con sang stderr để stdout chỉ còn JSON
    with contextlib.redirect_stdout(sys.stderr):
        result = validate_image(
            image_path=args.image,
            hash_db_path=args.hash_db,
            blur_threshold=args.blur_threshold,
            screenshot_threshold=args.screenshot_threshold,
            duplicate_threshold=args.duplicate_threshold,
            declared_ai=args.declared_ai,
        )

    print(json.dumps(result, ensure_ascii=True), file=real_stdout)
    if result.get("fatal"):
        sys.exit(1)
    sys.exit(0)


if __name__ == "__main__":
    main()
