"""
Microservice giữ model embedding trong RAM để backend Node gọi mỗi khi tìm kiếm.

Lý do tồn tại: `tools/embedding_search.py` phải load model mỗi lần chạy (~13s).
Với endpoint HTTP thì không thể chấp nhận độ trễ đó, nên tách thành service
chạy nền, model nạp 1 lần lúc khởi động.

Chạy:
    python tools/embedding_service.py
    # hoặc đổi cổng / model:
    EMBEDDING_PORT=8010 EMBEDDING_MODEL=intfloat/multilingual-e5-small python tools/embedding_service.py

API:
    GET  /health                     -> {"status":"ok","model":...,"dim":384}
    POST /embed  {"texts": [...], "prefix": "query"|"passage"|"none"}
         -> {"vectors": [[...]], "dim": 384, "model": "..."}

Lưu ý: model E5 yêu cầu prefix "query: " cho câu hỏi và "passage: " cho văn bản.
Backend Node sẽ gửi prefix tương ứng.
"""
from __future__ import annotations

import os
import sys
import threading
import time
from contextlib import asynccontextmanager
from pathlib import Path
from typing import List, Literal

import numpy as np
from fastapi import FastAPI, HTTPException
from pydantic import BaseModel, Field

PROJECT_ROOT = Path(__file__).resolve().parent.parent
LOCAL_MODEL_DIR = PROJECT_ROOT / "models" / "multilingual-e5-small"
DEFAULT_MODEL = "intfloat/multilingual-e5-small"

MODEL_NAME = os.environ.get("EMBEDDING_MODEL", DEFAULT_MODEL)
PORT = int(os.environ.get("EMBEDDING_PORT", "8010"))
HOST = os.environ.get("EMBEDDING_HOST", "127.0.0.1")
DEVICE = os.environ.get("EMBEDDING_DEVICE", "cpu")
MAX_BATCH = int(os.environ.get("EMBEDDING_MAX_BATCH", "64"))

PREFIXES = {
    "query": "query: ",
    "passage": "passage: ",
    "none": "",
}


def resolve_model(model_name: str) -> str:
    """Ưu tiên model đã tải sẵn trong models/ (tránh lỗi SSL của proxy)."""
    if model_name in (DEFAULT_MODEL, "multilingual-e5-small") and LOCAL_MODEL_DIR.exists():
        return str(LOCAL_MODEL_DIR)
    return model_name


class EmbedRequest(BaseModel):
    texts: List[str] = Field(..., min_length=1)
    prefix: Literal["query", "passage", "none"] = "query"
    normalize: bool = True


class EmbedResponse(BaseModel):
    vectors: List[List[float]]
    dim: int
    model: str


_model = None
_model_path: str = ""
_load_error: str | None = None
_model_lock = threading.Lock()


def get_model():
    """Nạp model lười (lần gọi đầu) và giữ trong RAM."""
    with _model_lock:
        return _load_model_once()


def _load_model_once():
    global _model, _model_path, _load_error

    if _model is not None:
        return _model
    if _load_error is not None:
        raise HTTPException(status_code=503, detail=_load_error)

    try:
        from sentence_transformers import SentenceTransformer

        _model_path = resolve_model(MODEL_NAME)
        started = time.time()
        print(f"[embedding-service] Đang nạp model: {_model_path}", flush=True)
        _model = SentenceTransformer(_model_path, device=DEVICE)
        print(
            f"[embedding-service] Nạp xong sau {time.time() - started:.1f}s "
            f"(dim={_model.get_sentence_embedding_dimension()})",
            flush=True,
        )
        return _model
    except Exception as exc:  # noqa: BLE001
        _load_error = f"Không nạp được model: {exc}"
        raise HTTPException(status_code=503, detail=_load_error) from exc


def _warmup() -> None:
    """Nạp model ngay sau khi server khởi động (chạy nền) để request đầu không bị 150s."""
    try:
        get_model()
        print("[embedding-service] Warm-up xong — sẵn sàng nhận request", flush=True)
    except Exception as exc:  # noqa: BLE001
        print(f"[embedding-service] Warm-up lỗi: {exc}", flush=True)


@asynccontextmanager
async def lifespan(_app: FastAPI):
    """Nạp model ngay sau khi server khởi động (chạy nền) — request đầu không bị 150s."""
    if os.environ.get("EMBEDDING_WARMUP", "true").lower() not in ("0", "false", "no"):
        threading.Thread(target=_warmup, name="warmup", daemon=True).start()
    yield


app = FastAPI(title="TroApp Embedding Service", version="1.0.0", lifespan=lifespan)


@app.get("/health")
def health() -> dict:
    dim = None
    if _model is not None:
        dim = int(_model.get_sentence_embedding_dimension())
    return {
        "status": "ok" if _model is not None else "loading",
        "model": _model_path or MODEL_NAME,
        "dim": dim,
        "error": _load_error,
    }


@app.post("/embed", response_model=EmbedResponse)
def embed(req: EmbedRequest) -> EmbedResponse:
    if len(req.texts) > MAX_BATCH:
        raise HTTPException(status_code=400, detail=f"Tối đa {MAX_BATCH} văn bản mỗi lần")

    model = get_model()
    prefix = PREFIXES[req.prefix]

    inputs = [f"{prefix}{t}" for t in req.texts]

    vectors = model.encode(
        inputs,
        normalize_embeddings=req.normalize,
        convert_to_numpy=True,
        show_progress_bar=False,
    )

    if isinstance(vectors, np.ndarray) and vectors.ndim == 1:
        vectors = vectors.reshape(1, -1)

    dim = int(model.get_sentence_embedding_dimension())
    return EmbedResponse(
        vectors=[[float(x) for x in row] for row in vectors],
        dim=dim,
        model=_model_path or MODEL_NAME,
    )


def main() -> None:
    import uvicorn

    print(
        f"[embedding-service] {HOST}:{PORT} | model={resolve_model(MODEL_NAME)} | device={DEVICE}",
        flush=True,
    )
    uvicorn.run(app, host=HOST, port=PORT, log_level="info")


if __name__ == "__main__":
    # Windows có thể dùng cp1252 khi stdout được chuyển vào pipe.
    sys.stdout.reconfigure(encoding="utf-8", errors="backslashreplace")
    try:
        main()
    except KeyboardInterrupt:
        sys.exit(0)
