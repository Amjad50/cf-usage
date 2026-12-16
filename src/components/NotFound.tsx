import { Link } from '@tanstack/solid-router'

export function NotFound() {
  return (
    <main class="mx-auto max-w-[520px] px-4 py-24">
      <h1 class="text-[24px] font-semibold">Nothing here</h1>
      <p class="mt-1 text-ink-2">This page doesn't exist, or its resource had no usage in the last 90 days.</p>
      <Link to="/" class="link mt-4 inline-block">
        Back to the overview
      </Link>
    </main>
  )
}
