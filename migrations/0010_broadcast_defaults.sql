-- 0010: user-facing broadcast safety and pacing controls.

-- Pause on the first hard bounce (on any ramp day). Owner default: on. After a resume that acknowledged at
-- least one bounce it no longer fires; the bounce-rate thresholds and the hard stop keep working.
ALTER TABLE broadcasts ADD COLUMN pause_on_bounce INTEGER NOT NULL DEFAULT 1;

-- Minimum hours between one ramp day finishing and the next starting (was the constant 8 h), 0-48.
ALTER TABLE broadcasts ADD COLUMN day_gap_hours INTEGER NOT NULL DEFAULT 8;

-- Broadcasts already past launch keep the behaviour they launched with: no first-bounce rule.
UPDATE broadcasts SET pause_on_bounce = 0 WHERE status NOT IN ('draft', 'scheduled');
