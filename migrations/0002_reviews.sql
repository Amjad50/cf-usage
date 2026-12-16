CREATE TABLE reviews (
  id          INTEGER PRIMARY KEY,
  started_at  TEXT NOT NULL,
  finished_at TEXT,
  since       TEXT,
  client      TEXT NOT NULL,
  summary     TEXT
);

-- audit log
CREATE TABLE mcp_calls (
  id     INTEGER PRIMARY KEY,
  at     TEXT NOT NULL,
  client TEXT NOT NULL,
  tool   TEXT NOT NULL,
  args   TEXT NOT NULL,
  ok     INTEGER NOT NULL
);
CREATE INDEX mcp_calls_at ON mcp_calls (at);
