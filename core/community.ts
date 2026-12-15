// Community learning. Opt-in only.
//
// What a sharing install sends, once a week: for each task category and starting level, how many
// tasks went well or badly, from its local learning evidence; and the same counts per provider,
// model and effort, from its finished tasks and `modelmancer record`; and, since format 2, those
// counts split by coding tool and coarse codebase type (main language, size bucket, tests yes/no:
// core/codebase.ts). Summed across repositories (no repo names), capped per cell, with random noise
// added on the device. Nothing else: no prompts, code, file paths, repository names, model outputs
// or identifiers beyond a random install id that the install can rotate. From the command line
// (format 3, `picks`): how often `modelmancer route` picked each model and effort, per coding tool and
// kind of work, in the last 7 days. Picks say nothing about how a task went, so they never feed the
// community defaults or calibration; the service only pools them into its weekly research totals.
//
// What comes back: nothing at runtime. The pooled defaults are reviewed by a maintainer and shipped
// inside the next release (community-defaults.ts), so installs that do not share never contact the
// community service, and installs that do share only ever send. (The daily version check,
// core/versioncheck.ts, is separate and sends only the plugin's version.)
//
// Aggregation (community-server/) is robust to bad or malicious contributions: one contribution per
// install per week, per-cell caps, trimmed sums across installs, minimum installs and tasks before
// any default changes, and never a cheaper start for categories where the default is a safety floor.
//
// Thresholds per published cell, so no one install's data can be singled out (docs/PRIVACY.md):
// a category default needs 30 installs and 200 tasks; a provider cell (model, effort, kind of work)
// 30 installs; a slice cell (the same, in one tool, or in one tool and one codebase type) 30
// installs, and only under a published parent. Where a parent is split into slices, the installs
// left out of the published slices must be none or at least 30, otherwise more slices are withheld
// (`publishable`): subtracting published numbers from each other never isolates fewer than 30
// installs.
//
// Who gets what: the starting levels, the provider cells and the per-tool cells ship in the free
// plugin's reviewed defaults (`shippedDefaults`). Cells cut by codebase type go only into the
// approved defaults that ModelMancer Pro's license server reads (community insights by codebase
// type are a Pro feature); contributing stays free, and so do the starting points people
// contributed to.

import { validSliceKey } from './codebase'
import { isShortTurn, taskCost } from './estimate'
import { emptyLearned, FEEDBACK_REASONS, type FeedbackReason, type Learned, NO_DOWNSHIFT } from './learn'
import { bandRate, type PooledRates, RATE_BAND_LIMITS, rateBand, type Rates } from './ledger'
import { type Category, CATEGORIES, EFFORTS, type Effort, type Tier, TIERS, tierOf } from './models'
import { PLAN_LABELS, type PlanLabel, PLANS } from './plan'
import { type Size, SIZES } from './scope'
import { type BandSpread, emptyOutcomes, knownKey, type OutcomeKind, outcomesFromReceipts, type Pooled, type PooledSlices, PROVIDER_IDS, type ProviderId, type ProviderOutcomes, providerModel, receiptTarget, sliceKeysFor, validOutcomes } from './providers'
import type { Receipt } from './session'

export const COMMUNITY_SCHEMA = 1
/** Where contributions go (only with consent, weekly). Empty would mean nothing is sent. */
export const COMMUNITY_URL = 'https://community.modelmancer.dev/v1/contribute'
/** Cells are capped so no single install can dominate. */
export const CELL_CAP = 30
/** Laplace noise scale added to every count on the device. */
export const NOISE_SCALE = 2
/** Shifts a community default may take. */
export const SHIFTS = [-1, 0, 1, 2] as const

/** At most this many provider cells (model, effort and category) per contribution. */
export const PROVIDER_CELL_LIMIT = 150
/** At most this many slice cells (tool or tool and codebase type, model, effort, category) per contribution. */
export const SLICE_CELL_LIMIT = 100
/**
 * The contribution format. Absent or 1: categories, provider cells and feature counts (0.2 and
 * older). 2: adds slices. The envelope's `schema` stays 1, so a service released before format 2
 * accepts a format-2 contribution and keeps all but the slices.
 */
export const CONTRIBUTION_FORMAT = 3
/**
 * Tools a route pick can be counted for: the `modelmancer route --tool` labels (cli/tools.ts
 * TOOL_IDS). Fixed labels only; the service refuses any other.
 */
export const PICK_TOOLS = ['claude', 'codex', 'agy', 'copilot', 'aider', 'cline', 'kiro', 'opencode'] as const
export type PickTool = (typeof PICK_TOOLS)[number]
/** At most this many pick cells (tool, model and effort, category) per contribution. */
export const PICK_CELL_LIMIT = 100
/** Route picks per tool, model key (`provider/model/effort`) and category: a count. */
export type PickCells = Partial<Record<PickTool, Record<string, Partial<Record<Category, number>>>>>
/** A contribution is kept under this many bytes (slices dropped, smallest first): services before format 2 refuse more than 32 KB. */
export const BODY_BUDGET = 30_000

export type Cell = { n: number; good: number; bad: number } & TaskEvidence
export type Contribution = {
  schema: typeof COMMUNITY_SCHEMA
  install: string
  week: string
  version: string
  data: string
  cats: Partial<Record<Category, Record<string, Cell>>>
  /**
   * Optional: outcomes per provider, model and effort (`openai/gpt-6.2-sol/high`), per category;
   * bad counts escalations and failures. Keys must name a model in core/providers.ts, so no free
   * text can be sent. Older installs leave it out; the schema stays 1.
   */
  providers?: Record<string, Partial<Record<Category, Cell>>>
  /** Optional: how the newer features fared this week (FeatureCounts, capped and noised). Older installs leave it out. */
  features?: FeatureCells
  /** The contribution format (CONTRIBUTION_FORMAT); absent means 1. */
  format?: number
  /**
   * Format 2: the provider cells split by slice: `opencode` (a coding tool) or
   * `opencode|typescript/medium/tests` (a tool and a codebase bucket), then key and category, as
   * `providers`. Only fixed labels: tools from core/codebase.ts OUTCOME_TOOLS, buckets from LANGUAGES
   * and SIZES. Older installs leave it out.
   */
  slices?: Record<string, Record<string, Partial<Record<Category, Cell>>>>
  /** Format 3: the consent version the person agreed to (CONSENT_VERSION when it was asked). Required from format 3. */
  consent?: number
  /** Format 3: where the counts come from. Absent or 'live': this week's tasks. 'history': one past week, sent once with a separate yes (the replay). */
  source?: 'live' | 'history'
  /**
   * Format 3, optional: how often `modelmancer route` picked each model and effort (a key that names
   * a model in core/providers.ts), per tool (PICK_TOOLS) and category, in the last 7 days. Each count
   * capped at CELL_CAP and noised; at most PICK_CELL_LIMIT cells. No outcome: picks never feed the
   * defaults. A service released before picks accepts the contribution and drops them (canonical).
   */
  picks?: PickCells
  /**
   * Format 3, optional: how the estimates did and how many requests tasks took, per who ran them (a
   * Claude model tier, or another provider), kind of work and size (`opus|coding|medium`), from real
   * tasks (8 requests or more) that ended in the last 7 days. `usd` and `req`: tasks below the
   * typical figure shown, between typical and high, above high; `r`: tasks per request band. Counts
   * capped at CELL_CAP and noised; at most EST_CELL_LIMIT cells. History replays carry `r` only.
   */
  est?: Record<string, EstCell>
  /**
   * Format 3, live only, optional: the limit rate measured on this computer (percent of the limit per
   * API-priced dollar), as a band (core/ledger.ts `rateBand`, 25% steps, moved by noise), weekly per
   * model tier and for all models (`*`), five-hour for all models; with the plan the person stated
   * (`unknown` if none). Only measured rates, never a starting rate pooled from others.
   */
  lim?: LimitBands
}

/** Requests per task: under 4, 4 to 7, 8 to 15, 16 to 31, 32 to 63, 64 to 127, 128 or more. */
export const REQUEST_BANDS = ['r0', 'r1', 'r2', 'r3', 'r4', 'r5', 'r6'] as const
export type RequestBand = (typeof REQUEST_BANDS)[number]
export const requestBand = (n: number): RequestBand => (n < 4 ? 'r0' : n < 8 ? 'r1' : n < 16 ? 'r2' : n < 32 ? 'r3' : n < 64 ? 'r4' : n < 128 ? 'r5' : 'r6')
/** A request count standing for each band (its geometric middle), for pooled starting guesses. */
export const REQUEST_BAND_VALUE: Record<RequestBand, number> = { r0: 2, r1: 6, r2: 11, r3: 23, r4: 45, r5: 91, r6: 180 }

/** Who an estimate cell is about: a Claude model tier, or another provider (its models' tiers are not Claude's). */
export const EST_GROUPS = [...TIERS, ...PROVIDER_IDS.filter((p) => p !== 'anthropic')] as const
export type EstGroup = Tier | Exclude<ProviderId, 'anthropic'>
/** At most this many estimate cells per contribution. */
export const EST_CELL_LIMIT = 120
/** Below the typical figure, between typical and high, above high. */
export type Spread3 = [number, number, number]
export type EstCell = { n: number; usd?: Spread3; req?: Spread3; r?: Partial<Record<RequestBand, number>> }
/** Weekly rate bands per model tier and for all models (`*`), the five-hour band for all models. */
export type LimitBands = { plan: PlanLabel; w?: Partial<Record<Tier | '*', number>>; f?: number }

/** An estimate cell key, or null when a part is not a fixed label. */
export function estKey(group: string | null | undefined, category: string, size: string): string | null {
  if (!group || !(EST_GROUPS as readonly string[]).includes(group) || !CATEGORIES.includes(category as Category) || !SIZES.includes(size as Size)) return null
  return `${group}|${category}|${size}`
}

/** Whether a string is an estimate cell key: a known group (or `*`, in pooled defaults), kind of work and size. */
export function validEstKey(key: string, star = false): boolean {
  const [g, c, z, ...more] = key.split('|')
  return !more.length && (estKey(g, c ?? '', z ?? '') !== null || (star && g === '*' && estKey('opus', c ?? '', z ?? '') !== null))
}

/** Who ran a receipt's task: another provider by name, else the Claude tier (from the model id, or `chosen`, which names the tier first). */
export function estGroupOf(r: Pick<ToolReceipt, 'provider' | 'model' | 'chosen'>): EstGroup | null {
  const p = r.provider
  if (p && p !== 'anthropic' && (PROVIDER_IDS as readonly string[]).includes(p)) return p as EstGroup
  return tierOf(r.model) ?? (typeof r.chosen === 'string' ? tierOf(r.chosen.split(' ')[0]) : null)
}

export type EstTally = { n: number; usd: Spread3; req: Spread3; r: Partial<Record<RequestBand, number>> }
const emptyEst = (): EstTally => ({ n: 0, usd: [0, 0, 0], req: [0, 0, 0], r: {} })
/** Where an actual value fell against the range shown: 0 below typical, 1 between, 2 above high; null with no usable range. */
const placeOf = (shown: readonly [number, number] | null | undefined, actual: number): 0 | 1 | 2 | null => {
  if (!shown || !(shown[0] > 0) || !(shown[1] >= shown[0]) || !Number.isFinite(actual) || actual < 0) return null
  return actual < shown[0] ? 0 : actual > shown[1] ? 2 : 1
}

/**
 * Estimate accuracy and request counts from receipts (the plugin's or the adapters'): real tasks that
 * ended in the last 7 days, keyed by who ran them, kind of work and size. Cost is compared as the
 * local calibration does (core/estimate.ts learnRange): the task's dollars, its helpers included,
 * against the range shown at the start.
 */
export function tallyEstimates(receipts: readonly ToolReceipt[], now: number): Map<string, EstTally> {
  const out = new Map<string, EstTally>()
  for (const r of receipts) {
    // Watched tasks (observe mode: `observe` from the tools, `observed` from the plugin) ran on the
    // person's own setting, not on the pick the estimate was for.
    if (!(r.endedAt > now - WEEK_MS && r.endedAt <= now) || r.short === true || r.observe === true || r.observed === true) continue
    const requests = r.usage?.requests ?? 0
    if (isShortTurn(requests)) continue
    const key = estKey(estGroupOf(r), r.category, r.size)
    if (!key) continue
    const t = out.get(key) ?? emptyEst()
    out.set(key, t)
    t.n++
    const b = requestBand(requests)
    t.r[b] = (t.r[b] ?? 0) + 1
    const u = placeOf(r.predictedUsd, r.usage ? taskCost(r) : NaN)
    if (u !== null) t.usd[u]++
    const q = placeOf(r.predictedRequests, requests)
    if (q !== null) t.req[q]++
  }
  return out
}

/** Estimate cells from tallies: the most-used first, at most EST_CELL_LIMIT, each count capped and noised; cells whose count ends at zero or below are left out. */
export function estCells(tallies: ReadonlyMap<string, EstTally>, rand: () => number = Math.random): Record<string, EstCell> {
  const out: Record<string, EstCell> = {}
  const rows = [...tallies].filter(([, t]) => t.n > 0).sort((a, b) => b[1].n - a[1].n || a[0].localeCompare(b[0])).slice(0, EST_CELL_LIMIT)
  for (const [key, t] of rows) {
    const scale = t.n > CELL_CAP ? CELL_CAP / t.n : 1
    const noisy = (x: number) => round1(clip(clip(x * scale) + laplace(NOISE_SCALE, rand)))
    const n = noisy(t.n)
    if (n <= 0) continue
    const cell: EstCell = { n }
    if (t.usd.some((x) => x > 0)) cell.usd = t.usd.map(noisy) as Spread3
    if (t.req.some((x) => x > 0)) cell.req = t.req.map(noisy) as Spread3
    const r: Partial<Record<RequestBand, number>> = {}
    for (const k of REQUEST_BANDS) {
      const v = t.r[k] ? noisy(t.r[k]!) : 0
      if (v > 0) r[k] = v
    }
    if (Object.keys(r).length) cell.r = r
    out[key] = cell
  }
  return out
}

/** Adds the week's estimate cells (format 3). */
export function withEstimates(c: Contribution, tallies: ReadonlyMap<string, EstTally>, rand: () => number = Math.random): Contribution {
  const est = estCells(tallies, rand)
  return Object.keys(est).length ? { ...c, est } : c
}

/** A band moved by noise: most stay, some move one band, a few two; held within the limits. */
const noisyBand = (k: number, rand: () => number) => Math.max(RATE_BAND_LIMITS[0], Math.min(RATE_BAND_LIMITS[1], k + Math.round(laplace(0.5, rand))))

/**
 * Adds the measured limit rates as bands, with the plan label (format 3, live). Nothing when no rate
 * is measured, and never a starting rate pooled from others (`start`): those would only echo the
 * pool back into itself.
 */
export function withLimitBands(c: Contribution, rates: Rates | null | undefined, plan: PlanLabel, rand: () => number = Math.random): Contribution {
  if (!rates || rates.start || !rates.weekly) return c
  const w: Partial<Record<Tier | '*', number>> = {}
  const all = rateBand(rates.weekly.perUsd)
  if (all !== null) w['*'] = noisyBand(all, rand)
  for (const t of TIERS) {
    const k = rateBand(rates.byTier[t]?.perUsd)
    if (k !== null) w[t] = noisyBand(k, rand)
  }
  const f = rateBand(rates.five?.perUsd)
  const lim: LimitBands = { plan: (PLAN_LABELS as readonly string[]).includes(plan) ? plan : 'unknown', w }
  if (f !== null) lim.f = noisyBand(f, rand)
  return { ...c, lim }
}

/**
 * The consent text's version. 1: the first wording (a pooled, noised weekly count to tune the
 * defaults). 2: also research, published reports and datasets, and ModelMancer's paid insights,
 * all from pooled totals. A new version asks again before anything more is sent.
 */
export const CONSENT_VERSION = 2
/** What the person is asked, in the toast, in `/mancer share` and in the README. Keep the three the same. */
export const CONSENT_TEXT =
  "Share anonymous weekly counts? They improve ModelMancer's starting picks for everyone. Pooled totals, where at least 30 installs contributed, are also used for research, published reports and datasets, and ModelMancer's paid insights. Only counts and fixed labels are sent, never your code, prompts, file or project names. Raw contributions are deleted after 26 weeks and never sold, and the community starting points stay free. See exactly what would be sent with /mancer share preview."

/**
 * The sharing question as it is asked (the row above the prompt in Claude Code; a note in the other
 * tools): a faithful summary of CONSENT_TEXT, which stays the consent of record and is shown in full
 * one step away ("See what's sent", /mancer share, modelmancer share). Changing what this says
 * means changing CONSENT_TEXT and its version too.
 */
export const SHARE_LEAD =
  "Share anonymous weekly counts to tune ModelMancer's starting picks for everyone? Counts and fixed labels only, never code, prompts or names. Pooled totals also feed research, published reports and ModelMancer's paid insights; raw data is deleted after 26 weeks and never sold."
/** The same question for a narrow screen; the full wording is one step away. */
export const SHARE_LEAD_SHORT = 'Share anonymous weekly counts to tune ModelMancer for everyone? No code, prompts or names.'
/** The asking teams' wording (an admin asked members to share; each person still answers for themselves). */
export const SHARE_TEAM_LEAD = 'Your team asks members to share anonymous weekly counts with ModelMancer. '

/** Task size by tokens (input, output and cache, with helper agents): under 10k, 10k to 50k, 50k to 200k, 200k to 1M, over 1M. */
export const TOKEN_BANDS = ['t0', 't1', 't2', 't3', 't4'] as const
export type TokenBand = (typeof TOKEN_BANDS)[number]
/** Task size by wall-clock time: under 2 minutes, 2 to 10, 10 to 30, 30 to 90, over 90. */
export const MINUTE_BANDS = ['m0', 'm1', 'm2', 'm3', 'm4'] as const
export type MinuteBand = (typeof MINUTE_BANDS)[number]

export const tokenBand = (tokens: number): TokenBand => (tokens < 10_000 ? 't0' : tokens < 50_000 ? 't1' : tokens < 200_000 ? 't2' : tokens < 1_000_000 ? 't3' : 't4')
export const minuteBand = (minutes: number): MinuteBand => (minutes < 2 ? 'm0' : minutes < 10 ? 'm1' : minutes < 30 ? 'm2' : minutes < 90 ? 'm3' : 'm4')

/**
 * Format 3 evidence a cell may carry besides its outcome counts: how many tasks fell in each size
 * band, how many had passing or failing checks at the end, ended in a commit, had that commit
 * undone within 7 days (counted in the week it was checked, from tasks a week or two old), and
 * were run on a pick the explore setting swapped. Counts only, capped and noised like n.
 */
export type TaskEvidence = {
  tok?: Partial<Record<TokenBand, number>>
  min?: Partial<Record<MinuteBand, number>>
  chk?: { pass: number; fail: number }
  com?: number
  undo?: number
  exp?: number
  /**
   * The cell's true weekly counts: tasks that ended in the same 7-day window as the evidence above
   * (n tasks, good, bad), capped and noised like it. `n`, `good` and `bad` on the cell itself are
   * decayed cumulative counts for the live defaults; research reads only `wk`.
   */
  wk?: { n: number; good: number; bad: number }
}

// ---------------------------------------------------------------------------------------------
// Feature counts: how stretch mode, commit reviews, the person's verdicts and fresh-session nudges
// fare, so the community can tune them. Kept on the device since the last upload; numbers and fixed
// labels only.

export const REVIEW_REASONS = ['risky', 'cheaper', 'many', 'always'] as const
export type ReviewReason = (typeof REVIEW_REASONS)[number]
export const FEEDBACK_KEYS = ['good|up', 'good|down', 'bad|up', 'bad|down', 'unknown|up', 'unknown|down'] as const
export type FeedbackKey = (typeof FEEDBACK_KEYS)[number]

export interface FeatureCounts {
  /** Outcomes of tasks run one step cheaper in stretch mode, per kind of work. */
  stretch: Partial<Record<Category, Cell>>
  /** Commit reviews per reason they were asked for: how many gave a verdict, how many found blocking issues. */
  review: Partial<Record<ReviewReason, { n: number; issues: number }>>
  /** The person's verdict against what the signals alone guessed (`guessed|up` …): how good the guesses are. */
  feedback: Partial<Record<FeedbackKey, number>>
  /** Fresh-session nudges shown, and followed (a handoff written after one). */
  nudge: { shown: number; followed: number }
  /** Why people gave 👍 or 👎 (fixed reasons), per kind of work. */
  why?: Partial<Record<Category, Partial<Record<FeedbackReason, number>>>>
}

export type FeatureCells = {
  why?: Partial<Record<Category, Partial<Record<FeedbackReason, number>>>>
  stretch?: Partial<Record<Category, Cell>>
  review?: Partial<Record<ReviewReason, { n: number; issues: number }>>
  feedback?: Partial<Record<FeedbackKey, number>>
  nudge?: { shown: number; followed: number }
}

export const emptyFeatureCounts = (): FeatureCounts => ({ stretch: {}, review: {}, feedback: {}, nudge: { shown: 0, followed: 0 } })

export function countStretch(f: FeatureCounts, category: Category, outcome: 'good' | 'bad' | 'unknown'): FeatureCounts {
  if (outcome === 'unknown') return f
  const c = f.stretch[category] ?? { n: 0, good: 0, bad: 0 }
  return { ...f, stretch: { ...f.stretch, [category]: { n: c.n + 1, good: c.good + (outcome === 'good' ? 1 : 0), bad: c.bad + (outcome === 'bad' ? 1 : 0) } } }
}

export function countReview(f: FeatureCounts, reasons: readonly ReviewReason[], verdict: 'clean' | 'issues'): FeatureCounts {
  const review = { ...f.review }
  for (const r of new Set(reasons)) {
    const c = review[r] ?? { n: 0, issues: 0 }
    review[r] = { n: c.n + 1, issues: c.issues + (verdict === 'issues' ? 1 : 0) }
  }
  return { ...f, review }
}

export function countFeedback(f: FeatureCounts, guessed: 'good' | 'bad' | 'unknown', value: 'up' | 'down'): FeatureCounts {
  const k = `${guessed}|${value}` as FeedbackKey
  return { ...f, feedback: { ...f.feedback, [k]: (f.feedback[k] ?? 0) + 1 } }
}

export function countWhy(f: FeatureCounts, category: Category, why: FeedbackReason): FeatureCounts {
  const cat = { ...(f.why?.[category] ?? {}) }
  cat[why] = (cat[why] ?? 0) + 1
  return { ...f, why: { ...(f.why ?? {}), [category]: cat } }
}

export function countNudge(f: FeatureCounts, what: 'shown' | 'followed'): FeatureCounts {
  return { ...f, nudge: { ...f.nudge, [what]: f.nudge[what] + 1 } }
}

/** Whether stored feature counts are well formed (a malformed store starts fresh). */
export function validFeatureCounts(x: unknown): x is FeatureCounts {
  const f = x as FeatureCounts
  const num = (v: unknown) => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v < 1e7
  if (!f || typeof f !== 'object' || !f.stretch || !f.review || !f.feedback || !f.nudge) return false
  return (
    Object.entries(f.stretch).every(([k, c]) => CATEGORIES.includes(k as Category) && !!c && num(c.n) && num(c.good) && num(c.bad)) &&
    Object.entries(f.review).every(([k, c]) => (REVIEW_REASONS as readonly string[]).includes(k) && !!c && num(c.n) && num(c.issues)) &&
    Object.entries(f.feedback).every(([k, v]) => (FEEDBACK_KEYS as readonly string[]).includes(k) && num(v)) &&
    num(f.nudge.shown) &&
    num(f.nudge.followed) &&
    (f.why === undefined || Object.entries(f.why).every(([k, c]) => CATEGORIES.includes(k as Category) && !!c && Object.entries(c).every(([r, v]) => (FEEDBACK_REASONS as readonly string[]).includes(r) && num(v))))
  )
}

/** Adds this install's feature counts to a contribution: capped, then noised, like the other cells. */
export function withFeatureCells(c: Contribution, f: FeatureCounts, rand: () => number = Math.random): Contribution {
  const noisy = (x: number) => round1(clip(clip(x) + laplace(NOISE_SCALE, rand)))
  const cells: FeatureCells = {}
  for (const [k, cell] of Object.entries(f.stretch) as [Category, Cell][]) {
    if (!cell.n) continue
    const n = clip(cell.n)
    const scale = n / cell.n
    ;(cells.stretch ??= {})[k] = { n: noisy(n), good: noisy(cell.good * scale), bad: noisy(cell.bad * scale) }
  }
  for (const [k, r] of Object.entries(f.review) as [ReviewReason, { n: number; issues: number }][]) {
    if (!r.n) continue
    const n = clip(r.n)
    ;(cells.review ??= {})[k] = { n: noisy(n), issues: noisy(r.issues * (n / r.n)) }
  }
  for (const [k, v] of Object.entries(f.feedback) as [FeedbackKey, number][]) if (v) (cells.feedback ??= {})[k] = noisy(v)
  if (f.nudge.shown) cells.nudge = { shown: noisy(f.nudge.shown), followed: noisy(Math.min(f.nudge.followed, f.nudge.shown)) }
  for (const [cat, reasons] of Object.entries(f.why ?? {}) as [Category, Partial<Record<FeedbackReason, number>>][]) {
    for (const [r, v] of Object.entries(reasons) as [FeedbackReason, number][]) if (v) ((cells.why ??= {})[cat] ??= {})[r] = noisy(v)
  }
  return Object.keys(cells).length ? { ...c, features: cells } : c
}

function validFeatureCells(f: unknown): boolean {
  const x = f as FeatureCells
  if (typeof x !== 'object' || x === null) return false
  const n = (v: unknown) => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= CELL_CAP
  const obj = (v: unknown) => typeof v === 'object' && v !== null
  if (x.stretch !== undefined && !(obj(x.stretch) && Object.entries(x.stretch).every(([k, c]) => CATEGORIES.includes(k as Category) && validCell(c)))) return false
  if (x.review !== undefined && !(obj(x.review) && Object.entries(x.review).every(([k, c]) => (REVIEW_REASONS as readonly string[]).includes(k) && obj(c) && n(c!.n) && n(c!.issues)))) return false
  if (x.feedback !== undefined && !(obj(x.feedback) && Object.entries(x.feedback).every(([k, v]) => (FEEDBACK_KEYS as readonly string[]).includes(k) && n(v)))) return false
  if (x.nudge !== undefined && !(obj(x.nudge) && n(x.nudge.shown) && n(x.nudge.followed))) return false
  if (x.why !== undefined && !(obj(x.why) && Object.entries(x.why).every(([k, c]) => CATEGORIES.includes(k as Category) && obj(c) && Object.entries(c!).every(([r, v]) => (FEEDBACK_REASONS as readonly string[]).includes(r) && n(v))))) return false
  return true
}

export type Consent = 'unasked' | 'yes' | 'no'

/** A Laplace sample with scale b; `rand` is injectable for tests. */
export function laplace(b: number, rand: () => number = Math.random): number {
  const u = rand() - 0.5
  return -b * Math.sign(u) * Math.log(1 - 2 * Math.abs(u))
}

const clip = (x: number) => Math.max(0, Math.min(CELL_CAP, x))
const round1 = (x: number) => Math.round(x * 10) / 10

/** Builds this install's weekly contribution from its local learning evidence. */
export function buildContribution(l: Learned, meta: { install: string; week: string; version: string; data: string }, rand: () => number = Math.random): Contribution {
  const sums: Partial<Record<Category, Record<string, Cell>>> = {}
  for (const [key, stats] of Object.entries(l.starts)) {
    const category = key.split('|')[1] as Category
    if (!CATEGORIES.includes(category)) continue
    const cat = (sums[category] ??= {})
    for (const [shift, e] of Object.entries(stats.byShift)) {
      const c = (cat[shift] ??= { n: 0, good: 0, bad: 0 })
      c.n += e.n
      c.good += e.good
      c.bad += e.bad
    }
  }
  const cats: Contribution['cats'] = {}
  for (const [category, byShift] of Object.entries(sums) as [Category, Record<string, Cell>][]) {
    for (const [shift, c] of Object.entries(byShift)) {
      if (!SHIFTS.includes(Number(shift) as never)) continue
      // Cap first, then add noise, then clip to a sensible range: the device never sends raw counts.
      const n = clip(c.n)
      const scale = c.n > 0 ? n / c.n : 0
      const noisy = { n: round1(clip(n + laplace(NOISE_SCALE, rand))), good: round1(clip(c.good * scale + laplace(NOISE_SCALE, rand))), bad: round1(clip(c.bad * scale + laplace(NOISE_SCALE, rand))) }
      ;(cats[category] ??= {})[shift] = noisy
    }
  }
  return { schema: COMMUNITY_SCHEMA, install: meta.install, week: meta.week, version: meta.version.slice(0, 20), data: meta.data.slice(0, 20), cats }
}

/**
 * Adds this install's provider outcomes to a contribution: capped and noised like the category
 * cells, at most PROVIDER_CELL_LIMIT cells (the most-used first).
 */
export function withProviderCells(c: Contribution, o: ProviderOutcomes, rand: () => number = Math.random): Contribution {
  const rows: { key: string; category: Category; n: number; bad: number }[] = []
  for (const [key, byCat] of Object.entries(o.cells)) {
    if (!knownKey(key)) continue
    for (const [category, k] of Object.entries(byCat) as [Category, { success: number; escalation: number; failure: number }][]) {
      const n = k.success + k.escalation + k.failure
      if (CATEGORIES.includes(category) && n > 0) rows.push({ key, category, n, bad: k.escalation + k.failure })
    }
  }
  rows.sort((a, b) => b.n - a.n)
  const providers: NonNullable<Contribution['providers']> = {}
  for (const r of rows.slice(0, PROVIDER_CELL_LIMIT)) {
    const n = clip(r.n)
    const scale = n / r.n
    const good = r.n - r.bad
    ;(providers[r.key] ??= {})[r.category] = { n: round1(clip(n + laplace(NOISE_SCALE, rand))), good: round1(clip(good * scale + laplace(NOISE_SCALE, rand))), bad: round1(clip(r.bad * scale + laplace(NOISE_SCALE, rand))) }
  }
  return Object.keys(providers).length ? { ...c, providers } : c
}

/**
 * Adds this install's outcomes per tool and codebase type (format 2): capped and noised like the
 * provider cells, at most SLICE_CELL_LIMIT cells, the most-used first.
 */
export function withSliceCells(c: Contribution, o: ProviderOutcomes, rand: () => number = Math.random): Contribution {
  const rows: { slice: string; key: string; category: Category; n: number; bad: number }[] = []
  for (const [slice, cells] of Object.entries(o.slices ?? {})) {
    if (!validSliceKey(slice)) continue
    for (const [key, byCat] of Object.entries(cells)) {
      if (!knownKey(key)) continue
      for (const [category, k] of Object.entries(byCat) as [Category, { success: number; escalation: number; failure: number }][]) {
        const n = k.success + k.escalation + k.failure
        if (CATEGORIES.includes(category) && n > 0) rows.push({ slice, key, category, n, bad: k.escalation + k.failure })
      }
    }
  }
  rows.sort((a, b) => b.n - a.n || a.slice.localeCompare(b.slice))
  const slices: NonNullable<Contribution['slices']> = {}
  for (const r of rows.slice(0, SLICE_CELL_LIMIT)) {
    const n = clip(r.n)
    const scale = n / r.n
    ;((slices[r.slice] ??= {})[r.key] ??= {})[r.category] = { n: round1(clip(n + laplace(NOISE_SCALE, rand))), good: round1(clip((r.n - r.bad) * scale + laplace(NOISE_SCALE, rand))), bad: round1(clip(r.bad * scale + laplace(NOISE_SCALE, rand))) }
  }
  return Object.keys(slices).length ? { ...c, format: 2, slices } : c
}

// ---------------------------------------------------------------------------------------------
// Format 3 evidence from the plugin's own receipts

const WEEK_MS = 7 * 86400_000

/** Raw counts for one cell, before they are capped and noised. */
export type Tally = { tasks: number; tok: Partial<Record<TokenBand, number>>; min: Partial<Record<MinuteBand, number>>; pass: number; fail: number; com: number; undo: number; exp: number; good: number; bad: number }
export type EvidenceTallies = {
  cats: Partial<Record<Category, Record<string, Tally>>>
  providers: Record<string, Partial<Record<Category, Tally>>>
  slices: Record<string, Record<string, Partial<Record<Category, Tally>>>>
}

export const emptyTally = (): Tally => ({ tasks: 0, tok: {}, min: {}, pass: 0, fail: 0, com: 0, undo: 0, exp: 0, good: 0, bad: 0 })

/** The tokens a task used: the main conversation (input, output, cache) and its helper agents. */
export const taskTokens = (r: Pick<Receipt, 'usage' | 'helperTokens'>): number => (r.usage?.input ?? 0) + (r.usage?.output ?? 0) + (r.usage?.cacheRead ?? 0) + (r.usage?.cacheWrite ?? 0) + (r.helperTokens ?? 0)

/**
 * Size and quality counts per cell from the receipts, the same receipts and cells the outcome counts
 * use (receiptTarget; cats by the level the task ran at). Tasks that ended in the last 7 days give
 * the bands, checks, commits, explore counts and the weekly counts `wk`; commits checked as undone in the last 7 days
 * (core/settle.ts) give `undo`, whatever their cell's week. Nothing else is read from a receipt.
 */
export function tallyReceipts(receipts: readonly Receipt[], now: number): EvidenceTallies {
  const out: EvidenceTallies = { cats: {}, providers: {}, slices: {} }
  const bump = (t: Tally, r: Receipt, fresh: boolean, undone: boolean, bad: boolean) => {
    if (fresh) {
      t.tasks += 1
      if (bad) t.bad += 1
      else t.good += 1
      const tb = tokenBand(taskTokens(r))
      t.tok[tb] = (t.tok[tb] ?? 0) + 1
      const mb = minuteBand(Math.max(0, (r.endedAt - r.startedAt) / 60_000) || 0)
      t.min[mb] = (t.min[mb] ?? 0) + 1
      if (r.checksAtEnd === 'pass') t.pass += 1
      if (r.checksAtEnd === 'fail') t.fail += 1
      if (r.committed) t.com += 1
      if (r.explored === true) t.exp += 1
    }
    if (undone) t.undo += 1
  }
  for (const r of receipts) {
    const fresh = r.endedAt > now - WEEK_MS && r.endedAt <= now
    const undone = r.undone === true && typeof r.settledAt === 'number' && r.settledAt > now - WEEK_MS && r.settledAt <= now
    if (!fresh && !undone) continue
    // Start-level cells (categories): outcome known, and not a short turn that went well; never a
    // watched task, which ran on the person's own setting and not at the pick's start level.
    // Nor one from before 0.5.11 at the cheaper level: it ran the usual model and effort (learn.ts withoutUntested).
    const tested = typeof r.shift === 'number' && (r.shift >= 0 || r.cheaper === true)
    if (r.observed !== true && r.outcome !== 'unknown' && (r.short !== true || r.outcome === 'bad') && tested && SHIFTS.includes(r.shift as never) && CATEGORIES.includes(r.category)) {
      const cat = ((out.cats[r.category] ??= {})[String(r.shift)] ??= emptyTally())
      bump(cat, r, fresh, undone, r.outcome === 'bad')
    }
    const t = receiptTarget(r)
    if (!t) continue
    const key = `anthropic/${t.model}/${t.effort}`
    bump(((out.providers[key] ??= {})[r.category] ??= emptyTally()), r, fresh, undone, t.kind !== 'success')
    for (const sk of sliceKeysFor({ tool: 'claude-code', codebase: r.codebase ?? null })) bump(((out.slices[sk] ??= {})[key] ??= {})[r.category] ??= emptyTally(), r, fresh, undone, t.kind !== 'success')
  }
  return out
}

/** Two tallies added together. */
function addTally(a: Tally, b: Tally): Tally {
  const bands = <K extends string>(x: Partial<Record<K, number>>, y: Partial<Record<K, number>>) => {
    const out: Partial<Record<K, number>> = { ...x }
    for (const [k, v] of Object.entries(y) as [K, number][]) out[k] = (out[k] ?? 0) + v
    return out
  }
  return { tasks: a.tasks + b.tasks, tok: bands(a.tok, b.tok), min: bands(a.min, b.min), pass: a.pass + b.pass, fail: a.fail + b.fail, com: a.com + b.com, undo: a.undo + b.undo, exp: a.exp + b.exp, good: a.good + b.good, bad: a.bad + b.bad }
}

/**
 * The plugin's evidence and the other tools' on the same machine, added cell by cell: one weekly
 * contribution per install carries both (a week is sent by one sender, core/install.ts).
 */
export function mergeTallies(a: EvidenceTallies, b: EvidenceTallies): EvidenceTallies {
  const out: EvidenceTallies = { cats: {}, providers: {}, slices: {} }
  for (const src of [a, b]) {
    for (const [cat, byShift] of Object.entries(src.cats) as [Category, Record<string, Tally>][]) for (const [k, t] of Object.entries(byShift)) {
      const row = (out.cats[cat] ??= {})
      row[k] = row[k] ? addTally(row[k]!, t) : t
    }
    for (const [key, byCat] of Object.entries(src.providers)) for (const [cat, t] of Object.entries(byCat) as [Category, Tally][]) {
      const row = (out.providers[key] ??= {})
      row[cat] = row[cat] ? addTally(row[cat]!, t) : t
    }
    for (const [sk, byKey] of Object.entries(src.slices)) for (const [key, byCat] of Object.entries(byKey)) for (const [cat, t] of Object.entries(byCat) as [Category, Tally][]) {
      const row = ((out.slices[sk] ??= {})[key] ??= {})
      row[cat] = row[cat] ? addTally(row[cat]!, t) : t
    }
  }
  return out
}

// ---------------------------------------------------------------------------------------------
// The command line's weekly counts (the OpenCode plugin, the Gemini CLI hook, the proxy): the same
// format 3, caps and noise as the Claude Code plugin's, from what those tools record on this machine.

/** A receipt one of the other tools' adapters wrote (adapters/engine.ts AdapterReceipt): the plugin's shape plus tool, provider and model. */
export type ToolReceipt = Receipt & { tool?: string; provider?: string; model?: string; observe?: boolean }

/**
 * Where an adapter's receipt counts: provider, model, effort and how it went, or null when it adds
 * nothing. The rule of adapters/engine.ts finishedRecords: unknown outcomes, short turns that went
 * well, observe mode (the tool's own model ran) and the Claude Code plugin's own receipts add nothing.
 */
export function toolReceiptTarget(r: ToolReceipt): { provider: ProviderId; model: string; effort: Effort; kind: OutcomeKind; tool: string } | null {
  if (typeof r.tool !== 'string' || r.tool === 'claude-code' || r.observe === true || r.outcome === 'unknown' || (r.short === true && r.outcome !== 'bad')) return null
  if (!(PROVIDER_IDS as readonly string[]).includes(r.provider ?? '') || typeof r.model !== 'string' || typeof r.chosen !== 'string') return null
  const provider = r.provider as ProviderId
  const m = providerModel(provider, r.model)
  const effort = r.chosen.split(' ').pop() as Effort
  if (!m || !EFFORTS.includes(effort) || !m.efforts.includes(effort) || !CATEGORIES.includes(r.category)) return null
  const kind: OutcomeKind = r.outcome === 'bad' ? 'failure' : r.escalations > 0 ? 'escalation' : 'success'
  return { provider, model: m.id, effort, kind, tool: r.tool }
}

/** Size and quality counts per provider cell and per tool slice from the adapters' receipts, as tallyReceipts does for the plugin's. */
export function tallyToolReceipts(receipts: readonly ToolReceipt[], now: number): EvidenceTallies {
  const out: EvidenceTallies = { cats: {}, providers: {}, slices: {} }
  for (const r of receipts) {
    if (!(r.endedAt > now - WEEK_MS && r.endedAt <= now)) continue
    const t = toolReceiptTarget(r)
    if (!t) continue
    const key = `${t.provider}/${t.model}/${t.effort}`
    const bump = (x: Tally) => {
      x.tasks += 1
      if (t.kind === 'success') x.good += 1
      else x.bad += 1
      const tb = tokenBand(taskTokens(r))
      x.tok[tb] = (x.tok[tb] ?? 0) + 1
      const mb = minuteBand(Math.max(0, (r.endedAt - r.startedAt) / 60_000) || 0)
      x.min[mb] = (x.min[mb] ?? 0) + 1
      if (r.checksAtEnd === 'pass') x.pass += 1
      if (r.checksAtEnd === 'fail') x.fail += 1
      if (r.committed) x.com += 1
    }
    bump(((out.providers[key] ??= {})[r.category] ??= emptyTally()))
    for (const sk of sliceKeysFor({ tool: t.tool })) bump(((out.slices[sk] ??= {})[key] ??= {})[r.category] ??= emptyTally())
  }
  return out
}

/**
 * The command line's weekly contribution: the provider and per-tool cells from what the adapters
 * recorded (~/.modelmancer/outcomes.json), with the size and quality evidence from their receipts, and
 * the week's `modelmancer route` picks (~/.modelmancer/route-picks.json, core/picks.ts), format 3 with the consent version, within the body budget. No start-level or feature counts: those
 * are the Claude Code plugin's. Labels and numbers only.
 */
export function toolContribution(input: { install: string; week: string; version: string; data: string; consent: number; outcomes: ProviderOutcomes | null; receipts: readonly ToolReceipt[]; now: number; picks?: PickCells | null }, rand: () => number = Math.random): Contribution {
  const o = input.outcomes && validOutcomes(input.outcomes) ? input.outcomes : emptyOutcomes()
  const base = buildContribution(emptyLearned(), { install: input.install, week: input.week, version: input.version, data: input.data }, rand)
  // Estimate cells from the other tools' own receipts only: the Claude Code plugin sends its own.
  const own = input.receipts.filter((r) => typeof r.tool === 'string' && r.tool !== 'claude-code')
  return withinBudget(withEstimates(withPicks(withEvidence(withSliceCells(withProviderCells(base, o, rand), o, rand), tallyToolReceipts(input.receipts, input.now), input.consent, rand), input.picks, rand), tallyEstimates(own, input.now), rand))
}

/**
 * Adds the week's route picks (format 3): each count capped at CELL_CAP, then noised like every other
 * count, rounded; counts that end at zero or below are left out. At most PICK_CELL_LIMIT cells, the
 * most-used first. Only fixed labels: tools from PICK_TOOLS, known model keys, known categories.
 */
export function withPicks(c: Contribution, picks: PickCells | null | undefined, rand: () => number = Math.random): Contribution {
  const rows: { tool: PickTool; key: string; category: Category; n: number }[] = []
  for (const tool of PICK_TOOLS) {
    for (const [key, byCat] of Object.entries(picks?.[tool] ?? {})) {
      if (!knownKey(key)) continue
      for (const category of CATEGORIES) {
        const n = byCat?.[category]
        if (typeof n === 'number' && Number.isFinite(n) && n > 0) rows.push({ tool, key, category, n })
      }
    }
  }
  rows.sort((a, b) => b.n - a.n)
  const out: PickCells = {}
  for (const r of rows.slice(0, PICK_CELL_LIMIT)) {
    const n = round1(clip(clip(r.n) + laplace(NOISE_SCALE, rand)))
    if (n > 0) (((out[r.tool] ??= {})[r.key] ??= {})[r.category] = n)
  }
  return Object.keys(out).length ? { ...c, picks: out } : c
}

/** One cell's evidence: counts capped at CELL_CAP tasks, then noised, like n. Empty parts are left out. */
export function evidenceOf(t: Tally | undefined, rand: () => number): TaskEvidence | null {
  if (!t) return null
  const scale = t.tasks > CELL_CAP ? CELL_CAP / t.tasks : 1
  const noisy = (x: number) => round1(clip(clip(x * scale) + laplace(NOISE_SCALE, rand)))
  const bands = <K extends string>(order: readonly K[], from: Partial<Record<K, number>>) => {
    const o: Partial<Record<K, number>> = {}
    for (const k of order) {
      const v = from[k]
      if (!v) continue
      const x = noisy(v)
      if (x > 0) o[k] = x
    }
    return Object.keys(o).length ? o : undefined
  }
  const ev: TaskEvidence = {}
  const tok = bands(TOKEN_BANDS, t.tok)
  const min = bands(MINUTE_BANDS, t.min)
  if (tok) ev.tok = tok
  if (min) ev.min = min
  if (t.pass || t.fail) ev.chk = { pass: noisy(t.pass), fail: noisy(t.fail) }
  if (t.com) ev.com = noisy(t.com)
  if (t.undo) ev.undo = round1(clip(clip(t.undo) + laplace(NOISE_SCALE, rand)))
  if (t.exp) ev.exp = noisy(t.exp)
  // The weekly counts: the tasks behind the evidence above, capped and noised the same way.
  if (t.tasks > 0) ev.wk = { n: noisy(t.tasks), good: noisy(t.good), bad: noisy(t.bad) }
  return Object.keys(ev).length ? ev : null
}

/**
 * Makes the contribution format 3: marks the format and the consent version, and adds the size and
 * quality evidence to the cells it already has (never a cell of its own). `consent` is the version
 * the person agreed to.
 */
export function withEvidence(c: Contribution, tallies: EvidenceTallies, consent: number, rand: () => number = Math.random): Contribution {
  const put = (cell: Cell, t: Tally | undefined): Cell => {
    const ev = evidenceOf(t, rand)
    return ev ? { ...cell, ...ev } : cell
  }
  const cats: Contribution['cats'] = {}
  for (const [cat, byShift] of Object.entries(c.cats) as [Category, Record<string, Cell>][]) cats[cat] = Object.fromEntries(Object.entries(byShift).map(([shift, cell]) => [shift, put(cell, tallies.cats[cat]?.[shift])]))
  const out: Contribution = { ...c, format: CONTRIBUTION_FORMAT, consent, cats }
  if (c.providers) out.providers = Object.fromEntries(Object.entries(c.providers).map(([key, byCat]) => [key, Object.fromEntries(Object.entries(byCat).map(([cat, cell]) => [cat, put(cell!, tallies.providers[key]?.[cat as Category])]))]))
  if (c.slices) out.slices = Object.fromEntries(Object.entries(c.slices).map(([sk, byKey]) => [sk, Object.fromEntries(Object.entries(byKey).map(([key, byCat]) => [key, Object.fromEntries(Object.entries(byCat).map(([cat, cell]) => [cat, put(cell!, tallies.slices[sk]?.[key]?.[cat as Category])]))]))]))
  return out
}

/** The same cell without its format 3 evidence, except the weekly counts `wk` (research reads those). */
const plain = (cell: Cell): Cell => (cell.wk ? { n: cell.n, good: cell.good, bad: cell.bad, wk: cell.wk } : { n: cell.n, good: cell.good, bad: cell.bad })

/**
 * The contribution within BODY_BUDGET bytes: slice cells are dropped, smallest first, until it
 * fits; then route pick cells, smallest first; then estimate cells, smallest first; then the size and quality evidence of provider cells, smallest first (the rest is bounded
 * by its own limits); the weekly counts `wk` always stay with their cell. Without slices left, the slice mark goes; the format stays 3 while the
 * consent version is on it.
 */
export function withinBudget(c: Contribution): Contribution {
  if (JSON.stringify(c).length <= BODY_BUDGET) return c
  let out: Contribution = c
  const fits = () => JSON.stringify(out).length <= BODY_BUDGET
  if (c.slices) {
    const cells = Object.entries(c.slices).flatMap(([slice, byKey]) => Object.entries(byKey).flatMap(([key, byCat]) => Object.entries(byCat).map(([category, cell]) => ({ slice, key, category, n: cell!.n }))))
    cells.sort((a, b) => a.n - b.n)
    const slices: NonNullable<Contribution['slices']> = JSON.parse(JSON.stringify(c.slices))
    out = { ...c, slices }
    for (const x of cells) {
      if (fits()) break
      delete slices[x.slice]![x.key]![x.category as Category]
      if (!Object.keys(slices[x.slice]![x.key]!).length) delete slices[x.slice]![x.key]
      if (!Object.keys(slices[x.slice]!).length) delete slices[x.slice]
    }
    if (!Object.keys(slices).length) {
      const { slices: _s, ...rest } = out
      out = c.consent === undefined ? (({ format: _f, ...r }) => r)(rest) : rest
    }
  }
  if (!fits() && out.picks) {
    const picks: PickCells = JSON.parse(JSON.stringify(out.picks))
    out = { ...out, picks }
    const cells = Object.entries(picks).flatMap(([tool, byKey]) => Object.entries(byKey!).flatMap(([key, byCat]) => Object.entries(byCat).map(([category, n]) => ({ tool: tool as PickTool, key, category: category as Category, n: n! }))))
    cells.sort((a, b) => a.n - b.n)
    for (const x of cells) {
      if (fits()) break
      delete picks[x.tool]![x.key]![x.category]
      if (!Object.keys(picks[x.tool]![x.key]!).length) delete picks[x.tool]![x.key]
      if (!Object.keys(picks[x.tool]!).length) delete picks[x.tool]
    }
    if (!Object.keys(picks).length) {
      const { picks: _p, ...rest } = out
      out = rest
    }
  }
  if (!fits() && out.est) {
    const est: Record<string, EstCell> = { ...out.est }
    out = { ...out, est }
    for (const [key] of Object.entries(est).sort((a, b) => a[1].n - b[1].n || a[0].localeCompare(b[0]))) {
      if (fits()) break
      delete est[key]
    }
    if (!Object.keys(est).length) {
      const { est: _e, ...rest } = out
      out = rest
    }
  }
  if (!fits() && out.providers) {
    const providers: NonNullable<Contribution['providers']> = JSON.parse(JSON.stringify(out.providers))
    out = { ...out, providers }
    const cells = Object.entries(providers).flatMap(([key, byCat]) => Object.entries(byCat).map(([category, cell]) => ({ key, category, n: cell!.n })))
    cells.sort((a, b) => a.n - b.n)
    for (const x of cells) {
      if (fits()) break
      providers[x.key]![x.category as Category] = plain(providers[x.key]![x.category as Category]!)
    }
  }
  return out
}

/**
 * The provider outcomes an install shares: what `modelmancer record` saved on this machine, plus the
 * plugin's own finished tasks. Only real outcomes: receipts whose outcome is unknown add nothing, and
 * a recorded file that is not well-formed is ignored rather than trusted.
 */
export function sharedOutcomes(receipts: Parameters<typeof outcomesFromReceipts>[0], recorded: unknown): ProviderOutcomes {
  return outcomesFromReceipts(receipts, validOutcomes(recorded) ? recorded : emptyOutcomes())
}

/** Whether a contribution carries anything worth sending. */
export const hasCounts = (c: Contribution) => Object.keys(c.cats).length > 0 || Object.keys(c.providers ?? {}).length > 0 || Object.keys(c.features ?? {}).length > 0 || Object.keys(c.slices ?? {}).length > 0 || Object.keys(c.picks ?? {}).length > 0 || Object.keys(c.est ?? {}).length > 0 || !!c.lim

const validCell = (cell: Cell | undefined) => [cell?.n, cell?.good, cell?.bad].every((v) => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= CELL_CAP)

const validCount = (v: unknown) => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= CELL_CAP
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
/** Known band keys only, each a capped count. */
const validBands = (v: unknown, bands: readonly string[]) => isObject(v) && Object.entries(v).every(([k, x]) => bands.includes(k) && validCount(x))

/**
 * A cell with its format 3 evidence, if any: known keys only, non-negative finite capped numbers.
 * Evidence on a contribution that is not format 3 is refused. (Other keys a cell may carry are not
 * stored: `canonical` keeps the known ones.)
 */
function validEvidenceCell(cell: Cell | undefined, f3: boolean): boolean {
  if (!validCell(cell)) return false
  const x = cell as Cell
  const any = x.tok !== undefined || x.min !== undefined || x.chk !== undefined || x.com !== undefined || x.undo !== undefined || x.exp !== undefined || x.wk !== undefined
  if (!any) return true
  if (!f3) return false
  if (x.tok !== undefined && !validBands(x.tok, TOKEN_BANDS)) return false
  if (x.min !== undefined && !validBands(x.min, MINUTE_BANDS)) return false
  if (x.chk !== undefined && !(isObject(x.chk) && Object.keys(x.chk).length === 2 && validCount(x.chk.pass) && validCount(x.chk.fail))) return false
  if (x.wk !== undefined && !(isObject(x.wk) && Object.keys(x.wk).length === 3 && validCount(x.wk.n) && validCount(x.wk.good) && validCount(x.wk.bad))) return false
  return [x.com, x.undo, x.exp].every((v) => v === undefined || validCount(v))
}

/** Validates a contribution as the server receives it; anything unexpected rejects the whole. */
export function validContribution(x: unknown): x is Contribution {
  const c = x as Contribution
  if (!c || c.schema !== COMMUNITY_SCHEMA || typeof c.install !== 'string' || !/^[0-9a-f-]{36}$/.test(c.install) || !/^\d{4}-W\d{2}$/.test(String(c.week))) return false
  if (!/^\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(String(c.version)) || !/^\d{4}-\d{2}-\d{2}$/.test(String(c.data))) return false
  if (typeof c.cats !== 'object' || c.cats === null) return false
  if (c.format !== undefined && !(Number.isInteger(c.format) && c.format >= 1 && c.format <= 99)) return false
  const f3 = (c.format ?? 1) >= 3
  // Format 3 carries the consent version; history needs format 3.
  if (f3 && !(Number.isInteger(c.consent) && (c.consent as number) >= 1 && (c.consent as number) <= 99)) return false
  if (c.source !== undefined && !(c.source === 'live' || (c.source === 'history' && f3))) return false
  for (const [cat, byShift] of Object.entries(c.cats)) {
    if (!CATEGORIES.includes(cat as Category) || typeof byShift !== 'object' || byShift === null) return false
    for (const [shift, cell] of Object.entries(byShift)) {
      if (!SHIFTS.includes(Number(shift) as never)) return false
      if (!validEvidenceCell(cell, f3)) return false
    }
  }
  if (c.providers !== undefined) {
    if (typeof c.providers !== 'object' || c.providers === null) return false
    let cells = 0
    for (const [key, byCat] of Object.entries(c.providers)) {
      if (!knownKey(key) || typeof byCat !== 'object' || byCat === null) return false
      for (const [cat, cell] of Object.entries(byCat)) {
        if (!CATEGORIES.includes(cat as Category) || !validEvidenceCell(cell, f3) || ++cells > PROVIDER_CELL_LIMIT) return false
      }
    }
  }
  if (c.features !== undefined && !validFeatureCells(c.features)) return false
  if (c.slices !== undefined) {
    if (typeof c.slices !== 'object' || c.slices === null) return false
    let cells = 0
    for (const [slice, byKey] of Object.entries(c.slices)) {
      if (!validSliceKey(slice) || typeof byKey !== 'object' || byKey === null) return false
      for (const [key, byCat] of Object.entries(byKey)) {
        if (!knownKey(key) || typeof byCat !== 'object' || byCat === null) return false
        for (const [cat, cell] of Object.entries(byCat)) if (!CATEGORIES.includes(cat as Category) || !validEvidenceCell(cell, f3) || ++cells > SLICE_CELL_LIMIT) return false
      }
    }
  }
  // Picks: format 3 live contributions only (a history replay has none).
  if (c.picks !== undefined && !(f3 && c.source !== 'history' && validPicks(c.picks))) return false
  // Estimate cells: format 3 (a history replay has request bands only); limit bands: live only.
  if (c.est !== undefined && !(f3 && validEst(c.est, c.source === 'history'))) return false
  if (c.lim !== undefined && !(f3 && c.source !== 'history' && validLimitBands(c.lim))) return false
  return true
}

const validSpread3 = (v: unknown) => Array.isArray(v) && v.length === 3 && v.every(validCount)

/** Estimate cells as sent: fixed keys, capped counts, n above 0, at most EST_CELL_LIMIT cells; history carries no accuracy. */
function validEst(e: unknown, history: boolean): boolean {
  if (!isObject(e)) return false
  const cells = Object.entries(e)
  if (cells.length > EST_CELL_LIMIT) return false
  for (const [key, cell] of cells) {
    if (!validEstKey(key) || !isObject(cell)) return false
    if (Object.keys(cell).some((k) => !['n', 'usd', 'req', 'r'].includes(k))) return false
    if (!validCount(cell.n) || (cell.n as number) <= 0) return false
    if (cell.usd !== undefined && (history || !validSpread3(cell.usd))) return false
    if (cell.req !== undefined && (history || !validSpread3(cell.req))) return false
    if (cell.r !== undefined && !validBands(cell.r, REQUEST_BANDS)) return false
  }
  return true
}

const validRateBand = (v: unknown) => Number.isInteger(v) && (v as number) >= RATE_BAND_LIMITS[0] && (v as number) <= RATE_BAND_LIMITS[1]

/** Limit bands as sent: a fixed plan label, weekly bands per known tier or `*`, a five-hour band; at least one band. */
function validLimitBands(l: unknown): boolean {
  if (!isObject(l) || !(PLAN_LABELS as readonly unknown[]).includes(l.plan)) return false
  if (Object.keys(l).some((k) => !['plan', 'w', 'f'].includes(k))) return false
  if (l.w !== undefined && !(isObject(l.w) && Object.entries(l.w).every(([k, v]) => ([...TIERS, '*'] as string[]).includes(k) && validRateBand(v)))) return false
  if (l.f !== undefined && !validRateBand(l.f)) return false
  return Object.keys((l.w as object | undefined) ?? {}).length > 0 || l.f !== undefined
}

/** Route picks as sent: fixed tools, known model keys and categories, counts above 0 up to CELL_CAP, at most PICK_CELL_LIMIT cells. */
function validPicks(p: unknown): boolean {
  if (!isObject(p)) return false
  let cells = 0
  for (const [tool, byKey] of Object.entries(p)) {
    if (!(PICK_TOOLS as readonly string[]).includes(tool) || !isObject(byKey)) return false
    for (const [key, byCat] of Object.entries(byKey)) {
      if (!knownKey(key) || !isObject(byCat)) return false
      for (const [cat, n] of Object.entries(byCat)) {
        if (!CATEGORIES.includes(cat as Category) || typeof n !== 'number' || !Number.isFinite(n) || n <= 0 || n > CELL_CAP || ++cells > PICK_CELL_LIMIT) return false
      }
    }
  }
  return true
}

/**
 * Drops provider cells for models this build does not know, keeping everything else. The plugin
 * and the service release separately: without this, one model added in a newer plugin (or retired
 * from the service) would reject the whole contribution, start-level counts included, and the
 * install would retry every session.
 */
export function withoutUnknownModels(x: unknown): unknown {
  const c = withKinds(x, CATEGORIES) as Contribution
  if (typeof c !== 'object' || c === null) return x
  let out: Contribution = c
  if (typeof c.providers === 'object' && c.providers !== null) out = { ...out, providers: Object.fromEntries(Object.entries(c.providers).filter(([key]) => knownKey(key))) }
  // Slices: also tools and codebase buckets a newer plugin knows and this service does not.
  if (typeof c.slices === 'object' && c.slices !== null)
    out = { ...out, slices: Object.fromEntries(Object.entries(c.slices).filter(([slice, byKey]) => validSliceKey(slice) && typeof byKey === 'object' && byKey !== null).map(([slice, byKey]) => [slice, Object.fromEntries(Object.entries(byKey).filter(([key]) => knownKey(key)))])) }
  // Estimate cells and limit bands: also groups, tiers and plans a newer plugin knows and this service does not.
  if (isObject(c.est)) out = { ...out, est: Object.fromEntries(Object.entries(c.est).filter(([key]) => validEstKey(key))) }
  if (isObject(c.lim)) {
    const lim = c.lim as LimitBands
    const w = isObject(lim.w) ? Object.fromEntries(Object.entries(lim.w).filter(([k]) => ([...TIERS, '*'] as string[]).includes(k))) : lim.w
    out = { ...out, lim: { ...lim, plan: (PLAN_LABELS as readonly unknown[]).includes(lim.plan) ? lim.plan : 'unknown', ...(w !== undefined ? { w } : {}) } }
  }
  // Picks: also tools a newer plugin knows and this service does not.
  if (isObject(c.picks))
    out = { ...out, picks: Object.fromEntries(Object.entries(c.picks).filter(([tool, byKey]) => (PICK_TOOLS as readonly string[]).includes(tool) && isObject(byKey)).map(([tool, byKey]) => [tool, Object.fromEntries(Object.entries(byKey!).filter(([key]) => knownKey(key)))])) }
  return out
}

/**
 * A contribution, community defaults or a team policy with only the kinds of work in `kinds`.
 * Every version refuses a whole file that names a kind it does not know, so what comes from a newer
 * version is cut to the kinds known here, and what goes to an older one to the kinds known there.
 */
export function withKinds(x: unknown, kinds: readonly Category[]): unknown {
  if (!isObject(x)) return x
  const known = (k: string) => (kinds as readonly string[]).includes(k)
  const byKind = (o: unknown) => (isObject(o) ? Object.fromEntries(Object.entries(o).filter(([k]) => known(k))) : o)
  const each = (o: unknown, f: (v: unknown) => unknown) => (isObject(o) ? Object.fromEntries(Object.entries(o).map(([k, v]) => [k, f(v)])) : o)
  // Estimate keys name the kind second ("opus|coding|small", or with a tool group first): drop those naming one unknown here.
  const keyed = (o: unknown) => (isObject(o) ? Object.fromEntries(Object.entries(o).filter(([k]) => !k.split('|').some((p) => (CATEGORIES as readonly string[]).includes(p) && !known(p)))) : o)
  const out: Record<string, unknown> = { ...x }
  if ('cats' in out) out.cats = byKind(out.cats)
  if ('providers' in out) out.providers = each(out.providers, byKind)
  if ('slices' in out) out.slices = each(out.slices, (s) => each(s, byKind))
  if ('picks' in out) out.picks = each(out.picks, (s) => each(s, byKind))
  for (const k of ['est', 'priors']) if (k in out) out[k] = keyed(out[k])
  for (const k of ['effortFloor', 'modelFor']) if (k in out) out[k] = byKind(out[k])
  if (Array.isArray(out.stretchUnsafe)) out.stretchUnsafe = out.stretchUnsafe.filter((k) => known(String(k)))
  if (isObject(out.features)) out.features = { ...out.features, ...('stretch' in out.features ? { stretch: byKind(out.features.stretch) } : {}), ...('why' in out.features ? { why: byKind(out.features.why) } : {}) }
  return out
}

export interface CommunityDefaults {
  schema: typeof COMMUNITY_SCHEMA
  generated: string
  installs: number
  cats: Partial<Record<Category, { shift: number; tasks: number; installs: number }>>
  /** Optional: pooled outcomes per provider model and effort, per category (core/providers.ts). */
  providers?: Pooled
  /** Optional: the same per tool and per tool and codebase type, only where every threshold holds (`publishable`). */
  slices?: PooledSlices
  /** Optional: kinds of work where stretch mode went wrong too often across installs; stretch skips them. */
  stretchUnsafe?: Category[]
  /** Optional, for the maintainer: how the newer features fare across installs (pooled sums). */
  insights?: Insights
  /**
   * Optional: starting guesses for how many requests a task takes, per who ran it, kind of work and
   * size (`opus|coding|medium`, `*|coding|medium` for all), from the request bands of at least 30
   * installs: the band middle at the 50th and 80th percentile. Used until a person has 3 tasks of that size.
   */
  priors?: Record<string, Prior>
  /** Optional: limit rates per stated plan and model (core/ledger.ts PooledRates), the median band of at least 30 installs. Used until a person's own rate is measured. */
  rates?: PooledRates
}

/** A pooled starting guess for a task's requests: [typical, high] and from how many installs. */
export type Prior = { typ: number; high: number; installs: number }

/** The pooled starting guess for this model tier, kind of work and size, else for all models; null when none has shipped. */
export function communityPrior(d: CommunityDefaults | null | undefined, tier: Tier, category: Category, size: Size): Prior | null {
  return d?.priors?.[`${tier}|${category}|${size}`] ?? d?.priors?.[`*|${category}|${size}`] ?? null
}

export interface Insights {
  /** Stretched tasks per kind of work: how many, how many went wrong, from how many installs. */
  stretch: Partial<Record<Category, { n: number; bad: number; installs: number }>>
  /** Commit reviews per reason: how many, how many found blocking issues. */
  review: Partial<Record<ReviewReason, { n: number; issues: number; installs: number }>>
  /** The person's verdict against the guess, summed. */
  feedback: Partial<Record<FeedbackKey, number>>
  /** Why people gave 👍 or 👎, per kind of work, summed. */
  why?: Partial<Record<Category, Partial<Record<FeedbackReason, number>>>>
  nudge: { shown: number; followed: number; installs: number }
  /** How the estimates did, per who ran the work, kind of work and size, summed over at least 30 installs: tasks below typical, between, above high (targets about 50%, 30%, 20%). */
  accuracy?: Record<string, { n: number; usd?: Spread3; req?: Spread3; installs: number }>
}

/** Whether a value is well-formed community defaults (as served by the community service). */
export function validDefaults(x: unknown): x is CommunityDefaults {
  const d = x as CommunityDefaults
  if (!d || d.schema !== COMMUNITY_SCHEMA || typeof d.generated !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(d.generated) || typeof d.cats !== 'object' || !d.cats) return false
  if (!Number.isFinite(d.installs) || d.installs < 0) return false
  for (const [k, v] of Object.entries(d.cats)) {
    if (!CATEGORIES.includes(k as Category) || !v) return false
    if (![-1, 0, 1, 2].includes(v.shift) || !Number.isFinite(v.tasks) || !Number.isFinite(v.installs)) return false
  }
  if (d.providers !== undefined) {
    if (typeof d.providers !== 'object' || d.providers === null) return false
    for (const [key, byCat] of Object.entries(d.providers)) {
      if (!knownKey(key) || typeof byCat !== 'object' || byCat === null) return false
      for (const [cat, v] of Object.entries(byCat)) {
        if (!CATEGORIES.includes(cat as Category) || !v) return false
        if (![v.n, v.bad, v.installs].every((x) => typeof x === 'number' && Number.isFinite(x) && x >= 0) || v.bad > v.n || !validSpread(v.tok, TOKEN_BANDS) || !validSpread(v.min, MINUTE_BANDS)) return false
      }
    }
  }
  if (d.slices !== undefined) {
    if (typeof d.slices !== 'object' || d.slices === null) return false
    for (const [slice, pooled] of Object.entries(d.slices)) {
      if (!validSliceKey(slice) || !validPooled(pooled)) return false
    }
  }
  if (d.stretchUnsafe !== undefined && !(Array.isArray(d.stretchUnsafe) && d.stretchUnsafe.every((k) => CATEGORIES.includes(k)))) return false
  if (d.insights !== undefined && (typeof d.insights !== 'object' || d.insights === null)) return false
  if (d.priors !== undefined) {
    if (!isObject(d.priors)) return false
    for (const [key, v] of Object.entries(d.priors)) {
      if (!validEstKey(key, true) || !isObject(v) || ![v.typ, v.high, v.installs].every((x) => typeof x === 'number' && Number.isFinite(x) && x > 0) || v.typ > v.high || v.high > 10_000) return false
    }
  }
  if (d.rates !== undefined) {
    if (!isObject(d.rates)) return false
    for (const [key, v] of Object.entries(d.rates)) {
      const [plan, tier, ...more] = key.split('|')
      if (more.length || !(PLANS as readonly string[]).includes(plan!) || !([...TIERS, '*'] as string[]).includes(tier!) || !isObject(v)) return false
      if (!(typeof v.w === 'number' && v.w > 0 && v.w <= 100) || (v.f !== undefined && !(typeof v.f === 'number' && v.f > 0 && v.f <= 100)) || !(typeof v.installs === 'number' && v.installs > 0)) return false
    }
  }
  return true
}

/** A pooled band spread, or none: known bands, from enough installs to have been published. */
function validSpread(x: unknown, bands: readonly string[]): boolean {
  if (x === undefined) return true
  const b = x as BandSpread
  return isObject(b) && [b.p25, b.median, b.p75].every((k) => bands.includes(k as string)) && typeof b.installs === 'number' && Number.isFinite(b.installs) && b.installs >= 0
}

function validPooled(p: unknown): p is Pooled {
  if (typeof p !== 'object' || p === null) return false
  for (const [key, byCat] of Object.entries(p)) {
    if (!knownKey(key) || typeof byCat !== 'object' || byCat === null) return false
    for (const [cat, v] of Object.entries(byCat as Record<string, { n: number; bad: number; installs: number; tok?: unknown; min?: unknown }>)) {
      if (!CATEGORIES.includes(cat as Category) || !v) return false
      if (![v.n, v.bad, v.installs].every((x) => typeof x === 'number' && Number.isFinite(x) && x >= 0) || v.bad > v.n || !validSpread(v.tok, TOKEN_BANDS) || !validSpread(v.min, MINUTE_BANDS)) return false
    }
  }
  return true
}

/**
 * Which children of one published cell may be published too, given each child's installs: only
 * children with at least `min` installs, and only so that the installs left out of the published
 * children (in no child, or in a withheld one) number none or at least `min`. Withholds the
 * smallest children until that holds. So subtracting the published children from their parent
 * never isolates fewer than `min` installs.
 */
export function publishable(parent: ReadonlySet<string>, children: ReadonlyMap<string, ReadonlySet<string>>, min: number): string[] {
  const kids = [...children.entries()].map(([k, set]) => ({ k, set: new Set([...set].filter((i) => parent.has(i))) }))
  let shown = kids.filter((x) => x.set.size >= min).sort((a, b) => a.set.size - b.set.size || a.k.localeCompare(b.k))
  for (;;) {
    const covered = new Set(shown.flatMap((x) => [...x.set]))
    const hidden = new Set(kids.filter((x) => !shown.includes(x)).flatMap((x) => [...x.set]))
    let left = 0
    for (const i of parent) if (!covered.has(i) || hidden.has(i)) left++
    if (left === 0 || left >= min || !shown.length) break
    shown = shown.slice(1)
  }
  return shown.map((x) => x.k).sort()
}

/**
 * The first release whose cheaper starts (a learned one, or stretch mode) really run cheaper. What
 * earlier installs send about the cheaper level comes from tasks at the usual one, so it is left out.
 */
const CHEAPER_SINCE = [0, 5, 11]
export function ranCheaper(version: string): boolean {
  const v = version.split('.').map(Number)
  for (let i = 0; i < CHEAPER_SINCE.length; i++) if ((v[i] ?? 0) !== CHEAPER_SINCE[i]) return (v[i] ?? 0) > CHEAPER_SINCE[i]!
  return true
}

/** Categories whose default start is already the safety floor: the community never lowers them. */
const FLOOR_CATEGORIES = NO_DOWNSHIFT

/**
 * What the free plugin ships (core/community-defaults.ts): the pooled defaults without the cells
 * cut by codebase type, which only ModelMancer Pro receives (through the approved defaults).
 */
export function shippedDefaults(d: CommunityDefaults): CommunityDefaults {
  if (!d.slices) return d
  const slices = Object.fromEntries(Object.entries(d.slices).filter(([k]) => !k.includes('|')))
  const { slices: _s, ...rest } = d
  return Object.keys(slices).length ? { ...rest, slices } : rest
}

/**
 * Pools contributions into defaults. Per category and shift: trim the top and bottom 10% of
 * installs' bad rates, then sum. A category's default moves only with enough installs and tasks:
 * up when the current start goes wrong often, down one level when it almost never does and the
 * level below is not known to be worse.
 */
export function aggregate(contribs: Contribution[], generated: string, opts = { minInstalls: 30, minTasks: 200, upRate: 0.3, downRate: 0.06 }): CommunityDefaults {
  const latest = new Map<string, Contribution>()
  // History contributions (one past week, sent once) never move the live defaults.
  for (const c of contribs.filter((x) => x.source !== 'history')) {
    const prev = latest.get(c.install)
    if (!prev || prev.week < c.week) latest.set(c.install, c)
  }
  const list = [...latest.values()]
  // Each row counts at most its own tasks as good or bad. Noise can push a count slightly past n,
  // so the server accepts that, but a row like n 0.1, bad 30 must not outweigh honest rows.
  const rowOf = (x: Cell | undefined): Cell | null => (x && x.n > 0 ? { n: x.n, good: Math.min(x.good, x.n), bad: Math.min(x.bad, x.n) } : null)
  const cats: CommunityDefaults['cats'] = {}
  for (const category of CATEGORIES) {
    const cell = (shift: number) => {
      const rows = list.filter((c) => shift >= 0 || ranCheaper(c.version)).map((c) => rowOf(c.cats[category]?.[String(shift)])).filter((x): x is Cell => !!x)
      rows.sort((a, b) => a.bad / a.n - b.bad / b.n)
      const trim = Math.floor(rows.length * 0.1)
      const kept = rows.slice(trim, rows.length - trim)
      const n = kept.reduce((s, r) => s + r.n, 0)
      const bad = kept.reduce((s, r) => s + r.bad, 0)
      return { installs: rows.length, n, rate: n > 0 ? bad / n : null }
    }
    const here = cell(0)
    if (here.installs < opts.minInstalls || here.n < opts.minTasks || here.rate === null) continue
    let shift = 0
    if (here.rate >= opts.upRate) {
      // The default start goes wrong too often: start one level higher.
      shift = 1
    } else if (here.rate <= opts.downRate && !FLOOR_CATEGORIES.includes(category)) {
      const down = cell(-1)
      if (down.rate === null || down.n < opts.minTasks / 2 || down.rate <= opts.upRate / 2) shift = -1
    }
    cats[category] = { shift, tasks: Math.round(here.n), installs: here.installs }
  }
  // Provider cells: the same trimming, and only cells enough installs contributed to. These are
  // evidence counts, not a decision: core/providers.ts weighs them against each model's prior.
  const providers: Pooled = {}
  const keys = new Set(list.flatMap((c) => Object.keys(c.providers ?? {})))
  for (const key of [...keys].sort()) {
    if (!knownKey(key)) continue
    for (const category of CATEGORIES) {
      const rows = list.map((c) => rowOf(c.providers?.[key]?.[category])).filter((x): x is Cell => !!x)
      if (rows.length < opts.minInstalls) continue
      rows.sort((a, b) => a.bad / a.n - b.bad / b.n)
      const trim = Math.floor(rows.length * 0.1)
      const kept = rows.slice(trim, rows.length - trim)
      const n = kept.reduce((s, r) => s + r.n, 0)
      const bad = Math.min(n, kept.reduce((s, r) => s + r.bad, 0))
      const cell = { n: Math.round(n * 10) / 10, bad: Math.round(bad * 10) / 10, installs: rows.length }
      // Typical size, only where 30+ installs sent bands.
      const tok = bandSpread(list.map((c) => c.providers?.[key]?.[category]?.tok), TOKEN_BANDS, opts.minInstalls)
      const min = bandSpread(list.map((c) => c.providers?.[key]?.[category]?.min), MINUTE_BANDS, opts.minInstalls)
      ;(providers[key] ??= {})[category] = { ...cell, ...(tok ? { tok } : {}), ...(min ? { min } : {}) }
    }
  }
  const out: CommunityDefaults = { schema: COMMUNITY_SCHEMA, generated, installs: list.length, cats }
  if (Object.keys(providers).length) out.providers = providers
  // Slices: the provider cells per tool, then per tool and codebase type, each under a published
  // parent and with the same trimming; `publishable` keeps differences between cells safe.
  const slices: PooledSlices = {}
  const pool = (rows: Cell[]) => {
    rows.sort((a, b) => a.bad / a.n - b.bad / b.n)
    const trim = Math.floor(rows.length * 0.1)
    const kept = rows.slice(trim, rows.length - trim)
    const n = kept.reduce((s, r) => s + r.n, 0)
    const bad = Math.min(n, kept.reduce((s, r) => s + r.bad, 0))
    return { n: Math.round(n * 10) / 10, bad: Math.round(bad * 10) / 10, installs: rows.length }
  }
  const sliceKeys = [...new Set(list.flatMap((c) => Object.keys(c.slices ?? {})))].filter(validSliceKey).sort()
  const installsOf = (get: (c: Contribution) => Cell | undefined) => new Set(list.filter((c) => rowOf(get(c))).map((c) => c.install))
  for (const key of Object.keys(providers)) {
    for (const category of CATEGORIES) {
      if (!providers[key]?.[category]) continue
      const parent = installsOf((c) => c.providers?.[key]?.[category])
      const tools = new Map(sliceKeys.filter((k) => !k.includes('|')).map((t) => [t, installsOf((c) => c.slices?.[t]?.[key]?.[category])]))
      for (const tool of publishable(parent, tools, opts.minInstalls)) {
        ;((slices[tool] ??= {})[key] ??= {})[category] = pool(list.map((c) => rowOf(c.slices?.[tool]?.[key]?.[category])).filter((x): x is Cell => !!x))
        const bases = new Map(sliceKeys.filter((k) => k.startsWith(`${tool}|`)).map((k) => [k, installsOf((c) => c.slices?.[k]?.[key]?.[category])]))
        for (const sub of publishable(tools.get(tool)!, bases, opts.minInstalls)) ((slices[sub] ??= {})[key] ??= {})[category] = pool(list.map((c) => rowOf(c.slices?.[sub]?.[key]?.[category])).filter((x): x is Cell => !!x))
      }
    }
  }
  if (Object.keys(slices).length) out.slices = slices
  // Stretch: a kind of work is skipped once stretched tasks there go wrong too often, with the same
  // trimming and at least as many installs as any default (half the tasks: stretch is rarer).
  const stretchUnsafe: Category[] = []
  const insights: Insights = { stretch: {}, review: {}, feedback: {}, nudge: { shown: 0, followed: 0, installs: 0 } }
  for (const category of CATEGORIES) {
    const rows = list.filter((c) => ranCheaper(c.version)).map((c) => rowOf(c.features?.stretch?.[category])).filter((x): x is Cell => !!x)
    if (!rows.length) continue
    rows.sort((a, b) => a.bad / a.n - b.bad / b.n)
    const trim = Math.floor(rows.length * 0.1)
    const kept = rows.slice(trim, rows.length - trim)
    const n = kept.reduce((s, r) => s + r.n, 0)
    const bad = Math.min(n, kept.reduce((s, r) => s + r.bad, 0))
    insights.stretch[category] = { n: Math.round(n), bad: Math.round(bad), installs: rows.length }
    if (rows.length >= opts.minInstalls && n >= opts.minTasks / 2 && bad / n >= STRETCH_UNSAFE_RATE) stretchUnsafe.push(category)
  }
  for (const reason of REVIEW_REASONS) {
    const rows = list.map((c) => c.features?.review?.[reason]).filter((r): r is { n: number; issues: number } => !!r && r.n > 0)
    if (rows.length) insights.review[reason] = { n: Math.round(rows.reduce((s, r) => s + r.n, 0)), issues: Math.round(rows.reduce((s, r) => s + Math.min(r.issues, r.n), 0)), installs: rows.length }
  }
  for (const k of FEEDBACK_KEYS) {
    const sum = list.reduce((s, c) => s + (c.features?.feedback?.[k] ?? 0), 0)
    if (sum > 0) insights.feedback[k] = Math.round(sum)
  }
  for (const c of list) {
    for (const [cat, reasons] of Object.entries(c.features?.why ?? {})) {
      for (const [r, v] of Object.entries(reasons ?? {})) {
        const w = ((insights.why ??= {})[cat as Category] ??= {})
        w[r as FeedbackReason] = (w[r as FeedbackReason] ?? 0) + (v as number)
      }
    }
  }
  for (const cats of Object.values(insights.why ?? {})) for (const r of Object.keys(cats!)) cats![r as FeedbackReason] = Math.round(cats![r as FeedbackReason]!)
  for (const c of list) {
    const nd = c.features?.nudge
    if (!nd || !nd.shown) continue
    insights.nudge = { shown: insights.nudge.shown + nd.shown, followed: insights.nudge.followed + Math.min(nd.followed, nd.shown), installs: insights.nudge.installs + 1 }
  }
  insights.nudge = { ...insights.nudge, shown: Math.round(insights.nudge.shown), followed: Math.round(insights.nudge.followed) }
  // Estimates: request bands become starting guesses, and accuracy is summed for the maintainer,
  // both only where enough installs sent them. Per who ran the work, and for all (`*`).
  const priors: Record<string, Prior> = {}
  const accuracy: NonNullable<Insights['accuracy']> = {}
  const estRows = new Map<string, { r: Partial<Record<RequestBand, number>>[]; usd: Spread3[]; req: Spread3[]; n: number }>()
  for (const c of list) {
    const all = new Map<string, Partial<Record<RequestBand, number>>>()
    for (const [key, cell] of Object.entries(c.est ?? {})) {
      if (!validEstKey(key)) continue
      const x = estRows.get(key) ?? { r: [], usd: [], req: [], n: 0 }
      estRows.set(key, x)
      x.n += cell.n
      if (cell.r) x.r.push(cell.r)
      if (cell.usd) x.usd.push(cell.usd)
      if (cell.req) x.req.push(cell.req)
      if (cell.r) {
        const star = `*|${key.slice(key.indexOf('|') + 1)}`
        const sum = all.get(star) ?? {}
        for (const b of REQUEST_BANDS) if (cell.r[b]) sum[b] = (sum[b] ?? 0) + cell.r[b]!
        all.set(star, sum)
      }
    }
    for (const [star, r] of all) {
      const x = estRows.get(star) ?? { r: [], usd: [], req: [], n: 0 }
      estRows.set(star, x)
      x.r.push(r)
    }
  }
  const sum3 = (xs: Spread3[]): Spread3 => [0, 1, 2].map((i) => Math.round(xs.reduce((s, x) => s + Math.max(0, x[i]!), 0) * 10) / 10) as Spread3
  for (const [key, x] of [...estRows].sort((a, b) => a[0].localeCompare(b[0]))) {
    const spread = bandSpread(x.r, REQUEST_BANDS, opts.minInstalls, [0.5, 0.8])
    if (spread) priors[key] = { typ: REQUEST_BAND_VALUE[spread[0]!], high: REQUEST_BAND_VALUE[spread[1]!], installs: spread.installs }
    if (!key.startsWith('*|') && (x.usd.length >= opts.minInstalls || x.req.length >= opts.minInstalls)) {
      const a: NonNullable<Insights['accuracy']>[string] = { n: Math.round(x.n), installs: Math.max(x.usd.length, x.req.length) }
      if (x.usd.length >= opts.minInstalls) a.usd = sum3(x.usd)
      if (x.req.length >= opts.minInstalls) a.req = sum3(x.req)
      accuracy[key] = a
    }
  }
  if (Object.keys(priors).length) out.priors = priors
  if (Object.keys(accuracy).length) insights.accuracy = accuracy
  // Limit rates: per stated plan and model, the median band of the installs that measured one
  // (`unknown` and pay-per-use plans never become a starting rate).
  const rates: PooledRates = {}
  for (const plan of PLANS) {
    if (plan === 'api') continue
    const on = list.filter((c) => c.lim?.plan === plan)
    for (const tier of ['*', ...TIERS] as const) {
      const bands = on.map((c) => c.lim?.w?.[tier]).filter((k): k is number => typeof k === 'number')
      if (bands.length < opts.minInstalls) continue
      const entry: PooledRates[string] = { w: round4(bandRate(median(bands))), installs: bands.length }
      if (tier === '*') {
        const five = on.map((c) => c.lim?.f).filter((k): k is number => typeof k === 'number')
        if (five.length >= opts.minInstalls) entry.f = round4(bandRate(median(five)))
      }
      rates[`${plan}|${tier}`] = entry
    }
  }
  if (Object.keys(rates).length) out.rates = rates
  if (stretchUnsafe.length) out.stretchUnsafe = stretchUnsafe
  if (Object.keys(insights.stretch).length || Object.keys(insights.review).length || Object.keys(insights.feedback).length || insights.nudge.shown || insights.why || insights.accuracy) out.insights = insights
  return out
}

/**
 * The 25th, 50th and 75th percentile band of task size over the installs that sent bands for a cell,
 * from the summed band counts; null with fewer than `minInstalls` such installs.
 */
function bandSpread<K extends string>(rows: (Partial<Record<K, number>> | undefined)[], order: readonly K[], minInstalls: number): BandSpread | null
function bandSpread<K extends string>(rows: (Partial<Record<K, number>> | undefined)[], order: readonly K[], minInstalls: number, qs: readonly number[]): (K[] & { installs: number }) | null
function bandSpread<K extends string>(rows: (Partial<Record<K, number>> | undefined)[], order: readonly K[], minInstalls: number, qs?: readonly number[]): BandSpread | (K[] & { installs: number }) | null {
  const have = rows.filter((r): r is Partial<Record<K, number>> => !!r && order.some((k) => (r[k] ?? 0) > 0))
  if (have.length < minInstalls) return null
  const sums = order.map((k) => have.reduce((s, r) => s + (r[k] ?? 0), 0))
  const total = sums.reduce((a, b) => a + b, 0)
  if (total <= 0) return null
  const at = (q: number) => {
    let acc = 0
    for (let i = 0; i < order.length; i++) {
      acc += sums[i]!
      if (acc >= q * total) return order[i]!
    }
    return order[order.length - 1]!
  }
  if (qs) return Object.assign(qs.map(at), { installs: have.length })
  return { p25: at(0.25), median: at(0.5), p75: at(0.75), installs: have.length }
}

/** The median of a list of band numbers (the lower middle for an even count, so a band, not between two). */
const median = (xs: readonly number[]) => [...xs].sort((a, b) => a - b)[Math.floor((xs.length - 1) / 2)]!
const round4 = (x: number) => Math.round(x * 10_000) / 10_000

/** Stretched tasks of a kind going wrong this often (pooled) make stretch skip that kind. */
export const STRETCH_UNSAFE_RATE = 0.2

/** One category whose pooled default differs from the shipped one; `stretchUnsafe` marks a change to stretch mode there. */
export type DefaultChange = { category: Category; from: number; to: number; tasks: number; installs: number; stretchUnsafe?: boolean }

/**
 * What a release would change: categories where the pooled defaults (already past aggregate's
 * minimum installs and tasks) set a different shift than the shipped defaults. A category missing
 * from the shipped defaults starts at 0, as in startShift. A category that dropped below the
 * thresholds is not a change: too little evidence is no reason to move a default.
 */
export function defaultChanges(proposed: CommunityDefaults, shipped: CommunityDefaults | null): DefaultChange[] {
  const out: DefaultChange[] = []
  for (const category of CATEGORIES) {
    const p = proposed.cats[category]
    if (!p) continue
    const from = shipped?.cats[category]?.shift ?? 0
    if (p.shift !== from) out.push({ category, from, to: p.shift, tasks: p.tasks, installs: p.installs })
  }
  // Stretch mode: kinds of work it newly skips, or may use again.
  const was = new Set(shipped?.stretchUnsafe ?? [])
  const now = new Set(proposed.stretchUnsafe ?? [])
  for (const category of CATEGORIES) {
    if (was.has(category) === now.has(category)) continue
    const s = proposed.insights?.stretch[category]
    const shift = proposed.cats[category]?.shift ?? shipped?.cats[category]?.shift ?? 0
    out.push({ category, from: shift, to: shift, tasks: s?.n ?? 0, installs: s?.installs ?? 0, stretchUnsafe: now.has(category) })
  }
  return out
}

/**
 * The starting shift for a task: local learning wins once it has enough evidence for this repo
 * and category; before that, the community default (if any) is the starting point.
 */
export function startShift(localShift: number | null, localTasks: number, community: CommunityDefaults | null, category: Category): number {
  if (localShift !== null && localTasks >= 8) return localShift
  const c = community?.cats[category]
  if (!c) return localShift ?? 0
  const s = Math.max(-1, Math.min(1, c.shift))
  return FLOOR_CATEGORIES.includes(category) ? Math.max(0, s) : s
}

/** The contribution with exactly the known fields, in a fixed order: what the server stores. */
export function canonical(c: Contribution): Contribution {
  /** A cell with exactly the known fields, in a fixed order. */
  const cellOf = (cell: Cell): Cell => {
    const o: Cell = { n: cell.n, good: cell.good, bad: cell.bad }
    if (cell.tok) {
      const tok: Partial<Record<TokenBand, number>> = {}
      for (const k of TOKEN_BANDS) if (cell.tok[k] !== undefined) tok[k] = cell.tok[k]
      if (Object.keys(tok).length) o.tok = tok
    }
    if (cell.min) {
      const min: Partial<Record<MinuteBand, number>> = {}
      for (const k of MINUTE_BANDS) if (cell.min[k] !== undefined) min[k] = cell.min[k]
      if (Object.keys(min).length) o.min = min
    }
    if (cell.chk) o.chk = { pass: cell.chk.pass, fail: cell.chk.fail }
    if (cell.com !== undefined) o.com = cell.com
    if (cell.undo !== undefined) o.undo = cell.undo
    if (cell.exp !== undefined) o.exp = cell.exp
    if (cell.wk) o.wk = { n: cell.wk.n, good: cell.wk.good, bad: cell.wk.bad }
    return o
  }
  const cats: Contribution['cats'] = {}
  for (const category of CATEGORIES) {
    const byShift = c.cats[category]
    if (!byShift) continue
    const out: Record<string, Cell> = {}
    for (const shift of SHIFTS) {
      const cell = byShift[String(shift)]
      if (cell) out[String(shift)] = cellOf(cell)
    }
    cats[category] = out
  }
  const out: Contribution = { schema: COMMUNITY_SCHEMA, install: c.install, week: c.week, version: c.version, data: c.data, cats }
  if (c.format !== undefined) out.format = c.format
  if ((c.format ?? 1) >= 3) {
    if (c.consent !== undefined) out.consent = c.consent
    if (c.source === 'history') out.source = 'history'
  }
  if (c.features) {
    const f = c.features
    const cells: FeatureCells = {}
    for (const category of CATEGORIES) {
      const cell = f.stretch?.[category]
      if (cell) (cells.stretch ??= {})[category] = { n: cell.n, good: cell.good, bad: cell.bad }
    }
    for (const r of REVIEW_REASONS) {
      const v = f.review?.[r]
      if (v) (cells.review ??= {})[r] = { n: v.n, issues: v.issues }
    }
    for (const k of FEEDBACK_KEYS) {
      const v = f.feedback?.[k]
      if (v !== undefined) (cells.feedback ??= {})[k] = v
    }
    if (f.nudge) cells.nudge = { shown: f.nudge.shown, followed: f.nudge.followed }
    for (const category of CATEGORIES) {
      const reasons = f.why?.[category]
      if (!reasons) continue
      for (const r of FEEDBACK_REASONS) if (reasons[r] !== undefined) ((cells.why ??= {})[category] ??= {})[r] = reasons[r]!
    }
    if (Object.keys(cells).length) out.features = cells
  }
  if (c.providers) {
    const providers: NonNullable<Contribution['providers']> = {}
    for (const key of Object.keys(c.providers).sort()) {
      if (!knownKey(key)) continue
      for (const category of CATEGORIES) {
        const cell = c.providers[key]?.[category]
        if (cell) (providers[key] ??= {})[category] = cellOf(cell)
      }
    }
    if (Object.keys(providers).length) out.providers = providers
  }
  if (c.slices) {
    const slices: NonNullable<Contribution['slices']> = {}
    for (const slice of Object.keys(c.slices).sort()) {
      if (!validSliceKey(slice)) continue
      for (const key of Object.keys(c.slices[slice]!).sort()) {
        if (!knownKey(key)) continue
        for (const category of CATEGORIES) {
          const cell = c.slices[slice]![key]?.[category]
          if (cell) ((slices[slice] ??= {})[key] ??= {})[category] = cellOf(cell)
        }
      }
    }
    if (Object.keys(slices).length) out.slices = slices
  }
  if (c.picks && (c.format ?? 1) >= 3) {
    const picks: PickCells = {}
    for (const tool of PICK_TOOLS) {
      const byKey = c.picks[tool]
      if (!byKey) continue
      for (const key of Object.keys(byKey).sort()) {
        if (!knownKey(key)) continue
        for (const category of CATEGORIES) {
          const n = byKey[key]?.[category]
          if (n !== undefined) ((picks[tool] ??= {})[key] ??= {})[category] = n
        }
      }
    }
    if (Object.keys(picks).length) out.picks = picks
  }
  if (c.est && (c.format ?? 1) >= 3) {
    const est: Record<string, EstCell> = {}
    for (const key of Object.keys(c.est).sort()) {
      const x = c.est[key]!
      if (!validEstKey(key)) continue
      const cell: EstCell = { n: x.n }
      if (x.usd) cell.usd = [x.usd[0], x.usd[1], x.usd[2]]
      if (x.req) cell.req = [x.req[0], x.req[1], x.req[2]]
      if (x.r) {
        const r: Partial<Record<RequestBand, number>> = {}
        for (const k of REQUEST_BANDS) if (x.r[k] !== undefined) r[k] = x.r[k]
        if (Object.keys(r).length) cell.r = r
      }
      est[key] = cell
    }
    if (Object.keys(est).length) out.est = est
  }
  if (c.lim && (c.format ?? 1) >= 3 && c.source !== 'history') {
    const lim: LimitBands = { plan: c.lim.plan }
    const w: Partial<Record<Tier | '*', number>> = {}
    for (const k of [...TIERS, '*'] as const) if (c.lim.w?.[k] !== undefined) w[k] = c.lim.w[k]
    if (Object.keys(w).length) lim.w = w
    if (c.lim.f !== undefined) lim.f = c.lim.f
    out.lim = lim
  }
  return out
}

/** What /mancer share preview shows: the exact JSON that would be sent. */
export function previewText(c: Contribution): string {
  return [
    'This is exactly what ModelMancer would send this week (numbers have noise added on this device):',
    '```json',
    JSON.stringify(c, null, 2),
    '```',
    'Per cell: n, good and bad are tasks that went well or badly. tok and min are tasks per size band (tokens: t0 under 10k, t1 10k–50k, t2 50k–200k, t3 200k–1M, t4 over 1M; minutes: m0 under 2, m1 2–10, m2 10–30, m3 30–90, m4 over 90). chk is tasks whose checks passed or failed at the end, com tasks that ended in a commit, undo commits undone within 7 days (checked from your local git history, only a count is sent), exp tasks where the explore setting swapped the pick, wk the tasks that ended in the last 7 days (n, good, bad). consent is the version of the sharing text you agreed to. picks (from modelmancer route) counts how often it picked each model and effort, per coding tool and kind of work, in the last 7 days; whether those tasks went well is not known, and picks never change the community defaults. est is per model (or provider), kind of work and size, for real tasks of the last 7 days: usd and req count tasks whose cost and requests came in below the typical figure shown, between typical and high, and above high; r counts tasks per request band (r0 under 4, r1 4-7, r2 8-15, r3 16-31, r4 32-63, r5 64-127, r6 128 or more). lim is how much of your limit a dollar of work uses, as measured on this computer, sent only as a band (25% steps, moved by noise): w weekly per model and for all models (*), f the five-hour window; plan is the plan you stated with /mancer plan (unknown if none).',
  ].join('\n')
}

/** ISO 8601 week, e.g. 2026-W50 (UTC). */
export function isoWeek(t: number): string {
  const d = new Date(t)
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7) + 3)
  const jan4 = new Date(Date.UTC(d.getUTCFullYear(), 0, 4))
  const week = 1 + Math.round(((d.getTime() - jan4.getTime()) / 86400_000 - 3 + ((jan4.getUTCDay() + 6) % 7)) / 7)
  return `${d.getUTCFullYear()}-W${String(week).padStart(2, '0')}`
}
