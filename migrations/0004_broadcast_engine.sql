-- Broadcast engine: Resend fields, ramp modes, safety, windows, event log, stuck-claim reaper support.
ALTER TABLE broadcasts ADD COLUMN segment_id TEXT;
ALTER TABLE broadcasts ADD COLUMN topic_id TEXT;
ALTER TABLE broadcasts ADD COLUMN preview_text TEXT;
ALTER TABLE broadcasts ADD COLUMN scheduled_at TEXT;          -- when a scheduled broadcast launches
ALTER TABLE broadcasts ADD COLUMN sent_at TEXT;               -- Resend's sent_at (= started_at)
ALTER TABLE broadcasts ADD COLUMN template_id TEXT;           -- P1: compose from a template
ALTER TABLE broadcasts ADD COLUMN template_variables TEXT;    -- JSON
ALTER TABLE broadcasts ADD COLUMN ramp_mode TEXT NOT NULL DEFAULT 'none';   -- none | flat | multiplier | schedule (schedule reads warmup_schedule JSON, which may end in "rest")
ALTER TABLE broadcasts ADD COLUMN ramp_start INTEGER;                       -- day-1 volume (multiplier mode)
ALTER TABLE broadcasts ADD COLUMN ramp_multiplier REAL;                     -- 1.25, 1.5, 2
ALTER TABLE broadcasts ADD COLUMN threshold_preset TEXT NOT NULL DEFAULT 'balanced'; -- conservative|balanced|aggressive|custom
ALTER TABLE broadcasts ADD COLUMN max_complaint_rate REAL NOT NULL DEFAULT 0.0007;
ALTER TABLE broadcasts ADD COLUMN min_sample INTEGER NOT NULL DEFAULT 20;
ALTER TABLE broadcasts ADD COLUMN hourly_cap INTEGER;
ALTER TABLE broadcasts ADD COLUMN window_start TEXT;          -- "09:00"
ALTER TABLE broadcasts ADD COLUMN window_end TEXT;            -- "17:00"
ALTER TABLE broadcasts ADD COLUMN window_tz TEXT;             -- IANA, e.g. "Asia/Kolkata"; ramp day boundary uses this tz
ALTER TABLE broadcasts ADD COLUMN sent_this_hour INTEGER NOT NULL DEFAULT 0;
ALTER TABLE broadcasts ADD COLUMN sent_this_hour_key TEXT;    -- "2026-12-10T09"
ALTER TABLE broadcasts ADD COLUMN next_batch_at TEXT;         -- computed hint for the UI
ALTER TABLE broadcasts ADD COLUMN paused_at TEXT;
ALTER TABLE broadcasts ADD COLUMN pause_kind TEXT;            -- auto | manual | hard_stop | health | no_events
ALTER TABLE broadcasts ADD COLUMN pause_meta TEXT;            -- JSON {metric, value, threshold, sample}
ALTER TABLE broadcasts ADD COLUMN soft_bounced_count INTEGER NOT NULL DEFAULT 0; -- tracked, never pauses
ALTER TABLE broadcasts ADD COLUMN ramp_day_sent INTEGER NOT NULL DEFAULT 0;      -- sent within the current ramp day (batch)
ALTER TABLE broadcasts ADD COLUMN ramp_day_done_at TEXT;      -- when the current day's batch was fully sent
ALTER TABLE broadcasts ADD COLUMN content_updated_at TEXT;    -- last change to subject/html/text/preview_text
ALTER TABLE broadcasts ADD COLUMN last_test_at TEXT;          -- last successful test send (review warns if < content_updated_at)
ALTER TABLE broadcasts ADD COLUMN delivered_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE broadcasts ADD COLUMN opened_count INTEGER NOT NULL DEFAULT 0;   -- unique human opens
ALTER TABLE broadcasts ADD COLUMN clicked_count INTEGER NOT NULL DEFAULT 0;  -- unique clickers
ALTER TABLE broadcasts ADD COLUMN unsubscribed_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE broadcasts ADD COLUMN created_via TEXT NOT NULL DEFAULT 'api'; -- api | dashboard (Resend: API-created are read-only in the editor)
UPDATE broadcasts SET segment_id = audience_id WHERE segment_id IS NULL;
UPDATE broadcasts SET sent_at = started_at WHERE sent_at IS NULL AND started_at IS NOT NULL;
UPDATE broadcasts SET ramp_mode = 'schedule' WHERE warmup_schedule IS NOT NULL;
UPDATE broadcasts SET ramp_mode = 'flat' WHERE warmup_schedule IS NULL AND daily_cap IS NOT NULL;
UPDATE broadcasts SET content_updated_at = updated_at WHERE content_updated_at IS NULL;
CREATE INDEX broadcasts_scheduled ON broadcasts (status, scheduled_at);

ALTER TABLE broadcast_recipients ADD COLUMN claimed_at TEXT;   -- set when status -> sending; reaper resets after 10 min
ALTER TABLE broadcast_recipients ADD COLUMN ramp_day INTEGER;  -- which ramp day sent it (per-day breakdown)
ALTER TABLE broadcast_recipients ADD COLUMN properties TEXT;   -- JSON snapshot of contact properties for merge tags
CREATE INDEX broadcast_recipients_claim ON broadcast_recipients (status, claimed_at);
CREATE INDEX broadcast_recipients_day ON broadcast_recipients (broadcast_id, ramp_day);

CREATE TABLE broadcast_events (
  id TEXT PRIMARY KEY,
  broadcast_id TEXT NOT NULL,
  kind TEXT NOT NULL,      -- created | scheduled | launched | day_started | day_completed | paused | resumed | canceled | aborted | completed | settings_changed | test_sent
  actor TEXT NOT NULL,     -- system | admin | api_key:<id>
  reason TEXT,
  meta TEXT,               -- JSON: {day, cap, sent, bounced, complained, metric, value, threshold}
  created_at TEXT NOT NULL
);
CREATE INDEX broadcast_events_b ON broadcast_events (broadcast_id, created_at);

-- Suppressions in Resend's shape: id + origin + source email id.
ALTER TABLE suppressions ADD COLUMN id TEXT;
ALTER TABLE suppressions ADD COLUMN origin TEXT;        -- bounce | complaint | manual | invalid | unsubscribe(legacy)
ALTER TABLE suppressions ADD COLUMN source_email_id TEXT;
UPDATE suppressions SET id = lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)),2) || '-' || hex(randomblob(2)) || '-' || hex(randomblob(6))) WHERE id IS NULL;
UPDATE suppressions SET origin = CASE reason WHEN 'bounced' THEN 'bounce' WHEN 'complained' THEN 'complaint' WHEN 'unsubscribed' THEN 'unsubscribe' ELSE 'manual' END WHERE origin IS NULL;
CREATE UNIQUE INDEX suppressions_id ON suppressions (id);
CREATE INDEX suppressions_origin ON suppressions (origin, created_at DESC);

-- CSV imports (Resend: POST /contacts/imports).
CREATE TABLE contact_imports (
  id TEXT PRIMARY KEY,
  status TEXT NOT NULL DEFAULT 'queued',   -- queued | in_progress | completed | failed
  filename TEXT,
  source TEXT,                             -- CSV text (D1 row limit ~2 MB) or NULL when stored in R2
  r2_key TEXT,
  column_map TEXT NOT NULL,                -- JSON (Resend column_map shape)
  on_conflict TEXT NOT NULL DEFAULT 'upsert',
  segments TEXT,                           -- JSON [{id}]
  topics TEXT,                             -- JSON [{id, subscription}]
  cursor INTEGER NOT NULL DEFAULT 0,       -- next row index to process
  total INTEGER NOT NULL DEFAULT 0,
  created INTEGER NOT NULL DEFAULT 0,
  updated INTEGER NOT NULL DEFAULT 0,
  skipped INTEGER NOT NULL DEFAULT 0,
  failed INTEGER NOT NULL DEFAULT 0,
  errors TEXT,                             -- JSON [{row, email, reason}] capped at 500
  failure_reason TEXT,                     -- systemic failure (unparseable CSV, storage); retry resumes at cursor
  created_at TEXT NOT NULL,
  completed_at TEXT
);
CREATE INDEX contact_imports_status ON contact_imports (status, created_at);

-- Idempotency semantics (Resend: 24 h, payload hash).
ALTER TABLE emails ADD COLUMN idempotency_hash TEXT;
CREATE INDEX emails_broadcast_status ON emails (broadcast_id, status);
