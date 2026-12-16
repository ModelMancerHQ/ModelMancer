// Pooling on the community service (community-server/), never in the plugin: contributions into
// defaults (`aggregate`), which cells may be published (`publishable`), what the free plugin ships
// (`shippedDefaults`) and what a release would change (`defaultChanges`). The format is in
// core/community-validate.ts.

import { validSliceKey } from './codebase'
import { type Cell, COMMUNITY_SCHEMA, type CommunityDefaults, type Contribution, FEEDBACK_KEYS, type Insights, median, MINUTE_BANDS, type Prior, REQUEST_BAND_VALUE, REQUEST_BANDS, type RequestBand, REVIEW_REASONS, type Spread3, TOKEN_BANDS, validEstKey } from './community-validate'
import { type FeedbackReason, NO_DOWNSHIFT } from './learn'
import { bandRate, type PooledRates } from './ledger'
import { CATEGORIES, type Category, TIERS } from './models'
import { PLANS } from './plan'
import { type BandSpread, knownKey, type Pooled, type PooledSlices } from './providers'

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
export const FLOOR_CATEGORIES = NO_DOWNSHIFT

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
