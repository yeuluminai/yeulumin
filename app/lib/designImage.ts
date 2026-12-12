// Image processing for Design Lab layers: crop + rounded corners, and background removal.
import { supabase } from "./supabase";

type Rect = { x: number; y: number; w: number; h: number };

export const MAX_DESIGN_OUTPUT = 1024;

export function roundedRectPath(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  const rr = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.lineTo(x + w - rr, y);
  ctx.arcTo(x + w, y, x + w, y + rr, rr);
  ctx.lineTo(x + w, y + h - rr);
  ctx.arcTo(x + w, y + h, x + w - rr, y + h, rr);
  ctx.lineTo(x + rr, y + h);
  ctx.arcTo(x, y + h, x, y + h - rr, rr);
  ctx.lineTo(x, y + rr);
  ctx.arcTo(x, y, x + rr, y, rr);
  ctx.closePath();
}

export function loadImageElement(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("Could not load the image."));
    img.src = src;
  });
}

// The cropped region, clipped to a rounded rect and centered on a transparent square
// (square so prints never stretch on the garment). radius: 0–50, % of the shorter side.
export function drawCroppedSquare(img: HTMLImageElement, crop: Rect | null, radius: number): string {
  const c = crop ?? { x: 0, y: 0, w: img.naturalWidth, h: img.naturalHeight };
  const scale = Math.min(1, MAX_DESIGN_OUTPUT / Math.max(c.w, c.h));
  const outW = Math.max(1, Math.round(c.w * scale));
  const outH = Math.max(1, Math.round(c.h * scale));
  const side = Math.max(outW, outH);

  const canvas = document.createElement("canvas");
  canvas.width = side;
  canvas.height = side;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas not supported");
  const ox = (side - outW) / 2;
  const oy = (side - outH) / 2;
  ctx.save();
  roundedRectPath(ctx, ox, oy, outW, outH, (radius / 100) * Math.min(outW, outH));
  ctx.clip();
  ctx.drawImage(img, c.x, c.y, c.w, c.h, ox, oy, outW, outH);
  ctx.restore();
  return canvas.toDataURL("image/png");
}

export async function renderDesignImage(src: string, crop: Rect | null, radius: number): Promise<string> {
  return drawCroppedSquare(await loadImageElement(src), crop, radius);
}

// Sends an image to /api/remove-bg and returns the transparent PNG as a data URL.
// The result keeps the original pixel size, so existing crop coordinates still apply.
export async function removeBackground(src: string): Promise<string> {
  const blob = await fetch(src)
    .then((r) => {
      if (!r.ok) throw new Error();
      return r.blob();
    })
    .catch(() => {
      throw new Error("This image can't be processed. Try uploading it from your device instead.");
    });

  const form = new FormData();
  form.append("file", blob, "image");
  // Never let a stuck auth client keep the button spinning
  const session = await Promise.race([
    supabase.auth.getSession(),
    new Promise<never>((_, reject) =>
      setTimeout(() => reject(new Error("Couldn't check your login. Please refresh the page and try again.")), 10_000)
    ),
  ]);
  const token = session.data.session?.access_token;

  // The server allows 60s for the model plus up to a minute for a sleeping host to wake up
  const res = await fetch("/api/remove-bg", {
    method: "POST",
    headers: token ? { Authorization: `Bearer ${token}` } : undefined,
    body: form,
    signal: AbortSignal.timeout(130_000),
  }).catch((err) => {
    throw new Error(
      err instanceof Error && err.name === "TimeoutError"
        ? "Background removal took too long. Please try again."
        : "Couldn't reach the server. Check your connection and try again."
    );
  });
  if (!res.ok) {
    const body = await res.json().catch(() => null);
    throw new Error(body?.error || "Background removal failed. Please try again.");
  }

  const png = await res.blob();
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(new Error("Could not read the processed image."));
    reader.readAsDataURL(png);
  });
}
