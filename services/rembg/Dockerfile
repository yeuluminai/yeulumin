FROM python:3.11-slim

# Model baked into the image. Override at build time (e.g. a REMBG_MODEL env var on Render,
# or `docker build --build-arg REMBG_MODEL=isnet-general-use .`). u2netp fits 512 MB instances;
# isnet-general-use gives cleaner edges but needs about 2 GB of RAM while processing an image
# (it loads fine on 512 MB, then gets killed on the first request).
ARG REMBG_MODEL=u2netp

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    REMBG_MODEL_DIR=/models \
    REMBG_MODEL=${REMBG_MODEL} \
    OMP_NUM_THREADS=1 \
    MALLOC_ARENA_MAX=2

WORKDIR /app

COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

# Download the model at build time so containers start without fetching it
RUN mkdir -p /models && python -c "import os, urllib.request; m = os.environ['REMBG_MODEL']; \
    urllib.request.urlretrieve(f'https://github.com/danielgatis/rembg/releases/download/v0.0.0/{m}.onnx', f'/models/{m}.onnx')"

COPY app.py .

RUN useradd --create-home appuser && chown -R appuser /models
USER appuser

# Most container hosts (Cloud Run, Railway, Render) pass the port in $PORT
ENV PORT=8080
EXPOSE 8080
CMD ["sh", "-c", "uvicorn app:app --host 0.0.0.0 --port ${PORT} --workers 1"]
