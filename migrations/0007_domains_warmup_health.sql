-- Domains table (Resend shape), per-domain warmup ledger and caps, daily usage, account/domain health snapshots.
CREATE TABLE domains (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL DEFAULT 'not_started',    -- Resend enum: verified | pending | failed | not_started
  region TEXT NOT NULL DEFAULT 'cloudflare',
  dns TEXT,                                      -- JSON last DoH results [{record,type,name,value,status,ttl,priority}]
  dns_checked_at TEXT,
  open_tracking INTEGER,                         -- NULL = inherit TRACK_OPENS env
  click_tracking INTEGER,
  transactional_policy TEXT NOT NULL DEFAULT 'warn', -- enforce | warn | bypass (domain cap vs transactional)
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
-- Seed from mail actually sent (until now /domains derived this on the fly).
INSERT OR IGNORE INTO domains (id, name, status, created_at, updated_at)
SELECT lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)),2) || '-' || hex(randomblob(2)) || '-' || hex(randomblob(6))),
       d, 'verified', MIN(created_at), MIN(created_at)
FROM (
  SELECT lower(rtrim(substr(from_addr, instr(from_addr, '@') + 1), '> ')) AS d, created_at FROM emails WHERE sent_at IS NOT NULL AND instr(from_addr, '@') > 0
) WHERE d IS NOT NULL AND d <> '' GROUP BY d;

CREATE TABLE domain_warmup (
  domain_id TEXT PRIMARY KEY,
  start_cap INTEGER NOT NULL DEFAULT 300,
  growth REAL NOT NULL DEFAULT 1.25,             -- multiplier per healthy day
  max_cap INTEGER NOT NULL DEFAULT 10000,
  cap_today INTEGER NOT NULL DEFAULT 300,
  day INTEGER NOT NULL DEFAULT 1,
  gate_on_health INTEGER NOT NULL DEFAULT 1,     -- only grow if yesterday bounce<2% and complaint<0.05%
  started_at TEXT NOT NULL,
  ended_at TEXT                                  -- non-null = domain considered warm, no cap
);
CREATE TABLE domain_usage (
  domain TEXT NOT NULL,
  day TEXT NOT NULL,                             -- YYYY-MM-DD UTC
  sent INTEGER NOT NULL DEFAULT 0,
  marketing INTEGER NOT NULL DEFAULT 0,
  delivered INTEGER NOT NULL DEFAULT 0,
  bounced INTEGER NOT NULL DEFAULT 0,
  complained INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (domain, day)
);
CREATE TABLE health_snapshots (
  scope TEXT NOT NULL,                           -- account | domain:<name>
  day TEXT NOT NULL,
  sent INTEGER NOT NULL,
  delivered INTEGER NOT NULL,
  bounced INTEGER NOT NULL,
  complained INTEGER NOT NULL,
  bounce_rate_7d REAL NOT NULL,
  complaint_rate_7d REAL NOT NULL,
  level TEXT NOT NULL,                           -- healthy | warning | flagged | critical | suspended | insufficient
  created_at TEXT NOT NULL,
  PRIMARY KEY (scope, day)
);
