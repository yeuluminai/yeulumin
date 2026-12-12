import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";

// Forwards an image to the self-hosted rembg service (services/rembg) and returns the
// transparent PNG. The service URL and key stay on the server; only logged-in users may call it.

const MAX_BYTES = 10 * 1024 * 1024;
// Covers a sleeping host waking up (Render's free tier can take about a minute) plus processing
const TIMEOUT_MS = 110_000;
export const maxDuration = 120;

const fail = (status: number, error: string) => NextResponse.json({ success: false, error }, { status });

async function isLoggedIn(req: NextRequest): Promise<boolean> {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !anonKey) return process.env.NODE_ENV !== "production"; // local dev without Supabase
  const token = req.headers.get("authorization")?.match(/^Bearer (.+)$/)?.[1];
  if (!token) return false;
  const supabase = createClient(url, anonKey, { auth: { persistSession: false } });
  const { data, error } = await supabase.auth.getUser(token);
  return !error && !!data.user;
}

export async function POST(req: NextRequest) {
  const serviceUrl = process.env.REMBG_URL;
  const serviceKey = process.env.REMBG_API_KEY;
  if (!serviceUrl || !serviceKey) {
    return fail(503, "Background removal isn't set up yet (REMBG_URL / REMBG_API_KEY missing).");
  }

  if (!(await isLoggedIn(req))) return fail(401, "Please log in to remove backgrounds.");

  const form = await req.formData().catch(() => null);
  const file = form?.get("file");
  if (!(file instanceof Blob)) return fail(400, "No image was sent.");
  if (!file.type.startsWith("image/")) return fail(400, "Please send an image file.");
  if (file.size > MAX_BYTES) return fail(413, "Image is too large. Please use one under 10MB.");

  const upstream = new FormData();
  upstream.append("file", file, "image");

  try {
    const res = await fetch(`${serviceUrl.replace(/\/$/, "")}/remove`, {
      method: "POST",
      headers: { "X-API-Key": serviceKey },
      body: upstream,
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!res.ok) {
      const detail = await res.json().then((d) => d?.detail).catch(() => null);
      console.error("rembg service error:", res.status, detail);
      if (res.status === 413) return fail(413, typeof detail === "string" ? detail : "Image is too large.");
      if (res.status === 400) return fail(400, "That image couldn't be read. Please try another one.");
      if (res.status === 503) return fail(503, "Background removal is starting up. Please try again in a minute.");
      // 502/504 come from the host when the service crashed or is restarting
      if (res.status === 502 || res.status === 504) {
        return fail(503, "Background removal is temporarily unavailable. Please try again in a minute.");
      }
      return fail(502, "Background removal failed. Please try again.");
    }
    const png = await res.arrayBuffer();
    return new NextResponse(png, { headers: { "Content-Type": "image/png", "Cache-Control": "no-store" } });
  } catch (err) {
    console.error("rembg service unreachable:", err);
    const timedOut = err instanceof Error && err.name === "TimeoutError";
    return fail(timedOut ? 504 : 502, timedOut ? "Background removal took too long. Please try again." : "Background removal service is unavailable.");
  }
}
