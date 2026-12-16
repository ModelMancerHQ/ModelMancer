// What a session of the plugin holds: the settings, what is stored between sessions, this session's
// state, and the engine's view of it (env).

import { settingsNote } from '../core/words'
import type { Advice, Lesson } from '../core/advice'
import type { AgentSource } from '../core/agents'
import type { Codebase } from '../core/codebase'
import { type CommunityDefaults, type Consent, CONSENT_VERSION, emptyFeatureCounts, type FeatureCounts, type PickCells, type ToolReceipt } from '../core/community'
import { COMMUNITY_DEFAULTS } from '../core/community-defaults'
import type { RangeCals } from '../core/estimate'
import { nothingShown, type Shown } from '../core/notices'
import type { HistoryDraft } from '../core/history'
import { emptyLearned, type Learned, mergePeers } from '../core/learn'
import { type CostCheck, costScaleOf, emptyLedger, type Ledger, type Rates, ratesOf, startingRates } from '../core/ledger'
import { type Effort, MODEL_IDS, type Provider, type Tier, TIERS } from '../core/models'
import type { PathRule, TeamRules } from '../core/paths'
import type { Plan } from '../core/plan'
import { type Billing, type Calibration, emptyCalibration, type FableAccess, type Limits } from '../core/planner'
import type { TeamPolicy } from '../core/policy'
import { appendLog, type LogEntry } from '../core/report'
import { emptyFitHistory, emptyWatched, type Env, type FinishedRef, type FitHistory, freshNudgeMemory, initialState, type Mode, type NudgeMemory, type ObserveNudgeMemory, observeNudgeMemory, type Receipt, type State, type Watched } from '../core/session'
import type { UpdatePath } from '../core/versioncheck'
import { toast } from './notices'

export const MAX_ERRORS = 5

export interface Persisted {
  learned: Learned
  cal: Calibration
  /** Decision log: no prompt text, ever. */
  log: LogEntry[]
  reviewed: string[]
  fit: FitHistory
  /** Finished tasks: numbers and labels only, never prompt text. */
  receipts: Receipt[]
  /** Community learning: consent, a random rotatable install id, and upload bookkeeping. */
  community: { consent: Consent; install: string; lastUpload: number; asked: boolean; /** The consent text version agreed to (0: none; 1: the first wording, before versions existed). */ version: number; /** The newest consent text version the person was asked about. */ askedVersion: number; /** ISO weeks of past history already sent with /mancer replay share send (labels only). */ historySent: string[]; /** The sharing question: how often it was really shown, when last, and when the person answered. */ shown: number; shownAt: number; answeredAt: number }
  /** What finished tasks teach, for a learner such as ModelMancer Pro: numbers, labels and hashed words only. */
  lessons: Lesson[]
  /** When the person last asked ModelMancer to forget what it learned (a learner resets too). */
  forgotAt: number
  /** Recently finished tasks with the files they changed: a fix to those files later marks them as gone wrong. Never uploaded. */
  recent: FinishedRef[]
  /** The fresh-session nudge: when it last spoke and how often in a row it was passed over. */
  nudge: NudgeMemory
  /** The ISO week whose Monday note was shown. */
  reportedWeek: string
  /** How the newer features fared since the last community upload (shared only with consent, noised). */
  features: FeatureCounts
  /** The 👍/👎 row: tasks in a row it was passed over (it then asks less often). */
  bandIgnored: number
  /** Tasks finished while observing, and how the pick compared with the person's setting (counts only). */
  watched: Watched
  /** The note that says how to switch on: how often it was shown, and whether the person chose observe. */
  observeNudge: ObserveNudgeMemory
  /** The first-run welcome was shown (once per computer). */
  welcomed: boolean
  /** The ISO week the "model data is old" warning was last shown (once a week at most). */
  dataAgeWeek: string
  /** A small model reads each new task (core/second.ts): asked about once, then the person's answer. */
  reading: 'unasked' | 'asked' | 'yes' | 'no'
  /** The models in the tables when ModelMancer last looked (`provider/model`), and the ones that were new then (for /mancer verdict). */
  models: { seen: string[]; fresh: string[] }
  /** The spend log: every session's spend on this computer next to the limit readings (core/ledger.ts). Never uploaded. */
  ledger: Ledger
  /** How the estimate ranges are calibrated, per kind of work and size (core/estimate.ts). */
  ranges: RangeCals
  /** Recent sessions' comparison of our cost with Claude Code's own estimate (core/ledger.ts). */
  costCheck: CostCheck[]
  /** The subscription plan the person stated with /mancer plan (core/plan.ts), or null. */
  plan: Plan | null
}

interface Opt {
  mode: Mode
  fable: FableAccess | 'auto'
  delegation: boolean
  reminders: boolean
  commitReview: 'risky' | 'always' | 'off'
  statusLine: boolean
  statusCost: boolean
  secondOpinion: boolean
  community: 'ask' | 'share' | 'off'
  stretch: 'auto' | 'on' | 'off'
  feedback: boolean
  versionCheck: boolean
  /** Trials of a cheaper start, and with them learned cheaper starts (on mode only; core/session.ts). */
  trials: 'on' | 'off'
  /** Say in the status line until when a long conversation's cache holds. */
  statusCache: boolean
}

export interface Ctx {
  /** Learning from the person's other machines (set by ModelMancer Pro sync); in memory only. */
  peers: Learned[]
  /** Fresher community defaults (set by ModelMancer Pro); in memory only. */
  defaults: CommunityDefaults | null
  /** The repository's tracked files (git ls-files, capped), for sizing the area a task names. */
  files: string[] | null
  /** The repository's coarse codebase bucket (language, size, tests), from those file names; null outside a repository. */
  codebase: Codebase | null
  /** The repository root, for git commands. */
  root: string
  /** The history summary last previewed with /mancer replay share preview: `send` posts exactly these bodies, within an hour, for the same arguments. In memory only. */
  historyDraft: { key: string; at: number; draft: HistoryDraft } | null
  /** What `modelmancer record` saved (~/.modelmancer/outcomes.json), as read; validated before use. Undefined: not read yet. */
  recorded: unknown
  /** The other tools' receipts and route picks of the last 7 days, read when sharing is on for the command line too; null: not shared. In memory, for one send or preview. */
  tools?: { receipts: ToolReceipt[]; picks: PickCells | null } | null
  opt: Opt
  s: State
  repo: string
  cwd: string
  provider: Provider
  /** Someone is there to read a notice and answer a question: at the terminal, or in an app showing the session. */
  interactive: boolean
  /** An app (the desktop app, a phone, an editor) said it shows this session. */
  attached: boolean
  /** What only a person can use (the welcome, the week's note, the version check) was done for this session. */
  greeted: boolean
  /** What is wrong in .modelmancer.json, said when someone is there. */
  teamWarnings: string[]
  /** What is wrong with the plugin's settings, said once at the start. */
  settingsNote: string | null
  /** How this copy gets new versions: 'synced' for one added on claude.ai (core/versioncheck.ts syncedCopy). */
  updatePath: UpdatePath
  fable: FableAccess
  team: TeamRules
  teamPaths: PathRule[]
  /** Team policy from a dashboard, through Pro's setTeamRules: in memory only, never stored. */
  teamPolicy: TeamPolicy | null
  persisted: Persisted
  quotaUsed: number | null
  /** How this session pays (see Limits.billing). */
  billing: Billing | null
  /** A subscription window is at 100%. */
  limitReached: boolean
  maxEffortCap: Effort | null
  errors: number
  dirty: boolean
  /** What the store held when this session last read or saved it. */
  saved: Persisted
  /** This session's changes since then: replayed on top of what another session saved meanwhile. */
  changes: Change[]
  /** The save in progress: saves run one after another, so each removes exactly the changes it stored. */
  saving: Promise<void>
  secondCalls: number
  /** New tasks this session whose kind the words did not say, and the question about them in the row. */
  readRow: { unsure: number; shown: boolean; done: boolean }
  /** Helpers ModelMancer picked for: the effort for their requests, and the model it was picked with. `own`: the agent has its own effort; null until a request could ask (`asked` times so far). */
  helperEffort: Map<string, { call: string; tier: Tier; effort: Effort; own: boolean | null; asked: number }>
  /** Agent files read in the last seconds, by folder. */
  agentFolders: Map<string, { at: number; files: Promise<AgentSource[]> }>
  /** The effort the running turn is held at (core/models.ts effortPerMessage); null between turns and where every request takes its own. */
  held: Effort | null
  /** The person wrote while the turn runs: its next request takes a new effort. */
  wrote: boolean
  secondStats: { asked: number; changed: number; failed: number }
  shown: Shown
  /** The person changed the mode this session (a command or an m: override). */
  modeTouched: boolean
  /** /mancer stretch for this session, over the setting. */
  stretchOverride: 'auto' | 'on' | 'off' | null
  /** The 👍/👎 row: the task it asks about, a verdict waiting for its reason, and whether it was answered. */
  band: { task: number; asking: 'up' | 'down' | null; done: boolean } | null
  /** The last m:wrong report, in memory only: it contains the person's note. */
  lastWrongIssue: string | null
  /** The rates last worked out from the spend log, and from which log, at what time (recomputed when either changes). */
  rates: { ledger: Ledger; at: number; rates: Rates } | null
  /** This session's spend at our prices, unscaled, and where the comparison with Claude Code's estimate starts. */
  costRun: { key: string; ours: number; base: { theirs: number; ours: number } | null; requests: number }
  /** The turn ended and the person has not written since: the status line may say how long the cache holds. */
  idle: boolean
  /** Redraws the status line when the cache runs out while the person is away. */
  cacheTimer: { cancel: () => void } | null
  /**
   * Where the delegation policy reaches the model in this conversation: not yet; in the system
   * prompt (ModelMancer's prompt.compose hook added it to a prompt the engine sends); or once as
   * context beside a prompt, because no such render has gone through the hook. Context is sent
   * again after compaction and /clear; the system prompt keeps carrying it through both.
   */
  policy: 'unchecked' | 'system' | 'context'
  /** Advice from a learner (ModelMancer Pro), validated; in memory only. */
  advice: Advice | null
  /**
   * The sharing question in the row above the prompt: a good moment arms it (a 👍, the weekly note,
   * a team's ask); it is shown only while the person is not mid-work, once a session, and gone at
   * the next message. `full`: the person opened the full wording ("See what's sent").
   */
  shareRow: { moment: boolean; shown: boolean; full: boolean; done: boolean }
  /**
   * The turn-on question in the row above the prompt, in watching mode: armed when the observe nudge
   * is due (enough watched tasks that would have gone differently), shown while the person is not
   * mid-work, once a session, and gone at the next message.
   */
  turnOnRow: { armed: boolean; shown: boolean; done: boolean }
  /** The question whether to shorten a long conversation (rows.ts shortenRow). */
  shortenRow: { armed: boolean; shown: boolean; done: boolean }
  /** What a team asks of its members, from ModelMancer Pro (setTeamAsks); in memory only. */
  teamAsks: { sharing: boolean } | null
  /** What an add-on (ModelMancer Pro or another plugin) handed over this session, for /mancer status. */
  addonGave: AddonGift[]
  /** Notices given in this session, so each comes once: the context-size advice (at which size), fit warnings (per verdict and window). */
  contextAdvisedAt: number
  fitWarned: string[]
}

export const now = () => Date.now()

export const freshCommunity = (): Persisted['community'] => ({ consent: 'unasked', install: crypto.randomUUID(), lastUpload: 0, asked: false, version: 0, askedVersion: 0, historySent: [], shown: 0, shownAt: 0, answeredAt: 0 })

/** Whether this install wants to share: the setting decides, unless it is "ask", where the person's own answer does. */
export function wantsToShare(c: Ctx): boolean {
  return c.opt.community === 'share' || (c.opt.community === 'ask' && c.persisted.community.consent === 'yes')
}

/** Whether the person agreed to the current consent text. An older yes is asked again before anything is sent (even with the setting "share"). */
export const consentCurrent = (c: Ctx): boolean => c.persisted.community.version >= CONSENT_VERSION

/** Whether this install shares now: it wants to, and agreed to the current wording. */
export function sharing(c: Ctx): boolean {
  return wantsToShare(c) && consentCurrent(c)
}

export type AddonGift = 'peers' | 'advice' | 'rules' | 'defaults' | 'asks'

export function available(c: Ctx): Tier[] {
  return TIERS.filter((t) => !!MODEL_IDS[c.provider][t] && (t !== 'fable' || c.fable !== 'off'))
}

export function env(c: Ctx): Env {
  const limits: Limits = { available: available(c), fable: c.fable, interactive: c.interactive, quotaUsed: c.quotaUsed, maxEffort: c.maxEffortCap, billing: c.billing, limitReached: c.limitReached }
  return { now: now(), repo: c.repo, limits, cal: c.persisted.cal, learned: c.peers.length ? mergePeers(c.persisted.learned, c.peers) : c.persisted.learned, team: c.team, teamPaths: c.teamPaths, policy: c.teamPolicy, community: c.defaults ?? COMMUNITY_DEFAULTS, files: c.files ?? undefined, advice: c.advice, history: c.persisted.receipts, provider: c.provider, recent: c.persisted.recent.filter((r) => r.repo === c.repo), stretch: c.stretchOverride ?? c.opt.stretch, trials: c.opt.trials, rand: Math.random, ledger: c.persisted.ledger, rates: ratesNow(c), costScale: costScaleOf(c.persisted.costCheck), ranges: c.persisted.ranges, effortWaits: c.held !== null, heldEffort: c.held }
}

/** The limit rates of the spend log, worked out again when the log changed or 5 minutes passed. */
export function ratesNow(c: Ctx): Rates {
  const at = now()
  if (c.rates && c.rates.ledger === c.persisted.ledger && at - c.rates.at < 5 * 60_000) return c.rates.rates
  // Until a rate is measured here, the one pooled across installs on the stated plan, if a release shipped one.
  const rates = startingRates(ratesOf(c.persisted.ledger, at), c.persisted.plan, (c.defaults ?? COMMUNITY_DEFAULTS)?.rates)
  c.rates = { ledger: c.persisted.ledger, at, rates }
  return rates
}

export function log(c: Ctx, event: string, detail: string) {
  const entry = { at: now(), repo: c.repo, event, detail: detail.slice(0, 300) }
  change(c, (p) => ({ ...p, log: appendLog(p.log, entry) }))
}

/** Runs a piece of engine work; on error counts it, logs it, and returns the fallback. */
export async function safe<T>($: any, c: Ctx, what: string, fallback: T, work: () => Promise<T> | T): Promise<T> {
  if (c.errors >= MAX_ERRORS) return fallback
  try {
    return await work()
  } catch (err) {
    c.errors++
    log(c, 'error', `${what}: ${String((err as Error)?.message ?? err).slice(0, 200)}`)
    if (c.errors >= MAX_ERRORS) {
      c.s = { ...c.s, mode: 'off' }
      toast($, c, 'ModelMancer hit repeated internal errors and switched itself off for this session. /mancer log shows why.')
    }
    return fallback
  }
}

/** One change to the saved data, as a function of it, so it can be replayed on a newer copy. */
type Change = (p: Persisted) => Persisted

/** Changes the saved data, in memory now and in the store at the next save. */
export function change(c: Ctx, f: Change) {
  c.persisted = f(c.persisted)
  c.changes.push(f)
  c.dirty = true
}

export const isObject = (x: unknown): x is Record<string, any> => !!x && typeof x === 'object' && !Array.isArray(x)

export const listOf = <T>(x: unknown, keep: (y: any) => boolean): T[] => (Array.isArray(x) ? x.filter(keep) : [])

export const finiteNumber = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x)

export const cap = (w: string) => w.charAt(0).toUpperCase() + w.slice(1)

export function modelId(c: Ctx, tier: Tier, current: string): string | null {
  const id = MODEL_IDS[c.provider][tier]
  if (!id) return null
  // Keep a 1M-context choice when the person made one.
  return /\[1m\]/i.test(current) && c.provider === 'anthropic' ? `${id}[1m]` : id
}

/** The plugin's settings, checked: a missing or unknown value is the default. */
const MODES = ['observe', 'on', 'off'] as const
const FABLE = ['auto', 'included', 'credits', 'off'] as const
const REVIEWS = ['risky', 'always', 'off'] as const
const oneOf = <T extends string>(v: unknown, takes: readonly T[], otherwise: T): T => ((takes as readonly unknown[]).includes(v) ? (v as T) : otherwise)

/** A line on settings whose value is none they take (typed by hand into settings.json), or null. */
export const optionsNote = (o: Readonly<Record<string, unknown>>): string | null =>
  settingsNote([
    { name: 'mode', value: o.mode, takes: MODES, used: 'observe' },
    { name: 'fable', value: o.fable, takes: FABLE, used: 'auto' },
    { name: 'commitReview', value: o.commitReview, takes: REVIEWS, used: 'risky' },
    { name: 'stretch', value: o.stretch, takes: ['auto', 'on', 'off'], used: 'auto' },
    { name: 'community', value: o.community, takes: ['ask', 'share', 'off'], used: 'ask' },
  ])

export function optionsOf(options: Readonly<Record<string, unknown>>): Opt {
  return {
    mode: oneOf(options.mode, MODES, 'observe'),
    fable: oneOf(options.fable, FABLE, 'auto'),
    delegation: options.delegation !== false,
    reminders: options.reminders !== false,
    commitReview: oneOf(options.commitReview, REVIEWS, 'risky'),
    statusLine: options.statusLine !== false,
    statusCost: options.statusCost === true,
    secondOpinion: options.secondOpinion === true,
    community: options.community === 'share' || options.community === 'off' ? options.community : 'ask',
    stretch: options.stretch === 'on' || options.stretch === 'off' ? options.stretch : 'auto',
    feedback: options.feedback !== false,
    versionCheck: options.versionCheck !== false,
    trials: options.trials === false ? 'off' : 'on',
    statusCache: options.statusCache !== false,
  }
}

/** What a session starts with, before anything stored is read. */
export function newCtx(opt: Opt): Ctx {
  return {
    peers: [],
    defaults: null,
    files: null,
    codebase: null,
    root: '.',
    recorded: undefined,
    historyDraft: null,
    opt,
    s: initialState(opt.mode),
    repo: 'unknown',
    cwd: '.',
    provider: 'anthropic',
    interactive: true,
    attached: false,
    greeted: false,
    teamWarnings: [],
    settingsNote: null,
    updatePath: 'marketplace',
    fable: 'credits',
    team: {},
    teamPaths: [],
    teamPolicy: null,
    persisted: { learned: emptyLearned(), cal: emptyCalibration(), log: [], reviewed: [], fit: emptyFitHistory(), receipts: [], community: freshCommunity(), lessons: [], forgotAt: 0, recent: [], nudge: freshNudgeMemory(), reportedWeek: '', features: emptyFeatureCounts(), bandIgnored: 0, watched: emptyWatched(), observeNudge: observeNudgeMemory(), welcomed: false, dataAgeWeek: '', reading: 'unasked' as const, models: { seen: [], fresh: [] }, ledger: emptyLedger(), ranges: {}, costCheck: [], plan: null },
    quotaUsed: null,
    billing: null,
    limitReached: false,
    maxEffortCap: null,
    errors: 0,
    dirty: false,
    saved: { learned: emptyLearned(), cal: emptyCalibration(), log: [], reviewed: [], fit: emptyFitHistory(), receipts: [], community: freshCommunity(), lessons: [], forgotAt: 0, recent: [], nudge: freshNudgeMemory(), reportedWeek: '', features: emptyFeatureCounts(), bandIgnored: 0, watched: emptyWatched(), observeNudge: observeNudgeMemory(), welcomed: false, dataAgeWeek: '', reading: 'unasked' as const, models: { seen: [], fresh: [] }, ledger: emptyLedger(), ranges: {}, costCheck: [], plan: null },
    changes: [],
    saving: Promise.resolve(),
    secondCalls: 0,
    readRow: { unsure: 0, shown: false, done: false },
    helperEffort: new Map(),
    agentFolders: new Map(),
    held: null,
    wrote: false,
    secondStats: { asked: 0, changed: 0, failed: 0 },
    shown: nothingShown(),
    stretchOverride: null,
    modeTouched: false,
    band: null,
    policy: 'unchecked',
    advice: null,
    shareRow: { moment: false, shown: false, full: false, done: false },
    turnOnRow: { armed: false, shown: false, done: false },
    shortenRow: { armed: false, shown: false, done: false },
    teamAsks: null,
    addonGave: [],
    contextAdvisedAt: 0,
    fitWarned: [],
    lastWrongIssue: null,
    rates: null,
    costRun: { key: String(Date.now()), ours: 0, base: null, requests: 0 },
    idle: false,
    cacheTimer: null,
  }
}

/** This session's context, for the noun other plugins call (set by register). */
export const live: { c: Ctx | null } = { c: null }
