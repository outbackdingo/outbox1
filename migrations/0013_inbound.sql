-- Received email (Cloudflare Email Routing -> Worker email() handler). Attachment bytes are never stored.
CREATE TABLE inbound_emails (
  id TEXT PRIMARY KEY,
  created_at TEXT NOT NULL,
  from_addr TEXT NOT NULL,
  to_addrs TEXT NOT NULL,      -- JSON array
  cc TEXT,                     -- JSON array
  reply_to TEXT,               -- JSON array
  subject TEXT NOT NULL DEFAULT '',
  text TEXT,
  html TEXT,
  headers TEXT,                -- JSON object
  message_id TEXT,
  attachments TEXT,            -- JSON array of {id, filename, content_type, size, content_id}
  raw_size INTEGER
);
CREATE INDEX inbound_emails_created ON inbound_emails (created_at DESC, id DESC);
