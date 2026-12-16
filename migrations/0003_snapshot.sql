-- prebuilt page data, gzipped JSON (src/server/snapshot.ts)
CREATE TABLE snapshot (
  id       INTEGER PRIMARY KEY CHECK (id = 1),
  key      TEXT NOT NULL,
  body     BLOB NOT NULL,
  built_at TEXT NOT NULL
);

-- covering index for resource pages
CREATE INDEX usage_daily_by_resource ON usage_daily (account_id, kind, resource, day, metric, value);
