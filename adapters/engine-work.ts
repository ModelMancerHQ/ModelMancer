// What the work tells: files changed, commands run, tools used, tokens and their cost, work done again.

import { type Lesson, reworkLesson } from '../core/advice'
import { judgeOutcome, type Learned } from '../core/learn'
import { type Effort, EFFORTS, MODEL_GENERATION } from '../core/models'
import { parseTeamRules } from '../core/paths'
import { CACHE_WRITE_1H_FACTOR } from '../core/planner'
import { priceAt, PROVIDER_IDS, type ProviderId, providerModel } from '../core/providers'
import { planStepsFrom } from '../core/scope'
import { commandFiles, commandSignals, fileRisk, type FinishedRef, LATER_REWORK_MS, learnFromRework, mentions, onCommand as engineCommand, onFileChange as engineFileChange, onMainTool as engineMainTool, onPlanTool as enginePlanTool, REWORK_MS, type Usage, writtenTtl } from '../core/session'
import type { OutcomeRecord } from './engine-finish'
import { allows, carryOn, RANK } from './engine-pick'
import { type AdapterTool, type Conversation, type Finished, num, type Settings } from './engine-state'

/**
 * A file the tool changed during the task. Only the path is kept, for team path rules; with the
 * settings, the plugin's own handling follows (core/session.ts onFileChange: the file's risk by
 * fileRisk, with an add-on's path rules; twelve files; its note), and the pick with it.
 */
// Rework, as in Claude Code (core/session.ts onFileChange, onCommand; hooks/learning.ts learnRework):
// a fix to a finished task's files soon after, or a check failing on a file it changed (and the
// current task did not), means that task went wrong after all. Its start hears a bad outcome
// (Claude), its model, effort and kind of work a failure (every provider), and Pro's learner a late
// lesson. Counted once. On mode only: observing, the tool's own model ran.

/** A finished task with the files it changed: the plugin's FinishedRef, plus where and on what it ran. */
export type WorkRef = FinishedRef & { repo: string; tool: AdapterTool; provider: ProviderId; model: string; effort: Effort }

const refKey = (r: WorkRef) => `${r.tool}|${r.repo}|${r.id}|${r.endedAt}`

const counted = (c: Conversation, r: WorkRef) => (c.reworked ?? []).includes(refKey(r))

/** A finished task's ref, when it changed files and made requests (the model and effort it ran on: the team's where it ran there). */
export function workRef(f: Finished, st: Settings, endedAt: number): WorkRef | null {
  const t = f.task
  if (!t.files?.length || !t.usage.requests) return null
  const p = t.pick
  const category = (p.category === 'follow-up' ? 'coding' : p.category) as FinishedRef['category']
  return { id: t.id, category, shift: p.learn?.level ?? 0, size: p.size, files: t.files.slice(-100), endedAt, risky: !!p.learn?.risky || !!p.risky, repo: st.repo.name, tool: st.tool, provider: p.provider, model: t.team?.model ?? p.model, effort: t.team?.effort ?? p.effort }
}

/** A ref read back from recent.json, or null. */
export function validWorkRef(x: unknown): WorkRef | null {
  if (typeof x !== 'object' || x === null) return null
  const r = x as Record<string, unknown>
  const ok = num(r.id) && typeof r.category === 'string' && num(r.shift) && Math.abs(r.shift as number) <= 3 && ['small', 'medium', 'large'].includes(r.size as string) && Array.isArray(r.files) && r.files.every((f) => typeof f === 'string') && num(r.endedAt) && typeof r.risky === 'boolean' && typeof r.repo === 'string' && typeof r.tool === 'string' && (PROVIDER_IDS as readonly string[]).includes(r.provider as string) && typeof r.model === 'string' && (EFFORTS as readonly string[]).includes(r.effort as string)
  return ok ? ({ ...r, files: (r.files as string[]).slice(-100) } as WorkRef) : null
}

/** The latest task finished lately in this repository (another session, another tool) that changed a file `hit` accepts. */
function laterRef(c: Conversation, st: Settings, now: number, hit: (f: string) => boolean): WorkRef | null {
  let best: WorkRef | null = null
  for (const r of st.recent ?? []) {
    if (r.repo !== st.repo.name || r.endedAt > now || now - r.endedAt >= LATER_REWORK_MS || counted(c, r)) continue
    if (r.files.some(hit) && (!best || r.endedAt > best.endedAt)) best = r
  }
  return best
}

/**
 * A rework found (Conversation.rework), for the adapter to learn from once: the outcome record (a
 * failure for that model, effort and kind of work), the late lesson for Pro's learner (Claude), and
 * the note. The conversation comes back without it, and remembers it was counted.
 */
export function takeRework(c: Conversation, now: number): { conversation: Conversation; rework: WorkRef | null; record: OutcomeRecord | null; lesson: Lesson | null; note: string | null } {
  const ref = c.rework
  if (!ref) return { conversation: c, rework: null, record: null, lesson: null, note: null }
  const { rework: _, ...rest } = c
  const conversation: Conversation = { ...rest, reworked: [...(c.reworked ?? []), refKey(ref)].slice(-50) }
  const record: OutcomeRecord = { v: 1, at: now, tool: ref.tool, provider: ref.provider, model: ref.model, effort: ref.effort, category: ref.category, outcome: 'failure' }
  const tool = (['opencode', 'proxy', 'gemini-cli', 'route'] as const).find((t) => t === ref.tool)
  const lesson = ref.provider === 'anthropic' ? { ...reworkLesson(ref, ref.repo, now, MODEL_GENERATION), ...(tool ? { tool } : {}) } : null
  return { conversation, rework: ref, record, lesson, note: `ModelMancer: task ${ref.id} (${ref.category}) needed fixing again: counted as not good enough` }
}

/** A Claude task that needed rework: its start level hears a bad outcome (the good it was first counted as stays), as in Claude Code. */
export function learnRework(ref: WorkRef, learned: Learned, now: number): Learned | null {
  return ref.provider === 'anthropic' ? learnFromRework(learned, ref.repo, ref, now) : null
}

export function onFileChanged(c: Conversation, path: string, root = '', st?: Settings, now?: number): Conversation {
  if (!c.task || !path) return c
  const base = root.replace(/\/+$/, '')
  const rel = base && path.startsWith(base + '/') ? path.slice(base.length + 1) : path
  const files = [...(c.task.files ?? []).filter((f) => f !== rel), rel].slice(-100)
  let next: Conversation = { ...c, task: { ...c.task, files } }
  if (!st) return next
  // A fix to the files of a task finished soon before (45 minutes), or in another session lately (3
  // days): that task needed rework, as in Claude Code (core/session.ts onFileChange).
  const at = now ?? c.task.startedAt
  if (st.mode === 'on' && c.task.fix && !c.rework) {
    const lf = c.lastFinished
    const soon = lf && at - lf.endedAt < REWORK_MS && lf.files.includes(rel) && !counted(c, lf) ? lf : null
    const later = soon ? null : laterRef(c, st, at, (f) => f === rel)
    if (soon) {
      const { lastFinished: _, ...rest } = next
      next = { ...rest, rework: soon }
    } else if (later) next = { ...next, rework: later }
    const fixes = soon ?? later
    if (fixes && next.task && !next.task.redoes) next = { ...next, task: { ...next.task, redoes: { id: fixes.id, endedAt: fixes.endedAt } } }
  }
  const risk = fileRisk(rel, parseTeamRules(st.repo.teamRules ?? '{}').pathRules, st.policy)
  return carryOn(next, st, now ?? c.task.startedAt, (s, env) => {
    const o = engineFileChange(s, rel, env, risk)
    return { ...o, context: allows(st, 'reminders') ? o.context : [] }
  })
}

/**
 * The agent wrote its to-do list (OpenCode's todowrite, Gemini CLI's write_todos: a `todos` array):
 * the plan's step count becomes the strongest evidence of the task's size, and the pick follows it,
 * as Claude Code reads TodoWrite (core/session.ts onPlanTool).
 */
export function onPlanList(c: Conversation, input: unknown, st: Settings, now: number): Conversation {
  const t = c.task
  if (!t?.kept) return c
  const was = t.kept.task.size.planSteps
  if (planStepsFrom('TodoWrite', input, was) === was) return c
  return carryOn(c, st, now, (s) => ({ state: enginePlanTool(s, 'TodoWrite', input), notes: [] }))
}

/** Read-only tools and huge outputs on a costly pick, as the plugin counts them (core/session.ts onMainTool). */
export interface MainTool {
  /** The tool only reads (files, searches, listings, the web). */
  readOnly: boolean
  /** The length of what it returned. */
  chars: number
  /** For a shell command: the command. */
  command?: string
}

/**
 * A tool ran in the main conversation: the plugin's read-streak and huge-output nudges (core/session.ts
 * onMainTool; a costly pick reading on and on, or a huge log, suggests a cheaper helper). The nudge
 * waits for the model in `context` (on mode, delegation on); otherwise it is only a note for the log.
 * The pick does not change.
 */
export function onMainTool(c: Conversation, r: MainTool, st: Settings, now?: number): Conversation {
  if (!c.task?.kept) return c
  return carryOn(
    c,
    st,
    now ?? c.task.startedAt,
    (s, env) => {
      const o = engineMainTool(s, r, env)
      if (!o.nudge) return { state: o.state, notes: [] }
      const what = o.nudge.includes('read-only steps') ? 'many read-only steps here' : 'huge command output here'
      return allows(st, 'delegation') ? { state: o.state, notes: [`ModelMancer: suggested a helper: ${what}`], context: [o.nudge] } : { state: o.state, notes: [`ModelMancer: would suggest a helper: ${what}`] }
    },
    false,
  )
}

/** Token counts of one request. */
export interface Tokens {
  input: number
  output: number
  cacheRead: number
  cacheWrite: number
  /** Of the cache writes, the ones kept for an hour, where the response says so (Anthropic). */
  cacheWrite1h?: number
}

/** A five-minute cache write costs this many times the input price at Anthropic (core/models.ts PRICES cacheWrite5m). */
export const CACHE_WRITE_5M_FACTOR = 1.25

/**
 * USD at the provider's list prices for the model that served the request (0 when unknown), as the
 * plugin prices a request (core/planner.ts requestCost): the price for that day and prompt size
 * (core/providers.ts priceAt: promotions that end, long-prompt prices such as Haiku's past 100K
 * tokens), and at Anthropic cache writes at 1.25x the input price, or 2x for the ones kept an hour.
 * Other providers bill no cache writes apart from input.
 */
export function costAt(provider: ProviderId, model: string, t: Tokens, at: number = Date.now()): number {
  const m = providerModel(provider, model)
  if (!m) return 0
  const p = priceAt(m, at, t.input + t.cacheRead + t.cacheWrite)
  const cached = p.cachedInput ?? p.input
  const hour = provider === 'anthropic' ? Math.max(0, Math.min(t.cacheWrite, t.cacheWrite1h ?? 0)) : 0
  const writes = provider === 'anthropic' ? (t.cacheWrite - hour) * p.input * CACHE_WRITE_5M_FACTOR + hour * p.input * CACHE_WRITE_1H_FACTOR : t.cacheWrite * p.input
  return (t.input * p.input + writes + t.cacheRead * cached + t.output * p.output) / 1e6
}

/**
 * One model request finished: its tokens count toward the current task. `scale`: where the tool's own
 * cost and ours drift apart, ours scaled to match (core/ledger.ts costScaleOf), as the plugin scales
 * its own to Claude Code's. `at`: when it was answered, from which its cache is warm.
 */
export function onUsage(c0: Conversation, served: string | null, t: Tokens | null, main = true, scale = 1, at?: number): Conversation {
  // The conversation's size is its own requests' prompt; a helper's request (main false) has its own context.
  const ttl = t ? writtenTtl({ cache_creation_input_tokens: t.cacheWrite, ephemeral_1h_input_tokens: t.cacheWrite1h }) : null
  const c = t && main ? { ...c0, contextTokens: t.input + t.cacheRead + t.cacheWrite, ...(at && served ? { lastRequestAt: at, served } : {}), ...(ttl ? { cacheTtlMs: ttl } : {}) } : c0
  if (!c.task) return c
  const u = c.task.usage
  const usd = t ? costAt(c.provider, served ?? c.task.pick.model, t) * (Number.isFinite(scale) && scale > 0 ? scale : 1) : 0
  const usage: Usage = { input: u.input + (t?.input ?? 0), output: u.output + (t?.output ?? 0), cacheRead: u.cacheRead + (t?.cacheRead ?? 0), cacheWrite: u.cacheWrite + (t?.cacheWrite ?? 0), usd: u.usd + usd, requests: u.requests + 1 }
  return { ...c, task: { ...c.task, usage } }
}

/**
 * A shell command the tool ran: its outcome signals as the plugin reads them (core/session.ts
 * commandSignals: a commit or push, a revert, a check passing). With the settings, the plugin's own
 * handling of checks follows (core/session.ts onCommand: retry, more effort, a stronger model, a
 * flaky check treated as debugging, or handing back to the person), and the pick with it. `output`:
 * what the command printed, read here to tell kinds of failure apart and never kept (only a short
 * hash of its error lines).
 */
export function onCommand(c0: Conversation, command: string, failed: boolean, st?: Settings, output = '', now?: number, root = ''): Conversation {
  if (!c0.task) return c0
  // Files written from the shell count as files changed, before the checks that ran after them, as in Claude Code.
  const c = commandFiles(command, failed).reduce((x, f) => onFileChanged(x, f, root, st, now), c0)
  if (!c.task) return c
  let next: Conversation = { ...c, task: { ...c.task, signals: commandSignals(c.task.signals, command, failed, output.slice(-20_000)) } }
  if (!st) return next
  // A check failing on a file an earlier task changed (and this one did not): that task went wrong,
  // as in Claude Code. What the command printed is read for file names only, never kept.
  const at = now ?? c.task.startedAt
  if (st.mode === 'on' && failed && !c.rework && output) {
    const mine = c.task.files ?? []
    const named = (f: string) => !mine.includes(f) && mentions(output.slice(-20_000), f)
    const lf = c.lastFinished
    const broke = lf && at - lf.endedAt < LATER_REWORK_MS && lf.files.some(named) && !counted(c, lf) ? lf : laterRef(c, st, at, named)
    if (broke) {
      if (broke === lf) {
        const { lastFinished: _, ...rest } = next
        next = rest
      }
      next = { ...next, rework: broke }
    }
  }
  return carryOn(next, st, at, (s, env) => engineCommand(s, command, failed, output.slice(-20_000), env))
}

/** The person changed the model themselves in the tool, mid-task, to a stronger one: an escalation. */
export function onManualModel(c: Conversation, model: string): Conversation {
  if (!c.task || !c.pick) return c
  const now = providerModel(c.provider, model)
  const was = providerModel(c.provider, c.pick.model)
  if (!now || !was || RANK(now.role) <= RANK(was.role)) return c
  const kept = c.task.kept
  return { ...c, task: { ...c.task, escalations: c.task.escalations + 1, ...(kept?.task.cheaper ? { kept: { ...kept, task: { ...kept.task, lifted: true } } } : {}) } }
}

/** A helper agent (subagent) was started for the current task. */
export function onHelper(c: Conversation): Conversation {
  return c.task ? { ...c, task: { ...c.task, helpers: c.task.helpers + 1 } } : c
}

/** Ends the open task (the session ended, or the conversation was dropped). */
export function finishOpen(c: Conversation): { conversation: Conversation; finished: Finished | null } {
  if (!c.task) return { conversation: c, finished: null }
  return { conversation: { ...c, task: null }, finished: { task: c.task, outcome: judgeOutcome(c.task.signals) } }
}
