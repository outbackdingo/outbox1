/* Image upload for the editor: validate, downscale with a canvas, then POST /assets.
   Kept free of Tiptap so BlockPanel (eager) can use it. */
import { assetsApi, type UploadedAsset } from "../../api";

export const MAX_UPLOAD_BYTES = 1_572_864; // mirrors src/worker/lib/assets.ts
export const MAX_IMAGE_WIDTH = 1200; // 2x a 600px email, enough for retina
const SMALL_BYTES = 350 * 1024; // already-small files are sent untouched
const ACCEPT = ["image/png", "image/jpeg", "image/gif", "image/webp"];
export const ACCEPT_ATTR = ACCEPT.join(",");

export const isImageType = (t: string) => ACCEPT.includes(t.toLowerCase().replace("image/jpg", "image/jpeg"));

/** Image files in a clipboard or drag payload. Empty when the payload is text (even if a browser also attached an image). */
export function imageFilesFrom(dt: DataTransfer | null | undefined, { requireNoText = false } = {}): File[] {
  if (!dt) return [];
  const files = Array.from(dt.files ?? []).filter((f) => isImageType(f.type));
  if (!files.length) return [];
  // Pasting from a spreadsheet or page puts a rendered picture next to the real text: the text wins.
  if (requireNoText && dt.getData("text/plain").trim()) return [];
  return files;
}

/** Scale (w, h) down to at most `max` wide; never up. */
export function fitWidth(w: number, h: number, max = MAX_IMAGE_WIDTH): { w: number; h: number } {
  if (w <= max) return { w, h };
  return { w: max, h: Math.max(1, Math.round((h * max) / w)) };
}

/** Would mail clients be able to load this image URL? (https, not a local or private host) */
export function isInboxReachable(url: string): boolean {
  let u: URL;
  try { u = new URL(url); } catch { return !url.startsWith("{"); } // merge-tag sources are the author's call
  if (u.protocol !== "https:") return false;
  const h = u.hostname.toLowerCase();
  if (h === "localhost" || h.endsWith(".localhost") || h.endsWith(".local") || h === "[::1]") return false;
  return !/^(127\.|10\.|192\.168\.|169\.254\.)/.test(h) && !/^172\.(1[6-9]|2\d|3[01])\./.test(h);
}

const canvasBlob = (c: HTMLCanvasElement, type: string, q?: number) => new Promise<Blob | null>((res) => c.toBlob(res, type, q));

function hasAlpha(ctx: CanvasRenderingContext2D, w: number, h: number): boolean {
  const d = ctx.getImageData(0, 0, w, h).data;
  for (let i = 3; i < d.length; i += 4) if (d[i]! < 250) return true;
  return false;
}

const extFor = (t: string) => (t === "image/png" ? "png" : t === "image/gif" ? "gif" : t === "image/webp" ? "webp" : "jpg");
const withExt = (name: string, type: string) => `${name.replace(/\.[^.]+$/, "").slice(0, 100) || "image"}.${extFor(type)}`;

export interface Prepared { blob: Blob; filename: string; width: number; height: number }

/**
 * Downscale to ≤ 1200 px wide and re-encode so the file fits the 1.5 MB limit. Small files and GIFs (animation)
 * are kept as they are. Photos become JPEG at 0.85; images with transparency stay PNG/WebP-as-PNG.
 * Throws an Error with a user-facing message.
 */
export async function prepareImage(file: File): Promise<Prepared> {
  if (!isImageType(file.type)) throw new Error("Use a PNG, JPG, GIF or WebP image.");
  let bmp: ImageBitmap;
  try { bmp = await createImageBitmap(file); } catch { throw new Error("That file couldn't be read as an image."); }
  const { w, h } = fitWidth(bmp.width, bmp.height);
  const resized = w !== bmp.width;
  try {
    if (file.type === "image/gif") {
      if (file.size > MAX_UPLOAD_BYTES) throw new Error("This GIF is over 1.5 MB. Shrink it or host it elsewhere and paste its URL.");
      return { blob: file, filename: file.name || "image.gif", width: bmp.width, height: bmp.height };
    }
    if (!resized && file.size <= SMALL_BYTES) return { blob: file, filename: file.name || `image.${extFor(file.type)}`, width: bmp.width, height: bmp.height };

    const canvas = document.createElement("canvas");
    let cw = w, ch = h;
    const draw = () => {
      canvas.width = cw; canvas.height = ch;
      const ctx = canvas.getContext("2d", { willReadFrequently: true });
      if (!ctx) throw new Error("This browser can't resize images.");
      ctx.imageSmoothingQuality = "high";
      ctx.drawImage(bmp, 0, 0, cw, ch);
      return ctx;
    };
    const alpha = hasAlpha(draw(), cw, ch);
    // Transparent images keep PNG. Opaque ones: PNG when that is already small (logos, screenshots), else JPEG.
    for (let attempt = 0; attempt < 6; attempt++) {
      if (attempt > 0) { cw = Math.max(64, Math.round(cw * 0.8)); ch = Math.max(1, Math.round(ch * 0.8)); draw(); }
      if (alpha) {
        const b = await canvasBlob(canvas, "image/png");
        if (b && b.size <= MAX_UPLOAD_BYTES) return { blob: b, filename: withExt(file.name, "image/png"), width: cw, height: ch };
        continue;
      }
      if (file.type === "image/png") {
        const p = await canvasBlob(canvas, "image/png");
        if (p && p.size <= 600 * 1024) return { blob: p, filename: withExt(file.name, "image/png"), width: cw, height: ch };
      }
      for (const q of [0.85, 0.72]) {
        const j = await canvasBlob(canvas, "image/jpeg", q);
        if (j && j.size <= MAX_UPLOAD_BYTES) return { blob: j, filename: withExt(file.name, "image/jpeg"), width: cw, height: ch };
      }
    }
    throw new Error("This image is too large even after resizing. Try a smaller one.");
  } finally {
    bmp.close();
  }
}

/** Resize, then upload with progress (0..1). Throws an Error with a user-facing message. */
export async function uploadImage(file: File, onProgress?: (fraction: number) => void): Promise<UploadedAsset & { naturalWidth: number }> {
  const p = await prepareImage(file);
  const asset = await assetsApi.upload(p.blob, p.filename, onProgress);
  return { ...asset, naturalWidth: asset.width ?? p.width };
}

/** Attrs for a freshly uploaded image: its natural width when narrower than the email's content area, else full width. */
export function imageAttrsFor(asset: { url: string; naturalWidth: number }, contentWidth: number) {
  const natural = Math.round(asset.naturalWidth);
  return natural > 0 && natural < contentWidth
    ? { src: asset.url, width: natural, widthUnit: "px" as const }
    : { src: asset.url, width: 100, widthUnit: "%" as const };
}
