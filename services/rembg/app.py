"""Background-removal service for the Design Lab.

POST /remove  (multipart: file=<image>)  ->  image/png with a transparent background
Requires the X-API-Key header to match REMBG_API_KEY. Not meant to be called from
browsers directly: the Next.js route /api/remove-bg checks the user and forwards here.

The model loads in a background thread so the server opens its port immediately
(hosts like Render give up if no port opens within a few minutes). Until it is ready,
/remove answers 503 and /health reports "ready": false.
"""

import gc
import hmac
import io
import logging
import os
import threading
import time
from contextlib import asynccontextmanager

import onnxruntime as ort
from fastapi import FastAPI, File, Header, HTTPException, UploadFile
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import Response
from PIL import Image, ImageChops, ImageOps, UnidentifiedImageError
from rembg import new_session, remove

API_KEY = os.environ.get("REMBG_API_KEY", "")
MODEL = os.environ.get("REMBG_MODEL", "u2netp")
MAX_BYTES = int(os.environ.get("REMBG_MAX_BYTES", str(10 * 1024 * 1024)))
MAX_SIDE = int(os.environ.get("REMBG_MAX_SIDE", "2048"))
THREADS = int(os.environ.get("REMBG_THREADS", "1"))
# The model runs on a copy no larger than this; its mask is then scaled up to the original.
# Keeps peak memory low on small instances (the models work at 320–1024 px internally anyway).
WORK_SIDE = int(os.environ.get("REMBG_WORK_SIDE", "1024"))

if not API_KEY:
    raise RuntimeError("Set REMBG_API_KEY before starting the service.")

log = logging.getLogger("rembg-service")
logging.basicConfig(level=logging.INFO)

state = {"session": None, "error": None}
infer_lock = threading.Lock()  # one image at a time keeps peak memory predictable


def lean_session_options() -> ort.SessionOptions:
    """Trade a little speed for much lower memory (fits small instances)."""
    opts = ort.SessionOptions()
    opts.enable_cpu_mem_arena = False  # don't keep a large pre-allocated memory pool
    opts.enable_mem_pattern = False
    opts.intra_op_num_threads = THREADS
    opts.inter_op_num_threads = 1
    opts.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_BASIC
    return opts


def load_model():
    started = time.monotonic()
    try:
        state["session"] = new_session(MODEL, sess_opts=lean_session_options())
        log.info("Model %s ready in %.1fs", MODEL, time.monotonic() - started)
    except Exception as err:  # keep serving /health so the failure is visible
        state["error"] = str(err)
        log.exception("Model %s failed to load", MODEL)


@asynccontextmanager
async def lifespan(_app: FastAPI):
    threading.Thread(target=load_model, daemon=True).start()
    yield


app = FastAPI(title="rembg service", docs_url=None, redoc_url=None, lifespan=lifespan)


@app.get("/health")
def health():
    return {"ok": state["error"] is None, "ready": state["session"] is not None, "model": MODEL, "error": state["error"]}


def run_removal(image: Image.Image) -> bytes:
    image = ImageOps.exif_transpose(image)  # match the orientation the model sees
    full = image.convert("RGBA")
    del image

    small = full.convert("RGB")
    small.thumbnail((WORK_SIDE, WORK_SIDE), Image.Resampling.LANCZOS)
    with infer_lock:
        mask = remove(small, session=state["session"], only_mask=True)
    del small

    mask = mask.convert("L").resize(full.size, Image.Resampling.BILINEAR)
    # Keep any transparency the original already had
    mask = ImageChops.multiply(full.getchannel("A"), mask)
    full.putalpha(mask)
    del mask

    out = io.BytesIO()
    full.save(out, format="PNG", compress_level=6)
    del full
    gc.collect()
    return out.getvalue()


@app.post("/remove")
async def remove_background(file: UploadFile = File(...), x_api_key: str = Header(default="")):
    if not hmac.compare_digest(x_api_key, API_KEY):
        raise HTTPException(status_code=401, detail="Invalid API key")
    if state["session"] is None:
        raise HTTPException(status_code=503, detail="Model is still loading" if not state["error"] else "Model failed to load")

    data = await file.read(MAX_BYTES + 1)
    if len(data) > MAX_BYTES:
        raise HTTPException(status_code=413, detail="Image is too large")

    try:
        image = Image.open(io.BytesIO(data))
        image.load()
    except (UnidentifiedImageError, OSError):
        raise HTTPException(status_code=400, detail="Not a readable image")

    # Keep the original pixel size (the app's crop coordinates refer to it) unless it is huge
    if max(image.size) > MAX_SIDE:
        raise HTTPException(status_code=413, detail=f"Image sides must be at most {MAX_SIDE}px")

    png = await run_in_threadpool(run_removal, image)
    return Response(content=png, media_type="image/png", headers={"Cache-Control": "no-store"})
