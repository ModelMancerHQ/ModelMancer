// Weekly totals: the pooled numbers of each ISO week, kept for research (DATA-3), and the owner's
// counts of how much data comes in (`/v1/stats`, DATA-9).
//
// Raw contributions are deleted after 26 weeks (proposal.ts `pooled`). Before that, each scheduled
// run pools every week that still has raw contributions into one row of `weekly_totals`, which is
// never deleted: only sums per cell (tool, codebase bucket, model, kind of work, live or history),
// only for cells at least 10 installs contributed to, marked `pub` from 30 installs. No install
// ids, no single contribution. Only the owner reads them (`GET /v1/weekly`).
//
// What `n`, `good` and `bad` mean here: the cell's true weekly counts, from each contribution cell's
// `wk` (tasks that ended in the same 7 days as the size and quality evidence), never the cell's own
// `n`, `good`, `bad` (decayed cumulative counts for the live defaults). Only format 3 contributions
// with `wk` feed the totals; contributions of formats 1 and 2, and format 3 cells without `wk`, are
// left out (they stay in the live pool for the defaults). History contributions carry `wk` the same way.
//
// Route picks (format 3 `picks`: how often `modelmancer route` picked each model and effort, per tool
// and kind of work) are pooled the same way into `picks`: summed per tool, model and category over the
// installs that sent them, kept from 10 installs, marked `pub` from 30. They carry no outcome, so they
// never feed the community defaults (proposal.ts and core/community.ts `aggregate` never read them).
//
// Estimate cells (format 3 `est`: how the estimates did and how many requests tasks took, per model
// or provider, kind of work and size) are summed per cell and source into `est`; limit bands (format 3
// `lim`, live only: the measured limit rate as a band, with the stated plan) are counted per plan,
// window and model into `lim`, as how many installs fell in each band. Same consent rule, kept from
// 10 installs, marked `pub` from 30.

import { type Cell, type Contribution, TOKEN_BANDS, MINUTE_BANDS, isoWeek, REQUEST_BANDS, type Spread3, validContribution } from '../core/community'
import type { DB } from './proposal'
import { POOL_LIMIT } from './proposal'

const WEEK = 7 * 86400_000
/** A cell is kept in the totals from this many installs... */
export const KEEP_INSTALLS = 10
/** ...and may be published from this many. */
export const PUBLISH_INSTALLS = 30

export type WeeklyCell = {
  tool: string | null
  bucket: string | null
  model: string
  category: string
  source: 'live' | 'history'
  installs: number
  pub: boolean
  /** Weekly counts (summed `wk` of the contributions), not the live cells' cumulative counts. */
  n: number
  good: number
  bad: number
  tok?: Record<string, number>
  min?: Record<string, number>
  chk?: { pass: number; fail: number }
  com?: number
  undo?: number
  exp?: number
}
/** Pooled route picks: how often `modelmancer route` picked a model and effort, per tool and kind of work, that week. */
export type WeeklyPick = { tool: string; model: string; category: string; installs: number; pub: boolean; n: number }
/** Pooled estimate cells: summed counts per who ran the work, kind of work and size (`opus|coding|medium`). */
export type WeeklyEst = { key: string; source: 'live' | 'history'; installs: number; pub: boolean; n: number; usd?: Spread3; req?: Spread3; r?: Record<string, number> }
/** Pooled limit bands: per stated plan, window (`w` weekly, `f` five-hour) and model (`*` all), how many installs fell in each band. */
export type WeeklyLimit = { plan: string; window: 'w' | 'f'; tier: string; installs: number; pub: boolean; bands: Record<string, number> }
/** `picks`, `est` and `lim` are optional: weeks pooled before they existed have none. */
export type WeeklyTotals = { schema: 1; week: string; installs: number; cells: WeeklyCell[]; picks?: WeeklyPick[]; est?: WeeklyEst[]; lim?: WeeklyLimit[] }

type Row = { c: Contribution; source: 'live' | 'history' }

const round1 = (x: number) => Math.round(x * 10) / 10

/** Where a cell's counts accumulate: its labels and sums. */
type Acc = { cell: Omit<WeeklyCell, 'installs' | 'pub'>; installs: Set<string> }

/**
 * The first consent version whose wording names research, reports, datasets and paid insights
 * (core/community.ts CONSENT_TEXT). Contributions shared under an earlier yes keep their original
 * purpose: they feed the live defaults, never the research archive. Fixed at 2 on purpose: a later
 * wording change does not take earlier research consent away.
 */
export const RESEARCH_CONSENT = 2

/**
 * The totals of one week from its raw contributions: provider cells and slice cells summed over the
 * installs that sent them (from their weekly counts `wk`), cells under KEEP_INSTALLS left out. (Start-level cells are not part of
 * the archive: they decide the community defaults, not which model fits which work.)
 */
export function weeklyTotals(week: string, rows: readonly Row[]): WeeklyTotals {
  const cells = new Map<string, Acc>()
  const live = new Set<string>()
  const add = (r: Row, tool: string | null, bucket: string | null, model: string, category: string, x: Cell) => {
    // Older formats and cells without weekly counts are left out: their n, good and bad are not weekly.
    if (!x.wk) return
    if (r.source === 'live') live.add(r.c.install)
    const id = JSON.stringify([r.source, tool, bucket, model, category])
    let a = cells.get(id)
    if (!a) cells.set(id, (a = { cell: { tool, bucket, model, category, source: r.source, n: 0, good: 0, bad: 0 }, installs: new Set() }))
    a.installs.add(r.c.install)
    const t = a.cell
    t.n += x.wk!.n
    t.good += x.wk!.good
    t.bad += x.wk!.bad
    for (const [k, list] of [['tok', TOKEN_BANDS], ['min', MINUTE_BANDS]] as const) {
      const from = x[k] as Record<string, number> | undefined
      if (!from) continue
      const to = (t[k] ??= {})
      for (const b of list) if (from[b]) to[b] = (to[b] ?? 0) + from[b]
    }
    if (x.chk) t.chk = { pass: (t.chk?.pass ?? 0) + x.chk.pass, fail: (t.chk?.fail ?? 0) + x.chk.fail }
    for (const k of ['com', 'undo', 'exp'] as const) if (x[k] !== undefined) t[k] = (t[k] ?? 0) + x[k]!
  }
  for (const r of rows) {
    // Only data shared under a consent that names research goes into the research archive.
    if ((r.c.format ?? 1) < 3 || (r.c.consent ?? 1) < RESEARCH_CONSENT) continue
    for (const [model, byCat] of Object.entries(r.c.providers ?? {})) for (const [cat, x] of Object.entries(byCat)) add(r, null, null, model, cat, x!)
    for (const [slice, byKey] of Object.entries(r.c.slices ?? {})) {
      const [tool, bucket] = slice.split('|')
      for (const [model, byCat] of Object.entries(byKey)) for (const [cat, x] of Object.entries(byCat)) add(r, tool ?? null, bucket ?? null, model, cat, x!)
    }
  }
  // Route picks: live contributions only (history replays carry none), under the same consent rule.
  const picks = new Map<string, { pick: Omit<WeeklyPick, 'installs' | 'pub'>; installs: Set<string> }>()
  for (const r of rows) {
    if (r.source !== 'live' || (r.c.format ?? 1) < 3 || (r.c.consent ?? 1) < RESEARCH_CONSENT || !r.c.picks) continue
    for (const [tool, byKey] of Object.entries(r.c.picks)) {
      for (const [model, byCat] of Object.entries(byKey ?? {})) {
        for (const [category, n] of Object.entries(byCat)) {
          const id = JSON.stringify([tool, model, category])
          let a = picks.get(id)
          if (!a) picks.set(id, (a = { pick: { tool, model, category, n: 0 }, installs: new Set() }))
          a.installs.add(r.c.install)
          a.pick.n += n!
          live.add(r.c.install)
        }
      }
    }
  }
  const pooledPicks: WeeklyPick[] = []
  for (const a of picks.values()) if (a.installs.size >= KEEP_INSTALLS) pooledPicks.push({ ...a.pick, installs: a.installs.size, pub: a.installs.size >= PUBLISH_INSTALLS, n: round1(a.pick.n) })
  // Estimate cells: live and history alike (history has request bands only), under the same consent rule.
  const est = new Map<string, { e: Omit<WeeklyEst, 'installs' | 'pub'>; installs: Set<string> }>()
  const lims = new Map<string, { l: Omit<WeeklyLimit, 'installs' | 'pub'>; installs: Set<string> }>()
  for (const r of rows) {
    if ((r.c.format ?? 1) < 3 || (r.c.consent ?? 1) < RESEARCH_CONSENT) continue
    for (const [key, x] of Object.entries(r.c.est ?? {})) {
      const id = JSON.stringify([r.source, key])
      let a = est.get(id)
      if (!a) est.set(id, (a = { e: { key, source: r.source, n: 0 }, installs: new Set() }))
      a.installs.add(r.c.install)
      if (r.source === 'live') live.add(r.c.install)
      const e = a.e
      e.n += x.n
      for (const k of ['usd', 'req'] as const) {
        const v = x[k]
        if (v) e[k] = [0, 1, 2].map((i) => (e[k]?.[i] ?? 0) + v[i]!) as Spread3
      }
      if (x.r) {
        const to = (e.r ??= {})
        for (const b of REQUEST_BANDS) if (x.r[b]) to[b] = (to[b] ?? 0) + x.r[b]!
      }
    }
    const lim = r.c.lim
    if (r.source !== 'live' || !lim) continue
    const put = (window: 'w' | 'f', tier: string, band: number) => {
      const id = JSON.stringify([lim.plan, window, tier])
      let a = lims.get(id)
      if (!a) lims.set(id, (a = { l: { plan: lim.plan, window, tier, bands: {} }, installs: new Set() }))
      if (a.installs.has(r.c.install)) return
      a.installs.add(r.c.install)
      a.l.bands[String(band)] = (a.l.bands[String(band)] ?? 0) + 1
      live.add(r.c.install)
    }
    for (const [tier, band] of Object.entries(lim.w ?? {})) put('w', tier, band!)
    if (lim.f !== undefined) put('f', '*', lim.f)
  }
  const pooledEst: WeeklyEst[] = []
  for (const a of est.values()) {
    if (a.installs.size < KEEP_INSTALLS) continue
    const e = a.e
    const cell: WeeklyEst = { key: e.key, source: e.source, installs: a.installs.size, pub: a.installs.size >= PUBLISH_INSTALLS, n: round1(e.n) }
    if (e.usd) cell.usd = e.usd.map(round1) as Spread3
    if (e.req) cell.req = e.req.map(round1) as Spread3
    if (e.r) cell.r = Object.fromEntries(Object.entries(e.r).map(([b, v]) => [b, round1(v)]))
    pooledEst.push(cell)
  }
  const pooledLim: WeeklyLimit[] = []
  for (const a of lims.values()) if (a.installs.size >= KEEP_INSTALLS) pooledLim.push({ ...a.l, installs: a.installs.size, pub: a.installs.size >= PUBLISH_INSTALLS })
  const out: WeeklyCell[] = []
  for (const a of cells.values()) {
    if (a.installs.size < KEEP_INSTALLS) continue
    const c = a.cell
    const cell: WeeklyCell = { ...c, installs: a.installs.size, pub: a.installs.size >= PUBLISH_INSTALLS, n: round1(c.n), good: round1(c.good), bad: round1(c.bad) }
    for (const k of ['tok', 'min'] as const) if (c[k]) cell[k] = Object.fromEntries(Object.entries(c[k]!).map(([b, v]) => [b, round1(v)]))
    if (c.chk) cell.chk = { pass: round1(c.chk.pass), fail: round1(c.chk.fail) }
    for (const k of ['com', 'undo', 'exp'] as const) if (c[k] !== undefined) cell[k] = round1(c[k]!)
    out.push(cell)
  }
  const total: WeeklyTotals = { schema: 1, week, installs: live.size, cells: out.sort(byLabels) }
  if (pooledPicks.length) total.picks = pooledPicks.sort(byPick)
  if (pooledEst.length) total.est = pooledEst.sort(byEst)
  if (pooledLim.length) total.lim = pooledLim.sort(byLim)
  return total
}

const byEst = (a: WeeklyEst, b: WeeklyEst) => a.source.localeCompare(b.source) || a.key.localeCompare(b.key)
const estId = (e: WeeklyEst) => JSON.stringify([e.source, e.key])
const byLim = (a: WeeklyLimit, b: WeeklyLimit) => a.plan.localeCompare(b.plan) || a.window.localeCompare(b.window) || a.tier.localeCompare(b.tier)
const limId = (l: WeeklyLimit) => JSON.stringify([l.plan, l.window, l.tier])

const byPick = (a: WeeklyPick, b: WeeklyPick) => a.tool.localeCompare(b.tool) || a.model.localeCompare(b.model) || a.category.localeCompare(b.category)
const pickId = (p: WeeklyPick) => JSON.stringify([p.tool, p.model, p.category])

/** A fixed order for cells, so the same pool always gives the same body. */
const byLabels = (a: WeeklyCell, b: WeeklyCell) => a.source.localeCompare(b.source) || (a.tool ?? '').localeCompare(b.tool ?? '') || (a.bucket ?? '').localeCompare(b.bucket ?? '') || a.model.localeCompare(b.model) || a.category.localeCompare(b.category)

const cellId = (c: WeeklyCell) => JSON.stringify([c.source, c.tool, c.bucket, c.model, c.category])

/**
 * A fresh total laid over the stored one. A week's raw rows go at different times (live ones 26
 * weeks after they came in, history ones later), so the fresh pool can be missing cells the stored
 * total has: those stay, and the fresh cell wins where both exist. The stored install count stays
 * when the fresh pool has no live rows left.
 */
export function mergeTotals(old: WeeklyTotals | null, fresh: WeeklyTotals): WeeklyTotals {
  if (!old) return fresh
  const cells = new Map(old.cells.map((c) => [cellId(c), c]))
  for (const c of fresh.cells) cells.set(cellId(c), c)
  const out: WeeklyTotals = { schema: 1, week: fresh.week, installs: fresh.installs > 0 ? fresh.installs : old.installs, cells: [...cells.values()].sort(byLabels) }
  const picks = new Map((old.picks ?? []).map((p) => [pickId(p), p]))
  for (const p of fresh.picks ?? []) picks.set(pickId(p), p)
  if (picks.size) out.picks = [...picks.values()].sort(byPick)
  const est = new Map((old.est ?? []).map((e) => [estId(e), e]))
  for (const e of fresh.est ?? []) est.set(estId(e), e)
  if (est.size) out.est = [...est.values()].sort(byEst)
  const lim = new Map((old.lim ?? []).map((l) => [limId(l), l]))
  for (const l of fresh.lim ?? []) lim.set(limId(l), l)
  if (lim.size) out.lim = [...lim.values()].sort(byLim)
  return out
}

/** Pools every week that still has raw contributions into `weekly_totals`. Returns the weeks written. */
export async function updateWeekly(db: DB, now: number): Promise<string[]> {
  const weeks = (await db.prepare('SELECT DISTINCT week FROM contributions').bind().all<{ week: string }>()).results.map((r) => r.week).sort()
  const written: string[] = []
  for (const week of weeks) {
    const raw = await db.prepare('SELECT body, source FROM contributions WHERE week = ? ORDER BY received LIMIT ?').bind(week, POOL_LIMIT).all<{ body: string; source: string }>()
    const rows: Row[] = []
    for (const r of raw.results) {
      const c = JSON.parse(r.body) as Contribution
      if (validContribution(c)) rows.push({ c, source: r.source === 'history' ? 'history' : 'live' })
    }
    const stored = (await db.prepare('SELECT body FROM weekly_totals WHERE week = ?').bind(week).all<{ body: string }>()).results[0]
    const total = mergeTotals(stored ? (JSON.parse(stored.body) as WeeklyTotals) : null, weeklyTotals(week, rows))
    await db.prepare('INSERT INTO weekly_totals (week, body, updated) VALUES (?, ?, ?) ON CONFLICT (week) DO UPDATE SET body = excluded.body, updated = excluded.updated').bind(week, JSON.stringify(total), now).run()
    written.push(week)
  }
  return written
}

/** The stored totals from a week on (all when none is given), oldest first. */
export async function storedWeekly(db: DB, from: string | null): Promise<WeeklyTotals[]> {
  const rows = await db.prepare('SELECT body FROM weekly_totals WHERE week >= ? ORDER BY week').bind(from ?? '').all<{ body: string }>()
  return rows.results.map((r) => JSON.parse(r.body) as WeeklyTotals)
}

export type Stats = {
  schema: 1
  generated: string
  weeks: { week: string; installs: number; contributions: number; history: number }[]
  weeksArchived: number
  models: number
  tools: number
  consent: Record<string, number>
}

/** The owner's numbers on how much data comes in, from the raw rows: last 12 weeks, distinct models, tools and consent versions of the last 4. */
export async function stats(db: DB, now: number): Promise<Stats> {
  const weekNames = Array.from({ length: 12 }, (_, i) => isoWeek(now - (11 - i) * WEEK))
  const counts = await db.prepare('SELECT week, COUNT(DISTINCT install) AS installs, SUM(CASE WHEN source = ? THEN 1 ELSE 0 END) AS live, SUM(CASE WHEN source = ? THEN 1 ELSE 0 END) AS history FROM contributions WHERE week >= ? GROUP BY week').bind('live', 'history', weekNames[0]).all<{ week: string; installs: number; live: number; history: number }>()
  const by = new Map(counts.results.map((r) => [r.week, r]))
  const weeks = weekNames.map((week) => ({ week, installs: Number(by.get(week)?.installs ?? 0), contributions: Number(by.get(week)?.live ?? 0), history: Number(by.get(week)?.history ?? 0) }))
  const archived = (await db.prepare('SELECT COUNT(*) AS n FROM weekly_totals').bind().all<{ n: number }>()).results[0]
  const recent = await db.prepare('SELECT body FROM contributions WHERE week >= ? ORDER BY week DESC LIMIT ?').bind(isoWeek(now - 3 * WEEK), POOL_LIMIT).all<{ body: string }>()
  const models = new Set<string>()
  const tools = new Set<string>()
  const seen = new Set<string>()
  const consent: Record<string, number> = {}
  for (const r of recent.results) {
    const c = JSON.parse(r.body) as Contribution
    if (!validContribution(c)) continue
    for (const key of Object.keys(c.providers ?? {})) models.add(key)
    for (const [slice, byKey] of Object.entries(c.slices ?? {})) {
      tools.add(slice.split('|')[0]!)
      for (const key of Object.keys(byKey)) models.add(key)
    }
    // Rows come newest week first: an install counts once, under its latest consent version.
    if (seen.has(c.install)) continue
    seen.add(c.install)
    const v = String(c.consent ?? 1)
    consent[v] = (consent[v] ?? 0) + 1
  }
  return { schema: 1, generated: new Date(now).toISOString(), weeks, weeksArchived: Number(archived?.n ?? 0), models: models.size, tools: tools.size, consent }
}
