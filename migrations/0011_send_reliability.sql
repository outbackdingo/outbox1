-- 0011: send reliability for the broadcast engine.

-- Per-recipient retry state: a retryable send error (429, 5xx, no error code) bumps `attempts` and pushes
-- `next_attempt_at` out with exponential backoff; the picker skips recipients still waiting, so one stuck
-- recipient can no longer hold up the list. `failed_at` orders failures so the circuit breaker can put the
-- latest ones back to pending.
ALTER TABLE broadcast_recipients ADD COLUMN attempts INTEGER NOT NULL DEFAULT 0;
ALTER TABLE broadcast_recipients ADD COLUMN next_attempt_at TEXT;
ALTER TABLE broadcast_recipients ADD COLUMN failed_at TEXT;

-- Circuit breaker + outage back-off, per broadcast.
ALTER TABLE broadcasts ADD COLUMN consecutive_failures INTEGER NOT NULL DEFAULT 0;
ALTER TABLE broadcasts ADD COLUMN retry_after TEXT;
