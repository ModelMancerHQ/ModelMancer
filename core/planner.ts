// ModelMancer's planner: given a quality target for a task category, picks the model and effort
// that reach it at the lowest expected cost, counting the price of switching models.
//
// Cost per request = conversation read from cache + output at the model's price. A model switch
// adds one cache write of the whole conversation at the new model's price (each model keeps its
// own prompt cache; effort changes keep it). Quality comes from core/models.ts, per category.

import {
  AUTO_EFFORT_CAP,
  type Category,
  DEFAULT_STEPS_PER_TASK,
  EFFORTS,
  type Effort,
  FABLE_XHIGH_CATEGORIES,
  HAIKU_PRICE_JUMP_TOKENS,
  LADDERS,
  OUTPUT_AT_MEDIUM,
  PRICES,
  quality,
  type Rung,
  TIERS,
  type Tier,
  effortOutputFactor,
} from './models'

export const tierRank = (t: Tier) => TIERS.indexOf(t)
export const effortRank = (e: Effort) => EFFORTS.indexOf(e)
export const maxTier = (a: Tier, b: Tier): Tier => (tierRank(a) >= tierRank(b) ? a : b)
export const maxEffort = (a: Effort, b: Effort): Effort => (effortRank(a) >= effortRank(b) ? a : b)
export const minEffort = (a: Effort, b: Effort): Effort => (effortRank(a) <= effortRank(b) ? a : b)

// ---------------------------------------------------------------------------------------------
// Calibration: the person's own output tokens per request and requests per task.

export interface Calibration {
  output: Record<string, { mean: number; n: number }>
  steps: { mean: number; n: number }
}

export const emptyCalibration = (): Calibration => ({ output: {}, steps: { mean: DEFAULT_STEPS_PER_TASK, n: 0 } })
const MIN_SAMPLES = 20
const runningMean = (cur: { mean: number; n: number }, x: number, cap = 500) => {
  const n = Math.min(cur.n + 1, cap)
  return { mean: cur.mean + (x - cur.mean) / n, n }
}

export function learnOutput(cal: Calibration, tier: Tier, effort: Effort, outputTokens: number): Calibration {
  const k = `${tier}:${effort}`
  return { ...cal, output: { ...cal.output, [k]: runningMean(cal.output[k] ?? { mean: 0, n: 0 }, outputTokens) } }
}

export function learnSteps(cal: Calibration, steps: number): Calibration {
  return { ...cal, steps: runningMean(cal.steps.n ? cal.steps : { mean: 0, n: 0 }, steps, 200) }
}

export function expectedOutput(tier: Tier, effort: Effort, cal?: Calibration): number {
  const learned = cal?.output[`${tier}:${effort}`]
  if (learned && learned.n >= MIN_SAMPLES) return learned.mean
  return OUTPUT_AT_MEDIUM[tier] * effortOutputFactor(tier, effort)
}

export function expectedSteps(cal?: Calibration): number {
  return cal && cal.steps.n >= 5 ? Math.max(1, cal.steps.mean) : DEFAULT_STEPS_PER_TASK
}

// ---------------------------------------------------------------------------------------------
// Limits: what the plan, the provider, the admin and the usage windows allow right now.

export type FableAccess = 'included' | 'credits' | 'off'

export interface Limits {
  /** Models this setup can use at all (provider, admin lists, models found unavailable). */
  available: Tier[]
  /** How Fable is paid for: included in plan limits, usage credits, or not available. */
  fable: FableAccess
  /** Whether a person is at the prompt (false for `-p` runs and the SDK). */
  interactive: boolean
  /** Highest share used of the 5-hour or weekly window, 0-100, when on a subscription. */
  quotaUsed: number | null
  /** An admin's effort cap. */
  maxEffort: Effort | null
  /** How the session pays: a subscription's included usage, or per token (API key, cloud). */
  billing?: Billing | null
  /** A subscription window (5-hour or weekly) is at 100%: further work draws on usage credits. */
  limitReached?: boolean
}

export type Billing = 'subscription' | 'pay-per-use'

export const DEFAULT_LIMITS: Limits = { available: [...TIERS], fable: 'credits', interactive: true, quotaUsed: null, maxEffort: null }

/** Quota thresholds (proposed starting values, not measured): step down as windows fill. */
export const QUOTA = { noAutoFable: 80, noFableUnlessReasoning: 60, capOpusHigh: 90 }

/** Which models ModelMancer may pick by itself for this category under these limits. */
export function autoTiers(category: Category, limits: Limits): Tier[] {
  const q = limits.quotaUsed ?? 0
  return limits.available.filter((t) => {
    if (t !== 'fable') return true
    if (limits.fable !== 'included') return false // credits: suggest only; off: never
    if (!limits.interactive) return false // headless runs never pick Fable by themselves
    if (q >= QUOTA.noAutoFable) return false
    if (q >= QUOTA.noFableUnlessReasoning && category !== 'reasoning') return false
    return true
  })
}

/** Highest effort ModelMancer picks by itself for this model, category and limits. */
export function autoEffortCap(tier: Tier, category: Category, limits: Limits): Effort {
  let cap = AUTO_EFFORT_CAP[tier]
  if (tier === 'fable' && FABLE_XHIGH_CATEGORIES.includes(category)) cap = 'xhigh'
  if (tier === 'sonnet' && !limits.available.includes('opus')) cap = 'xhigh' // Sonnet stands in for Opus
  if (tier === 'opus' && (limits.quotaUsed ?? 0) >= QUOTA.capOpusHigh) cap = minEffort(cap, 'high')
  if (limits.maxEffort) cap = minEffort(cap, limits.maxEffort)
  return cap
}

// ---------------------------------------------------------------------------------------------
// Planning

export interface Situation {
  category: Category
  /** Model the conversation is on now; switching away from it costs a cache write. Null: fresh context. */
  current: Tier | null
  /** Tokens in the conversation (what each request reads). */
  contextTokens: number
  /** Lowest model allowed (the person's own model in the main conversation). */
  floor: Tier
  limits: Limits
  cal?: Calibration
  /** The person asked for max effort. */
  allowMax?: boolean
}

export interface Option {
  tier: Tier
  effort: Effort
  quality: number
  /** Expected USD for the task, switch included. */
  cost: number
  switchCost: number
}

/** A one-hour cache write costs this many times the input price (a five-minute one: PRICES' cacheWrite5m, 1.25x). */
export const CACHE_WRITE_1H_FACTOR = 2

/**
 * USD for one answered request, including Haiku's price jump on long prompts. `cacheWrite` is
 * every cache write; `cacheWrite1h`, when the response said so, the part of it kept for an hour,
 * which costs 2x the input price instead of 1.25x. Without it every write is priced as five minutes.
 */
export function requestCost(tier: Tier, u: { input: number; cacheRead: number; cacheWrite: number; output: number; cacheWrite1h?: number }): number {
  const p = PRICES[tier]
  const jump = tier === 'haiku' && u.input + u.cacheRead + u.cacheWrite > HAIKU_PRICE_JUMP_TOKENS ? 5 : 1
  const hour = Math.max(0, Math.min(u.cacheWrite, u.cacheWrite1h ?? 0))
  const writes = (u.cacheWrite - hour) * p.cacheWrite5m + hour * p.input * CACHE_WRITE_1H_FACTOR
  return ((u.input * p.input + u.cacheRead * p.cacheRead + writes + u.output * p.output) * jump) / 1e6
}

export function costOf(tier: Tier, effort: Effort, s: Situation): Option {
  const p = PRICES[tier]
  const jump = tier === 'haiku' && s.contextTokens > HAIKU_PRICE_JUMP_TOKENS ? 5 : 1
  const steps = expectedSteps(s.cal)
  const perStep = (s.contextTokens * p.cacheRead * jump + expectedOutput(tier, effort, s.cal) * p.output * jump) / 1e6
  const switchCost = s.current && s.current !== tier ? (s.contextTokens * p.cacheWrite5m * jump) / 1e6 : 0
  return { tier, effort, quality: quality(s.category, tier, effort), cost: perStep * steps + switchCost, switchCost }
}

/** Every allowed model and effort, cheapest first. */
export function allOptions(s: Situation): Option[] {
  const out: Option[] = []
  for (const tier of autoTiers(s.category, s.limits)) {
    if (tierRank(tier) < tierRank(s.floor)) continue
    const cap = s.allowMax ? 'max' : autoEffortCap(tier, s.category, s.limits)
    for (const effort of EFFORTS) {
      if (effortRank(effort) > effortRank(cap)) continue
      if (tier === 'haiku' && effort === 'low') continue // low Haiku skips checks in agent work
      out.push(costOf(tier, effort, s))
    }
  }
  return out.sort((a, b) => a.cost - b.cost)
}

/** Costs within this share of the cheapest count as a tie; a tie goes to quality, then the stronger model. */
const TIE = 0.1

/**
 * Picks the best-value option that meets the quality of `target`. If nothing allowed reaches it
 * (Fable not available, say), takes the highest quality allowed.
 */
export function plan(target: Rung, s: Situation): Option | null {
  const near = equallyFine(target, s)
  if (near.length) return near[0]!
  const all = allOptions(s)
  if (!all.length) return null
  all.sort((a, b) => b.quality - a.quality || a.cost - b.cost)
  return all[0] ?? null
}

/**
 * The options the rules rate equally fine for a target, best first (the order `plan` picks in):
 * every allowed model and effort that reaches the target's quality and costs within TIE (10%) of
 * the cheapest one that does. `plan` takes the first; explore (core/session.ts) may take a
 * neighbour of it. Empty when nothing allowed reaches the target.
 */
export function equallyFine(target: Rung, s: Situation): Option[] {
  const goal = quality(s.category, target.tier, target.effort)
  const meeting = allOptions(s).filter((o) => o.quality >= goal - 1e-9)
  if (!meeting.length) return []
  const cheapest = meeting[0]!.cost
  const near = meeting.filter((o) => o.cost <= cheapest * (1 + TIE))
  return near.sort((a, b) => b.quality - a.quality || tierRank(b.tier) - tierRank(a.tier) || a.cost - b.cost)
}

/**
 * The equally fine option next to `chosen`, for explore: the same model one effort step away, or
 * the next model up or down at the same effort; of those, the closest in cost (then the cheaper).
 * Null when the band holds no such neighbour.
 */
export function neighbourIn(chosen: Option, band: readonly Option[]): Option | null {
  const step = (o: Option) =>
    o.tier === chosen.tier ? Math.abs(effortRank(o.effort) - effortRank(chosen.effort)) : o.effort === chosen.effort ? Math.abs(tierRank(o.tier) - tierRank(chosen.tier)) : 0
  const next = band.filter((o) => step(o) === 1)
  next.sort((a, b) => Math.abs(a.cost - chosen.cost) - Math.abs(b.cost - chosen.cost) || a.cost - b.cost)
  return next[0] ?? null
}

/** The ladder rung for a category at a given step (0 = default), clamped to the ladder. */
export function rungAt(category: Category, step: number): Rung {
  const ladder = LADDERS[category]
  return ladder[Math.max(0, Math.min(step, ladder.length - 1))]!
}

/** The cheapest option on another model, for explanations ("vs Fable high ≈ $6.00"). */
export function rival(chosen: Option, target: Rung, s: Situation): Option | null {
  const goal = quality(s.category, target.tier, target.effort)
  return allOptions(s).find((o) => o.tier !== chosen.tier && o.quality >= goal - 1e-9) ?? null
}

export const describe = (o: Option) => `${o.tier} ${o.effort} ≈ $${o.cost.toFixed(2)}${o.switchCost ? ` (incl. $${o.switchCost.toFixed(2)} switch)` : ''}`
