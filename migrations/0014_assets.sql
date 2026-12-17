-- Images uploaded from the email editor. Stored in D1 (no R2/KV binding, so the one-click deploy keeps working).
-- Served publicly at /a/:id. A D1 row is capped at 2 MB, so uploads are limited to 1.5 MB (enforced in the Worker).
-- 0002 created an `assets` placeholder (data/r2_key columns) that no code ever read or wrote; replace it.
DROP TABLE IF EXISTS assets;
CREATE TABLE assets (
  id TEXT PRIMARY KEY,
  created_at TEXT NOT NULL,
  filename TEXT NOT NULL,
  content_type TEXT NOT NULL,        -- image/png | image/jpeg | image/gif | image/webp (sniffed, not trusted from the client)
  size INTEGER NOT NULL,
  width INTEGER,
  height INTEGER,
  sha256 TEXT NOT NULL UNIQUE,       -- hex; identical bytes are stored once
  bytes BLOB NOT NULL
);
CREATE INDEX assets_created ON assets (created_at DESC, id DESC);
