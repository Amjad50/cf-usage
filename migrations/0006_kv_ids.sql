-- KV storage came with dashes in the namespace id, so it didn't match the name or the other KV usage
UPDATE OR REPLACE usage_daily SET resource = replace(resource, '-', '')
WHERE kind = 'kv' AND resource LIKE '________-____-____-____-____________';
