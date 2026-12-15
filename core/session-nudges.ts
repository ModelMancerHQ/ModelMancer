// Hints beside the work, shown seldom: start a new conversation, turn ModelMancer on, shorten this one.

import { type Effort, EFFORTS, PRICES, type Tier } from './models'
import { effortRank, tierRank } from './planner'
import type { Fit } from './session-fit'
import type { Env, Receipt, State } from './session-state'

/** A conversation at least this big re-reads enough per request to make a fresh session worth it. */
export const FRESH_AT = 150_000

/** About what a fresh session starts with (system prompt, tools, a handoff summary). */
const FRESH_START = 25_000

/** What the nudge remembers across sessions: when it last spoke, how often in a row it was passed over. */
export interface NudgeMemory {
  lastAt: number
  ignored: number
  snoozeUntil: number
  /** Shown in this session and not yet followed or passed over. */
  pending: boolean
}

export const freshNudgeMemory = (): NudgeMemory => ({ lastAt: 0, ignored: 0, snoozeUntil: 0, pending: false })

/** Whether the new task names any folder or file of the previous one (then it is related). */
function relatedTo(prev: { files: readonly string[] }, text: string): boolean {
  const lower = text.toLowerCase()
  const names = new Set<string>()
  for (const f of prev.files) {
    for (const part of f.split('/')) {
      const name = part.replace(/\.[a-z0-9]+$/i, '').toLowerCase()
      if (name.length >= 4 && !['src', 'lib', 'test', 'tests', 'index', 'main', 'core', 'utils', 'docs'].includes(name)) names.add(name)
    }
  }
  for (const n of names) if (lower.includes(n)) return true
  return false
}

/**
 * At a new task in a long conversation: if it looks unrelated to the last one, a suggestion to start
 * it fresh, with what that saves. At most once an hour; after three passed over in a row, quiet for a week.
 */
export interface NudgeInput {
  contextTokens: number
  currentTier?: Tier | null
  baseTier: Tier
  task: { text: string; category: string } | null
  lastFinished: { files: readonly string[]; category: string } | null
}

export function freshNudge(s: NudgeInput, env: Pick<Env, 'now'>, m: NudgeMemory, fit: Pick<Fit, 'freshSaving' | 'usd' | 'requests'> | null = null): string | null {
  const t = s.task
  const prev = s.lastFinished
  if (!t || !prev || s.contextTokens < FRESH_AT) return null
  if (env.now < m.snoozeUntil || env.now - m.lastAt < 3600_000) return null
  const unrelated = prev.files.length ? !relatedTo(prev, t.text) : prev.category !== t.category
  if (!unrelated) return null
  // The fit check's estimate for this task when it has one (calibrated); else the re-reading alone.
  const k = Math.round(s.contextTokens / 1000)
  let saving: string
  if (fit?.freshSaving) {
    const mid = fit.usd ? ((fit.usd[0] + fit.usd[1]) / 2) * fit.freshSaving : 0
    saving = `this task would cost about ${Math.round(fit.freshSaving * 100)}% less${mid >= 0.1 ? ` (≈ $${mid.toFixed(2)})` : ''}`
  } else {
    const price = PRICES[s.currentTier ?? s.baseTier].cacheRead / 1e6
    const requests = fit?.requests ? Math.round((fit.requests[0] + fit.requests[1]) / 2) : 0
    const saved = (s.contextTokens - FRESH_START) * price * requests
    saving = `each request would cost about ${Math.max(5, Math.round((FRESH_START / s.contextTokens) * 100))}% of what it does here${saved >= 0.1 ? ` (≈ $${saved.toFixed(2)} less over ~${requests} requests)` : ''}`
  }
  return `ModelMancer: this conversation is ${k}k tokens, and every request re-reads it. This task looks unrelated to the last one: in a fresh session ${saving}. /mancer handoff writes a summary to paste there.`
}

/** The nudge memory after a new task: a nudge still pending was passed over (the person stayed). */
export function nudgeAfterTask(m: NudgeMemory, now: number, shown: boolean): NudgeMemory {
  let next = m
  if (m.pending) {
    const ignored = m.ignored + 1
    next = ignored >= 3 ? { ...m, ignored: 0, snoozeUntil: now + 7 * 86400_000, pending: false } : { ...m, ignored, pending: false }
  }
  return shown ? { ...next, lastAt: now, pending: true } : next
}

/** Context diet (feature): when the main conversation is big and growing, suggest a lighter path. */
// The observe-mode nudge: people who install ModelMancer and never read the docs would otherwise see
// "would use …" forever. After enough watched tasks, one note says what it would have done and how
// to switch it on. Built only from its own counts; at most once a day and three times in all; never
// again once the person chose observe or off themselves.

export const OBSERVE_NUDGE_AFTER = 10

export const OBSERVE_NUDGE_MAX = 3

const OBSERVE_NUDGE_GAP = 24 * 3600_000

/** Tasks finished in observe mode, and how its pick compared with the person's setting. */
export interface Watched {
  tasks: number
  lighter: number
  more: number
}

export interface ObserveNudgeMemory {
  shown: number
  lastAt: number
  /** The person chose observe or off themselves: never again. */
  optedOut: boolean
}

export const emptyWatched = (): Watched => ({ tasks: 0, lighter: 0, more: 0 })

export const observeNudgeMemory = (): ObserveNudgeMemory => ({ shown: 0, lastAt: 0, optedOut: false })

/** Whether a pick ("opus high") is lighter (-1), the same (0) or more care (+1) than the setting. */
export function pickDirection(chosen: string, baseline: string): -1 | 0 | 1 {
  const [ct, ce] = chosen.split(' ') as [Tier, Effort]
  const [bt, be] = baseline.split(' ') as [Tier, Effort]
  if (!TIER_SET.has(ct) || !TIER_SET.has(bt) || !EFFORTS.includes(ce) || !EFFORTS.includes(be)) return 0
  const d = tierRank(ct) - tierRank(bt) || effortRank(ce) - effortRank(be)
  return d < 0 ? -1 : d > 0 ? 1 : 0
}

const TIER_SET = new Set<string>(['haiku', 'sonnet', 'opus', 'fable'])

/** A watched task: a short turn is not counted. */
export function watchTask(w: Watched, r: Pick<Receipt, 'chosen' | 'baseline' | 'short'>): Watched {
  if (r.short) return w
  const d = pickDirection(r.chosen, r.baseline)
  return { tasks: w.tasks + 1, lighter: w.lighter + (d < 0 ? 1 : 0), more: w.more + (d > 0 ? 1 : 0) }
}

/** The note, or null: only after enough tasks, when the picks would have differed, within its limits. */
export function observeNudge(w: Watched, m: ObserveNudgeMemory, now: number): string | null {
  if (m.optedOut || m.shown >= OBSERVE_NUDGE_MAX || now - m.lastAt < OBSERVE_NUDGE_GAP) return null
  if (w.tasks < OBSERVE_NUDGE_AFTER || w.lighter + w.more === 0) return null
  return `ModelMancer has ${watchedSummary(w)}. /mancer on lets it pick, now and in new sessions.`
}

/** What watching found: "watched 10 tasks: it would have picked a lighter setting for 7 and more care for 2". */
export function watchedSummary(w: Watched): string {
  const parts = [
    w.lighter ? `a lighter setting for ${w.lighter}` : '',
    w.more ? `more care for ${w.more}` : '',
  ].filter(Boolean)
  return `watched ${w.tasks} tasks: it would have picked ${parts.join(' and ')}`
}

export function contextAdvice(s: Pick<State, 'contextTokens'>): string | null {
  if (s.contextTokens < 180_000) return null
  const k = Math.round(s.contextTokens / 1000)
  return `ModelMancer: this conversation is ${k}k tokens, and every request rereads it. Delegate noisy work (searches, logs, test output) to helper agents, run /compact, or start fresh with /mancer handoff.`
}

/** What a shortened conversation must keep (the row's Shorten it, hooks/rows.ts). */
export const SHORTEN_KEEP = 'Keep: the goal, what is done (with file paths), decisions made and why, what the person asked for and ruled out, open problems, the exact next steps, and how to verify.'

export const HANDOFF_PROMPT =
  'Write a handoff summary so a fresh session can continue this work without the history: the goal, what is done (with file paths), decisions made and why, open problems, exact next steps, and how to verify. Keep it under 400 words. Then stop.'
