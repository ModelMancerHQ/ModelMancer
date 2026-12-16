// The adapters' files, on Node or Bun: everything under ~/.modelmancer (or $MODELMANCER_HOME), owner
// only (folders 0700, files 0600). What is written holds labels and numbers, never prompt text,
// keys or headers.
//
//   outcomes.json             what picks learn from, per provider, model, effort and kind of work
//                             (the same file `modelmancer record` writes; core/providers.ts format)
//   outcomes.jsonl            one line per recorded outcome, with the tool: the per-tool log
//   learned.json              Claude picks' start shifts per repository and kind of work (core/learn.ts),
//                             learned from finished tasks the way the Claude Code plugin learns
//   ranges.json               per tool and provider, how the cost ranges compared with what tasks used,
//                             per kind of work and size (core/estimate.ts learnRange): multipliers and counts
//   <tool>-receipts.jsonl     one receipt per finished task (the plugin's receipt shape + tool, provider, model)
//   lessons.jsonl             finished Claude tasks' lessons for an outside learner (ModelMancer Pro), the
//                             plugin's lesson shape: hashed word features (numbers), never the words
//   plan.json                 the Claude plan stated with `modelmancer plan`, for limit estimates
//   recent.json               tasks finished lately (3 days, 50 per repository): their kind, level, model
//                             and the repository-relative paths they changed, to notice rework
//   nudges.json               per tool, the fresh-session advice's quiet hour and quiet week
//   route-receipts.jsonl      the picks `modelmancer route` gave (the newest 500): tool, model, effort,
//                             kind, size and estimate; never the task's words
//   state/<tool>-<id>.json    a conversation's open task, for tools whose hooks run as separate processes
//   community.json            install id, the command line's sharing answer, who sent each week (core/install.ts)

import { appendFileSync, chmodSync, closeSync, existsSync, fstatSync, mkdirSync, openSync, readFileSync, readSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { homedir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { emptyOutcomes, type ProviderOutcomes, recordProviderOutcome, validOutcomes } from '../core/providers'
import { emptyLearned, type Learned, validLearned, withoutUntested } from '../core/learn'
import { type RangeCals, validRanges } from '../core/estimate'
import type { Lesson } from '../core/advice'
import type { RepoFacts } from '../cli/route'
import { type Plan, validPlan } from '../core/plan'
import { envWithMode, type AdapterReceipt, type AdapterTool, type Conversation, emptyWatch, type OutcomeRecord, type SeenModels, validReceipt, validSeen, validWatch, validWorkRef, type WatchMemory, type WorkRef } from './engine'
import { freshNudgeMemory, LATER_REWORK_MS, type NudgeMemory } from '../core/session'
import { type CostCheck, validCostChecks } from '../core/ledger'

declare const process: { env: Record<string, string | undefined>; pid: number; kill(pid: number, signal: number): boolean; stderr?: { write(s: string): unknown } }

export const home = (): string => process.env.MODELMANCER_HOME || join(homedir(), '.modelmancer')

function ensure(dir: string): void {
  mkdirSync(dir, { recursive: true, mode: 0o700 })
}

/** How many damaged copies of one file are kept; after that the last one is replaced. */
const BAD_KEPT = 9

/** A file that cannot be read any more, kept next to the new one as <name>.bad (then .bad.2, .bad.3 …) instead of being lost. */
function keepBad(file: string): void {
  try {
    let n = 1
    const at = () => `${file}.bad${n > 1 ? `.${n}` : ''}`
    while (n < BAD_KEPT && existsSync(at())) n++
    renameSync(file, at())
  } catch {
    // not there
  }
}

/** Whether the process that wrote this number has ended; unsure counts as still there. */
function gone(text: string): boolean {
  const pid = /^\d{1,10}$/.test(text) ? Number(text) : 0
  if (!pid || pid === process.pid) return false
  try {
    process.kill(pid, 0)
    return false
  } catch (e) {
    return (e as { code?: string }).code === 'ESRCH'
  }
}

/** Adds a line to a log of lines (owner only); where the last one was cut short by a crash, on a line of its own. */
export function appendLine(file: string, line: string): void {
  ensure(dirname(file))
  let cut = false
  try {
    const fd = openSync(file, 'r')
    try {
      const size = fstatSync(fd).size
      const last = new Uint8Array(1)
      cut = size > 0 && readSync(fd, last, 0, 1, size - 1) === 1 && last[0] !== 10
    } finally {
      closeSync(fd)
    }
  } catch {
    // a new file
  }
  appendFileSync(file, `${cut ? '\n' : ''}${line}\n`, { mode: 0o600 })
}

const sleeper = new Int32Array(new SharedArrayBuffer(4))

/** Whether a lock file counts no more: its process is gone, or it is older than 5 seconds. */
const leftOver = (lock: string): boolean => gone(readFileSync(lock, 'utf8')) || Date.now() - statSync(lock).mtimeMs > 5000

/**
 * Takes a left-over lock away, one process at a time: it looks again once nobody else is at it, so
 * the lock another one has just made in its place is never taken away. False: somebody else is at it.
 */
function clear(lock: string): boolean {
  const turn = `${lock}.lock`
  try {
    writeFileSync(turn, '', { flag: 'wx', mode: 0o600 })
  } catch {
    if (Date.now() - statSync(turn).mtimeMs > 5000) rmSync(turn, { force: true })
    return false
  }
  try {
    if (leftOver(lock)) rmSync(lock, { force: true })
    return true
  } finally {
    rmSync(turn, { force: true })
  }
}

/** Where the one note per process about a file written without its lock goes: stderr, or the tool's own log (storeNotes). */
let notesTo = (line: string): unknown => process.stderr?.write(`${line}\n`)
let noted = false

/** Points the note about a shared file written without its lock at the tool's own log; it is said once per process. */
export function storeNotes(log: (line: string) => void): void {
  notesTo = log
  noted = false
}

function noteOnce(line: string): void {
  if (noted) return
  noted = true
  try {
    notesTo(line)
  } catch {
    // nowhere to say it
  }
}

/**
 * Runs a read-change-write of one shared file with nobody else in between: several tools, hooks and
 * commands write the same files. A lock file with the process's number is held meanwhile; one left by
 * a process that is gone counts no more, any other for 5 seconds. After a second of waiting it goes
 * ahead anyway: a tool is never held up for longer. Going ahead without the lock is said once per process.
 */
export function locked<T>(dir: string, name: string, f: () => T): T {
  ensure(dir)
  const lock = join(dir, `${name}.lock`)
  let mine = false
  let why = 'another process held it for a second'
  for (let i = 0; i < 100 && !mine; i++) {
    try {
      writeFileSync(lock, String(process.pid), { flag: 'wx', mode: 0o600 })
      mine = true
    } catch (e) {
      const code = (e as { code?: string }).code
      if (code !== 'EEXIST') {
        why = `the lock could not be made${code ? ` (${code})` : ''}`
        break
      }
      try {
        if (!leftOver(lock) || !clear(lock)) Atomics.wait(sleeper, 0, 0, 10)
      } catch {
        // released just now
      }
    }
  }
  if (!mine) noteOnce(`ModelMancer: wrote ${name} without its lock (${why}); a change another tool made at the same moment may be lost`)
  try {
    return f()
  } finally {
    try {
      // One taken over meanwhile (this took longer than 5 seconds) is somebody else's.
      if (mine && readFileSync(lock, 'utf8') === String(process.pid)) rmSync(lock, { force: true })
    } catch {
      // gone already
    }
  }
}

/** Whether a file is there and holds no JSON. */
function broken(file: string): boolean {
  try {
    JSON.parse(readFileSync(file, 'utf8'))
    return false
  } catch (e) {
    return (e as { code?: string }).code === undefined
  }
}

export function writeAtomic(file: string, text: string): void {
  ensure(dirname(file))
  // A conversation's state is short-lived; everything else is worth keeping when it was damaged.
  if (file.endsWith('.json') && basename(dirname(file)) !== 'state' && broken(file)) keepBad(file)
  const tmp = `${file}.${process.pid}.${Math.random().toString(36).slice(2, 8)}.tmp`
  writeFileSync(tmp, text, { mode: 0o600 })
  renameSync(tmp, file)
}

/** The outcomes recorded on this machine, or null when there are none or the file is not well-formed. */
export function readOutcomes(dir = home()): ProviderOutcomes | null {
  try {
    const x = JSON.parse(readFileSync(join(dir, 'outcomes.json'), 'utf8'))
    return validOutcomes(x) ? x : null
  } catch {
    return null
  }
}

/** The recorded outcomes to add to: a file that is there but not well-formed is kept as outcomes.json.bad, never overwritten. */
function outcomesToChange(dir: string): ProviderOutcomes {
  const held = readOutcomes(dir)
  if (!held) keepBad(join(dir, 'outcomes.json'))
  return held ?? emptyOutcomes()
}

/** Applies a change to the recorded outcomes, read fresh (`modelmancer record`). */
export function updateOutcomes(f: (o: ProviderOutcomes) => ProviderOutcomes, dir = home()): void {
  return locked(dir, 'outcomes', () => writeAtomic(join(dir, 'outcomes.json'), `${JSON.stringify(f(outcomesToChange(dir)))}\n`))
}

/** Records one outcome: the pick learns from it at once (outcomes.json), and the per-tool log keeps it. */
export function writeRecord(r: OutcomeRecord, dir = home()): void {
  return locked(dir, 'outcomes', () => {
    // With the tool, so the per-tool cells (slices) count it too.
    const next = recordProviderOutcome(outcomesToChange(dir), r.provider, r.model, r.effort, r.category, r.outcome, { tool: r.tool })
    writeAtomic(join(dir, 'outcomes.json'), `${JSON.stringify(next)}\n`)
    appendLine(join(dir, 'outcomes.jsonl'), JSON.stringify(r))
  })
}

/** The start shifts learned on this machine, or null when there are none or the file is not well-formed. */
export function readLearned(dir = home()): Learned | null {
  try {
    const x = JSON.parse(readFileSync(join(dir, 'learned.json'), 'utf8'))
    return validLearned(x) ? withoutUntested(x) : null
  } catch {
    return null
  }
}

/** Applies one finished task to the start shifts, read fresh (engine.ts learnFinished); null changes nothing. */
export function updateLearned(f: (l: Learned) => Learned | null, dir = home()): void {
  return locked(dir, 'learned', () => {
    const held = readLearned(dir)
    const next = f(held ?? emptyLearned())
    if (next && !held) keepBad(join(dir, 'learned.json'))
    if (next) writeAtomic(join(dir, 'learned.json'), `${JSON.stringify(next)}\n`)
  })
}

/** Range calibration tables beyond this many (tool and provider pairs) are dropped, the least learned first. */
const RANGE_TABLES = 40

function readRangeFile(dir: string): Record<string, unknown> {
  try {
    const x = JSON.parse(readFileSync(join(dir, 'ranges.json'), 'utf8'))
    return x && typeof x === 'object' && !Array.isArray(x) ? x : {}
  } catch {
    return {}
  }
}

/** How a tool's cost ranges are calibrated for a provider (`${tool}|${provider}`), or null when nothing is learned yet. */
export function readRanges(key: string, dir = home()): RangeCals | null {
  const r = validRanges(readRangeFile(dir)[key])
  return Object.keys(r).length ? r : null
}

const COST_KEY = /^[a-z-]{1,20}\|[a-z-]{1,20}$/

function readCostFile(dir: string): Record<string, unknown> {
  try {
    const x = JSON.parse(readFileSync(join(dir, 'cost-checks.json'), 'utf8'))
    return x && typeof x === 'object' && !Array.isArray(x) ? x : {}
  } catch {
    return {}
  }
}

/** A tool's cost cross-checks for a provider (cost-checks.json, key `tool|provider`): our dollars against the tool's own, per session (core/ledger.ts). */
export function readCostChecks(key: string, dir = home()): CostCheck[] {
  return COST_KEY.test(key) ? validCostChecks(readCostFile(dir)[key]) : []
}

/** Applies one session's comparison, read fresh (core/ledger.ts recordCostCheck); null changes nothing. */
export function updateCostChecks(key: string, f: (l: CostCheck[]) => CostCheck[] | null, dir = home()): void {
  return locked(dir, 'cost-checks', () => {
    if (!COST_KEY.test(key)) return
    const all = readCostFile(dir)
    const next = f(validCostChecks(all[key]))
    if (!next) return
    const out: Record<string, CostCheck[]> = {}
    for (const [k, v] of Object.entries(all)) if (COST_KEY.test(k)) out[k] = validCostChecks(v)
    out[key] = validCostChecks(next)
    writeAtomic(join(dir, 'cost-checks.json'), `${JSON.stringify(out)}\n`)
  })
}

/** Applies one finished task to a tool's range calibration, read fresh (engine.ts learnRanges); null changes nothing. */
export function updateRanges(key: string, f: (r: RangeCals) => RangeCals | null, dir = home()): void {
  return locked(dir, 'ranges', () => {
    if (!/^[a-z-]{1,20}\|[a-z-]{1,20}$/.test(key)) return
    const all = readRangeFile(dir)
    const next = f(validRanges(all[key]))
    if (!next) return
    const tables: Record<string, RangeCals> = {}
    for (const [k, v] of Object.entries(all)) if (/^[a-z-]{1,20}\|[a-z-]{1,20}$/.test(k)) tables[k] = validRanges(v)
    tables[key] = next
    const learned = (r: RangeCals) => Object.values(r).reduce((n, c) => n + c.n, 0)
    const kept = Object.entries(tables).sort((a, b) => (a[0] === key ? -1 : b[0] === key ? 1 : learned(b[1]) - learned(a[1]))).slice(0, RANGE_TABLES)
    writeAtomic(join(dir, 'ranges.json'), `${JSON.stringify(Object.fromEntries(kept))}\n`)
  })
}

/** A tool's receipts that ended at or after `from` (<tool>-receipts.jsonl); lines that are not receipts are skipped. */
export function readReceipts(tool: AdapterTool, from: number, dir = home()): AdapterReceipt[] {
  let text = ''
  try {
    text = readFileSync(join(dir, `${tool}-receipts.jsonl`), 'utf8')
  } catch {
    return []
  }
  const out: AdapterReceipt[] = []
  for (const line of text.split('\n')) {
    if (!line.trim()) continue
    try {
      const r = validReceipt(JSON.parse(line))
      if (r && r.endedAt >= from) out.push({ ...r, tool: typeof r.tool === 'string' ? r.tool : tool })
    } catch {
      // a cut line: skipped
    }
  }
  return out
}

/** The ISO week a tool last gave its weekly note (weeks.json), or null. */
export function readNotedWeek(tool: AdapterTool, dir = home()): string | null {
  try {
    const w = JSON.parse(readFileSync(join(dir, 'weeks.json'), 'utf8'))[tool]
    return typeof w === 'string' && /^\d{4}-W\d{2}$/.test(w) ? w : null
  } catch {
    return null
  }
}

/** Keeps the week a tool gave its weekly note. */
export function writeNotedWeek(tool: AdapterTool, week: string, dir = home()): void {
  return locked(dir, 'weeks', () => {
    if (!/^\d{4}-W\d{2}$/.test(week)) return
    let all: Record<string, string> = {}
    try {
      const x = JSON.parse(readFileSync(join(dir, 'weeks.json'), 'utf8'))
      if (typeof x === 'object' && x !== null && !Array.isArray(x)) for (const [k, v] of Object.entries(x)) if (/^[a-z-]{1,20}$/.test(k) && typeof v === 'string' && /^\d{4}-W\d{2}$/.test(v)) all[k] = v
    } catch {
      all = {}
    }
    writeAtomic(join(dir, 'weeks.json'), `${JSON.stringify({ ...all, [tool]: week })}\n`)
  })
}

/**
 * `modelmancer forget`: what the command-line tools learned, as /mancer forget clears Claude Code's
 * (learned starts, lessons, recent work, watched tasks, the counts kept for sharing). Receipts and
 * recorded outcomes stay, as Claude Code keeps its receipts. The files removed, by name.
 */
export function forgetLearning(dir = home()): string[] {
  const out: string[] = []
  for (const name of ['learned.json', 'lessons.jsonl', 'recent.json', 'observe.json', 'route-picks.json']) {
    try {
      rmSync(join(dir, name))
      out.push(name)
    } catch {
      // not there
    }
  }
  return out
}

/** A tool's watched tasks and its observe-mode nudge (observe.json). */
export function readWatch(tool: AdapterTool, dir = home()): WatchMemory {
  try {
    return validWatch(JSON.parse(readFileSync(join(dir, 'observe.json'), 'utf8'))[tool])
  } catch {
    return emptyWatch()
  }
}

/** Applies a change to a tool's entry, read fresh; null changes nothing. Counts only, never text. */
export function updateWatch(tool: AdapterTool, f: (m: WatchMemory) => WatchMemory | null, dir = home()): void {
  return locked(dir, 'observe', () => {
    let all: Record<string, unknown> = {}
    try {
      const x = JSON.parse(readFileSync(join(dir, 'observe.json'), 'utf8'))
      if (typeof x === 'object' && x !== null && !Array.isArray(x)) all = x
    } catch {
      all = {}
    }
    const next = f(validWatch(all[tool]))
    if (!next) return
    const kept: Record<string, WatchMemory> = {}
    for (const [k, v] of Object.entries(all)) if (/^[a-z-]{1,20}$/.test(k)) kept[k] = validWatch(v)
    kept[tool] = next
    writeAtomic(join(dir, 'observe.json'), `${JSON.stringify(kept)}\n`)
  })
}

/** Route receipts kept (route-receipts.jsonl): the newest 500. */
export const ROUTE_RECEIPTS_KEPT = 500

/** The picks `modelmancer route` gave (route-receipts.jsonl), as stored; the command checks each. */
export function readRouteReceipts(dir = home()): unknown[] {
  let text = ''
  try {
    text = readFileSync(join(dir, 'route-receipts.jsonl'), 'utf8')
  } catch {
    return []
  }
  const out: unknown[] = []
  for (const line of text.split('\n')) {
    if (!line.trim()) continue
    try {
      out.push(JSON.parse(line))
    } catch {
      // a broken line is skipped
    }
  }
  return out
}

/** Keeps a pick `modelmancer route` gave (the newest 500, owner only): labels and numbers only. */
export function writeRouteReceipt(r: object, dir = home()): void {
  return locked(dir, 'route-receipts', () => {
    ensure(dir)
    const kept = [...readRouteReceipts(dir), r].slice(-ROUTE_RECEIPTS_KEPT)
    writeAtomic(join(dir, 'route-receipts.jsonl'), kept.map((x) => JSON.stringify(x)).join('\n') + '\n')
  })
}

/**
 * The real tasks finished in OpenCode, Gemini CLI and the proxy (short turns left out) and the picks
 * modelmancer route gave (in Antigravity or Kiro they are all there is), in the last 90 days: how many,
 * and when the first ended. When to ask about sharing (adapters/share.ts shareQuestion).
 */
export function realFinished(now: number, dir = home()): { count: number; firstAt: number | null } {
  const since = now - 90 * 86400_000
  const ats: number[] = []
  for (const r of readRouteReceipts(dir)) {
    const at = (r as { at?: unknown })?.at
    if (typeof at === 'number' && at > since && at <= now) ats.push(at)
  }
  for (const t of ['opencode', 'gemini-cli', 'proxy'] as const) for (const r of readReceipts(t, since, dir)) if (!r.short && r.endedAt <= now) ats.push(r.endedAt)
  return { count: ats.length, firstAt: ats.length ? Math.min(...ats) : null }
}

/** Tasks finished lately kept per repository in recent.json, as the plugin keeps them. */
export const RECENT_PER_REPO = 50

function recentAll(dir: string): WorkRef[] {
  try {
    const x = JSON.parse(readFileSync(join(dir, 'recent.json'), 'utf8'))
    return Array.isArray(x?.refs) ? x.refs.map(validWorkRef).filter((r: WorkRef | null): r is WorkRef => !!r) : []
  } catch {
    return []
  }
}

function keepRecent(list: WorkRef[], now: number, dir: string): void {
  const fresh = list.filter((r) => r.files.length && r.endedAt <= now && now - r.endedAt < LATER_REWORK_MS)
  const per: Record<string, number> = {}
  const out: WorkRef[] = []
  for (const r of [...fresh].sort((a, b) => b.endedAt - a.endedAt)) if ((per[r.repo] = (per[r.repo] ?? 0) + 1) <= RECENT_PER_REPO) out.push(r)
  writeAtomic(join(dir, 'recent.json'), `${JSON.stringify({ v: 1, refs: out.reverse() })}\n`)
}

/** The tasks finished lately in a repository (recent.json, the last 3 days), oldest first. */
export function readRecent(repo: string, now: number, dir = home()): WorkRef[] {
  return recentAll(dir).filter((r) => r.repo === repo && r.endedAt <= now && now - r.endedAt < LATER_REWORK_MS)
}

/** A finished task that changed files, for noticing rework (recent.json). Paths and labels only. */
export function addRecent(ref: WorkRef, now: number, dir = home()): void {
  return locked(dir, 'recent', () => {
    keepRecent([...recentAll(dir).filter((r) => !(r.tool === ref.tool && r.repo === ref.repo && r.id === ref.id && r.endedAt === ref.endedAt)), ref], now, dir)
  })
}

/** A task counted as reworked: dropped, so it is counted once. */
export function dropRecent(ref: WorkRef, now: number, dir = home()): void {
  return locked(dir, 'recent', () => {
    keepRecent(recentAll(dir).filter((r) => !(r.tool === ref.tool && r.repo === ref.repo && r.id === ref.id && r.endedAt === ref.endedAt)), now, dir)
  })
}

const validNudge = (x: unknown): NudgeMemory | null => {
  const n = x as Record<string, unknown> | null
  if (!n || typeof n !== 'object' || ![n.lastAt, n.ignored, n.snoozeUntil].every((v) => typeof v === 'number' && Number.isFinite(v) && v >= 0)) return null
  return { lastAt: n.lastAt as number, ignored: Math.min(3, n.ignored as number), snoozeUntil: n.snoozeUntil as number, pending: false }
}

/** A tool's fresh-session advice memory (nudges.json), or null before the first. */
export function readFreshNudge(tool: AdapterTool, dir = home()): NudgeMemory | null {
  try {
    return validNudge(JSON.parse(readFileSync(join(dir, 'nudges.json'), 'utf8'))[tool])
  } catch {
    return null
  }
}

/** Keeps a tool's fresh-session advice memory (nudges.json): times and a count only. */
export function writeFreshNudge(tool: AdapterTool, m: NudgeMemory, dir = home()): void {
  return locked(dir, 'nudges', () => {
    let all: Record<string, NudgeMemory> = {}
    try {
      const x = JSON.parse(readFileSync(join(dir, 'nudges.json'), 'utf8'))
      if (typeof x === 'object' && x !== null && !Array.isArray(x)) for (const [k, v] of Object.entries(x)) if (/^[a-z-]{1,20}$/.test(k) && validNudge(v)) all[k] = validNudge(v)!
    } catch {
      all = {}
    }
    const keep = validNudge(m) ?? freshNudgeMemory()
    writeAtomic(join(dir, 'nudges.json'), `${JSON.stringify({ ...all, [tool]: { lastAt: keep.lastAt, ignored: keep.ignored, snoozeUntil: keep.snoozeUntil } })}\n`)
  })
}

/** What the command-line tools last saw in the model tables (models.json), or null before the first look. */
export function readSeenModels(dir = home()): SeenModels | null {
  try {
    return validSeen(JSON.parse(readFileSync(join(dir, 'models.json'), 'utf8')))
  } catch {
    return null
  }
}

/** The Claude plan the person stated with `modelmancer plan` (plan.json), or null. */
export function readPlan(dir = home()): Plan | null {
  try {
    return validPlan(JSON.parse(readFileSync(join(dir, 'plan.json'), 'utf8'))?.plan)
  } catch {
    return null
  }
}

/** Keeps the stated plan; null clears it. A fixed label, never typed text. */
export function writePlan(plan: Plan | null, dir = home()): void {
  writeAtomic(join(dir, 'plan.json'), `${JSON.stringify({ v: 1, plan })}\n`)
}

export type SavedMode = 'on' | 'observe' | 'off'
const SAVED_MODES: readonly string[] = ['on', 'observe', 'off']

/** The mode chosen with `modelmancer on|observe|off` (mode.json), for OpenCode and Gemini CLI; null: none chosen. */
export function readMode(dir = home()): SavedMode | null {
  try {
    const m = JSON.parse(readFileSync(join(dir, 'mode.json'), 'utf8'))?.mode
    return SAVED_MODES.includes(m) ? (m as SavedMode) : null
  } catch {
    return null
  }
}

/** Keeps the chosen mode. A fixed word, never typed text. */
export function writeMode(mode: SavedMode, dir = home()): void {
  writeAtomic(join(dir, 'mode.json'), `${JSON.stringify({ v: 1, mode })}\n`)
}

/** The environment with the saved mode (envWithMode): a set MODELMANCER_MODE still wins. */
export function withSavedMode<E extends Record<string, string | undefined>>(env: E, dir = home()): E {
  return env.MODELMANCER_MODE ? env : envWithMode(env, readMode(dir))
}

/** Keeps what the tables held now (model ids only). */
export function writeSeenModels(m: SeenModels, dir = home()): void {
  writeAtomic(join(dir, 'models.json'), `${JSON.stringify({ seen: m.seen, fresh: m.fresh })}\n`)
}

/** The staged files' paths in a folder's repository (git diff --cached --name-only), or null when git cannot tell. */
export function stagedFiles(dir: string): string[] | null {
  try {
    const out = execFileSync('git', ['-C', dir, 'diff', '--cached', '--name-only'], { encoding: 'utf8', timeout: 3000, stdio: ['ignore', 'pipe', 'ignore'] })
    return out.split('\n').filter(Boolean).slice(0, 2000)
  } catch {
    return null
  }
}

/** Appends a receipt for a finished task. */
/** Lessons kept in lessons.jsonl: the last ones only (a learner reads each once, by its end time). */
export const LESSONS_KEPT = 500

/**
 * A finished Claude task's lesson (engine.ts lessonFor) for an outside learner: one line in
 * lessons.jsonl, the last LESSONS_KEPT kept. Hashed word features only, never the words.
 */
export function writeLesson(l: Lesson, dir = home()): void {
  return locked(dir, 'lessons', () => {
    const file = join(dir, 'lessons.jsonl')
    let lines: string[] = []
    try {
      lines = readFileSync(file, 'utf8').split('\n').filter(Boolean)
    } catch {}
    writeAtomic(file, `${[...lines, JSON.stringify(l)].slice(-LESSONS_KEPT).join('\n')}\n`)
  })
}

/** The lessons that ended after `after` (lessons.jsonl); lines that are not lessons are skipped. */
export function readLessons(after = 0, dir = home()): Lesson[] {
  let text = ''
  try {
    text = readFileSync(join(dir, 'lessons.jsonl'), 'utf8')
  } catch {
    return []
  }
  const out: Lesson[] = []
  for (const line of text.split('\n')) {
    try {
      const l = JSON.parse(line)
      if (l && typeof l === 'object' && typeof l.endedAt === 'number' && l.endedAt > after && typeof l.category === 'string') out.push(l as Lesson)
    } catch {}
  }
  return out
}

export function writeReceipt(r: AdapterReceipt, dir = home()): void {
  appendLine(join(dir, `${r.tool}-receipts.jsonl`), JSON.stringify(r))
}

/** The repository's name and its .modelmancer.json (team rules), from the working folder. */
export function repoFacts(cwd: string): RepoFacts {
  const dir = resolve(cwd)
  // The repository root: the nearest folder upwards with a .git entry, else the folder itself.
  let root = dir
  for (let d = dir; ; d = dirname(d)) {
    try {
      readFileSync(join(d, '.git'))
      root = d
      break
    } catch (e) {
      if ((e as { code?: string }).code === 'EISDIR') {
        root = d
        break
      }
    }
    if (dirname(d) === d) break
  }
  let teamRules: string | null = null
  try {
    teamRules = readFileSync(join(root, '.modelmancer.json'), 'utf8')
  } catch {
    // no team rules here
  }
  return { name: basename(root), files: null, teamRules }
}

const safeId = (id: string) => id.replace(/[^\w.-]/g, '').slice(0, 80) || 'default'

/** A conversation kept between hook runs, or null. */
export function readConversation(tool: AdapterTool, id: string, dir = home()): Conversation | null {
  try {
    const c = JSON.parse(readFileSync(join(dir, 'state', `${tool}-${safeId(id)}.json`), 'utf8')) as Conversation
    return c && c.version === 1 && typeof c.provider === 'string' ? c : null
  } catch {
    return null
  }
}

export function writeConversation(tool: AdapterTool, id: string, c: Conversation, dir = home()): void {
  writeAtomic(join(dir, 'state', `${tool}-${safeId(id)}.json`), JSON.stringify(c))
}

/** At most this much of the end of a file is read for sharing (a week of receipts is far less). */
const SHARE_READ_BYTES = 4 * 1024 * 1024

/** The files community sharing uses (adapters/share.ts), under ~/.modelmancer: owner only. */
export function shareIO(dir = home()): { read(name: string): string | null; write(name: string, text: string): void; newId(): string; locked<T>(name: string, f: () => T): T } {
  return {
    locked: (name, f) => locked(dir, name, f),
    read(name) {
      let fd: number | null = null
      try {
        fd = openSync(join(dir, basename(name)), 'r')
        const size = fstatSync(fd).size
        const length = Math.min(size, SHARE_READ_BYTES)
        const buf = new Uint8Array(length)
        readSync(fd, buf, 0, length, size - length)
        return new TextDecoder().decode(buf)
      } catch {
        return null
      } finally {
        if (fd !== null) closeSync(fd)
      }
    },
    write(name, text) {
      const file = join(dir, basename(name))
      writeAtomic(file, text)
      // The Claude Code plugin may have created it with the default mode: owner only again.
      chmodSync(file, 0o600)
    },
    newId: () => randomUUID(),
  }
}

// ---------------------------------------------------------------------------------------------
// Notes for the person from a tool whose server side cannot put them on screen (OpenCode): kept in
// <tool>-notes.json (the newest NOTES_KEPT, owner only) until something shows them once: OpenCode's
// TUI part as toasts (adapters/opencode/tui.ts), else the command line under week and receipt.
// Fixed texts and labels only, as the tool's log has them; never the person's words.

export const NOTES_KEPT = 20

export interface ToolNote {
  at: number
  text: string
  /** Shown already (as a toast or under a command's answer). */
  shown?: true
  /** The sharing question: remembered as asked when it is shown (adapters/share.ts markAsked). */
  ask?: true
}

export function readNotes(tool: AdapterTool, dir = home()): ToolNote[] {
  try {
    const x = JSON.parse(readFileSync(join(dir, `${tool}-notes.json`), 'utf8'))
    return Array.isArray(x?.notes)
      ? x.notes
          .filter((n: any) => n && typeof n.at === 'number' && Number.isFinite(n.at) && typeof n.text === 'string' && n.text.length <= 4000)
          .map((n: any) => ({ at: n.at, text: n.text, ...(n.shown === true ? { shown: true } : {}), ...(n.ask === true ? { ask: true } : {}) }))
          .slice(-NOTES_KEPT)
      : []
  } catch {
    return []
  }
}

function writeNotes(tool: AdapterTool, notes: ToolNote[], dir: string): void {
  ensure(dir)
  writeAtomic(join(dir, `${tool}-notes.json`), `${JSON.stringify({ v: 1, notes: notes.slice(-NOTES_KEPT) })}\n`)
}

/** Keeps a note to show; the same text still unshown is not kept twice. */
export function addNote(tool: AdapterTool, text: string, now: number, ask = false, dir = home()): void {
  return locked(dir, 'notes', () => {
    const notes = readNotes(tool, dir)
    if (notes.some((n) => !n.shown && n.text === text)) return
    writeNotes(tool, [...notes, { at: now, text, ...(ask ? { ask: true as const } : {}) }], dir)
  })
}

/**
 * The notes not shown yet (oldest first, at most `max`, the newest ones), marked shown now: whoever
 * calls this shows them. Read and written in one go, so two readers do not show a note twice.
 */
export function takeNotes(tool: AdapterTool, max = 5, dir = home()): ToolNote[] {
  return locked(dir, 'notes', () => {
    const notes = readNotes(tool, dir)
    const fresh = notes.filter((n) => !n.shown).slice(-max)
    if (!fresh.length) return []
    writeNotes(tool, notes.map((n) => (n.shown ? n : { ...n, shown: true as const })), dir)
    return fresh
  })
}

/** Whether a tool showed its welcome note (welcomed.json: the tools that did). */
export function readWelcomed(tool: AdapterTool, dir = home()): boolean {
  try {
    const x = JSON.parse(readFileSync(join(dir, 'welcomed.json'), 'utf8'))
    return Array.isArray(x?.tools) && x.tools.includes(tool)
  } catch {
    return false
  }
}

export function markWelcomed(tool: AdapterTool, dir = home()): void {
  return locked(dir, 'welcomed', () => {
    let tools: string[] = []
    try {
      const x = JSON.parse(readFileSync(join(dir, 'welcomed.json'), 'utf8'))
      if (Array.isArray(x?.tools)) tools = x.tools.filter((t: unknown): t is string => typeof t === 'string' && t.length <= 20).slice(0, 20)
    } catch {
      // none yet
    }
    if (!tools.includes(tool)) writeAtomic(join(dir, 'welcomed.json'), `${JSON.stringify({ v: 1, tools: [...tools, tool] })}\n`)
  })
}
