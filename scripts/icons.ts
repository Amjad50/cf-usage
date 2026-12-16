// Generates public/pwa/* and favicon.ico from src/lib/logo.ts.
import sharp from 'sharp'
import { writeFileSync } from 'node:fs'
import { LOGO_TILE, LOGO_TILE_INK, logoMark } from '../src/lib/logo'

const out = (f: string) => new URL(`../public/${f}`, import.meta.url).pathname
const svg = (body: string, size = 64) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 64 64">${body}</svg>`
// maskable icons only show the middle 80%
const tile = (scale: number, radius: number) =>
  `<rect width="64" height="64" rx="${radius}" fill="${LOGO_TILE}"/><g transform="translate(${32 - 32 * scale} ${32 - 32 * scale}) scale(${scale})">${logoMark(LOGO_TILE_INK, LOGO_TILE)}</g>`
const png = (body: string, size: number, file: string) =>
  sharp(Buffer.from(svg(body, size)), { density: 72 * (size / 64) })
    .resize(size, size)
    .png()
    .toFile(out(file))

await Promise.all([
  png(tile(0.72, 14), 192, 'pwa/icon-192.png'),
  png(tile(0.72, 14), 512, 'pwa/icon-512.png'),
  png(tile(0.58, 0), 192, 'pwa/icon-maskable-192.png'),
  png(tile(0.58, 0), 512, 'pwa/icon-maskable-512.png'),
  png(tile(0.66, 0), 180, 'pwa/apple-touch-icon.png'),
  png(logoMark('#18212c', '#ffffff'), 32, 'favicon.ico'),
])
writeFileSync(
  out('pwa/favicon.svg'),
  svg(
    `<style>.k{fill:#18212c}@media (prefers-color-scheme:dark){.k{fill:#e7ebf0}}</style>${logoMark('#18212c', 'none').replace(/fill="#18212c"/g, 'class="k"')}`,
  ),
)
console.log('icons written to public/ and public/pwa/')
