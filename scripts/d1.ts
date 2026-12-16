import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'

const config = existsSync('wrangler.local.jsonc') ? 'wrangler.local.jsonc' : 'wrangler.jsonc'

export function d1(...args: string[]): string {
  const r = spawnSync('bunx', ['wrangler', 'd1', ...args, '--config', config], { encoding: 'utf8' })
  if (r.status) throw new Error(r.stderr || r.stdout)
  return r.stdout
}
