// How much work a task will take, and what it will cost in money and in plan limits.
//
// The work is predicted in requests (turns of Claude's loop), not in prompt tokens:
//   requests  from Claude's own plan (steps × requests per step), else from finished tasks of the
//             same size here, else from starting guesses (PRIORS, replaced by measurements).
//   dollars   a per-turn model: every turn rereads the conversation, which grows as files are read
//             and tests run, so the same task costs more in a long conversation than a fresh one.
//   percent   dollars × a rate learned from this person's own readings (limit % per API-priced
//             dollar), so a change of model or effort changes the estimate the right way.
// During a task the measured pace takes over, more with every request (a running blend), and a
// fail-fix-test loop widens the range.

import type { Effort, Tier } from './models'
import { type Calibration, expectedOutput, requestCost } from './planner'
import type { Size, SizeRead } from './scope'

/** Starting guesses, used only until this person's own history replaces them. */
export const PRIORS = {
  requests: { small: [3, 10], medium: [10, 30], large: [30, 90] } as Record<Size, [number, number]>,
  requestsPerStep: 4,
  /** Context a request adds on average (tool output, file reads, edits), in tokens. */
  growth: 2500,
  /** New input per request (the person's message or tool results not yet cached), in tokens. */
  input: 1500,
}

/**
 * A finished task that used fewer requests than this is a short turn (a question, a quick
 * follow-up), not a task: its size, outcome and cost say little about how real tasks go. In one
 * person's data 33 of 70 receipts were short; they caused most "unknown" outcomes and 30 of the
 * 36 under-estimates. Short turns keep their receipt (history, reports) but are left out of
 * estimate calibration, similar-task neighbours and outcome learning.
 */
export const SHORT_TURN_REQUESTS = 8

/** Is this many requests a short turn? */
export const isShortTurn = (requests: number) => requests < SHORT_TURN_REQUESTS

/** What a finished task cost in all, its helper agents included: what a person pays, and what an estimate is held against. */
export const taskCost = (r: { usage: { usd: number }; helperUsd?: number | null }): number => r.usage.usd + (r.helperUsd ?? 0)

/** Fewest finished tasks of a kind and size before the share of quick ones is said. */
export const QUICK_MIN = 10
/** Below this share, quick ones are too rare to mention. */
export const QUICK_SHARE = 0.25

/** The chance that a task turns out to be a short turn, and what those cost. */
export interface Quick {
  share: number
  usd: number
}

/**
 * How often a request like this stays a quick answer, from this person's finished tasks: those of its
 * kind and size, else of its size. Its words hardly tell (of 516 requests, 49% of the questions and
 * 40% of the others stayed short), so the estimate names both cases instead of guessing one.
 * `perRequest` is what one request costs in this conversation now.
 */
export function quickOf(past: readonly { category: string; size: string; short?: boolean; usage: { requests: number } }[], category: string, size: string, perRequest: number): Quick | null {
  const sized = past.filter((r) => r.size === size && r.usage.requests > 0)
  const own = sized.filter((r) => r.category === category)
  const like = (own.length >= QUICK_MIN ? own : sized).slice(-50)
  if (like.length < QUICK_MIN) return null
  const quick = like.filter((r) => r.short ?? isShortTurn(r.usage.requests)).map((r) => r.usage.requests)
  const share = quick.length / like.length
  return share >= QUICK_SHARE ? { share, usd: quantile(quick, 0.5) * perRequest } : null
}

/** Learned from finished tasks. Kept in the plugin store; numbers only. */
export interface WorkHistory {
  /** Per size: how many requests finished tasks took (recent 30). */
  requests: Partial<Record<Size, number[]>>
  /** Requests per step of Claude's own plan (recent 30). */
  perStep: number[]
  /** Weekly-limit percent per API-priced dollar (recent 30; subscription plans only). */
  rate: number[]
}

export const emptyWork = (): WorkHistory => ({ requests: {}, perStep: [], rate: [] })

const push = (xs: number[] | undefined, x: number) => [...(xs ?? []), x].slice(-30)
export const quantile = (xs: readonly number[], q: number) => {
  const s = [...xs].sort((a, b) => a - b)
  return s[Math.min(s.length - 1, Math.floor(q * s.length))] ?? 0
}

export function recordWork(h: WorkHistory, done: { size: Size; requests: number; planSteps: number | null; usd: number; percent: number | null }): WorkHistory {
  if (done.requests < 1) return h
  const out: WorkHistory = { requests: { ...h.requests, [done.size]: push(h.requests[done.size], done.requests) }, perStep: h.perStep, rate: h.rate }
  if (done.planSteps && done.planSteps > 0) out.perStep = push(h.perStep, done.requests / done.planSteps)
  // The limit rate is no longer learned per task: the limit moves in whole points and other
  // sessions move it too, so per-task rates came out several times too high. It is measured
  // over all sessions instead (core/ledger.ts).
  return out
}

/**
 * Expected requests for the whole task: [typical, high], and what that rests on. Before three tasks
 * of this size have finished here, a starting guess pooled across installs (community defaults, for
 * this model and kind of work) comes before the built-in one.
 */
export function requestsFor(size: SizeRead, h: WorkHistory, prior?: { typ: number; high: number; installs: number } | null): { range: [number, number]; basis: string } {
  if (size.planSteps) {
    const per = h.perStep.length >= 3 ? quantile(h.perStep, 0.5) : PRIORS.requestsPerStep
    return { range: [size.planSteps * per * 0.7, size.planSteps * per * 1.5], basis: `Claude's plan of ${size.planSteps} steps` }
  }
  const past = h.requests[size.size] ?? []
  if (past.length >= 3) return { range: [quantile(past, 0.5), quantile(past, 0.8)], basis: `${past.length} past ${size.size} tasks` }
  if (prior && prior.typ > 0 && prior.high >= prior.typ) return { range: [prior.typ, prior.high], basis: `a ${size.size} task (pooled from ${prior.installs} installs until there is history)` }
  return { range: PRIORS.requests[size.size], basis: `a ${size.size} task (a first guess until there is history)` }
}

/** Dollars for `n` requests starting at `context` tokens, at API prices: each request rereads it all. */
export function dollarsFor(n: number, tier: Tier, effort: Effort, context: number, cal?: Calibration): number {
  const output = expectedOutput(tier, effort, cal)
  let usd = 0
  const whole = Math.min(Math.ceil(n), 400)
  for (let i = 0; i < whole; i++) usd += requestCost(tier, { input: PRIORS.input, cacheRead: context + i * PRIORS.growth, cacheWrite: PRIORS.growth, output })
  return whole > 0 ? usd * (n / whole) : 0
}

export interface Estimate {
  requests: [number, number]
  /** At API prices: the cost on an API key, and the measure behind plan-limit percent. */
  usd: [number, number]
  /** Share of the weekly limit, when this plan reports limits and a rate is known. */
  percent: [number, number] | null
  basis: string[]
  /** How much cheaper the rest of the task would be in a fresh session (0-1), when it is worth saying. */
  freshSaving: number | null
}

export interface SoFar {
  requests: number
  usd: number
  /** Weekly percent used since the task began, when known. */
  percent: number | null
}

/**
 * The estimate for a task, from what it is, the setup, and (during the task) what it has used.
 * `rate` is the weekly limit percent per dollar measured on this computer (core/ledger.ts): given,
 * it is used (null: no percent); left out, an older history's per-task rates are (kept for old data).
 */
export function estimate(i: { size: SizeRead; tier: Tier; effort: Effort; contextTokens: number; cal?: Calibration; history: WorkHistory; soFar?: SoFar; looping?: boolean; rate?: number | null; prior?: { typ: number; high: number; installs: number } | null }): Estimate {
  const { range, basis: why } = requestsFor(i.size, i.history, i.prior)
  const basis = [why, ...i.size.reasons.slice(0, 2)]
  const k = i.soFar?.requests ?? 0
  // The total can't be less than what is done; past the guess, assume it runs a while longer.
  let total: [number, number] = [Math.max(range[0], k + 1), Math.max(range[1], k * 1.5, k + 2)]
  if (i.looping) {
    total = [total[0], total[1] * 1.5]
    basis.push('a fail-fix-test loop is under way')
  }
  // Cost per request: the model's guess at first, the measured average as evidence builds.
  const w = k / (k + 3)
  const modelled = (n: number) => dollarsFor(n, i.tier, i.effort, i.contextTokens, i.cal)
  const remaining = (n: number) => {
    const rest = Math.max(0, n - k)
    const measured = k ? (i.soFar!.usd / k) * rest : 0
    return (1 - w) * modelled(rest) + w * measured
  }
  const done = i.soFar?.usd ?? 0
  const usd: [number, number] = [done + remaining(total[0]), done + remaining(total[1])]
  if (k >= 3) basis.push(`measured over ${k} requests so far`)

  // Percent: the rate learned from past tasks, blended with this task's own once it has moved.
  let rate = i.rate !== undefined ? i.rate : i.history.rate.length >= 3 ? quantile(i.history.rate, 0.5) : null
  const own = i.soFar && i.soFar.percent !== null && i.soFar.percent > 0 && i.soFar.usd >= 0.25 ? i.soFar.percent / i.soFar.usd : null
  if (own !== null) rate = rate === null ? own : (1 - w) * rate + w * own
  const percent: [number, number] | null = rate === null ? null : [usd[0] * rate, usd[1] * rate]

  // A long conversation makes every remaining turn dearer: say so when a fresh start saves a lot.
  let freshSaving: number | null = null
  if (i.contextTokens >= 60_000) {
    const rest = Math.max(1, (total[0] + total[1]) / 2 - k)
    const here = dollarsFor(rest, i.tier, i.effort, i.contextTokens, i.cal)
    const fresh = dollarsFor(rest, i.tier, i.effort, 15_000, i.cal)
    if (here > 0 && 1 - fresh / here >= 0.25) freshSaving = 1 - fresh / here
  }
  return { requests: total, usd, percent, basis, freshSaving }
}

// ---------------------------------------------------------------------------------------------
// Range calibration: the typical figure should be the middle (half of tasks above it) and the high
// figure the 80% mark (one in five above it). After each real task both are nudged by how the
// actual compared, per kind of work and size, so the ranges come to mean what they say.

/** Share of tasks that should come out above the typical and above the high figure. */
export const RANGE_TARGET = { typ: 0.5, high: 0.2 } as const
/** How far one task moves a multiplier (in log terms). */
export const RANGE_STEP = 0.15
/** Multipliers stay within these. */
export const RANGE_LIMITS: readonly [number, number] = [0.25, 4]
/** A calibration is used once it has learned from this many tasks. */
export const RANGE_MIN_TASKS = 5
/** At most this many calibrations are kept. */
export const RANGE_KEYS = 200

export interface RangeCal {
  /** Multipliers for the typical and the high figure. */
  typ: number
  high: number
  /** Tasks learned from. */
  n: number
}
export type RangeCals = Record<string, RangeCal>
export type RangeMetric = 'usd' | 'requests'

export const rangeKey = (metric: RangeMetric, category: string, size: string) => `${metric}|${category}|${size}`

const clampM = (x: number) => Math.min(RANGE_LIMITS[1], Math.max(RANGE_LIMITS[0], x))

function nudge(c: RangeCal | undefined, shown: readonly [number, number], actual: number): RangeCal {
  const x = c ?? { typ: 1, high: 1, n: 0 }
  const above = (v: number) => (actual > v ? 1 : 0)
  return {
    typ: clampM(x.typ * Math.exp(RANGE_STEP * (above(shown[0]) - RANGE_TARGET.typ))),
    high: clampM(x.high * Math.exp(RANGE_STEP * (above(shown[1]) - RANGE_TARGET.high))),
    n: Math.min(1_000_000, x.n + 1),
  }
}

/**
 * Learns from one finished task: what was shown when it began and what it used. Updates the kind
 * of work's calibration and the size's across all kinds (used until a kind has its own).
 */
export function learnRange(cals: RangeCals, metric: RangeMetric, category: string, size: string, shown: readonly [number, number] | null | undefined, actual: number): RangeCals {
  if (!shown || !(shown[0] > 0) || !(shown[1] >= shown[0]) || !Number.isFinite(actual) || actual < 0) return cals
  const own = rangeKey(metric, category, size)
  const all = rangeKey(metric, '*', size)
  const next: RangeCals = { ...cals, [own]: nudge(cals[own], shown, actual), [all]: nudge(cals[all], shown, actual) }
  const keys = Object.keys(next)
  if (keys.length <= RANGE_KEYS) return next
  // Keep the most learned-from.
  return Object.fromEntries(keys.sort((a, b) => next[b]!.n - next[a]!.n).slice(0, RANGE_KEYS).map((k) => [k, next[k]!]))
}

/** A range with this person's calibration applied (the kind of work's, else the size's), or as it was. */
export function calibrated(cals: RangeCals | undefined, metric: RangeMetric, category: string, size: string, r: readonly [number, number]): [number, number] {
  const c = [cals?.[rangeKey(metric, category, size)], cals?.[rangeKey(metric, '*', size)]].find((x) => x && x.n >= RANGE_MIN_TASKS)
  if (!c) return [r[0], r[1]]
  const lo = r[0] * c.typ
  return [lo, Math.max(lo, r[1] * c.high)]
}

/** A stored calibration table, checked entry by entry. */
export function validRanges(x: unknown): RangeCals {
  if (!x || typeof x !== 'object' || Array.isArray(x)) return {}
  const out: RangeCals = {}
  for (const [k, v] of Object.entries(x as Record<string, unknown>).slice(0, RANGE_KEYS)) {
    const c = v as Record<string, unknown>
    if (!/^(usd|requests)\|[a-z*-]{1,40}\|[a-z]{1,10}$/.test(k) || !c || typeof c !== 'object') continue
    const ok = (y: unknown) => typeof y === 'number' && Number.isFinite(y) && y >= RANGE_LIMITS[0] && y <= RANGE_LIMITS[1]
    if (ok(c.typ) && ok(c.high) && typeof c.n === 'number' && Number.isFinite(c.n) && c.n >= 0) out[k] = { typ: c.typ as number, high: c.high as number, n: Math.floor(c.n as number) }
  }
  return out
}
