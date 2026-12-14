// Was a task's commit undone within 7 days? (Community data, DATA-2.)
//
// The plugin sees the hash git prints for a commit a task made and keeps it in that task's local
// receipt, nowhere else. On a later session start, for tasks 7 to 14 days old, the hooks ask the
// local git history two questions per hash (is the commit still on a branch or tag, did a revert
// of it appear in the week after the task) and pass the answers here. Only the count of undone
// commits is ever shared, as a number per cell: never a hash, a name or a message.
//
// If git cannot answer (it fails, the commit is not in this clone), the task stays unsettled and
// is looked at again, up to its 14th day, after which the hashes are dropped without a verdict.
// Nothing is guessed. Known limit: a commit rewritten after the task (rebase, amend) is no longer
// on any branch and counts as undone.

import type { Receipt } from './session'

const DAY = 86400_000
/** A task's commits are judged once it is this old... */
export const SETTLE_AFTER_MS = 7 * DAY
/** ...and given up on (hashes dropped, no verdict) when this old. */
export const SETTLE_UNTIL_MS = 14 * DAY
/** At most this many receipts are checked per session start. */
export const SETTLE_BATCH = 20

/** What git said about one commit: gone (undone), kept, or no answer. */
export type CommitState = 'kept' | 'undone' | 'unknown'

/** The abbreviated hash git prints for a new commit ("[main abc1234] message"), or null. Nothing but the hash is kept. */
export function commitHashOf(output: string): string | null {
  const m = /^\[[^\]\n]*? ([0-9a-f]{7,40})\]/m.exec(output)
  return m ? m[1]! : null
}

/** The receipts to look at now: made commits, not yet judged, 7 to 14 days old, in this repository (the commits live in its history). */
export function dueForSettling(receipts: readonly Receipt[], repo: string, now: number): number[] {
  const due: number[] = []
  receipts.forEach((r, i) => {
    if (due.length >= SETTLE_BATCH || !r.commits?.length || r.settledAt !== undefined || r.repo !== repo) return
    const age = now - r.endedAt
    if (age >= SETTLE_AFTER_MS && age <= SETTLE_UNTIL_MS) due.push(i)
  })
  return due
}

/**
 * The receipt after its commits were looked up. Any undone commit settles it as undone; all kept,
 * as not undone; any other answer leaves it as it is (looked at again next time). The hashes go once
 * it is settled.
 */
export function settleReceipt(r: Receipt, states: readonly CommitState[], now: number): Receipt {
  const { commits: _c, ...rest } = r
  if (states.includes('undone')) return { ...rest, undone: true, settledAt: now }
  if (states.length > 0 && states.every((s) => s === 'kept')) return { ...rest, undone: false, settledAt: now }
  return r
}

/** Receipts too old to judge lose their hashes, so none stay on disk without use. */
export function dropStaleHashes(receipts: readonly Receipt[], now: number): Receipt[] {
  return receipts.map((r) => {
    if (!r.commits || now - r.endedAt <= SETTLE_UNTIL_MS) return r
    const { commits: _c, ...rest } = r
    return rest
  })
}
