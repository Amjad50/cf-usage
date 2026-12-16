import { Link, useRouter, type ErrorComponentProps } from '@tanstack/solid-router'

export function DefaultCatchBoundary(props: ErrorComponentProps) {
  const router = useRouter()
  return (
    <main class="mx-auto max-w-[620px] px-4 py-24">
      <h1 class="text-[24px] font-semibold">This page failed to load</h1>
      <p class="mt-1 text-ink-2 break-words">{props.error.message}</p>
      <div class="mt-4 flex items-center gap-4">
        <button
          type="button"
          onClick={() => router.invalidate()}
          class="rounded-md bg-ink px-3.5 py-1.5 text-[14px] font-medium text-surface hover:opacity-90"
        >
          Try again
        </button>
        <Link to="/" class="link">
          Back to the overview
        </Link>
      </div>
    </main>
  )
}
