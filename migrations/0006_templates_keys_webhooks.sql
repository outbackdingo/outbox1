-- Templates with versions/alias/variables, email template + topic refs, domain-scoped keys, webhook parity, link clicks.
ALTER TABLE templates ADD COLUMN alias TEXT;
ALTER TABLE templates ADD COLUMN from_addr TEXT;
ALTER TABLE templates ADD COLUMN reply_to TEXT;              -- JSON array
ALTER TABLE templates ADD COLUMN variables TEXT;             -- JSON [{id,key,type,fallback_value,created_at,updated_at}] (draft)
ALTER TABLE templates ADD COLUMN status TEXT NOT NULL DEFAULT 'draft'; -- draft | published
ALTER TABLE templates ADD COLUMN published_at TEXT;
ALTER TABLE templates ADD COLUMN current_version_id TEXT;   -- the published version
ALTER TABLE templates ADD COLUMN has_unpublished INTEGER NOT NULL DEFAULT 1;
CREATE UNIQUE INDEX templates_alias ON templates (alias) WHERE alias IS NOT NULL;
CREATE INDEX templates_created ON templates (created_at DESC, id DESC);
CREATE TABLE template_versions (
  id TEXT PRIMARY KEY,
  template_id TEXT NOT NULL,
  version INTEGER NOT NULL,
  subject TEXT,
  from_addr TEXT,
  reply_to TEXT,
  html TEXT NOT NULL,
  text TEXT,
  variables TEXT,
  published INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  UNIQUE (template_id, version)
);
ALTER TABLE emails ADD COLUMN template_id TEXT;
ALTER TABLE emails ADD COLUMN topic_id TEXT;

ALTER TABLE api_keys ADD COLUMN domain_id TEXT;              -- sending_access scoped to one domain

ALTER TABLE webhooks ADD COLUMN failing_since TEXT;          -- auto-disable after 3 days of only failures
ALTER TABLE webhooks ADD COLUMN disabled_reason TEXT;
ALTER TABLE webhook_deliveries ADD COLUMN next_attempt_at TEXT;
CREATE TABLE webhook_attempts (
  id TEXT PRIMARY KEY,
  delivery_id TEXT NOT NULL,
  http_status_code INTEGER,
  response TEXT,
  sent_at TEXT NOT NULL
);
CREATE INDEX webhook_attempts_d ON webhook_attempts (delivery_id, sent_at);

CREATE TABLE link_clicks (
  broadcast_id TEXT NOT NULL,
  url TEXT NOT NULL,
  clicks INTEGER NOT NULL DEFAULT 0,
  unique_clicks INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (broadcast_id, url)
);
