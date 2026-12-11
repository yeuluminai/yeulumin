"""Background-removal service for the Design Lab.

POST /remove  (multipart: file=<image>)  ->  image/png with a transparent background
Requires the X-API-Key header to match REMBG_API_KEY. Not meant to be called from
browsers directly: the Next.js route /api/remove-bg checks the user and forwards here.
"""

import hmac
import io
import os

from fastapi import FastAPI, File, Header, HTTPException, UploadFile
from fastapi.responses import Response
from PIL import Image, UnidentifiedImageError
from rembg import new_session, remove

API_KEY = os.environ.get("REMBG_API_KEY", "")
MODEL = os.environ.get("REMBG_MODEL", "isnet-general-use")
MAX_BYTES = int(os.environ.get("REMBG_MAX_BYTES", str(10 * 1024 * 1024)))
MAX_SIDE = int(os.environ.get("REMBG_MAX_SIDE", "2048"))

if not API_KEY:
    raise RuntimeError("Set REMBG_API_KEY before starting the service.")

# Load the model once at startup so requests don't pay for it
session = new_session(MODEL)
app = FastAPI(title="rembg service", docs_url=None, redoc_url=None)


@app.get("/health")
def health():
    return {"ok": True, "model": MODEL}


@app.post("/remove")
async def remove_background(file: UploadFile = File(...), x_api_key: str = Header(default="")):
    if not hmac.compare_digest(x_api_key, API_KEY):
        raise HTTPException(status_code=401, detail="Invalid API key")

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

    result = remove(image.convert("RGBA"), session=session)
    out = io.BytesIO()
    result.save(out, format="PNG", optimize=True)
    return Response(content=out.getvalue(), media_type="image/png", headers={"Cache-Control": "no-store"})
