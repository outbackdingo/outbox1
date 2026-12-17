/* Editor image uploads: pure helpers (magic-byte sniffing, size validation, URL building). No D1 here so they
   unit-test without a Worker (see assets.test.ts). */

export const MAX_ASSET_BYTES = 1_572_864; // 1.5 MB: under D1's 2 MB row limit, with room for the other columns
export const ASSET_TYPES = ["image/png", "image/jpeg", "image/gif", "image/webp"] as const;
export type AssetType = (typeof ASSET_TYPES)[number];

export const EXT: Record<AssetType, string> = { "image/png": "png", "image/jpeg": "jpg", "image/gif": "gif", "image/webp": "webp" };

export interface Sniffed {
  type: AssetType;
  width: number | null;
  height: number | null;
}

const ascii = (b: Uint8Array, at: number, s: string) => {
  if (at + s.length > b.length) return false;
  for (let i = 0; i < s.length; i++) if (b[at + i] !== s.charCodeAt(i)) return false;
  return true;
};
const u16be = (b: Uint8Array, i: number) => ((b[i] ?? 0) << 8) | (b[i + 1] ?? 0);
const u16le = (b: Uint8Array, i: number) => (b[i] ?? 0) | ((b[i + 1] ?? 0) << 8);
const u24le = (b: Uint8Array, i: number) => (b[i] ?? 0) | ((b[i + 1] ?? 0) << 8) | ((b[i + 2] ?? 0) << 16);
const u32be = (b: Uint8Array, i: number) => (((b[i] ?? 0) * 2 ** 24) + ((b[i + 1] ?? 0) << 16) + ((b[i + 2] ?? 0) << 8) + (b[i + 3] ?? 0)) >>> 0;

function jpegSize(b: Uint8Array): { width: number; height: number } | null {
  let i = 2;
  while (i + 9 < b.length) {
    if (b[i] !== 0xff) { i++; continue; }
    const m = b[i + 1]!;
    if (m === 0xff) { i++; continue; }
    if (m === 0xd8 || m === 0x01 || (m >= 0xd0 && m <= 0xd7)) { i += 2; continue; } // markers without a length
    const len = u16be(b, i + 2);
    // SOF0-SOF15 except DHT (C4), JPG (C8), DAC (CC)
    if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return { height: u16be(b, i + 5), width: u16be(b, i + 7) };
    if (len < 2) return null;
    i += 2 + len;
  }
  return null;
}

function webpSize(b: Uint8Array): { width: number; height: number } | null {
  if (ascii(b, 12, "VP8 ") && b.length >= 30) return { width: u16le(b, 26) & 0x3fff, height: u16le(b, 28) & 0x3fff };
  if (ascii(b, 12, "VP8L") && b.length >= 25) {
    const bits = (b[21] ?? 0) | ((b[22] ?? 0) << 8) | ((b[23] ?? 0) << 16) | ((b[24] ?? 0) << 24);
    return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
  }
  if (ascii(b, 12, "VP8X") && b.length >= 30) return { width: u24le(b, 24) + 1, height: u24le(b, 27) + 1 };
  return null;
}

/** The image type from the file's own bytes (never from the client's Content-Type), plus its pixel size when readable. */
export function sniffImage(bytes: Uint8Array): Sniffed | null {
  const b = bytes;
  if (b.length >= 24 && b[0] === 0x89 && ascii(b, 1, "PNG\r\n") && b[6] === 0x1a && b[7] === 0x0a && ascii(b, 12, "IHDR"))
    return { type: "image/png", width: u32be(b, 16) || null, height: u32be(b, 20) || null };
  if (b.length >= 10 && (ascii(b, 0, "GIF87a") || ascii(b, 0, "GIF89a")))
    return { type: "image/gif", width: u16le(b, 6) || null, height: u16le(b, 8) || null };
  if (b.length >= 4 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) {
    const s = jpegSize(b);
    return { type: "image/jpeg", width: s?.width || null, height: s?.height || null };
  }
  if (b.length >= 16 && ascii(b, 0, "RIFF") && ascii(b, 8, "WEBP")) {
    const s = webpSize(b);
    return { type: "image/webp", width: s?.width || null, height: s?.height || null };
  }
  return null;
}

export type UploadCheck =
  | { ok: true; type: AssetType; width: number | null; height: number | null }
  | { ok: false; status: 413 | 415 | 422; name: string; message: string };

/**
 * Validate an upload: non-empty, ≤ MAX_ASSET_BYTES, the bytes are a PNG/JPEG/GIF/WebP, and the client's claimed
 * type (when it gave a real one) agrees. `claimed` may be empty or application/octet-stream (some browsers).
 */
export function validateUpload(bytes: Uint8Array, claimed: string | null | undefined): UploadCheck {
  if (bytes.length === 0) return { ok: false, status: 422, name: "validation_error", message: "The file is empty" };
  if (bytes.length > MAX_ASSET_BYTES)
    return { ok: false, status: 413, name: "payload_too_large", message: `Images are limited to ${(MAX_ASSET_BYTES / 1_048_576).toFixed(1)} MB (this one is ${(bytes.length / 1_048_576).toFixed(1)} MB)` };
  const ct = (claimed ?? "").split(";")[0]!.trim().toLowerCase().replace("image/jpg", "image/jpeg");
  const generic = ct === "" || ct === "application/octet-stream" || ct === "binary/octet-stream";
  if (!generic && !(ASSET_TYPES as readonly string[]).includes(ct))
    return { ok: false, status: 415, name: "unsupported_media_type", message: "Only PNG, JPEG, GIF and WebP images are accepted" };
  const sniffed = sniffImage(bytes);
  if (!sniffed) return { ok: false, status: 415, name: "unsupported_media_type", message: "The file is not a PNG, JPEG, GIF or WebP image" };
  if (!generic && ct !== sniffed.type)
    return { ok: false, status: 415, name: "unsupported_media_type", message: `The file says ${ct} but its contents are ${sniffed.type}` };
  return { ok: true, type: sniffed.type, width: sniffed.width, height: sniffed.height };
}

/** A filename safe to store and show: no path, no control characters, ≤ 120 chars. */
export function cleanFilename(raw: string | null | undefined, type: AssetType): string {
  const base = (raw ?? "").split(/[\\/]/).pop()!.replace(/[\u0000-\u001f\u007f<>"|?*]/g, "").trim().slice(0, 120);
  return base || `image.${EXT[type]}`;
}

/** Is this an https origin recipients' mail clients can actually reach (not localhost or a private name)? */
export function isPublicHttpsUrl(url: string | null | undefined): boolean {
  if (!url) return false;
  let u: URL;
  try { u = new URL(url); } catch { return false; }
  if (u.protocol !== "https:") return false;
  const h = u.hostname.toLowerCase();
  if (h === "localhost" || h.endsWith(".localhost") || h.endsWith(".local") || h === "[::1]") return false;
  if (/^(127\.|10\.|192\.168\.|169\.254\.|0\.0\.0\.0)/.test(h) || /^172\.(1[6-9]|2\d|3[01])\./.test(h)) return false;
  return true;
}

/**
 * Absolute base for image URLs: the configured/learned public URL when there is one, else the origin the upload
 * request came from (so the editor can still preview it). `public` is false when mail clients could not load it.
 */
export function assetBase(publicUrl: string | null | undefined, requestOrigin: string): { base: string; public: boolean } {
  const configured = (publicUrl ?? "").replace(/\/+$/, "");
  if (configured) return { base: configured, public: isPublicHttpsUrl(configured) };
  return { base: requestOrigin.replace(/\/+$/, ""), public: false };
}

export const assetUrl = (base: string, id: string, type: AssetType | string): string =>
  `${base}/a/${id}${EXT[type as AssetType] ? `.${EXT[type as AssetType]}` : ""}`;

/** `/a/:id` path segment → asset id (an optional image extension is ignored); null when it can't be an id. */
export function parseAssetParam(param: string): string | null {
  const id = param.replace(/\.(png|jpe?g|gif|webp)$/i, "");
  return /^[A-Za-z0-9_-]{8,64}$/.test(id) ? id : null;
}

/** Hex SHA-256 of the bytes. */
export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const d = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes as BufferSource));
  return Array.from(d, (x) => x.toString(16).padStart(2, "0")).join("");
}
