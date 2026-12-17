-- Resend's Nov-2025 model: global contacts + segments + topics + typed properties.
-- Audiences become segments (same ids); a read-only `audiences` view keeps audience_id working as an alias.
CREATE TABLE segments (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  filter TEXT,              -- JSON (P2 dynamic segments); NULL = static membership
  created_at TEXT NOT NULL
);
INSERT INTO segments (id, name, created_at) SELECT id, name, created_at FROM audiences;
CREATE INDEX segments_created ON segments (created_at DESC, id DESC);

CREATE TABLE contacts_v2 (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,          -- stored lower-case
  first_name TEXT,
  last_name TEXT,
  unsubscribed INTEGER NOT NULL DEFAULT 0,   -- global: blocks broadcasts, not transactional
  unsubscribed_at TEXT,
  tier TEXT,
  priority INTEGER NOT NULL DEFAULT 50,      -- Outbox extension: lower = sent earlier in a ramp
  properties TEXT,                           -- JSON {key: value}
  source TEXT,                               -- api | import:<id> | dashboard
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
-- One row per address, keeping the warmest (lowest priority, then oldest) and OR-ing the unsubscribe flag.
INSERT INTO contacts_v2 (id, email, first_name, last_name, unsubscribed, unsubscribed_at, tier, priority, properties, source, created_at, updated_at)
SELECT c.id, lower(trim(c.email)), c.first_name, c.last_name,
       (SELECT MAX(x.unsubscribed) FROM contacts x WHERE lower(trim(x.email)) = lower(trim(c.email))),
       (SELECT MIN(x.unsubscribed_at) FROM contacts x WHERE lower(trim(x.email)) = lower(trim(c.email))),
       c.tier, c.priority, c.metadata, 'api', c.created_at, c.updated_at
FROM contacts c
WHERE c.id = (SELECT y.id FROM contacts y WHERE lower(trim(y.email)) = lower(trim(c.email)) ORDER BY y.priority ASC, y.created_at ASC, y.id ASC LIMIT 1);

CREATE TABLE contact_segments (
  contact_id TEXT NOT NULL,
  segment_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (contact_id, segment_id)
);
CREATE INDEX contact_segments_seg ON contact_segments (segment_id, contact_id);
INSERT OR IGNORE INTO contact_segments (contact_id, segment_id, created_at)
SELECT v.id, c.audience_id, c.created_at FROM contacts c JOIN contacts_v2 v ON v.email = lower(trim(c.email));

-- Repoint snapshot rows at the surviving contact ids.
UPDATE broadcast_recipients SET contact_id = (SELECT v.id FROM contacts_v2 v WHERE v.email = lower(trim(broadcast_recipients.email)));

DROP TABLE contacts;
ALTER TABLE contacts_v2 RENAME TO contacts;
CREATE INDEX contacts_priority ON contacts (priority ASC, created_at DESC);
CREATE INDEX contacts_created ON contacts (created_at DESC, id DESC);

DROP TABLE audiences;
CREATE VIEW audiences AS SELECT id, name, created_at FROM segments;

-- Move legacy "unsubscribed" suppressions onto the contact flag (Resend semantics).
UPDATE contacts SET unsubscribed = 1, unsubscribed_at = COALESCE(unsubscribed_at, (SELECT s.created_at FROM suppressions s WHERE s.email = contacts.email))
  WHERE email IN (SELECT email FROM suppressions WHERE reason = 'unsubscribed');
DELETE FROM suppressions WHERE reason = 'unsubscribed';

CREATE TABLE contact_properties (
  id TEXT PRIMARY KEY,
  key TEXT NOT NULL UNIQUE,                -- ^[A-Za-z0-9_]{1,50}$, case-sensitive
  type TEXT NOT NULL,                      -- string | number
  fallback_value TEXT,                     -- stored as text; cast by type on read
  created_at TEXT NOT NULL
);

CREATE TABLE topics (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT,
  default_subscription TEXT NOT NULL,      -- opt_in | opt_out (immutable)
  visibility TEXT NOT NULL DEFAULT 'private', -- public | private
  created_at TEXT NOT NULL
);
CREATE TABLE contact_topics (
  contact_id TEXT NOT NULL,
  topic_id TEXT NOT NULL,
  subscription TEXT NOT NULL,              -- opt_in | opt_out
  updated_at TEXT NOT NULL,
  PRIMARY KEY (contact_id, topic_id)
);
CREATE INDEX contact_topics_topic ON contact_topics (topic_id, subscription);
