// The engine for coding tools other than Claude Code, without I/O: one pick per task, per provider.
// The OpenCode plugin, the Gemini CLI hook and the proxy all call it, so every tool gets the same
// behaviour as the Claude Code plugin: a new task gets a new pick, follow-ups, approvals and tool
// turns keep it, and the person's own words (m:opus, m:high, m:auto, m:off, m:good, m:bad) work too.
//
// Per provider. The engine reads the task the way the plugin does and works out what quality it
// needs; cli/route.ts then asks core/providers.ts for THAT provider's cheapest model and effort
// expected to reach it, from the provider's own table (its models, effort scale and prices) and the
// outcomes recorded for that provider so far. Claude's names are never mapped over: an OpenAI
// session picks among GPT-6 models at OpenAI efforts, a Gemini session among Gemini models at
// Gemini thinking levels.
//
// Learning. When a task ends, its outcome is judged from the same signals the plugin uses (the
// person's words, m:good / m:bad, a revert, a commit, a test run) with core/learn.ts judgeOutcome.
// A known outcome becomes an outcome record (provider, model, effort, kind of work, tool), which
// adapters/store.ts adds to ~/.modelmancer/outcomes.json (what the next pick learns from) and to
// ~/.modelmancer/outcomes.jsonl (the log per tool). An unknown outcome teaches nothing.
//
// Privacy: prompt text is read here only to classify it, in memory. Nothing returned for receipts,
// records or logs contains prompt text, keys or headers.

import { kindOf, ownWords, parseOverrides, readTask } from '../core/classify'
import { merge as mergeOpinion, type Opinion, opinionModel, promptFor as opinionPrompt, SECOND_OPINION_DEFAULTS, shouldAsk, SYSTEM as OPINION_SYSTEM } from '../core/second'
import { learnRange, type RangeCals, SHORT_TURN_REQUESTS } from '../core/estimate'
import { emptyLearned, features, judgeOutcome, type Learned, learnVocabFrom, mergePeers, type OutcomeSignals, outcomeWeight, reasonDirection, recordOutcome, wrongDirection, startOutcome } from '../core/learn'
import { type Advice, adviceReview, type Lesson, lessonOf, reworkLesson } from '../core/advice'
import type { CommunityDefaults } from '../core/community'
import { EFFORTS, type Effort, MODEL_GENERATION, MODEL_IDS, quality, type Tier, tierOf, TIERS } from '../core/models'
import { type OutcomeKind, pickFor, priceAt, PROVIDER_IDS, PROVIDER_TABLES, type ProviderId, type ProviderOutcomes, providerModel, requestUsd } from '../core/providers'
import { CACHE_WRITE_1H_FACTOR } from '../core/planner'
import { forecastText, learnedLines, receiptText, weekNote, weekReport, weekStart } from '../core/report'
import { emptyLedger, type Rates, ratesOf, startingRates, taskPercent } from '../core/ledger'
import { type Plan, PLAN_NAMES, PLANS } from '../core/plan'
import { isoWeek } from '../core/community'
import { effortFloorFor, type ModelMaker, policyFloors, type TeamPolicy, teamModelFor, validTeamPolicy } from '../core/policy'
import { appHandoff, atUsualStart, type Forecast, type FinishedRef, LATER_REWORK_MS, mentions, REWORK_MS, soundsLikeFix, STRETCH_AT, commandSignals, reviewVerdict, contextAdvice, defaultEnv, emptyWatched, freshNudge, freshNudgeMemory, type NudgeMemory, nudgeAfterTask, fileRisk, initialState, learnWeight, observeNudge, type ObserveNudgeMemory, observeNudgeMemory, onAgentSpawn, onCommand as engineCommand, onFileChange as engineFileChange, onMainTool as engineMainTool, onPlanTool as enginePlanTool, onPrompt as engineFollowUp, applyRead, type Receipt, normaliseReceipt, teaches, type Usage, type Watched, watchTask, planTask, ranStretched, writtenTtl } from '../core/session'
import { parseTeamRules, type PathRisk } from '../core/paths'
import { planStepsFrom } from '../core/scope'
import { type CommitReviewMode, diffId, needsReview, type ReviewDecision, reviewRequest } from '../core/review'
import { COMMUNITY_DEFAULTS } from '../core/community-defaults'
import { currentPicks, modelVerdict, newModels, tableModels, verdictText } from '../core/verdict'
import { type Chat, DEFAULT_OPTIONS, type KeptTask, type Options, replan, type RepoFacts, route, type RouteResult, STRETCH_NOTE, workLabel } from '../cli/route'
import { AT_API_PRICES, pickLabel, plural, range } from '../core/words'
import type { ToolId } from '../cli/tools'

export const ADAPTER_VERSION = '0.1.0'

/** The tools that run this engine themselves (the proxy tags its receipts with the tool it serves). */
export type AdapterTool = ToolId | 'gemini-cli' | 'proxy'

export interface Settings {
  tool: AdapterTool
  /** Whose models this session runs: the pick is made from this provider's own table. */
  provider: ProviderId
  /** Review before a risky commit (the plugin's commitReview option, core/review.ts); a team rules file's own wins. Default risky. */
  commitReview?: CommitReviewMode
  /**
   * Stretch mode, the plugin's stretch option (core/session.ts stretchWanted): on starts routine work
   * one step cheaper (never debugging, security, architecture, reasoning or risky work, never below
   * the lowest start); off never. auto (default) acts only near a subscription limit that would run
   * out first. These tools give no limit readings, so auto acts on the estimate (`limits`) when the
   * person stated a Claude plan and a pooled rate for it exists, else not.
   */
  stretch?: 'auto' | 'on' | 'off'
  /** Trials of a cheaper start for Claude picks, as in Claude Code (core/session.ts trialWanted); off: nothing learned starts work cheaper. Default on. */
  trials?: 'on' | 'off'
  /** Their random source (tests pass their own). */
  rand?: () => number
  /** The weekly limit estimated from the stated plan and the receipts (planEstimate); null without a plan or pooled rate. */
  limits?: PlanEstimate | null
  /**
   * Tasks finished lately in these tools (recent.json, this repository, the last 3 days), with the
   * files they changed: a fix to their files, or a check failing on them, means they needed rework.
   */
  recent?: readonly WorkRef[] | null
  /** The fresh-session advice's memory across this tool's sessions (nudges.json): its quiet hour and quiet week. */
  freshMemory?: NudgeMemory | null
  /** The second opinion (core/second.ts): off unless turned on (MODELMANCER_SECOND_OPINION=on, the proxy's --second-opinion). */
  secondOpinion?: boolean
  /** This message's second opinion, asked by the adapter before (opinionAsk): null when it was asked and gave nothing usable. */
  opinion?: { opinion: Opinion | null } | null
  /**
   * Who reviews a held commit. helper (default): a subagent the tool starts, whose model is the plugin's
   * reviewer (as in Claude Code). self: the main model, on the reviewer's model until the next commit
   * goes through (Gemini CLI, whose helpers cannot get a model of their own).
   */
  reviewer?: 'helper' | 'self'
  /**
   * How this tool's cost ranges came out against what tasks used, per kind of work and size, for this
   * provider (core/estimate.ts learnRange; adapters/store.ts ranges.json): the estimate is calibrated
   * with it as the plugin calibrates its own.
   */
  ranges?: RangeCals | null
  /** on: apply picks. observe: work them out and report them, change nothing. */
  mode: 'on' | 'observe'
  floor: Tier
  /** The person's usual effort; above medium it is kept as a minimum. */
  effort: Effort | null
  fable: Options['fable']
  repo: RepoFacts
  /** What was recorded on this machine, per provider, model, effort and kind of work. */
  outcomes: ProviderOutcomes | null
  /** Model ids (the provider's API ids) the tool offers in this session; null: the whole table. */
  only: readonly string[] | null
  /**
   * Team policy handed over by an add-on (adapters/addon.ts): core/policy.ts's shape, kept in memory.
   * Path rules apply to the files the task changed; effort floors per kind of work; the team's model
   * per kind of work (`modelFor`) for this provider's maker, where it applies (teamPick). Null or
   * absent: none.
   */
  policy?: TeamPolicy | null
  /**
   * What an add-on handed over besides team rules (adapters/addon.ts), as Claude Code takes it from
   * ModelMancer Pro: the person's other machines' learning (merged with this machine's for Claude picks,
   * never stored), a learner's advice (for Claude picks; its commit-review entries everywhere) and
   * fresher community defaults (every provider).
   */
  peers?: readonly Learned[] | null
  advice?: Advice | null
  defaults?: CommunityDefaults | null
  /** The plugin's risk reminders for the model (on mode only); false turns them off. Default on. */
  reminders?: boolean
  /**
   * The tool runs every model at this effort where the model has it, and it cannot be changed
   * (Gemini CLI: HIGH): picks weigh each such model at that effort only.
   */
  fixedEffort?: Effort
  /** Split suggestions and helper nudges for the model (on mode only); false turns them off. Default on. */
  delegation?: boolean
  /**
   * Start shifts learned on this machine per repository and kind of work (core/learn.ts), the way
   * the Claude Code plugin learns: for Claude picks only. Other providers learn from `outcomes`
   * (per model and effort) instead; both at once would count the same tasks twice.
   */
  learned?: Learned | null
}

/** A team policy an add-on hands over: a private copy when well formed (validTeamPolicy), else null. */
export function teamPolicyFrom(x: unknown): TeamPolicy | null {
  return validTeamPolicy(x) ? (JSON.parse(JSON.stringify(x)) as TeamPolicy) : null
}

export interface TurnPick {
  provider: ProviderId
  /** The provider's API id for the model. */
  model: string
  modelName: string
  effort: Effort
  /** What the task needs, as the Claude setting that reaches it (the engine's own scale). */
  need: string
  category: string
  size: 'small' | 'medium' | 'large'
  reasons: string[]
  estimate: [number, number] | null
  /** The request range the plugin shows with the cost (cli/route.ts estimate.requests), where there is one. */
  requests?: [number, number] | null
  /** The task reads as risky (its words or files): the team's model never goes below the own pick there. */
  risky?: boolean
  /** The team's model for this kind of work (TeamPolicy.modelFor), when this pick runs on it. */
  teamModel?: string
  /** A Claude pick: what its task teaches about the start, when it ends (cli/route.ts RouteResult.learn). */
  learn?: { level: number; seed: number; risky: boolean }
}

export interface Task {
  id: number
  startedAt: number
  pick: TurnPick
  usage: Usage
  signals: OutcomeSignals
  escalations: number
  helpers: number
  /** Files the task changed (repository-relative paths, last 100): for team path rules. */
  files?: string[]
  /** The cost range shown when the task began (the plugin's predictedUsd): what the range calibration learns from. */
  startEstimate?: [number, number] | null
  /** The request range shown when the task began (the plugin's predictedRequests): what the request calibration learns from. */
  startRequests?: [number, number] | null
  /** Its usage is estimated from the text (Gemini CLI), not counted by the provider. */
  estimated?: boolean
  /** A commit was held for a review: the reviewer's REVIEW line is its verdict (onReviewReport). */
  reviewPending?: boolean
  /** The request sounds like a fix (core/session.ts soundsLikeFix): its file changes can reveal rework. */
  fix?: boolean
  /**
   * A Claude task: the hashed word features of the request (core/learn.ts features: numbers 0-4095,
   * never the words), for the lesson a learner reads (lessonFor), as the plugin's lessons keep them.
   */
  features?: string[]
  /** A commit of this task is held for one review (the staged files' risk): the reviewer's model applies until it runs. */
  reviewHeld?: PathRisk
  /** The task ran (partly) while its conversation only observed: the tool's own model, so the pick taught nothing. */
  observed?: boolean
  /**
   * The model the tool itself asked for at the task's first request, in its table's id, and the effort it
   * asked for (null: the model's default). Observing, it is what ran: the person's setting that the plugin
   * compares its pick with (core/session.ts watchTask).
   */
  asked?: { model: string; effort: Effort | null }
  /**
   * The Claude Code plugin's own task, without its text (cli/route.ts KeptTask): changed files and
   * failing checks go through the plugin's handlers and re-plan the pick (carryOn).
   */
  kept?: KeptTask
  /** It fixes files of an earlier task, which had to be done again (core/session.ts Receipt.redoes). */
  redoes?: { id: number; endedAt: number }
  /** The team's model and effort the task's last request ran on (for the receipt and the outcome record). */
  team?: { model: string; effort: Effort }
  /** Older conversations: a check kept failing on the team's model, which is over for this task. */
  teamEnded?: boolean
  /**
   * At least this model role for the rest of the task: the plugin's escalation asked for a stronger
   * model (its task's minTier). The team's model gives way where it is weaker.
   */
  stepUp?: Tier
}

/** One conversation's state. Kept in memory (OpenCode, proxy) or in a small file (Gemini CLI hooks). */
export interface Conversation {
  version: 1
  provider: ProviderId
  /** A short hash of the last words seen, so a resent request is not read twice (never the text). */
  lastHash: string | null
  pinTier: Tier | null
  pinEffort: Effort | null
  off: boolean
  pick: TurnPick | null
  task: Task | null
  nextId: number
  /** The plugin's notes on Claude's scale, waiting for the adapter to show them (notesFor). */
  notes?: string[]
  /** When the person last wrote (for the plugin's pace rule: quick replies lower effort). */
  lastPromptAt?: number
  /**
   * What the plugin attaches for the model mid-task (a risk reminder when a risky file is first
   * changed, a helper nudge), waiting for the adapter to attach it to a tool's result (contextFor).
   * Fixed texts and the repository's own reminders; never the person's words.
   */
  context?: string[]
  /** The last request's prompt size in tokens (input, cache reads and writes): what each request re-reads. */
  contextTokens?: number
  /** When the last main request was answered, by which model, and how long what it cached is kept (Claude): what a switch costs. */
  lastRequestAt?: number
  served?: string
  cacheTtlMs?: number
  /** The fresh-session advice's memory (core/session.ts NudgeMemory): its quiet hour and quiet week, per conversation. */
  nudge?: NudgeMemory
  /** The last task finished in this conversation, with its files: the same files fixed soon after mean rework. */
  lastFinished?: WorkRef
  /** A finished task whose files needed fixing again, for the adapter to learn from (takeRework). */
  rework?: WorkRef
  /** Tasks already counted as reworked in this conversation (refKey): each is counted once. */
  reworked?: string[]
  /** Second opinions asked in this conversation (at most 60, as per session in Claude Code). */
  opinions?: number
  /** Diffs already held for a review (core/review.ts diffId, last 200): each is held once, as in the plugin. */
  reviewed?: string[]
  /** Notes shown on the person's screen (forPerson): when, and the last 20 texts, for the plugin's toast limits. */
  shown?: { at: number[]; recent: string[] }
  /** Models another one answered for (onAnswered): not picked again in this conversation, as in the plugin. */
  unavailable?: string[]
  /** Two picks were answered by other models: something else decides the model, so this conversation only observes. */
  observing?: boolean
  /** The stretch note was given in this conversation (the plugin tells it once per session). */
  stretchTold?: boolean
}

export const newConversation = (provider: ProviderId): Conversation => ({ version: 1, provider, lastHash: null, pinTier: null, pinEffort: null, off: false, pick: null, task: null, nextId: 1 })

const zero = (): Usage => ({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0, usd: 0, requests: 0 })
const noSignals = (): OutcomeSignals => ({ negative: 0, positive: 0, checksPassedAtEnd: null, committed: false, askedForHelp: false, reverted: false, approved: false, feedback: null, feedbackWhy: null, review: null })

/** FNV-1a: a short key for text, so the text itself is not kept. */
export function hash(s: string): string {
  let h = 0x811c9dc5
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193) >>> 0
  return h.toString(36)
}

const vendorOf = (p: ProviderId): Options['vendor'] => (p === 'anthropic' ? 'claude' : p)

// The adapters apply the provider's API ids themselves, so route() is asked as for a tool that
// takes every effort and any model id (OpenCode's entry); the tool's own offer is `st.only`.
const optionsFor = (st: Settings): Options => ({ ...DEFAULT_OPTIONS, floor: st.floor, effort: st.effort, fable: st.fable, vendor: vendorOf(st.provider), tool: 'opencode', repo: false, fixedEffort: st.fixedEffort ?? null, stretch: stretchFor(st).mode })

/** Stretch as the plugin decides it (core/session.ts stretchWanted): auto turns on from the limit estimate, as from a forecast in Claude Code. */
function stretchFor(st: Settings): { mode: 'auto' | 'on' | 'off'; why: string | null } {
  const mode = st.stretch ?? 'auto'
  if (mode !== 'auto' || st.provider !== 'anthropic') return { mode, why: null }
  const why = stretchByEstimate(st.limits ?? null)
  return why ? { mode: 'on', why } : { mode, why: null }
}
// Claude picks learn their start as in Claude Code; other providers learn per model and effort.
/** Pooled community outcomes per provider model: an add-on's fresher defaults, else the ones this release shipped. */
const pooledFor = (st: Settings) => (st.defaults ?? COMMUNITY_DEFAULTS)?.providers ?? null

/** The add-on's learning as settings fields (none when it handed over nothing, or reading it failed). */
export function learningOf(read: (() => { peers: readonly Learned[]; advice: Advice | null; defaults: CommunityDefaults | null }) | undefined): Pick<Settings, 'peers' | 'advice' | 'defaults'> {
  try {
    const l = read?.()
    return l ? { peers: l.peers, advice: l.advice, defaults: l.defaults } : {}
  } catch {
    return {}
  }
}

/** This machine's learned starts for Claude picks, merged with the peers' (core/learn.ts mergePeers) for decisions only. */
const learnedFor = (st: Settings) => (st.provider !== 'anthropic' ? null : st.peers?.length ? mergePeers(st.learned ?? emptyLearned(), st.peers) : st.learned ?? null)

/** The conversation's size and its warm cache, for pricing a switch as Claude Code does. Without a known request (Gemini CLI, a new one): none. */
function chatOf(c: Conversation): Chat | null {
  if (c.provider !== 'anthropic' || !c.lastRequestAt || !c.contextTokens) return null
  const role = c.served ? providerModel('anthropic', c.served)?.role ?? null : null
  return role ? { contextTokens: c.contextTokens, currentTier: role, lastMainRequestAt: c.lastRequestAt, cacheTtlMs: c.cacheTtlMs ?? null } : null
}

/** What the planner takes besides the task, as Claude Code gives it (core/session.ts Env). */
const moreFor = (st: Settings, c?: Conversation) => ({ trials: st.trials ?? ('on' as const), rand: st.provider === 'anthropic' ? st.rand ?? Math.random : undefined, chat: c ? chatOf(c) : null, learned: learnedFor(st), ranges: st.ranges ?? null, advice: st.provider === 'anthropic' ? st.advice ?? null : null, community: st.defaults ?? null })

/** The engine's pick for a task, from the provider's own table. Null when it has nothing to offer. */
export function pickTask(text: string, st: Settings, now: number): TurnPick | null {
  return planned(text, st, now)?.pick ?? null
}

/**
 * The pick for the message that starts a task, the plugin's task to keep for it (without the text)
 * and what it attaches for the model.
 */
function planned(text: string, st: Settings, now: number, c?: Conversation): { pick: TurnPick; kept: KeptTask | null; context: string[]; stretchNote: string | null } | null {
  const r = route(text, optionsFor(st), st.repo, null, now, st.outcomes, { ...moreFor(st, c), keep: true })
  const pick = toPick(r, st)
  if (!pick) return null
  const context = [...(allows(st, 'reminders') ? r.context?.reminders ?? [] : []), ...(allows(st, 'delegation') && r.context?.split ? [r.context.split] : [])]
  // The plugin's stretch note, in this tool's terms (route reads the task as on mode does).
  const said0 = (r.startNotes ?? []).find((n) => n.startsWith(STRETCH_NOTE))
  // Turned on by the limit estimate: the note says why, as the plugin's says it from a forecast.
  const why = stretchFor(st).why
  const said = said0 && why ? said0.replace('stretch mode, turned on.', `stretch mode, ${why}.`) : said0
  const stretchNote = said ? inTool(st.mode === 'on' ? said : said.replace('Routine work runs', 'Routine work would run'), st.tool) : null
  return { pick, kept: r.kept ?? null, context, stretchNote }
}

/** Whether text for the model of this kind is sent: on mode, and not turned off (as the plugin's options). */
const allows = (st: Settings, kind: 'reminders' | 'delegation') => st.mode === 'on' && st[kind] !== false

/**
 * Something happened to the task (a file changed, a check ran): the plugin's own handler runs on its
 * task, in the environment the pick was made in, and the pick follows it, as in Claude Code. The
 * escalations it counted and a hand-back (askedForHelp) carry over; its notes wait in `notes`.
 */
function carryOn(c: Conversation, st: Settings, now: number, f: Parameters<typeof replan>[6], repick = true): Conversation {
  const t = c.task
  if (!t?.kept) return c
  const s = { ...st, provider: c.provider }
  const r = replan(t.kept, optionsFor(s), s.repo, now, s.outcomes, moreFor(s, c), f)
  if (!r) return c
  const notes = [...(c.notes ?? []), ...r.notes].slice(-10)
  const context = [...(c.context ?? []), ...r.context].slice(-5)
  const extra = { ...(notes.length ? { notes } : {}), ...(context.length ? { context } : {}) }
  // A step that does not re-plan (a tool ran): the pick stays as it is.
  if (!repick) return { ...c, task: { ...t, kept: r.kept }, ...extra }
  const before = t.kept.task
  const after = r.kept.task
  // The reasons that came with this step first: they are why the pick changed.
  const fresh = r.result.reasons.filter((x) => !t.pick.reasons.includes(x))
  const p = toPick({ ...r.result, reasons: [...fresh, ...r.result.reasons.filter((x) => !fresh.includes(x))] }, s)
  // The plugin asked for a stronger model: one role above the model that runs now (the team's
  // included), in this provider's table; Fable only where the plan includes it. Claude's own step
  // (minTier) counts too.
  const last = after.escalationsBy[after.escalationsBy.length - 1]
  const asked = after.escalationsBy.length > before.escalationsBy.length && last?.kind === 'model'
  let stepUp = t.stepUp
  if (asked) {
    const now = currentPick(c, s)
    const role = now ? providerModel(s.provider, now.model)?.role ?? null : null
    const above = role ? TIERS[Math.min(RANK(role) + 1, TIERS.length - 1)]! : null
    const up: Tier | null = above === 'fable' && (s.provider !== 'anthropic' || s.fable !== 'included') ? 'opus' : above
    const want = [up, after.minTier, stepUp].filter((x): x is Tier => !!x).sort((a, b) => RANK(b) - RANK(a))[0]
    if (want) stepUp = want
  }
  const task: Task = {
    ...t,
    kept: r.kept,
    escalations: t.escalations + Math.max(0, after.escalations - before.escalations),
    ...(after.signals.askedForHelp && !t.signals.askedForHelp ? { signals: { ...t.signals, askedForHelp: true } } : {}),
    ...(stepUp ? { stepUp } : {}),
    ...(p ? { pick: { ...p, ...(t.pick.learn ? { learn: t.pick.learn } : {}) } } : {}),
  }
  return { ...c, task, ...(p && c.pick ? { pick: task.pick } : {}), ...extra }
}

/**
 * The plugin's waiting text for the model, and the conversation without it: the adapter attaches
 * it to the result of the tool that ran (as Claude Code does), and leaves it waiting when it cannot.
 */
export function contextFor(c: Conversation): { conversation: Conversation; context: string[] } {
  if (!c.context?.length) return { conversation: c, context: [] }
  const { context, ...rest } = c
  return { conversation: rest, context }
}

/**
 * The plugin's waiting notes in the provider's terms (its Claude model and effort replaced by the
 * pick that runs, with what it needs), and the conversation without them. Labels only.
 */
export function notesFor(c: Conversation, pick: TurnPick | null): { conversation: Conversation; notes: string[] } {
  if (!c.notes?.length) return { conversation: c, notes: [] }
  const { notes: raw, ...rest } = c
  const runs = pick ? `${pickName(pick)}${pick.provider === 'anthropic' ? '' : ` (needs ${needLabel(pick.need)})`}` : null
  const notes = raw.map((n) => (runs ? n.replace(/\b(haiku|sonnet|opus|fable) (low|medium|high|xhigh|max)\b/i, runs) : n))
  return { conversation: rest, notes }
}

// ---------------------------------------------------------------------------------------------
// The observe-mode nudge (core/session.ts watchTask, observeNudge), as in Claude Code: after enough
// watched tasks, one note says what the pick would have done and how to switch it on; at most once a
// day and three times in all, and never when the person chose observe themselves.

/** A tool's watched tasks and its nudge's memory (observe.json, one entry per tool). */
export interface WatchMemory {
  watched: Watched
  nudge: ObserveNudgeMemory
}

const count = (x: unknown, max: number) => (typeof x === 'number' && Number.isFinite(x) && x >= 0 ? Math.min(Math.floor(x), max) : 0)

/** A stored WatchMemory, checked: anything else reads as nothing watched. */
export function validWatch(x: unknown): WatchMemory {
  const o = typeof x === 'object' && x !== null && !Array.isArray(x) ? (x as Record<string, any>) : {}
  const w = typeof o.watched === 'object' && o.watched !== null ? o.watched : {}
  const n = typeof o.nudge === 'object' && o.nudge !== null ? o.nudge : {}
  const watched = { tasks: count(w.tasks, 1e6), lighter: count(w.lighter, 1e6), more: count(w.more, 1e6) }
  return {
    watched: watched.lighter + watched.more <= watched.tasks ? watched : emptyWatched(),
    nudge: { shown: count(n.shown, 100), lastAt: count(n.lastAt, 1e15), optedOut: n.optedOut === true },
  }
}

export const emptyWatch = (): WatchMemory => ({ watched: emptyWatched(), nudge: observeNudgeMemory() })

/**
 * The model the tool asked for, kept at its task's first request: a model in the provider's table
 * (the table's id), with the effort it asked for. Anything else (an alias, a model outside the table)
 * is not kept, and the task is not compared.
 */
export function noteAsked(c: Conversation, model: string | null, effort: Effort | null): Conversation {
  if (!c.task || c.task.asked !== undefined || !model) return c
  const id = answeredModel(c.provider, model)
  if (!id) return c
  return { ...c, task: { ...c.task, asked: { model: id, effort: effort && providerModel(c.provider, id)?.efforts.includes(effort) ? effort : null } } }
}

/**
 * A finished task watched in observe mode, as Claude Code counts it: its pick against the model the
 * tool asked for, by role (the Claude tier with the same role) then effort; short turns and tasks with
 * nothing to compare are not counted.
 */
export function watchFinished(w: Watched, f: Finished, st: Settings): Watched {
  const t = f.task
  const a = t.asked
  if (st.mode !== 'observe' || !a || !t.usage.requests || t.pick.provider !== st.provider) return w
  const pm = providerModel(t.pick.provider, t.pick.model)
  const am = providerModel(st.provider, a.model)
  if (!pm || !am) return w
  const short = t.usage.requests < SHORT_TURN_REQUESTS
  return watchTask(w, { chosen: `${pm.role} ${t.pick.effort}`, baseline: `${am.role} ${a.effort ?? am.defaultEffort ?? 'medium'}`, ...(short ? { short: true } : {}) })
}

/** The environment with a saved mode as MODELMANCER_MODE where that variable is not set (adapters/store.ts withSavedMode). */
export function envWithMode<E extends Record<string, string | undefined>>(env: E, saved: 'on' | 'observe' | 'off' | null): E {
  return env.MODELMANCER_MODE || !saved ? env : { ...env, MODELMANCER_MODE: saved }
}

/**
 * At a new task: the plugin's nudge in this tool's terms, and the memory to keep (null: unchanged).
 * Only when observing because nothing was set: a person who set observe themselves is never asked.
 */
export function observeNote(m: WatchMemory, st: Settings, chosen: boolean, now: number): { note: string | null; next: WatchMemory | null } {
  if (st.mode !== 'observe' || chosen) return { note: null, next: null }
  const note = observeNudge(m.watched, m.nudge, now)
  if (!note) return { note: null, next: null }
  return { note: inTool(note, st.tool), next: { ...m, nudge: { ...m.nudge, shown: m.nudge.shown + 1, lastAt: now } } }
}

// ---------------------------------------------------------------------------------------------
// Reports from the tools' receipts (<tool>-receipts.jsonl), as Claude Code's /mancer week, /mancer
// receipt and its weekly note give them from its own.

/** The tools that write receipts, and their names in reports. */
export const REPORT_TOOLS = ['opencode', 'gemini-cli', 'proxy'] as const
export type ReportTool = (typeof REPORT_TOOLS)[number]
const TOOL_NAME: Record<ReportTool, string> = { opencode: 'OpenCode', 'gemini-cli': 'Gemini CLI', proxy: 'the proxy' }
/** Gemini CLI's hooks see no token counts: its receipts carry none, so its reports show no costs. */
const NO_COST: Partial<Record<ReportTool, string>> = { 'gemini-cli': "Gemini CLI's hooks see no token counts" }
/** Gemini CLI's costs are estimated from the text since receipts carry `estimated`; older ones have none. */
const ESTIMATED = 'costs estimated from the text, about four characters a token'
const costsOf = (tool: ReportTool, list: readonly Receipt[]) => !NO_COST[tool] || list.some((r) => (r as Partial<AdapterReceipt>).estimated)

const num = (x: unknown) => typeof x === 'number' && Number.isFinite(x) && x >= 0
const OUTCOME_SET = new Set(['good', 'bad', 'unknown'])

/** A stored receipt line, checked to the fields the reports read; anything else is skipped. */
export function validReceipt(x: unknown): AdapterReceipt | null {
  if (typeof x !== 'object' || x === null || Array.isArray(x)) return null
  const r = x as Record<string, any>
  const u = r.usage
  if (!num(r.id) || !num(r.endedAt) || !num(r.startedAt) || typeof r.category !== 'string' || typeof r.chosen !== 'string' || !OUTCOME_SET.has(r.outcome)) return null
  if (typeof u !== 'object' || u === null || !['input', 'output', 'cacheRead', 'cacheWrite', 'usd', 'requests'].every((k) => num(u[k]))) return null
  if (!Array.isArray(r.reasons) || !r.reasons.every((w: unknown) => typeof w === 'string')) return null
  return normaliseReceipt({ rival: null, quotaUsed: null, baseline: '', ...r, escalations: num(r.escalations) ? r.escalations : 0, baselineUsd: num(r.baselineUsd) ? r.baselineUsd : u.usd } as Receipt) as AdapterReceipt
}

/**
 * `modelmancer week`: Claude Code's weekly report (core/report.ts weekReport) for each tool with tasks
 * this week or last (or the one asked for), then what learning changed (learned.json, shared by them).
 */
export function weekText(byTool: Partial<Record<ReportTool, readonly Receipt[]>>, learned: Learned | null, now: number, only: ReportTool | null = null): string {
  const start = weekStart(now)
  const out: string[] = []
  for (const tool of only ? [only] : REPORT_TOOLS) {
    const list = (byTool[tool] ?? []).filter((r) => r.endedAt >= start - 7 * 86400_000)
    if (!list.length && !only) continue
    const costs = costsOf(tool, list)
    const label = `${TOOL_NAME[tool]} on this machine${costs && NO_COST[tool] ? ` (${ESTIMATED})` : ''}`
    out.push(inTool(weekReport(list, emptyLearned(), now, { label, ...(costs ? {} : { noCost: NO_COST[tool] }) }), tool))
  }
  if (!out.length) out.push(`No finished tasks in OpenCode, Gemini CLI or the proxy this week or last.`)
  const changes = learned ? learnedLines(learned, start) : []
  if (changes.length) out.push(['Learned this week (Claude picks):', ...changes.slice(0, 5).map((l) => `  ${l}`)].join('\n'))
  return out.join('\n\n')
}

/** `modelmancer receipt`: the last finished tasks (all tools, or one), as /mancer receipt shows them. */
export function receiptsText(list: readonly AdapterReceipt[], count: number, only: ReportTool | null = null): string {
  const mine = list.filter((r) => (REPORT_TOOLS as readonly string[]).includes(r.tool) && (!only || r.tool === only)).sort((a, b) => a.endedAt - b.endedAt).slice(-Math.max(1, Math.min(20, count)))
  if (!mine.length) return `No finished tasks yet${only ? ` in ${TOOL_NAME[only]}` : ''}.`
  return mine.map((r) => `${TOOL_NAME[r.tool as ReportTool]}${r.estimated ? ` (${ESTIMATED})` : ''} · ${receiptText(r, !NO_COST[r.tool as ReportTool] || !!r.estimated)}`).join('\n\n')
}

/**
 * Once a week, at a tool's first session: Claude Code's line about last week (core/report.ts weekNote),
 * from that tool's receipts. The week to keep (null: unchanged) and the note (null: none).
 */
export function weekNoteFor(tool: ReportTool, receipts: readonly Receipt[], noted: string | null, now: number): { week: string | null; note: string | null } {
  const week = isoWeek(now)
  if (noted === week) return { week: null, note: null }
  const note = weekNote(receipts, now, costsOf(tool, receipts))
  return { week, note: note ? inTool(note, tool) : null }
}

// ---------------------------------------------------------------------------------------------
// New models in the tables, and the verdict on them (core/verdict.ts), as in Claude Code.

/** The models the command-line tools last saw in the tables (`provider/model`) and the ones new then (models.json). */
export interface SeenModels {
  seen: string[]
  fresh: string[]
}

const MODEL_KEY = /^[a-z]{2,12}\/[a-z0-9.-]{2,60}$/

/** A stored SeenModels, checked (as the plugin checks its own list): anything else reads as nothing seen. */
export function validSeen(x: unknown): SeenModels | null {
  if (typeof x !== 'object' || x === null || Array.isArray(x)) return null
  const list = (v: unknown) => (Array.isArray(v) ? v.filter((k): k is string => typeof k === 'string' && MODEL_KEY.test(k)).slice(0, 500) : [])
  return { seen: list((x as Record<string, unknown>).seen), fresh: list((x as Record<string, unknown>).fresh) }
}

/**
 * Models new in the tables since these tools last looked, as Claude Code notices them at a session's
 * start: the list to keep (null: unchanged) and the note (null: nothing new; a first run only takes
 * note). The verdict is the command's (`modelmancer verdict`), as /mancer verdict is the plugin's.
 */
export function noticeModels(prev: SeenModels | null): { next: SeenModels | null; note: string | null } {
  const all = tableModels()
  const seen = prev?.seen ?? []
  if (seen.length === all.length && all.every((k) => seen.includes(k))) return { next: null, note: null }
  const fresh = newModels(seen)
  const next = { seen: all, fresh: fresh.length ? fresh.map((x) => `${x.provider}/${x.model.id}`) : prev?.fresh ?? [] }
  if (!fresh.length) return { next, note: null }
  const names = fresh.map((x) => x.model.name)
  return { next, note: `ModelMancer: new models it now knows: ${names.slice(0, 3).join(', ')}${names.length > 3 ? ` and ${names.length - 3} more` : ''}. modelmancer verdict shows what your own results say (no verdict until there are some).` }
}

/** The models a verdict is about: the one named, else the ones new in the tables since these tools last looked. */
export const verdictIds = (model: string | null, seen: SeenModels | null): string[] => (model ? [model.slice(0, 60)] : (seen?.fresh ?? []).map((k) => k.slice(k.indexOf('/') + 1)))

/**
 * The verdict on a model (or on the models new since these tools last looked) from the results
 * recorded on this machine (outcomes.json: every command-line tool), as Claude Code's /mancer verdict
 * gives it from its own: against what runs each kind of work now.
 */
export function verdictReport(model: string | null, outcomes: ProviderOutcomes | null, seen: SeenModels | null): string {
  const ids = verdictIds(model, seen)
  if (!ids.length) return 'No new models since ModelMancer last checked. modelmancer verdict <model id> judges any model it knows against what runs each kind of work now, from your own results.'
  const out: string[] = []
  for (const id of ids.slice(0, 5)) {
    const provider = PROVIDER_IDS.find((p) => providerModel(p, id))
    const v = provider ? modelVerdict({ model: id, current: currentPicks(outcomes, provider, id), local: outcomes, tool: null, codebase: null }) : null
    out.push(v ? verdictText(v) : `${id}: not in ModelMancer's tables.`)
  }
  return out.join('\n\n')
}

/** The plugin's toast limits (hooks/register.ts toast): at most 6 notes on screen in 10 minutes. */
export const TOAST_LIMIT = 6
export const TOAST_WINDOW = 10 * 60_000

/**
 * The notes a tool can show on the person's screen (Gemini CLI's systemMessage), within the
 * plugin's toast limits: at most TOAST_LIMIT in TOAST_WINDOW, and never one of the last 20 again.
 */
export function forPerson(c: Conversation, lines: readonly string[], now: number): { conversation: Conversation; lines: string[] } {
  if (!lines.length) return { conversation: c, lines: [] }
  let at = (c.shown?.at ?? []).filter((x) => now - x < TOAST_WINDOW && x <= now)
  let recent = c.shown?.recent ?? []
  const out: string[] = []
  for (const l of lines) {
    if (!l || at.length >= TOAST_LIMIT || recent.includes(l) || out.includes(l)) continue
    out.push(l)
    at = [...at, now]
    recent = [...recent, l].slice(-20)
  }
  return { conversation: out.length ? { ...c, shown: { at, recent } } : c, lines: out }
}

/** The settings for this conversation: without the models found unavailable here, observing once it stepped back. */
function avoiding(st: Settings, c: Conversation): Settings {
  if (!c.unavailable?.length && !c.observing) return st
  const all = st.only ?? PROVIDER_TABLES[st.provider].models.map((m) => m.id)
  return { ...st, ...(c.unavailable?.length ? { only: all.filter((id) => !c.unavailable!.includes(id)) } : {}), ...(c.observing ? { mode: 'observe' as const } : {}) }
}

/**
 * The table model an API's answer names: its id, or the id with a date or version after it
 * (gpt-6.2-sol-2026-11-01, gemini-4-neon-001); for Claude, the role's current model, as the plugin
 * reads a response's model (core/models.ts tierOf). Null when it is none of this provider's.
 */
export function answeredModel(provider: ProviderId, answered: string): string | null {
  if (provider === 'anthropic') {
    const t = tierOf(answered)
    return t ? MODEL_IDS.anthropic[t] ?? null : null
  }
  const a = answered.toLowerCase().replace(/^models\//, '')
  let best: string | null = null
  for (const m of PROVIDER_TABLES[provider].models) {
    const id = m.id.toLowerCase()
    if ((a === id || a.startsWith(`${id}-`) || a.startsWith(`${id}@`)) && (!best || id.length > best.length)) best = m.id
  }
  return best
}

/**
 * The model that answered a request ModelMancer set, checked as Claude Code checks it (core/session.ts
 * onMainResponse): a different one means the pick is not served here (an account without it, a
 * gateway, a safety fallback). It is not picked again in this conversation; once two picks were
 * answered by other models, something else decides the model, and the conversation steps back to
 * observing. Claude picks are compared by role, as the plugin does. On mode only.
 */
export function onAnswered(c: Conversation, requested: string, answered: string | null, st: Settings): Conversation {
  if (st.mode !== 'on' || c.observing || !answered) return c
  const got = answeredModel(c.provider, answered)
  const want = c.provider === 'anthropic' ? answeredModel('anthropic', requested) : requested
  if (!got || !want || got === want || (c.unavailable ?? []).includes(want)) return c
  const name = (id: string) => providerModel(c.provider, id)?.name ?? id
  const unavailable = [...(c.unavailable ?? []), want]
  const observing = unavailable.length >= 2
  const notes = [
    ...(c.notes ?? []),
    `ModelMancer: ${name(want)} was answered by ${name(got)}; not picking ${name(want)} again in this conversation`,
    ...(observing ? ['ModelMancer: another setting, gateway or router is choosing the model here, so ModelMancer only observes this conversation.'] : []),
  ]
  return { ...c, unavailable, notes, ...(observing ? { observing: true, ...(c.task ? { task: { ...c.task, observed: true } } : {}) } : {}) }
}

/** route()'s pick in the provider's own terms. */
function toPick(r: RouteResult, st: Settings): TurnPick | null {
  const claude = st.provider === 'anthropic'
  const apiId = st.provider === 'anthropic' ? MODEL_IDS.anthropic[r.tier] ?? null : PROVIDER_TABLES[st.provider].models.find((m) => m.name === r.modelName)?.id ?? null
  if (!apiId) return null
  const risky = { ...(r.risky ? { risky: true } : {}), ...(claude && r.learn ? { learn: r.learn } : {}) }
  const requests = r.estimate.requests ? { requests: r.estimate.requests } : {}
  if (st.only && !st.only.includes(apiId)) return narrowTo(st, r.category, r.tier, r.effort, { category: r.category, size: r.size, reasons: r.reasons.slice(0, 3), estimate: r.estimate.usd, ...requests, ...risky })
  const name = st.provider === 'anthropic' ? `Claude ${r.tier.charAt(0).toUpperCase()}${r.tier.slice(1)}` : r.modelName ?? apiId
  const need = r.calibration?.target ?? `${r.tier} ${r.effort}`
  return { provider: st.provider, model: apiId, modelName: name, effort: r.effort, need, category: r.category, size: r.size, reasons: r.reasons.slice(0, 3), estimate: r.estimate.usd, ...requests, ...risky }
}

/** When the tool offers fewer models than the table: the provider's pick among the ones it offers. */
function narrowTo(st: Settings, category: string, tier: Tier, effort: Effort, rest: Pick<TurnPick, 'category' | 'size' | 'reasons' | 'estimate' | 'requests' | 'risky' | 'learn'>): TurnPick | null {
  const cat = (category === 'follow-up' ? 'coding' : category) as Parameters<typeof quality>[0]
  const p = pickFor({ provider: st.provider, category: cat, need: quality(cat, tier, effort), floor: st.floor, minEffort: st.effort && EFFORTS.indexOf(st.effort) > 1 ? st.effort : null, fixedEffort: st.fixedEffort ?? null, only: st.only, balancedEffort: effort, local: st.outcomes, pooled: pooledFor(st) })
  if (!p) return null
  return { provider: st.provider, model: p.model.id, modelName: p.model.name, effort: p.effort, need: `${tier} ${effort}`, ...rest, reasons: [...rest.reasons, ...p.reasons].slice(0, 3) }
}

/** A pinned role or effort (m:opus, m:high) in the provider's own terms. */
export function pinned(p: TurnPick, c: Conversation, st: Settings): TurnPick {
  let out = p
  if (c.pinTier) {
    const models = PROVIDER_TABLES[st.provider].models.filter((m) => !st.only || st.only.includes(m.id))
    // The provider's model with that role, or the nearest stronger one, or its strongest.
    const want = TIERS.indexOf(c.pinTier)
    const m = models.find((x) => TIERS.indexOf(x.role) === want) ?? models.find((x) => TIERS.indexOf(x.role) > want) ?? models[models.length - 1]
    if (m) {
      const { teamModel: _, ...own } = out
      out = { ...own, model: m.id, modelName: m.name, effort: m.efforts.includes(out.effort) ? out.effort : nearestEffort(m.efforts, out.effort) }
    }
  }
  if (c.pinEffort) {
    const m = providerModel(st.provider, out.model)
    out = { ...out, effort: m ? nearestEffort(m.efforts, c.pinEffort) : c.pinEffort }
  }
  return out
}

/** The nearest effort a model accepts: never lower when it can be helped. */
export function nearestEffort(allowed: readonly Effort[], e: Effort): Effort {
  const i = EFFORTS.indexOf(e)
  return EFFORTS.slice(i).find((x) => allowed.includes(x)) ?? [...EFFORTS.slice(0, i)].reverse().find((x) => allowed.includes(x)) ?? e
}

export interface Finished {
  task: Task
  /** The outcome judged from the task's signals. */
  outcome: 'good' | 'bad' | 'unknown'
}

export interface Step {
  conversation: Conversation
  /** The pick for this request, or null to leave the tool's own model and effort. */
  pick: TurnPick | null
  newTask: boolean
  finished: Finished | null
  /**
   * What the Claude Code plugin attaches beside the prompt for the model when a task starts, in on
   * mode (route's context): risk reminders, then the split suggestion. For the request only: the
   * split suggestion quotes the person's words, so it is never stored.
   */
  context: string[]
  /**
   * A correction of a Claude pick in on mode, as Claude Code learns it: a stronger or weaker model
   * pinned mid-task, or an m:wrong note that says which way. The adapter applies it to learned.json
   * (learnVocabFrom): the request's hashed features, which way the pick was off.
   */
  teach?: { features: string[]; direction: 1 | -1 }
  /** The fresh-session advice's memory changed: the adapter keeps it for this tool's next sessions. */
  nudge?: NudgeMemory
}

const RANK = (t: Tier) => TIERS.indexOf(t)

/**
 * The person's newest words (null when the request continues a turn: tool results, a resent
 * request). Overrides first, then signals for the current task, then a new task when the words ask
 * for new work.
 */
/** What the adapter asks for a second opinion: the provider's small model, the fixed instruction and the person's own words. */
export interface OpinionAsk {
  model: string
  system: string
  prompt: string
}

/**
 * Whether this message gets a second opinion, as Claude Code decides it (core/second.ts shouldAsk):
 * turned on, on mode, a new task, enough characters of
 * the person's own words or more, not pasted material, at most 60 a conversation. The adapter then
 * asks (adapters/opinion.ts) and hands the answer to onUserText in Settings.opinion.
 */
export function opinionAsk(c: Conversation, text: string | null, st: Settings): OpinionAsk | null {
  if (!st.secondOpinion || st.mode !== 'on' || c.off || !text) return null
  const { overrides, rest } = parseOverrides(text)
  const words = rest.trim()
  if (!words || overrides.some((o) => o.kind === 'off' || o.kind === 'tier') || (c.task && kindOf(words) !== 'new-task')) return null
  if (!shouldAsk(readTask(words), ownWords(words), c.opinions ?? 0, { ...SECOND_OPINION_DEFAULTS, enabled: true })) return null
  const model = opinionModel(c.provider)
  return model ? { model, system: OPINION_SYSTEM, prompt: opinionPrompt(ownWords(words)) } : null
}

export function onUserText(c0: Conversation, text: string | null, st0: Settings, now: number): Step {
  // As the plugin's planner: models found unavailable here are not picked, and a conversation that
  // stepped back to observing picks as observe mode does.
  const st = avoiding(st0, c0)
  let c: Conversation = { ...c0 }
  let finished: Finished | null = null
  let newTask = false
  let context: string[] = []
  let teach: Step['teach'] = undefined
  let nudge: NudgeMemory | undefined
  // Corrections teach the vocabulary (Claude picks, on mode), once, in the message where they are typed.
  const correct = (task: Task | null, direction: number, why: string) => {
    if (!task || !direction || st.mode !== 'on' || c.off || task.pick.provider !== 'anthropic' || !task.features?.length) return
    teach = { features: task.features, direction: direction > 0 ? 1 : -1 }
    c = { ...c, notes: [...(c.notes ?? []), `ModelMancer: noted, the pick was ${why}; learned for requests like this one`].slice(-10) }
  }
  const h = text === null ? null : hash(text)
  if (text !== null && h !== c.lastHash) {
    c.lastHash = h
    if (st.opinion) c.opinions = (c.opinions ?? 0) + 1
    // A message's own effort (a progress question, the pace) holds for that message only.
    if (c.task && c.pick) c.pick = c.task.pick
    const previous = c.lastPromptAt ?? null
    c.lastPromptAt = now
    const { overrides, rest } = parseOverrides(text)
    let task = c.task
    for (const o of overrides) {
      if (o.kind === 'tier') {
        // A stronger role asked for in the middle of a task: the pick was too weak for it.
        const diff = task && c.pick ? RANK(o.tier) - RANK(providerModel(st.provider, c.pick.model)?.role ?? 'haiku') : 0
        if (task && diff > 0) task = { ...task, escalations: task.escalations + 1 }
        // As Claude Code: a stronger pin says the pick was too weak, a weaker one that it was too strong.
        // Mid-task only: a pin typed with a new task's words is that task's setting, not a correction.
        if (c.pinTier !== o.tier && (!rest.trim() || kindOf(rest.trim()) !== 'new-task')) correct(task, diff, diff > 0 ? 'too weak' : 'stronger than needed')
        c.pinTier = o.tier
      } else if (o.kind === 'effort') {
        if (task && c.pick && EFFORTS.indexOf(o.effort) > EFFORTS.indexOf(c.pick.effort)) task = { ...task, escalations: task.escalations + 1 }
        c.pinEffort = o.effort
      } else if (o.kind === 'auto') (c.pinTier = null), (c.pinEffort = null), (c.off = false)
      else if (o.kind === 'off') c.off = true
      else if (o.kind === 'on' || o.kind === 'observe') c.off = false
      else if (o.kind === 'feedback' && task) task = { ...task, signals: { ...task.signals, feedback: o.value, feedbackWhy: o.why } }
      // m:wrong <note>: the note is the person's own text, read for which way and never kept.
      else if (o.kind === 'wrong') {
        const d = wrongDirection(o.note)
        correct(task, d, d > 0 ? 'too weak' : 'stronger than needed')
      }
    }
    const words = rest.trim()
    const kind = words ? kindOf(words) : null
    if (task && kind) {
      const sig = { ...task.signals }
      if (kind === 'negative') sig.negative++
      if (kind === 'positive') sig.positive++
      if (kind === 'approval') sig.approved = true
      if (/\b(revert|undo|roll ?back)\b/i.test(words) && words.length < 200) sig.reverted = true
      task = { ...task, signals: sig }
    }
    c.task = task
    if (words && (!c.pick || kind === 'new-task')) {
      const pl = planned(words, { ...st, provider: c.provider }, now, c)
      if (pl) {
        context = pl.context
        const previousTask = c.task
        if (c.task) finished = { task: c.task, outcome: judgeOutcome(c.task.signals) }
        // The task just finished, with its files: the same files fixed soon after mean it needed rework.
        if (finished) {
          const ref = workRef(finished, { ...st, provider: c.provider }, now)
          if (ref) c = { ...c, lastFinished: ref }
          else delete c.lastFinished
        }
        c.pick = pl.pick
        c.task = { id: c.nextId, startedAt: now, pick: pl.pick, usage: zero(), signals: noSignals(), escalations: 0, helpers: 0, files: [], startEstimate: pl.pick.estimate ?? null, startRequests: pl.pick.requests ?? null, ...(pl.kept ? { kept: pl.kept } : {}), ...(c.provider === 'anthropic' ? { features: features(words).slice(0, 400) } : {}), ...(soundsLikeFix(words) ? { fix: true } : {}) }
        c.nextId++
        newTask = true
        // The second opinion's kind of work (core/second.ts merge).
        const op = st.opinion?.opinion
        if (op && !c.off && c.task.kept) {
          c = carryOn(c, st, now, (s, env) => ({ state: s.task ? applyRead(s, mergeOpinion(s.task.read, op, ownWords(words)), env) : s, notes: [] }))
        }
        // Many steps in an app: a helper's job, where this tool's helpers get a model of their own.
        const handoff = st.mode === 'on' && !c.off && allows(st, 'delegation') ? appHandoff(c.task?.kept?.task) : null
        if (handoff) context = [...context, handoff]
        c = settleStart(c, st, now)
        // Stretch mode: told once per conversation, as the plugin tells it once per session, and only when it made this task cheaper.
        if (pl.stretchNote && !c.stretchTold && !c.off && c.task?.kept && ranStretched(c.task.kept.task)) c = { ...c, stretchTold: true, notes: [...(c.notes ?? []), pl.stretchNote].slice(-10) }
        if (!c.off) {
          c = advise(c, previousTask, words, pl.pick.category, st, now)
          if (c.nudge && !sameNudge(c.nudge, st.freshMemory)) nudge = { ...c.nudge, pending: false }
        }
      }
    } else if (words && c.task?.kept) c = followUp(c, words, st, now, previous)
  }
  const pick = currentPick(c, st)
  if (c.task) c = { ...c, task: liftedBy(ranOn(c.task, pick), c, pick, st) }
  return { conversation: c, pick, newTask, finished, context, ...(teach ? { teach } : {}), ...(nudge ? { nudge } : {}) }
}

/**
 * A new task's cheaper step (stretch mode, or a learned start), settled against what this conversation
 * really runs: the person's pins, the team's model and rules and the models this tool offers may give the
 * same model and effort as without it. Then the task did not start cheaper: it is not marked or
 * learned from as such, and its commits are no "cheaper work" (core/learn.ts levelOf).
 */
function settleStart(c: Conversation, st: Settings, now: number): Conversation {
  const t = c.task
  if (!t?.kept?.task.cheaper) return c
  const s = { ...st, provider: c.provider }
  const r = replan(t.kept, optionsFor(s), s.repo, now, s.outcomes, moreFor(s, c), (state, env) => ({ state: planTask({ ...state, task: atUsualStart(state.task!) }, env), notes: [] }))
  const usual = r ? toPick(r.result, s) : null
  if (!usual) return c
  const runs = (pick: TurnPick) => {
    const p = currentPick({ ...c, pick }, st)
    return p ? `${p.model} ${p.effort}` : ''
  }
  if (runs(t.pick) !== runs(usual)) return c
  const level = (p: TurnPick): TurnPick => (p.learn ? { ...p, learn: { ...p.learn, level: p.learn.level + 1 } } : p)
  return { ...c, pick: c.pick && level(c.pick), task: { ...t, pick: level(t.pick), kept: { ...t.kept, task: { ...t.kept.task, cheaper: false } } } }
}

const sameNudge = (a: NudgeMemory, b: NudgeMemory | null | undefined) => !!b && a.lastAt === b.lastAt && a.ignored === b.ignored && a.snoozeUntil === b.snoozeUntil

/**
 * At a new task, the Claude Code plugin's advice on a long conversation (its prompt handler): an
 * unrelated task in a conversation of 150k tokens or more suggests a fresh session (core/session.ts
 * freshNudge: at most once an hour, quiet for a week after three passed over); else, from 180k
 * tokens, how to keep it smaller (contextAdvice). In this tool's own commands. Only the new task's
 * words and the last task's file names are read; neither is kept.
 */
function advise(c: Conversation, previous: Task | null, words: string, category: string, st: Settings, now: number): Conversation {
  const tool = st.tool
  // Its quiet hour and quiet week hold across this tool's sessions (nudges.json), as the plugin keeps
  // them; whether it was just shown and not yet acted on is this conversation's.
  const memory = st.freshMemory ? { ...st.freshMemory, pending: c.nudge?.pending ?? false } : c.nudge ?? freshNudgeMemory()
  const s = { contextTokens: c.contextTokens ?? 0, baseTier: 'opus' as Tier, task: { text: words, category }, lastFinished: previous ? { files: previous.files ?? [], category: previous.pick.category } : null }
  const fresh = freshNudge(s, { now }, memory)
  const advice = fresh ?? contextAdvice(s)
  const notes = advice ? [...(c.notes ?? []), inTool(advice, tool)].slice(-10) : c.notes
  return { ...c, nudge: nudgeAfterTask(memory, now, !!fresh), ...(notes ? { notes } : {}) }
}

/** The plugin's advice with this tool's commands in place of Claude Code's (/mancer handoff, /compact). */
export function inTool(text: string, tool: AdapterTool): string {
  const own = tool === 'opencode'
  return text
    .replace(
      '/mancer on lets it pick, now and in new sessions.',
      own ? 'modelmancer on lets it pick from its next session (or "mode": "on" in its options).' : tool === 'proxy' ? 'Start the proxy without --observe to let it pick.' : 'modelmancer on lets it pick (or MODELMANCER_MODE=on).',
    )
    .replace('/mancer on lets it.', own ? 'modelmancer on lets it from its next session (or "mode": "on" in its options).' : tool === 'proxy' ? 'Start the proxy without --observe to let it.' : 'modelmancer on lets it.')
    .replace('/mancer on switches it back.', own ? 'modelmancer on switches it back from its next session.' : tool === 'proxy' ? 'Restart the proxy to switch it back.' : 'modelmancer on switches it back.')
    .replace('(/mancer on keeps it on in new sessions)', tool === 'proxy' ? '(start the proxy without --observe to keep it on)' : '(modelmancer on keeps it on)')
    .replace('/mancer week for details.', 'modelmancer week shows the details.')
    .replace('(/mancer handoff writes a summary to paste)', own ? '(ask for a handoff summary and paste it into /new)' : '(ask for a handoff summary to paste there)')
    .replace(
      '/mancer stretch off turns it off.',
      own ? 'Set "stretch": "off" in its options (or MODELMANCER_STRETCH=off) to turn it off.' : tool === 'proxy' ? 'Start the proxy with --stretch off to turn it off.' : 'MODELMANCER_STRETCH=off turns it off.',
    )
    .replace('/mancer handoff writes a summary to paste there.', own ? 'Ask for a handoff summary (goal, what is done, next steps) and paste it into a new session (/new).' : 'Ask for a handoff summary (goal, what is done, next steps) and paste it into a new conversation.')
    .replace(
      'Delegate noisy work (searches, logs, test output) to helper agents, run /compact, or start fresh with /mancer handoff.',
      own ? 'Hand noisy work (searches, logs, test output) to subagents, run /compact, or start a new session (/new) with a handoff summary.' : 'Compact the conversation, or start a new one with a handoff summary.',
    )
}

/**
 * A message that continues the task, read by the plugin itself (core/session.ts onPrompt) on the kept
 * task: an approval after a plan moves the task to building (one effort level lower from then on);
 * a progress question runs low, and quick replies run one effort step lower, for this message only. The plugin's floors for risky work hold.
 */
function followUp(c: Conversation, words: string, st: Settings, now: number, previous: number | null): Conversation {
  const t = c.task!
  const s = { ...st, provider: c.provider }
  const o = optionsFor(s)
  const more = moreFor(s)
  const r = replan(t.kept!, o, s.repo, now, s.outcomes, more, (state, env) => {
    const p = engineFollowUp({ ...state, lastPromptAt: previous ?? 0 }, words, env)
    return { state: p.state, notes: p.notes }
  })
  if (!r) return c
  // The task's own pick from now on: what this message changed for the task, without its own effort.
  const task = replan(r.kept, o, s.repo, now, s.outcomes, more, (state) => ({ state, notes: [] }))
  const taskPick = task ? toPick(task.result, s) : null
  const messagePick = toPick(r.result, s)
  const learn = t.pick.learn ? { learn: t.pick.learn } : {}
  const notes = [...(c.notes ?? []), ...r.notes].slice(-10)
  return {
    ...c,
    task: { ...t, kept: r.kept, ...(taskPick ? { pick: { ...taskPick, ...learn } } : {}) },
    ...(messagePick ? { pick: { ...messagePick, ...learn } } : taskPick ? { pick: { ...taskPick, ...learn } } : {}),
    ...(notes.length ? { notes } : {}),
  }
}

/** The task with the team's model it runs on now (or none), for its receipt and outcome record. */
function ranOn(t: Task, pick: TurnPick | null): Task {
  if (pick?.teamModel) return t.team?.model === pick.teamModel && t.team.effort === pick.effort ? t : { ...t, team: { model: pick.teamModel, effort: pick.effort } }
  if (!t.team) return t
  const { team: _, ...rest } = t
  return rest
}

/** A cheaper start raised by a pin, or by a team rule for a changed file, did not run cheaper throughout (core/session.ts noteLift). */
function liftedBy(t: Task, c: Conversation, pick: TurnPick | null, st: Settings): Task {
  if (!pick || !t.kept?.task.cheaper || t.kept.task.lifted) return t
  const own = currentPick({ ...c, pinTier: null, pinEffort: null, task: { ...t, files: [] } }, st)
  const role = (p: TurnPick) => RANK(providerModel(c.provider, p.model)?.role ?? 'haiku')
  if (!own || (role(pick) <= role(own) && EFFORTS.indexOf(pick.effort) <= EFFORTS.indexOf(own.effort))) return t
  return { ...t, kept: { ...t.kept, task: { ...t.kept.task, lifted: true } } }
}

/**
 * The pick in force for a conversation; null when off. In order, as in the Claude Code plugin
 * (core/session.ts planTask and applied): the task's own pick, which follows the plugin's handling
 * of changed files and failing checks (carryOn); the team's model for this kind of
 * work in its place where it applies (teamPick), or, once a check kept failing on it, at least the
 * stronger role it stepped up to; the person's pins (m:opus replaces the model, the team's included;
 * m:high sets the effort); then the team's floors, which may raise the model above the team's.
 */
export function currentPick(c: Conversation, st: Settings): TurnPick | null {
  if (c.off || !c.pick) return null
  const s = { ...avoiding(st, c), provider: c.provider }
  const files = c.task?.files ?? []
  // The pick for this message: the task's, as the plugin re-planned it, with this message's own effort.
  let p = c.pick
  // A model another one answered for (onAnswered): the provider's pick for the same need among the
  // others, as the plugin's planner leaves out a role found unavailable; kept when none is left.
  if (c.unavailable?.includes(p.model)) {
    const [t, e] = p.need.split(' ')
    const tier = (TIERS as readonly string[]).includes(t ?? '') ? (t as Tier) : providerModel(s.provider, p.model)?.role ?? 'sonnet'
    const effort = (EFFORTS as readonly string[]).includes(e ?? '') ? (e as Effort) : p.effort
    p = narrowTo(s, p.category, tier, effort, { category: p.category, size: p.size, reasons: p.reasons, estimate: p.estimate, ...(p.risky ? { risky: true } : {}) }) ?? p
  }
  const step = c.task?.stepUp
  let team = c.pinTier || c.task?.teamEnded ? null : teamPick(p, s, files)
  // An escalation asked for a stronger model than the team's: the team's model gives way (as in planTask).
  if (team && step && RANK(providerModel(s.provider, team.model)?.role ?? 'haiku') < RANK(step)) team = null
  if (team) p = team
  else if (c.task?.stepUp) p = raiseRole(p, c.task.stepUp, null, s, 'a check kept failing: stronger model')
  // A held commit reviewed by the main model itself: on the plugin's reviewer model until the next commit runs.
  if (c.task?.reviewHeld && s.reviewer === 'self') {
    const r = reviewerFor(s, c.task.reviewHeld)
    if (r && RANK(providerModel(s.provider, r.model)?.role ?? 'haiku') >= RANK(providerModel(s.provider, p.model)?.role ?? 'haiku')) {
      const { teamModel: _, ...rest } = p
      p = { ...rest, model: r.model, modelName: r.modelName, effort: r.effort, reasons: ['a commit is held for review: the reviewer\'s model', ...p.reasons].slice(0, 3) }
    }
  }
  p = withPolicy(pinned(p, c, s), files, s)
  // The team's model only while the request still runs on it (a team rule may have raised it).
  if (p.teamModel && p.teamModel !== p.model) {
    const { teamModel: _, ...rest } = p
    p = rest
  }
  return p
}

const categoryOf = (c: string) => (c === 'follow-up' ? 'coding' : c) as Parameters<typeof quality>[0]

/**
 * The team's model for this kind of work in place of the own pick, or null to keep the own pick.
 * The rules of core/session.ts planTask: the policy's model for the maker of this provider
 * (core/policy.ts teamModelFor: never for security, debugging, architecture, analysis or
 * orchestration); only a model in the provider's table that the tool offers (`only`), and Fable
 * only where the plan includes it; not below the person's floor setting; on risky work (its
 * words, or a team rule marking a changed file risky) never a weaker model role than the own pick.
 * The effort is what the task needs on that model, never below the person's explicit higher effort.
 */
export function teamPick(p: TurnPick, st: Settings, files: readonly string[] = []): TurnPick | null {
  const category = categoryOf(p.category)
  const id = teamModelFor(st.policy, category, p.provider as ModelMaker)
  const m = id ? providerModel(p.provider, id) : null
  if (!id || !m || (st.only && !st.only.includes(id))) return null
  if (m.role === 'fable' && st.fable !== 'included') return null
  if (RANK(m.role) < RANK(st.floor)) return null
  const own = providerModel(p.provider, p.model)
  const risky = !!p.risky || policyFloors(st.policy, files).risk !== 'normal'
  if (risky && own && RANK(m.role) < RANK(own.role)) return null
  const reasons = [`team's model for ${category}`, ...p.reasons].slice(0, 3)
  if (id === p.model) return { ...p, teamModel: id, reasons }
  const [tier, effort] = p.need.split(' ') as [Tier, Effort]
  const minEffort = st.effort && EFFORTS.indexOf(st.effort) > EFFORTS.indexOf('medium') ? st.effort : null
  const need = TIERS.includes(tier) && EFFORTS.includes(effort) ? quality(category, tier, effort) : null
  const at = need === null ? null : pickFor({ provider: p.provider, category, need, minEffort, allowMax: p.effort === 'max', fixedEffort: st.fixedEffort ?? null, only: [id], hard: true, balancedEffort: p.effort, local: st.outcomes, pooled: pooledFor(st) })
  const e = at?.effort ?? nearestEffort(m.efforts, minEffort && EFFORTS.indexOf(minEffort) > EFFORTS.indexOf(p.effort) ? minEffort : p.effort)
  return { ...p, model: id, modelName: m.name, effort: e, teamModel: id, reasons }
}

/** The provider's cheapest model with at least this role (its strongest when it has none that high), if stronger than the pick's. */
function raiseRole(p: TurnPick, floor: Tier, effortFloor: Effort | null, st: Settings, reason: string | null): TurnPick {
  const category = categoryOf(p.category)
  const want = TIERS.indexOf(floor)
  const now = providerModel(p.provider, p.model)
  if (!now || TIERS.indexOf(now.role) >= want) return p
  const top = Math.max(...PROVIDER_TABLES[p.provider].models.filter((m) => !st.only || st.only.includes(m.id)).map((m) => TIERS.indexOf(m.role)))
  const floorTier = TIERS[Math.min(want, top)]!
  const up = pickFor({ provider: p.provider, category, need: quality(category, floorTier, effortFloor ?? p.effort), floor: floorTier, minEffort: effortFloor, fixedEffort: st.fixedEffort ?? null, only: st.only, hard: true, local: st.outcomes, pooled: pooledFor(st) })
  if (!up || TIERS.indexOf(up.model.role) <= TIERS.indexOf(now.role)) return p
  const { teamModel: _, ...rest } = p
  return { ...rest, model: up.model.id, modelName: up.model.name, effort: EFFORTS.indexOf(up.effort) > EFFORTS.indexOf(p.effort) ? up.effort : nearestEffort(up.model.efforts, p.effort), ...(reason ? { reasons: [reason, ...p.reasons].slice(0, 3) } : {}) }
}

/**
 * The team's floors on a pick: at least the model role and effort its path rules name for the files
 * the task changed, and at least its effort floor for the kind of work. Never lower: a pick already
 * above a floor stays as it is. The model is the provider's own cheapest one with that role or above.
 */
export function withPolicy(p: TurnPick, files: readonly string[], st: Settings): TurnPick {
  const policy = st.policy
  if (!policy) return p
  const category = (p.category === 'follow-up' ? 'coding' : p.category) as Parameters<typeof quality>[0]
  const pf = policyFloors(policy, files)
  const ef = effortFloorFor(category, undefined, policy)
  const effortFloor = [pf.effort, ef].filter((e): e is Effort => !!e).sort((a, b) => EFFORTS.indexOf(b) - EFFORTS.indexOf(a))[0] ?? null
  let out = p
  const reasons: string[] = pf.matched.slice(0, 2).map((m) => `team rule ${m}`)
  if (ef && !reasons.length) reasons.push(`team floor for ${category}`)
  // Fable has no counterpart elsewhere: the strongest role a provider has stands in for it.
  if (pf.tier) out = raiseRole(out, pf.tier, effortFloor, st, null)
  if (effortFloor && EFFORTS.indexOf(out.effort) < EFFORTS.indexOf(effortFloor)) {
    const m = providerModel(out.provider, out.model)
    const raised = m ? nearestEffort(m.efforts, effortFloor) : effortFloor
    if (EFFORTS.indexOf(raised) > EFFORTS.indexOf(out.effort)) out = { ...out, effort: raised }
  }
  return out === p ? p : { ...out, reasons: [...reasons, ...p.reasons].slice(0, 3) }
}

/**
 * A file the tool changed during the task. Only the path is kept, for team path rules; with the
 * settings, the plugin's own handling follows (core/session.ts onFileChange: the file's risk by
 * fileRisk, with an add-on's path rules; twelve files; its note), and the pick with it.
 */
// ---------------------------------------------------------------------------------------------
// Rework, as in Claude Code (core/session.ts onFileChange, onCommand; hooks/register.ts learnRework):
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
  return ref.provider === 'anthropic' ? recordOutcome(learned, ref.repo, ref.category, ref.shift, 'bad', 0, ref.risky, now, 1, Math.max(0, ref.shift)) : null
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
    (s) => {
      const o = engineMainTool(s, r)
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
export function onCommand(c: Conversation, command: string, failed: boolean, st?: Settings, output = '', now?: number): Conversation {
  if (!c.task) return c
  let next: Conversation = { ...c, task: { ...c.task, signals: commandSignals(c.task.signals, command, failed) } }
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

/**
 * A helper's pick: the plugin's helper reading of the brief, then the provider's own model for it.
 * As in Claude Code (core/session.ts onAgentSpawn): a learner's advice for helpers of this job and
 * kind of work (Claude picks), and the parent task's risky files raise a helper that writes code.
 */
export function helperPick(brief: string, parentModel: string | null, st: Settings, parent: KeptTask | null = null): TurnPick | null {
  const p = helperPickRaw(brief, parentModel, st, parent)
  // The team's effort floor for the helper's kind of work holds for helpers too.
  return p ? withPolicy(p, [], st) : null
}

function helperPickRaw(brief: string, parentModel: string | null, st: Settings, parent: KeptTask | null): TurnPick | null {
  const parentTier = (parentModel && providerModel(st.provider, parentModel)?.role) || 'sonnet'
  const claude = st.provider === 'anthropic'
  const limits = { available: claude ? TIERS.filter((t) => t !== 'fable' || st.fable !== 'off') : TIERS.filter((t) => t !== 'fable'), fable: claude ? st.fable : ('off' as const), interactive: false, quotaUsed: null, maxEffort: null }
  const state = parent ? { ...initialState('on'), task: parent.task } : initialState('on')
  const a = onAgentSpawn(state, brief, { ...defaultEnv(0), repo: st.repo.name, limits, advice: claude ? (st.advice ?? null) : null }, { parentTier })
  if (!a) return null
  const rest = { category: a.category, size: 'small' as const, reasons: a.reasons.slice(0, 3), estimate: null }
  if (st.provider === 'anthropic') {
    const id = MODEL_IDS.anthropic[a.tier]
    if (!id || (st.only && !st.only.includes(id))) return narrowTo(st, a.category, a.tier, a.effort, rest)
    return { provider: 'anthropic', model: id, modelName: `Claude ${a.tier.charAt(0).toUpperCase()}${a.tier.slice(1)}`, effort: a.effort, need: `${a.tier} ${a.effort}`, ...rest }
  }
  return narrowTo(st, a.category, a.tier, a.effort, rest)
}

// ---------------------------------------------------------------------------------------------
// What a finished task leaves behind: a receipt and, when the outcome is known, an outcome record.

/** A receipt in the plugin's shape, tagged with the tool and the provider. */
export type AdapterReceipt = Receipt & { tool: AdapterTool; provider: ProviderId; model: string; /** Usage estimated from the text (Gemini CLI), not counted by the provider. */ estimated?: true }

/** One finished task's outcome: what `modelmancer record` takes, plus the tool. */
export interface OutcomeRecord {
  v: 1
  at: number
  tool: AdapterTool
  provider: ProviderId
  model: string
  effort: Effort
  category: Receipt['category']
  outcome: OutcomeKind
}

/** The receipt and the outcome record for a finished task. Short turns and unknown outcomes teach nothing. */
export function finishedRecords(f: Finished, st: Settings, endedAt: number): { receipt: AdapterReceipt | null; record: OutcomeRecord | null } {
  const t = f.task
  // The team's model, where the task's last request ran on it: the receipt and the record name it,
  // as the Claude Code plugin's receipts do.
  const p: TurnPick = t.team && providerModel(t.pick.provider, t.team.model) ? { ...t.pick, model: t.team.model, effort: t.team.effort, teamModel: t.team.model, reasons: [`team's model for ${categoryOf(t.pick.category)}`, ...t.pick.reasons].slice(0, 3) } : t.pick
  const category = (p.category === 'follow-up' ? 'coding' : p.category) as Receipt['category']
  const tier = providerModel(p.provider, p.model)?.role ?? 'sonnet'
  const short = t.usage.requests > 0 && t.usage.requests < SHORT_TURN_REQUESTS
  // The person's own setting is the model the tool asked for (Task.asked). Counterfactual, as Claude Code
  // prices it (core/session.ts finish): the same task on that model, scaled by what one request costs on
  // each. Observing, what ran was that model: the task cost what the setting does.
  const asked = t.asked ? providerModel(p.provider, t.asked.model) : null
  const askedEffort: Effort = t.asked?.effort ?? asked?.defaultEffort ?? 'medium'
  const ran = providerModel(p.provider, p.model)
  const baseline = asked ? (p.provider === 'anthropic' ? `${asked.role} ${askedEffort}` : `${asked.id} ${askedEffort}`) : `${st.floor} ${st.effort ?? 'medium'}`
  const picked = st.mode === 'on' && !t.observed
  const baselineUsd = asked && ran && picked && t.usage.usd > 0 ? (t.usage.usd * requestUsd(asked, askedEffort, endedAt)) / Math.max(1e-12, requestUsd(ran, p.effort, endedAt)) : t.usage.usd
  // Watching only: the setting ran, so the pick is the counterfactual (core/session.ts finish prices it the same way):
  // what the same requests would have cost on the pick, scaled by what one request costs on each.
  const pickUsd = !picked && asked && ran && t.usage.usd > 0 ? (t.usage.usd * requestUsd(ran, p.effort, endedAt)) / Math.max(1e-12, requestUsd(asked, askedEffort, endedAt)) : null
  const receipt: AdapterReceipt | null = t.usage.requests
    ? {
        id: t.id,
        category,
        reasons: p.reasons,
        // Claude work keeps the tier, as the plugin's receipts do; other providers name their model.
        chosen: p.provider === 'anthropic' ? `${tier} ${p.effort}` : `${p.model} ${p.effort}`,
        rival: null,
        usage: t.usage,
        escalations: t.escalations,
        outcome: f.outcome,
        quotaUsed: null,
        startedAt: t.startedAt,
        endedAt,
        repo: st.repo.name,
        baselineUsd,
        baseline,
        ...(picked ? {} : { observed: true as const, ...(pickUsd !== null ? { pickUsd } : {}) }),
        size: p.size,
        // The files it changed, as Claude Code's receipts count them (similar past tasks are matched on it).
        files: t.files?.length ?? 0,
        planSteps: t.kept?.task.size.planSteps ?? null,
        // The range shown when the task began, as the plugin's receipts keep it (older conversations: the last one).
        predictedUsd: t.startEstimate !== undefined ? t.startEstimate : p.estimate,
        predictedRequests: t.startRequests !== undefined ? t.startRequests : p.requests ?? null,
        // As the plugin's receipts: a good result backed only by a commit, the person's verdict and why, the commit review's.
        ...(f.outcome === 'good' && outcomeWeight(t.signals) < 1 ? { weak: true as const } : {}),
        ...(t.kept && ranStretched(t.kept.task) ? { stretched: true as const } : {}),
        ...(t.kept?.task.cheaper ? { cheaper: true as const } : {}),
        ...(t.kept?.task.trial && t.kept.task.cheaper ? { trial: true as const } : {}),
        ...(t.redoes ? { redoes: t.redoes } : {}),
        ...(t.signals.feedback ? { feedback: t.signals.feedback, guessed: judgeOutcome({ ...t.signals, feedback: null, feedbackWhy: null }), ...(t.signals.feedbackWhy ? { feedbackWhy: t.signals.feedbackWhy } : {}) } : {}),
        ...(t.signals.review ? { review: t.signals.review } : {}),
        ...(t.estimated ? { estimated: true as const } : {}),
        helperUsd: 0,
        ...(short ? { short: true } : {}),
        provider: p.provider,
        tool: st.tool,
        model: p.model,
      }
    : null
  const kind: OutcomeKind | null = f.outcome === 'bad' ? 'failure' : f.outcome === 'good' ? (t.escalations > 0 ? 'escalation' : 'success') : null
  // Escalations teach even when nothing else was said: the pick was too weak for the work.
  const outcome: OutcomeKind | null = kind ?? (t.escalations > 0 ? 'escalation' : null)
  const effort = providerModel(p.provider, p.model)?.efforts.includes(p.effort) ? p.effort : null
  // As in the plugin (core/session.ts teaches): a short turn teaches only when it went badly.
  const record: OutcomeRecord | null = outcome && effort && t.usage.requests > 0 && (!short || outcome !== 'success') ? { v: 1, at: endedAt, tool: st.tool, provider: p.provider, model: p.model, effort, category, outcome } : null
  return { receipt, record }
}

/**
 * What a finished Claude task teaches the start shifts (Settings.learned), exactly as the Claude
 * Code plugin records it (hooks/register.ts recordFinished): the level the task ran at, its outcome
 * weighted as there, risky work never teaching a cheaper start. Null when it teaches nothing: not a
 * Claude pick, a short turn, an unknown outcome, or no receipt. `learned`: read fresh from the store.
 */
export function learnFinished(f: Finished, receipt: AdapterReceipt | null, st: Settings, learned: Learned, endedAt: number): Learned | null {
  if (f.task.pick.provider !== 'anthropic' || !receipt) return null
  let out = learned
  const l = f.task.pick.learn
  // The team's model ran: the own start was not tested.
  const started = f.task.kept ? startOutcome(f.task.kept.task, f.outcome) : f.outcome
  if (l && started !== 'unknown' && teaches({ ...receipt, outcome: started }).outcome && !f.task.pick.teamModel && !f.task.team) {
    // A good result backed only by a commit is weak and counts half (core/session.ts sets `weak` the same way).
    const weak = f.outcome === 'good' && outcomeWeight(f.task.signals) < 1
    out = recordOutcome(out, st.repo.name, receipt.category, l.level, started, receipt.usage.usd, l.risky, endedAt, learnWeight(weak ? { weak: true } : {}), l.seed)
  }
  // "Quality too low" / "cost more than needed" (m:bad too weak, m:bad too costly): which way the pick
  // was off teaches the vocabulary, as Claude Code's finished tasks do.
  const dir = reasonDirection(f.task.signals.feedbackWhy)
  if (dir && f.task.features?.length) out = learnVocabFrom(out, f.task.features, dir as 1 | -1)
  return out === learned ? null : out
}

/**
 * The lesson a finished Claude task leaves for an outside learner (ModelMancer Pro), in the plugin's
 * shape (core/advice.ts lessonOf): the plugin's own task as the engine kept it, the receipt, and the
 * hashed word features, never the words. Claude picks the person's own start ran on only (not the
 * team's model), as learnFinished. The tool writes it to lessons.jsonl; Pro's add-on learns from it.
 */
export function lessonFor(f: Finished, receipt: AdapterReceipt | null, st: Settings): Lesson | null {
  const k = f.task.kept?.task
  if (!receipt || !k || f.task.pick.provider !== 'anthropic' || st.provider !== 'anthropic' || f.task.pick.teamModel || f.task.team) return null
  const l = lessonOf({ ...k, text: '' }, { ...receipt, repo: receipt.repo || st.repo.name }, MODEL_GENERATION)
  const tool = (['opencode', 'proxy', 'gemini-cli', 'route'] as const).find((t) => t === receipt.tool)
  // What was shown when the task began, as the receipt keeps it (the engine's ranges, not the plugin's fit).
  const predicted = { usd: receipt.predictedUsd ?? l.predicted.usd, requests: receipt.predictedRequests ?? l.predicted.requests, percent: l.predicted.percent }
  return { ...l, predicted, features: (f.task.features ?? []).slice(0, 400), ...(tool ? { tool } : {}) }
}

// ---------------------------------------------------------------------------------------------
// Review before a risky commit (core/review.ts), as hooks/register.ts holds a commit in Claude Code.

const COMMIT = /\bgit\s+(commit|push)\b/

/**
 * A shell command the tool is about to run in the main conversation. As the plugin does in on mode:
 * a `git commit` or `git push` whose staged files need a review (risky or critical paths, a team rule
 * that always wants one, many files, work done at a cheaper setting) is held once per diff, with the
 * plugin's reasons. `staged`: the staged files' paths (git diff --cached --name-only), read by the
 * adapter for a commit only. A commit that goes through ends a pending review.
 */
export function holdCommit(c: Conversation, command: string, staged: readonly string[] | null, st: Settings): { conversation: Conversation; held: ReviewDecision | null } {
  if (st.mode !== 'on' || c.off || !COMMIT.test(command)) return { conversation: c, held: null }
  const team = parseTeamRules(st.repo.teamRules ?? '{}')
  const mode = team.rules.commitReview ?? st.commitReview ?? 'risky'
  const files = [...(staged ?? [])]
  let held: ReviewDecision | null = null
  if (files.length && (mode !== 'off' || !!st.policy?.rules.some((r) => r.review))) {
    const pf = policyFloors(st.policy, files)
    // Work done at a cheaper setting than usual: a Claude pick whose learned start is below the normal level.
    const d = needsReview(files, mode, team.pathRules, { cheaper: (c.task?.pick.learn?.level ?? 0) < 0, advised: adviceReview(st.advice, st.repo.name, files), team: pf.review ? pf.matched[0] : null })
    const id = d.review ? diffId(`${c.task?.id ?? 0}|${[...d.files].sort().join('\n')}`) : null
    if (id && !(c.reviewed ?? []).includes(id)) {
      held = d
      c = { ...c, reviewed: [...(c.reviewed ?? []), id].slice(-200) }
    }
  }
  if (held && c.task) return { conversation: { ...c, task: { ...c.task, reviewHeld: held.risk, reviewPending: true } }, held }
  // The commit goes through: a review asked for earlier is over.
  if (!held && c.task?.reviewHeld) {
    const { reviewHeld: _, ...task } = c.task
    return { conversation: { ...c, task }, held: null }
  }
  return { conversation: c, held }
}

/**
 * A review's report, where the tool hands it back (OpenCode: the reviewer helper's result; Gemini
 * CLI: the main model's answer): its last REVIEW line is the verdict for the task (core/session.ts
 * reviewVerdict), as in Claude Code. ISSUES counts as one objection, CLEAN backs a good outcome.
 * Read for that line only, never kept.
 */
export function onReviewReport(c: Conversation, text: string): Conversation {
  if (!c.task?.reviewPending) return c
  const verdict = reviewVerdict(text)
  if (!verdict) return c
  return { ...c, task: { ...c.task, reviewPending: false, signals: { ...c.task.signals, review: verdict } } }
}

/**
 * The plugin's reviewer for a held commit (hooks/register.ts: Opus xhigh; Fable high for critical
 * files where Fable is included), as the provider's own model: the cheapest one with at least that
 * role that reaches a review at that level, else its strongest.
 */
export function reviewerFor(st: Settings, risk: PathRisk): TurnPick | null {
  const fable = st.provider === 'anthropic' && st.fable === 'included' && risk === 'critical' && (!st.only || st.only.includes(MODEL_IDS.anthropic.fable ?? ''))
  const [tier, effort]: [Tier, Effort] = fable ? ['fable', 'high'] : ['opus', 'xhigh']
  const rest = { category: 'review', size: 'small' as const, reasons: ['commit review'], estimate: null }
  if (st.provider === 'anthropic') {
    const id = MODEL_IDS.anthropic[tier]
    if (id && (!st.only || st.only.includes(id))) return { provider: 'anthropic', model: id, modelName: `Claude ${tier.charAt(0).toUpperCase()}${tier.slice(1)}`, effort, need: `${tier} ${effort}`, ...rest }
  }
  const p = pickFor({ provider: st.provider, category: 'review', need: quality('review', tier, effort), floor: tier, fixedEffort: st.fixedEffort ?? null, only: st.only, hard: true, local: st.outcomes, pooled: pooledFor(st) })
  return p ? { provider: st.provider, model: p.model.id, modelName: p.model.name, effort: p.effort, need: `${tier} ${effort}`, ...rest } : null
}

/**
 * What the model is told when a commit is held: the plugin's request (core/review.ts reviewRequest)
 * in this tool's terms. A subagent of the tool's own reviews it (its model set to the reviewer's),
 * or, where helpers cannot get a model (reviewer self), the main model on the reviewer's model.
 * The reviewer's REVIEW line is asked for, for the main model to act on; it does not reach ModelMancer here.
 */
export function reviewText(d: ReviewDecision, st: Settings): string {
  const r = reviewerFor(st, d.risk)
  const on = r ? `${r.modelName} ${r.effort}` : 'a stronger model'
  const [first, start, verdict, last] = reviewRequest(d, on).split('\n')
  const ask = verdict!.replace(' ModelMancer learns from that line.', '')
  if (st.reviewer === 'self') {
    return [
      first,
      'Before committing again, review the staged diff (git diff --cached) yourself, read-only: correctness, security, data safety and rollback; report blocking issues first, with file and line; do not edit files during the review.',
      'End the review with one line: "REVIEW: CLEAN" if you found no blocking issues, or "REVIEW: ISSUES" if you did.',
      `ModelMancer runs this review on ${on}. Fix any blocking issues, then commit again; this diff will not be held a second time.`,
    ].join('\n')
  }
  return [first, start!.replace('Start one helper agent (Agent tool, subagent_type "general-purpose") with', 'Start one subagent (the subagent tool) with'), ask, last].join('\n')
}

/**
 * What a finished task teaches this tool's cost ranges, as the Claude Code plugin learns its own
 * (hooks/register.ts recordFinished: core/estimate.ts learnRange, real tasks only): whether what it
 * used came out above the typical and the high figure shown when it began. Null: nothing to learn.
 * The request range is not shown in these tools, so only the cost range learns.
 */
export function learnRanges(receipt: AdapterReceipt | null, ranges: RangeCals): RangeCals | null {
  // Usage estimated from the text (Gemini CLI) teaches no range: only measured usage does.
  if (!receipt || receipt.estimated || !teaches(receipt).work || !receipt.size) return null
  // The cost range, and the request range where one was shown (Claude picks), as the plugin learns both.
  const withUsd = receipt.predictedUsd ? learnRange(ranges, 'usd', receipt.category, receipt.size, receipt.predictedUsd, receipt.usage.usd) : ranges
  const next = receipt.predictedRequests ? learnRange(withUsd, 'requests', receipt.category, receipt.size, receipt.predictedRequests, receipt.usage.requests) : withUsd
  return next === ranges ? null : next
}

/** A pick as people say it (core/words.ts pickLabel): "Opus high" for Claude, "GPT-6.2 Sol high" for others. */
export function pickName(p: Pick<TurnPick, 'provider' | 'model' | 'modelName' | 'effort'>): string {
  if (p.provider === 'anthropic') return pickLabel(tierOf(p.model) ?? p.modelName.replace(/^Claude /, ''), p.effort)
  return pickLabel(p.modelName, p.effort)
}

/** What a pick needs, on Claude's scale, as people say it: "Opus high". */
export const needLabel = (need: string): string => {
  const [t, e] = need.split(' ')
  return pickLabel(t ?? need, e)
}

/**
 * One line for a log or a toast: labels only. In observe mode it says ModelMancer is only watching;
 * `apply`: this tool's way to switch it on, added in observe mode ("MODELMANCER_MODE=on applies it.").
 */
export function pickLine(p: TurnPick, observe: boolean, cost = true, limits: PlanEstimate | null = null, apply: string | null = null): string {
  const est = cost ? estimateText(p.estimate, p.requests ?? null, false) : null
  const fit = cost && p.provider === 'anthropic' ? fitNote(limits, p.estimate, tierOf(p.model)) : null
  const kind = workLabel(p.category, p.reasons)
  const reasons = p.reasons.filter((x) => !kind.startsWith(x))
  const head = observe ? `ModelMancer (watching only): would use` : 'ModelMancer: using'
  return `${head} ${pickName(p)} · ${kind}${reasons.length ? `, ${reasons.slice(0, 2).join(', ')}` : ''}${est ? ` · ${est}` : ''}${fit ? ` · ${fit}` : ''}${observe && apply ? `. ${apply}` : ''}`
}

// ---------------------------------------------------------------------------------------------
// Plan limits for the other tools (core/plan.ts, core/ledger.ts). Claude Code measures how far a
// dollar of work moves the person's limit from its readings. These tools give no readings, so the
// weekly limit is estimated: the person's stated plan (`modelmancer plan`, plan.json), the rate
// pooled across installs on that plan (community defaults `rates`: shipped, or an add-on's fresher
// ones), and the Claude tasks of the last 7 days in these tools' receipts. Claude Code and other
// tools on the same account use the same limit and are not seen here, so it is a floor, said so.

export interface PlanEstimate {
  plan: Plan
  /** Estimated share of the weekly limit the last 7 days used (percent). */
  used: number
  /** The pace over the last 24 hours (percent per hour). */
  perHour: number
  /** When it would reach 100% at this pace, if within the next 7 days. */
  runsOutAt: number | null
  /** Claude tasks counted. */
  tasks: number
  /** Installs the pooled rate comes from. */
  installs: number
  rates: Rates
}

const tierOfReceipt = (r: AdapterReceipt): Tier | null => {
  const t = r.chosen.split(' ')[0] as Tier
  return (TIERS as readonly string[]).includes(t) ? t : tierOf(r.model)
}

/** The starting rates for a stated Claude plan (core/ledger.ts startingRates), or null when none has been pooled. */
export function planRates(plan: Plan | null, defaults: CommunityDefaults | null | undefined, now: number): Rates | null {
  if (!plan || plan === 'api') return null
  const r = startingRates(ratesOf(emptyLedger(), now), plan, (defaults ?? COMMUNITY_DEFAULTS)?.rates ?? null)
  return r.weekly ? r : null
}

/** The weekly limit estimated for the stated plan from these receipts; null without a plan, or a pooled rate for it. */
export function planEstimate(receipts: readonly AdapterReceipt[], plan: Plan | null, defaults: CommunityDefaults | null | undefined, now: number): PlanEstimate | null {
  const rates = planRates(plan, defaults, now)
  if (!plan || !rates) return null
  const week = receipts.filter((r) => r.provider === 'anthropic' && r.endedAt <= now && now - r.endedAt < 7 * 86400_000)
  const pct = (r: AdapterReceipt) => taskPercent(r.usage.usd + (r.helperUsd ?? 0), tierOfReceipt(r), rates) ?? 0
  const used = week.reduce((s, r) => s + pct(r), 0)
  const perHour = week.filter((r) => now - r.endedAt < 86400_000).reduce((s, r) => s + pct(r), 0) / 24
  const out = used >= 100 ? now : perHour > 0 ? now + ((100 - used) / perHour) * 3600_000 : null
  return { plan, used, perHour, runsOutAt: out !== null && out - now <= 7 * 86400_000 ? out : null, tasks: week.length, installs: rates.start?.installs ?? 0, rates }
}

/** Why stretch should start from the estimate (as core/session.ts stretchWanted from a forecast), or null. */
export function stretchByEstimate(e: PlanEstimate | null): string | null {
  return e && e.used >= STRETCH_AT && e.runsOutAt !== null ? `the weekly limit is about ${Math.round(e.used)}% used by these tools (estimated) and at this pace runs out within the week` : null
}

/** The task's share of the weekly limit, from its estimate (the fit check's words); null without an estimate. */
export function fitNote(e: PlanEstimate | null, usd: [number, number] | null, tier: Tier | null): string | null {
  if (!e || !usd) return null
  const lo = taskPercent(usd[0], tier, e.rates)
  const hi = taskPercent(usd[1], tier, e.rates)
  if (lo === null || hi === null) return null
  const f = (n: number) => (n < 1 ? n.toFixed(1) : n.toFixed(0))
  const share = `about ${range(f(lo), f(hi))}% of the weekly limit (estimated)`
  return e.used + hi > 100 ? `${share}, may not fit what is left of it` : share
}

/**
 * Why plan-based limit estimates cannot show anything yet: they start from what other people on the
 * same plan shared, and none has been published for this plan.
 */
const NO_POOLED = (plan: Plan) => `Limit estimates for these tools need data shared by other ${PLAN_NAMES[plan]} users, which isn't available yet; Claude Code measures your limit itself (/mancer forecast).`

/** What `modelmancer plan <plan>` says once it is set. */
export function planSetText(plan: Plan | null, start: { installs: number } | null): string {
  if (!plan) return 'Plan cleared.'
  if (plan === 'api') return `Plan set: ${PLAN_NAMES[plan]}. API or cloud billing is per token, with no plan limit to estimate.`
  return `Plan set: ${PLAN_NAMES[plan]}. ${start ? `OpenCode and modelmancer route estimate your weekly limit from data shared by ${plural(start.installs, 'install')} on this plan.` : NO_POOLED(plan)}`
}

/** What `modelmancer plan` says (core/plan.ts planText, in these tools' terms: they never measure a rate). */
export function planTextOther(plan: Plan | null, start: { installs: number } | null): string {
  if (!plan) {
    // One pair of brackets each: "api (API key or cloud provider: pay per use, no limits)".
    const list = PLANS.map((p) => `${p} (${PLAN_NAMES[p].replace(/ \((.*)\)$/, ': $1')})`).join(', ')
    return [
      'Your plan: not set.',
      'These tools see no limit readings, so they ask which Claude plan you are on to estimate your weekly limit (Claude Code measures its own).',
      `Set it with modelmancer plan <plan>, one of: ${list}.`,
    ].join('\n')
  }
  return [
    `Your plan: ${PLAN_NAMES[plan]}.`,
    plan === 'api' ? 'API or cloud billing is per token, with no plan limit to estimate.' : start ? `OpenCode and modelmancer route estimate your weekly limit from data shared by ${plural(start.installs, 'install')} on this plan.` : NO_POOLED(plan),
    'Change it with modelmancer plan <plan>; modelmancer plan unset clears it.',
  ].join('\n')
}

/** What `modelmancer forecast` says. */
export function limitText(e: PlanEstimate | null, plan: Plan | null, now: number): string {
  if (!plan) return 'Forecast: no plan stated. modelmancer plan <plan> says which Claude plan you are on; these tools see no limit readings, so the estimate starts from it.'
  if (plan === 'api') return 'Forecast: API or cloud billing is per token, with no plan limit.'
  if (!e) return `Forecast: not available yet. ${NO_POOLED(plan)}`
  const f: Forecast = { window: 'weekly', used: e.used, perHour: e.perHour, runsOutAt: e.runsOutAt, resetsAt: null }
  return [
    forecastText(f, now).replace('Forecast: weekly limit', 'Forecast (estimated): weekly limit'),
    `From ${plural(e.tasks, 'Claude task')} in OpenCode and the proxy over the last 7 days, with data shared by ${plural(e.installs, 'install')} on ${PLAN_NAMES[plan]}. Claude Code and other tools on the same account use the same limit and are not counted here, so the real share is at least this.`,
  ].join('\n')
}

/**
 * The task's cost estimate as the plugin works it out (core/estimate.ts fitCheck, the Claude token
 * estimate at this provider's API prices). `ascii` (the default): plain ASCII with a hyphen, as it also
 * goes into an HTTP header; otherwise the shared range with an en dash (core/words.ts range). Null
 * when there is none.
 */
export function estimateText(usd: [number, number] | null, requests: [number, number] | null = null, ascii = true): string | null {
  if (!usd || !(usd[1] > 0)) return null
  const f = (n: number) => (n < 0.1 ? n.toFixed(3) : n.toFixed(2))
  const span = (a: string, b: string) => (ascii ? (a === b ? a : `${a}-${b}`) : range(a, b))
  return `about ${span(`$${f(usd[0])}`, `$${f(usd[1])}`)} ${AT_API_PRICES}${requests ? `, ${span(String(requests[0]), String(requests[1]))} requests` : ''}`
}
