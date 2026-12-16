-- plans: JSON [{id, name, price}]
CREATE TABLE accounts (
  id          TEXT PRIMARY KEY,
  name        TEXT NOT NULL,
  plans       TEXT NOT NULL DEFAULT '[]',
  cycle_start TEXT,
  cycle_end   TEXT,
  updated_at  TEXT NOT NULL
);

CREATE TABLE invoices (
  account_id TEXT NOT NULL,
  id         TEXT NOT NULL,
  date       TEXT NOT NULL,
  amount     REAL,
  PRIMARY KEY (account_id, id)
);

-- meta: JSON, depends on the kind (DO class, container size, domain expiry)
CREATE TABLE resources (
  account_id TEXT NOT NULL,
  kind       TEXT NOT NULL,
  id         TEXT NOT NULL,
  name       TEXT NOT NULL,
  meta       TEXT NOT NULL DEFAULT '{}',
  first_seen TEXT NOT NULL,
  last_seen  TEXT NOT NULL,
  PRIMARY KEY (account_id, kind, id)
);

-- zeros are not stored
CREATE TABLE usage_daily (
  day        TEXT NOT NULL,
  account_id TEXT NOT NULL,
  kind       TEXT NOT NULL,
  resource   TEXT NOT NULL,
  metric     TEXT NOT NULL,
  value      REAL NOT NULL,
  PRIMARY KEY (account_id, day, kind, resource, metric)
) WITHOUT ROWID;

CREATE TABLE runs (
  id          INTEGER PRIMARY KEY,
  started_at  TEXT NOT NULL,
  finished_at TEXT,
  days        INTEGER,
  rows        INTEGER,
  errors      TEXT NOT NULL DEFAULT '[]'
);

CREATE TABLE insights (
  id         TEXT PRIMARY KEY,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  account_id TEXT,
  kind       TEXT,
  resource   TEXT,
  severity   TEXT NOT NULL CHECK (severity IN ('high', 'medium', 'low', 'info')),
  status     TEXT NOT NULL CHECK (status IN ('open', 'watching', 'fixed')),
  title      TEXT NOT NULL,
  body       TEXT NOT NULL,
  impact_usd_month REAL,
  code_path  TEXT
);
