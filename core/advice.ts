// Advice from an outside learner, and the lessons it learns from.
//
// ModelMancer records a lesson for each finished task: plain numbers and labels (what kind of
// task, how big, where it started, how it went, what it cost, what was predicted, how helper agents
// and escalations did), plus hashed word features. Never prompt text. A learner such as ModelMancer
// Pro reads the lessons through $.mancer.lessons, learns from them, and hands back advice as plain
// data through $.mancer.setAdvice: start levels, helper levels, how to escalate, where splitting
// pays, corrections for estimates, folders that need more care, and kinds of work.
//
// ModelMancer applies advice only inside its own rules, which live here in the open: a start or
// helper level never goes below the safety floor or more than two levels up, escalation stays
// between one and three automatic steps, a folder can only gain care, and the kinds-of-work hint
// never moves work out of a safety-floor category. Malformed or oversized advice is refused whole.

import type { AgentJob } from './classify'
import { type FeedbackReason, features, levelOf, NO_DOWNSHIFT, startOutcome } from './learn'
import { type Category, CATEGORIES, EFFORTS, type Effort } from './models'
import type { FinishedRef, Forecast, Receipt, Task } from './session'
import { comparedAs } from './session'

export interface Correction {
  /** Log-space shift of a range's middle (0: none). */
  bias: number
  /** Width factor for the range (1: as predicted). */
  widen: number
}

export interface Advice {
  version: 1
  /** Start-level shift per `${repo}|${category}|${size}` (preferred) or `${repo}|${category}`. */
  starts: Record<string, number>
  /** Level shift for helper agents per `${job}|${category}`. */
  helpers: Record<string, number>
  /** Per `${repo}|${category}`: automatic escalation steps, and whether to go to a stronger model first. */
  escalation: Record<string, { maxAuto: number; modelFirst: boolean }>
  /** Per `${category}|${size}`: false switches the split suggestion off there. */
  split: Record<string, boolean>
  /** Corrections per `${metric}|${category}|${size}` (metric: usd, requests, percent) and FORECAST_KEY. */
  predict: Record<string, Correction>
  /** Per `${repo}|${folder}`: why changes there need more care. */
  risky: Record<string, string>
  /** Per category: hashed word feature → weight towards that kind of work. */
  cats: Record<string, Record<string, number>>
  /** Lines for /mancer learned: what the learner changed and why. */
  explain: string[]
  /** Optional, per category: false where stretch mode went wrong too often (stretch is then skipped there). */
  stretch?: Partial<Record<Category, boolean>>
  /** Optional, per `${repo}|${folder}`: 'always' where commit reviews often found issues, 'skip' where they never do. */
  review?: Record<string, 'always' | 'skip'>
  /**
   * The levels below the usual start rest on tasks that really ran cheaper (Lesson.cheaper), or on a
   * team's budget. Without it they are not applied: a learner from before 0.5.11 learned them from
   * tasks that ran as usual.
   */
  cheaper?: true
}

export const FORECAST_KEY = 'forecast|all|weekly'
export const predictKey = (metric: 'usd' | 'requests' | 'percent', category: Category, size: string) => `${metric}|${category}|${size}`

const floorOf = (c: Category) => (NO_DOWNSHIFT.includes(c) ? 0 : -1)
/** Reviews and decisions keep at least their default level: they are where quality is checked. */
const helperFloor = (job: AgentJob, c: Category) => (job === 'review' || job === 'decide' ? 0 : floorOf(c))
const clamp = (x: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, Math.round(x)))

/** The advised start shift for a new task, within the floors; null without advice. */
export function adviceStart(a: Advice | null | undefined, repo: string, category: Category, size: string): number | null {
  const v = a?.starts[`${repo}|${category}|${size}`] ?? a?.starts[`${repo}|${category}`]
  return typeof v === 'number' ? clamp(v, a?.cheaper ? floorOf(category) : 0, 2) : null
}

/** The advised level shift for a helper agent, within the floors (0 without advice). */
export function adviceHelper(a: Advice | null | undefined, job: AgentJob, category: Category): number {
  const v = a?.helpers[`${job}|${category}`]
  return typeof v === 'number' ? clamp(v, a?.cheaper ? helperFloor(job, category) : 0, 2) : 0
}

export const DEFAULT_MAX_AUTO = 2

/** How to escalate repeated failures: one to three automatic steps; maybe a stronger model first. */
export function adviceEscalation(a: Advice | null | undefined, repo: string, category: Category): { maxAuto: number; modelFirst: boolean } {
  const v = a?.escalation[`${repo}|${category}`]
  return v ? { maxAuto: clamp(v.maxAuto, 1, 3), modelFirst: v.modelFirst === true } : { maxAuto: DEFAULT_MAX_AUTO, modelFirst: false }
}

/** Whether a split may be suggested for this kind and size of task (yes unless advised otherwise). */
export function adviceSplit(a: Advice | null | undefined, category: Category, size: string): boolean {
  return a?.split[`${category}|${size}`] !== false
}

const BIAS_LIMIT = 2.5
const WIDEN = [0.5, 5] as const

/** A predicted range [typical, high], corrected by how earlier predictions compared with what happened. */
export function applyCorrection(c: Correction | undefined, range: readonly [number, number]): [number, number] {
  const [lo, hi] = range
  if (!c || !(lo > 0) || !(hi >= lo)) return [lo, hi]
  const bias = Math.max(-BIAS_LIMIT, Math.min(BIAS_LIMIT, c.bias))
  const widen = Math.max(WIDEN[0], Math.min(WIDEN[1], c.widen))
  const mid = Math.sqrt(lo * hi) * Math.exp(bias)
  const half = Math.max(Math.log(hi / lo) / 2, 0.1) * widen
  return [mid * Math.exp(-half), mid * Math.exp(half)]
}

/** The weekly forecast with its pace corrected. */
export function correctedForecast(f: Forecast | null, c: Correction | undefined, now: number): Forecast | null {
  if (!f || !c || !(f.perHour > 0)) return f
  const [lo, hi] = applyCorrection(c, [f.perHour * 0.8, f.perHour * 1.25])
  const perHour = Math.sqrt(lo * hi)
  const runsOutAt = now + ((100 - f.used) / perHour) * 3600_000
  return { ...f, perHour, runsOutAt: !f.resetsAt || runsOutAt < f.resetsAt ? runsOutAt : null }
}

/** The folder a file belongs to, two levels deep ("src/billing" for src/billing/charge.ts); null at the root. */
export function folderOf(path: string): string | null {
  const parts = path.replace(/\\/g, '/').replace(/^\.\//, '').split('/').slice(0, -1).filter(Boolean)
  return parts.length ? parts.slice(0, 2).join('/').slice(0, 120) : null
}

/** Why a file needs more care, when the learner found that changes in its folder often needed rework. */
export function adviceRisk(a: Advice | null | undefined, repo: string, path: string): string | null {
  const dir = folderOf(path)
  return (dir && a?.risky[`${repo}|${dir}`]) || null
}

/** The kind of work the learned words point to for a text, when they are clearly sure. */
export function categoryHint(a: Advice | null | undefined, text: string): Category | null {
  if (!a) return null
  const f = features(text)
  if (!f.length) return null
  let best: string | null = null
  let top = 0
  let next = 0
  for (const [cat, table] of Object.entries(a.cats)) {
    let s = 0
    for (const k of f) s += table[k] ?? 0
    s /= Math.sqrt(f.length)
    if (s > top) {
      next = top
      top = s
      best = cat
    } else if (s > next) next = s
  }
  return best && top >= 1.5 && top - next >= 0.75 ? (best as Category) : null
}

/** The kind of work an m:wrong note names ("this was debugging"), if any. */
export function categoryInNote(note: string): Category | null {
  const m = note.toLowerCase().match(/\b(debugging|debug|security|architecture|design|review|reasoning|research|writing|docs|terminal|small edit|small-edit|read-only|coding|business|marketing|finance|legal|app step|app work)\b/)
  if (!m) return null
  const map: Record<string, Category> = { debug: 'debugging', design: 'architecture', docs: 'writing', 'small edit': 'small-edit', 'read-only': 'read', marketing: 'business', 'app step': 'apps', 'app work': 'apps' }
  return (map[m[1]!] ?? m[1]) as Category
}

// ---------------------------------------------------------------------------------------------
// Validation: advice is refused whole unless every part is well formed and bounded.

const num = (x: unknown, lo: number, hi: number) => typeof x === 'number' && Number.isFinite(x) && x >= lo && x <= hi
const record = (x: unknown, max: number, each: (k: string, v: any) => boolean) =>
  !!x && typeof x === 'object' && !Array.isArray(x) && Object.keys(x).length <= max && Object.entries(x as Record<string, unknown>).every(([k, v]) => k.length <= 200 && each(k, v))

export function validAdvice(x: unknown): x is Advice {
  const a = x as Advice
  if (!a || a.version !== 1) return false
  if (!record(a.starts, 5000, (_, v) => num(v, -1, 2))) return false
  if (!record(a.helpers, 300, (_, v) => num(v, -1, 2))) return false
  if (!record(a.escalation, 1000, (_, v) => !!v && num(v.maxAuto, 1, 3) && typeof v.modelFirst === 'boolean')) return false
  if (!record(a.split, 300, (_, v) => typeof v === 'boolean')) return false
  if (!record(a.predict, 600, (_, v) => !!v && num(v.bias, -BIAS_LIMIT, BIAS_LIMIT) && num(v.widen, WIDEN[0], WIDEN[1]))) return false
  if (!record(a.risky, 2000, (_, v) => typeof v === 'string' && v.length <= 200)) return false
  if (!record(a.cats, 20, (k, t) => (CATEGORIES as readonly string[]).includes(k) && record(t, 3000, (f, w) => f.length <= 8 && num(w, -3, 3)))) return false
  if (a.stretch !== undefined && !record(a.stretch, 20, (k, v) => (CATEGORIES as readonly string[]).includes(k) && typeof v === 'boolean')) return false
  if (a.review !== undefined && !record(a.review, 2000, (k, v) => k.length <= 300 && (v === 'always' || v === 'skip'))) return false
  if (a.cheaper !== undefined && a.cheaper !== true) return false
  return Array.isArray(a.explain) && a.explain.length <= 40 && a.explain.every((l) => typeof l === 'string' && l.length <= 200)
}

/**
 * What the learner says about reviewing a commit of these files: 'always' if any folder needs it,
 * 'skip' only if every folder was found never to need one, else null (the rules decide).
 */
export function adviceReview(a: Advice | null | undefined, repo: string, files: readonly string[]): 'always' | 'skip' | null {
  if (!a?.review || !files.length) return null
  const verdicts = [...new Set(files.map(folderOf).filter((d): d is string => !!d))].map((d) => a.review![`${repo}|${d}`])
  if (verdicts.includes('always')) return 'always'
  return verdicts.length && verdicts.every((v) => v === 'skip') ? 'skip' : null
}

// ---------------------------------------------------------------------------------------------
// Lessons: what a finished task teaches, as plain data for a learner.

export interface Lesson {
  /** A short turn (under SHORT_TURN_REQUESTS requests): a learner should not calibrate on it. */
  short?: true
  /** The task, and when and where it ended. */
  id: number
  repo: string
  endedAt: number
  category: Category
  size: 'small' | 'medium' | 'large'
  /** The start-level shift the task began with. */
  startShift: number
  outcome: 'good' | 'bad' | 'unknown'
  /** Main conversation and helper agents, USD at API prices; requests; share of the weekly limit. */
  usd: number
  helperUsd: number
  requests: number
  quotaUsed: number | null
  /** Risky signals or risky files (never a reason to try a cheaper start). */
  risky: boolean
  /** How sure the rules were of the kind of work (0-1), and whether the person corrected the pick. */
  confidence: number
  corrected: boolean
  /** The kind of work an m:wrong note named, if any. */
  wrongCategory: Category | null
  escalations: number
  /** Each automatic escalation, and whether the check behind it passed by the end of the task. */
  escalationsBy: { kind: 'effort' | 'model'; helped: boolean }[]
  /** Helper agents whose model ModelMancer chose, and how their work was judged (null: no signal). */
  helpers: { job: AgentJob; category: Category; shift: number; verdict: 'good' | 'bad' | null; cheaper?: true }[]
  /** Helper agents started for the task, whoever chose their model. */
  helpersUsed: number
  /** Folders of the files the task changed (two levels deep). */
  folders: string[]
  /** What was predicted when the task began: [typical, high]. */
  predicted: { usd: [number, number] | null; requests: [number, number] | null; percent: [number, number] | null }
  /** Hashed word features of the request (the vocabulary's, never the words). */
  features: string[]
  /** The models the task ran with (models.ts MODEL_GENERATION). */
  generation: string
  /** A late lesson: this earlier task's files needed fixing again soon after, so it went wrong after all. */
  rework?: true
  /** A good outcome backed only by a commit (no check run, no word from the person): it teaches at half weight. */
  weak?: true
  /** Ran one step cheaper in stretch mode: `startShift` is that level; the normal start is one higher. */
  stretched?: true
  /** A cheaper start (stretch mode, or learned) really made it cheaper. Lessons from before 0.5.11 never say so: theirs ran the usual model and effort. */
  cheaper?: true
  /** A trial of a cheaper start (core/session.ts): `startShift` is that level; the normal start is the usual one. */
  trial?: true
  /** Since 0.8.0: an ordinary task a trial could have been (not risky, not large, no extra care asked): its cost may be compared. */
  alike?: true
  /** What a cheaper start that was raised on the way says about that level, where it differs from `outcome` (core/learn.ts startOutcome). */
  startOutcome?: 'bad' | 'unknown'
  /** Before 0.5.11: the explore setting swapped its pick; a good one teaches at half weight. */
  explored?: true
  /** The person's own verdict and its fixed reason, and the commit review's, when there was one. */
  feedback?: 'up' | 'down'
  feedbackWhy?: FeedbackReason
  review?: 'clean' | 'issues'
  /** The exact model and effort the task ran at, the tool (always Claude Code here) and the codebase bucket, for per-model learning. */
  model?: string
  effort?: Effort
  /** The tool it ran in: claude-code here; OpenCode's and the proxy's lessons (lessons.jsonl) name theirs. */
  tool?: 'claude-code' | 'opencode' | 'proxy' | 'gemini-cli' | 'route'
  codebase?: string
}

export function lessonOf(t: Task, r: Receipt, generation: string): Lesson {
  const started = startOutcome(t, r.outcome)
  return {
    id: t.id,
    repo: r.repo,
    endedAt: r.endedAt,
    category: t.category,
    size: t.size.size,
    startShift: levelOf(t), // the level it really started at
    ...(t.cheaper ? { cheaper: true as const } : {}),
    outcome: r.outcome,
    ...(r.weak ? { weak: true as const } : {}),
    ...(r.stretched ? { stretched: true as const } : {}),
    ...(r.trial ? { trial: true as const } : {}),
    ...(comparedAs(t) ? { alike: true as const } : {}),
    ...(started !== r.outcome && started !== 'good' ? { startOutcome: started } : {}),
    ...(r.explored ? { explored: true as const } : {}),
    ...(r.feedback ? { feedback: r.feedback } : {}),
    ...(r.feedbackWhy ? { feedbackWhy: r.feedbackWhy } : {}),
    ...(r.review ? { review: r.review } : {}),
    usd: r.usage.usd,
    helperUsd: t.helperUsd,
    requests: r.usage.requests,
    quotaUsed: r.quotaUsed,
    risky: t.read.risky || t.pathRisk !== 'normal',
    confidence: t.read.confidence,
    corrected: t.corrected,
    wrongCategory: t.wrongCategory,
    escalations: t.escalations,
    escalationsBy: t.escalationsBy.map((e) => ({ kind: e.kind, helped: t.checks[e.check]?.runs.at(-1)?.passed === true })),
    helpers: t.helpers.map((h) => ({ job: h.job, category: h.category, shift: h.shift, verdict: h.verdict, ...(h.shift < 0 ? { cheaper: true as const } : {}) })),
    helpersUsed: t.helpersUsed,
    folders: [...new Set(t.filesChanged.map(folderOf).filter((d): d is string => !!d))].slice(0, 20),
    predicted: { usd: t.fitAtStart?.usd ?? null, requests: t.fitAtStart?.requests ?? null, percent: t.fitAtStart?.percent ?? null },
    features: features(t.text).slice(0, 400),
    generation,
    ...(r.short ? { short: true } : {}),
    ...(r.model ? { model: r.model, tool: 'claude-code' as const } : {}),
    ...(r.model && typeof r.chosen === 'string' && EFFORTS.includes(r.chosen.split(' ')[1] as Effort) ? { effort: r.chosen.split(' ')[1] as Effort } : {}),
    ...(r.codebase ? { codebase: r.codebase } : {}),
  }
}

/** The late lesson for a task whose files needed fixing again soon after it ended. */
export function reworkLesson(ref: FinishedRef, repo: string, now: number, generation: string): Lesson {
  return {
    id: ref.id,
    repo,
    endedAt: now,
    category: ref.category,
    size: ref.size,
    startShift: ref.shift,
    ...(ref.shift < 0 ? { cheaper: true as const } : {}),
    outcome: 'bad',
    usd: 0,
    helperUsd: 0,
    requests: 0,
    quotaUsed: null,
    risky: ref.risky,
    confidence: 1,
    corrected: false,
    wrongCategory: null,
    escalations: 0,
    escalationsBy: [],
    helpers: [],
    helpersUsed: 0,
    folders: [...new Set(ref.files.map(folderOf).filter((d): d is string => !!d))].slice(0, 20),
    predicted: { usd: null, requests: null, percent: null },
    features: [],
    generation,
    rework: true,
  }
}
