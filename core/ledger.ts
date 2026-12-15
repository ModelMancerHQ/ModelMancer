// The spend log: what Claude Code spent on this computer, in every session and helper agent, next
// to the plan's limit readings, so a limit's share can be tied to what was spent.
//
// Why: the limits (five-hour, weekly) belong to the account, and they move in whole points. A task
// that reads "the weekly limit moved 1 point while it ran" mixes in every other session running
// then, and the many tasks that moved it 0 points say nothing on their own. Pooled over all
// sessions and over long stretches, both errors go away: the rate is the limit points that moved
// divided by the dollars spent over the same stretches (stretches where it did not move count too).
//
// Numbers only (dollars at API list prices, percents, times, model tiers); kept in the plugin
// store on this computer and never sent anywhere. With community sharing on, only the measured
// rates go out, as coarse bands with the stated plan (core/community.ts `withLimitBands`).
import type { Tier } from './models'
import type { Plan } from './plan'

/** How long readings and active hours are kept. */
export const LEDGER_DAYS = 14
/** At most this many readings are kept (the oldest go first). */
export const POINT_LIMIT = 500
/** A reading is also kept when this long passed since the last one and something was spent. */
export const POINT_EVERY_MS = 30 * 60_000
/** A stretch where the limit moved while less than this was spent here: other use (claude.ai, another computer). */
export const OTHER_USE_USD = 0.1
/** A rate is trusted once this many limit points moved over stretches with spend here. */
export const RATE_MIN_POINTS = 4
/** ...and at least this many dollars (API prices) were spent over them. */
export const RATE_MIN_USD = 5
/** A stretch counts for one model when that model was at least this share of its spend. */
export const TIER_SHARE = 0.9

const HOUR = 3600_000
const DAY = 24 * HOUR
const TIERS: readonly Tier[] = ['haiku', 'sonnet', 'opus', 'fable']

export interface LedgerPoint {
  at: number
  /** Weekly and five-hour limit used, in percent, as Claude Code read them (null: no reading). */
  weekly: number | null
  five: number | null
  /** Cumulative spend (and per model tier) on this computer when the reading was kept. */
  spend: number
  tiers: Partial<Record<Tier, number>>
  /** When the weekly and the five-hour windows reset (ms), to keep stretches inside one window. */
  wReset?: number
  fReset?: number
}

export interface Ledger {
  v: 1
  /** API-priced dollars spent in Claude Code on this computer since the log began (all sessions, helpers included). */
  spend: number
  tiers: Partial<Record<Tier, number>>
  points: LedgerPoint[]
  /** Hours (ms / 3600000, rounded down) with spend: the active hours, for the pace of a week. */
  hours: number[]
}

export const emptyLedger = (): Ledger => ({ v: 1, spend: 0, tiers: {}, points: [], hours: [] })

const finite = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x)
const pct = (x: unknown): number | null => (finite(x) && x >= 0 && x <= 1000 ? x : null)
const money = (x: unknown): number => (finite(x) && x >= 0 && x < 1e9 ? x : 0)
const isObj = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x)

function tiersOf(x: unknown): Partial<Record<Tier, number>> {
  const out: Partial<Record<Tier, number>> = {}
  if (!isObj(x)) return out
  for (const t of TIERS) if (money(x[t]) > 0) out[t] = money(x[t])
  return out
}

/** A stored log, checked field by field; anything malformed starts fresh. */
export function validLedger(x: unknown): Ledger {
  if (!isObj(x) || x.v !== 1) return emptyLedger()
  const points: LedgerPoint[] = Array.isArray(x.points)
    ? x.points
        .filter((p): p is Record<string, unknown> => isObj(p) && finite(p.at) && finite(p.spend))
        .map((p) => ({
          at: p.at as number,
          weekly: pct(p.weekly),
          five: pct(p.five),
          spend: money(p.spend),
          tiers: tiersOf(p.tiers),
          ...(finite(p.wReset) ? { wReset: p.wReset } : {}),
          ...(finite(p.fReset) ? { fReset: p.fReset } : {}),
        }))
        .slice(-POINT_LIMIT)
    : []
  const hours = Array.isArray(x.hours) ? [...new Set(x.hours.filter((h): h is number => finite(h) && Number.isInteger(h)))].sort((a, b) => a - b).slice(-LEDGER_DAYS * 24) : []
  return { v: 1, spend: money(x.spend), tiers: tiersOf(x.tiers), points, hours }
}

/** Spend of one answered request (or helper request) on this computer. */
export function addSpend(l: Ledger, tier: Tier, usd: number, at: number): Ledger {
  if (!finite(usd) || usd <= 0) return l
  const hour = Math.floor(at / HOUR)
  const keepFrom = Math.floor((at - LEDGER_DAYS * DAY) / HOUR)
  const hours = l.hours[l.hours.length - 1] === hour ? l.hours : [...l.hours.filter((h) => h >= keepFrom && h !== hour), hour]
  return { ...l, spend: l.spend + usd, tiers: { ...l.tiers, [tier]: (l.tiers[tier] ?? 0) + usd }, hours }
}

/**
 * A limit reading. Kept when a window moved (weekly by 0.1 point or more, five-hour by a whole
 * point), when a window reset, or when POINT_EVERY_MS passed with spend since the last one.
 */
export function addReading(l: Ledger, at: number, r: { weekly: number | null; five: number | null; wReset?: number; fReset?: number }): Ledger {
  if (r.weekly === null && r.five === null) return l
  const last = l.points[l.points.length - 1]
  const moved =
    !last ||
    (r.weekly !== null && (last.weekly === null || Math.abs(r.weekly - last.weekly) >= 0.1 - 1e-9)) ||
    (r.five !== null && (last.five === null || Math.abs(r.five - last.five) >= 1 - 1e-9)) ||
    (r.wReset !== undefined && last.wReset !== undefined && Math.abs(r.wReset - last.wReset) > HOUR) ||
    (at - last.at >= POINT_EVERY_MS && l.spend > last.spend)
  if (!moved) return l
  const point: LedgerPoint = { at, weekly: r.weekly, five: r.five, spend: l.spend, tiers: { ...l.tiers }, ...(r.wReset !== undefined ? { wReset: r.wReset } : {}), ...(r.fReset !== undefined ? { fReset: r.fReset } : {}) }
  const from = at - LEDGER_DAYS * DAY
  return { ...l, points: thinned([...l.points.filter((p) => p.at >= from), point], at) }
}

/**
 * Where there are too many readings (the five-hour window moves often), those older than a day are kept
 * once an hour: nothing is lost between two readings of one window. Otherwise a busy week would push out
 * the one before.
 */
function thinned(points: readonly LedgerPoint[], now: number): LedgerPoint[] {
  if (points.length <= POINT_LIMIT) return [...points]
  const other = (a: number | undefined, b: number | undefined) => a !== b && (a === undefined || b === undefined || Math.abs(a - b) > HOUR)
  return points
    .filter((p, i) => {
      const next = points[i + 1]
      if (i === 0 || !next || now - p.at < DAY) return true
      return Math.floor(p.at / HOUR) !== Math.floor(next.at / HOUR) || other(p.wReset, next.wReset) || other(p.fReset, next.fReset)
    })
    .slice(-POINT_LIMIT)
}

export interface Rate {
  /** Limit percent per API-priced dollar. */
  perUsd: number
  /** Limit points and dollars it rests on. */
  points: number
  usd: number
}

export interface Rates {
  /** Weekly limit percent per dollar (all models), once trusted. */
  weekly: Rate | null
  /** Five-hour window percent per dollar, once trusted. */
  five: Rate | null
  /** Weekly rate per model tier, from stretches spent almost all on that model, once trusted. */
  byTier: Partial<Record<Tier, Rate>>
  /** Weekly points that moved while almost nothing was spent here (other use), left out. */
  other: number
  /** Weekly points and dollars pooled so far (trusted or not), for the report. */
  pooled: { points: number; usd: number }
  /** The first reading these rest on (ms), or null. */
  since: number | null
  /** Set when nothing is measured yet and the rates are the ones pooled across installs on the stated plan (`startingRates`). */
  start?: { plan: Plan; installs: number }
}

const sameWindow = (a?: number, b?: number) => a === undefined || b === undefined || Math.abs(a - b) <= HOUR

/** Limit points per dollar over consecutive readings, pooled; zero-movement stretches count too. */
function pool(points: readonly LedgerPoint[], pick: (p: LedgerPoint) => number | null, reset: (p: LedgerPoint) => number | undefined) {
  let moved = 0
  let usd = 0
  let other = 0
  const tiers: Partial<Record<Tier, { moved: number; usd: number }>> = {}
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1]!
    const b = points[i]!
    const pa = pick(a)
    const pb = pick(b)
    if (pa === null || pb === null || !sameWindow(reset(a), reset(b))) continue
    const dp = pb - pa
    const ds = b.spend - a.spend
    // A reset in between (the window went down), or readings out of order: no evidence.
    if (dp < 0 || ds < 0) continue
    if (dp > 0 && ds < OTHER_USE_USD) {
      other += dp
      continue
    }
    moved += dp
    usd += ds
    if (ds <= 0) continue
    for (const t of TIERS) {
      const dt = (b.tiers[t] ?? 0) - (a.tiers[t] ?? 0)
      if (dt / ds >= TIER_SHARE) {
        const x = tiers[t] ?? { moved: 0, usd: 0 }
        tiers[t] = { moved: x.moved + dp, usd: x.usd + ds }
      }
    }
  }
  return { moved, usd, other, tiers }
}

const trusted = (moved: number, usd: number): Rate | null => (moved >= RATE_MIN_POINTS && usd >= RATE_MIN_USD ? { perUsd: moved / usd, points: moved, usd } : null)

/** The rates the log supports now (readings of the last LEDGER_DAYS days). */
export function ratesOf(l: Ledger, now: number): Rates {
  const points = l.points.filter((p) => p.at >= now - LEDGER_DAYS * DAY && p.at <= now + HOUR).sort((a, b) => a.at - b.at)
  const w = pool(points, (p) => p.weekly, (p) => p.wReset)
  const f = pool(points, (p) => p.five, (p) => p.fReset)
  const byTier: Partial<Record<Tier, Rate>> = {}
  for (const t of TIERS) {
    const x = w.tiers[t]
    const r = x ? trusted(x.moved, x.usd) : null
    if (r) byTier[t] = r
  }
  return { weekly: trusted(w.moved, w.usd), five: trusted(f.moved, f.usd), byTier, other: w.other, pooled: { points: w.moved, usd: w.usd }, since: points[0]?.at ?? null }
}

/** Weekly limit percent per dollar for work on `tier`: that model's own rate when trusted, else all models'. */
export function rateFor(r: Rates | null | undefined, tier?: Tier | null): number | null {
  if (!r) return null
  return (tier && r.byTier[tier]?.perUsd) || r.weekly?.perUsd || null
}

/** Share of the last 7 days' hours with spend here (0 to 1), once the log covers a day; else null. */
export function activeShare(l: Ledger, now: number): number | null {
  const first = l.hours[0]
  if (first === undefined) return null
  const nowHour = Math.floor(now / HOUR)
  const span = Math.min(7 * 24, nowHour - first + 1)
  if (span < 24) return null
  const active = l.hours.filter((h) => h > nowHour - span && h <= nowHour).length
  return active > 0 ? Math.min(1, active / span) : null
}

/** Active hours (with spend) between two times. */
export function activeHours(l: Ledger, from: number, to: number): number {
  const a = Math.floor(from / HOUR)
  const b = Math.floor(to / HOUR)
  return l.hours.filter((h) => h >= a && h <= b).length
}

/** Days of readings the risk needs before it is said, and the most it looks back. */
export const RISK_MIN_DAYS = 7
/** A week can run busier or calmer than the days before it: the same days are also taken at these paces. */
const RISK_PACES = [0.7, 1, 1.4] as const

/** A day has to have been this much free of a reached limit to say how much is used on one. */
const FREE_SHARE = 0.25

/**
 * Weekly-limit points used on each of the last days (24-hour spans back from now, newest first), and how
 * many days the readings cover. Time spent at the limit says nothing about what would have been used: a
 * day partly blocked counts by its free part. One mostly blocked counts when the limit was reached on it (as
 * if it had been a quarter free, which is the least it can mean), and is left out when nothing was possible.
 */
export function dailyUse(l: Ledger, now: number): { days: number[]; covered: number } {
  const pts = l.points.filter((p) => p.weekly !== null && p.at <= now && p.at >= now - LEDGER_DAYS * DAY).sort((a, b) => a.at - b.at)
  const first = pts[0]
  if (!first) return { days: [], covered: 0 }
  const covered = Math.floor((now - first.at) / DAY)
  const used = Array.from({ length: covered }, () => 0)
  const blocked = Array.from({ length: covered }, () => 0)
  const part = (i: number, from: number, to: number) => Math.max(0, Math.min(to, now - i * DAY) - Math.max(from, now - (i + 1) * DAY))
  // What moved between two readings is spread over the time between them.
  const add = (from: number, to: number, points: number) => {
    for (let i = 0; i < covered; i++) used[i]! += (points * part(i, from, Math.max(to, from + 1))) / Math.max(1, to - from)
  }
  for (let k = 1; k < pts.length; k++) {
    const a = pts[k - 1]!
    const b = pts[k]!
    const reset = a.wReset !== undefined && b.wReset !== undefined ? Math.abs(b.wReset - a.wReset) > HOUR : b.weekly! < a.weekly! - 1
    const start = reset && a.wReset !== undefined && a.wReset > a.at && a.wReset < b.at ? a.wReset : a.at
    if (a.weekly! >= 99.5) for (let i = 0; i < covered; i++) blocked[i]! += part(i, a.at, reset ? start : b.at)
    // A new window starts at 0: what it shows was used since the old one reset (what the old one still took is unknown).
    if (reset) add(start, b.at, b.weekly!)
    else if (b.weekly! > a.weekly!) add(a.at, b.at, b.weekly! - a.weekly!)
  }
  const days = used.map((u, i) => ({ u, free: 1 - blocked[i]! / DAY })).filter((d) => d.free >= FREE_SHARE || d.u >= 1).map((d) => d.u / Math.max(d.free, FREE_SHARE))
  return { days, covered }
}

/**
 * How likely the weekly limit runs out before it resets (0 to 1): every way the days left could go if
 * each were like one of this person's own last days, counted exactly rather than drawn at random. Null
 * without a week of readings, or once the window they belong to is over.
 */
export function weeklyRisk(l: Ledger, now: number): number | null {
  let last: LedgerPoint | null = null
  for (const p of l.points) if (p.weekly !== null && p.at <= now && (!last || p.at >= last.at)) last = p
  if (!last || last.wReset === undefined || last.wReset <= now || last.wReset - now > 7 * DAY + HOUR) return null
  if (last.weekly! >= 100) return 1
  const { days, covered } = dailyUse(l, now)
  // A few quiet days among blocked ones say nothing; a few that used much say how fast it goes.
  if (covered < RISK_MIN_DAYS || (days.length < RISK_MIN_DAYS / 2 && !days.some((d) => d > 100 / 7))) return null
  // In tenths of a point. The last place holds everything from 100% up.
  const left = Math.ceil((100 - last.weekly!) * 10)
  const ahead = (last.wReset - now) / DAY
  let risk = 0
  for (const factor of RISK_PACES) {
    let chance = new Float64Array(left + 1)
    chance[0] = 1
    for (let d = 0; d < ahead; d++) {
      const part = Math.min(1, ahead - d)
      const next = new Float64Array(left + 1)
      for (const use of days) {
        const step = Math.round(use * factor * part * 10)
        for (let i = 0; i <= left; i++) if (chance[i]) next[Math.min(left, i + step)]! += chance[i]! / days.length
      }
      chance = next
    }
    risk += chance[left]! / RISK_PACES.length
  }
  // Certain only once it is reached.
  return Math.min(0.99, risk)
}

/** The risk in words: whole steps of 5%, as it is no more exact than that. */
export function riskWords(risk: number): string {
  const p = Math.round(risk * 20) * 5
  return risk >= 1 ? '100%' : p < 5 ? 'under 5%' : p > 95 ? 'over 95%' : `about ${p}%`
}

/** A task's share of the weekly limit from its cost (helpers included), or null while no rate is measured. */
export function taskPercent(usd: number, tier: Tier | null | undefined, r: Rates | null | undefined): number | null {
  const rate = rateFor(r, tier)
  return rate === null || !finite(usd) || usd < 0 ? null : usd * rate
}

// ---------------------------------------------------------------------------------------------
// Rate bands and starting rates. A measured rate is shared only as a band (25% steps), and pooled
// across installs per stated plan and model into a starting rate for people whose own rate is not
// measured yet.

/** Band k holds rates from 1.25^k up to 1.25^(k+1) percent of the limit per dollar. */
export const RATE_BAND_STEP = 1.25
/** The bands a rate can fall in: about 0.001% to 100% of the limit per dollar. */
export const RATE_BAND_LIMITS: readonly [number, number] = [-30, 20]

/** The band of a rate (percent per dollar), held within RATE_BAND_LIMITS; null for no rate. */
export function rateBand(perUsd: number | null | undefined): number | null {
  if (!finite(perUsd) || perUsd <= 0) return null
  const k = Math.floor(Math.log(perUsd) / Math.log(RATE_BAND_STEP) + 1e-9)
  return Math.max(RATE_BAND_LIMITS[0], Math.min(RATE_BAND_LIMITS[1], k))
}

/** The middle of a band (geometric), as a rate. */
export const bandRate = (k: number): number => RATE_BAND_STEP ** (k + 0.5)

/** Pooled rates per stated plan and model (`max20|opus`, `max20|*` for all models): weekly and five-hour percent per dollar, and from how many installs. */
export type PooledRates = Record<string, { w: number; f?: number; installs: number }>

/**
 * The rates to estimate with: the measured ones once there are any; before that, the ones pooled
 * across installs on the person's stated plan (weekly for all models and per model, five-hour),
 * marked `start`. No plan, a pay-per-use plan or nothing pooled for it: the measured rates as they are.
 */
export function startingRates(measured: Rates, plan: Plan | null, pooled: PooledRates | null | undefined): Rates {
  if (measured.weekly || !plan || plan === 'api' || !pooled) return measured
  const all = pooled[`${plan}|*`]
  if (!all || !finite(all.w) || all.w <= 0) return measured
  const at = (perUsd: number): Rate => ({ perUsd, points: 0, usd: 0 })
  const byTier: Partial<Record<Tier, Rate>> = {}
  for (const t of TIERS) {
    const x = pooled[`${plan}|${t}`]
    if (x && finite(x.w) && x.w > 0) byTier[t] = at(x.w)
  }
  return { ...measured, weekly: at(all.w), five: measured.five ?? (finite(all.f) && all.f > 0 ? at(all.f) : null), byTier, start: { plan, installs: all.installs } }
}

// ---------------------------------------------------------------------------------------------
// Cross-check with Claude Code's own cost estimate (what /cost shows). Ours prices each response
// from the price table; Claude Code's also counts requests a plugin does not see (compaction, its
// own side calls) and knows new prices first. Where the two drift apart by more than 5%, ours is
// scaled to match.

/** Sessions kept for the cross-check. */
export const COST_CHECKS = 20
/** A session's comparison counts once ours has reached this many dollars (API prices). */
export const COST_MIN_USD = 1
/** Within this, the two agree and nothing is scaled. */
export const COST_DRIFT = 0.05
/** The scale stays within these. */
export const COST_SCALE_LIMITS: readonly [number, number] = [0.67, 1.5]

export interface CostCheck {
  /** Which session (its start time, as text). */
  key: string
  /** Claude Code's estimate divided by ours, over the same requests. */
  ratio: number
  /** Ours, in dollars, the ratio rests on. */
  usd: number
  at: number
}

/** Records (or updates) one session's comparison: ours and Claude Code's, over the same requests. */
export function recordCostCheck(list: readonly CostCheck[], key: string, ours: number, theirs: number, at: number): CostCheck[] {
  if (!finite(ours) || !finite(theirs) || ours < COST_MIN_USD || theirs <= 0) return [...list]
  const entry: CostCheck = { key, ratio: theirs / ours, usd: ours, at }
  return [...list.filter((c) => c.key !== key), entry].slice(-COST_CHECKS)
}

/** The scale for our dollar figures: Claude Code's over ours (weighted median of sessions), or 1 while they agree. */
export function costScaleOf(list: readonly CostCheck[]): number {
  const ok = list.filter((c) => c.usd >= COST_MIN_USD && finite(c.ratio) && c.ratio > 0)
  if (ok.length < 3) return 1
  const sorted = [...ok].sort((a, b) => a.ratio - b.ratio)
  const half = sorted.reduce((s, c) => s + c.usd, 0) / 2
  let acc = 0
  let median = sorted[sorted.length - 1]!.ratio
  for (const c of sorted) {
    acc += c.usd
    if (acc >= half) {
      median = c.ratio
      break
    }
  }
  if (Math.abs(median - 1) <= COST_DRIFT) return 1
  return Math.min(COST_SCALE_LIMITS[1], Math.max(COST_SCALE_LIMITS[0], median))
}

/** A stored cross-check list, checked entry by entry. */
export function validCostChecks(x: unknown): CostCheck[] {
  if (!Array.isArray(x)) return []
  return x
    .filter((c): c is CostCheck => isObj(c) && typeof c.key === 'string' && c.key.length <= 40 && finite(c.ratio) && c.ratio > 0 && c.ratio < 100 && finite(c.usd) && c.usd >= 0 && finite(c.at))
    .map((c) => ({ key: c.key, ratio: c.ratio, usd: c.usd, at: c.at }))
    .slice(-COST_CHECKS)
}
