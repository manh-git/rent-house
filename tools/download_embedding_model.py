"""
Tải model embedding về thư mục cục bộ `models/`.

Vì môi trường có proxy chặn chứng chỉ (MITM), script dùng urllib với
SSL verification tắt (tương đương `curl -k`). CHỈ dùng cho model công khai
từ HuggingFace trong môi trường phát triển.

Cách chạy:
    python tools/download_embedding_model.py
    python tools/download_embedding_model.py --model intfloat/multilingual-e5-small
    python tools/download_embedding_model.py --dest models/multilingual-e5-small --force
"""

import argparse
import json
import ssl
import sys
import urllib.request
from pathlib import Path

PROJECT_ROOT = Path(__file__).resolve().parent.parent

DEFAULT_MODEL = "intfloat/multilingual-e5-small"
DEFAULT_DEST = PROJECT_ROOT / "models" / "multilingual-e5-small"

# Các file cần cho sentence-transformers (bỏ qua onnx/openvino để tiết kiệm dung lượng)
REQUIRED_FILES = [
    "config.json",
    "modules.json",
    "sentence_bert_config.json",
    "special_tokens_map.json",
    "tokenizer.json",
    "tokenizer_config.json",
    "sentencepiece.bpe.model",
    "model.safetensors",
    "1_Pooling/config.json",
]


def make_opener():
    ctx = ssl.create_default_context()
    ctx.check_hostname = False
    ctx.verify_mode = ssl.CERT_NONE
    return urllib.request.build_opener(urllib.request.HTTPSHandler(context=ctx))


def download(url: str, dest: Path, opener) -> None:
    dest.parent.mkdir(parents=True, exist_ok=True)
    tmp = dest.with_suffix(dest.suffix + ".part")
    with opener.open(url, timeout=120) as resp, tmp.open("wb") as f:
        total = int(resp.headers.get("Content-Length") or 0)
        done = 0
        while True:
            chunk = resp.read(1024 * 256)
            if not chunk:
                break
            f.write(chunk)
            done += len(chunk)
            if total:
                pct = done * 100 / total
                print(f"\r    {dest.name}: {pct:5.1f}% ({done/1e6:.1f}/{total/1e6:.1f} MB)", end="")
    tmp.replace(dest)
    size_mb = dest.stat().st_size / 1e6
    print(f"\r    {dest.name}: xong ({size_mb:.1f} MB){' ' * 20}")


def main():
    parser = argparse.ArgumentParser(description="Tải model embedding từ HuggingFace")
    parser.add_argument("--model", default=DEFAULT_MODEL)
    parser.add_argument("--dest", default=str(DEFAULT_DEST))
    parser.add_argument("--force", action="store_true", help="Tải lại dù đã có")
    args = parser.parse_args()

    dest = Path(args.dest)
    base = f"https://huggingface.co/{args.model}/resolve/main"
    opener = make_opener()

    print(f"Model : {args.model}")
    print(f"Đích  : {dest}")

    # Lấy danh sách file thực tế (để phát hiện file mới/đổi tên)
    try:
        with opener.open(f"https://huggingface.co/api/models/{args.model}", timeout=60) as r:
            meta = json.load(r)
        available = {s["rfilename"] for s in meta.get("siblings", [])}
        files = [f for f in REQUIRED_FILES if f in available]
        missing = [f for f in REQUIRED_FILES if f not in available]
        if missing:
            print(f"[!] Không có trên repo (bỏ qua): {', '.join(missing)}")
    except Exception as exc:  # noqa: BLE001
        print(f"[!] Không lấy được danh sách file ({exc}); dùng danh sách mặc định.")
        files = REQUIRED_FILES

    for name in files:
        target = dest / name
        if target.exists() and target.stat().st_size > 0 and not args.force:
            print(f"    {name}: đã có ({target.stat().st_size/1e6:.1f} MB), bỏ qua")
            continue
        print(f"    Đang tải {name} ...")
        download(f"{base}/{name}", target, opener)

    print(f"\nHoàn tất. Dùng: --model \"{dest}\"")


if __name__ == "__main__":
    main()
