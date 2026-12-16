import { escapeHtml } from './guard'

export const page = (title: string, body: string, status = 200, wide = false) =>
  new Response(
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeHtml(title)}</title><style>
body{margin:0;min-height:100vh;display:grid;place-items:center;background:#eef1f4;color:#18212c;font:15px/1.5 system-ui,sans-serif;padding:20px}
@media (prefers-color-scheme:dark){body{background:#12161b;color:#e7ebf0}.card{background:#191e24!important;border-color:#2a313a!important}.muted{color:#bcc5cf!important}}
.card{max-width:${wide ? 620 : 440}px;width:100%;background:#fff;border:1px solid #dbe1e7;border-radius:12px;padding:24px}
h1{font-size:19px;margin:0 0 8px}.muted{color:#3d4856;font-size:14px}dl{display:grid;grid-template-columns:auto 1fr;gap:6px 14px;font-size:13.5px;margin:16px 0}
dt{color:#5c6876}dd{margin:0;word-break:break-all}form{display:flex;gap:10px;margin-top:18px}
button{flex:1;height:40px;border-radius:8px;border:1px solid #dbe1e7;font:600 14px system-ui;cursor:pointer;background:transparent;color:inherit}
button.go{background:#18212c;color:#fff;border-color:#18212c}@media (prefers-color-scheme:dark){button.go{background:#e7ebf0;color:#18212c}}</style></head><body><div class="card">${body}</div></body></html>`,
    { status, headers: { 'Content-Type': 'text/html; charset=utf-8', 'X-Frame-Options': 'DENY' } },
  )
