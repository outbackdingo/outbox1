-- Automations & Custom Events (Resend-compatible workflow engine + system triggers).
--
-- custom_events: user-defined event schemas (POST /events). System events (contact.created, email.opened, ...)
--   don't need rows here; they are built-in.
-- event_logs: recent fired events (API, system, or test) for observability and debugging.
-- automations: workflow definitions (steps + connections DAG).
-- automation_runs: one row per contact execution of an automation; waiting runs wake on cron or matching event.
-- automation_run_steps: per-step execution trace (status, branch taken, output, timing, error).

CREATE TABLE IF NOT EXISTS custom_events (
  id          TEXT PRIMARY KEY,
  name        TEXT NOT NULL UNIQUE,
  description TEXT,
  schema      TEXT,                          -- JSON Record<string, "string"|"number"|"boolean"|"date">
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS event_logs (
  id             TEXT PRIMARY KEY,
  event_name     TEXT NOT NULL,
  source         TEXT NOT NULL DEFAULT 'api', -- api | system | test
  contact_id     TEXT,
  contact_email  TEXT,
  payload        TEXT,                        -- JSON
  runs_triggered INTEGER NOT NULL DEFAULT 0,
  runs_resumed   INTEGER NOT NULL DEFAULT 0,
  created_at     TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_event_logs_created ON event_logs(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_event_logs_name ON event_logs(event_name, created_at DESC);

CREATE TABLE IF NOT EXISTS automations (
  id            TEXT PRIMARY KEY,
  name          TEXT NOT NULL,
  description   TEXT,
  status        TEXT NOT NULL DEFAULT 'disabled', -- enabled | disabled
  trigger_event TEXT NOT NULL,
  steps         TEXT NOT NULL,                    -- JSON AutomationStep[]
  connections   TEXT NOT NULL,                    -- JSON AutomationConnection[]
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_automations_trigger ON automations(status, trigger_event);

CREATE TABLE IF NOT EXISTS automation_runs (
  id              TEXT PRIMARY KEY,
  automation_id   TEXT NOT NULL REFERENCES automations(id) ON DELETE CASCADE,
  contact_id      TEXT,
  contact_email   TEXT NOT NULL,
  trigger_event   TEXT NOT NULL,
  trigger_payload TEXT,                           -- JSON
  status          TEXT NOT NULL DEFAULT 'running', -- running | waiting | completed | failed | canceled
  current_step_key TEXT,
  waiting_event   TEXT,                           -- populated when paused on wait_for_event
  resume_at       TEXT,                           -- ISO timestamp when delay or wait_for_event timeout expires
  context         TEXT,                           -- JSON runtime variables accumulated during run
  error           TEXT,
  started_at      TEXT NOT NULL,
  completed_at    TEXT,
  updated_at      TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_automation_runs_auto ON automation_runs(automation_id, started_at DESC);
CREATE INDEX IF NOT EXISTS idx_automation_runs_due ON automation_runs(status, resume_at);
CREATE INDEX IF NOT EXISTS idx_automation_runs_wait ON automation_runs(status, waiting_event, contact_email);

CREATE TABLE IF NOT EXISTS automation_run_steps (
  id           TEXT PRIMARY KEY,
  run_id       TEXT NOT NULL REFERENCES automation_runs(id) ON DELETE CASCADE,
  step_key     TEXT NOT NULL,
  step_type    TEXT NOT NULL,
  status       TEXT NOT NULL,                     -- running | waiting | completed | failed | skipped
  branch_taken TEXT,                              -- default | condition_met | condition_not_met | event_received | timeout
  output       TEXT,                              -- JSON
  error        TEXT,
  started_at   TEXT NOT NULL,
  completed_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_automation_run_steps_run ON automation_run_steps(run_id, started_at ASC);
