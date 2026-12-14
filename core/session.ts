// The session engine: one State per conversation. Adapters feed it events (a prompt, a file
// edit, a check result, a model response, a compaction) and ask it what the next request should
// use. Pure: every function takes a state and returns a new one. No I/O, no clock reads (the
// adapter passes `now`).

import { agentCategory, type AgentJob, kindOf, type MessageKind, ownWords, parseOverrides, readTask, type TaskRead } from './classify'
import { commitHashOf } from './settle'
import { type CheckHistory, checkKey, failureFingerprint, failureKind, nextStep } from './failures'
import { communityPrior, type CommunityDefaults, type ReviewReason, startShift } from './community'
import { type FeedbackReason, type Learned, emptyLearned, judgeOutcome, NO_DOWNSHIFT, outcomeWeight, type OutcomeSignals, REASON_LABEL, REASONS_FOR, shiftFor, vocabBump } from './learn'
import { type Advice, adviceEscalation, adviceHelper, adviceRisk, adviceSplit, adviceStart, applyCorrection, categoryHint, categoryInNote, predictKey } from './advice'
import { HUGE_LOG, hugeLogNudge, proposeSplit, READ_STREAK, readStreakNudge, type SplitPlan } from './split'
import { type Category, type Effort, EFFORTS, LADDERS, PRICES, type Tier, tierOf } from './models'
import { type PathRisk, type PathRule, higherRisk, riskOf, rungBumpFor, type TeamRules } from './paths'
import { effortFloorFor, policyFloors, reachableTier, type TeamPolicy, teamModelFor } from './policy'
import { calibrated, emptyWork, estimate, isShortTurn, quantile, type RangeCals, recordWork, type WorkHistory } from './estimate'
import { blendRange, similarTasks } from './similar'
import { areaTerms, filesInArea, planStepsFrom, type Size, type SizeRead, sizeOf } from './scope'
import { activeHours, activeShare, type Ledger, rateFor, type Rates, taskPercent } from './ledger'
import { autoTiers, type Calibration, costOf, DEFAULT_LIMITS, describe, effortRank, emptyCalibration, equallyFine, type Limits, maxEffort, maxTier, minEffort, neighbourIn, type Option, plan, requestCost, rival, rungAt, type Situation, tierRank } from './planner'
import { SECOND_OPINION_DEFAULTS } from './second'
import { pickLabel } from './words'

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
  /** Explore (opt-in, on mode only): now and then start on an equally fine neighbour of the pick (see exploreWanted). */
  explore?: 'on' | 'off'
  /** The random source for explore, 0 to 1; injected so tests are deterministic. Without one, nothing is explored. */
  rand?: () => number
  /** The spend log of this computer (core/ledger.ts): every session's spend next to the limit readings. */
  ledger?: Ledger
  /** The limit rates the spend log supports (ratesOf), if any. */
  rates?: Rates | null
  /** Our dollar figures times this match Claude Code's own cost estimate (1: they agree within 5%). */
  costScale?: number
  /** How this person's estimate ranges are calibrated (core/estimate.ts learnRange). */
  ranges?: RangeCals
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

const zeroUsage = (): Usage => ({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0, usd: 0, requests: 0 })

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
  /** Rung shift learned for this repo and category when the task started. */
  learnedShift: number
  /** Stretch mode: -1 when routine work runs one step cheaper to make a limit last (missing: 0). */
  stretch?: number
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
  /** Explore drew this task (at its start): plan it on an equally fine neighbour while that stays safe. */
  exploreDrawn?: boolean
  /** The neighbour the task runs on now in place of the pick (explore), or null once the swap no longer holds. */
  explore?: { tier: Tier; effort: Effort } | null
  /** The task ran on an explored neighbour (at least at its start): its outcome is marked as explored. */
  explored?: boolean
  phase: 'plan' | 'build'
  choice: Option | null
  rival: Option | null
  switches: number
  checks: Record<string, CheckHistory>
  filesChanged: string[]
  /** Directories touched this session before this task (novelty). */
  newAreas: number
  usage: Usage
  quotaAtStart: number | null
  signals: OutcomeSignals
  reminded: boolean
  /** How much work this is: from the words, the repository and Claude's own plan. */
  size: SizeRead
  /** The fit check when the task began (for the one warning if it gets worse, and calibration). */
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
  nudged: { reads: boolean; log: boolean }
}

/** A helper agent ModelMancer picked the model for, and how its work turned out. */
export interface HelperRun {
  id: string
  job: AgentJob
  category: Category
  /** The learned level shift it started with. */
  shift: number
  doneAt: number | null
  /** bad: it failed, the person objected right after, or the main conversation redid its search. */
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
  /** The explore setting swapped the pick for this task (absent: no). */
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
  baseEffort: Effort | null
  /** The model the main conversation actually ran on last. */
  currentTier: Tier | null
  lastMainRequestAt: number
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
const FIX_WORDS = /\b(fix(es|ed)?|broken|does ?n[o']?t work|not working|bug|regress\w*|revert)\b/i
/** Whether a request sounds like a fix (for rework: the same files again soon after a task). */
export const soundsLikeFix = (text: string): boolean => FIX_WORDS.test(text)

/** The prompt cache lives five minutes: after that the next request rewrites it anyway. */
export const CACHE_TTL_MS = 5 * 60 * 1000
const RAPID_MS = 20_000
const DELIBERATE_MS = 3 * 60 * 1000

const stepEffort = (e: Effort, by: number): Effort => EFFORTS[Math.max(0, Math.min(EFFORTS.length - 1, effortRank(e) + by))]!

function limitsFor(s: State, env: Env): Limits {
  const never = env.team.neverAuto ?? []
  return { ...env.limits, available: env.limits.available.filter((t) => !s.unavailable.includes(t) && !never.includes(t)) }
}

/** Is the prompt cache cold (so a model switch costs nothing extra)? */
export function cacheCold(s: State, now: number): boolean {
  return s.justCompacted || !s.lastMainRequestAt || now - s.lastMainRequestAt > CACHE_TTL_MS
}

/** The rung index the task aims at right now. */
/** The level a task really starts at: its learned start, one step lower in stretch mode. */
export const levelOf = (t: Pick<Task, 'learnedShift' | 'stretch'>): number => t.learnedShift + (t.stretch ?? 0)

export function rungIndex(t: Task, env: Env): number {
  // A floor category (after a flaky check or a second opinion) never keeps a cheaper learned start.
  const learned = NO_DOWNSHIFT.includes(t.category) ? Math.max(0, levelOf(t)) : levelOf(t)
  const idx = baseRung(t.read, learned + (t.vocab ?? vocabBump(env.learned, t.text))) + rungBumpFor(t.pathRisk) + t.escalations
  return Math.max(0, Math.min(idx, LADDERS[t.category].length - 1))
}

/**
 * The reading's rung after a learned, vocabulary or advised shift. A cheaper shift lowers only the
 * base, never below rung 0 and never on risky work; safety steps (risky paths, escalations) go on top.
 */
function baseRung(read: TaskRead, shift: number): number {
  return shift < 0 && read.risky ? read.bump : Math.max(0, read.bump + shift)
}

/** Plans (or re-plans) the main conversation's model and effort for the current task. */
export function planTask(s: State, env: Env): State {
  const t = s.task
  if (!t) return s
  const limits = limitsFor(s, env)
  const target = rungAt(t.category, rungIndex(t, env))
  const floor = maxTier(s.baseTier, t.minTier ?? s.baseTier)
  const situation = {
    category: t.category,
    current: cacheCold(s, env.now) ? null : s.currentTier ?? s.baseTier,
    contextTokens: s.contextTokens,
    floor,
    limits,
    cal: env.cal,
    allowMax: t.read.thinkMax,
  }
  let chosen = plan(target, situation)
  // Hold the model within a task: at most one switch beyond the start, unless an escalation asks.
  // Holding re-plans on the held model, so effort, quality and cost stay consistent with it.
  if (chosen && t.choice && chosen.tier !== t.choice.tier && t.switches >= 1 && !t.minTier) {
    const held = t.choice.tier
    chosen = plan(target, { ...situation, floor: held, limits: { ...limits, available: [held] } }) ?? t.choice
  }
  // Nothing fits the constraints (an escalation floor above what is allowed): keep the last choice.
  chosen = chosen ?? t.choice
  // The team's model for this kind of work (an admin adopted it from the team's verdict): it takes
  // the place of ModelMancer's own model, even a cheaper one, at the effort this rung needs. Not
  // once an escalation asked for a stronger model (a failing check steps up as always), not where
  // the plan cannot use it (Fable on credits, a model this provider does not offer), and on risky
  // work only when it is no weaker than ModelMancer's own choice. Path rules and floors still raise
  // it afterwards (applied).
  const teamId = teamModelFor(env.policy, t.category)
  const teamTier = teamId ? tierOf(teamId) : null
  let teamModel: string | undefined
  if (teamId && teamTier && !(t.minTier && tierRank(t.minTier) > tierRank(teamTier))) {
    const risky = t.read.risky || t.pathRisk === 'risky' || t.pathRisk === 'critical'
    const team = plan(target, { ...situation, floor: teamTier, limits: { ...limits, available: limits.available.filter((x) => x === teamTier) } })
    if (team && (!risky || !chosen || tierRank(team.tier) >= tierRank(chosen.tier))) {
      chosen = team
      teamModel = teamId
    }
  }
  // Explore (opt-in): a task explore drew at its start runs on an equally fine neighbour of the
  // pick for as long as that stays within every safety rule (exploreSwap); otherwise as usual.
  const swap = t.exploreDrawn && chosen && !teamModel ? exploreSwap(s, t, chosen, target, situation, env) : null
  if (swap) chosen = swap
  const alt = chosen ? rival(chosen, target, situation) : null
  const switches = t.choice && chosen && chosen.tier !== t.choice.tier ? t.switches + 1 : t.switches
  const explore = swap ? { tier: swap.tier, effort: swap.effort } : null
  return { ...s, task: { ...t, choice: chosen, rival: alt, switches, teamModel, ...(t.exploreDrawn ? { explore, explored: !!t.explored || !!swap } : {}) } }
}

// ---------------------------------------------------------------------------------------------
// Explore (the `explore` setting, off by default)
//
// So that shared outcomes do not only confirm the rules, explore now and then starts a task on a
// different pick that the rules rate equally fine. "Equally fine" is the planner's own tie band
// (planner.equallyFine): every option that reaches the task's quality target and costs within 10%
// of the cheapest that does; `plan` takes the best of the band. The alternative is the neighbour of
// the pick inside that band (planner.neighbourIn): the same model one effort step away, or the next
// model at the same effort. It never applies:
//   - outside on mode (observe and off change nothing), or with a pinned model or effort;
//   - to the safety kinds of work (NO_DOWNSHIFT: security, debugging, architecture, reasoning,
//     orchestration), risky readings or risky files, or a "think as hard as you can" request;
//   - when the rules are unsure of the kind of work (confidence below the second opinion's threshold);
//   - after an escalation (a failing check steps up as usual, and the swap ends there);
//   - where the team's model for the kind of work applies;
//   - above the cost of the person's own setting, below their model (the planner's floor), below
//     their explicit higher effort, or below any effort floor or team-rule floor.

/** How often a task that may be explored is: one in ten. */
export const EXPLORE_RATE = 0.1

/** Whether a new task may be explored at all: its reading and the setting, before any draw. */
export function explorable(s: Pick<State, 'mode' | 'pinTier' | 'pinEffort'>, env: Pick<Env, 'explore' | 'rand'>, read: TaskRead): boolean {
  if (env.explore !== 'on' || s.mode !== 'on' || typeof env.rand !== 'function' || s.pinTier || s.pinEffort) return false
  return !NO_DOWNSHIFT.includes(read.category) && !read.risky && !read.thinkMax && read.confidence >= SECOND_OPINION_DEFAULTS.threshold
}

/**
 * How much a finished task's good outcome counts towards a cheaper start: half when it is weak
 * (backed only by a commit) or explored (it ran on a neighbour of its level's pick, so it must not
 * move the start down faster than a normal task would). A bad outcome always counts fully.
 */
export function learnWeight(r: Pick<Receipt, 'weak' | 'explored'>): number {
  return r.weak || r.explored ? 0.5 : 1
}

/** The draw for a new task: explorable, and the random source falls under EXPLORE_RATE. */
export function exploreWanted(s: Pick<State, 'mode' | 'pinTier' | 'pinEffort'>, env: Pick<Env, 'explore' | 'rand'>, read: TaskRead): boolean {
  return explorable(s, env, read) && env.rand!() < EXPLORE_RATE
}

/** The neighbour a drawn task runs on now, or null when any rule above says no (then the pick stands). */
export function exploreSwap(s: State, t: Task, chosen: Option, target: { tier: Tier; effort: Effort }, situation: Situation, env: Env): Option | null {
  if (s.mode !== 'on' || s.pinTier || s.pinEffort) return null
  if (NO_DOWNSHIFT.includes(t.category) || t.read.risky || t.read.thinkMax || t.pathRisk === 'risky' || t.pathRisk === 'critical') return null
  if (t.read.confidence < SECOND_OPINION_DEFAULTS.threshold || t.escalations > 0 || t.minTier) return null
  const alt = neighbourIn(chosen, equallyFine(target, situation))
  if (!alt) return null
  // Never above the cost of the person's own setting, priced the same way.
  if (alt.cost > costOf(s.baseTier, s.baseEffort ?? 'medium', situation).cost + 1e-12) return null
  if (tierRank(alt.tier) < tierRank(situation.floor)) return null
  if (s.baseEffort && effortRank(s.baseEffort) > effortRank('medium') && effortRank(alt.effort) < effortRank(s.baseEffort)) return null
  const floor = effortFloorFor(t.category, env.team.effortFloor, env.policy)
  if (floor && effortRank(alt.effort) < effortRank(floor)) return null
  const pf = policyFloors(env.policy, t.filesChanged)
  if (pf.tier && tierRank(alt.tier) < tierRank(reachableTier(pf.tier, env.limits))) return null
  if (pf.effort && effortRank(alt.effort) < effortRank(pf.effort)) return null
  return alt
}

// ---------------------------------------------------------------------------------------------
// Status line


/**
 * The optional cost suffix (` · ~$0.40`): the typical work-based estimate made when the current
 * task began (core/estimate.ts, through fitCheck). Empty when there is no task or no estimate: a
 * number is never invented.
 */
export function costSuffix(s: State): string {
  const usd = s.task?.fitAtStart?.usd?.[0]
  return typeof usd === 'number' && Number.isFinite(usd) && usd > 0 ? ` · ~$${usd.toFixed(2)}` : ''
}

export interface Applied {
  tier: Tier
  effort: Effort
  /** Readable reasons for the status line and log. */
  reasons: string[]
  line: string
  /** The exact model to request, where the team chose one for this kind of work and the tier is still its own. */
  modelId?: string
}

/** What the next main-conversation request should use, or null to leave it alone. */
export function applied(s: State, env: Env): Applied | null {
  if (s.mode === 'off') return null
  const t = s.task
  let tier: Tier = s.baseTier
  let effort: Effort = s.baseEffort ?? 'medium'
  const reasons: string[] = []
  // The team's model, while the policy in force still names it (an admin may turn it off mid-task).
  const teamModel = t?.teamModel && teamModelFor(env.policy, t.category) === t.teamModel ? t.teamModel : null
  if (t?.choice) {
    // The person's own model is a floor for ModelMancer's choice; the team's model replaces both.
    tier = teamModel ? t.choice.tier : maxTier(t.choice.tier, s.baseTier)
    effort = t.choice.effort
    if (teamModel) reasons.push(`team's model for ${t.category}`)
    reasons.push(...t.read.reasons)
    if (t.pathLabels.length) reasons.push(`touches ${t.pathLabels.slice(0, 2).join(', ')}`)
    if (t.escalations) reasons.push(`escalated ${t.escalations}x`)
    // Think high, type low: plan one effort level above the build level, same model.
    if (t.phase === 'plan') {
      effort = minEffort(stepEffort(effort, 1), t.choice.tier === 'fable' ? 'high' : 'xhigh')
      reasons.push('planning')
    }
    const floor = effortFloorFor(t.category, env.team.effortFloor, env.policy)
    if (floor) effort = maxEffort(effort, floor)
    if (t.pathRisk === 'critical' || t.pathRisk === 'risky' || t.read.risky) effort = maxEffort(effort, 'high')
    // The team's floors for the files this task touches: at least this model and effort.
    const pf = policyFloors(env.policy, t.filesChanged)
    if (pf.tier) {
      const floorTier = reachableTier(pf.tier, env.limits)
      if (tierRank(floorTier) > tierRank(tier)) tier = floorTier
    }
    if (pf.tier || pf.effort) reasons.push(`team rule ${pf.matched[0]}`)
  }
  // Per message: progress questions go low; pace nudges by one step, never under risky floors.
  if (s.messageEffort) effort = s.messageEffort
  else if (s.messageEffortDelta) {
    const risky = !!t && (t.read.risky || t.pathRisk === 'critical' || t.pathRisk === 'risky')
    const nudged = stepEffort(effort, s.messageEffortDelta)
    effort = risky ? maxEffort(nudged, 'high') : maxEffort(nudged, 'low')
    if (effortRank(nudged) > effortRank('xhigh') && !t?.read.thinkMax) effort = 'xhigh'
  }
  // The floors hold for every message: a status question or a quick reply may continue the work.
  if (t?.choice) {
    const floor = effortFloorFor(t.category, env.team.effortFloor, env.policy)
    if (floor) effort = maxEffort(effort, floor)
    if (t.pathRisk === 'critical' || t.pathRisk === 'risky' || t.read.risky) effort = maxEffort(effort, 'high')
    const pf = policyFloors(env.policy, t.filesChanged)
    if (pf.effort) effort = maxEffort(effort, pf.effort)
  }
  // The person's explicit higher effort is respected.
  if (s.baseEffort && effortRank(s.baseEffort) > effortRank('medium') && !s.messageEffort) effort = maxEffort(effort, s.baseEffort)
  if (env.limits.maxEffort) effort = minEffort(effort, env.limits.maxEffort)
  if (s.pinTier) {
    tier = s.pinTier
    reasons.unshift(`pinned ${s.pinTier}`)
  }
  if (s.pinEffort) {
    effort = s.pinEffort
    reasons.unshift(`pinned ${s.pinEffort}`)
  }
  const idle = !reasons.length
  if (idle) reasons.push('no task yet')
  const modelId = teamModel && !s.pinTier && tierOf(teamModel) === tier ? teamModel : undefined
  // Explore swapped the pick for an equally fine neighbour, and it is what runs now (a floor that
  // raised this request, such as a team rule on a file just changed, means it is not).
  const exploring = s.mode === 'on' && !s.pinTier && !s.pinEffort && !!t?.explore && t.choice?.tier === t.explore.tier && t.choice?.effort === t.explore.effort && tier === t.explore.tier && effort === t.explore.effort
  // Before a task there is no pick to show yet, only the mode.
  const line = idle ? `${s.mode === 'on' ? 'on' : 'watching'} · no task yet` : `${pickLine(s, tier, effort)} · ${reasons.slice(0, 2).join(', ')}${exploring ? ' · explore' : ''}`
  return { tier, effort, reasons, line, ...(modelId ? { modelId } : {}) }
}

const cap = (x: string) => x.charAt(0).toUpperCase() + x.slice(1)

/**
 * A note about a change of pick. In on mode it was made: "ModelMancer: npm test failed again → more
 * effort (Opus high)". Watching (observe mode) nothing changes, so it says what it would do and how
 * to let it: "ModelMancer (watching): npm test failed again; it would add effort (Opus high). /mancer
 * on lets it."
 */
export function changeNote(s: Pick<State, 'mode'>, what: string, done: string, would: string): string {
  return s.mode === 'observe' ? `ModelMancer (watching): ${what}; it would ${would}. /mancer on lets it.` : `ModelMancer: ${what} → ${done}`
}

/**
 * The pick as the status line shows it. The app's own picker sits beside the line and keeps showing
 * the person's setting, so the line speaks only of this request: "this request: Opus high", or
 * "this request: your setting" when nothing changes. In observe mode nothing is changed, so it
 * says what it would use: "would use Opus high", or "would keep Opus medium (your setting)".
 */
export function pickLine(s: State, tier: Tier, effort: Effort): string {
  const sent = `${cap(tier)} ${effort}`
  // "your setting" only when it is known to be the same; an unknown effort may differ.
  const same = tier === s.baseTier && s.baseEffort !== null && effort === s.baseEffort
  if (s.mode === 'observe') return same ? `would keep ${sent} (your setting)` : `would use ${sent}`
  return `this request: ${same ? 'your setting' : sent}`
}

// ---------------------------------------------------------------------------------------------
// Events

export interface PromptResult {
  state: State
  /** The prompt with m: overrides removed (empty when it held only overrides). */
  text: string
  kind: MessageKind
  /** Blocks to attach beside the prompt for the model (reminders), in "on" mode. */
  context: string[]
  /** One-line notes for the person. */
  notes: string[]
  /** Set when the person typed m:wrong. */
  wrong?: { note: string }
  /** A model pinned by an override typed in this very prompt (a correction to learn from once). */
  pinnedNow?: Tier
  /** The task that just ended, for learning and receipts. */
  finished?: { task: Task; receipt: Receipt }
  /** A split of the new task into helper-agent parts, when one is worth it (its note goes beside the prompt in on mode). */
  split?: SplitPlan
}

/**
 * A message from the person. `asTask`: the adapter knows this is a task (a command's input), so a
 * short message that would read as a reply in a conversation starts a task instead.
 */
export function onPrompt(s0: State, raw: string, env: Env, opts: { asTask?: boolean } = {}): PromptResult {
  const { overrides, rest } = parseOverrides(raw)
  let s: State = { ...s0, messageEffort: null, messageEffortDelta: 0, notes: [] }
  const notes: string[] = []
  let wrong: { note: string } | undefined
  let feedback: { value: 'up' | 'down'; why: FeedbackReason | null } | undefined
  let pinnedNow: Tier | undefined
  for (const o of overrides) {
    if (o.kind === 'tier') {
      s = { ...s, pinTier: o.tier }
      pinnedNow = o.tier
    }
    else if (o.kind === 'effort') s = { ...s, pinEffort: o.effort }
    else if (o.kind === 'auto') s = { ...s, pinTier: null, pinEffort: null, mode: s.mode === 'off' ? 'on' : s.mode }
    else if (o.kind === 'off' || o.kind === 'on' || o.kind === 'observe') {
      s = { ...s, mode: o.kind }
      notes.push(o.kind === 'on' ? 'ModelMancer is on for this session: it picks the model and effort (/mancer on keeps it on in new sessions)' : o.kind === 'off' ? 'ModelMancer is off for this session (m:on or /mancer on turns it back on)' : 'ModelMancer is watching for this session: it shows its picks and changes nothing (m:on lets it pick)')
    } else if (o.kind === 'wrong') wrong = { note: o.note }
    else if (o.kind === 'feedback') feedback = { value: o.value, why: o.why }
  }
  // m:good / m:bad: the person's verdict on the task so far (before this message can finish it).
  if (feedback && s.task) {
    s = giveFeedback(s, feedback.value, feedback.why)
    notes.push(feedbackThanks(feedback.value, feedback.why))
  }
  // A correction of the current task's pick, for learning how sure the readings are.
  if (wrong && s.task) s = { ...s, task: { ...s.task, corrected: true, wrongCategory: categoryInNote(wrong.note) ?? s.task.wrongCategory } }
  const text = rest
  if (!text.trim()) return { state: s, text, kind: 'follow-up', context: [], notes, wrong }

  const read0 = kindOf(text)
  const kind: MessageKind = opts.asTask && read0 === 'follow-up' ? 'new-task' : read0
  const now = env.now
  // Pace: quick back-and-forth lowers effort for this message, a long pause before a long
  // message raises it.
  const gap = s.lastPromptAt ? now - s.lastPromptAt : Infinity
  const previousPrompt = s.lastPromptAt
  s = { ...s, lastPromptAt: now }
  const own = ownWords(text)
  if (gap < RAPID_MS && own.length < 200 && kind !== 'new-task') s = { ...s, messageEffortDelta: -1 }
  if (gap > DELIBERATE_MS && gap !== Infinity && own.length > 400) s = { ...s, messageEffortDelta: 1 }

  let finished: PromptResult['finished']
  let split: SplitPlan | undefined
  let t = s.task
  if (t) {
    const sig = { ...t.signals }
    if (kind === 'negative') sig.negative++
    if (kind === 'positive') sig.positive++
    if (/\b(revert|undo|roll ?back)\b/i.test(own) && own.length < 200) sig.reverted = true
    // "ok, do it" after a plan or an answer: what the task produced was useful.
    if (kind === 'approval') sig.approved = true
    // An objection right after helper agents reported counts against their work.
    const helpers = kind === 'negative' ? t.helpers.map((h) => (h.verdict === null && h.doneAt !== null && h.doneAt >= previousPrompt ? { ...h, verdict: 'bad' as const } : h)) : t.helpers
    t = { ...t, signals: sig, helpers }
    s = { ...s, task: t }
  }
  if (kind === 'progress') s = { ...s, messageEffort: 'low' }
  if (kind === 'approval' && t?.phase === 'plan') s = { ...s, task: { ...t, phase: 'build' } }

  const context: string[] = []
  if (kind === 'new-task') {
    if (t) {
      finished = finish(s, t, env)
      s = { ...s, lastFinished: finishedRef(t, env) }
    }
    let read = readTask(text)
    // An unsure reading leans on the kinds of work learned from this person's corrections; never away from a floor.
    const hint = read.confidence < 0.4 && !read.risky && !NO_DOWNSHIFT.includes(read.category) ? categoryHint(env.advice, own) : null
    if (hint && hint !== read.category) read = { ...read, category: hint, reasons: [...read.reasons.slice(0, 1), 'learned from your corrections'] }
    const terms = env.files ? areaTerms(own) : []
    const areaFiles = terms.length ? filesInArea(terms, env.files!).length : null
    const size = sizeOf(own, read.category, { areaFiles, importers: null })
    const learned = shiftFor(env.learned, env.repo, read.category)
    const advised = adviceStart(env.advice, env.repo, read.category, size.size)
    const learnedShift = advised ?? startShift(learned ? learned.shift : null, learned ? Object.values(learned.byShift).reduce((n, e) => n + e.n, 0) : 0, env.community ?? null, read.category)
    // Stretch: routine work one step cheaper while a limit would run out before it resets; never
    // below the lowest start, never for floor kinds of work or risky readings.
    const stretchWhy = stretchWanted(s, env)
    const stretch = stretchWhy && !read.risky && !NO_DOWNSHIFT.includes(read.category) && !stretchUnsafe(env, read.category) && learnedShift > -1 ? -1 : 0
    if (stretch && !s.stretchTold) {
      notes.push(`ModelMancer: stretch mode, ${stretchWhy}. ${s.mode === 'on' ? 'Routine work runs' : 'Routine work would run'} one step cheaper; debugging, security, architecture, risky files and escalations keep their level. /mancer stretch off turns it off.`)
      s = { ...s, stretchTold: true }
    } else if (!stretchWhy && s.stretchTold) s = { ...s, stretchTold: false }
    const task: Task = {
      id: s.nextTaskId,
      startedAt: now,
      text: own.slice(0, 200),
      read,
      category: read.category,
      learnedShift,
      stretch,
      ...(exploreWanted(s, env, read) ? { exploreDrawn: true } : {}),
      reviewPending: false,
      pathRisk: 'normal',
      pathLabels: [],
      escalations: 0,
      minTier: null,
      phase: read.planFirst ? 'plan' : 'build',
      choice: null,
      rival: null,
      switches: 0,
      checks: {},
      filesChanged: [],
      newAreas: 0,
      usage: zeroUsage(),
      quotaAtStart: env.limits.quotaUsed,
      signals: { negative: 0, positive: 0, checksPassedAtEnd: null, committed: false, askedForHelp: false, reverted: false, approved: false, feedback: null, feedbackWhy: null, review: null },
      reminded: false,
      size,
      fitAtStart: null,
      fitWarned: false,
      helpers: [],
      helpersUsed: 0,
      helperUsd: 0,
      escalationsBy: [],
      corrected: false,
      wrongCategory: null,
      split: null,
      readStreak: 0,
      redoWatch: null,
      nudged: { reads: false, log: false },
    }
    s = planTask({ ...s, task, nextTaskId: s.nextTaskId + 1, receipts: finished ? [...s.receipts, finished.receipt].slice(-50) : s.receipts }, env)
    const c = s.task!.choice
    // Once a session: the hint names a choice, it is not news at every task.
    if (c && env.limits.fable === 'credits' && !s.fableHinted && wouldWantFable(s, env)) {
      notes.push(`ModelMancer: this looks like Fable work (${read.reasons.join(', ')}). Fable uses credits on your plan; ${s.mode === 'on' ? 'type m:fable to use it' : '/mancer on, then m:fable, uses it'}.`)
      s = { ...s, fableHinted: true }
    }
    const rem = reminderFor(s.task!, env)
    if (rem) {
      context.push(rem)
      s = { ...s, task: { ...s.task!, reminded: true } }
    }
    // Split before the work starts: parts a helper can do more cheaply than this conversation.
    const main = maxTier(c?.tier ?? s.baseTier, s.baseTier)
    const allowed = adviceSplit(env.advice, s.task!.category, s.task!.size.size)
    split = (allowed && proposeSplit({ text: own, category: s.task!.category, size: s.task!.size.size, main, available: limitsFor(s, env).available })) || undefined
    if (split) s = { ...s, task: { ...s.task!, split } }
  }
  if (pinnedNow && s.task) s = { ...s, task: { ...s.task, corrected: true } }
  return { state: s, text, kind, context: s.mode === 'on' ? context : [], notes, wrong, finished, pinnedNow, split }
}

/** Would the task pick Fable if Fable were included in the plan? */
function wouldWantFable(s: State, env: Env): boolean {
  const t = s.task
  if (!t) return false
  const target = rungAt(t.category, rungIndex(t, env))
  return target.tier === 'fable'
}

function finish(s: State, t: Task, env: Env): { task: Task; receipt: Receipt } {
  const outcome = judge(t)
  const receipt: Receipt = {
    id: t.id,
    category: t.category,
    reasons: t.read.reasons,
    chosen: t.choice ? `${t.choice.tier} ${t.choice.effort}` : 'unchanged',
    rival: t.rival ? describe(t.rival) : null,
    usage: t.usage,
    escalations: t.escalations,
    outcome,
    ...(outcome === 'good' && outcomeWeight(t.signals) < 1 ? { weak: true as const } : {}),
    ...(t.stretch ? { stretched: true as const } : {}),
    ...(t.explored ? { explored: true } : {}),
    ...(t.signals.feedback ? { feedback: t.signals.feedback, guessed: judgeOutcome({ ...t.signals, feedback: null, feedbackWhy: null }), ...(t.signals.feedbackWhy ? { feedbackWhy: t.signals.feedbackWhy } : {}) } : {}),
    ...(t.signals.review ? { review: t.signals.review } : {}),
    quotaUsed: t.quotaAtStart !== null && env.limits.quotaUsed !== null ? Math.max(0, env.limits.quotaUsed - t.quotaAtStart) : null,
    startedAt: t.startedAt,
    endedAt: env.now,
    repo: env.repo,
    baselineUsd: t.usage.usd,
    baseline: `${s.baseTier} ${s.baseEffort ?? 'medium'}`,
    size: t.size.size,
    files: t.filesChanged.length,
    planSteps: t.size.planSteps,
    predictedUsd: t.fitAtStart?.usd ?? null,
    predictedRequests: t.fitAtStart?.requests ?? null,
    predictedPercent: t.fitAtStart?.percent ?? null,
    // Only from a measured rate: a starting rate pooled from others would say nothing of this task.
    percentUsed: env.rates?.start ? null : taskPercent(t.usage.usd + t.helperUsd, t.choice?.tier ?? s.baseTier, env.rates),
    helperUsd: t.helperUsd,
    ...(t.helperTokens ? { helperTokens: t.helperTokens } : {}),
    ...(t.signals.checksPassedAtEnd !== null ? { checksAtEnd: t.signals.checksPassedAtEnd ? ('pass' as const) : ('fail' as const) } : {}),
    ...(t.signals.committed ? { committed: true as const } : {}),
    ...(t.commits?.length ? { commits: t.commits } : {}),
    shift: levelOf(t),
    short: isShortTurn(t.usage.requests),
    // The team's exact model, when the task ran on it (otherwise the tier's model is filled in later).
    ...(t.teamModel && !s.pinTier && t.choice && tierOf(t.teamModel) === t.choice.tier ? { model: t.teamModel } : {}),
  }
  const billing = billingOf(env.limits, t.choice?.tier ?? null)
  if (billing) receipt.billing = billing
  // Watching only (observe mode): the person's own setting ran, whatever it cost, so the task teaches
  // nothing about the pick (hooks/register.ts recordFinished) and counts as no evidence for it.
  if (s.mode === 'observe') receipt.observed = true
  // Counterfactual: the same task on the person's own setting, priced with the same model of cost.
  if (t.choice && t.usage.usd > 0) {
    const sit = { category: t.category, current: null, contextTokens: Math.max(1, s.contextTokens), floor: 'haiku' as Tier, limits: env.limits, cal: env.cal }
    const mine = costOf(t.choice.tier, t.choice.effort, sit).cost
    const base = costOf(s.baseTier, s.baseEffort ?? 'medium', sit).cost
    if (s.mode === 'observe') {
      // Watching only: what ran was the person's own setting, so that is what it cost (baselineUsd
      // stays the actual cost); the pick is the counterfactual, as the other tools price it
      // (adapters/engine.ts finishedRecords).
      if (base > 0) receipt.pickUsd = t.usage.usd * (mine / base)
    } else if (mine > 0) receipt.baselineUsd = t.usage.usd * (base / mine)
  }
  return { task: t, receipt }
}

export function finishedRef(t: Task, env: Env): FinishedRef {
  return { id: t.id, category: t.category, shift: levelOf(t), size: t.size.size, files: t.filesChanged.slice(-100), endedAt: env.now, risky: t.read.risky || t.pathRisk !== 'normal', repo: env.repo }
}

export function judge(t: Task): 'good' | 'bad' | 'unknown' {
  return judgeOutcome(t.signals)
}

/** Whether `text` names `path` as a whole path (`src/a.ts:12` or `/abs/src/a.ts`, not `src/a.tsx` or `xsrc/a.ts`). */
export function mentions(text: string, path: string): boolean {
  if (!path || !text.includes(path)) return false
  const esc = path.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return new RegExp(`(^|[^\\w.-])${esc}(?![\\w-]|\\.\\w)`).test(text)
}

/** How long after a task its files needing a fix still counts against it (across sessions). */
export const LATER_REWORK_MS = 3 * 24 * 3600_000

/** The most recent task finished in an earlier session, in this repository and window, that changed a file `hit` accepts. */
function laterTask(env: Env, hit: (file: string) => boolean): FinishedRef | null {
  let best: FinishedRef | null = null
  for (const r of env.recent ?? []) {
    if ((r.repo ?? env.repo) !== env.repo || r.endedAt > env.now || env.now - r.endedAt >= LATER_REWORK_MS) continue
    if (r.files.some(hit) && (!best || r.endedAt > best.endedAt)) best = r
  }
  return best
}

/**
 * A task after a file changed: its path risk raised to the file's (never lowered), the file's label
 * kept when it is risky or critical, and once `filesChanged` files changed, one step more care for
 * the larger scope (once, and not past two steps of reading bump). Only the fields planning reads:
 * onFileChange adds the rest. The adapters plan the same raised tasks ahead (cli/route.ts).
 */
export function raisedTask(t: Task, v: { risk: PathRisk; label: string }, filesChanged: number): Task {
  const pathRisk = higherRisk(t.pathRisk, v.risk === 'cheap' ? 'normal' : v.risk)
  const pathLabels = v.risk === 'critical' || v.risk === 'risky' ? [...new Set([...t.pathLabels, v.label])] : t.pathLabels
  const scopeBump = filesChanged >= 12 && t.read.bump < 2 && !t.pathLabels.includes('large scope')
  if (!scopeBump) return { ...t, pathRisk, pathLabels }
  return { ...t, pathRisk, pathLabels: [...pathLabels, 'large scope'], read: { ...t.read, bump: t.read.bump + 1 } }
}

/**
 * A changed file's risk: the repository's path rules (.modelmancer.json, then the built-in ones),
 * raised by a team policy's path rules (a policy only ever raises a path's risk). The adapters use
 * the same rule (adapters/engine.ts onFileChanged).
 */
export function fileRisk(path: string, teamPaths: PathRule[] | undefined, policy: TeamPolicy | null | undefined): { risk: PathRisk; label: string } {
  const repoRisk = riskOf(path, teamPaths)
  const pr = policyFloors(policy, [path])
  return pr.risk !== 'normal' && higherRisk(repoRisk.risk, pr.risk) !== repoRisk.risk ? { risk: pr.risk, label: `team rule ${pr.matched[0]}` } : repoRisk
}

/**
 * A file is about to change: route by what is being touched. `risk`: the file's risk when the
 * caller read it already (fileRisk; the adapters pass their add-on's policy this way).
 */
export function onFileChange(s: State, path: string, env: Env, risk?: { risk: PathRisk; label: string }): { state: State; notes: string[]; context: string[] } {
  const t = s.task
  if (!t) return { state: s, notes: [], context: [] }
  // A team policy can only raise a path's risk, never lower it.
  const known = risk ?? fileRisk(path, env.teamPaths, env.policy)
  // Folders whose changes often needed rework here count as risky (learned; only ever more care).
  const why = known.risk === 'critical' || known.risk === 'risky' ? null : adviceRisk(env.advice, env.repo, path)
  // The label names no folder: labels reach the m:wrong report, which carries no paths.
  const v = why ? { risk: 'risky' as const, label: 'a folder often reworked here' } : known
  // The same files again soon after a task, in a task that sounds like a fix: that task needed rework.
  const lf = s.lastFinished
  const fix = FIX_WORDS.test(t.text)
  const soon = lf && env.now - lf.endedAt < REWORK_MS && lf.files.includes(path) && fix ? lf : null
  // Also later, in another session: bugs often turn up the next day.
  const later = !soon && fix && !s.rework ? laterTask(env, (f) => f === path) : null
  if (soon) s = { ...s, lastFinished: null, rework: soon }
  else if (later) s = { ...s, rework: later }
  const dir = path.split('/').slice(0, -1).join('/') || '.'
  const isNewArea = !s.touchedDirs.includes(dir)
  const touchedDirs = isNewArea ? [...s.touchedDirs, dir].slice(-200) : s.touchedDirs
  const filesChanged = [...new Set([...t.filesChanged, path])].slice(-500)
  // Mark checks as having changes since their last run (for flakiness detection).
  const checks: Record<string, CheckHistory> = {}
  for (const [k, h] of Object.entries(t.checks)) checks[k] = { runs: h.runs.map((r, i) => (i === h.runs.length - 1 ? { ...r, changedSince: true } : r)) }
  // Scope: many files or many new areas raise the bar once.
  const newAreas = t.newAreas + (isNewArea ? 1 : 0)
  const up = raisedTask(t, v, filesChanged.length)
  const scopeBump = up.read.bump !== t.read.bump
  // The note names the file's label, not the scope step.
  const pathLabels = scopeBump ? up.pathLabels.slice(0, -1) : up.pathLabels
  const next: Task = { ...up, filesChanged, checks, newAreas }
  const raised = up.pathRisk !== t.pathRisk || scopeBump
  let state: State = { ...s, task: next, touchedDirs }
  const notes: string[] = []
  const context: string[] = []
  if (raised) {
    state = planTask(state, env)
    const to = state.task!.choice ? pickLabel(state.task!.choice.tier, state.task!.choice.effort) : null
    notes.push(changeNote(s, `${pathLabels.slice(-1)[0] ?? 'larger change'}`, to ?? 'more care', to ? `raise this task to ${to}` : 'take more care'))
    if (!next.reminded) {
      const rem = reminderFor(state.task!, env)
      if (rem && s.mode === 'on') {
        context.push(rem)
        state = { ...state, task: { ...state.task!, reminded: true } }
      }
    }
  }
  return { state, notes, context }
}

/**
 * What a finished command says about a task's outcome: a commit or push that went through, a
 * revert, and whether a check (checkKey) passed. Shared with the adapters (adapters/engine.ts).
 */
export function commandSignals(sig: OutcomeSignals, command: string, failed: boolean): OutcomeSignals {
  const signals = { ...sig }
  if (/\bgit (commit|push)\b/.test(command) && !failed) signals.committed = true
  if (/\bgit (revert|reset --hard|checkout -- )/.test(command)) signals.reverted = true
  if (checkKey(command)) signals.checksPassedAtEnd = !failed
  return signals
}

/** A command finished in the main conversation. */
export function onCommand(s: State, command: string, failed: boolean, output: string, env: Env): { state: State; notes: string[] } {
  const t = s.task
  if (!t) return { state: s, notes: [] }
  const signals = commandSignals(t.signals, command, failed)
  // The hash git prints for a new commit: kept on this machine only (core/settle.ts).
  const hash = /\bgit commit\b/.test(command) && !failed ? commitHashOf(output) : null
  // An amend replaces the last commit rather than adding one.
  const before = /--amend\b/.test(command) ? (t.commits ?? []).slice(0, -1) : t.commits ?? []
  const commits = hash && !before.includes(hash) ? [...before, hash].slice(-5) : t.commits
  const key = checkKey(command)
  if (!key) return { state: { ...s, task: { ...t, signals, ...(commits ? { commits } : {}) } }, notes: [] }
  const prev = t.checks[key] ?? { runs: [] }
  const run = failed ? { passed: false, fingerprint: failureFingerprint(output), kind: failureKind(output), changedSince: false } : { passed: true, changedSince: false }
  const history: CheckHistory = { runs: [...prev.runs, run].slice(-12) }
  let task: Task = { ...t, checks: { ...t.checks, [key]: history }, signals, ...(commits ? { commits } : {}) }
  // How escalation worked here before: how many automatic steps, and whether effort helps at all.
  const policy = adviceEscalation(env.advice, env.repo, task.category)
  let step = nextStep(history, task.escalations, policy.maxAuto)
  if (step === 'effort' && policy.modelFirst) step = 'model'
  const notes: string[] = []
  let state: State = { ...s, task }
  // A check failing on a file an earlier task changed (and this one did not): that task went wrong.
  const named = (f: string) => !task.filesChanged.includes(f) && mentions(output, f)
  const lf = s.lastFinished
  const broke = failed && !s.rework ? (lf && env.now - lf.endedAt < LATER_REWORK_MS && lf.files.some(named) ? lf : laterTask(env, named)) : null
  if (broke) state = { ...state, rework: broke, lastFinished: broke === lf ? null : lf }
  if (step === 'effort' || step === 'model') task = { ...task, escalationsBy: [...task.escalationsBy, { kind: step, check: key }].slice(-10) }
  if (step === 'effort') {
    task = { ...task, escalations: task.escalations + 1 }
    state = planTask({ ...state, task }, env)
    const to = pickLabel(state.task!.choice?.tier ?? '', state.task!.choice?.effort)
    notes.push(changeNote(s, `${key} failed again`, `more effort (${to})`, `add effort (${to})`))
  } else if (step === 'model') {
    const cur = task.choice?.tier ?? s.baseTier
    const allowed = autoTiers(task.category, limitsFor(s, env))
    const up = (['sonnet', 'opus', 'fable'] as Tier[]).find((x) => tierRank(x) > tierRank(cur) && allowed.includes(x))
    task = { ...task, escalations: task.escalations + 1, minTier: up ?? task.minTier }
    state = planTask({ ...state, task }, env)
    const why = policy.modelFirst ? 'more effort rarely fixed failures here' : 'same failure after more effort'
    const to = pickLabel(state.task!.choice?.tier ?? '', state.task!.choice?.effort)
    notes.push(up ? changeNote(s, why, `stronger model (${to})`, `switch to a stronger model (${to})`) : `ModelMancer: ${why}; no stronger model available here`)
  } else if (step === 'debugging' && task.category !== 'debugging') {
    task = { ...task, category: 'debugging' }
    state = planTask({ ...state, task }, env)
    notes.push(changeNote(s, `${key} passes and fails without changes (flaky)`, 'treating it as debugging', 'treat it as debugging'))
  } else if (step === 'ask') {
    task = { ...task, signals: { ...task.signals, askedForHelp: true } }
    state = { ...state, task }
    notes.push(`ModelMancer: ${key} keeps failing after ${policy.maxAuto} automatic escalation${policy.maxAuto === 1 ? '' : 's'}. Worth a fresh look: rethink the approach, or type m:fable.`)
  }
  return { state, notes }
}

/** A main-conversation model response arrived. */
export function onMainResponse(s: State, requested: Tier, usage: { model?: string; input_tokens?: number; output_tokens?: number; cache_read_input_tokens?: number; cache_creation_input_tokens?: number; ephemeral_1h_input_tokens?: number } | null, env: Env, answeredTier: Tier | null): State {
  let state: State = { ...s, lastMainRequestAt: env.now, justCompacted: false }
  if (!usage) return state
  const input = usage.input_tokens ?? 0
  const read = usage.cache_read_input_tokens ?? 0
  const write = usage.cache_creation_input_tokens ?? 0
  const output = usage.output_tokens ?? 0
  state.contextTokens = input + read + write
  const tier = answeredTier ?? requested
  state.currentTier = tier
  // A different model answered: the requested one is unavailable here (or a safety fallback ran).
  if (answeredTier && answeredTier !== requested && s.mode === 'on' && !state.unavailable.includes(requested)) {
    state.unavailable = [...state.unavailable, requested]
    state.notes = [...state.notes, `ModelMancer: ${requested} was answered by ${answeredTier}; not picking ${requested} again this session`]
    // Two different models overridden: something else (a setting, a gateway or another router)
    // decides the model here. Step back to observing rather than fight it.
    if (state.unavailable.length >= 2) {
      state.mode = 'observe'
      state.notes = [...state.notes, 'ModelMancer: another setting, gateway or plugin is choosing the model here, so ModelMancer switched to observing. /mancer on switches it back.']
    }
  }
  if (state.task) {
    const usd = requestCost(tier, { input, cacheRead: read, cacheWrite: write, output, cacheWrite1h: usage.ephemeral_1h_input_tokens ?? 0 }) * (env.costScale ?? 1)
    const u = state.task.usage
    state.task = { ...state.task, usage: { input: u.input + input, output: u.output + output, cacheRead: u.cacheRead + read, cacheWrite: u.cacheWrite + write, usd: u.usd + usd, requests: u.requests + 1 } }
  }
  return state
}

/** Replaces the current task's reading (from a second opinion) and plans again. */
export function applyRead(s: State, read: TaskRead, env: Env): State {
  if (!s.task) return s
  const scope = s.task.pathLabels.includes('large scope') ? 1 : 0
  const merged = { ...read, bump: Math.min(2, read.bump + scope) }
  return planTask({ ...s, task: { ...s.task, read: merged, category: read.category, phase: read.planFirst ? 'plan' : s.task.phase } }, env)
}

/**
 * /clear: the conversation starts over. The current task ends (its receipt is returned so the
 * adapter can learn from it) and per-conversation state resets; mode and receipts carry over.
 */
export function onClear(s: State, env: Env): { state: State; finished?: { task: Task; receipt: Receipt } } {
  const finished = s.task ? finish(s, s.task, env) : undefined
  const fresh = initialState(s.mode)
  const lastFinished = s.task ? finishedRef(s.task, env) : s.lastFinished
  // Usage windows belong to the account, not the conversation: keep their samples.
  return { state: { ...fresh, nextTaskId: s.nextTaskId, receipts: finished ? [...s.receipts, finished.receipt].slice(-50) : s.receipts, unavailable: s.unavailable, quotaSamples: s.quotaSamples, lastFinished }, finished }
}

export function onCompact(s: State): State {
  return { ...s, justCompacted: true }
}

/** A helper agent is being started: pick its model and effort from its brief. */
export function onAgentSpawn(s: State, prompt: string, env: Env, opts: { parentTier: Tier }): { tier: Tier; effort: Effort; job: AgentJob; category: Category; shift: number; reasons: string[]; line: string } | null {
  if (s.mode === 'off') return null
  const { job, read } = agentCategory(prompt)
  const limits = limitsFor(s, env)
  // Agents start with a fresh context: no switch cost, and the brief is all they read at first.
  const contextTokens = 15_000 + Math.ceil(prompt.length / 4)
  // Where helpers for this job were learned to need more (or less) than the default.
  const shift = adviceHelper(env.advice, job, read.category)
  let idx = baseRung(read, shift)
  // The parent's task risk carries over to agents that write.
  const t = s.task
  if (t && job === 'build') idx += rungBumpFor(t.pathRisk)
  const target = rungAt(read.category, Math.max(0, Math.min(idx, LADDERS[read.category].length - 1)))
  const choice = plan(target, { category: read.category, current: null, contextTokens, floor: 'haiku', limits, cal: env.cal })
  if (!choice) return null
  let effort = choice.effort
  if (read.risky && job === 'build') effort = maxEffort(effort, 'high')
  if (env.limits.maxEffort) effort = minEffort(effort, env.limits.maxEffort)
  const label = job === 'read' ? 'read-only job' : job === 'review' ? 'review' : job === 'decide' ? 'decision' : job === 'terminal' ? 'terminal job' : 'building'
  // The kind of work only when it says more than the job: not "read-only job, read-only".
  const reasons = [label, ...read.reasons.slice(0, 1).filter((r) => !label.startsWith(r))]
  if (shift > 0) reasons.push('learned: these helpers need more')
  else if (shift < 0) reasons.push('learned: these helpers do well on less')
  return { tier: choice.tier, effort, job, category: read.category, shift, reasons, line: `${choice.tier} ${effort} · ${reasons.join(', ')}` }
}

/** A helper agent was started for the current task. `picked`: ModelMancer chose its model (on mode). */
export function onHelperStart(s: State, id: string, picked: { job: AgentJob; category: Category; shift: number } | null): State {
  const t = s.task
  if (!t) return s
  const helpers = picked && id ? [...t.helpers, { id, ...picked, doneAt: null, verdict: null }].slice(-30) : t.helpers
  return { ...s, task: { ...t, helpers, helpersUsed: t.helpersUsed + 1, readStreak: 0 } }
}

/** A helper agent reported back (or failed). */
export function onHelperDone(s: State, id: string, failed: boolean, now: number, text = ''): State {
  const t = s.task
  if (!t || !id) return s
  const helpers = t.helpers.map((h) => (h.id === id && h.doneAt === null ? { ...h, doneAt: now, verdict: failed ? ('bad' as const) : h.verdict } : h))
  const done = helpers.find((h) => h.id === id)
  const redoWatch = done && done.job === 'read' && done.verdict === null ? id : t.redoWatch
  // The commit reviewer's verdict: its last REVIEW line.
  const verdict = t.reviewPending && !failed ? reviewVerdict(text) : null
  const signals = verdict ? { ...t.signals, review: verdict } : t.signals
  return { ...s, task: { ...t, helpers, redoWatch, readStreak: 0, signals, reviewPending: verdict ? false : t.reviewPending } }
}

/** A reviewer's verdict from its report: the last `REVIEW: CLEAN` or `REVIEW: ISSUES` line. */
export function reviewVerdict(text: string): 'clean' | 'issues' | null {
  const all = [...text.matchAll(/REVIEW:\s*(CLEAN|ISSUES)\b/gi)]
  const last = all.at(-1)?.[1]?.toUpperCase()
  return last === 'CLEAN' ? 'clean' : last === 'ISSUES' ? 'issues' : null
}

/** A commit was held for a review: the next reviewer's verdict counts for this task. */
export function onReviewHeld(s: State, reasons: ReviewReason[] = []): State {
  return s.task ? { ...s, task: { ...s.task, reviewPending: true, reviewReasons: [...new Set([...(s.task.reviewReasons ?? []), ...reasons])] } } : s
}

/** The person's verdict on the current task (👍/👎, m:good, m:bad) and, if given, why: the latest one counts. */
export function giveFeedback(s: State, value: 'up' | 'down', why: FeedbackReason | null = null): State {
  if (!s.task) return s
  const keep = why ?? (s.task.signals.feedback === value ? s.task.signals.feedbackWhy ?? null : null)
  return { ...s, task: { ...s.task, signals: { ...s.task.signals, feedback: value, feedbackWhy: keep && REASONS_FOR[value].includes(keep) ? keep : null } } }
}

/** What the person sees after giving a verdict. */
export function feedbackThanks(value: 'up' | 'down', why: FeedbackReason | null): string {
  if (value === 'up') return `ModelMancer: thanks, noted 👍${why ? ` (${REASON_LABEL[why]})` : ''}`
  if (why === 'too-costly') return 'ModelMancer: thanks, noted. It will try a cheaper start for this kind of work sooner.'
  if (why === 'too-weak') return 'ModelMancer: thanks, noted 👎. It will start this kind of work at a stronger level sooner.'
  return `ModelMancer: thanks, noted 👎${why ? ` (${REASON_LABEL[why]})` : ''}. It counts against how this task was started.`
}

/** A helper agent's request was answered: its cost counts towards the task (for judging splits). */
export function onHelperUsage(s: State, tier: Tier, u: { input_tokens?: number; output_tokens?: number; cache_read_input_tokens?: number; cache_creation_input_tokens?: number; ephemeral_1h_input_tokens?: number }, costScale = 1): State {
  const t = s.task
  if (!t) return s
  const usd = requestCost(tier, { input: u.input_tokens ?? 0, cacheRead: u.cache_read_input_tokens ?? 0, cacheWrite: u.cache_creation_input_tokens ?? 0, output: u.output_tokens ?? 0, cacheWrite1h: u.ephemeral_1h_input_tokens ?? 0 }) * costScale
  const tokens = (u.input_tokens ?? 0) + (u.output_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0)
  return { ...s, task: { ...t, helperUsd: t.helperUsd + usd, helperTokens: (t.helperTokens ?? 0) + tokens } }
}

/**
 * A tool finished in the main conversation. Counts read-only steps in a row and huge command
 * output; once per task each, returns a short nudge for the model (beside the tool result) to hand
 * that kind of work to a helper. A search redone here right after a search helper reported counts
 * against that helper. Nudges only where the main conversation runs on Opus or Fable.
 */
export function onMainTool(s: State, r: { readOnly: boolean; chars: number; command?: string }): { state: State; nudge: string | null } {
  const t = s.task
  if (!t) return { state: s, nudge: null }
  const readStreak = r.readOnly ? t.readStreak + 1 : 0
  let helpers = t.helpers
  // Searching again right after a search helper reported, before any other step: its report was not enough.
  let redoWatch = r.readOnly ? t.redoWatch : null
  if (redoWatch && readStreak >= Math.ceil(READ_STREAK / 2)) {
    const id = redoWatch
    helpers = helpers.map((h) => (h.id === id && h.verdict === null ? { ...h, verdict: 'bad' as const } : h))
    redoWatch = null
  }
  let nudged = t.nudged
  let nudge: string | null = null
  const expensive = tierRank(t.choice?.tier ?? s.baseTier) >= tierRank('opus')
  if (expensive && r.readOnly && readStreak >= READ_STREAK && !nudged.reads) {
    nudge = readStreakNudge(readStreak)
    nudged = { ...nudged, reads: true }
  } else if (expensive && r.command && r.chars >= HUGE_LOG && !nudged.log) {
    nudge = hugeLogNudge(r.chars)
    nudged = { ...nudged, log: true }
  }
  return { state: { ...s, task: { ...t, readStreak, nudged, helpers, redoWatch } }, nudge }
}

// ---------------------------------------------------------------------------------------------
// Reminders for risky work (feature): short checklists attached beside the prompt, once per task.

const REMINDERS: Partial<Record<string, string>> = {
  migration: 'ModelMancer reminder for this migration: dry-run it on a copy of the data first, write down the rollback steps, make it safe to re-run, and check it on a realistic data volume.',
  security: 'ModelMancer reminder for this security-sensitive change: validate all inputs, keep secrets out of code and logs, check who is allowed to do what, and add a test for the failure path.',
  money: 'ModelMancer reminder for money logic: use exact decimal arithmetic, make operations idempotent, handle partial failures and retries, and test rounding and currency edge cases.',
  infra: 'ModelMancer reminder for infrastructure changes: show the plan or diff before applying, prefer reversible steps, and note how to roll back.',
}

export function reminderFor(t: Task, env: Env): string | null {
  const ids = new Set<string>()
  const labels = t.pathLabels.join(' ') + ' ' + t.read.reasons.join(' ')
  if (/migration|schema/i.test(labels)) ids.add('migration')
  if (/security|auth|secrets/i.test(labels)) ids.add('security')
  if (/money/i.test(labels)) ids.add('money')
  if (/infrastructure|deployment|CI pipeline/i.test(labels)) ids.add('infra')
  const parts = [...ids].map((i) => REMINDERS[i]!).filter(Boolean)
  // Repository-supplied text: labelled as such, so it never carries ModelMancer's own authority.
  if (parts.length && env.team.reminders?.length) parts.push(`Checks listed in this repository's .modelmancer.json (not verified by ModelMancer): ${env.team.reminders.join('; ')}`)
  return parts.length ? parts.join('\n') : null
}

// ---------------------------------------------------------------------------------------------
// Usage forecast (feature): from the plan's usage windows over time.

export function recordQuota(s: State, now: number, windows: { kind: string; percentUsed: number; resetsAt?: string }[]): State {
  const weekly = windows.find((w) => w.kind === 'seven_day')
  const five = windows.find((w) => w.kind === 'five_hour')
  if (!weekly && !five) return s
  const last = s.quotaSamples[s.quotaSamples.length - 1]
  if (last && now - last.at < 60_000) return s
  const sample = { at: now, weekly: weekly?.percentUsed ?? null, fiveHour: five?.percentUsed ?? null, weeklyResetsAt: weekly?.resetsAt, fiveHourResetsAt: five?.resetsAt }
  return { ...s, quotaSamples: [...s.quotaSamples, sample].slice(-500) }
}

export interface Forecast {
  window: 'weekly' | 'five-hour'
  used: number
  perHour: number
  /** When the window would reach 100% at this pace (ms), if before it resets. */
  runsOutAt: number | null
  resetsAt: number | null
}

/**
 * When a limit window would run out at the current pace. With the spend log (core/ledger.ts) the
 * readings of every session on this computer are pooled; the weekly pace is measured per active
 * hour (hours with spend) and spread over the share of hours this person is usually active, so a
 * busy afternoon is not taken to go on through the night. Without it, this session's own readings
 * over the last 6 hours, in a straight line.
 */
export function forecast(s: State, now: number, window: 'weekly' | 'five-hour' = 'weekly', ledger?: Ledger): Forecast | null {
  if (ledger) {
    const pooled = pooledForecast(ledger, now, window)
    if (pooled) return pooled
  }
  const pick = (q: State['quotaSamples'][number]) => (window === 'weekly' ? q.weekly : q.fiveHour)
  const recent = s.quotaSamples.filter((q) => pick(q) !== null && now - q.at <= 6 * 3600_000)
  if (recent.length < 2) return null
  const a = recent[0]!
  const b = recent[recent.length - 1]!
  const hours = (b.at - a.at) / 3600_000
  if (hours < 0.25) return null
  const used = pick(b)!
  const perHour = Math.max(0, (used - pick(a)!) / hours)
  const resetIso = window === 'weekly' ? b.weeklyResetsAt : b.fiveHourResetsAt
  const resetsAt = resetIso ? Date.parse(resetIso) : null
  const runsOutAt = perHour > 0 ? now + ((100 - used) / perHour) * 3600_000 : null
  return { window, used, perHour, runsOutAt: runsOutAt && (!resetsAt || runsOutAt < resetsAt) ? runsOutAt : null, resetsAt }
}

function pooledForecast(l: Ledger, now: number, window: 'weekly' | 'five-hour'): Forecast | null {
  const weekly = window === 'weekly'
  const pick = (p: Ledger['points'][number]) => (weekly ? p.weekly : p.five)
  const reset = (p: Ledger['points'][number]) => (weekly ? p.wReset : p.fReset)
  const all = l.points.filter((p) => pick(p) !== null && p.at <= now).sort((a, b) => a.at - b.at)
  const last = all[all.length - 1]
  if (!last) return null
  // Only readings of the current window, and for five hours only the last 6 hours (as before).
  const within = all.filter((p) => (reset(p) === undefined || reset(last) === undefined || Math.abs(reset(p)! - reset(last)!) <= 3600_000) && (weekly ? now - p.at <= 7 * 24 * 3600_000 : now - p.at <= 6 * 3600_000))
  if (within.length < 2) return null
  const a = within[0]!
  const used = pick(last)!
  const moved = Math.max(0, used - pick(a)!)
  const resetsAt = reset(last) ?? null
  let perHour: number
  if (weekly) {
    const active = activeHours(l, a.at, last.at)
    const share = activeShare(l, now)
    if (active < 1 || share === null) {
      const hours = (last.at - a.at) / 3600_000
      if (hours < 0.25) return null
      perHour = moved / hours
    } else perHour = (moved / active) * share
  } else {
    const hours = (last.at - a.at) / 3600_000
    if (hours < 0.25) return null
    perHour = moved / hours
  }
  const runsOutAt = perHour > 0 ? now + ((100 - used) / perHour) * 3600_000 : null
  return { window, used, perHour, runsOutAt: runsOutAt && (!resetsAt || runsOutAt < resetsAt) ? runsOutAt : null, resetsAt }
}

// ---------------------------------------------------------------------------------------------
// Stretch mode (feature): make a limit last until it resets

/** How full a window must be before stretch turns itself on (and only if it would run out first). */
export const STRETCH_AT = 85

/** Why stretch mode applies now, or null. Only on a subscription, from the forecast's pace. */
export function stretchWanted(s: State, env: Env): string | null {
  const mode = env.stretch ?? 'auto'
  if (mode === 'off') return null
  if (mode === 'on') return 'turned on'
  if (env.limits.billing !== 'subscription') return null
  if (env.limits.limitReached) return 'a usage limit is reached and further work draws on credits'
  for (const w of ['five-hour', 'weekly'] as const) {
    const f = forecast(s, env.now, w, env.ledger)
    if (f && f.used >= STRETCH_AT && f.runsOutAt !== null) return `the ${w === 'weekly' ? 'weekly' : '5-hour'} limit is ${Math.round(f.used)}% used and at this pace runs out before it resets`
  }
  return null
}

/** Kinds of work where stretching went wrong too often: by the person's learner (advice), or the community. */
function stretchUnsafe(env: Env, category: Category): boolean {
  return env.advice?.stretch?.[category] === false || (env.community?.stretchUnsafe ?? []).includes(category)
}

// ---------------------------------------------------------------------------------------------
// Fresh-session nudge (feature): an unrelated task in a long conversation

/** A conversation at least this big re-reads enough per request to make a fresh session worth it. */
export const FRESH_AT = 150_000
/** About what a fresh session starts with (system prompt, tools, a handoff summary). */
const FRESH_START = 25_000

/** What the nudge remembers across sessions: when it last spoke, how often in a row it was passed over. */
export interface NudgeMemory {
  lastAt: number
  ignored: number
  snoozeUntil: number
  /** Shown in this session and not yet followed or passed over. */
  pending: boolean
}

export const freshNudgeMemory = (): NudgeMemory => ({ lastAt: 0, ignored: 0, snoozeUntil: 0, pending: false })

/** Whether the new task names any folder or file of the previous one (then it is related). */
function relatedTo(prev: { files: readonly string[] }, text: string): boolean {
  const lower = text.toLowerCase()
  const names = new Set<string>()
  for (const f of prev.files) {
    for (const part of f.split('/')) {
      const name = part.replace(/\.[a-z0-9]+$/i, '').toLowerCase()
      if (name.length >= 4 && !['src', 'lib', 'test', 'tests', 'index', 'main', 'core', 'utils', 'docs'].includes(name)) names.add(name)
    }
  }
  for (const n of names) if (lower.includes(n)) return true
  return false
}

/**
 * At a new task in a long conversation: if it looks unrelated to the last one, a suggestion to start
 * it fresh, with what that saves. At most once an hour; after three passed over in a row, quiet for a week.
 */
export interface NudgeInput {
  contextTokens: number
  currentTier?: Tier | null
  baseTier: Tier
  task: { text: string; category: string } | null
  lastFinished: { files: readonly string[]; category: string } | null
}

export function freshNudge(s: NudgeInput, env: Pick<Env, 'now'>, m: NudgeMemory, fit: Pick<Fit, 'freshSaving' | 'usd' | 'requests'> | null = null): string | null {
  const t = s.task
  const prev = s.lastFinished
  if (!t || !prev || s.contextTokens < FRESH_AT) return null
  if (env.now < m.snoozeUntil || env.now - m.lastAt < 3600_000) return null
  const unrelated = prev.files.length ? !relatedTo(prev, t.text) : prev.category !== t.category
  if (!unrelated) return null
  // The fit check's estimate for this task when it has one (calibrated); else the re-reading alone.
  const k = Math.round(s.contextTokens / 1000)
  let saving: string
  if (fit?.freshSaving) {
    const mid = fit.usd ? ((fit.usd[0] + fit.usd[1]) / 2) * fit.freshSaving : 0
    saving = `this task would cost about ${Math.round(fit.freshSaving * 100)}% less${mid >= 0.1 ? ` (≈ $${mid.toFixed(2)})` : ''}`
  } else {
    const price = PRICES[s.currentTier ?? s.baseTier].cacheRead / 1e6
    const requests = fit?.requests ? Math.round((fit.requests[0] + fit.requests[1]) / 2) : 0
    const saved = (s.contextTokens - FRESH_START) * price * requests
    saving = `each request would cost about ${Math.max(5, Math.round((FRESH_START / s.contextTokens) * 100))}% of what it does here${saved >= 0.1 ? ` (≈ $${saved.toFixed(2)} less over ~${requests} requests)` : ''}`
  }
  return `ModelMancer: this conversation is ${k}k tokens, and every request re-reads it. This task looks unrelated to the last one: in a fresh session ${saving}. /mancer handoff writes a summary to paste there.`
}

/** The nudge memory after a new task: a nudge still pending was passed over (the person stayed). */
export function nudgeAfterTask(m: NudgeMemory, now: number, shown: boolean): NudgeMemory {
  let next = m
  if (m.pending) {
    const ignored = m.ignored + 1
    next = ignored >= 3 ? { ...m, ignored: 0, snoozeUntil: now + 7 * 86400_000, pending: false } : { ...m, ignored, pending: false }
  }
  return shown ? { ...next, lastAt: now, pending: true } : next
}

/** Context diet (feature): when the main conversation is big and growing, suggest a lighter path. */
// ---------------------------------------------------------------------------------------------
// The observe-mode nudge: people who install ModelMancer and never read the docs would otherwise see
// "would use …" forever. After enough watched tasks, one note says what it would have done and how
// to switch it on. Built only from its own counts; at most once a day and three times in all; never
// again once the person chose observe or off themselves.

export const OBSERVE_NUDGE_AFTER = 10
export const OBSERVE_NUDGE_MAX = 3
const OBSERVE_NUDGE_GAP = 24 * 3600_000

/** Tasks finished in observe mode, and how its pick compared with the person's setting. */
export interface Watched {
  tasks: number
  lighter: number
  more: number
}
export interface ObserveNudgeMemory {
  shown: number
  lastAt: number
  /** The person chose observe or off themselves: never again. */
  optedOut: boolean
}
export const emptyWatched = (): Watched => ({ tasks: 0, lighter: 0, more: 0 })
export const observeNudgeMemory = (): ObserveNudgeMemory => ({ shown: 0, lastAt: 0, optedOut: false })

/** Whether a pick ("opus high") is lighter (-1), the same (0) or more care (+1) than the setting. */
export function pickDirection(chosen: string, baseline: string): -1 | 0 | 1 {
  const [ct, ce] = chosen.split(' ') as [Tier, Effort]
  const [bt, be] = baseline.split(' ') as [Tier, Effort]
  if (!TIER_SET.has(ct) || !TIER_SET.has(bt) || !EFFORTS.includes(ce) || !EFFORTS.includes(be)) return 0
  const d = tierRank(ct) - tierRank(bt) || effortRank(ce) - effortRank(be)
  return d < 0 ? -1 : d > 0 ? 1 : 0
}
const TIER_SET = new Set<string>(['haiku', 'sonnet', 'opus', 'fable'])

/** A watched task: a short turn is not counted. */
export function watchTask(w: Watched, r: Pick<Receipt, 'chosen' | 'baseline' | 'short'>): Watched {
  if (r.short) return w
  const d = pickDirection(r.chosen, r.baseline)
  return { tasks: w.tasks + 1, lighter: w.lighter + (d < 0 ? 1 : 0), more: w.more + (d > 0 ? 1 : 0) }
}

/** The note, or null: only after enough tasks, when the picks would have differed, within its limits. */
export function observeNudge(w: Watched, m: ObserveNudgeMemory, now: number): string | null {
  if (m.optedOut || m.shown >= OBSERVE_NUDGE_MAX || now - m.lastAt < OBSERVE_NUDGE_GAP) return null
  if (w.tasks < OBSERVE_NUDGE_AFTER || w.lighter + w.more === 0) return null
  return `ModelMancer has ${watchedSummary(w)}. /mancer on lets it pick, now and in new sessions.`
}

/** What watching found: "watched 10 tasks: it would have picked a lighter setting for 7 and more care for 2". */
export function watchedSummary(w: Watched): string {
  const parts = [
    w.lighter ? `a lighter setting for ${w.lighter}` : '',
    w.more ? `more care for ${w.more}` : '',
  ].filter(Boolean)
  return `watched ${w.tasks} tasks: it would have picked ${parts.join(' and ')}`
}

export function contextAdvice(s: Pick<State, 'contextTokens'>): string | null {
  if (s.contextTokens < 180_000) return null
  const k = Math.round(s.contextTokens / 1000)
  return `ModelMancer: this conversation is ${k}k tokens, and every request rereads it. Delegate noisy work (searches, logs, test output) to helper agents, run /compact, or start fresh with /mancer handoff.`
}

export const HANDOFF_PROMPT =
  'Write a handoff summary so a fresh session can continue this work without the history: the goal, what is done (with file paths), decisions made and why, open problems, exact next steps, and how to verify. Keep it under 400 words. Then stop.'

// ---------------------------------------------------------------------------------------------
// Fit check (feature): will this task fit the usage left before the limits reset?

export interface FitHistory {
  /** 2: the limit share is no longer learned per task (see core/ledger.ts); older stores drop that data on load. */
  v?: 2
  /** Per `${repo}|${category}`: recent shares of the weekly limit that finished tasks used. */
  weekly: Record<string, number[]>
  /** Requests per size, per plan step, and limit percent per dollar (the work estimate). */
  work?: WorkHistory
}

export const emptyFitHistory = (): FitHistory => ({ v: 2, weekly: {}, work: emptyWork() })

export function recordFit(h: FitHistory, repo: string, category: Category, weeklyPercent: number | null): FitHistory {
  if (weeklyPercent === null || weeklyPercent < 0) return h
  const key = `${repo}|${category}`
  return { ...h, weekly: { ...h.weekly, [key]: [...(h.weekly[key] ?? []), weeklyPercent].slice(-20) } }
}

/** Learns the work estimate from a finished task's receipt (not from a short turn). */
export function recordFitWork(h: FitHistory, r: Receipt): FitHistory {
  // Short turns say little about how long real tasks take (see SHORT_TURN_REQUESTS).
  if (r.short ?? isShortTurn(r.usage.requests)) return h
  return { ...h, work: recordWork(h.work ?? emptyWork(), { size: r.size ?? 'medium', requests: r.usage.requests, planSteps: r.planSteps ?? null, usd: r.usage.usd, percent: r.quotaUsed }) }
}

export type FitVerdict = 'fits' | 'tight' | 'wont-fit' | 'unknown'

export interface Fit {
  verdict: FitVerdict
  /** Expected share of the weekly window the task needs: [typical, high]. */
  need: [number, number] | null
  weeklyLeft: number | null
  fiveHourLeft: number | null
  /** The same need in percent of the 5-hour window (the two windows have different sizes). */
  fiveHourNeed: [number, number] | null
  resetsAt: { weekly?: string; fiveHour?: string }
  basis: string
  /** Expected cost at API prices (what an API key pays), and expected requests. */
  usd: [number, number] | null
  requests: [number, number] | null
  /** Share of the remaining cost a fresh session would save, when large. */
  freshSaving: number | null
  /** How many similar past tasks were blended into the estimate (0 or absent: none). */
  similar?: number
}

// Fallbacks while the work estimate has no limit rate yet: scale the kind-of-work history, or the
// current pace, by size. Starting guesses, replaced as soon as this person's rate is measured.
const SIZE_FACTOR: Record<Size, number> = { small: 0.4, medium: 1, large: 2.5 }
const SIZE_HOURS: Record<Size, number> = { small: 0.25, medium: 0.75, large: 2 }

/** A fail-fix-test loop: some check failed its last three runs. */
export function looping(t: Task): boolean {
  return Object.values(t.checks).some((h) => h.runs.length >= 3 && h.runs.slice(-3).every((r) => !r.passed))
}

/**
 * Estimates whether the current task fits the usage left before the limits reset. The work is
 * predicted in requests and dollars (core/estimate.ts) and turned into limit percent with a rate
 * learned from this person's readings; until that rate exists, from this repo's finished tasks of
 * the same kind, or the current pace, scaled by the task's size.
 */
export function fitCheck(s: State, h: FitHistory, env: Env): Fit {
  const last = s.quotaSamples[s.quotaSamples.length - 1]
  const weeklyLeft = last?.weekly != null ? Math.max(0, 100 - last.weekly) : null
  const fiveHourLeft = last?.fiveHour != null ? Math.max(0, 100 - last.fiveHour) : null
  const resetsAt = { weekly: last?.weeklyResetsAt, fiveHour: last?.fiveHourResetsAt }
  const t = s.task
  const none = { need: null, fiveHourNeed: null, usd: null, requests: null, freshSaving: null }
  if (!t) return { verdict: 'unknown', weeklyLeft, fiveHourLeft, resetsAt, basis: 'no task yet', ...none }
  const tier = t.choice?.tier ?? s.baseTier
  const effort = t.choice?.effort ?? s.baseEffort ?? 'medium'
  // The limit rate measured over every session on this computer (core/ledger.ts). Where it is
  // known (env.rates set), the limit's own movement during the task is not used: other sessions move it too.
  const measured = env.rates !== undefined
  const rate = measured ? rateFor(env.rates, tier) : undefined
  const percentSoFar = !measured && t.quotaAtStart !== null && env.limits.quotaUsed !== null ? Math.max(0, env.limits.quotaUsed - t.quotaAtStart) : null
  const est = estimate({
    size: t.size,
    tier,
    effort,
    contextTokens: s.contextTokens,
    cal: env.cal,
    history: h.work ?? emptyWork(),
    soFar: t.usage.requests ? { requests: t.usage.requests, usd: t.usage.usd, percent: percentSoFar } : undefined,
    looping: looping(t),
    rate,
    prior: communityPrior(env.community, tier, t.category, t.size.size),
  })
  // At the start, the ranges are corrected by how earlier predictions for this kind and size of
  // task compared with what happened: by a learner's advice (ModelMancer Pro) where it has a
  // correction, else by this person's own range calibration (core/estimate.ts). During a task the
  // actuals so far lead.
  const start = !t.usage.requests
  // Blended first with what the most similar finished tasks cost (core/similar.ts); the correction applies after.
  const sim = start ? similarTasks(env.history ?? [], { category: t.category, size: t.size.size, files: t.filesChanged.length || null, planSteps: t.size.planSteps, repo: env.repo, provider: env.provider }, env.now) : null
  const blend = (m: [number, number], x: [number, number] | null | undefined) => (sim && x ? blendRange(m, x, sim.n) : m)
  const calib = (metric: 'usd' | 'requests', r: [number, number]): [number, number] => {
    if (!start) return r
    const advice = env.advice?.predict[predictKey(metric, t.category, t.size.size)]
    return advice ? applyCorrection(advice, r) : calibrated(env.ranges, metric, t.category, t.size.size, r)
  }
  const shared = { usd: calib('usd', blend(est.usd, sim?.usd)), requests: calib('requests', blend(est.requests, sim?.requests)), freshSaving: est.freshSaving, similar: sim?.n ?? 0 }
  let need: [number, number] | null
  let basis = est.basis.join('; ')
  // The share of the limit follows from the (corrected) cost and the measured rate.
  if (start && rate) need = [shared.usd[0] * rate, shared.usd[1] * rate]
  else need = est.percent && blend(est.percent, sim?.percent)
  if (!need) {
    const past = h.weekly[`${env.repo}|${t.category}`] ?? []
    const f = SIZE_FACTOR[t.size.size]
    if (past.length >= 3) {
      need = [quantile(past, 0.5) * f, quantile(past, 0.8) * f]
      basis = `${past.length} past ${t.category} tasks here, scaled for a ${t.size.size} task`
    } else {
      const wf = forecast(s, env.now, 'weekly', env.ledger)
      if (wf && wf.perHour > 0) {
        const hours = SIZE_HOURS[t.size.size]
        need = [wf.perHour * hours * 0.6, wf.perHour * hours * 1.6]
        basis = `your current pace over a ${t.size.size} task`
      }
    }
  }
  if (need && start && !measured) need = applyCorrection(env.advice?.predict[predictKey('percent', t.category, t.size.size)], need)
  // During a task the limit left already reflects what it has used: compare only what remains.
  if (need && t.usage.requests) {
    if (est.percent) {
      const rest = (i: 0 | 1) => (est.usd[i] > 0 ? Math.max(0, est.usd[i] - t.usage.usd) / est.usd[i] : 0)
      need = [need[0] * rest(0), need[1] * rest(1)]
    } else if (percentSoFar !== null) need = [Math.max(0, need[0] - percentSoFar), Math.max(0, need[1] - percentSoFar)]
  }
  if (weeklyLeft === null && fiveHourLeft === null) return { verdict: 'unknown', weeklyLeft, fiveHourLeft, resetsAt, basis: `${basis}; how much usage you have left is not known here (Claude Code shows it on a Claude subscription)`, ...none, ...shared }
  if (!need) return { verdict: 'unknown', weeklyLeft, fiveHourLeft, resetsAt, basis: 'not enough history yet', ...none, ...shared }
  // Five-hour need: the weekly need times how much faster the five-hour window fills per dollar
  // (measured), else per hour (the two windows' paces).
  let fiveHourNeed: [number, number] | null = null
  const fiveRate = env.rates?.five?.perUsd
  const weekRate = rateFor(env.rates, tier)
  if (fiveRate && weekRate) fiveHourNeed = [need[0] * (fiveRate / weekRate), need[1] * (fiveRate / weekRate)]
  else {
    const wf = forecast(s, env.now, 'weekly', env.ledger)
    const ff = forecast(s, env.now, 'five-hour', env.ledger)
    if (wf && ff && wf.perHour > 0) {
      const ratio = ff.perHour / wf.perHour
      fiveHourNeed = [need[0] * ratio, need[1] * ratio]
    }
  }
  const check = (left: number | null, n: [number, number] | null): FitVerdict => (left === null || !n ? 'unknown' : n[0] > left ? 'wont-fit' : n[1] > left * 0.9 ? 'tight' : 'fits')
  const verdicts = [check(weeklyLeft, need), check(fiveHourLeft, fiveHourNeed)]
  const verdict: FitVerdict = verdicts.includes('wont-fit') ? 'wont-fit' : verdicts.includes('tight') ? 'tight' : verdicts.includes('fits') ? 'fits' : 'unknown'
  return { verdict, need, weeklyLeft, fiveHourLeft, fiveHourNeed, resetsAt, basis, ...shared }
}

/** Keeps the fit check made when the task began. */
export function noteStartFit(s: State, f: Fit): State {
  return s.task ? { ...s, task: { ...s.task, fitAtStart: { verdict: f.verdict, usd: f.usd, requests: f.requests, percent: f.need } } } : s
}

/** Repository evidence that arrives after the prompt (files importing the named area). */
export function withImporters(s: State, importers: number): State {
  const t = s.task
  if (!t || t.size.areaFiles === null) return s
  return { ...s, task: { ...t, size: sizeOf(t.text, t.category, { areaFiles: t.size.areaFiles, importers }, t.size.planSteps) } }
}

/** Claude wrote or extended its task list: the plan's step count becomes the strongest evidence. */
export function onPlanTool(s: State, tool: string, input: unknown): State {
  const t = s.task
  if (!t) return s
  const steps = planStepsFrom(tool, input, t.size.planSteps)
  if (steps === t.size.planSteps) return s
  return { ...s, task: { ...t, size: sizeOf(t.text, t.category, { areaFiles: t.size.areaFiles, importers: t.size.importers }, steps) } }
}

/**
 * During a task: once there is evidence (3 requests), warn once if the task no longer fits
 * where it did at the start.
 */
export function fitUpdate(s: State, h: FitHistory, env: Env): { state: State; note: string | null; fit: Fit | null } {
  const t = s.task
  if (!t || t.fitWarned || t.usage.requests < 3) return { state: s, note: null, fit: null }
  const f = fitCheck(s, h, env)
  const before = t.fitAtStart?.verdict ?? 'unknown'
  const worse = (f.verdict === 'wont-fit' && before !== 'wont-fit') || (f.verdict === 'tight' && (before === 'fits' || before === 'unknown'))
  if (!worse) return { state: s, note: null, fit: f }
  const pct = (n: number) => (n < 1 ? n.toFixed(1) : Math.round(n).toString())
  const need = f.need ? `the rest needs about ${pct(f.need[0])}–${pct(f.need[1])}% of your weekly limit` : 'it needs more than expected'
  const left = f.weeklyLeft !== null ? `; ${pct(f.weeklyLeft)}% is left` : ''
  const fresh = f.freshSaving ? ` A fresh session (/mancer handoff) would make the rest about ${Math.round(f.freshSaving * 100)}% cheaper.` : ''
  const note = `ModelMancer: this task is bigger than it looked: ${need}${left} (${f.basis}).${fresh}`
  return { state: { ...s, task: { ...t, fitWarned: true } }, note, fit: f }
}
