-- see docs/alerts.md
CREATE TABLE incidents (
  id             INTEGER PRIMARY KEY,
  key            TEXT NOT NULL,
  rule           TEXT NOT NULL,
  account_id     TEXT NOT NULL,
  kind           TEXT,
  resource       TEXT,
  status         TEXT NOT NULL CHECK (status IN ('open', 'muted', 'closed')),
  severity       TEXT NOT NULL,
  title          TEXT NOT NULL,
  body           TEXT NOT NULL,
  stakes         REAL NOT NULL,
  emailed_stakes REAL,
  emailed_at     TEXT,
  opened_at      TEXT NOT NULL,
  last_true_at   TEXT NOT NULL,
  closed_at      TEXT,
  close_reported INTEGER NOT NULL DEFAULT 0,
  mute_until     TEXT,
  mute_below     REAL
);
CREATE INDEX incidents_by_status ON incidents (status, key);

-- settings and state
CREATE TABLE kv (key TEXT PRIMARY KEY, value TEXT NOT NULL);

CREATE TABLE emails (
  id         INTEGER PRIMARY KEY,
  at         TEXT NOT NULL,
  recipients TEXT NOT NULL,
  subject    TEXT NOT NULL,
  ok         INTEGER NOT NULL,
  error      TEXT
);
