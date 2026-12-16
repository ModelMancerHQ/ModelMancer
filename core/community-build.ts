// What a sharing install builds from its own tasks for the weekly contribution (core/community.ts says
// what is shared and why): the raw counts (tally*), the cells added to a contribution, capped and with
// noise added on the device (with*), and the feature counts the plugin keeps as it runs. The format
// and its limits are in core/community-validate.ts.

import { validSliceKey } from './codebase'
import { type Cell, CELL_CAP, COMMUNITY_SCHEMA, type Contribution, CONTRIBUTION_FORMAT, EST_CELL_LIMIT, type EstCell, type EstGroup, estKey, type FeatureCells, type FeatureCounts, type FeedbackKey, type LimitBands, MINUTE_BANDS, minuteBand, type MinuteBand, PICK_CELL_LIMIT, PICK_TOOLS, type PickCells, type PickTool, PROVIDER_CELL_LIMIT, REQUEST_BANDS, type RequestBand, requestBand, type ReviewReason, SHIFTS, SLICE_CELL_LIMIT, type Spread3, type TaskEvidence, TOKEN_BANDS, type TokenBand, tokenBand, withinBudget } from './community-validate'
import { isShortTurn, taskCost } from './estimate'
import { emptyLearned, type FeedbackReason, type Learned } from './learn'
import { RATE_BAND_LIMITS, rateBand, type Rates } from './ledger'
import { CATEGORIES, type Category, type Effort, EFFORTS, type Tier, tierOf, TIERS } from './models'
import { PLAN_LABELS, type PlanLabel } from './plan'
import { emptyOutcomes, knownKey, type OutcomeKind, outcomesFromReceipts, PROVIDER_IDS, type ProviderId, providerModel, type ProviderOutcomes, receiptTarget, sliceKeysFor, validOutcomes } from './providers'
import type { Receipt } from './session'

/** Laplace noise scale added to every count on the device. */
export const NOISE_SCALE = 2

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
