// Splitting work before it starts. The main conversation runs on the person's model (often the
// strongest), and everything it reads stays in its context and is read again on every later
// request. Parts of a task that only read, run commands or review can often be done by a helper
// agent on a cheaper model, which reads in its own context and hands back a short report.
//
// At each new task this module splits the request into parts, labels each part's job the way
// helper briefs are labelled (classify.ts agentJob), and suggests a split only when:
//   - some part is an independent cheap job (read, terminal or review),
//   - the task is at least medium-sized,
//   - the cost check says the split saves at least MIN_SAVING,
//   - and the request does not lean on the conversation so far, or chain edits on the same code.
// Splitting never lowers the main conversation's own model; it only moves work out of it.
// Whether splits actually go well is for a learner to judge (advice.ts adviceSplit can switch the
// suggestion off for a kind and size of task).

import { type AgentJob, agentCategory } from './classify'
import type { Category, Tier } from './models'
import { rungAt, requestCost } from './planner'
import type { Size } from './scope'

export interface SplitPart {
  /** The part, as the person wrote it (cut to 120 characters). */
  text: string
  job: AgentJob
  category: Category
}

export interface SplitPlan {
  parts: SplitPart[]
  /** The parts suggested for helper agents. */
  helpers: SplitPart[]
  /** Expected saving on the helper parts (0-1). */
  saving: number
  /** The note attached beside the prompt for the model (on mode). */
  note: string
  /** One line for the person and the log. */
  line: string
}

export const MIN_SAVING = 0.25
const CHEAP_JOBS: readonly AgentJob[] = ['read', 'terminal', 'review']

/** Tokens a part typically brings into the context that does it (tool results, logs, files). */
const READS: Record<AgentJob, number> = { read: 30_000, terminal: 20_000, review: 25_000, decide: 15_000, build: 20_000 }
/** A helper's brief and its report back. */
const BRIEF = 1_500
const REPORT = 1_500
/** Requests a helper needs to do its part, and the main conversation's requests after the part. */
const HELPER_REQUESTS = 8
const LATER: Record<Size, number> = { small: 6, medium: 15, large: 35 }

/** Words that tie a request to the conversation so far: those parts cannot be handed off. */
const HISTORY = /\b(above|earlier|as (we )?(discussed|said|agreed|planned)|you (just|already)|that (error|output|issue|file|change)|the same|again|previous(ly)?|last (time|step|one))\b/i
const STEP = /\s*(?:;|\n+|\bthen\b|\bafterwards?\b|\band then\b|\bafter that\b|\bnext\b|\bfinally\b)\s*/i

/** The parts of a request: sentences, "then"-chains and list items. */
export function partsOf(text: string): string[] {
  const lines = text.split(/\n/).map((l) => l.replace(/^\s*(?:[-*•]|\d+[.)])\s+/, '').trim())
  const out: string[] = []
  for (const line of lines)
    for (const sentence of line.split(/(?<=[.!?])\s+(?=[A-Z])/))
      for (const piece of sentence.split(STEP)) {
        const p = piece.replace(/^[,\s]*(and\s+|also\s+)?/i, '').trim()
        if (p.split(/\s+/).length >= 3) out.push(p)
      }
  return out.slice(0, 12)
}

/** What the part would cost done here versus by a helper: the expected saving (0-1). */
export function splitSaving(job: AgentJob, main: Tier, size: Size, helper: Tier, tokens = 0): number {
  const t = Math.max(READS[job], tokens)
  const later = LATER[size]
  // Here: the part's tokens enter the context once and are re-read on every later request.
  const here = requestCost(main, { input: 0, cacheRead: 0, cacheWrite: t, output: 0 }) + later * requestCost(main, { input: 0, cacheRead: t, cacheWrite: 0, output: 0 })
  // Helper: reads the part in its own context over its own requests, then the main conversation
  // writes the brief and re-reads the short report.
  const helperCost =
    requestCost(helper, { input: BRIEF, cacheRead: 0, cacheWrite: t, output: REPORT }) +
    (HELPER_REQUESTS / 2) * requestCost(helper, { input: 0, cacheRead: t, cacheWrite: 0, output: 300 }) +
    requestCost(main, { input: 0, cacheRead: 0, cacheWrite: REPORT, output: BRIEF }) +
    later * requestCost(main, { input: 0, cacheRead: BRIEF + REPORT, cacheWrite: 0, output: 0 })
  return here > 0 ? Math.max(0, 1 - helperCost / here) : 0
}

export interface SplitInput {
  text: string
  category: Category
  size: Size
  /** The model the main conversation runs on. */
  main: Tier
  /** Models available here (a helper is never given one that is not). */
  available: readonly Tier[]
}

/** A split worth suggesting for a new task, or null. */
export function proposeSplit(i: SplitInput): SplitPlan | null {
  if (i.size === 'small' || i.category === 'small-edit') return null
  const parts: SplitPart[] = partsOf(i.text).map((p) => {
    const { job, read } = agentCategory(p)
    return { text: p.slice(0, 120), job, category: read.category }
  })
  if (!parts.length) return null
  const builds = parts.filter((p) => p.job === 'build')
  // Several edits chained on the same code: the parts depend on each other; keep them together.
  if (builds.length >= 3 && builds.length === parts.length) return null
  const helpers: SplitPart[] = []
  let saving = 0
  for (const p of parts) {
    if (!CHEAP_JOBS.includes(p.job) || HISTORY.test(p.text)) continue
    // A review of work done in this very task needs that work first; it is still a separate job.
    const helper = rungAt(p.category, 0).tier
    if (!i.available.includes(helper)) continue
    const s = splitSaving(p.job, i.main, i.size, helper)
    if (s < MIN_SAVING) continue
    helpers.push(p)
    saving = Math.max(saving, s)
  }
  if (!helpers.length) return null
  const list = helpers.map((p, n) => `${n + 1}) ${jobWord(p.job)}: "${p.text}"`).join('; ')
  const note =
    `ModelMancer split suggestion (cost-checked, about ${Math.round(saving * 100)}% cheaper for these parts): ${list}. ` +
    'Hand each of these parts to a helper agent with a complete brief (goal, scope, what to report back) and keep the rest here; ModelMancer picks the helper models. ' +
    'Skip the suggestion for any part that turns out to need this conversation\'s history or depends on edits made here first.'
  const line = `split: ${helpers.map((p) => jobWord(p.job)).join(' + ')} to helpers (~${Math.round(saving * 100)}% cheaper for those parts)`
  return { parts, helpers, saving, note, line }
}

const jobWord = (j: AgentJob) => (j === 'read' ? 'search/read' : j === 'terminal' ? 'run and report' : j)

// ---------------------------------------------------------------------------------------------
// Nudges during a task, beside a tool result in the main conversation: after a few read-only steps in
// a row (fewer when they bring in much text), again at twice as many, at most NUDGES times a task.

export const READ_STREAK = 6
/** Fewer steps count where they brought in this many characters (about 12k tokens). */
export const READ_STREAK_CHARS = 48_000
const HEAVY_STREAK = 3
export const NUDGES = 3
/** Read-only steps right after a search helper's report that mean it was not enough. */
export const REDO_STREAK = 5
/** Characters of command output that count as a huge log (about 10k tokens). */
export const HUGE_LOG = 40_000

/** Whether a streak of read-only steps is due a nudge, after `given` earlier ones in this task. */
export const streakDue = (steps: number, chars: number, given: number): boolean => given < NUDGES && (steps >= READ_STREAK * 2 ** given || (steps >= HEAVY_STREAK * 2 ** given && chars >= READ_STREAK_CHARS * 2 ** given))

/** What a suggestion in the middle of a task has to save: less than a split before it, since the work is under way and going on. */
export const MIN_NUDGE_SAVING = 0.1

/**
 * Whether as much again, done by a helper on `helper`, costs clearly less than here. A task that has
 * read this much is not small. On the same model a helper still saves where much is read: here it is
 * read again on every later request.
 */
export const worthHelper = (job: 'read' | 'terminal', main: Tier, size: Size, helper: Tier, chars: number): boolean => splitSaving(job, main, size === 'small' ? 'medium' : size, helper, chars / 4) >= MIN_NUDGE_SAVING

/** A copy of this conversation was sent for a job that did not need it. */
export function copyNudge(): string {
  return 'ModelMancer: that helper is a copy of this conversation: it carries everything read here and runs on the same model. For a search, a log or an inventory, start a named helper next time (Explore, or general-purpose) with a complete brief, so it can run on a cheaper model.'
}

/** `cheaper`: the helper would run on a cheaper model than this conversation; otherwise what it saves is the rereading. */
export function readStreakNudge(steps: number, cheaper = true): string {
  return `ModelMancer: ${steps} read-only steps in a row in this conversation. If more searching is needed, a new helper agent (not a copy of this conversation) can do it${cheaper ? ' on a cheaper model' : ''} and report back only what matters; everything read here is read again on every later request.`
}

export function hugeLogNudge(chars: number): string {
  return `ModelMancer: that output was about ${Math.round(chars / 4000)}k tokens and stays in this conversation. For further runs of it, a helper agent can run it and report only the failures.`
}

