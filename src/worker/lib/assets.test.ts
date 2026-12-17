/* Image upload helpers (pure). Run: node --experimental-strip-types --test src/worker/lib/assets.test.ts */
import { test } from "node:test";
import assert from "node:assert/strict";

const A = await import("./assets.ts");

const bytes = (...n: number[]) => Uint8Array.from(n);
const ascii = (s: string) => Array.from(s, (c) => c.charCodeAt(0));
const be32 = (n: number) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];

const png = (w: number, h: number) => bytes(0x89, ...ascii("PNG\r\n"), 0x1a, 0x0a, 0, 0, 0, 13, ...ascii("IHDR"), ...be32(w), ...be32(h), 8, 6, 0, 0, 0);
const gif = (w: number, h: number) => bytes(...ascii("GIF89a"), w & 255, w >> 8, h & 255, h >> 8, 0, 0, 0);
const jpeg = (w: number, h: number) => bytes(0xff, 0xd8, 0xff, 0xe0, 0, 4, 0, 0, 0xff, 0xc0, 0, 11, 8, h >> 8, h & 255, w >> 8, w & 255, 1, 1, 0x11, 0);
const webpLossy = (w: number, h: number) => bytes(...ascii("RIFF"), 0, 0, 0, 0, ...ascii("WEBP"), ...ascii("VP8 "), 0, 0, 0, 0, 0, 0, 0, 0x9d, 0x01, 0x2a, w & 255, w >> 8, h & 255, h >> 8);
const webpX = (w: number, h: number) => bytes(...ascii("RIFF"), 0, 0, 0, 0, ...ascii("WEBP"), ...ascii("VP8X"), 10, 0, 0, 0, 0, 0, 0, 0, (w - 1) & 255, ((w - 1) >> 8) & 255, 0, (h - 1) & 255, ((h - 1) >> 8) & 255, 0);

test("sniffImage reads type and size from magic bytes", () => {
  assert.deepEqual(A.sniffImage(png(640, 480)), { type: "image/png", width: 640, height: 480 });
  assert.deepEqual(A.sniffImage(gif(300, 200)), { type: "image/gif", width: 300, height: 200 });
  assert.deepEqual(A.sniffImage(jpeg(1200, 800)), { type: "image/jpeg", width: 1200, height: 800 });
  assert.deepEqual(A.sniffImage(webpLossy(320, 240)), { type: "image/webp", width: 320, height: 240 });
  assert.deepEqual(A.sniffImage(webpX(1000, 500)), { type: "image/webp", width: 1000, height: 500 });
});

test("sniffImage skips JPEG segments before the frame header", () => {
  // APP1 segment of 6 bytes, then SOF2 (progressive)
  const b = bytes(0xff, 0xd8, 0xff, 0xe1, 0, 6, 1, 2, 3, 4, 0xff, 0xc2, 0, 11, 8, 0, 20, 0, 30, 1, 1, 0x11, 0);
  assert.deepEqual(A.sniffImage(b), { type: "image/jpeg", width: 30, height: 20 });
});

test("sniffImage rejects everything else", () => {
  assert.equal(A.sniffImage(bytes()), null);
  assert.equal(A.sniffImage(Uint8Array.from(ascii("<svg xmlns='http://www.w3.org/2000/svg'></svg>"))), null);
  assert.equal(A.sniffImage(Uint8Array.from(ascii("<html><script>alert(1)</script>"))), null);
  assert.equal(A.sniffImage(Uint8Array.from(ascii("GIF8"))), null); // truncated
  assert.equal(A.sniffImage(bytes(...ascii("RIFF"), 0, 0, 0, 0, ...ascii("WAVE"), 0, 0, 0, 0)), null);
  assert.equal(A.sniffImage(bytes(0x89, ...ascii("PNG"), 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20)), null);
});

test("validateUpload accepts a real image and uses the sniffed type", () => {
  const r = A.validateUpload(png(10, 10), "image/png");
  assert.equal(r.ok, true);
  if (r.ok) assert.deepEqual([r.type, r.width, r.height], ["image/png", 10, 10]);
  assert.equal(A.validateUpload(png(10, 10), "").ok, true);
  assert.equal(A.validateUpload(png(10, 10), "application/octet-stream").ok, true);
  assert.equal(A.validateUpload(jpeg(5, 5), "image/jpg").ok, true);
  assert.equal(A.validateUpload(gif(5, 5), "IMAGE/GIF; charset=binary").ok, true);
});

test("validateUpload: content-type must agree with the bytes", () => {
  const r = A.validateUpload(Uint8Array.from(ascii("<script>alert(1)</script>")), "image/png");
  assert.equal(r.ok, false);
  if (!r.ok) assert.equal(r.status, 415);
  const mismatch = A.validateUpload(png(10, 10), "image/jpeg");
  assert.equal(mismatch.ok, false);
  if (!mismatch.ok) assert.match(mismatch.message, /image\/png/);
});

test("validateUpload rejects disallowed claimed types even with image bytes", () => {
  for (const t of ["image/svg+xml", "text/html", "application/pdf", "image/bmp"]) {
    const r = A.validateUpload(png(1, 1), t);
    assert.equal(r.ok, false, t);
    if (!r.ok) assert.equal(r.status, 415);
  }
});

test("validateUpload size limits: empty and over 1.5 MB", () => {
  const empty = A.validateUpload(new Uint8Array(0), "image/png");
  assert.equal(empty.ok, false);
  if (!empty.ok) assert.equal(empty.status, 422);

  const big = new Uint8Array(A.MAX_ASSET_BYTES + 1);
  big.set(png(10, 10));
  const over = A.validateUpload(big, "image/png");
  assert.equal(over.ok, false);
  if (!over.ok) assert.equal(over.status, 413);

  const atLimit = new Uint8Array(A.MAX_ASSET_BYTES);
  atLimit.set(png(10, 10));
  assert.equal(A.validateUpload(atLimit, "image/png").ok, true);
  assert.equal(A.MAX_ASSET_BYTES, 1_572_864);
});

test("cleanFilename strips paths and control characters", () => {
  assert.equal(A.cleanFilename("C:\\Users\\me\\logo.png", "image/png"), "logo.png");
  assert.equal(A.cleanFilename("../../etc/passwd", "image/png"), "passwd");
  assert.equal(A.cleanFilename("a\u0000b<c>.png", "image/png"), "abc.png");
  assert.equal(A.cleanFilename("", "image/jpeg"), "image.jpg");
  assert.equal(A.cleanFilename(null, "image/webp"), "image.webp");
  assert.equal(A.cleanFilename("x".repeat(500) + ".png", "image/png").length, 120);
});

test("isPublicHttpsUrl", () => {
  assert.equal(A.isPublicHttpsUrl("https://mail.example.com"), true);
  assert.equal(A.isPublicHttpsUrl("https://outbox.me.workers.dev/"), true);
  for (const u of ["", null, undefined, "http://example.com", "https://localhost:8787", "https://127.0.0.1", "https://192.168.1.4", "https://10.0.0.1", "https://172.20.1.1", "https://x.local", "not a url"])
    assert.equal(A.isPublicHttpsUrl(u), false, String(u));
  assert.equal(A.isPublicHttpsUrl("https://172.32.0.1"), true);
});

test("assetBase prefers the public URL and falls back to the request origin", () => {
  assert.deepEqual(A.assetBase("https://mail.example.com/", "http://localhost:8787"), { base: "https://mail.example.com", public: true });
  assert.deepEqual(A.assetBase(null, "http://localhost:8787"), { base: "http://localhost:8787", public: false });
  assert.deepEqual(A.assetBase("http://localhost:8787", "http://x"), { base: "http://localhost:8787", public: false });
});

test("assetUrl and parseAssetParam round-trip", () => {
  assert.equal(A.assetUrl("https://m.example.com", "abc123def456", "image/jpeg"), "https://m.example.com/a/abc123def456.jpg");
  assert.equal(A.assetUrl("https://m.example.com", "abc123def456", "image/avif"), "https://m.example.com/a/abc123def456");
  assert.equal(A.parseAssetParam("abc123def456.jpg"), "abc123def456");
  assert.equal(A.parseAssetParam("abc123def456"), "abc123def456");
  assert.equal(A.parseAssetParam("short"), null);
  assert.equal(A.parseAssetParam("../../etc/passwd"), null);
  assert.equal(A.parseAssetParam("abc123def456.html"), null);
});

test("sha256Hex matches the known digest", async () => {
  assert.equal(await A.sha256Hex(Uint8Array.from(ascii("abc"))), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
});
