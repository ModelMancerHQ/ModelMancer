// setTimeout and clearTimeout, typed without Node's or the DOM's library. These modules are also
// type-checked as Claude Code plugin code (claude plugin validate, through the tests that import
// them), which has neither; at run time they are the runtime's own.

const g = globalThis as unknown as { setTimeout(fn: () => void, ms: number): unknown; clearTimeout(t: unknown): void }

/** Runs `fn` after `ms` milliseconds; the handle for `cancel`. */
export const later = (fn: () => void, ms: number): unknown => g.setTimeout(fn, ms)

/** Cancels what `later` set; nothing for an unset handle. */
export function cancel(t: unknown): void {
  if (t !== undefined && t !== null) g.clearTimeout(t)
}

/** A promise that settles after `ms` milliseconds. */
export const pause = (ms: number): Promise<void> => new Promise((resolve) => void later(resolve, ms))
