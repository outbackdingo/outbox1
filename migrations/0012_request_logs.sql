-- API request log (GET /logs). Bodies are truncated summaries with secrets and attachment content stripped.
-- Rows older than 30 days are pruned by the daily cron.
CREATE TABLE request_logs (
  id TEXT PRIMARY KEY,
  created_at TEXT NOT NULL,
  method TEXT NOT NULL,
  path TEXT NOT NULL,
  status INTEGER NOT NULL,
  duration_ms INTEGER NOT NULL,
  api_key_id TEXT,
  user_agent TEXT,
  ip TEXT,
  request_body TEXT,
  response_body TEXT
);
CREATE INDEX request_logs_created ON request_logs (created_at DESC, id DESC);
