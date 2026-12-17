CREATE TABLE api_keys (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  prefix TEXT NOT NULL,
  key_hash TEXT NOT NULL UNIQUE,
  permission TEXT NOT NULL DEFAULT 'full_access', -- full_access | sending_access
  created_at TEXT NOT NULL,
  last_used_at TEXT
);

CREATE TABLE emails (
  id TEXT PRIMARY KEY,
  message_id TEXT,                 -- Cloudflare Email Service message id
  api_key_id TEXT,
  idempotency_key TEXT UNIQUE,
  from_addr TEXT NOT NULL,
  to_addrs TEXT NOT NULL,          -- JSON array
  cc TEXT,                         -- JSON array
  bcc TEXT,                        -- JSON array
  reply_to TEXT,                   -- JSON array
  subject TEXT NOT NULL,
  html TEXT,
  text TEXT,
  tags TEXT,                       -- JSON array of {name, value}
  attachments TEXT,                -- JSON array of {filename, content_type, size}
  payload TEXT,                    -- full request, only kept while scheduled
  status TEXT NOT NULL,            -- scheduled | queued | sent | delivered | delivery_delayed | bounced | complained | failed | suppressed | canceled
  last_event TEXT NOT NULL,
  opened_at TEXT,
  clicked_at TEXT,
  error TEXT,
  scheduled_at TEXT,
  sent_at TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX emails_created_at ON emails (created_at DESC);
CREATE INDEX emails_message_id ON emails (message_id);
CREATE INDEX emails_scheduled ON emails (status, scheduled_at);

CREATE TABLE email_events (
  id TEXT PRIMARY KEY,             -- Cloudflare eventId when available (dedupes queue replays)
  email_id TEXT NOT NULL,
  type TEXT NOT NULL,              -- email.sent, email.delivered, ...
  recipient TEXT,
  data TEXT,                       -- JSON
  created_at TEXT NOT NULL
);
CREATE INDEX email_events_email ON email_events (email_id, created_at);
CREATE INDEX email_events_created ON email_events (created_at);

CREATE TABLE webhooks (
  id TEXT PRIMARY KEY,
  endpoint TEXT NOT NULL,
  events TEXT NOT NULL,            -- JSON array of event types, or ["*"]
  secret TEXT NOT NULL,            -- whsec_... (Svix-compatible)
  enabled INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL
);

CREATE TABLE webhook_deliveries (
  id TEXT PRIMARY KEY,             -- also sent as svix-id
  webhook_id TEXT NOT NULL,
  event_type TEXT NOT NULL,
  payload TEXT NOT NULL,
  status TEXT NOT NULL,            -- pending | succeeded | failed
  attempts INTEGER NOT NULL DEFAULT 0,
  response_status INTEGER,
  last_error TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX webhook_deliveries_webhook ON webhook_deliveries (webhook_id, created_at DESC);
