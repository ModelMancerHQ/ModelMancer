// Limits: what was read of them, whether they last, stretch mode, and whether a task fits.

import { applyCorrection, predictKey } from './advice'
import { communityPrior } from './community'
import { calibrated, dollarsFor, emptyWork, estimate, isShortTurn, quantile, type Quick, quickOf, recordWork, type WorkHistory } from './estimate'
import { activeHours, activeShare, type Ledger, rateFor } from './ledger'
import type { Category } from './models'
import type { Size } from './scope'
import type { Env, Receipt, State, Task } from './session-state'
import { blendRange, similarTasks } from './similar'

export function recordQuota(s: State, now: number, windows: { kind: string; percentUsed: number; resetsAt?: string }[]): State {
  const weekly = windows.find((w) => w.kind === 'seven_day')
  const five = windows.find((w) => w.kind === 'five_hour')
  if (!weekly && !five) return s
  const last = s.quotaSamples[s.quotaSamples.length - 1]
  if (last && now - last.at < 60_000) return s
  const sample = { at: now, weekly: weekly?.percentUsed ?? null, fiveHour: five?.percentUsed ?? null, weeklyResetsAt: weekly?.resetsAt, fiveHourResetsAt: five?.resetsAt }
  return { ...s, quotaSamples: [...s.quotaSamples, sample].slice(-500) }
}

export interface Forecast {
  window: 'weekly' | 'five-hour'
  used: number
  perHour: number
  /** When the window would reach 100% at this pace (ms), if before it resets. */
  runsOutAt: number | null
  resetsAt: number | null
}

/**
 * When a limit window would run out at the current pace. With the spend log (core/ledger.ts) the
 * readings of every session on this computer are pooled; the weekly pace is measured per active
 * hour (hours with spend) and spread over the share of hours this person is usually active, so a
 * busy afternoon is not taken to go on through the night. Without it, this session's own readings
 * over the last 6 hours, in a straight line.
 */
export function forecast(s: State, now: number, window: 'weekly' | 'five-hour' = 'weekly', ledger?: Ledger): Forecast | null {
  if (ledger) {
    const pooled = pooledForecast(ledger, now, window)
    if (pooled) return pooled
  }
  const pick = (q: State['quotaSamples'][number]) => (window === 'weekly' ? q.weekly : q.fiveHour)
  const recent = s.quotaSamples.filter((q) => pick(q) !== null && now - q.at <= 6 * 3600_000)
  if (recent.length < 2) return null
  const a = recent[0]!
  const b = recent[recent.length - 1]!
  const hours = (b.at - a.at) / 3600_000
  if (hours < 0.25) return null
  const used = pick(b)!
  const perHour = Math.max(0, (used - pick(a)!) / hours)
  const resetIso = window === 'weekly' ? b.weeklyResetsAt : b.fiveHourResetsAt
  const resetsAt = resetIso ? Date.parse(resetIso) : null
  const runsOutAt = perHour > 0 ? now + ((100 - used) / perHour) * 3600_000 : null
  return { window, used, perHour, runsOutAt: runsOutAt && (!resetsAt || runsOutAt < resetsAt) ? runsOutAt : null, resetsAt }
}

function pooledForecast(l: Ledger, now: number, window: 'weekly' | 'five-hour'): Forecast | null {
  const weekly = window === 'weekly'
  const pick = (p: Ledger['points'][number]) => (weekly ? p.weekly : p.five)
  const reset = (p: Ledger['points'][number]) => (weekly ? p.wReset : p.fReset)
  const all = l.points.filter((p) => pick(p) !== null && p.at <= now).sort((a, b) => a.at - b.at)
  const last = all[all.length - 1]
  if (!last) return null
  // Only readings of the current window, and for five hours only the last 6 hours (as before).
  const within = all.filter((p) => (reset(p) === undefined || reset(last) === undefined || Math.abs(reset(p)! - reset(last)!) <= 3600_000) && (weekly ? now - p.at <= 7 * 24 * 3600_000 : now - p.at <= 6 * 3600_000))
  if (within.length < 2) return null
  const a = within[0]!
  const used = pick(last)!
  const moved = Math.max(0, used - pick(a)!)
  const resetsAt = reset(last) ?? null
  let perHour: number
  if (weekly) {
    const active = activeHours(l, a.at, last.at)
    const share = activeShare(l, now)
    if (active < 1 || share === null) {
      const hours = (last.at - a.at) / 3600_000
      if (hours < 0.25) return null
      perHour = moved / hours
    } else perHour = (moved / active) * share
  } else {
    const hours = (last.at - a.at) / 3600_000
    if (hours < 0.25) return null
    perHour = moved / hours
  }
  const runsOutAt = perHour > 0 ? now + ((100 - used) / perHour) * 3600_000 : null
  return { window, used, perHour, runsOutAt: runsOutAt && (!resetsAt || runsOutAt < resetsAt) ? runsOutAt : null, resetsAt }
}

/** How full a window must be before stretch turns itself on (and only if it would run out first). */
export const STRETCH_AT = 85

/** Why stretch mode applies now, or null. Only on a subscription, from the forecast's pace. */
export function stretchWanted(s: State, env: Env): string | null {
  const mode = env.stretch ?? 'auto'
  if (mode === 'off') return null
  if (mode === 'on') return 'turned on'
  if (env.limits.billing !== 'subscription') return null
  if (env.limits.limitReached) return 'a usage limit is reached and further work draws on credits'
  for (const w of ['five-hour', 'weekly'] as const) {
    const f = forecast(s, env.now, w, env.ledger)
    if (f && f.used >= STRETCH_AT && f.runsOutAt !== null) return `the ${w === 'weekly' ? 'weekly' : '5-hour'} limit is ${Math.round(f.used)}% used and at this pace runs out before it resets`
  }
  return null
}

/** Kinds of work where stretching went wrong too often: by the person's learner (advice), or the community. */
export function stretchUnsafe(env: Env, category: Category): boolean {
  return env.advice?.stretch?.[category] === false || (env.community?.stretchUnsafe ?? []).includes(category)
}

export interface FitHistory {
  /** 2: the limit share is no longer learned per task (see core/ledger.ts); older stores drop that data on load. */
  v?: 2
  /** Per `${repo}|${category}`: recent shares of the weekly limit that finished tasks used. */
  weekly: Record<string, number[]>
  /** Requests per size, per plan step, and limit percent per dollar (the work estimate). */
  work?: WorkHistory
}

export const emptyFitHistory = (): FitHistory => ({ v: 2, weekly: {}, work: emptyWork() })

export function recordFit(h: FitHistory, repo: string, category: Category, weeklyPercent: number | null): FitHistory {
  if (weeklyPercent === null || weeklyPercent < 0) return h
  const key = `${repo}|${category}`
  return { ...h, weekly: { ...h.weekly, [key]: [...(h.weekly[key] ?? []), weeklyPercent].slice(-20) } }
}

/** Learns the work estimate from a finished task's receipt (not from a short turn). */
export function recordFitWork(h: FitHistory, r: Receipt): FitHistory {
  // Short turns say little about how long real tasks take (see SHORT_TURN_REQUESTS).
  if (r.short ?? isShortTurn(r.usage.requests)) return h
  return { ...h, work: recordWork(h.work ?? emptyWork(), { size: r.size ?? 'medium', requests: r.usage.requests, planSteps: r.planSteps ?? null, usd: r.usage.usd, percent: r.quotaUsed }) }
}

export type FitVerdict = 'fits' | 'tight' | 'wont-fit' | 'unknown'

export interface Fit {
  verdict: FitVerdict
  /** Expected share of the weekly window the task needs: [typical, high]. */
  need: [number, number] | null
  weeklyLeft: number | null
  fiveHourLeft: number | null
  /** The same need in percent of the 5-hour window (the two windows have different sizes). */
  fiveHourNeed: [number, number] | null
  resetsAt: { weekly?: string; fiveHour?: string }
  basis: string
  /** Expected cost at API prices (what an API key pays), and expected requests. */
  usd: [number, number] | null
  requests: [number, number] | null
  /** Share of the remaining cost a fresh session would save, when large. */
  freshSaving: number | null
  /** How many similar past tasks were blended into the estimate (0 or absent: none). */
  similar?: number
  /** At the start, where it happens often: the share of requests like this that stay a quick answer, and their cost. */
  quick?: Quick | null
}

// Fallbacks while the work estimate has no limit rate yet: scale the kind-of-work history, or the
// current pace, by size. Starting guesses, replaced as soon as this person's rate is measured.
const SIZE_FACTOR: Record<Size, number> = { small: 0.4, medium: 1, large: 2.5 }

const SIZE_HOURS: Record<Size, number> = { small: 0.25, medium: 0.75, large: 2 }

/** A fail-fix-test loop: some check failed its last three runs. */
export function looping(t: Task): boolean {
  return Object.values(t.checks).some((h) => h.runs.length >= 3 && h.runs.slice(-3).every((r) => !r.passed))
}

/**
 * Estimates whether the current task fits the usage left before the limits reset. The work is
 * predicted in requests and dollars (core/estimate.ts) and turned into limit percent with a rate
 * learned from this person's readings; until that rate exists, from this repo's finished tasks of
 * the same kind, or the current pace, scaled by the task's size.
 */
export function fitCheck(s: State, h: FitHistory, env: Env): Fit {
  const last = s.quotaSamples[s.quotaSamples.length - 1]
  const weeklyLeft = last?.weekly != null ? Math.max(0, 100 - last.weekly) : null
  const fiveHourLeft = last?.fiveHour != null ? Math.max(0, 100 - last.fiveHour) : null
  const resetsAt = { weekly: last?.weeklyResetsAt, fiveHour: last?.fiveHourResetsAt }
  const t = s.task
  const none = { need: null, fiveHourNeed: null, usd: null, requests: null, freshSaving: null }
  if (!t) return { verdict: 'unknown', weeklyLeft, fiveHourLeft, resetsAt, basis: 'no task yet', ...none }
  const tier = t.choice?.tier ?? s.baseTier
  const effort = t.choice?.effort ?? s.baseEffort ?? 'medium'
  // The limit rate measured over every session on this computer (core/ledger.ts). Where it is
  // known (env.rates set), the limit's own movement during the task is not used: other sessions move it too.
  const measured = env.rates !== undefined
  const rate = measured ? rateFor(env.rates, tier) : undefined
  const percentSoFar = !measured && t.quotaAtStart !== null && env.limits.quotaUsed !== null ? Math.max(0, env.limits.quotaUsed - t.quotaAtStart) : null
  // With its helper agents: they count against the same limit and the same bill.
  const spent = t.usage.usd + t.helperUsd
  const est = estimate({
    size: t.size,
    tier,
    effort,
    contextTokens: s.contextTokens,
    cal: env.cal,
    history: h.work ?? emptyWork(),
    soFar: t.usage.requests ? { requests: t.usage.requests, usd: spent, percent: percentSoFar } : undefined,
    looping: looping(t),
    rate,
    prior: communityPrior(env.community, tier, t.category, t.size.size),
  })
  // At the start, the ranges are corrected by how earlier predictions for this kind and size of
  // task compared with what happened: by a learner's advice (ModelMancer Pro) where it has a
  // correction, else by this person's own range calibration (core/estimate.ts). During a task the
  // actuals so far lead.
  const start = !t.usage.requests
  // Blended first with what the most similar finished tasks cost (core/similar.ts); the correction applies after.
  const sim = start ? similarTasks(env.history ?? [], { category: t.category, size: t.size.size, files: t.filesChanged.length || null, planSteps: t.size.planSteps, repo: env.repo, provider: env.provider }, env.now) : null
  const blend = (m: [number, number], x: [number, number] | null | undefined) => (sim && x ? blendRange(m, x, sim.n) : m)
  const calib = (metric: 'usd' | 'requests', r: [number, number]): [number, number] => {
    if (!start) return r
    const advice = env.advice?.predict[predictKey(metric, t.category, t.size.size)]
    return advice ? applyCorrection(advice, r) : calibrated(env.ranges, metric, t.category, t.size.size, r)
  }
  const shared = { usd: calib('usd', blend(est.usd, sim?.usd)), requests: calib('requests', blend(est.requests, sim?.requests)), freshSaving: est.freshSaving, similar: sim?.n ?? 0, quick: start ? quickOf(env.history ?? [], t.category, t.size.size, dollarsFor(1, tier, effort, s.contextTokens, env.cal)) : null }
  let need: [number, number] | null
  let basis = est.basis.join('; ')
  // The share of the limit follows from the (corrected) cost and the measured rate.
  if (start && rate) need = [shared.usd[0] * rate, shared.usd[1] * rate]
  else need = est.percent && blend(est.percent, sim?.percent)
  if (!need) {
    const past = h.weekly[`${env.repo}|${t.category}`] ?? []
    const f = SIZE_FACTOR[t.size.size]
    if (past.length >= 3) {
      need = [quantile(past, 0.5) * f, quantile(past, 0.8) * f]
      basis = `${past.length} past ${t.category} tasks here, scaled for a ${t.size.size} task`
    } else {
      const wf = forecast(s, env.now, 'weekly', env.ledger)
      if (wf && wf.perHour > 0) {
        const hours = SIZE_HOURS[t.size.size]
        need = [wf.perHour * hours * 0.6, wf.perHour * hours * 1.6]
        basis = `your current pace over a ${t.size.size} task`
      }
    }
  }
  if (need && start && !measured) need = applyCorrection(env.advice?.predict[predictKey('percent', t.category, t.size.size)], need)
  // During a task the limit left already reflects what it has used: compare only what remains.
  if (need && t.usage.requests) {
    if (est.percent) {
      const rest = (i: 0 | 1) => (est.usd[i] > 0 ? Math.max(0, est.usd[i] - spent) / est.usd[i] : 0)
      need = [need[0] * rest(0), need[1] * rest(1)]
    } else if (percentSoFar !== null) need = [Math.max(0, need[0] - percentSoFar), Math.max(0, need[1] - percentSoFar)]
  }
  if (weeklyLeft === null && fiveHourLeft === null) return { verdict: 'unknown', weeklyLeft, fiveHourLeft, resetsAt, basis: `${basis}; how much usage you have left is not known here (Claude Code shows it on a Claude subscription)`, ...none, ...shared }
  if (!need) return { verdict: 'unknown', weeklyLeft, fiveHourLeft, resetsAt, basis: 'not enough history yet', ...none, ...shared }
  // Five-hour need: the weekly need times how much faster the five-hour window fills per dollar
  // (measured), else per hour (the two windows' paces).
  let fiveHourNeed: [number, number] | null = null
  const fiveRate = env.rates?.five?.perUsd
  const weekRate = rateFor(env.rates, tier)
  if (fiveRate && weekRate) fiveHourNeed = [need[0] * (fiveRate / weekRate), need[1] * (fiveRate / weekRate)]
  else {
    const wf = forecast(s, env.now, 'weekly', env.ledger)
    const ff = forecast(s, env.now, 'five-hour', env.ledger)
    if (wf && ff && wf.perHour > 0) {
      const ratio = ff.perHour / wf.perHour
      fiveHourNeed = [need[0] * ratio, need[1] * ratio]
    }
  }
  const check = (left: number | null, n: [number, number] | null): FitVerdict => (left === null || !n ? 'unknown' : n[0] > left ? 'wont-fit' : n[1] > left * 0.9 ? 'tight' : 'fits')
  const verdicts = [check(weeklyLeft, need), check(fiveHourLeft, fiveHourNeed)]
  const verdict: FitVerdict = verdicts.includes('wont-fit') ? 'wont-fit' : verdicts.includes('tight') ? 'tight' : verdicts.includes('fits') ? 'fits' : 'unknown'
  return { verdict, need, weeklyLeft, fiveHourLeft, fiveHourNeed, resetsAt, basis, ...shared }
}

/** Keeps the fit check made when the task began. */
export function noteStartFit(s: State, f: Fit): State {
  return s.task ? { ...s, task: { ...s.task, fitAtStart: { verdict: f.verdict, usd: f.usd, requests: f.requests, percent: f.need } } } : s
}

/**
 * During a task: once there is evidence (3 requests), warn once if the task no longer fits
 * where it did at the start.
 */
export function fitUpdate(s: State, h: FitHistory, env: Env): { state: State; note: string | null; fit: Fit | null } {
  const t = s.task
  if (!t || t.fitWarned || t.usage.requests < 3) return { state: s, note: null, fit: null }
  const f = fitCheck(s, h, env)
  const before = t.fitAtStart?.verdict ?? 'unknown'
  const worse = (f.verdict === 'wont-fit' && before !== 'wont-fit') || (f.verdict === 'tight' && (before === 'fits' || before === 'unknown'))
  if (!worse) return { state: s, note: null, fit: f }
  const pct = (n: number) => (n < 1 ? n.toFixed(1) : Math.round(n).toString())
  const need = f.need ? `the rest needs about ${pct(f.need[0])}–${pct(f.need[1])}% of your weekly limit` : 'it needs more than expected'
  const left = f.weeklyLeft !== null ? `; ${pct(f.weeklyLeft)}% is left` : ''
  const fresh = f.freshSaving ? ` A fresh session (/mancer handoff) would make the rest about ${Math.round(f.freshSaving * 100)}% cheaper.` : ''
  const note = `ModelMancer: this task is bigger than it looked: ${need}${left} (${f.basis}).${fresh}`
  return { state: { ...s, task: { ...t, fitWarned: true } }, note, fit: f }
}
