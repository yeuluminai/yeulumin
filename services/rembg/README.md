# Background-removal service

A small HTTP service that runs [rembg](https://github.com/danielgatis/rembg)'s (MIT) background-removal
models directly on onnxruntime. The `rembg` package itself is deliberately not installed: importing it
loads numba/llvmlite (about 420 MB), which crashes a 512 MB instance on the first request. The Design Lab's
"Remove BG" button calls the Next.js route `/api/remove-bg`, which checks that the user is
logged in and forwards the image here with a shared key.

```
Browser ──▶ /api/remove-bg (login + size checks) ──▶ this service (X-API-Key) ──▶ transparent PNG
```

## Run locally

```bash
cd services/rembg
docker build -t yeulumin-rembg .
docker run --rm -p 7000:8080 -e REMBG_API_KEY=some-long-random-string yeulumin-rembg
```

Then in the app's `.env.local`:

```
REMBG_URL=http://localhost:7000
REMBG_API_KEY=some-long-random-string
```

Restart `npm run dev` after changing env vars. Check the service with `curl http://localhost:7000/health`.

## Deploy

Any container host works (Google Cloud Run, Railway, Render, Fly.io, a VPS). It runs on CPU:
the default `u2netp` model fits a 512 MB instance (about 60 MB idle, under 350 MB on a 2048 px image); plan for about 2 vCPU and 2 GB RAM if you switch to `isnet-general-use`. Set `REMBG_API_KEY` on the service and the same value plus
`REMBG_URL` (the service's URL) in the Next.js app's environment. Vercel can't host this service
itself (the model is too large for serverless functions), but a Vercel app can call it.

On hosts that scale to zero (Cloud Run), the first request after an idle period waits a few
seconds while the model loads.

## Settings (environment variables)

| Variable | Default | Notes |
|---|---|---|
| `REMBG_API_KEY` | (required) | Shared secret; requests without it get 401 |
| `REMBG_MODEL` | `u2netp` | One of `u2netp`, `silueta`, `u2net`, `isnet-general-use`. Build setting (`--build-arg`, or an env var on Render): rebuild after changing it. `u2netp` fits 512 MB instances; `isnet-general-use` needs about 2 GB; `birefnet-general` is best but heavier still |
| `REMBG_WORK_SIDE` | 1024 | The model runs on a copy no larger than this and the mask is scaled up to the original; lower it if memory is tight |
| `REMBG_THREADS` | 1 | CPU threads per image; raise on bigger instances for speed |
| `REMBG_MAX_BYTES` | 10 MB | Largest upload accepted |
| `REMBG_MAX_SIDE` | 2048 | Largest image side in pixels |

The model loads in the background after start-up: `/health` shows `"ready": true` once it can take requests (until then `/remove` answers 503).

Check each model's licence before using it commercially.
