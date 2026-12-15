// How often ModelMancer may show a note on the person's screen, the same in every tool: at most
// TOAST_LIMIT in TOAST_WINDOW and never one of the last 20 again, so it never turns into noise.

export const TOAST_LIMIT = 6
export const TOAST_WINDOW = 10 * 60_000
/** Notes the person must see to understand what happened may go a little over the limit. */
export const TOAST_IMPORTANT_EXTRA = 3

/** The notes shown lately: when, and the last 20 texts. */
export interface Shown {
  at: number[]
  recent: string[]
}

export const nothingShown = (): Shown => ({ at: [], recent: [] })

/** What to keep once `text` is shown now, or null when it must not be shown. `asked`: a question, shown whatever came before. */
export function showNote(s: Shown, text: string, now: number, opts: { important?: boolean; asked?: boolean } = {}): Shown | null {
  if (!text) return null
  const at = s.at.filter((x) => now - x < TOAST_WINDOW && x <= now)
  const most = TOAST_LIMIT + (opts.important ? TOAST_IMPORTANT_EXTRA : 0)
  if (!opts.asked && (at.length >= most || s.recent.includes(text))) return null
  return { at: [...at, now], recent: [...s.recent, text].slice(-20) }
}
