// The community contribution's format and the checks on what comes in (core/community.ts says what is
// shared and why): the fields, limits and bands a contribution may carry; `validContribution`,
// `withoutUnknownModels` and `canonical`, which the community service applies to each one it receives;
// `withinBudget`, the size a service accepts; and the shape of the pooled defaults a release or an
// add-on hands over (`validDefaults`, `withKinds`).

import { validSliceKey } from './codebase'
import { FEEDBACK_REASONS, type FeedbackReason } from './learn'
import { type PooledRates, RATE_BAND_LIMITS } from './ledger'
import { CATEGORIES, type Category, type Tier, TIERS } from './models'
import { PLAN_LABELS, type PlanLabel, PLANS } from './plan'
import { type BandSpread, knownKey, type Pooled, type PooledSlices, PROVIDER_IDS, type ProviderId } from './providers'
import { type Size, SIZES } from './scope'

export const COMMUNITY_SCHEMA = 1

/** Cells are capped so no single install can dominate. */
export const CELL_CAP = 30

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
export const EST_GROUPS = [...TIERS, ...PROVIDER_IDS.filter((p) => p !== 'anthropic')] as const;

export type EstGroup = Tier | Exclude<ProviderId, 'anthropic'>;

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

/** The same cell without its format 3 evidence, except the weekly counts `wk` (research reads those). */
const plain = (cell: Cell): Cell => (cell.wk ? { n: cell.n, good: cell.good, bad: cell.bad, wk: cell.wk } : { n: cell.n, good: cell.good, bad: cell.bad })

/**
 * The contribution within BODY_BUDGET bytes: slice cells are dropped, smallest first, until it
 * fits; then route pick cells, smallest first; then estimate cells, smallest first; then the size and quality evidence of provider cells, smallest first (the rest is bounded
 * by its own limits); the weekly counts `wk` always stay with their cell. Without slices left, the slice mark goes; the format stays 3 while the
 * consent version is on it.
 */
export function withinBudget(c: Contribution): Contribution {
  return wire(trimmed(c))
}

/**
 * A contribution as it is shown and sent: its named fields in one fixed order (the plugin's request
 * names the same fields in the same order), so the preview is the sent text byte for byte.
 */
export function wire(c: Contribution): Contribution {
  return JSON.parse(JSON.stringify({ schema: c.schema, install: c.install, week: c.week, version: c.version, data: c.data, format: c.format, consent: c.consent, source: c.source, cats: c.cats, providers: c.providers, slices: c.slices, features: c.features, picks: c.picks, est: c.est, lim: c.lim }))
}

function trimmed(c: Contribution): Contribution {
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

/** The median of a list of band numbers (the lower middle for an even count, so a band, not between two). */
export const median = (xs: readonly number[]) => [...xs].sort((a, b) => a - b)[Math.floor((xs.length - 1) / 2)]!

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
