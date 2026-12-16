// ModelMancer's planner: given a quality target for a task category, picks the model and effort
// that reach it at the lowest expected cost, counting the price of switching models.
//
// Cost per request = conversation read from cache + output at the model's price, and a task at higher
// effort reads the conversation more often (effortReadFactor). A model switch adds one cache write of
// the whole conversation at the new model's price (each model keeps its own prompt cache; effort
// changes keep it). Quality comes from core/models.ts, per category.

import {
  appOutput,
  appReadFactor,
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
  effortReadFactor,
} from './models'
import { CACHE_WRITE_1H_FACTOR, PROVIDER_TABLES, type ProviderModel, type RequestTokens, tokensUsd } from './providers'

export { CACHE_WRITE_1H_FACTOR } from './providers'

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

const measuredOutput = (tier: Tier, effort: Effort, cal?: Calibration): number | null => {
  const learned = cal?.output[`${tier}:${effort}`]
  return learned && learned.n >= MIN_SAMPLES ? learned.mean : null
}

export function expectedOutput(tier: Tier, effort: Effort, cal?: Calibration): number {
  return measuredOutput(tier, effort, cal) ?? OUTPUT_AT_MEDIUM[tier] * effortOutputFactor(tier, effort)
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
  if (tier === 'sonnet' && category === 'apps') cap = 'xhigh' // measured above Opus medium there, for less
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
  /** The least effort the person's own setting asks for on each model: an option below it would not run as planned. */
  least?: Partial<Record<Tier, Effort>>
  /** The person's own model, where it is known: they stay on it unless another is clearly cheaper. */
  own?: Tier
  /** The person asked for max effort. */
  allowMax?: boolean
  /** The conversation's cache is written for an hour, which costs more than five minutes (a switch writes all of it). */
  cacheHour?: boolean
}

export interface Option {
  tier: Tier
  effort: Effort
  quality: number
  /** Expected USD for the task, switch included. */
  cost: number
  switchCost: number
}

/** Each Claude model's table entry (core/providers.ts): its prices and the rules that change them. */
const CLAUDE = Object.fromEntries(PROVIDER_TABLES.anthropic.models.map((m) => [m.claudeTier, m])) as Record<Tier, ProviderModel>

/**
 * USD for one answered request on the date given (now by default), as the other tools price it
 * (core/providers.ts tokensUsd): the Claude model's price that day, including Haiku's price jump on
 * long prompts. `cacheWrite` is every cache write; `cacheWrite1h`, when the response said so, the part
 * of it kept for an hour, which costs 2x the input price instead of 1.25x. Without it every write is
 * priced as five minutes.
 */
export function requestCost(tier: Tier, u: RequestTokens, at: number = Date.now()): number {
  return tokensUsd('anthropic', CLAUDE[tier], u, at)
}

export function costOf(tier: Tier, effort: Effort, s: Situation): Option {
  const p = PRICES[tier]
  const jump = tier === 'haiku' && s.contextTokens > HAIKU_PRICE_JUMP_TOKENS ? 5 : 1
  const steps = expectedSteps(s.cal)
  // Higher effort takes more requests, each reading the conversation again. The person's own output is
  // measured per request, so it grows with them; the built-in growth is per task and already holds it.
  const apps = s.category === 'apps'
  const more = apps ? appReadFactor(tier, effort) : effortReadFactor(effort)
  const output = apps ? appOutput(tier, effort) : expectedOutput(tier, effort, s.cal) * (measuredOutput(tier, effort, s.cal) === null ? 1 : more)
  const perStep = (s.contextTokens * more * p.cacheRead * jump + output * p.output * jump) / 1e6
  const write = s.cacheHour ? p.input * CACHE_WRITE_1H_FACTOR : p.cacheWrite5m
  const switchCost = s.current && s.current !== tier ? (s.contextTokens * write * jump) / 1e6 : 0
  return { tier, effort, quality: quality(s.category, tier, effort), cost: perStep * steps + switchCost, switchCost }
}

/** Every allowed model and effort, cheapest first. */
export function allOptions(s: Situation): Option[] {
  const out: Option[] = []
  for (const tier of autoTiers(s.category, s.limits)) {
    if (tierRank(tier) < tierRank(s.floor)) continue
    // The person's own effort may lie above what is picked by itself; an admin's limit holds over both.
    const own = s.least?.[tier]
    const least = own && s.limits.maxEffort ? minEffort(own, s.limits.maxEffort) : own ?? 'low'
    const cap = s.allowMax ? 'max' : maxEffort(autoEffortCap(tier, s.category, s.limits), least)
    for (const effort of EFFORTS) {
      if (effortRank(effort) > effortRank(cap) || effortRank(effort) < effortRank(least)) continue
      if (tier === 'haiku' && effort === 'low') continue // low Haiku skips checks in agent work
      out.push(costOf(tier, effort, s))
    }
  }
  return out.sort((a, b) => a.cost - b.cost)
}

/**
 * Between models, costs within this share of the cheapest count as a tie; a tie goes to quality, then
 * the stronger model. Within one model there is no tie: the lowest effort that reaches the target wins.
 */
const TIE = 0.1

/**
 * Picks the best-value option that meets the quality of `target`: of each model the lowest effort that
 * reaches it, and of those the best within the tie band. If nothing allowed reaches it (Fable not
 * available, say), takes the highest quality allowed.
 */
export function plan(target: Rung, s: Situation): Option | null {
  // In a long conversation the efforts of one model can cost nearly the same. Counting that as a tie
  // would raise every task to the highest of them, without anything asking for it.
  const lowest = new Map<Tier, Option>()
  for (const o of reaching(target, s)) {
    const cur = lowest.get(o.tier)
    if (!cur || effortRank(o.effort) < effortRank(cur.effort)) lowest.set(o.tier, o)
  }
  const close = tied([...lowest.values()])
  // Estimates this close are no reason to move someone off the model they chose, when it is good enough.
  const best = close.find((o) => o.tier === s.own) ?? close[0]
  if (best) return best
  const all = allOptions(s)
  if (!all.length) return null
  all.sort((a, b) => b.quality - a.quality || a.cost - b.cost)
  return all[0] ?? null
}

/** Every allowed option that reaches the target's quality. */
function reaching(target: Rung, s: Situation): Option[] {
  const goal = quality(s.category, target.tier, target.effort)
  return allOptions(s).filter((o) => o.quality >= goal - 1e-9)
}

/** The options within TIE of the cheapest, the highest quality first, then the stronger model. */
function tied(options: readonly Option[]): Option[] {
  const cheapest = Math.min(...options.map((o) => o.cost))
  return options.filter((o) => o.cost <= cheapest * (1 + TIE)).sort((a, b) => b.quality - a.quality || tierRank(b.tier) - tierRank(a.tier) || a.cost - b.cost)
}

/** The ladder rung for a category at a given step (0 = default), clamped to the ladder. */
export function rungAt(category: Category, step: number): Rung {
  const ladder = LADDERS[category]
  return ladder[Math.max(0, Math.min(step, ladder.length - 1))]!
}

/** One step below a category's lowest rung: the same model one effort lower. Only where a cheaper start was asked for. */
export function rungBelow(category: Category): Rung {
  const { tier, effort } = LADDERS[category][0]!
  return { tier, effort: EFFORTS[Math.max(0, effortRank(effort) - 1)]! }
}

/** The cheapest option on another model, for explanations ("vs Fable high ≈ $6.00"). */
export function rival(chosen: Option, target: Rung, s: Situation): Option | null {
  const goal = quality(s.category, target.tier, target.effort)
  return allOptions(s).find((o) => o.tier !== chosen.tier && o.quality >= goal - 1e-9) ?? null
}

export const describe = (o: Option) => `${o.tier} ${o.effort} ≈ $${o.cost.toFixed(2)}${o.switchCost ? ` (incl. $${o.switchCost.toFixed(2)} switch)` : ''}`
