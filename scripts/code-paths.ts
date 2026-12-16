// Uploads the map made by `cli/cfusage.py code`.
// bun scripts/code-paths.ts [--local]
import { readFileSync } from 'node:fs'
import { d1 } from './d1'

const paths = JSON.parse(readFileSync(new URL('../cli/services.json', import.meta.url), 'utf8'))
const value = JSON.stringify(paths).replaceAll("'", "''")
const sql = `INSERT INTO kv (key, value) VALUES ('code_paths', '${value}') ON CONFLICT (key) DO UPDATE SET value = excluded.value`
d1('execute', 'DB', process.argv.includes('--local') ? '--local' : '--remote', '--command', sql)
