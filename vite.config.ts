import { existsSync } from 'node:fs'
import { defineConfig } from 'vite'
import { cloudflare } from '@cloudflare/vite-plugin'
import { tanstackStart } from '@tanstack/solid-start/plugin/vite'
import viteSolid from 'vite-plugin-solid'
import tailwindcss from '@tailwindcss/vite'

// your own ids and domain, gitignored
const local = 'wrangler.local.jsonc'

export default defineConfig({
  server: { port: 5174 },
  resolve: { tsconfigPaths: true },
  // bundled apart, the worker loads two Solid runtimes
  environments: { ssr: { optimizeDeps: { include: ['solid-js', 'solid-js/web', 'solid-js/store'] } } },
  plugins: [
    tailwindcss(),
    cloudflare({ viteEnvironment: { name: 'ssr' }, configPath: existsSync(local) ? local : undefined }),
    tanstackStart(),
    viteSolid({ ssr: true }),
  ],
})
