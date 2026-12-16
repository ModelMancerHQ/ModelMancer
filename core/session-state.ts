// What a conversation keeps (State, its Task, receipts), what it is read against (Env), and the
// prompt cache.

import type { Advice } from './advice'
import type { AgentJob, TaskRead } from './classify'
import type { CommunityDefaults, ReviewReason } from './community'
import { isShortTurn, type RangeCals } from './estimate'
import type { CheckHistory } from './failures'
import { inEnglish } from './german'
import { emptyLearned, type FeedbackReason, type Learned, type OutcomeSignals } from './learn'
import type { Ledger, Rates } from './ledger'
import { type Category, type Effort, EFFORTS, type Tier } from './models'
import type { PathRisk, PathRule, TeamRules } from './paths'
import { type Calibration, DEFAULT_LIMITS, effortRank, emptyCalibration, type Limits, type Option } from './planner'
import type { TeamPolicy } from './policy'
import type { Size, SizeRead } from './scope'
import type { FitVerdict } from './session-fit'
import type { SplitPlan } from './split'
import { clockTime } from './words'

export type Mode = 'observe' | 'on' | 'off'

/** Everything the engine needs from outside, read fresh by the adapter. */
export interface Env {
  now: number
  repo: string
  limits: Limits
  cal: Calibration
  learned: Learned
  team: TeamRules
  teamPaths: PathRule[]
  /** Pooled defaults shipped with the release (community learning), if any. */
  community?: CommunityDefaults | null
  /** The repository's tracked file paths (for the size of the area a task names), if known. */
  files?: readonly string[]
  /** Advice from an outside learner (ModelMancer Pro), applied within the safety rules (core/advice.ts). */
  advice?: Advice | null
  /** Team policy from a dashboard (through Pro): floors per path and kind of work, only ever more care. */
  policy?: TeamPolicy | null
  /** The person's finished tasks (receipts), for estimates from similar past tasks. */
  history?: readonly Receipt[]
  /** Who serves the models; similar tasks are only taken from the same provider. */
  provider?: string
  /** Tasks finished in earlier sessions (kept for LATER_REWORK_MS), to notice when their work needed fixing. */
  recent?: readonly FinishedRef[]
  /** Stretch mode: auto (near a limit that would run out before it resets), on, or off. */
  stretch?: 'auto' | 'on' | 'off'
  /** Trials of a cheaper start (on mode only, see trialWanted). off: nothing learned starts work cheaper either. */
  trials?: 'on' | 'off'
  /** The random source for trials, 0 to 1; injected so tests are deterministic. Without one, there are none. */
  rand?: () => number
  /** The spend log of this computer (core/ledger.ts): every session's spend next to the limit readings. */
  ledger?: Ledger
  /** The limit rates the spend log supports (ratesOf), if any. */
  rates?: Rates | null
  /** Our dollar figures times this match Claude Code's own cost estimate (1: they agree within 5%). */
  costScale?: number
  /** How this person's estimate ranges are calibrated (core/estimate.ts learnRange). */
  ranges?: RangeCals
  /**
   * Claude Code holds the effort of a running request until the person's next message: raised in the
   * middle, it would not run (DECISIONS.md). More effort is then said for the next message, and Claude is
   * asked in words to think the failure through now. A stronger model takes over at once everywhere.
   */
  effortWaits?: boolean
  /** The effort the running request is held at, while it runs (with effortWaits). */
  heldEffort?: Effort | null
}

export const defaultEnv = (now = 0): Env => ({ now, repo: 'unknown', limits: DEFAULT_LIMITS, cal: emptyCalibration(), learned: emptyLearned(), team: {}, teamPaths: [] })

export interface Usage {
  input: number
  output: number
  cacheRead: number
  cacheWrite: number
  usd: number
  requests: number
}

export const zeroUsage = (): Usage => ({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0, usd: 0, requests: 0 })

export interface Task {
  id: number
  startedAt: number
  text: string // first 200 chars of the person's own words, kept in memory only (for learning)
  /**
   * The vocabulary's bump for the text, read when the task started: set where the text itself is
   * not kept (the adapters keep this task without its text, cli/route.ts KeptTask). Absent: read from the text.
   */
  vocab?: number
  read: TaskRead
  category: Category
  /** Many items in an app, none seen by others or hard to undo: a helper's job, if it is app work (appHandoff). */
  many?: true
  /** Rung shift learned for this repo and category when the task started. */
  learnedShift: number
  /** Stretch mode: -1 when routine work should run one step cheaper to make a limit last (missing: 0). */
  stretch?: number
  /** Whether the cheaper step asked for (stretch mode, or a learned cheaper start) really made what ran cheaper (learn.ts levelOf). Settled when the task starts. */
  cheaper?: boolean
  /** A commit review was asked for; the reviewer's last line (REVIEW: CLEAN or ISSUES) is its verdict. */
  reviewPending?: boolean
  /** Why it was asked for (for learning where reviews pay off). */
  reviewReasons?: ReviewReason[]
  /** Rungs added after start: file risk and escalations. */
  pathRisk: PathRisk
  pathLabels: string[]
  escalations: number
  /** Lowest model after a "knowledge gap" escalation. */
  minTier: Tier | null
  /** The exact model the team chose for this kind of work, while it is the task's model (core/policy.ts modelFor). */
  teamModel?: string
  /** A trial of a cheaper start: this task alone starts one step below the usual one (learnedShift -1), to see whether that is enough. */
  trial?: true
  /** The person raised a cheaper start on the way (a pin, their own higher effort): it did not run cheaper throughout (noteLift). */
  lifted?: boolean
  /** It fixes files of an earlier task, which had to be done again (Receipt.redoes). */
  redoes?: { id: number; endedAt: number }
  phase: 'plan' | 'build'
  choice: Option | null
  rival: Option | null
  switches: number
  checks: Record<string, CheckHistory>
  filesChanged: string[]
  /** Files changed in a way that names none (a patch applied, a script that writes). */
  touched?: true
  /** How many of its requests ran at which model and effort ("opus medium"), where that can differ from the pick (Env.effortWaits). */
  ran?: Record<string, number>
  /** Directories touched this session before this task (novelty). */
  newAreas: number
  usage: Usage
  quotaAtStart: number | null
  signals: OutcomeSignals
  reminded: boolean
  /** How much work this is: from the words, the repository and Claude's own plan. */
  size: SizeRead
  /** The fit check when the task began (for the one warning if it gets worse, and calibration). */
  /** The person's own model and effort when the task was planned: its receipt compares against them, whatever /model says later. */
  base?: { tier: Tier; effort: Effort | null }
  fitAtStart: { verdict: FitVerdict; usd: [number, number] | null; requests?: [number, number] | null; percent?: [number, number] | null } | null
  fitWarned: boolean
  /** Helper agents started for this task (on mode), and how their work was judged. */
  helpers: HelperRun[]
  /** Helper agents started for this task, whoever picked their model (for learning about splits). */
  helpersUsed: number
  /** What the helper agents cost (USD at API prices); the main conversation's cost is in usage. */
  helperUsd: number
  /** Tokens the helper agents used (input, output and cache); with the main conversation's, the task's size band for community data. */
  helperTokens?: number
  /** Short hashes of the commits this task made (last few), kept only on this machine to see later whether they were undone. */
  commits?: string[]
  /** Automatic escalations: which kind, and for which check (to learn whether they fixed it). */
  escalationsBy: { kind: 'effort' | 'model'; check: string }[]
  /** The person corrected the pick during the task (m:wrong, a model pin). */
  corrected: boolean
  /** The kind of work an m:wrong note named for this task. */
  wrongCategory: Category | null
  /** The split suggested when the task began. */
  split: SplitPlan | null
  /** Read-only steps in a row in the main conversation, and the nudges already given. */
  readStreak: number
  /** A search helper that just reported: searching again right away, before any other step, counts against it. */
  redoWatch: string | null
  /** Nudges given: for reading on and on and for huge logs (how often), and for a copy of the conversation. Tasks kept by older versions say true or false. */
  nudged: { reads: number | boolean; log: number | boolean; copy?: boolean }
  /** Characters the read-only steps in a row brought in. */
  readChars?: number
}

/** A helper agent ModelMancer picked the model for, and how its work turned out. */
export interface HelperRun {
  id: string
  job: AgentJob
  category: Category
  /** The learned level shift it started with. */
  shift: number
  doneAt: number | null
  /** The helper's own id and its brief's first words, to match and check a report that comes later. In memory with the task. */
  agent?: string
  brief?: string
  /** bad: it failed, its report was empty or unfinished, the person objected right after, or the main conversation redid its search. */
  verdict: 'good' | 'bad' | null
}

/** The last finished task, kept briefly: work on the same files right after can show it went wrong. */
export interface FinishedRef {
  id: number
  category: Category
  shift: number
  size: Size
  files: string[]
  endedAt: number
  risky: boolean
  /** The repository it was done in (missing in refs kept by older versions: the current one). */
  repo?: string
}

export interface Receipt {
  id: number
  category: Category
  reasons: string[]
  chosen: string
  rival: string | null
  usage: Usage
  escalations: number
  outcome: 'good' | 'bad' | 'unknown'
  quotaUsed: number | null
  /** When the task started and ended (ms), and in which repository. */
  startedAt: number
  endedAt: number
  repo: string
  /** What the same requests would have cost on the person's own model and effort (USD). */
  baselineUsd: number
  baseline: string
  /** ModelMancer only watched (observe mode): the task ran on the person's own setting. */
  observed?: true
  /** For a watched task: what ModelMancer's pick would have cost (USD, API prices). */
  pickUsd?: number
  /** How big the task looked, how big it was: for calibrating the usage estimate. */
  size: Size
  files: number
  planSteps: number | null
  /** The cost estimate when the task began (API prices), to compare with the actual. */
  predictedUsd: [number, number] | null
  /** The request and weekly-limit estimates when the task began (to judge estimate accuracy). */
  predictedRequests?: [number, number] | null
  predictedPercent?: [number, number] | null
  /**
   * The share of the weekly limit the task used, from its cost (helpers included) and the limit
   * rate measured on this computer (core/ledger.ts); null while no rate is measured. quotaUsed is
   * only how far the limit moved while it ran, other sessions included.
   */
  percentUsed?: number | null
  /** What helper agents cost on top (USD at API prices); 0 when there were none. */
  helperUsd?: number
  /** A short turn (under SHORT_TURN_REQUESTS requests): kept for history, left out of learning. */
  short?: boolean
  /** Who served the models (anthropic, bedrock, vertex, ...), set by the adapter. */
  provider?: string
  /**
   * How the task was paid for: 'plan' (a subscription's included usage), 'credits' (usage
   * credits at API rates: past a plan's limit, or Fable where the plan sells it as credits) or
   * 'api' (per token: an API key or a cloud provider). Absent when the session did not say.
   */
  billing?: 'plan' | 'credits' | 'api'
  /** A good outcome backed only by a commit (no check, no word from the person): it teaches at half weight. */
  weak?: true
  /** Ran one step cheaper in stretch mode (its level is in `chosen`; learning keeps it apart from the normal start). */
  stretched?: true
  /** A cheaper start (stretch mode, or learned) really made it cheaper. Receipts from before 0.5.11 never say so. */
  cheaper?: true
  /** The person's own verdict, when given (👍/👎, m:good, m:bad), and the fixed reason they picked. */
  feedback?: 'up' | 'down'
  feedbackWhy?: FeedbackReason
  /** The commit review's verdict, when one ran. */
  review?: 'clean' | 'issues'
  /** What the signals alone would have said, when the person's verdict decided (for learning how good the guesses are). */
  guessed?: 'good' | 'bad' | 'unknown'
  /** The exact Claude model the tier meant when the task ran (models.ts MODEL_IDS.anthropic), so later models never inherit its result. */
  model?: string
  /** The repository's coarse codebase bucket (core/codebase.ts codebaseKey): a label, never a name or path. */
  codebase?: string
  /** Tokens helper agents used on top (input, output and cache); 0 or missing when there were none. */
  helperTokens?: number
  /** Whether the checks (tests, build, lint) passed at the end: missing when none ran. */
  checksAtEnd?: 'pass' | 'fail'
  /** The task ended in a commit. */
  committed?: true
  /** The level shift it ran at (levelOf): a label for community data. */
  shift?: number
  /** A trial of a cheaper start that really ran cheaper (absent: no). */
  trial?: true
  /** The earlier task whose files this one had to fix: its cost counts against what that task saved (core/report.ts weekSums). */
  redoes?: { id: number; endedAt: number }
  /** Before 0.5.11: the explore setting, since replaced by trials, swapped the pick for an equally rated one. */
  explored?: boolean
  /**
   * Commit hashes, only in this local receipt and never sent: on a later session start they are
   * looked up in the local git history to see whether the commits were undone within 7 days
   * (core/settle.ts). Dropped once settled.
   */
  commits?: string[]
  /** Set when the commits were checked: whether any was undone, and when. */
  undone?: boolean
  settledAt?: number
}

/**
 * A receipt as an older version stored it, completed: no `short` flag means it is judged by its
 * request count; no estimates or helper cost mean none were recorded.
 */
const isNum = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x)
const isRange = (x: unknown): boolean => Array.isArray(x) && x.length === 2 && x.every(isNum)
const USAGE_KEYS = ['input', 'output', 'cacheRead', 'cacheWrite', 'usd', 'requests'] as const

/**
 * A stored receipt made safe to show: a damaged or hand-edited one never breaks a report. What is
 * missing or of the wrong kind gets its empty value; null when it holds no usage at all.
 */
export function soundReceipt(x: unknown): Receipt | null {
  if (typeof x !== 'object' || x === null || Array.isArray(x)) return null
  const r = x as Record<string, any>
  if (typeof r.usage !== 'object' || r.usage === null) return null
  const fix: Record<string, unknown> = {}
  const keep = (k: string, good: boolean, empty: unknown) => {
    if (!good) fix[k] = empty
  }
  if (!USAGE_KEYS.every((k) => isNum(r.usage[k]))) fix.usage = { ...r.usage, ...Object.fromEntries(USAGE_KEYS.map((k) => [k, isNum(r.usage[k]) ? r.usage[k] : 0])) }
  keep('id', isNum(r.id), 0)
  keep('category', typeof r.category === 'string', 'unknown')
  keep('chosen', typeof r.chosen === 'string', 'unknown')
  keep('startedAt', isNum(r.startedAt), isNum(r.endedAt) ? r.endedAt : 0)
  keep('endedAt', isNum(r.endedAt), isNum(r.startedAt) ? r.startedAt : 0)
  keep('reasons', Array.isArray(r.reasons) && r.reasons.every((w: unknown) => typeof w === 'string'), Array.isArray(r.reasons) ? r.reasons.filter((w: unknown) => typeof w === 'string') : [])
  keep('outcome', ['good', 'bad', 'unknown'].includes(r.outcome), 'unknown')
  keep('escalations', isNum(r.escalations), 0)
  keep('quotaUsed', r.quotaUsed === null || isNum(r.quotaUsed), null)
  keep('rival', r.rival === null || typeof r.rival === 'string', null)
  keep('repo', typeof r.repo === 'string', '')
  keep('baseline', typeof r.baseline === 'string', '')
  keep('baselineUsd', isNum(r.baselineUsd), isNum(r.usage.usd) ? r.usage.usd : 0)
  keep('size', ['small', 'medium', 'large'].includes(r.size), 'medium')
  keep('files', isNum(r.files), 0)
  keep('planSteps', r.planSteps === null || isNum(r.planSteps), null)
  for (const k of ['predictedUsd', 'predictedRequests', 'predictedPercent']) keep(k, r[k] === null || (r[k] === undefined && k !== 'predictedUsd') || isRange(r[k]), null)
  for (const k of ['percentUsed', 'helperUsd', 'pickUsd']) keep(k, r[k] === undefined || (k === 'percentUsed' && r[k] === null) || isNum(r[k]), undefined)
  keep('redoes', r.redoes === undefined || (typeof r.redoes === 'object' && r.redoes !== null && isNum(r.redoes.id)), undefined)
  return normaliseReceipt((Object.keys(fix).length ? { ...r, ...fix } : r) as Receipt)
}

export function normaliseReceipt(r: Receipt): Receipt {
  if (r.short !== undefined && r.helperUsd !== undefined && r.predictedRequests !== undefined && r.predictedPercent !== undefined) return r
  return { ...r, short: r.short ?? isShortTurn(r.usage?.requests ?? 0), helperUsd: r.helperUsd ?? 0, predictedRequests: r.predictedRequests ?? null, predictedPercent: r.predictedPercent ?? null }
}

/**
 * What a finished task may teach. A short turn teaches no work estimate or step calibration, and
 * no cheaper start; but quality comes first, so a bad outcome always counts and still moves the
 * start up.
 */
export function teaches(r: Pick<Receipt, 'short' | 'outcome'>): { outcome: boolean; work: boolean } {
  const work = r.short !== true
  return { outcome: work || r.outcome === 'bad', work }
}

/** How a task was paid for, from how the session pays and what the task used. */
export function billingOf(limits: Limits, chosenTier: string | null): Receipt['billing'] {
  if (limits.billing === 'pay-per-use') return 'api'
  if (limits.billing !== 'subscription') return undefined
  if (limits.limitReached) return 'credits'
  if (chosenTier === 'fable' && limits.fable === 'credits') return 'credits'
  return 'plan'
}

export interface State {
  mode: Mode
  task: Task | null
  /** The Fable hint was given in this session (once a session is enough). */
  fableHinted?: true
  nextTaskId: number
  /** The person's own model and effort, as the engine resolved them on the last main request. */
  baseTier: Tier
  /** The session runs on a model that is in no table: nothing is changed, and the status line says so. */
  otherModel?: string | null
  baseEffort: Effort | null
  /** The own effort is a minimum the person stated for every model (`--effort`, the adapters' setting), not the level their model is set to. */
  effortIsMinimum?: true
  /** The model the main conversation actually ran on last. */
  currentTier: Tier | null
  lastMainRequestAt: number
  /** How long the main conversation's cache lives, once a cache write (or Claude Code) said so. */
  cacheTtlMs?: number | null
  /** When it runs out, where Claude Code said so; holds until the next request. */
  cacheUntil?: number | null
  justCompacted: boolean
  contextTokens: number
  /** Effort change for this message only (progress question, pace). */
  messageEffort: Effort | null
  messageEffortDelta: number
  pinTier: Tier | null
  pinEffort: Effort | null
  lastPromptAt: number
  touchedDirs: string[]
  unavailable: Tier[]
  /** Per helper agent: the model and effort chosen at spawn. */
  agents: Record<string, { tier: Tier; effort: Effort; job: AgentJob; category: Category }>
  receipts: Receipt[]
  quotaSamples: { at: number; weekly: number | null; fiveHour: number | null; weeklyResetsAt?: string; fiveHourResetsAt?: string }[]
  /** Notes waiting to be shown once (toasts). */
  notes: string[]
  errors: number
  /** The last finished task, for spotting rework of the same files soon after. */
  lastFinished: FinishedRef | null
  /** A finished task that turned out to need rework: the adapter learns from it, then clears it. */
  rework: FinishedRef | null
  /** Stretch mode was announced in this session (once, until it ends). */
  stretchTold?: boolean
}

export const initialState = (mode: Mode = 'observe'): State => ({
  mode,
  task: null,
  nextTaskId: 1,
  baseTier: 'opus',
  baseEffort: null,
  currentTier: null,
  lastMainRequestAt: 0,
  justCompacted: false,
  contextTokens: 0,
  messageEffort: null,
  messageEffortDelta: 0,
  pinTier: null,
  pinEffort: null,
  lastPromptAt: 0,
  touchedDirs: [],
  unavailable: [],
  agents: {},
  receipts: [],
  quotaSamples: [],
  notes: [],
  errors: 0,
  lastFinished: null,
  rework: null,
})

/** Work on the same files within this time, in a task that sounds like a fix, means the last one needed rework. */
export const REWORK_MS = 45 * 60_000

export const FIX_WORDS = /\b(fix(es|ed)?|broken|does ?n[o']?t work|not working|bug|regress\w*|revert)\b/i

/** Whether a request sounds like a fix (for rework: the same files again soon after a task). */
export const soundsLikeFix = (text: string): boolean => FIX_WORDS.test(inEnglish(text))

/**
 * How long the prompt cache lives after a request: an hour in the main conversation on a subscription
 * within its plan, five minutes on usage credits, an API key or a cloud provider, unless the person
 * chose otherwise (https://code.claude.com/docs/en/prompt-caching#cache-lifetime).
 */
export const CACHE_5M_MS = 5 * 60_000

export const CACHE_1H_MS = 60 * 60_000

/** From this many tokens the status line says until when the cache holds: below it a cold start costs little. */
export const CACHE_SHOW_TOKENS = 100_000

export const RAPID_MS = 20_000

export const stepEffort = (e: Effort, by: number): Effort => EFFORTS[Math.max(0, Math.min(EFFORTS.length - 1, effortRank(e) + by))]!

export function limitsFor(s: State, env: Env): Limits {
  const never = env.team.neverAuto ?? []
  return { ...env.limits, available: env.limits.available.filter((t) => !s.unavailable.includes(t) && !never.includes(t)) }
}

type CacheState = Pick<State, 'justCompacted' | 'lastMainRequestAt' | 'cacheTtlMs' | 'cacheUntil'>

type Paying = Pick<Limits, 'billing' | 'limitReached'>

/** How long this conversation's cache lives: what its last cache write said, else what the way of paying gives. */
export const cacheTtl = (s: Pick<State, 'cacheTtlMs'>, pay?: Paying): number => s.cacheTtlMs ?? (pay?.billing === 'subscription' && !pay.limitReached ? CACHE_1H_MS : CACHE_5M_MS)

/** When the cache runs out (ms), or null when nothing is cached. */
export function cacheEnds(s: CacheState, pay?: Paying): number | null {
  if (s.justCompacted || !s.lastMainRequestAt) return null
  return s.cacheUntil ?? s.lastMainRequestAt + cacheTtl(s, pay)
}

/** Is the prompt cache cold? Then the next request writes it again whatever runs, and a model switch costs nothing extra. */
export function cacheCold(s: CacheState, now: number, pay?: Paying): boolean {
  const end = cacheEnds(s, pay)
  return end === null || now > end
}

/** What Claude Code says of the cache (`$.session.usage()` promptCache), in place of our own reckoning until the next request. */
export function withCacheInfo(s: State, info: { ttl?: unknown; expiresAt?: unknown } | null | undefined): State {
  if (!info) return s
  const ttl = info.ttl === '1h' ? CACHE_1H_MS : info.ttl === '5m' ? CACHE_5M_MS : null
  const until = typeof info.expiresAt === 'number' && Number.isFinite(info.expiresAt) && info.expiresAt > 0 ? info.expiresAt : null
  return { ...s, ...(ttl ? { cacheTtlMs: ttl } : {}), ...(until ? { cacheUntil: until } : {}) }
}

/**
 * The status line's word on the cache while the person is away: until when a long conversation is
 * cheap to continue, or that it ran out. Null for a short one, or when nothing is cached.
 */
export function cacheNote(s: State, now: number, pay?: Paying): string | null {
  if (s.mode === 'off' || s.contextTokens < CACHE_SHOW_TOKENS) return null
  const end = cacheEnds(s, pay)
  if (end === null) return null
  return now <= end ? `cache until ${clockTime(end)}` : `cache expired, next message re-reads ${Math.round(s.contextTokens / 1000)}k tokens`
}
