// The picks `modelmancer route` makes, counted on this machine for the weekly community share (format
// 3 `picks`, core/community.ts withPicks). Antigravity CLI and Kiro CLI use ModelMancer only through
// `modelmancer route` and never report how a task went, so these counts are all the community learns
// from them: which model and effort was picked, in which tool, for which kind of work.
//
// Kept only while the command line shares (`modelmancer share on`): an install that never shares has
// no file. The file is ~/.modelmancer/route-picks.json (or $MODELMANCER_HOME), owner only:
//
//   { "v": 1, "days": { "2026-12-13": { "agy": { "google/gemini-3.5-pro/high": { "coding": 4 } } } } }
//
// Counts per UTC day, kept PICK_DAYS_KEPT days, so the last 7 are always there. Only fixed labels and
// counts: the tool label, a model key core/providers.ts knows, the category. Never task text, paths or
// repository names.

import { CATEGORIES, type Category } from './models'
import { type PickCells, PICK_TOOLS, type PickTool } from './community'
import { knownKey } from './providers'
import { utcDay } from './versioncheck'

export const PICKS_FILE = 'route-picks.json'
/** Days kept: today and the 7 before, so a full week is always there to share. */
export const PICK_DAYS_KEPT = 8
/** At most this many cells (tool, key, category) per day; a new cell past it is not counted. */
export const PICK_DAY_CELLS = 400
/** A day's count stops here. */
const COUNT_MAX = 100_000
const DAY = 86400_000
const DATE = /^\d{4}-\d{2}-\d{2}$/

export interface RoutePicks {
  v: 1
  days: Record<string, PickCells>
}

/** One pick: the route `--tool` label, the model key (`provider/model/effort`) and the kind of work. */
export type RoutePick = { tool: PickTool; key: string; category: Category }

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

export const emptyPicks = (): RoutePicks => ({ v: 1, days: {} })

/** Whether a pick has only labels that may be counted. */
export const validPick = (p: { tool: string; key: string; category: string }): p is RoutePick => (PICK_TOOLS as readonly string[]).includes(p.tool) && knownKey(p.key) && CATEGORIES.includes(p.category as Category)

/** The first UTC day still kept at `now`. */
const firstKept = (now: number) => utcDay(now - (PICK_DAYS_KEPT - 1) * DAY)

/** The file as read (parsed JSON, or anything): only well-formed days, labels and counts; at most PICK_DAYS_KEPT days, the newest. */
export function parsePicks(x: unknown): RoutePicks {
  const out = emptyPicks()
  if (!isObject(x) || !isObject(x.days)) return out
  const days = Object.keys(x.days).filter((d) => DATE.test(d)).sort().slice(-PICK_DAYS_KEPT)
  for (const day of days) {
    const byTool = x.days[day]
    if (!isObject(byTool)) continue
    const cells: PickCells = {}
    let count = 0
    for (const tool of PICK_TOOLS) {
      const byKey = byTool[tool]
      if (!isObject(byKey)) continue
      for (const [key, byCat] of Object.entries(byKey)) {
        if (!knownKey(key) || !isObject(byCat)) continue
        for (const category of CATEGORIES) {
          const n = byCat[category]
          if (typeof n !== 'number' || !Number.isFinite(n) || n <= 0 || ++count > PICK_DAY_CELLS) continue
          ;((cells[tool] ??= {})[key] ??= {})[category] = Math.min(COUNT_MAX, Math.floor(n))
        }
      }
    }
    if (Object.keys(cells).length) out.days[day] = cells
  }
  return out
}

/** The picks with one more counted today; days past PICK_DAYS_KEPT are dropped. A pick with labels that may not be counted changes nothing. */
export function recordPick(p: RoutePicks, pick: { tool: string; key: string; category: string }, now: number): RoutePicks {
  const keep = firstKept(now)
  const days: Record<string, PickCells> = Object.fromEntries(Object.entries(p.days).filter(([d]) => d >= keep))
  if (!validPick(pick)) return { v: 1, days }
  const today = utcDay(now)
  const cells: PickCells = JSON.parse(JSON.stringify(days[today] ?? {}))
  const had = cells[pick.tool]?.[pick.key]?.[pick.category]
  const count = Object.values(cells).reduce((s, byKey) => s + Object.values(byKey!).reduce((t, byCat) => t + Object.keys(byCat).length, 0), 0)
  if (had === undefined && count >= PICK_DAY_CELLS) return { v: 1, days }
  ;((cells[pick.tool] ??= {})[pick.key] ??= {})[pick.category] = Math.min(COUNT_MAX, (had ?? 0) + 1)
  return { v: 1, days: { ...days, [today]: cells } }
}

/** The picks of the last 7 UTC days (today and the 6 before), summed per tool, key and category: what the week's share sends, before caps and noise. */
export function weekPicks(p: RoutePicks, now: number): PickCells {
  const from = utcDay(now - 6 * DAY)
  const to = utcDay(now)
  const out: PickCells = {}
  for (const [day, cells] of Object.entries(p.days)) {
    if (day < from || day > to) continue
    for (const tool of PICK_TOOLS) {
      for (const [key, byCat] of Object.entries(cells[tool] ?? {})) {
        for (const [category, n] of Object.entries(byCat)) {
          const at = ((out[tool] ??= {})[key] ??= {}) as Partial<Record<string, number>>
          at[category] = (at[category] ?? 0) + n!
        }
      }
    }
  }
  return out
}
