/// <reference types="vite/client" />
import { HeadContent, Scripts, createRootRoute } from '@tanstack/solid-router'
import { HydrationScript } from 'solid-js/web'
import type * as Solid from 'solid-js'
import { DefaultCatchBoundary } from '~/components/DefaultCatchBoundary'
import { NotFound } from '~/components/NotFound'
import appCss from '~/styles/app.css?url'

export const Route = createRootRoute({
  head: () => ({
    meta: [
      { charset: 'utf-8' },
      { name: 'viewport', content: 'width=device-width, initial-scale=1' },
      { title: 'Cloudflare usage' },
      { name: 'theme-color', content: '#eef1f4', media: '(prefers-color-scheme: light)' },
      { name: 'theme-color', content: '#12161b', media: '(prefers-color-scheme: dark)' },
      { name: 'apple-mobile-web-app-title', content: 'CF usage' },
      { name: 'mobile-web-app-capable', content: 'yes' },
    ],
    links: [
      { rel: 'stylesheet', href: appCss },
      { rel: 'icon', href: '/pwa/favicon.svg', type: 'image/svg+xml' },
      { rel: 'icon', href: '/favicon.ico', sizes: '32x32' },
      { rel: 'apple-touch-icon', href: '/pwa/apple-touch-icon.png' },
      // browsers fetch the manifest without cookies, so /pwa/ bypasses Access
      { rel: 'manifest', href: '/pwa/manifest.webmanifest' },
    ],
    // a service worker in dev would cache Vite's modules
    scripts: import.meta.env.PROD
      ? [
          {
            children:
              "if ('serviceWorker' in navigator) addEventListener('load', () => navigator.serviceWorker.register('/sw.js'))",
          },
        ]
      : [],
  }),
  errorComponent: DefaultCatchBoundary,
  notFoundComponent: () => <NotFound />,
  shellComponent: RootDocument,
})

function RootDocument(props: { children: Solid.JSX.Element }) {
  return (
    <html lang="en">
      <head>
        <HydrationScript />
      </head>
      <body>
        <HeadContent />
        {props.children}
        <Scripts />
      </body>
    </html>
  )
}
