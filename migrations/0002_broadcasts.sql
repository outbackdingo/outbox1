-- Audiences, contacts, global suppressions, broadcasts with warmup pacing,
-- reusable templates, and hosted email assets.

ALTER TABLE emails ADD COLUMN broadcast_id TEXT;
CREATE INDEX emails_broadcast ON emails (broadcast_id);

CREATE TABLE audiences (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE contacts (
  id TEXT PRIMARY KEY,
  audience_id TEXT NOT NULL,
  email TEXT NOT NULL,
  first_name TEXT,
  last_name TEXT,
  tier TEXT,
  priority INTEGER NOT NULL DEFAULT 50,   -- lower = warmer / sent earlier
  unsubscribed INTEGER NOT NULL DEFAULT 0,
  unsubscribed_at TEXT,
  bounced INTEGER NOT NULL DEFAULT 0,
  complained INTEGER NOT NULL DEFAULT 0,
  metadata TEXT,                          -- JSON object
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(audience_id, email)
);
CREATE INDEX contacts_audience ON contacts (audience_id, priority ASC, created_at DESC);
CREATE INDEX contacts_email ON contacts (email);

CREATE TABLE suppressions (
  email TEXT PRIMARY KEY,
  reason TEXT NOT NULL,                   -- unsubscribed | bounced | complained | manual
  source_broadcast_id TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE broadcasts (
  id TEXT PRIMARY KEY,
  audience_id TEXT NOT NULL,
  name TEXT NOT NULL,
  from_addr TEXT NOT NULL,
  reply_to TEXT,
  subject TEXT NOT NULL,
  html TEXT,
  text TEXT,
  status TEXT NOT NULL DEFAULT 'draft',   -- draft | running | paused | completed | canceled
  warmup_schedule TEXT,                   -- JSON array of daily caps, e.g. [50, 150, 300]
  daily_cap INTEGER,                      -- flat daily cap when warmup_schedule is null
  pacing_seconds INTEGER NOT NULL DEFAULT 15,
  max_bounce_rate REAL NOT NULL DEFAULT 0.02,
  pause_on_complaint INTEGER NOT NULL DEFAULT 1,
  ramp_day INTEGER NOT NULL DEFAULT 0,
  sent_today INTEGER NOT NULL DEFAULT 0,
  sent_today_date TEXT,                   -- YYYY-MM-DD (UTC)
  total_recipients INTEGER NOT NULL DEFAULT 0,
  sent_count INTEGER NOT NULL DEFAULT 0,
  failed_count INTEGER NOT NULL DEFAULT 0,
  skipped_count INTEGER NOT NULL DEFAULT 0,
  bounced_count INTEGER NOT NULL DEFAULT 0,
  complained_count INTEGER NOT NULL DEFAULT 0,
  pause_reason TEXT,
  last_sent_at TEXT,
  started_at TEXT,
  completed_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX broadcasts_status ON broadcasts (status, created_at DESC);

CREATE TABLE broadcast_recipients (
  id TEXT PRIMARY KEY,
  broadcast_id TEXT NOT NULL,
  contact_id TEXT,
  email TEXT NOT NULL,
  first_name TEXT,
  last_name TEXT,
  priority INTEGER NOT NULL DEFAULT 50,
  status TEXT NOT NULL DEFAULT 'pending', -- pending | sending | sent | skipped | failed
  email_id TEXT,
  error TEXT,
  sent_at TEXT,
  created_at TEXT NOT NULL,
  UNIQUE(broadcast_id, email)
);
CREATE INDEX broadcast_recipients_next ON broadcast_recipients (broadcast_id, status, priority ASC, created_at ASC);
CREATE INDEX broadcast_recipients_email ON broadcast_recipients (broadcast_id, email);

CREATE TABLE templates (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  subject TEXT NOT NULL,
  html TEXT,
  text TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE assets (
  id TEXT PRIMARY KEY,
  filename TEXT NOT NULL,
  content_type TEXT NOT NULL,
  size INTEGER NOT NULL,
  data BLOB,
  r2_key TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX assets_created ON assets (created_at DESC);
