-- 0008: engine safety fixes.

-- Domain warmup-cap deferral: processBroadcasts skips the broadcast until this instant (next UTC ledger day)
-- instead of re-trying (and logging 'deferred') every minute.
ALTER TABLE broadcasts ADD COLUMN defer_until TEXT;

-- Events consumer: set once counters/suppressions/thresholds were applied for a queue event, so a retried
-- message (duplicate eventId) re-runs that step until it succeeded.
ALTER TABLE email_events ADD COLUMN applied_at TEXT;

-- Drafts created without a `safety` object got the 0002 column default (2% bounce) under the 'balanced'
-- label (3%). Align the ones that have not started yet.
UPDATE broadcasts SET max_bounce_rate = 0.03
 WHERE threshold_preset = 'balanced' AND max_bounce_rate = 0.02 AND max_complaint_rate = 0.0007
   AND status IN ('draft', 'scheduled');
