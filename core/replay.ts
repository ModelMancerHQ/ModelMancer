// History replay (`/mancer replay`): what ModelMancer would have picked for the requests in a
// person's past Claude Code conversations on this machine, against what actually ran.
//
// Pure, like the rest of core/: the adapter reads the transcript files (only when the person runs
// the command; local only, nothing is sent) and hands their text here. Prompt text lives only in
// memory while a conversation is replayed through the same session engine the live plugin uses
// (classification, task boundaries, floors, the person's settings and team rules); what comes out,
// `ReplayTask`, holds numbers and labels only, never text, file names or paths.
//
// The transcript format is Claude Code's own and changes between versions, so the parser reads only
// a few fields and skips what it cannot read: a line that is not JSON, or a user or assistant line
// whose fields are missing or of the wrong type, is counted as skipped; lines of other types are
// ignored. Effort is read where the log records it (`effort`, newer versions) and is unknown
// otherwise.
//
// `replayTasks` is the reusable part (also for sharing a history summary later): parsed logs in,
// one record per task out, each with its ISO week and kind of work.

import { type Category, EFFORTS, type Effort, effortReadFactor, type Tier, tierOf } from './models'
import { isoWeek } from './community'
import { type OutcomeSignals } from './learn'
import { relativePath } from './paths'
import { effortRank, expectedOutput, requestCost, tierRank } from './planner'
import type { Size } from './scope'
import { applied, commandFiles, type Env, initialState, onClear, onCommand, onFileChange, onMainResponse, onPrompt, type State, type Task, type Receipt } from './session'

// ---------------------------------------------------------------------------------------------
// Parsing

export interface ReplayUsage {
  input: number
  output: number
  cacheRead: number
  cacheWrite: number
  /** The part of cacheWrite kept for an hour (priced at 2x input), when the transcript says. */
  cacheWrite1h?: number
}

/** One thing that happened in a conversation, in order. `prompt.text` is held in memory only. */
export type ReplayEvent =
  | { kind: 'prompt'; at: number; text: string }
  | { kind: 'response'; at: number; model: string; effort: Effort | null; usage: ReplayUsage }
  | { kind: 'file'; at: number; path: string }
  | { kind: 'command'; at: number; command: string; failed: boolean; output: string }

export interface ParsedLog {
  events: ReplayEvent[]
  /** Lines read (empty lines not counted), and lines skipped because they could not be read. */
  lines: number
  skipped: number
  /** The last folder name of the conversation's working directory (for learned starts), if any. */
  repo: string | null
}

const EDIT_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit'])
/** Lines the person did not type: commands and their output, reminders, notices, interruptions. */
const NOT_TYPED = /^\s*(<[a-z][\w-]*[\s>/]|Caveat:|\[Request interrupted|This session is being continued)/i

const obj = (x: unknown): x is Record<string, any> => !!x && typeof x === 'object' && !Array.isArray(x)
const num = (x: unknown) => (typeof x === 'number' && Number.isFinite(x) && x >= 0 ? x : 0)

/**
 * Reads one conversation's transcript (JSON Lines). `partialStart`: the text starts mid-file, so
 * its first line is cut and dropped without counting it as skipped.
 */
export function parseLog(text: string, opts: { partialStart?: boolean } = {}): ParsedLog {
  const events: ReplayEvent[] = []
  const responses = new Map<string, Extract<ReplayEvent, { kind: 'response' }>>()
  const bash = new Map<string, string>()
  let lines = 0
  let skipped = 0
  let repo: string | null = null
  const rows = text.split('\n')
  if (opts.partialStart) rows.shift()
  for (const raw of rows) {
    if (!raw.trim()) continue
    lines++
    let r: unknown
    try {
      r = JSON.parse(raw)
    } catch {
      skipped++
      continue
    }
    if (!obj(r) || typeof r.type !== 'string') {
      skipped++
      continue
    }
    if (r.type !== 'user' && r.type !== 'assistant') continue
    // Helper agents' own lines (older versions kept them in the same file): not the main conversation.
    if (r.isSidechain === true) continue
    const at = typeof r.timestamp === 'string' ? Date.parse(r.timestamp) : NaN
    const m = r.message
    if (!Number.isFinite(at) || !obj(m)) {
      skipped++
      continue
    }
    if (repo === null && typeof r.cwd === 'string' && r.cwd) repo = r.cwd.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || null
    const cwd = typeof r.cwd === 'string' ? r.cwd : ''
    if (r.type === 'user') {
      const c = m.content
      if (typeof c !== 'string' && !Array.isArray(c)) {
        skipped++
        continue
      }
      // Results of commands Claude ran: whether a check failed, for escalation and outcomes.
      if (Array.isArray(c)) {
        for (const b of c) {
          if (!obj(b) || b.type !== 'tool_result' || typeof b.tool_use_id !== 'string') continue
          const command = bash.get(b.tool_use_id)
          if (command === undefined) continue
          bash.delete(b.tool_use_id)
          const failed = b.is_error === true
          // Read for what its checks say (a failing test behind `| tail` fails nothing itself), never kept.
          const out = typeof b.content === 'string' ? b.content : Array.isArray(b.content) ? b.content.map((x: any) => (obj(x) && typeof x.text === 'string' ? x.text : '')).join('\n') : ''
          events.push({ kind: 'command', at, command, failed, output: out.slice(-2000) })
        }
      }
      // A request the person typed: not meta, not a summary, not a tool result, not a command.
      if (r.isMeta === true || r.isCompactSummary === true || r.isVisibleInTranscriptOnly === true || r.promptSource === 'system') continue
      if (typeof r.turnOrigin === 'string' && r.turnOrigin !== 'human') continue
      if (Array.isArray(c) && c.some((b) => obj(b) && b.type === 'tool_result')) continue
      const typed = typeof c === 'string' ? c : c.map((b) => (obj(b) && b.type === 'text' && typeof b.text === 'string' ? b.text : '')).join('\n')
      if (!typed.trim() || NOT_TYPED.test(typed)) continue
      events.push({ kind: 'prompt', at, text: typed })
      continue
    }
    // An answer of the main conversation: its model, effort and tokens. One answer can span several
    // lines (one per content block), with the same id: counted once, with its last usage.
    if (typeof m.model !== 'string' || !obj(m.usage)) {
      skipped++
      continue
    }
    const u = m.usage
    const made = obj(u.cache_creation) ? u.cache_creation : null
    const hour = num(made?.ephemeral_1h_input_tokens)
    const usage: ReplayUsage = { input: num(u.input_tokens), output: num(u.output_tokens), cacheRead: num(u.cache_read_input_tokens), cacheWrite: num(u.cache_creation_input_tokens), ...(hour ? { cacheWrite1h: hour } : {}) }
    const e = typeof r.effort === 'string' ? r.effort : r.perTurnEffort
    const effort = typeof e === 'string' && (EFFORTS as readonly string[]).includes(e) ? (e as Effort) : null
    const id = typeof m.id === 'string' ? m.id : typeof r.requestId === 'string' ? r.requestId : null
    const seen = id ? responses.get(id) : undefined
    if (seen) seen.usage = usage
    else {
      const ev = { kind: 'response' as const, at, model: m.model, effort, usage }
      if (id) responses.set(id, ev)
      events.push(ev)
    }
    if (Array.isArray(m.content)) {
      for (const b of m.content) {
        if (!obj(b) || b.type !== 'tool_use' || !obj(b.input)) continue
        const file = b.input.file_path ?? b.input.notebook_path
        if (EDIT_TOOLS.has(b.name) && typeof file === 'string') events.push({ kind: 'file', at, path: relativePath(file, cwd) })
        else if (b.name === 'Bash' && typeof b.input.command === 'string' && typeof b.id === 'string') bash.set(b.id, b.input.command)
      }
    }
  }
  return { events, lines, skipped, repo }
}

// ---------------------------------------------------------------------------------------------
// Replaying

/** What ran or would run: a model and effort; effort null where the log did not say. */
export interface ReplayPick {
  tier: Tier
  effort: Effort | null
}

/** One past task, replayed: numbers and labels only. */
export interface ReplayTask {
  /** ISO week of its start (`2026-W50`). */
  week: string
  startedAt: number
  /** Its last answer (or its start, without one). */
  endedAt: number
  minutes: number
  category: Category
  size: Size
  /** Under 8 requests (core/estimate.ts SHORT_TURN_REQUESTS), as in receipts. */
  short: boolean
  requests: number
  tokens: ReplayUsage
  /** What answered most of its requests, the exact model id most used (or null), and requests per `tier effort` (`opus ?` when effort is unknown). */
  ran: ReplayPick | null
  model: string | null
  ranMix: Record<string, number>
  /** What ModelMancer would have used for most of its requests. */
  pick: ReplayPick | null
  /** The pick against what ran: -1 lighter, 0 the same, 1 more care (models first, then effort where known). */
  direction: -1 | 0 | 1
  /** USD at API prices: what ran, from the logged tokens; what the pick would have cost (estimate). */
  usdRan: number
  usdPick: number
  /** Answers from a model ModelMancer has no prices for (not in usdRan or usdPick). */
  unpriced: number
  outcome: 'good' | 'bad' | 'unknown'
  signals: Pick<OutcomeSignals, 'negative' | 'positive' | 'committed' | 'reverted' | 'checksPassedAtEnd'> & { approved: boolean; escalations: number }
}

export interface ReplaySetup {
  /** The engine's settings for a conversation in this repository: the person's settings, team rules where they apply, learned starts. */
  envFor: (repo: string) => Env
  /** Leave out tasks that started before this (ms). */
  since?: number
}

interface Acc {
  id: number
  startedAt: number
  lastAt: number
  start: ReplayPick | null
  ran: Record<string, number>
  picked: Record<string, number>
  models: Record<string, number>
  tokens: ReplayUsage
  usdRan: number
  usdPick: number
  requests: number
  unpriced: number
}

const keyOf = (p: ReplayPick) => `${p.tier} ${p.effort ?? '?'}`
const fromKey = (k: string): ReplayPick => {
  const [tier, effort] = k.split(' ') as [Tier, string]
  return { tier, effort: effort === '?' ? null : (effort as Effort) }
}
const top = (mix: Record<string, number>): string | null => Object.entries(mix).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0]?.[0] ?? null

/** The pick against what ran: models first, then effort when both are known. */
export function directionOf(pick: ReplayPick | null, ran: ReplayPick | null): -1 | 0 | 1 {
  if (!pick || !ran) return 0
  const d = tierRank(pick.tier) - tierRank(ran.tier) || (pick.effort && ran.effort ? effortRank(pick.effort) - effortRank(ran.effort) : 0)
  return d < 0 ? -1 : d > 0 ? 1 : 0
}

/**
 * What one answered request would have cost on the pick: the same conversation, read as much more or
 * less as a task at that effort reads (effortReadFactor), with the output scaled by how much the pick
 * writes against what ran (ModelMancer's measured output per model and effort; medium where the log
 * has no effort), at API prices. An estimate.
 */
export function pickCost(pick: ReplayPick, ran: ReplayPick, u: ReplayUsage): number {
  const output = u.output * (expectedOutput(pick.tier, pick.effort ?? 'medium') / expectedOutput(ran.tier, ran.effort ?? 'medium'))
  const more = effortReadFactor(pick.effort ?? 'medium') / effortReadFactor(ran.effort ?? 'medium')
  // Scaled in dollars, not tokens: the prompt itself is as long as it was (Haiku's price depends on that).
  return requestCost(pick.tier, { ...u, output }) + requestCost(pick.tier, { ...u, output: 0 }) * (more - 1)
}

/**
 * Replays one parsed conversation through the session engine, as the live plugin would have seen
 * it: each typed request starts or continues a task the same way, each answer sets the person's
 * own model and effort (what ran) before the pick is asked for, file edits and command results
 * raise care and escalate. Returns one record per task. Pure; keeps no text.
 */
export function replayTasks(log: ParsedLog, setup: ReplaySetup): ReplayTask[] {
  const base = setup.envFor(log.repo ?? 'unknown')
  // Trials are never part of a replay: it shows what the rules pick.
  const envAt = (now: number): Env => ({ ...base, now, rand: undefined })
  const out: ReplayTask[] = []
  let s: State = initialState('on')
  let acc: Acc | null = null
  const close = (f: { task: Task; receipt: Receipt } | undefined) => {
    if (!f || !acc || acc.id !== f.task.id) return
    const a = acc
    acc = null
    if (setup.since !== undefined && a.startedAt < setup.since) return
    const ranKey = top(a.ran)
    const pickKey = top(a.picked)
    const ran = ranKey ? fromKey(ranKey) : null
    const pick = pickKey ? fromKey(pickKey) : a.start
    const sig = f.task.signals
    out.push({
      week: isoWeek(a.startedAt),
      startedAt: a.startedAt,
      endedAt: a.lastAt,
      minutes: Math.round(((a.lastAt - a.startedAt) / 60_000) * 10) / 10,
      category: f.task.category,
      size: f.task.size.size,
      short: f.receipt.short === true,
      requests: a.requests,
      tokens: a.tokens,
      ran,
      model: top(a.models),
      ranMix: a.ran,
      pick,
      direction: directionOf(pick, ran),
      usdRan: a.usdRan,
      usdPick: a.usdPick,
      unpriced: a.unpriced,
      outcome: f.receipt.outcome,
      signals: { negative: sig.negative, positive: sig.positive, committed: sig.committed, reverted: sig.reverted, checksPassedAtEnd: sig.checksPassedAtEnd, approved: sig.approved === true, escalations: f.task.escalations },
    })
  }
  for (const ev of log.events) {
    const env = envAt(ev.at)
    if (ev.kind === 'prompt') {
      const r = onPrompt(s, ev.text, env)
      // Old m:off or m:observe overrides do not stop the replay: it always asks what the pick would be.
      s = { ...r.state, mode: 'on', notes: [] }
      close(r.finished)
      if (r.kind === 'new-task' && s.task) {
        const a0 = applied(s, env)
        acc = { id: s.task.id, startedAt: ev.at, lastAt: ev.at, start: a0 ? { tier: a0.tier, effort: a0.effort } : null, ran: {}, picked: {}, models: {}, tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, usdRan: 0, usdPick: 0, requests: 0, unpriced: 0 }
      }
    } else if (ev.kind === 'response') {
      const tier = tierOf(ev.model)
      const mine = acc && s.task && acc.id === s.task.id ? acc : null
      if (!tier) {
        if (mine) mine.unpriced++
        continue
      }
      // What ran is the person's setting for this request, as the live plugin reads it per request.
      s = { ...s, baseTier: tier, baseEffort: ev.effort }
      const a = applied(s, env)
      const pick: ReplayPick = a ? { tier: a.tier, effort: a.effort } : { tier, effort: ev.effort }
      const ran: ReplayPick = { tier, effort: ev.effort }
      s = onMainResponse(s, tier, { input_tokens: ev.usage.input, output_tokens: ev.usage.output, cache_read_input_tokens: ev.usage.cacheRead, cache_creation_input_tokens: ev.usage.cacheWrite, ephemeral_1h_input_tokens: ev.usage.cacheWrite1h }, env, tier)
      s = { ...s, notes: [] }
      if (!mine) continue
      mine.requests++
      mine.lastAt = ev.at
      mine.tokens = { input: mine.tokens.input + ev.usage.input, output: mine.tokens.output + ev.usage.output, cacheRead: mine.tokens.cacheRead + ev.usage.cacheRead, cacheWrite: mine.tokens.cacheWrite + ev.usage.cacheWrite }
      mine.ran[keyOf(ran)] = (mine.ran[keyOf(ran)] ?? 0) + 1
      mine.picked[keyOf(pick)] = (mine.picked[keyOf(pick)] ?? 0) + 1
      const id = /^[a-z0-9.-]{3,60}$/.test(ev.model) ? ev.model : tier
      mine.models[id] = (mine.models[id] ?? 0) + 1
      mine.usdRan += requestCost(tier, ev.usage)
      mine.usdPick += pickCost(pick, ran, ev.usage)
    } else if (ev.kind === 'file') {
      s = onFileChange(s, ev.path, env).state
    } else {
      for (const f of commandFiles(ev.command, ev.failed)) s = onFileChange(s, f, env).state
      s = onCommand(s, ev.command, ev.failed, ev.output, env).state
    }
    s = { ...s, rework: null }
  }
  close(onClear(s, envAt(log.events.at(-1)?.at ?? 0)).finished)
  return out
}

/** Replayed tasks per ISO week and kind of work (the shape a history summary is built from). */
export function groupReplay(tasks: readonly ReplayTask[]): Record<string, Partial<Record<Category, ReplayTask[]>>> {
  const out: Record<string, Partial<Record<Category, ReplayTask[]>>> = {}
  for (const t of tasks) ((out[t.week] ??= {})[t.category] ??= []).push(t)
  return out
}

// ---------------------------------------------------------------------------------------------
// Summary

export interface ReplayKind {
  category: Category
  tasks: number
  short: number
  requests: number
  usdRan: number
  usdPick: number
  /** Tasks it would have given more care, or run lighter. */
  more: number
  lighter: number
  /** Requests per `tier effort`, what ran and what it would pick. */
  ran: Record<string, number>
  pick: Record<string, number>
}

export interface ReplaySummary {
  tasks: number
  short: number
  requests: number
  usdRan: number
  usdPick: number
  more: number
  lighter: number
  /** Tasks with at least one answer whose effort the log did not record. */
  effortUnknown: number
  unpriced: number
  weeks: number
  /** Kinds of work, most tasks first. */
  kinds: ReplayKind[]
}

export function summarizeReplay(tasks: readonly ReplayTask[]): ReplaySummary {
  const kinds = new Map<Category, ReplayKind>()
  const sum: ReplaySummary = { tasks: 0, short: 0, requests: 0, usdRan: 0, usdPick: 0, more: 0, lighter: 0, effortUnknown: 0, unpriced: 0, weeks: new Set(tasks.map((t) => t.week)).size, kinds: [] }
  for (const t of tasks) {
    const k = kinds.get(t.category) ?? { category: t.category, tasks: 0, short: 0, requests: 0, usdRan: 0, usdPick: 0, more: 0, lighter: 0, ran: {}, pick: {} }
    for (const x of [k, sum]) {
      x.tasks++
      x.short += t.short ? 1 : 0
      x.requests += t.requests
      x.usdRan += t.usdRan
      x.usdPick += t.usdPick
      x.more += t.direction > 0 ? 1 : 0
      x.lighter += t.direction < 0 ? 1 : 0
    }
    for (const [key, n] of Object.entries(t.ranMix)) k.ran[key] = (k.ran[key] ?? 0) + n
    if (t.pick && t.requests) k.pick[`${t.pick.tier} ${t.pick.effort ?? '?'}`] = (k.pick[`${t.pick.tier} ${t.pick.effort ?? '?'}`] ?? 0) + t.requests
    if (Object.keys(t.ranMix).some((key) => key.endsWith(' ?'))) sum.effortUnknown++
    sum.unpriced += t.unpriced
    kinds.set(t.category, k)
  }
  sum.kinds = [...kinds.values()].sort((a, b) => b.tasks - a.tasks || a.category.localeCompare(b.category))
  return sum
}

// ---------------------------------------------------------------------------------------------
// What to read: bounded work per run

/** At most this many conversations and bytes per run, newest first. */
export const REPLAY_MAX_FILES = 200
export const REPLAY_MAX_BYTES = 50 * 1024 * 1024
export const REPLAY_DAYS = 30
export const REPLAY_MAX_DAYS = 90

export interface LogFile {
  path: string
  size: number
  mtimeMs: number
}

export interface ReadPlan {
  /** What to read: whole files, or the newest part of the last one that fits (`offset` > 0). */
  reads: { path: string; offset: number; length: number }[]
  /** Conversations in the window that were left out because a cap was reached. */
  leftOut: number
  cappedFiles: boolean
  cappedBytes: boolean
}

/**
 * Which transcript files to read: changed within the window, newest first, at most `maxFiles` and
 * `maxBytes` in all; the file that crosses the byte cap is read from its end (its newest part).
 */
export function readPlan(files: readonly LogFile[], since: number, caps: { maxFiles?: number; maxBytes?: number } = {}): ReadPlan {
  const maxFiles = caps.maxFiles ?? REPLAY_MAX_FILES
  const maxBytes = caps.maxBytes ?? REPLAY_MAX_BYTES
  const inWindow = files.filter((f) => f.mtimeMs >= since && f.size > 0).sort((a, b) => b.mtimeMs - a.mtimeMs || a.path.localeCompare(b.path))
  const reads: ReadPlan['reads'] = []
  let left = maxBytes
  let cappedBytes = false
  for (const f of inWindow) {
    if (reads.length >= maxFiles) break
    if (left <= 0) {
      cappedBytes = true
      break
    }
    const length = Math.min(f.size, left)
    if (length < f.size) cappedBytes = true
    reads.push({ path: f.path, offset: f.size - length, length })
    left -= length
  }
  return { reads, leftOut: inWindow.length - reads.length, cappedFiles: inWindow.length > maxFiles && reads.length >= maxFiles, cappedBytes }
}

/** The arguments of `/mancer replay`: `all` for every project (default: this one) and a day window (default 30, at most 90); `bad`: the first word that is neither. */
export function replayArgs(args: readonly string[]): { all: boolean; days: number; bad?: string } {
  const bad = args.find((a) => !/^(all|everywhere|projects|days?|[1-9]\d{0,4}d?)$/i.test(a))
  if (bad !== undefined) return { all: false, days: REPLAY_DAYS, bad: bad.slice(0, 40) }
  const all = args.some((a) => /^(all|everywhere|projects)$/i.test(a))
  const n = args.map((a) => Number.parseInt(a, 10)).find((x) => Number.isFinite(x) && x > 0)
  return { all, days: Math.min(REPLAY_MAX_DAYS, Math.max(1, n ?? REPLAY_DAYS)) }
}

/** Claude Code's folder name for a project: its path with every character but letters and digits as `-`. */
export function projectFolderName(cwd: string): string {
  return cwd.replace(/[^A-Za-z0-9]/g, '-')
}
