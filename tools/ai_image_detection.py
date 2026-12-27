"""
Phát hiện ảnh do AI tạo dựa trên METADATA (không phân tích nội dung ảnh).

Nguồn metadata được đọc theo thứ tự ưu tiên:
  1. C2PA manifest  — qua `c2patool` nếu đã cài (chuẩn Content Credentials).
  2. exiftool       — nếu đã cài (đọc EXIF / XMP / IPTC đầy đủ).
  3. Bộ đọc nội bộ  — PIL đọc EXIF + PNG tEXt/iTXt + XMP (không cần cài thêm).

Các dấu hiệu AI được nhận diện:
  - C2PA `digitalSourceType` = trainedAlgorithmicMedia / compositeWithTrainedAlgorithmicMedia
  - XMP `DigitalSourceType` tương tự
  - Prompt của Stable Diffusion / Automatic1111 (PNG chunk "parameters", có "Steps:", "Sampler:")
  - Workflow ComfyUI (PNG chunk "workflow" / "prompt" dạng JSON node graph)
  - Tên công cụ sinh ảnh: Midjourney, DALL·E, Stable Diffusion, Firefly, Imagen,
    Gemini, Leonardo, NovelAI, ComfyUI, Automatic1111...

Cách dùng:
    python tools/ai_image_detection.py --image path/to/image.jpg
    python tools/ai_image_detection.py --image a.png --declared   # người bán tự khai

Kết quả: MỘT dòng JSON ra stdout.
"""

import argparse
import json
import re
import shutil
import subprocess
import sys
from pathlib import Path

# ---------------------------------------------------------------------------
# Từ khóa nhận diện công cụ AI
# ---------------------------------------------------------------------------
# Lưu ý: KHÔNG đưa "photoshop" vào đây — Photoshop là công cụ chỉnh sửa thông thường.
AI_TOOL_PATTERNS = [
    (re.compile(r"midjourney", re.I), "Midjourney"),
    (re.compile(r"dall[\s\-·.]?e\b|openai", re.I), "DALL·E / OpenAI"),
    (re.compile(r"stable[\s\-]?diffusion|sdxl|sd[\s\-]?1\.5|sd[\s\-]?2\.1", re.I), "Stable Diffusion"),
    (re.compile(r"automatic1111|a1111|webui", re.I), "Automatic1111 WebUI"),
    (re.compile(r"comfyui", re.I), "ComfyUI"),
    (re.compile(r"adobe[\s\-]?firefly|firefly", re.I), "Adobe Firefly"),
    (re.compile(r"imagen", re.I), "Google Imagen"),
    (re.compile(r"gemini", re.I), "Google Gemini"),
    (re.compile(r"leonardo\.?ai", re.I), "Leonardo AI"),
    (re.compile(r"novelai", re.I), "NovelAI"),
    (re.compile(r"invokeai", re.I), "InvokeAI"),
    (re.compile(r"flux\.?1|black[\s\-]?forest", re.I), "FLUX / Black Forest Labs"),
    (re.compile(r"bing\s*image\s*creator|designer", re.I), "Bing Image Creator"),
    (re.compile(r"grok|xai", re.I), "Grok / xAI"),
    (re.compile(r"recraft", re.I), "Recraft"),
    (re.compile(r"ideogram", re.I), "Ideogram"),
]

# Giá trị digitalSourceType đánh dấu nội dung do AI tạo
AI_SOURCE_TYPES = (
    "trainedalgorithmicmedia",
    "compositewithtrainedalgorithmicmedia",
    "algorithmicmedia",
    "trainedalgorithmic",
)

# Khóa metadata chứa prompt / workflow
PROMPT_KEYS = (
    "parameters",
    "prompt",
    "workflow",
    "negative_prompt",
    "negativeprompt",
    "sd-metadata",
    "dream",
    "invokeai_metadata",
    "invokeai_graph",
    "a1111_parameters",
)

# Regex nhận diện prompt của Stable Diffusion / A1111
SD_PROMPT_RE = re.compile(
    r"(steps\s*:\s*\d+|sampler\s*:|cfg\s*scale\s*:|seed\s*:\s*\d+|"
    r"negative prompt\s*:|denoising strength\s*:)",
    re.I,
)

# Giới hạn kích thước metadata đọc được (tránh ảnh có XMP khổng lồ)
MAX_META_CHARS = 200_000


def _decode_if_bytes(value):
    if isinstance(value, bytes):
        return value[:MAX_META_CHARS].decode("utf-8", errors="replace")
    return str(value)[:MAX_META_CHARS]


def _flatten(value, prefix=""):
    """Chuyển dict/list lồng nhau thành danh sách (key, value_text)."""
    items = []
    if isinstance(value, dict):
        for k, v in value.items():
            items.extend(_flatten(v, f"{prefix}.{k}" if prefix else str(k)))
    elif isinstance(value, (list, tuple)):
        for i, v in enumerate(value):
            items.extend(_flatten(v, f"{prefix}[{i}]"))
    else:
        items.append((prefix, _decode_if_bytes(value)))
    return items


# ---------------------------------------------------------------------------
# 1) c2patool
# ---------------------------------------------------------------------------
def read_c2pa(image_path):
    """Đọc C2PA manifest qua c2patool. Trả về dict hoặc None nếu không có."""
    exe = shutil.which("c2patool")
    if not exe:
        return None
    try:
        proc = subprocess.run(
            [exe, str(image_path), "--info"],
            capture_output=True,
            text=True,
            timeout=30,
            encoding="utf-8",
            errors="replace",
        )
    except Exception:  # noqa: BLE001
        return None

    output = (proc.stdout or "") + (proc.stderr or "")
    if proc.returncode != 0 or not output.strip():
        return None

    # c2patool --info in text; thử parse JSON nếu có, ngược lại giữ text
    parsed = None
    start = output.find("{")
    if start != -1:
        try:
            parsed = json.loads(output[start:])
        except Exception:  # noqa: BLE001
            parsed = None

    return {"raw": output[:MAX_META_CHARS], "json": parsed}


# ---------------------------------------------------------------------------
# 2) exiftool
# ---------------------------------------------------------------------------
def read_exiftool(image_path):
    """Đọc toàn bộ metadata qua exiftool -j. Trả về list (key, value)."""
    exe = shutil.which("exiftool")
    if not exe:
        return None
    try:
        proc = subprocess.run(
            [exe, "-j", "-G1", "-a", "-u", "-s", str(image_path)],
            capture_output=True,
            text=True,
            timeout=30,
            encoding="utf-8",
            errors="replace",
        )
        if proc.returncode != 0 or not proc.stdout.strip():
            return None
        data = json.loads(proc.stdout)
        if not isinstance(data, list) or not data:
            return None
        return _flatten(data[0])
    except Exception:  # noqa: BLE001
        return None


# ---------------------------------------------------------------------------
# 3) Bộ đọc nội bộ bằng Pillow
# ---------------------------------------------------------------------------
def read_internal(image_path):
    """Đọc EXIF + PNG text chunks + XMP bằng Pillow."""
    from PIL import Image

    items = []
    try:
        with Image.open(image_path) as img:
            # EXIF
            try:
                exif = img.getexif()
                for tag_id, value in exif.items():
                    items.append((f"EXIF.{tag_id}", _decode_if_bytes(value)))
                # IFD con (Exif, GPS...) chứa phần lớn thông tin
                for ifd_name in ("Exif", "GPSInfo", "Interop"):
                    try:
                        ifd = exif.get_ifd(getattr(__import__("PIL.ExifTags", fromlist=["TAGS"]), "TAGS").get(ifd_name, 0))
                        for tag_id, value in ifd.items():
                            items.append((f"EXIF.{ifd_name}.{tag_id}", _decode_if_bytes(value)))
                    except Exception:  # noqa: BLE001
                        pass
            except Exception:  # noqa: BLE001
                pass

            # PNG tEXt / iTXt / zTXt + các info khác
            for key, value in (img.info or {}).items():
                key_l = str(key)
                if key_l.lower() in ("icc_profile", "exif", "dpi", "transparency"):
                    continue
                items.append((f"INFO.{key_l}", _decode_if_bytes(value)))

            # XMP (JPEG APP1, PNG iTXt XML:com.adobe.xmp, WebP)
            try:
                xmp = img.info.get("xmp")
                if xmp:
                    items.append(("XMP", _decode_if_bytes(xmp)))
            except Exception:  # noqa: BLE001
                pass
            try:
                xmp_dict = img.getxmp()
                if xmp_dict:
                    items.extend(_flatten(xmp_dict, "XMP"))
            except Exception:  # noqa: BLE001
                pass
    except Exception:  # noqa: BLE001
        return None

    return items


# ---------------------------------------------------------------------------
# Phân tích
# ---------------------------------------------------------------------------
def analyze(items, declared=False, c2pa=None):
    """Phân tích metadata -> (detected, confidence, generator, signals)."""
    signals = []
    confidence = 0.0
    generator = None

    blob_parts = []
    keyed = []
    for key, value in items or []:
        key_l = key.lower()
        value_s = str(value)
        blob_parts.append(f"{key}={value_s}")
        keyed.append((key_l, value_s))

    blob = "\n".join(blob_parts)[:MAX_META_CHARS]

    # --- C2PA ---
    if c2pa:
        c2pa_text = c2pa.get("raw", "")
        if "trainedalgorithmicmedia" in c2pa_text.lower().replace(" ", ""):
            signals.append("C2PA: digitalSourceType = trainedAlgorithmicMedia")
            confidence = max(confidence, 0.99)
        elif re.search(r"c2pa\.actions|c2pa\.created|claim_generator", c2pa_text, re.I):
            signals.append("Có C2PA Content Credentials")
            confidence = max(confidence, 0.60)
        c2pa_gen = re.search(r"claim[_ ]generator[^A-Za-z0-9]+([^,\n\"}]+)", c2pa_text, re.I)
        if c2pa_gen:
            candidate = c2pa_gen.group(1).strip()
            for pattern, name in AI_TOOL_PATTERNS:
                if pattern.search(candidate):
                    generator = generator or name
                    signals.append(f"C2PA claim_generator: {candidate[:80]}")
                    confidence = max(confidence, 0.95)
                    break

    # --- digitalSourceType (XMP / IPTC / exiftool) ---
    for key_l, value in keyed:
        v_low = value.lower().replace(" ", "")
        if "digitalsourcetype" in key_l or "digitalsourcetype" in v_low:
            if any(t in v_low for t in AI_SOURCE_TYPES):
                signals.append(f"digitalSourceType = {value[:120]}")
                confidence = max(confidence, 0.98)

    # --- Prompt / workflow ---
    for key_l, value in keyed:
        if any(pk in key_l for pk in PROMPT_KEYS):
            if SD_PROMPT_RE.search(value):
                signals.append(f"Prompt Stable Diffusion trong metadata ({key_l})")
                confidence = max(confidence, 0.97)
                generator = generator or "Stable Diffusion"
            elif value.strip().startswith("{") and (
                "nodes" in value or "class_type" in value or "workflow" in key_l
            ):
                signals.append(f"Workflow ComfyUI trong metadata ({key_l})")
                confidence = max(confidence, 0.95)
                generator = generator or "ComfyUI"
            elif len(value.strip()) > 40:
                # Có prompt dài nhưng không khớp mẫu SD
                signals.append(f"Có trường prompt trong metadata ({key_l})")
                confidence = max(confidence, 0.70)

    # --- Tên công cụ AI ---
    for pattern, name in AI_TOOL_PATTERNS:
        if pattern.search(blob):
            generator = generator or name
            signals.append(f"Metadata nhắc tới công cụ AI: {name}")
            confidence = max(confidence, 0.90)
            break

    detected = confidence >= 0.70

    if declared:
        signals.insert(0, "Người đăng tự khai báo ảnh do AI tạo")
        detected = True
        confidence = max(confidence, 1.0)

    return detected, round(confidence, 3), generator, signals


def detect_ai_metadata(image_path, declared=False):
    """API chính: đọc metadata và trả về dict kết quả."""
    path = Path(image_path)
    if not path.exists():
        return {
            "declared_ai": bool(declared),
            "detected_ai": bool(declared),
            "confidence": 1.0 if declared else 0.0,
            "generator": None,
            "signals": [],
            "error": "Không tìm thấy ảnh",
        }

    c2pa = read_c2pa(path)
    exif_items = read_exiftool(path)
    source = "exiftool" if exif_items is not None else "internal"

    if exif_items is None:
        exif_items = read_internal(path)
        if exif_items is None:
            return {
                "declared_ai": bool(declared),
                "detected_ai": bool(declared),
                "confidence": 1.0 if declared else 0.0,
                "generator": None,
                "signals": [],
                "error": "Không đọc được metadata ảnh",
            }

    # Bổ sung XMP nếu exiftool không trả về
    if source == "exiftool":
        internal = read_internal(path)
        if internal:
            exif_items = list(exif_items) + list(internal)

    detected, confidence, generator, signals = analyze(exif_items, declared, c2pa)

    return {
        "declared_ai": bool(declared),
        "detected_ai": detected,
        "confidence": confidence,
        "generator": generator,
        "signals": signals,
        "metadata_source": source,
        "c2pa_available": shutil.which("c2patool") is not None,
        "exiftool_available": shutil.which("exiftool") is not None,
    }


def main():
    for stream in (sys.stdout, sys.stderr):
        try:
            stream.reconfigure(encoding="utf-8")  # type: ignore[attr-defined]
        except Exception:  # noqa: BLE001
            pass

    parser = argparse.ArgumentParser(description="Phát hiện ảnh AI qua metadata")
    parser.add_argument("--image", required=True, help="Đường dẫn ảnh")
    parser.add_argument("--declared", action="store_true", help="Người đăng tự khai báo là ảnh AI")
    args = parser.parse_args()

    result = detect_ai_metadata(args.image, declared=args.declared)
    print(json.dumps(result, ensure_ascii=True))
    sys.exit(0)


if __name__ == "__main__":
    main()
