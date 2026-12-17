-- 0015: close the remaining duplicate-send windows in the broadcast engine.

-- Written BEFORE the provider is called and cleared again when the provider reports an error. An email with
-- attempted_at set and no error is treated as "went out" even if storing message_id/sent_at failed afterwards, so
-- a retry or the reaper skips it instead of sending it twice. (A crash between this write and the provider call
-- means that one recipient is skipped: one missing email beats a duplicate.)
ALTER TABLE emails ADD COLUMN attempted_at TEXT;

-- Set when the circuit breaker put a failed recipient back to pending. Such recipients sort after fresh ones, and
-- their next final failure does not count toward the breaker again, so a resume cannot re-trip on the same addresses.
ALTER TABLE broadcast_recipients ADD COLUMN breaker_requeued INTEGER NOT NULL DEFAULT 0;
