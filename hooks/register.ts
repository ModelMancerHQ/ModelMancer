// ModelMancer for Claude Code: a thin adapter between Claude Code's plugin hooks and the pure
// engine in ../core. Every hook fails open: on any internal error it passes the request through
// unchanged, and after repeated errors ModelMancer switches itself off for the session.

import type { Register } from 'claude-code'
import { type AgentSource, foldersUp, modelIn, ownModel } from '../core/agents'
import { agentCategory, ownWords, parseOverrides, readTask } from '../core/classify'
import { buildContribution, type CommunityDefaults, COMMUNITY_URL, mergeTallies, type PickCells, tallyEstimates, tallyToolReceipts, type ToolReceipt, withPicks, withEstimates, withLimitBands, CONSENT_TEXT, CONSENT_VERSION, type Consent, countFeedback, countNudge, countReview, countStretch, countWhy, emptyFeatureCounts, type FeatureCounts, hasCounts, isoWeek, previewText, sharedOutcomes, tallyReceipts, validDefaults, validFeatureCounts, withEvidence, withFeatureCells, withinBudget, withKinds, withProviderCells, withSliceCells } from '../core/community'
import { type Codebase, codebaseKey, codebaseOf } from '../core/codebase'
import { providerOfModel } from '../core/providers'
import { currentPicks, modelVerdict, newModels, tableModels, verdictText } from '../core/verdict'
import { COMMUNITY_DEFAULTS } from '../core/community-defaults'
import { claimWeek, cliSharing, parseShared, releaseWeek, SHARED_FILE, type SharedCommunity, weekFree, withInstall } from '../core/install'
import { parsePicks, PICKS_FILE, weekPicks } from '../core/picks'
import { readToolReceipts, RECEIPT_TOOLS } from '../adapters/share'
import { type CommitState, dropStaleHashes, dueForSettling, SETTLE_UNTIL_MS, settleReceipt } from '../core/settle'
import { merge, parseOpinion, promptFor, SECOND_OPINION_DEFAULTS, shouldAsk, SYSTEM } from '../core/second'
import { checkBrief, DELEGATION_POLICY, RESULT_FOOTER } from '../core/delegation'
import { areaTerms, sizeOf } from '../core/scope'
import { accuracyText, appendLog, exportLearned, fitText, forecastText, learnedText, type LogEntry, receiptText, replayText, statusText, weekNote, weekReport, weekStart, wrongIssue } from '../core/report'
import { buildHistory, type HistoryDraft, historyPreviewText, historyShareBlock } from '../core/history'
import { type LogFile, parseLog, projectFolderName, readPlan, replayArgs, type ReplayTask, replayTasks, summarizeReplay } from '../core/replay'
import { emptyLearned, type FeedbackReason, learnVocab, type Learned, mergePeers, REASON_LABEL, REASON_SHORT, REASONS_FOR, reasonDirection, recordOutcome, validLearned, withoutUntested, wrongDirection, startOutcome } from '../core/learn'
import { type Advice, adviceReview, correctedForecast, FORECAST_KEY, type Lesson, lessonOf, reworkLesson, validAdvice } from '../core/advice'
import { CATEGORIES, DATA_AS_OF, type Effort, MODEL_GENERATION, MODEL_IDS, type Provider, providerFrom, type Tier, tierOf, TIERS } from '../core/models'
import { type PathRule, parseTeamRules, relativePath, type TeamRules } from '../core/paths'
import { type Calibration, emptyCalibration, type Billing, type FableAccess, learnOutput, learnSteps, type Limits, requestCost, tierRank } from '../core/planner'
import { addReading, addSpend, type CostCheck, costScaleOf, emptyLedger, type Ledger, type Rates, ratesOf, recordCostCheck, startingRates, validCostChecks, validLedger } from '../core/ledger'
import { type Plan, PLAN_NAMES, PLANS, parsePlan, planText, validPlan } from '../core/plan'
import { learnRange, type RangeCals, validRanges } from '../core/estimate'
import { diffId, needsReview, reviewRequest } from '../core/review'
import { localDate, localTime, notOneOf, plural, SUPPORT_EMAIL, welcomeNote } from '../core/words'
import { SHARE_LEAD, SHARE_LEAD_SHORT, SHARE_TEAM_LEAD } from '../core/community'
import { policyFloors, type TeamPolicy, validTeamPolicy } from '../core/policy'
import { runVersionCheck, storedCheckMemory, syncedCopy, trafficOff, type UpdatePath, updateNotice, VERSION_CHECK_KEY, VERSION_TIMEOUT_MS, VERSION_URL, versionText } from '../core/versioncheck'
import {
  applied,
  applyRead,
  contextAdvice,
  costSuffix,
  emptyFitHistory,
  fitCheck,
  type FitHistory,
  fitUpdate,
  noteStartFit,
  onPlanTool,
  recordFit,
  recordFitWork,
  withImporters,
  type Env,
  forecast,
  HANDOFF_PROMPT,
  initialState,
  type Mode,
  onAgentSpawn,
  onCommand,
  onClear,
  onCompact,
  onFileChange,
  onHelperDone,
  onHelperOwnEffort,
  onHelperStart,
  onHelperUsage,
  onMainResponse,
  onMainTool,
  normaliseReceipt,
  teaches,
  type FinishedRef,
  finishedRef,
  LATER_REWORK_MS,
  levelOf,
  learnWeight,
  usualStart,
  noteLift,
  CACHE_SHOW_TOKENS,
  cacheEnds,
  cacheNote,
  withCacheInfo,
  freshNudge,
  freshNudgeMemory,
  type NudgeMemory,
  nudgeAfterTask,
  emptyWatched,
  observeNudge,
  watchedSummary,
  observeNudgeMemory,
  type ObserveNudgeMemory,
  type Watched,
  watchTask,
  onReviewHeld,
  giveFeedback,
  feedbackThanks,
  stretchWanted,
  onPrompt,
  recordQuota,
  type Receipt,
  type State,
  type Task,
  appHandoff,
} from '../core/session'

const VERSION = '0.6.2'
const MAX_ERRORS = 5
const RECEIPT_LIMIT = 3000
const LESSON_LIMIT = 300
/** Finished tasks kept per repository to notice later rework (file paths only, this machine only, LATER_REWORK_MS). */
const RECENT_PER_REPO = 50

interface Persisted {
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

interface Ctx {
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
  interactive: boolean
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
  secondStats: { asked: number; changed: number; failed: number }
  recentToasts: string[]
  /** The person changed the mode this session (a command or an m: override). */
  modeTouched: boolean
  /** /mancer stretch for this session, over the setting. */
  stretchOverride: 'auto' | 'on' | 'off' | null
  /** The 👍/👎 row: the task it asks about, a verdict waiting for its reason, and whether it was answered. */
  band: { task: number; asking: 'up' | 'down' | null; done: boolean } | null
  toastTimes: number[]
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
  /** What a team asks of its members, from ModelMancer Pro (setTeamAsks); in memory only. */
  teamAsks: { sharing: boolean } | null
  /** What an add-on (ModelMancer Pro or another plugin) handed over this session, for /mancer status. */
  addonGave: AddonGift[]
  /** Notices given in this session, so each comes once: the context-size advice (at which size), fit warnings (per verdict and window). */
  contextAdvisedAt: number
  fitWarned: string[]
}

const now = () => Date.now()
const freshCommunity = (): Persisted['community'] => ({ consent: 'unasked', install: crypto.randomUUID(), lastUpload: 0, asked: false, version: 0, askedVersion: 0, historySent: [], shown: 0, shownAt: 0, answeredAt: 0 })

/** Whether this install wants to share: the setting decides, unless it is "ask", where the person's own answer does. */
function wantsToShare(c: Ctx): boolean {
  return c.opt.community === 'share' || (c.opt.community === 'ask' && c.persisted.community.consent === 'yes')
}

/** Whether the person agreed to the current consent text. An older yes is asked again before anything is sent (even with the setting "share"). */
const consentCurrent = (c: Ctx): boolean => c.persisted.community.version >= CONSENT_VERSION

/** Whether this install shares now: it wants to, and agreed to the current wording. */
function sharing(c: Ctx): boolean {
  return wantsToShare(c) && consentCurrent(c)
}

function contribution(c: Ctx) {
  const base = buildContribution(c.persisted.learned, { install: c.persisted.community.install, week: isoWeek(now()), version: VERSION, data: DATA_AS_OF })
  const outcomes = sharedOutcomes(c.persisted.receipts, c.recorded)
  // The consent version on it is the one agreed to; a preview before the new yes shows the version it would carry.
  const consent = Math.max(c.persisted.community.version, CONSENT_VERSION)
  // One weekly contribution per machine (a week is sent by one sender): with the command line's yes too,
  // it carries the other tools' evidence, estimate accuracy and route picks, as theirs would.
  const tools = c.tools ?? null
  const own = tallyReceipts(c.persisted.receipts, now())
  const evidence = tools ? mergeTallies(own, tallyToolReceipts(tools.receipts, now())) : own
  const counts = withFeatureCells(withPicks(withEvidence(withSliceCells(withProviderCells(base, outcomes), outcomes), evidence, consent), tools?.picks ?? null), c.persisted.features)
  const estimated: ToolReceipt[] = tools ? [...c.persisted.receipts, ...tools.receipts.filter((r) => r.tool !== 'claude-code')] : c.persisted.receipts
  // Estimate accuracy and request bands; the measured limit rate as bands, never a pooled starting rate.
  return withinBudget(withLimitBands(withEstimates(counts, tallyEstimates(estimated, now())), ratesOf(c.persisted.ledger, now()), c.persisted.plan ?? 'unknown'))
}

/**
 * The other tools' receipts (<tool>-receipts.jsonl) and route picks (route-picks.json) of the last 7
 * days, read only when the command line shares too (its own yes, in community.json); null otherwise.
 */
async function readToolData($: any, shared: SharedCommunity | null): Promise<Ctx['tools']> {
  if (!shared || !cliSharing(shared)) return null
  const dir = await modelmancerDir($)
  if (!dir) return null
  const texts: Record<string, string> = {}
  for (const name of [...RECEIPT_TOOLS.map((t) => `${t}-receipts.jsonl`), PICKS_FILE]) {
    const raw = await $.fs.read(`${dir}/${name}`).catch(() => null)
    if (typeof raw === 'string') texts[name] = raw
  }
  const at = now()
  const receipts = readToolReceipts({ read: (n) => texts[n] ?? null, write: () => {}, newId: () => '' }, at)
  let picks: PickCells | null = null
  try {
    picks = texts[PICKS_FILE] ? weekPicks(parsePicks(JSON.parse(texts[PICKS_FILE]!)), at) : null
  } catch {
    picks = null
  }
  return { receipts, picks }
}

/** The exact Claude model a receipt's tier meant in this release: later models never inherit its result. Proxy receipts are not Claude's. */
function pinModel(r: Receipt): Receipt {
  // A watched task ran on the person's own setting, not on the pick: its receipt names that model.
  const ran = r.observed ? r.baseline : r.chosen
  if (r.model || r.provider === 'openai' || typeof ran !== 'string') return r
  const tier = tierOf(ran.split(' ')[0])
  const id = tier ? MODEL_IDS.anthropic[tier] : undefined
  return id ? { ...r, model: id } : r
}

type AddonGift = 'peers' | 'advice' | 'rules' | 'defaults' | 'asks'
const ADDON_GIFT_WORDS: Record<AddonGift, string> = {
  peers: 'learning from your other computers',
  advice: "a learner's advice",
  rules: 'team rules',
  defaults: 'fresher community defaults',
  asks: "your team's request to share",
}

/** Notes what an add-on handed over (on) or took back (off), in the order first given. */
function gave(c: Ctx, what: AddonGift, on: boolean) {
  const has = c.addonGave.includes(what)
  if (on && !has) c.addonGave = [...c.addonGave, what]
  if (!on && has) c.addonGave = c.addonGave.filter((x) => x !== what)
}

/**
 * /mancer status: who serves the models when it is not Anthropic, and how Fable is paid for when this
 * task's pick is Fable. Nothing when neither applies (the model data's date is in /mancer version).
 */
function modelsLine(c: Ctx, tier: Tier | null): string[] {
  const parts: string[] = []
  if (c.provider !== 'anthropic') parts.push(`models served by ${PROVIDER_NAMES[c.provider] ?? c.provider}`)
  if (tier === 'fable' || c.s.task?.choice?.tier === 'fable') parts.push(`Fable ${c.fable === 'included' ? 'is included in your plan' : c.fable === 'credits' ? 'uses credits on your plan' : 'is not available here'}`)
  return parts.length ? [parts.join(' · ')] : []
}

/** /mancer status: what an add-on such as ModelMancer Pro handed over (shown only when it did). */
function addonLine(c: Ctx): string {
  return `add-on (ModelMancer Pro or another plugin) handed over: ${c.addonGave.map((g) => ADDON_GIFT_WORDS[g]).join(', ')}`
}

/** Models new in the tables since the last session: one note, then /mancer verdict. The first run only takes note of them. */
function noticeNewModels($: any, c: Ctx) {
  const all = tableModels()
  const seen = c.persisted.models.seen
  if (seen.length === all.length && all.every((k) => seen.includes(k))) return
  const fresh = newModels(seen)
  change(c, (p) => ({ ...p, models: { seen: all, fresh: fresh.length ? fresh.map((x) => `${x.provider}/${x.model.id}`) : p.models.fresh } }))
  c.dirty = true
  if (!fresh.length) return
  const names = fresh.map((x) => x.model.name)
  toast($, c, `ModelMancer: new models it now knows: ${names.slice(0, 3).join(', ')}${names.length > 3 ? ` and ${names.length - 3} more` : ''}. /mancer verdict shows what your own results say (no verdict until there are some).`)
}

const MODEL_KEY = /^[a-z]{2,12}\/[a-z0-9.-]{2,60}$/
function storedModels(x: unknown): Persisted['models'] {
  const list = (v: unknown) => (Array.isArray(v) ? v.filter((k): k is string => typeof k === 'string' && MODEL_KEY.test(k)).slice(0, 500) : [])
  return isObject(x) ? { seen: list(x.seen), fresh: list(x.fresh).slice(0, 20) } : { seen: [], fresh: [] }
}

/** ~/.modelmancer (or $MODELMANCER_HOME), or null without a home directory (a relative path would resolve against the repository). */
async function modelmancerDir($: any): Promise<string | null> {
  const unset = () => undefined
  const home = (await $.env.get('HOME').catch(unset)) || (await $.env.get('USERPROFILE').catch(unset))
  const dir = (await $.env.get('MODELMANCER_HOME').catch(unset)) || (home ? `${home}/.modelmancer` : null)
  return typeof dir === 'string' && dir ? dir : null
}

/** The command's recorded outcomes, read before a contribution is built; anything missing or unreadable is none. */
async function readRecorded($: any): Promise<unknown> {
  const dir = await modelmancerDir($)
  if (!dir) return null
  const raw = await $.fs.read(`${dir}/outcomes.json`).catch(() => null)
  try {
    return typeof raw === 'string' ? JSON.parse(raw) : null
  } catch {
    return null
  }
}

/**
 * What local git history says about one commit a task made: on no branch or tag any more (undone),
 * reverted in the week after the task (undone), or still there (kept). Any failure to ask, or a commit
 * this clone does not have, is no answer: the task stays unsettled. Only the verdict leaves this function.
 */
async function commitState($: any, root: string, hash: string, endedAt: number): Promise<CommitState> {
  if (!/^[0-9a-f]{7,40}$/.test(hash)) return 'unknown'
  const git = (args: string[]) => $.process.run(['git', '-C', root, ...args]).catch(() => null)
  const answer = (r: any): string | null => (r?.exitCode === 0 && typeof r.stdout === 'string' ? r.stdout.trim() : null)
  const id = answer(await git(['rev-parse', '--verify', '--quiet', `${hash}^{commit}`]))
  if (!id || !/^[0-9a-f]{40,64}$/.test(id)) return 'unknown'
  const refs = answer(await git(['for-each-ref', '--contains', id, '--count=1', '--format=%(refname)']))
  if (refs === null) return 'unknown'
  if (!refs) return 'undone'
  const since = Math.floor(endedAt / 1000)
  const revert = answer(await git(['log', '--all', '--fixed-strings', `--grep=This reverts commit ${id}`, '--format=%H', '-n', '1', `--since=${since}`, `--until=${since + 7 * 86400}`]))
  return revert === null ? 'unknown' : revert ? 'undone' : 'kept'
}

/**
 * On a session start: tasks a week or two old whose commits are not judged yet are looked up in the
 * local git history, for installs that share (only the count of undone commits is ever sent). Hashes
 * of tasks too old to judge are dropped. Bounded in time; never blocks work for long.
 */
async function settleCommits($: any, c: Ctx) {
  const at = now()
  const stale = c.persisted.receipts.some((r) => r.commits && at - r.endedAt > SETTLE_UNTIL_MS)
  const due = wantsToShare(c) ? dueForSettling(c.persisted.receipts, c.repo, at) : []
  if (!stale && !due.length) return
  const key = (r: Receipt) => `${r.id}:${r.endedAt}`
  const lookups = async () => {
    const out = new Map<string, CommitState[]>()
    for (const i of due) {
      const r = c.persisted.receipts[i]!
      const states: CommitState[] = []
      for (const h of r.commits ?? []) states.push(await commitState($, c.root, h, r.endedAt))
      out.set(key(r), states)
    }
    return out
  }
  const verdicts = due.length ? await Promise.race([lookups(), $.clock.sleep(5000).then(() => new Map<string, CommitState[]>())]).catch(() => new Map<string, CommitState[]>()) : new Map<string, CommitState[]>()
  change(c, (p) => ({ ...p, receipts: dropStaleHashes(p.receipts.map((r) => (verdicts.has(key(r)) ? settleReceipt(r, verdicts.get(key(r))!, at) : r)), at) }))
  c.dirty = true
}

// ---------------------------------------------------------------------------------------------
// One install per machine (core/install.ts): the install id and who sent each week are shared with
// the command line's sender (adapters/share.ts) in ~/.modelmancer/community.json.

/** The shared file, or null where there is no home directory; `exists` is false when there is no file yet. */
async function readShared($: any): Promise<{ dir: string; shared: SharedCommunity; exists: boolean } | null> {
  const dir = await modelmancerDir($)
  if (!dir) return null
  const raw = await $.fs.read(`${dir}/${SHARED_FILE}`).catch(() => null)
  let parsed: unknown = null
  try {
    parsed = typeof raw === 'string' ? JSON.parse(raw) : null
  } catch {
    parsed = null
  }
  return { dir, shared: parseShared(parsed), exists: typeof raw === 'string' }
}

/** Writes the shared file; false when it could not. (The plugin cannot set file modes: the command line makes it owner only.) */
async function writeShared($: any, dir: string, s: SharedCommunity): Promise<boolean> {
  return $.fs.write(`${dir}/${SHARED_FILE}`, `${JSON.stringify(s)}\n`).then(() => true, () => false)
}

/**
 * At session start: the install id the command line created is adopted; where the file has none, this
 * install's id is written to it, so the command line uses it too (only once there is a reason: the file
 * exists, or this install shares or has shared; an install that never shares creates no file).
 */
async function syncInstall($: any, c: Ctx) {
  const f = await readShared($)
  if (!f) return
  const own = c.persisted.community.install
  if (f.shared.install) {
    if (f.shared.install !== own) {
      const id = f.shared.install
      change(c, (p) => ({ ...p, community: { ...p.community, install: id } }))
      c.dirty = true
      log(c, 'community', 'install id taken from ~/.modelmancer/community.json (one install per machine)')
    }
    return
  }
  if (!f.exists && !sharing(c) && !c.persisted.community.lastUpload) return
  const r = withInstall(f.shared, own)
  if (r.changed) await writeShared($, f.dir, r.shared)
}

/**
 * Weekly, only with consent, only once a community service exists. Failures are silent and retried next
 * session. A week the command line already sent is skipped; the week is claimed in the shared file
 * just before sending, so the command line skips it too.
 */
async function communityUpload($: any, c: Ctx) {
  if (!sharing(c) || !COMMUNITY_URL || now() - c.persisted.community.lastUpload < 7 * 86400_000) return
  const week = isoWeek(now())
  const f = await readShared($)
  if (f && !weekFree(f.shared, week)) return
  // Read only when about to send: an install that does not share never opens the file.
  c.recorded ??= await readRecorded($)
  c.tools = await readToolData($, f?.shared ?? null)
  const body = contribution(c)
  c.tools = null
  if (!hasCounts(body)) return
  if (f) await writeShared($, f.dir, claimWeek(withInstall(f.shared, c.persisted.community.install).shared, week, 'claude-code'))
  const res = await $.http.fetch(COMMUNITY_URL, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).catch(() => null)
  if (!res?.ok && f) {
    // Give the week back (only this sender's claim): the command line, or the next session, may send it.
    const again = await readShared($)
    if (again?.exists) await writeShared($, f.dir, releaseWeek(again.shared, week, 'claude-code'))
  }
  if (res?.ok) {
    const at = now()
    // The feature counts were sent: the next week is counted afresh.
    change(c, (p) => ({ ...p, community: { ...p.community, lastUpload: at }, features: emptyFeatureCounts() }))
    log(c, 'community', 'weekly counts shared')
  }
}

/** Why the daily version check is off, or null when it is on. */
async function versionCheckOff($: any, c: Ctx): Promise<string | null> {
  if (!c.opt.versionCheck) return 'setting versionCheck is false'
  if (c.opt.mode === 'off') return 'ModelMancer is set to off'
  const unset = () => undefined
  if (trafficOff({ doNotTrack: await $.env.get('DO_NOT_TRACK').catch(unset), noNonessential: await $.env.get('CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC').catch(unset) })) return 'DO_NOT_TRACK or CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC is set'
  return null
}

/** At most once a day, interactive sessions only: the version number goes out, the latest comes back (core/versioncheck.ts). */
async function versionCheck($: any, c: Ctx) {
  if (!c.interactive || (await versionCheckOff($, c))) return
  await runVersionCheck(
    {
      read: () => readStore($, VERSION_CHECK_KEY),
      write: async (value, ifVersion) => (ifVersion === null ? (await $.store.set(VERSION_CHECK_KEY, value), { isSet: true, version: null }) : ((await $.store.set(VERSION_CHECK_KEY, value, { ifVersion })) as { isSet: boolean; version: number })),
      post: (body) => $.http.fetch(VERSION_URL, { method: 'POST', headers: { 'content-type': 'application/json' }, body, timeoutMs: VERSION_TIMEOUT_MS }),
      notify: (text) => toast($, c, text),
    },
    now(),
    VERSION,
    (latest, version) => updateNotice(latest, version, c.updatePath),
  )
}

/** Where this copy of ModelMancer came from, as Claude Code lists its loaded plugins: 'synced' for one added on claude.ai. */
async function updatePathNow($: any): Promise<UpdatePath> {
  try {
    const { value } = await $.state.get({ plugin: 'engine', key: 'plugins' })
    return syncedCopy(value) ? 'synced' : 'marketplace'
  } catch {
    return 'marketplace'
  }
}

/** The person chose a mode: the observe nudge stops for the session, and for good after observe or off. */
function modeChosen(c: Ctx, kinds: readonly string[]) {
  if (!kinds.some((k) => k === 'on' || k === 'off' || k === 'observe')) return
  c.modeTouched = true
  if (kinds.some((k) => k === 'off' || k === 'observe') && !c.persisted.observeNudge.optedOut) {
    change(c, (p) => ({ ...p, observeNudge: { ...p.observeNudge, optedOut: true } }))
    c.dirty = true
  }
}

/**
 * Observing because of the setting (not a choice this session, not a step-back), with enough watched
 * tasks that would have gone differently: the turn-on question is armed for the row above the prompt.
 * It counts as asked once shown, within the nudge's limits (three times at most, a day apart).
 */
function maybeObserveNudge(c: Ctx) {
  if (c.opt.mode !== 'observe' || c.s.mode !== 'observe' || c.modeTouched || !c.interactive) return
  if (c.turnOnRow.armed || c.turnOnRow.done) return
  if (observeNudge(c.persisted.watched, c.persisted.observeNudge, now())) c.turnOnRow = { ...c.turnOnRow, armed: true }
}

const TURN_ON_NO = 'ModelMancer keeps watching and will not ask again. /mancer on lets it pick any time.'

/** The row: what watching found, Turn on (kept for new sessions, chooseMode) and Keep watching (never asked again). */
function turnOnRow($: any, c: Ctx, e: any, narrow: boolean) {
  const { Box, Button, Text } = $.ui.resolve(e)
  if (!c.turnOnRow.shown) {
    const at = now()
    c.turnOnRow = { ...c.turnOnRow, shown: true }
    change(c, (p) => ({ ...p, observeNudge: { ...p.observeNudge, shown: p.observeNudge.shown + 1, lastAt: at } }))
    c.dirty = true
  }
  const w = c.persisted.watched
  const text = narrow ? `would have picked differently in ${w.lighter + w.more} of ${w.tasks} tasks. Let it pick?` : `has ${watchedSummary(w)}. Let it pick, now and in new sessions?`
  const press = (yes: boolean) => () => {
    c.turnOnRow = { ...c.turnOnRow, done: true }
    const said = yes ? chooseMode($, c, 'on') : keepWatching($, c)
    void said.then((t) => toast($, c, t, true)).catch(() => {})
    $.ui.invalidate('ui.render')
  }
  return (h as any)(Box, { flexDirection: 'column' },
    h(Text, { dimColor: true }, `ModelMancer ${text}`),
    (h as any)(Box, null,
      h(Button, { key: 'on', label: 'Turn on', onPress: press(true) }),
      h(Button, { key: 'watch', label: 'Keep watching', onPress: press(false) }),
    ),
  )
}

async function keepWatching($: any, c: Ctx): Promise<string> {
  modeChosen(c, ['observe'])
  await save($, c)
  return TURN_ON_NO
}

type Kept = 'kept' | 'locked' | 'not kept'

/**
 * Keeps a mode for new sessions in the plugin's own mode setting (its /config row), as if the person
 * set it there. 'locked': a trusted source (managed settings) owns the row; 'not kept': no row here or
 * the change was refused. The engine may reload the module with the new options afterwards.
 */
export async function keepMode($: any, mode: Mode): Promise<Kept> {
  try {
    const rows: any[] = await $.config.list()
    const row = rows.find((r) => String(r?.key ?? '').split('.').pop() === 'mode' && String(r?.provider?.plugin ?? '').split('@')[0] === 'modelmancer')
    if (!row) return 'not kept'
    if (row.isLocked) return 'locked'
    if (row.value === mode) return 'kept'
    const r = await $.config.set({ key: row.key, value: mode })
    return r?.deny ? 'not kept' : 'kept'
  } catch {
    return 'not kept'
  }
}

const MODE_NOW: Record<'on' | 'observe' | 'off', string> = {
  on: 'ModelMancer is on: it picks the model and effort for each task. Override a task with m:opus, m:sonnet or m:high; m:auto hands it back.',
  observe: 'ModelMancer is watching: the status line shows what it would pick, and nothing is changed. /mancer on lets it pick.',
  off: 'ModelMancer is off: your own model and effort run, and nothing is shown. /mancer on or /mancer observe brings it back.',
}

export function modeReply(mode: 'on' | 'observe' | 'off', kept: Kept): string {
  const tail = kept === 'kept' ? 'New sessions keep this.' : kept === 'locked' ? "This lasts for this session: your organization's settings choose the mode for new sessions." : `This lasts for this session; to keep it, set mode to ${mode} in /config under ModelMancer.`
  return `${MODE_NOW[mode]} ${tail}`
}

/** /mancer on|observe|off and the row's Turn on: this session at once, and new sessions where the setting allows. */
async function chooseMode($: any, c: Ctx, mode: 'on' | 'observe' | 'off'): Promise<string> {
  modeChosen(c, [mode])
  c.s = { ...c.s, mode }
  if (mode !== 'off' && c.errors >= MAX_ERRORS) c.errors = 0 // an explicit choice re-arms after the error breaker
  show($, c)
  // Saved first: keeping the mode may reload the module, and what this choice changed must not be lost.
  if (c.dirty) await save($, c)
  const kept = await keepMode($, mode)
  if (kept === 'kept') c.opt = { ...c.opt, mode }
  return modeReply(mode, kept)
}

/** Once a week, at the first session: a line about last week (never in headless runs). */
function weeklyNote($: any, c: Ctx) {
  const week = isoWeek(now())
  if (!c.interactive || c.persisted.reportedWeek === week) return
  const note = weekNote(c.persisted.receipts, now())
  change(c, (p) => ({ ...p, reportedWeek: week }))
  c.dirty = true
  if (note) {
    toast($, c, note)
    // A look back at the week is a good moment to ask about sharing.
    shareMoment(c)
  }
}

/**
 * The sharing question as a row: the summary (or, after "See what's sent", the full wording of
 * record), then three buttons. Counted as shown the first time it is drawn in a session.
 */
function shareRow($: any, c: Ctx, e: any, due: { again: boolean; team: boolean }, narrow: boolean) {
  const { Box, Button, Text } = $.ui.resolve(e)
  if (!c.shareRow.shown) {
    const at = now()
    c.shareRow = { ...c.shareRow, shown: true }
    change(c, (p) => ({ ...p, community: { ...p.community, asked: true, askedVersion: CONSENT_VERSION, shown: p.community.shown + 1, shownAt: at } }))
    c.dirty = true
  }
  const lead = `${due.team ? SHARE_TEAM_LEAD : ''}${due.again ? 'The wording of sharing has changed, so nothing is sent until you agree to it. ' : ''}`
  const text = c.shareRow.full ? `${lead}${CONSENT_TEXT.replace(' See exactly what would be sent with /mancer share preview.', '')} The exact counts: /mancer share preview.` : `${lead}${narrow ? SHARE_LEAD_SHORT : SHARE_LEAD}`
  const answer = (yes: boolean) => () => {
    void answerShare($, c, yes).then(() => toast($, c, yes ? SHARE_THANKS : SHARE_NO, true))
    $.ui.invalidate('ui.render')
  }
  return (h as any)(Box, { flexDirection: 'column' },
    h(Text, { dimColor: true }, `ModelMancer · ${text}`),
    (h as any)(Box, null,
      h(Button, { key: 'yes', label: 'Share counts', onPress: answer(true) }),
      h(Button, { key: 'no', label: 'No thanks', onPress: answer(false) }),
      ...(c.shareRow.full ? [] : [h(Button, { key: 'see', label: "See what's sent", onPress: () => {
        c.shareRow = { ...c.shareRow, full: true }
        $.ui.invalidate('ui.render')
      } })]),
    ),
  )
}

// ---------------------------------------------------------------------------------------------
// The 👍/👎 row above the prompt: one row, only for tasks of real size, gone at the next message,
// and asked less often when it keeps being passed over.

/** A task worth asking about: it changed files or took a fair number of requests. */
const BAND_REQUESTS = 8

function bandWanted(c: Ctx): Task | null {
  const t = c.s.task
  if (!t || !c.opt.feedback || !c.interactive || c.s.mode === 'off') return null
  if (c.band?.task === t.id && c.band.done) return null
  if (t.signals.feedback && !(c.band?.task === t.id && c.band.asking)) return null
  if (!t.filesChanged.length && t.usage.requests < BAND_REQUESTS) return null
  // Passed over three times in a row: from then on, every fifth task only.
  if (c.persisted.bandIgnored >= 3 && t.id % 5 !== 0) return null
  return t
}

/**
 * At each message: the row for the task it showed was either answered or passed over. Either way it
 * is not shown again for that task (once per task); a new task may get its own row.
 */
function bandAfterPrompt(c: Ctx) {
  const b = c.band
  if (b) {
    const answered = b.done || b.asking !== null
    change(c, (p) => ({ ...p, bandIgnored: answered ? 0 : p.bandIgnored + 1 }))
    c.band = { task: b.task, asking: null, done: true }
    c.dirty = true
  }
  // The sharing row too is gone at the next message once it was seen: passed over, asked again in a week at most.
  if (c.shareRow.shown) c.shareRow = { ...c.shareRow, moment: false, done: true }
  if (c.turnOnRow.shown) c.turnOnRow = { ...c.turnOnRow, done: true }
  if (c.readRow.shown) c.readRow = { ...c.readRow, done: true }
}

/** A press on the row: a verdict (then, optionally, why), or a reason for it. */
function bandPress(c: Ctx, task: number, value: 'up' | 'down', why: FeedbackReason | null, $: any) {
  if (c.s.task?.id !== task) return
  c.s = giveFeedback(c.s, value, why)
  c.band = { task, asking: why ? null : value, done: !!why }
  if (why) toast($, c, feedbackThanks(value, why))
  // A 👍 is a good moment to ask about sharing (once the row is done).
  if (value === 'up') shareMoment(c)
  c.dirty = true
  $.ui.invalidate("ui.render")
}

// ---------------------------------------------------------------------------------------------
// The sharing question: a row above the prompt with three buttons, never a prompt that blocks work.
// Not in the first week or before 15 real tasks; at a good moment (after a 👍 or the weekly note);
// shown at most twice, a week apart, and never again after a no. A team that asks its members
// (through ModelMancer Pro) may have it asked sooner, with the team's ask named; each person still
// answers for themselves. Nothing is sent before a yes to the current wording (CONSENT_TEXT, shown
// in full one press away).

const SHARE_MIN_TASKS = 15
const SHARE_MIN_DAYS = 7
const SHARE_MAX_SHOWN = 2
const DAY = 86400_000

const SHARE_THANKS =
  'Thank you. ModelMancer shares its anonymous weekly counts from now on (exactly what: /mancer share preview). Your past weeks can be shared once too: /mancer replay share preview shows them, /mancer replay share send sends them. Turn off any time: /mancer share off.'
const SHARE_NO = 'Sharing stays off, and nothing is sent. ModelMancer will not ask again; /mancer share on changes your mind any time.'

/** Why the question is due now, or null: the wording changed since a yes, or a first ask. */
function shareDue(c: Ctx): { again: boolean; team: boolean } | null {
  const cm = c.persisted.community
  if (c.opt.community === 'off' || !c.interactive) return null
  // A yes to an older wording (or the setting "share" with no yes yet): asked once, the same way;
  // nothing is sent meanwhile. "Again" only for a person who agreed to an older wording.
  // Once drawn in this session, it stays until answered or the next message (shown is counted once).
  const here = c.shareRow.shown
  if (wantsToShare(c) && !consentCurrent(c) && (here || cm.askedVersion < CONSENT_VERSION)) return { again: cm.version > 0, team: false }
  if (c.opt.community !== 'ask' || cm.consent !== 'unasked') return null
  if (!here && (cm.shown >= SHARE_MAX_SHOWN || (cm.shown && now() - cm.shownAt < SHARE_MIN_DAYS * DAY))) return null
  if (c.teamAsks?.sharing) return { again: false, team: true }
  const real = c.persisted.receipts.filter((r) => !r.short)
  if (real.length < SHARE_MIN_TASKS) return null
  const first = Math.min(...c.persisted.receipts.map((r) => r.startedAt))
  if (now() - first < SHARE_MIN_DAYS * DAY) return null
  return { again: false, team: false }
}

/** The person answered (row, /mancer share on|off): a yes is to the wording shown now; a no leaves its version. */
async function answerShare($: any, c: Ctx, yes: boolean) {
  const at = now()
  change(c, (p) => ({ ...p, community: { ...p.community, consent: yes ? 'yes' : 'no', asked: true, answeredAt: at, ...(yes ? { version: CONSENT_VERSION, askedVersion: CONSENT_VERSION } : {}) } }))
  c.shareRow = { ...c.shareRow, done: true }
  c.dirty = true
  await save($, c)
}

/** A good moment to ask (a 👍, the weekly note, a team's ask): the row may show when the person is idle. */
function shareMoment(c: Ctx) {
  if (!c.shareRow.done && !c.shareRow.shown) c.shareRow = { ...c.shareRow, moment: true }
}

function available(c: Ctx): Tier[] {
  return TIERS.filter((t) => !!MODEL_IDS[c.provider][t] && (t !== 'fable' || c.fable !== 'off'))
}

function env(c: Ctx): Env {
  const limits: Limits = { available: available(c), fable: c.fable, interactive: c.interactive, quotaUsed: c.quotaUsed, maxEffort: c.maxEffortCap, billing: c.billing, limitReached: c.limitReached }
  return { now: now(), repo: c.repo, limits, cal: c.persisted.cal, learned: c.peers.length ? mergePeers(c.persisted.learned, c.peers) : c.persisted.learned, team: c.team, teamPaths: c.teamPaths, policy: c.teamPolicy, community: c.defaults ?? COMMUNITY_DEFAULTS, files: c.files ?? undefined, advice: c.advice, history: c.persisted.receipts, provider: c.provider, recent: c.persisted.recent.filter((r) => r.repo === c.repo), stretch: c.stretchOverride ?? c.opt.stretch, trials: c.opt.trials, rand: Math.random, ledger: c.persisted.ledger, rates: ratesNow(c), costScale: costScaleOf(c.persisted.costCheck), ranges: c.persisted.ranges }
}

/** The limit rates of the spend log, worked out again when the log changed or 5 minutes passed. */
function ratesNow(c: Ctx): Rates {
  const at = now()
  if (c.rates && c.rates.ledger === c.persisted.ledger && at - c.rates.at < 5 * 60_000) return c.rates.rates
  // Until a rate is measured here, the one pooled across installs on the stated plan, if a release shipped one.
  const rates = startingRates(ratesOf(c.persisted.ledger, at), c.persisted.plan, (c.defaults ?? COMMUNITY_DEFAULTS)?.rates)
  c.rates = { ledger: c.persisted.ledger, at, rates }
  return rates
}

const MAX_FILES = 50_000

// -------------------------------------------------------------------------------------------
// /mancer replay: the person's past conversations on this machine, read only when they ask.

/** $.fs reads at most 4 MiB at a time: a larger range is read in pieces. */
const READ_CHUNK = 4 * 1024 * 1024

/**
 * Where Claude Code keeps this machine's conversations: the folder of this session's own
 * transcript (`$.session.info().transcriptPath`), and the folder above it that holds every
 * project's. Without a transcript (a session that keeps none), Claude Code's configuration folder
 * (`CLAUDE_CONFIG_DIR`, else `~/.claude`) and the project's folder name there.
 */
async function transcriptFolders($: any, c: Ctx): Promise<{ here: string; root: string } | null> {
  const info = (await $.session.info().catch(() => null)) as { transcriptPath?: unknown } | null
  const tp = typeof info?.transcriptPath === 'string' ? info.transcriptPath.replace(/\\/g, '/') : ''
  const cut = tp.lastIndexOf('/')
  if (cut > 0) {
    const here = tp.slice(0, cut)
    return { here, root: here.slice(0, Math.max(0, here.lastIndexOf('/'))) }
  }
  const unset = () => undefined
  const home = (await $.env.get('HOME').catch(unset)) || (await $.env.get('USERPROFILE').catch(unset))
  const config = (await $.env.get('CLAUDE_CONFIG_DIR').catch(unset)) || (home ? `${home}/.claude` : null)
  if (typeof config !== 'string' || !config) return null
  const root = `${config.replace(/[\\/]+$/, '')}/projects`
  return { here: `${root}/${projectFolderName(c.cwd)}`, root }
}

/** A byte range of a file as text, in pieces of at most 4 MiB; null when it cannot be read. */
async function readRange($: any, path: string, offset: number, length: number): Promise<string | null> {
  let text = ''
  for (let at = 0; at < length; at += READ_CHUNK) {
    const piece = await $.fs.read(path, { offset: offset + at, length: Math.min(READ_CHUNK, length - at) }).catch(() => null)
    if (typeof piece !== 'string') return null
    text += piece
  }
  return text
}

/** The engine's settings for a replayed conversation: the person's own, and team rules only in this repository. */
function replayEnv(c: Ctx, repo: string): Env {
  const e = env(c)
  const here = repo === c.repo
  return { ...e, repo, limits: { ...e.limits, interactive: true, quotaUsed: null, limitReached: false }, team: here ? e.team : {}, teamPaths: here ? e.teamPaths : [], policy: here ? e.policy : null, files: here ? e.files : undefined, history: [], recent: [], stretch: 'off', rand: undefined }
}

/** What a replay run read and replayed. `tasks` carry whether they ran in this repository (for sharing history). */
interface ReplayRun {
  scope: 'this project' | 'all projects'
  all: boolean
  days: number
  tasks: { task: ReplayTask; here: boolean }[]
  read: number
  skipped: number
  unreadable: number
  leftOut: number
  /** A cap (200 conversations, 50 MB) left something out. */
  capped: boolean
  /** The oldest start the conversations were read from (ms). */
  since: number
}

/**
 * Reads this project's (or every project's) conversations of the last days, newest first and
 * capped (core/replay.ts readPlan), and replays each through the engine. Local only: nothing is
 * sent and nothing is stored; prompt text is held only while its conversation is replayed. A string
 * is a plain answer for when nothing could be read.
 */
async function runReplay($: any, c: Ctx, args: string[]): Promise<ReplayRun | string> {
  const { all, days } = replayArgs(args)
  const scope = all ? ('all projects' as const) : ('this project' as const)
  const folders = await transcriptFolders($, c)
  if (!folders) return 'ModelMancer replay: could not find where Claude Code keeps conversations on this machine (no home folder). Nothing was read.'
  let dirs: string[]
  if (all) {
    const list = (await $.fs.list(folders.root).catch(() => null)) as { name: string; kind: string }[] | null
    if (!list) return 'ModelMancer replay: Claude Code has no saved conversations on this machine yet. Nothing was read.'
    dirs = list.filter((e) => e.kind === 'dir').map((e) => `${folders.root}/${e.name}`)
  } else dirs = [folders.here]
  const files: LogFile[] = []
  let found = 0
  for (const dir of dirs) {
    const list = (await $.fs.list(dir).catch(() => null)) as { name: string; kind: string; size: number; mtimeMs: number }[] | null
    if (!list) continue
    found++
    for (const e of list) if (e.kind === 'file' && e.name.endsWith('.jsonl')) files.push({ path: `${dir}/${e.name}`, size: e.size, mtimeMs: e.mtimeMs })
  }
  if (!found) return `ModelMancer replay: no saved Claude Code conversations for ${scope} on this machine yet. Nothing was read.`
  const since = now() - days * 86400_000
  const plan = readPlan(files, since)
  const tasks: ReplayRun['tasks'] = []
  let read = 0
  let skipped = 0
  let unreadable = 0
  for (const r of plan.reads) {
    const text = await readRange($, r.path, r.offset, r.length)
    if (text === null) {
      unreadable++
      continue
    }
    read++
    // The parsed conversation (with its prompt text) lives only for this step.
    const parsed = parseLog(text, { partialStart: r.offset > 0 })
    skipped += parsed.skipped
    const here = (parsed.repo ?? 'unknown') === c.repo
    for (const task of replayTasks(parsed, { envFor: (repo) => replayEnv(c, repo), since })) tasks.push({ task, here })
  }
  log(c, 'replay', `${scope}, ${days} days: ${read} conversations, ${tasks.length} tasks, ${skipped} lines skipped`)
  return { scope, all, days, tasks, read, skipped, unreadable, leftOut: plan.leftOut, capped: plan.cappedFiles || plan.cappedBytes || plan.leftOut > 0, since }
}

/** /mancer replay [all] [days]: the summary, then one line on how the person may share it (never automatic). */
async function replay($: any, c: Ctx, args: string[]): Promise<string> {
  const run = await runReplay($, c, args)
  if (typeof run === 'string') return run
  const text = replayText(summarizeReplay(run.tasks.map((x) => x.task)), { scope: run.scope, days: run.days, conversations: run.read, skipped: run.skipped, leftOut: run.leftOut, unreadable: run.unreadable })
  if (!run.tasks.length) return text
  return `${text}\n\nYou can share a one-time summary of these past weeks (counts only, at most 12 weeks, only if you say yes): /mancer replay share preview${run.all ? ' all' : ''}${run.days !== 30 ? ` ${run.days}` : ''} shows exactly what would be sent. Nothing is sent unless you then type send.`
}

/**
 * /mancer replay share preview|send [all] [days] [--again]: the history summary of core/history.ts.
 * Both need a yes to community sharing at the current wording and a community service; neither is
 * ever started by a hook. `preview` builds the bodies once, shows them in full and keeps them in
 * memory; `send` posts exactly those (it never builds anything the person has not seen), records the
 * weeks that were accepted and does not send them again without --again.
 */
async function replayShare($: any, c: Ctx, what: string, rest: string[]): Promise<string> {
  const again = rest.some((a) => a === '--again' || a === 'again')
  const args = rest.filter((a) => a !== '--again' && a !== 'again')
  const cm = c.persisted.community
  const block = historyShareBlock({ consent: cm.consent, version: cm.version, setting: c.opt.community, url: COMMUNITY_URL })
  if (block) return block
  const { all, days } = replayArgs(args)
  const key = `${all ? 'all' : 'here'}|${days}|${again ? 'again' : 'new'}`
  if (what === 'send') {
    const held = c.historyDraft
    if (!held || held.key !== key || now() - held.at > 3600_000) return `Nothing was sent: you have not previewed these exact arguments in this session (or the preview is over an hour old). Run /mancer replay share preview${all ? ' all' : ''} ${days}${again ? ' --again' : ''} first, then send.`
    const sentNow = new Set(c.persisted.community.historySent)
    const todo = held.draft.bodies.filter((b) => again || !sentNow.has(b.week))
    if (!todo.length) return `Nothing to send: ${held.draft.bodies.length ? 'those weeks were already sent' : 'the preview had no week to send'}. Add --again to send weeks again.`
    const done: string[] = []
    let failed: string | null = null
    for (const body of todo) {
      const res = await $.http.fetch(COMMUNITY_URL, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).catch(() => null)
      if (!res?.ok) {
        failed = body.week
        break
      }
      done.push(body.week)
    }
    if (done.length) {
      change(c, (p) => ({ ...p, community: { ...p.community, historySent: [...new Set([...p.community.historySent, ...done])].sort().slice(-60) } }))
      await save($, c)
      log(c, 'community', `history shared: ${done.length} weeks`)
    }
    if (!failed) c.historyDraft = null
    return failed ? `Sent ${done.length} of ${todo.length} weeks (${done.join(', ') || 'none'}). ${failed} was not accepted (the service did not answer or refused it), so it and the weeks after it were not sent and are not marked as sent. Run send again to retry them.` : `Sent ${done.length} ${done.length === 1 ? 'week' : 'weeks'} of history: ${done.join(', ')}. They are remembered here and not sent again unless you add --again. Thank you.`
  }
  const run = await runReplay($, c, args)
  if (typeof run === 'string') return run
  const draft = buildHistory(run.tasks, { install: cm.install, version: VERSION, data: DATA_AS_OF, consent: cm.version, now: now(), codebase: c.codebase ? codebaseKey(c.codebase) : null, since: run.since, sent: cm.historySent, again })
  c.historyDraft = draft.bodies.length ? { key, at: now(), draft } : null
  return historyPreviewText(draft, { scope: run.scope, days: run.days, partial: run.capped, again })
}

/** The repository's tracked file paths; null outside a git repository. */
async function trackedFiles($: any, root: string): Promise<string[] | null> {
  const r = await $.process.run(['git', '-C', root, 'ls-files']).catch(() => null)
  if (r?.exitCode !== 0 || typeof r.stdout !== 'string') return null
  return r.stdout.split('\n', MAX_FILES).filter(Boolean)
}

/**
 * How many files import the area a task names: the blast radius of a change there. One bounded
 * `git grep` (fixed terms of letters, digits and dashes only), given up on after 1.5 seconds.
 */
async function importers($: any, c: Ctx, terms: string[]): Promise<number | null> {
  if (!terms.length || !c.files) return null
  // git grep is line-based and reads each line of a pattern as its own pattern: `.*` stays on one line.
  const pattern = `(import|require|from|include|using|use).*(${terms.join('|')})`
  const run = $.process.run(['git', '-C', c.root, 'grep', '-l', '-i', '-E', '--max-count=1', pattern]).catch(() => null)
  const r = await Promise.race([run, $.clock.sleep(1500).then(() => null)]).catch(() => null)
  if (!r || (r.exitCode !== 0 && r.exitCode !== 1) || typeof r.stdout !== 'string') return null
  return r.stdout.split('\n').filter(Boolean).length
}

function log(c: Ctx, event: string, detail: string) {
  const entry = { at: now(), repo: c.repo, event, detail: detail.slice(0, 300) }
  change(c, (p) => ({ ...p, log: appendLog(p.log, entry) }))
}

const POLICY_ID = 'modelmancer:delegation'

/**
 * The delegation policy as context, when the system prompt does not carry it. Only the compose
 * hook below can tell: `$.prompt.compose` skips the calling plugin's own hooks, so composing to
 * look for the policy never finds it. The hook is not reached where a host sends its own system
 * prompt (the desktop app) or a plugin above answers prompt.compose without calling next. So
 * until the hook has added the policy to a prompt the engine sends, it goes beside the prompt,
 * once per conversation and again after compaction or /clear (an earlier copy may be gone).
 * Before the first render of a conversation that can mean one copy too many; never none.
 */
function policyFallback(c: Ctx): string[] {
  if (!c.opt.delegation || c.s.mode !== 'on' || c.policy !== 'unchecked' || c.errors >= MAX_ERRORS) return []
  c.policy = 'context'
  log(c, 'policy', 'the system prompt has not carried the delegation policy in this conversation; sent it with the prompt')
  return [DELEGATION_POLICY]
}

/** A render the engine sends for this conversation: not a /context measurement, not a teammate's copy. */
const sentRender = (e: { traits?: readonly string[] }) => !(e.traits ?? []).some((t) => t === 'analysis' || t === 'teammate')

/** Runs a piece of engine work; on error counts it, logs it, and returns the fallback. */
async function safe<T>($: any, c: Ctx, what: string, fallback: T, work: () => Promise<T> | T): Promise<T> {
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

/**
 * Reads the stored data with its version. Claude Code versions without versioned reads answer the
 * plain value: then the version is null.
 */
async function readStore($: any, key = 'persisted'): Promise<{ value: unknown; version: number | null }> {
  const r = (await ($.store.get as any)(key, { isVersioned: true })) as unknown
  const v = r as { value?: unknown; version?: unknown } | null
  if (v && typeof v === 'object' && typeof v.version === 'number' && Object.keys(v).every((k) => k === 'value' || k === 'version')) return { value: v.value, version: v.version }
  return { value: r, version: null }
}

/** One change to the saved data, as a function of it, so it can be replayed on a newer copy. */
type Change = (p: Persisted) => Persisted

/** Changes the saved data, in memory now and in the store at the next save. */
function change(c: Ctx, f: Change) {
  c.persisted = f(c.persisted)
  c.changes.push(f)
  c.dirty = true
}

const isObject = (x: unknown): x is Record<string, any> => !!x && typeof x === 'object' && !Array.isArray(x)
const listOf = <T>(x: unknown, keep: (y: any) => boolean): T[] => (Array.isArray(x) ? x.filter(keep) : [])
const finiteNumber = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x)

/** The learned record's shape; an older one without vocabUpdates is completed. */
function storedLearned(x: unknown): Learned | null {
  if (!isObject(x) || x.version !== 1 || !isObject(x.starts) || !isObject(x.vocab)) return null
  // Entry by entry: one broken start or word weight is dropped, not the whole record.
  const starts = Object.fromEntries(Object.entries(x.starts).filter(([, s]) => isObject(s) && finiteNumber(s.shift) && isObject(s.byShift)))
  const vocab = Object.fromEntries(Object.entries(x.vocab).filter(([, w]) => finiteNumber(w)))
  return withoutUntested({ ...(x as Learned), starts, vocab, vocabUpdates: finiteNumber(x.vocabUpdates) ? x.vocabUpdates : 0 })
}

/** A finished-task reference as stored: numbers, a category and repository-relative file paths. */
function validFinished(x: unknown): boolean {
  if (!isObject(x)) return false
  return finiteNumber(x.id) && finiteNumber(x.endedAt) && finiteNumber(x.shift) && typeof x.category === 'string' && typeof x.size === 'string' && typeof x.repo === 'string' && Array.isArray(x.files) && x.files.every((f: unknown) => typeof f === 'string')
}

/** Within LATER_REWORK_MS, at most RECENT_PER_REPO per repository (the newest), only tasks that changed files. */
function keptRecent(list: FinishedRef[], at: number): FinishedRef[] {
  const fresh = list.filter((r) => r.files.length && at - r.endedAt < LATER_REWORK_MS)
  const per: Record<string, number> = {}
  const out: FinishedRef[] = []
  for (const r of [...fresh].sort((a, b) => b.endedAt - a.endedAt)) {
    const k = r.repo ?? ''
    if ((per[k] = (per[k] ?? 0) + 1) <= RECENT_PER_REPO) out.push(r)
  }
  return out.reverse()
}

function storedWatched(x: unknown): Watched {
  if (!isObject(x) || !finiteNumber(x.tasks) || !finiteNumber(x.lighter) || !finiteNumber(x.more)) return emptyWatched()
  const n = (v: number) => Math.max(0, Math.min(1e6, Math.floor(v)))
  return { tasks: n(x.tasks), lighter: n(x.lighter), more: n(x.more) }
}

function storedObserveNudge(x: unknown): ObserveNudgeMemory {
  if (!isObject(x) || !finiteNumber(x.shown) || !finiteNumber(x.lastAt)) return observeNudgeMemory()
  return { shown: Math.max(0, Math.min(100, x.shown)), lastAt: x.lastAt, optedOut: x.optedOut === true }
}

function storedNudge(x: unknown): NudgeMemory {
  if (!isObject(x) || !finiteNumber(x.lastAt) || !finiteNumber(x.ignored) || !finiteNumber(x.snoozeUntil)) return freshNudgeMemory()
  return { lastAt: x.lastAt, ignored: Math.max(0, Math.min(3, x.ignored)), snoozeUntil: x.snoozeUntil, pending: false }
}

function storedCommunity(x: unknown): Persisted['community'] {
  const fresh = freshCommunity()
  if (!isObject(x)) return fresh
  return {
    consent: ['unasked', 'yes', 'no'].includes(x.consent) ? x.consent : fresh.consent,
    install: typeof x.install === 'string' && x.install ? x.install : fresh.install,
    lastUpload: finiteNumber(x.lastUpload) ? x.lastUpload : 0,
    asked: typeof x.asked === 'boolean' ? x.asked : fresh.asked,
    // A yes stored before consent versions existed agreed to the first wording.
    version: finiteNumber(x.version) ? Math.max(0, Math.min(99, Math.floor(x.version))) : x.consent === 'yes' ? 1 : 0,
    askedVersion: finiteNumber(x.askedVersion) ? Math.max(0, Math.min(99, Math.floor(x.askedVersion))) : fresh.askedVersion,
    historySent: Array.isArray(x.historySent) ? [...new Set(x.historySent.filter((w: unknown): w is string => typeof w === 'string' && /^\d{4}-W\d{2}$/.test(w)))].sort().slice(-60) : [],
    // Before 0.5.6 the question was a toast, shown once: that counts as one showing.
    shown: finiteNumber(x.shown) ? Math.max(0, Math.min(9, Math.floor(x.shown))) : x.asked === true ? 1 : 0,
    shownAt: finiteNumber(x.shownAt) && x.shownAt >= 0 ? x.shownAt : 0,
    answeredAt: finiteNumber(x.answeredAt) && x.answeredAt >= 0 ? x.answeredAt : 0,
  }
}

/**
 * The stored data, completed with defaults for anything an older version did not store. Each field
 * is checked on its own: a malformed one starts fresh and the others are kept. Null if nothing was stored.
 */
function fromStored(saved: unknown): Persisted | null {
  if (!isObject(saved)) return null
  const v = saved as Record<string, any>
  const cal = isObject(v.cal) && isObject(v.cal.output) && isObject(v.cal.steps) && finiteNumber(v.cal.steps.mean) && finiteNumber(v.cal.steps.n) ? (v.cal as Calibration) : emptyCalibration()
  const stored = isObject(v.fit) && isObject(v.fit.weekly) && (v.fit.work === undefined || isObject(v.fit.work)) ? (v.fit as FitHistory) : emptyFitHistory()
  // Before version 2 the limit share was learned per task from the limit's movement, which counts
  // other sessions too and drops the tasks that moved it 0 points: that data is dropped (requests
  // and dollars are kept), and the share now comes from the measured rate (core/ledger.ts).
  const fit: FitHistory = stored.v === 2 ? stored : { v: 2, weekly: {}, work: stored.work ? { ...stored.work, rate: [] } : undefined }
  return {
    learned: storedLearned(v.learned) ?? emptyLearned(),
    lessons: listOf<Lesson>(v.lessons, isObject).slice(-LESSON_LIMIT),
    forgotAt: finiteNumber(v.forgotAt) ? v.forgotAt : 0,
    recent: keptRecent(listOf<FinishedRef>(v.recent, validFinished), now()),
    nudge: storedNudge(v.nudge),
    reportedWeek: typeof v.reportedWeek === 'string' && v.reportedWeek.length <= 10 ? v.reportedWeek : '',
    features: validFeatureCounts(v.features) ? v.features : emptyFeatureCounts(),
    bandIgnored: finiteNumber(v.bandIgnored) ? Math.max(0, Math.min(1000, v.bandIgnored)) : 0,
    watched: storedWatched(v.watched),
    observeNudge: storedObserveNudge(v.observeNudge),
    // Anyone with receipts has used it before: no welcome for them.
    welcomed: v.welcomed === true || (Array.isArray(v.receipts) && v.receipts.length > 0),
    dataAgeWeek: typeof v.dataAgeWeek === 'string' && v.dataAgeWeek.length <= 10 ? v.dataAgeWeek : '',
    reading: ['asked', 'yes', 'no'].includes(v.reading) ? v.reading : 'unasked',
    cal,
    log: listOf<LogEntry>(v.log, isObject),
    reviewed: listOf<string>(v.reviewed, (x) => typeof x === 'string'),
    fit,
    receipts: listOf<Receipt>(v.receipts, (r) => isObject(r) && isObject(r.usage)).map(normaliseReceipt),
    community: storedCommunity(v.community),
    models: storedModels(v.models),
    ledger: validLedger(v.ledger),
    ranges: validRanges(v.ranges),
    costCheck: validCostChecks(v.costCheck),
    plan: validPlan(v.plan),
  }
}

/**
 * Saves this session's changes. Several sessions share the store, so a save reads it first and
 * replays this session's changes on what is there, keeping what other sessions saved meanwhile.
 * Where Claude Code has versioned writes it writes only if nobody wrote in between, else retries.
 * Changes made while saving stay for the next save. Saves in one session wait for each other:
 * two at once (parallel tool calls, a session ending) would each count off the same changes.
 */
function save($: any, c: Ctx): Promise<void> {
  const run = c.saving.then(() => saveNow($, c))
  c.saving = run.catch(() => {})
  return run
}

async function saveNow($: any, c: Ctx) {
  if (!c.changes.length) return
  const n = c.changes.length
  try {
    for (let attempt = 0; attempt < 4; attempt++) {
      const held = await readStore($)
      const next = c.changes.slice(0, n).reduce((p, f) => f(p), fromStored(held.value) ?? c.saved)
      // Claude Code without versioned writes: a plain write straight after the read.
      const r = held.version === null ? (await $.store.set('persisted', next), { isSet: true, version: null }) : ((await $.store.set('persisted', next, { ifVersion: held.version })) as { isSet: boolean; version: number })
      if (!r.isSet) continue
      c.saved = next
      c.changes = c.changes.slice(n)
      c.persisted = c.changes.reduce((p, f) => f(p), next)
      c.dirty = c.changes.length > 0
      return
    }
  } catch {
    // fail open: the changes stay for the next save
  }
}

/** A task ended: learn from it, keep its receipt. */
function recordFinished(c: Ctx, f: { task: Task; receipt: Receipt }) {
  const { task } = f
  const receipt: Receipt = pinModel({ ...f.receipt, provider: c.provider, ...(c.codebase ? { codebase: codebaseKey(c.codebase) } : {}) })
  const at = now()
  const repo = c.repo
  // A watched task (observe mode) ran on the person's own setting, not on the pick: it teaches
  // nothing about the pick (not the start level, the estimates, the ranges, the steps or the words),
  // leaves no lesson for a learner and is not kept for rework, as in OpenCode, Gemini CLI and the
  // proxy. Its receipt stays, naming the model that ran.
  const watching = receipt.observed === true
  const lesson = watching ? null : lessonOf(task, receipt, MODEL_GENERATION)
  // A short turn keeps its receipt (and lesson, flagged) but teaches nothing: not the start level,
  // not the work estimate, not the step calibration (see SHORT_TURN_REQUESTS).
  const started = startOutcome(task, receipt.outcome)
  const taught = teaches({ ...receipt, outcome: started })
  const learnOutcome = taught.outcome && !watching
  const learn = taught.work && !watching
  change(c, (p) => ({
    ...p,
    // Evidence goes to the level the task really ran at (stretch mode and a trial: one lower); the
    // normal start seeds. A cheaper start that a failed check had to raise counts as not enough (startOutcome).
    learned: !learnOutcome ? p.learned : recordOutcome(p.learned, repo, task.category, levelOf(task), started, receipt.usage.usd, task.read.risky || task.pathRisk !== 'normal', at, learnWeight(receipt), usualStart(task)),
    features: featuresOf(p.features, task, receipt),
    watched: c.s.mode === 'observe' ? watchTask(p.watched, receipt) : p.watched,
    recent: watching ? keptRecent(p.recent, at) : keptRecent([...p.recent, { ...finishedRef(task, { ...env(c), now: receipt.endedAt }), repo }], at),
    lessons: lesson ? [...p.lessons, lesson].slice(-LESSON_LIMIT) : p.lessons,
    fit: !learn ? p.fit : recordFitWork(recordFit(p.fit, repo, task.category, receipt.percentUsed ?? null), receipt),
    // The ranges learn how their figures compared with what the task used (real tasks only).
    ranges: !learn ? p.ranges : learnRange(learnRange(p.ranges, 'usd', task.category, task.size.size, receipt.predictedUsd, receipt.usage.usd), 'requests', task.category, task.size.size, receipt.predictedRequests, receipt.usage.requests),
    receipts: [...p.receipts, receipt].slice(-RECEIPT_LIMIT),
    cal: learn && receipt.usage.requests ? learnSteps(p.cal, receipt.usage.requests) : p.cal,
  }))
  // "Quality too low" / "cost more than needed": the person said which way the pick was off.
  const dir = watching ? null : reasonDirection(receipt.feedbackWhy)
  if (dir && task.text) change(c, (p) => ({ ...p, learned: learnVocab(p.learned, task.text, dir as 1 | -1) }))
  log(c, 'task', `${receipt.category} · ${receipt.chosen} · ${receipt.outcome} · $${receipt.usage.usd.toFixed(2)}${task.helpersUsed ? ` · ${task.helpersUsed} helper${task.helpersUsed === 1 ? '' : 's'}` : ''}`)
  c.dirty = true
}

/** What a finished task adds to the feature counts (stretch, review, the person's verdict and why). */
function featuresOf(f: FeatureCounts, task: Task, r: Receipt): FeatureCounts {
  let out = f
  if (r.stretched) out = countStretch(out, task.category, r.outcome)
  if (r.review) out = countReview(out, task.reviewReasons?.length ? task.reviewReasons : ['risky'], r.review)
  if (r.feedback && r.guessed) out = countFeedback(out, r.guessed, r.feedback)
  if (r.feedbackWhy) out = countWhy(out, task.category, r.feedbackWhy)
  return out
}

/** A finished task's files needed fixing again soon after: it went wrong after all. */
function learnRework(c: Ctx) {
  const ref = c.s.rework
  if (!ref) return
  c.s = { ...c.s, rework: null }
  const repo = c.repo
  const lesson = reworkLesson(ref, repo, now(), MODEL_GENERATION)
  const same = (r: { id: number; endedAt: number }) => r.id === ref.id && r.endedAt === ref.endedAt
  const at = now()
  change(c, (p) => ({
    ...p,
    lessons: [...p.lessons, lesson].slice(-LESSON_LIMIT),
    // Its start level hears of it too: the good it was first counted as stays, a bad is added (quality first).
    learned: recordOutcome(p.learned, repo, ref.category, ref.shift, 'bad', 0, ref.risky, at, 1, Math.max(0, ref.shift)),
    receipts: p.receipts.map((r) => (same(r) && r.repo === repo ? { ...r, outcome: 'bad' as const, weak: undefined } : r)),
    // Counted once: it cannot be marked again.
    recent: p.recent.filter((r) => !(same(r) && r.repo === repo)),
  }))
  log(c, 'rework', `task ${ref.id} (${ref.category}): its files needed fixing again`)
  c.dirty = true
}

/** A response's cost at our prices (unscaled), into this session's run and, scaled, into the spend log. */
function logSpend(c: Ctx, tier: Tier, u: { input_tokens?: number; output_tokens?: number; cache_read_input_tokens?: number; cache_creation_input_tokens?: number; ephemeral_1h_input_tokens?: number }) {
  const raw = requestCost(tier, { input: u.input_tokens ?? 0, cacheRead: u.cache_read_input_tokens ?? 0, cacheWrite: u.cache_creation_input_tokens ?? 0, output: u.output_tokens ?? 0, cacheWrite1h: u.ephemeral_1h_input_tokens ?? 0 })
  if (!(raw > 0)) return
  c.costRun = { ...c.costRun, ours: c.costRun.ours + raw, requests: c.costRun.requests + 1 }
  const usd = raw * costScaleOf(c.persisted.costCheck)
  const at = now()
  change(c, (p) => ({ ...p, ledger: addSpend(p.ledger, tier, usd, at) }))
}

/** A limit reading, into the spend log (kept when a window moved; see core/ledger.ts). */
function logReading(c: Ctx, windows: readonly { kind: string; percentUsed: number; resetsAt?: string }[]) {
  const weekly = windows.find((w) => w.kind === 'seven_day')
  const five = windows.find((w) => w.kind === 'five_hour')
  if (!weekly && !five) return
  const ms = (iso?: string) => {
    const t = iso ? Date.parse(iso) : NaN
    return Number.isFinite(t) ? t : undefined
  }
  const reading = { weekly: typeof weekly?.percentUsed === 'number' ? weekly.percentUsed : null, five: typeof five?.percentUsed === 'number' ? five.percentUsed : null, wReset: ms(weekly?.resetsAt), fReset: ms(five?.resetsAt) }
  const at = now()
  // Only a change that adds a reading is stored (most responses add none).
  if (addReading(c.persisted.ledger, at, reading) === c.persisted.ledger) return
  change(c, (p) => ({ ...p, ledger: addReading(p.ledger, at, reading) }))
}

/**
 * Compares this session's cost at our prices with Claude Code's own estimate (/cost) over the same
 * requests, from the first reading on; every 10 requests once ours reaches $1, the comparison is
 * stored for the scale (core/ledger.ts costScaleOf). An estimate with an unknown model price is skipped.
 */
function checkCost(c: Ctx, cost: { usd?: unknown; hasUnknownPrice?: unknown } | undefined) {
  if (!cost || typeof cost.usd !== 'number' || !Number.isFinite(cost.usd) || cost.hasUnknownPrice) return
  const run = c.costRun
  // The first reading, or Claude Code's total started over (/clear): compare from here.
  if (!run.base || cost.usd < run.base.theirs) {
    c.costRun = { ...run, base: { theirs: cost.usd, ours: run.ours }, requests: 0 }
    return
  }
  const ours = run.ours - run.base.ours
  const theirs = cost.usd - run.base.theirs
  if (run.requests % 10 !== 0 || ours < 1) return
  const before = costScaleOf(c.persisted.costCheck)
  const at = now()
  change(c, (p) => ({ ...p, costCheck: recordCostCheck(p.costCheck, run.key, ours, theirs, at) }))
  const after = costScaleOf(c.persisted.costCheck)
  if (after !== before) log(c, 'cost', `our cost differs from Claude Code's estimate: scaling ours by ${after.toFixed(2)}`)
}

/** The limit forecast, with its pace corrected by how earlier forecasts did. */
function weeklyForecast(c: Ctx) {
  return correctedForecast(forecast(c.s, now(), 'weekly', c.persisted.ledger), c.advice?.predict[FORECAST_KEY], now())
}

/**
 * After a tool ran in the main conversation: a helper agent's report closes its run; any other
 * tool counts towards the read-only streak and huge-log nudges. A nudge rides beside the tool's
 * result for the model (on mode, with the delegation policy on); in observe mode it is only logged.
 */
async function afterTool($: any, c: Ctx, e: any, r: any, command?: string): Promise<any> {
  if (!r || typeof r !== 'object' || 'deny' in r) return r
  const extended = await safe($, c, 'tool result', null, () => {
    if (e.tool === 'Agent' || e.tool === 'Task') {
      c.s = onHelperDone(c.s, String(e.tool_use_id ?? ''), r.isError === true, now(), typeof r.text === 'string' ? r.text.slice(-4000) : '')
      return null
    }
    const out = onMainTool(c.s, { readOnly: r.isReadOnly === true, chars: typeof r.text === 'string' ? r.text.length : 0, command })
    c.s = out.state
    if (!out.nudge) return null
    const what = out.nudge.includes('read-only steps') ? 'many read-only steps here' : 'huge command output here'
    if (c.s.mode !== 'on' || !c.opt.delegation) {
      log(c, 'nudge', `would suggest a helper: ${what}`)
      return null
    }
    log(c, 'nudge', `suggested a helper: ${what}`)
    return { ...r, context: [...(Array.isArray(r.context) ? r.context : []), out.nudge] }
  })
  return extended ?? r
}

const TOAST_LIMIT = 6
const TOAST_WINDOW = 10 * 60_000

/** Who serves the models, as people say it. */
const PROVIDER_NAMES: Partial<Record<Provider, string>> = { anthropic: 'Anthropic', bedrock: 'Amazon Bedrock', vertex: 'Google Vertex AI', foundry: 'Microsoft Foundry', 'aws-platform': 'Claude Platform on AWS', gateway: 'a gateway' }

/** Every /mancer command, for "did you mean" (why is status's other name). */
const MANCER_COMMANDS = ['help', 'status', 'why', 'on', 'off', 'observe', 'reading', 'stretch', 'receipt', 'week', 'forecast', 'fit', 'plan', 'replay', 'learned', 'verdict', 'forget', 'wrong', 'share', 'handoff', 'export', 'log', 'version'] as const

/** /mancer help: one line per command, grouped. */
const MANCER_HELP = [
  'ModelMancer commands (/mancer <command>):',
  'What it does now',
  '  status (or why)            the pick for this task and why',
  '  on · observe · off         let it pick · only watch · stop (new sessions keep it)',
  '  reading [on|off]           a small model reads each new task, for a better pick',
  '  stretch [on|off|auto]      routine work one step cheaper when a limit would run out',
  'Your usage',
  '  receipt [n]                the last n finished tasks (3 unless you say, at most 20)',
  '  week                       this week and last: cost against your own setting, outcomes',
  '  forecast                   when your limits run out at this pace',
  '  fit                        whether the current task fits the usage left',
  '  plan [name|unset]          your plan, for limit estimates (pro, max5, max20, team-standard …)',
  '  replay [all] [days]        what it would have picked in past conversations (local only)',
  'Learning',
  '  learned                    what it has learned on this computer',
  '  verdict [model]            how a model does on your own results',
  '  forget                     clear what it learned (asks first)',
  '  wrong                      the last m:wrong report, ready to email',
  'Sharing (off until you say yes)',
  '  share [on|off|preview|reset]  anonymous weekly counts: where it stands, yes, no, exactly what is sent',
  '  replay share preview|send  share your past weeks once, after a yes',
  'Other',
  '  handoff                    a summary to continue in a fresh session',
  '  log · export · version     decisions · what it learned as JSON · version and updates',
  'In a message: m:opus, m:sonnet, m:haiku, m:high … pick for this task; m:auto hands it back; m:on, m:observe, m:off; m:good or m:bad rates the task, m:wrong says the pick was wrong.',
].join('\n')

/** Room kept for important notices once the cap is reached (a held commit, the welcome, a mode change). */
const TOAST_IMPORTANT_EXTRA = 3

/**
 * Every notice goes through here: none in headless runs (nobody reads them), repeats dropped,
 * and at most TOAST_LIMIT per ten minutes, so ModelMancer never turns into noise. An important
 * notice (something the person must know to understand what happened) still goes when the cap is
 * reached, within a few more.
 */
function toast($: any, c: Ctx, text: string, important = false) {
  if (!c.interactive || !text) return
  const t = now()
  c.toastTimes = c.toastTimes.filter((x) => t - x < TOAST_WINDOW)
  if (c.toastTimes.length >= TOAST_LIMIT + (important ? TOAST_IMPORTANT_EXTRA : 0) || c.recentToasts.includes(text)) return
  c.toastTimes.push(t)
  c.recentToasts = [...c.recentToasts, text].slice(-20)
  void Promise.resolve($.ui.toast(text)).catch(() => {})
}


function show($: any, c: Ctx) {
  if (!c.opt.statusLine) return
  const a = applied(c.s, env(c))
  const cache = c.idle && c.opt.statusCache && c.interactive ? cacheNote(c.s, now(), c) : null
  $.ui.status(a ? a.line + (c.opt.statusCost ? costSuffix(c.s) : '') + (cache ? ` · ${cache}` : '') : 'off')
}

/**
 * The turn ended: in a long conversation the status line says until when its cache holds, and once
 * it has run out, that. One timer, only while the person is away; the next message stops it.
 */
async function atRest($: any, c: Ctx, last: number | null = null) {
  c.cacheTimer?.cancel()
  c.cacheTimer = null
  c.idle = true
  // Requests between turns move it too, so Claude Code's own figure is read again.
  c.s = withCacheInfo(c.s, (await $.session.usage().catch(() => null))?.promptCache)
  if (!c.idle) return
  show($, c)
  const end = cacheEnds(c.s, c)
  // `last`: the timer for this very moment fired already.
  if (!c.opt.statusLine || !c.opt.statusCache || !c.interactive || end === null || end === last || end <= now() || c.s.contextTokens < CACHE_SHOW_TOKENS) return
  c.cacheTimer = $.clock.after(end - now() + 1000, () => {
    c.cacheTimer = null
    if (c.idle) void atRest($, c, end).catch(() => {})
  })
}

/** The person wrote, or a turn runs: the cache is in use, so nothing is said about it. */
function working(c: Ctx) {
  c.idle = false
  c.cacheTimer?.cancel()
  c.cacheTimer = null
}

// ---------------------------------------------------------------------------------------------
// Reading each new task with a small model (core/second.ts): only after a yes. The question comes once,
// in the row above the prompt, after the words alone left the kind of work open in a few tasks.

/** Where a prompt of the person's own comes from: the prompt box, a phone or web client, or the app that runs the session. */
const FROM_PERSON: readonly string[] = ['composer', 'bridge', 'sdk']

/** New tasks the words did not settle before the question is worth asking. */
const UNSURE_TASKS = 3

const readingOn = (c: Ctx): boolean => c.persisted.reading === 'yes' || (c.opt.secondOpinion && c.persisted.reading !== 'no')
const readingTier = (c: Ctx): Tier | null => (MODEL_IDS[c.provider].haiku ? 'haiku' : MODEL_IDS[c.provider].sonnet ? 'sonnet' : null)

/** A new task: counts it when its words left the kind of work open. */
function noteUnsure(c: Ctx) {
  const r = c.s.task?.read
  if (r && (r.confidence < SECOND_OPINION_DEFAULTS.threshold || r.reasons[0] === 'everyday work')) c.readRow = { ...c.readRow, unsure: c.readRow.unsure + 1 }
}

const readRowDue = (c: Ctx): boolean =>
  !c.readRow.done && c.s.mode === 'on' && c.interactive && !readingOn(c) && (c.readRow.shown || (c.persisted.reading === 'unasked' && c.readRow.unsure >= UNSURE_TASKS)) && !!readingTier(c)

const READING_COMMAND = '/mancer reading on|off changes it any time.'

async function chooseReading($: any, c: Ctx, yes: boolean): Promise<string> {
  change(c, (p) => ({ ...p, reading: yes ? 'yes' : 'no' }))
  c.readRow = { ...c.readRow, done: true }
  await save($, c)
  return yes ? `ModelMancer: ${cap(readingTier(c) ?? 'haiku')} reads each new task from now on. ${READING_COMMAND}` : `ModelMancer: it keeps reading tasks by their words alone. ${READING_COMMAND}`
}

const cap = (w: string) => w.charAt(0).toUpperCase() + w.slice(1)

/** The row: what it is, what is sent, what it takes. Shown in one session only; unanswered, it is not asked again. */
function readRow($: any, c: Ctx, e: any, narrow: boolean) {
  const { Box, Button, Text } = $.ui.resolve(e)
  if (!c.readRow.shown) {
    c.readRow = { ...c.readRow, shown: true }
    change(c, (p) => ({ ...p, reading: p.reading === 'unasked' ? 'asked' : p.reading }))
    c.dirty = true
  }
  const model = cap(readingTier(c)!)
  const text = narrow
    ? `could not tell the kind of work in ${c.readRow.unsure} tasks. Let ${model} read each new task first?`
    : `could not tell the kind of work in ${c.readRow.unsure} tasks. Let ${model}, a small model, read each new task first? It gets your message (up to 1,500 characters, without code blocks, quotes and marked pastes), through your own Claude connection; usually under a second and a tiny part of your usage.`
  const press = (yes: boolean) => () => {
    void chooseReading($, c, yes).then((t) => toast($, c, t, true)).catch(() => {})
    $.ui.invalidate('ui.render')
  }
  return (h as any)(Box, { flexDirection: 'column' },
    h(Text, { dimColor: true }, `ModelMancer ${text}`),
    (h as any)(Box, null,
      h(Button, { key: 'yes', label: 'Use it', onPress: press(true) }),
      h(Button, { key: 'no', label: 'No thanks', onPress: press(false) }),
    ),
  )
}

/** After a yes: asks a small model what kind of work a new task is. */
async function secondOpinion($: any, c: Ctx, text: string) {
  const t = c.s.task
  const own = ownWords(text)
  if (!t || !shouldAsk(t.read, own, c.secondCalls, { ...SECOND_OPINION_DEFAULTS, enabled: readingOn(c) && c.s.mode === 'on' })) return
  const tier = readingTier(c)
  const model = tier && MODEL_IDS[c.provider][tier]
  if (!model) return
  // Another session may have said no since this one started.
  const held = fromStored((await readStore($).catch(() => null))?.value)
  if (held?.reading === 'no' && !c.changes.length) {
    c.persisted = { ...c.persisted, reading: 'no' }
    return
  }
  c.secondCalls++
  c.secondStats.asked++
  // Time limit: abort the call after the timeout; the timer itself is cancelled once the call ends.
  const stop = new AbortController()
  const timer = new AbortController()
  void $.clock.sleep(SECOND_OPINION_DEFAULTS.timeoutMs, { signal: timer.signal }).then(() => stop.abort()).catch(() => {})
  let why = ''
  const r = await $.model.complete({ model, system: SYSTEM, prompt: promptFor(own), maxTokens: 300, effort: 'low' }, { signal: stop.signal }).catch((err: unknown) => {
    why = String((err as Error)?.message ?? err).slice(0, 120)
    return null
  })
  timer.abort()
  const o = r?.isAnswered ? parseOpinion(r.text) : null
  if (!o) {
    c.secondStats.failed++
    log(c, 'second', `no usable answer: ${why || r?.reason || 'unparseable reply'}`)
    return
  }
  // Another task began while the answer was on its way: it says nothing about that one.
  if (c.s.task?.id !== t.id) return
  if (o.category !== t.category) c.secondStats.changed++
  c.s = applyRead(c.s, merge(t.read, o, own), env(c))
  log(c, 'second', `${t.category} (${t.read.confidence}) → ${o.category}${o.sensitive ? ', sensitive' : ''}`)
}

/** How much of an agents folder is read at most: files and folders. */
const AGENT_FILES = 500
const AGENT_FOLDERS = 100

/** The `.md` files in an agents folder and the folders in it. Links to folders are not followed: they may lead anywhere. */
async function readAgentFolder($: any, dir: string, left = { files: AGENT_FILES, folders: AGENT_FOLDERS }, folders: string[] = []): Promise<AgentSource[]> {
  if (left.folders-- <= 0) return []
  const list = (await $.fs.list(dir).catch(() => null)) as { name: string; kind: string }[] | null
  const parts = await Promise.all(
    (list ?? []).map(async (e) => {
      const path = `${dir}/${e.name}`
      if (e.kind === 'dir') return folders.length < 5 ? readAgentFolder($, path, left, [...folders, e.name]) : []
      if (!/\.md$/i.test(e.name) || left.files-- <= 0) return []
      const text = await $.fs.read(path).catch(() => null)
      return typeof text === 'string' ? [{ path, text, folders }] : []
    }),
  )
  return parts.flat()
}

/** The same, read once for helpers started together (kept a few seconds, so an edited file counts soon). */
function agentFiles($: any, c: Ctx, dir: string): Promise<AgentSource[]> {
  for (const [k, v] of c.agentFolders) if (Math.abs(now() - v.at) > 5000) c.agentFolders.delete(k)
  const kept = c.agentFolders.get(dir)
  if (kept) return kept.files
  const files = readAgentFolder($, dir)
  c.agentFolders.set(dir, { at: now(), files })
  return files
}

const readJson = async ($: any, path: string): Promise<any> => {
  try {
    return JSON.parse(await $.fs.read(path))
  } catch {
    return null
  }
}

/** A relative path from a manifest, without its leading `./`; null when it leads out of its folder. */
const inside = (p: string): string | null => (/^([\\/~]|[a-z]:)/i.test(p) || p.split(/[\\/]/).includes('..') ? null : p.replace(/^\.(\/|$)/, ''))

/** The folders an installed plugin (`name@marketplace`) may load from; none when it was loaded for this session only. */
async function pluginRoots($: any, c: Ctx, id: string, config: string): Promise<string[]> {
  const at = id.lastIndexOf('@')
  const name = id.slice(0, at)
  const market = id.slice(at + 1)
  const dir = (await $.env.get('CLAUDE_CODE_PLUGIN_CACHE_DIR').catch(() => undefined)) || `${config}/plugins`
  if (market === 'synced') {
    const list = (await $.fs.list(`${config}/plugins/synced`).catch(() => null)) as { name: string; kind: string }[] | null
    return (list ?? []).filter((e) => e.kind === 'dir').map((e) => `${config}/plugins/synced/${e.name}/${name}`)
  }
  // A marketplace on this computer (a folder, or its file): its plugins load from there, not from the copy.
  const known = (await readJson($, `${dir}/known_marketplaces.json`))?.[market]
  const kind = known?.source?.source
  if ((kind === 'directory' || kind === 'file') && typeof known.installLocation === 'string') {
    const at = known.installLocation.replace(/\\/g, '/').replace(/\/+$/, '')
    const root = kind === 'file' ? at.replace(/(\/\.claude-plugin)?\/[^/]*$/, '') : at
    const list = (await readJson($, kind === 'file' ? at : `${root}/.claude-plugin/marketplace.json`))?.plugins
    const source = Array.isArray(list) ? list.find((p: any) => p?.name === name)?.source : null
    if (typeof source === 'string') return inside(source) === null ? [] : [`${root}/${inside(source)}`.replace(/\/+$/, '')]
  }
  const installs = (await readJson($, `${dir}/installed_plugins.json`))?.plugins?.[id]
  // One installed for another project only is not this one's.
  const here = (i: any) => typeof i?.projectPath !== 'string' || foldersUp(c.cwd, i.projectPath).length > 1 || i.projectPath === c.cwd
  return (Array.isArray(installs) ? installs : []).filter(here).map((i: any) => i?.installPath).filter((p: unknown): p is string => typeof p === 'string')
}

/**
 * The model an agent has of its own: from its definition, or the one the person set for all helpers.
 * Null: none, so ModelMancer picks. `'?'`: its definition was not found (given on the command line, by
 * the organization, by a plugin loaded for this session only, ...), so the agent is left as it is.
 */
async function agentModel($: any, c: Ctx, type: string, provider: string): Promise<string | null> {
  const unset = () => undefined
  const forAll = ownModel(await $.env.get('CLAUDE_CODE_SUBAGENT_MODEL').catch(unset))
  const forced = /^(1|true|yes|on)$/i.test(String((await $.env.get('CLAUDE_CODE_SUBAGENT_MODEL_FORCE').catch(unset)) ?? ''))
  if (forced) return forAll ?? 'the one set for all helpers'
  // Shipped with Claude Code: the person set no model for it. Explore and Plan do not follow the variable.
  if (provider === 'engine' || provider.endsWith('@builtin')) return /^(explore|plan)$/i.test(type) ? null : forAll
  const home = (await $.env.get('HOME').catch(unset)) || (await $.env.get('USERPROFILE').catch(unset))
  const config = String((await $.env.get('CLAUDE_CONFIG_DIR').catch(unset)) || (home ? `${home}/.claude` : '')).replace(/[\\/]+$/, '')
  let found: string | null | undefined
  if (provider.includes('@')) {
    const name = type.slice(type.indexOf(':') + 1)
    for (const root of config ? await pluginRoots($, c, provider, config) : []) {
      // `agents` in the manifest names the files, in place of the folder.
      const listed = (await readJson($, `${root}/.claude-plugin/plugin.json`))?.agents
      const paths = (Array.isArray(listed) ? listed : [listed]).filter((p): p is string => typeof p === 'string')
      const named = paths.map(inside).filter((p): p is string => !!p)
      const files: AgentSource[] = paths.length
        ? (await Promise.all(named.map(async (path) => ({ path, text: await $.fs.read(`${root}/${path}`).catch(() => null) })))).filter((f): f is { path: string; text: string } => typeof f.text === 'string')
        : await agentFiles($, c, `${root}/agents`)
      const m = modelIn(files, name, true)
      if (m !== undefined) found = ownModel(found) ? found : (m ?? found ?? null)
    }
  } else if (provider === 'project') {
    // Every folder from here up to the repository's root; the nearest definition is the one used.
    for (const dir of foldersUp(c.cwd, c.root || c.cwd)) {
      found = modelIn(await agentFiles($, c, `${dir}/.claude/agents`), type)
      if (found !== undefined) break
    }
  } else if (provider === 'user' && config) found = modelIn(await agentFiles($, c, `${config}/agents`), type)
  if (found === undefined) return '?'
  // `inherit` comes before the model set for all helpers, and names none: ModelMancer picks.
  return found === null ? forAll : ownModel(found)
}

/**
 * A helper's request at the effort its model was picked for. Left as it is where the agent has an
 * effort of its own (its definition's or the call's), where another model runs than the one picked (one
 * forced for every helper, a fallback), and where the request carries no effort level to change.
 */
async function helperStep($: any, c: Ctx, h: { call: string; tier: Tier; effort: Effort; own: boolean | null; asked: number }, e: any) {
  if (typeof e.effort !== 'string' || tierOf(e.model) !== h.tier) return e
  if (h.own === null) {
    const agents = await $.agent.list().catch(() => null)
    const me = agents?.find((a: any) => a.id === e.agentId)
    // Not listed (yet): nothing says the effort is the session's to change. Asked again at the next requests.
    if (!me && ++h.asked < 3) return e
    h.own = !me || me.effort !== undefined
    if (h.own) c.s = onHelperOwnEffort(c.s, h.call)
    log(c, 'agent', !me ? `stays at ${e.effort}: could not see whether it has an effort of its own` : h.own ? `keeps its own effort (${e.effort})` : `runs at ${h.tier} ${h.effort}`)
  }
  return h.own ? e : { ...e, effort: h.effort }
}

function toastAll($: any, c: Ctx, notes: string[]) {
  for (const n of notes) toast($, c, n)
}

function modelId(c: Ctx, tier: Tier, current: string): string | null {
  const id = MODEL_IDS[c.provider][tier]
  if (!id) return null
  // Keep a 1M-context choice when the person made one.
  return /\[1m\]/i.test(current) && c.provider === 'anthropic' ? `${id}[1m]` : id
}

// The current session's context, read by the $.mancer interface that other plugins (ModelMancer
// Pro) use. Module-level, as the interface is built before any hook runs.
let current: Ctx | null = null

/** $.mancer: a read-only view for other plugins. Numbers and labels only, never prompt text. */
export function mancerNoun() {
  return {
    async receipts(input: { since?: number } = {}) {
      const since = input.since ?? 0
      // Copies: another plugin must never be able to change ModelMancer's stored data.
      // Without commit hashes: they stay in ModelMancer's own store (core/settle.ts).
      return (JSON.parse(JSON.stringify((current?.persisted.receipts ?? []).filter((r) => r.endedAt >= since))) as Receipt[]).map(({ commits: _c, ...r }) => r)
    },
    async status(_input: Record<string, never> = {}) {
      const c = current
      if (!c) return null
      const a = applied(c.s, env(c))
      return { version: VERSION, mode: c.s.mode, repo: c.repo, provider: c.provider, fable: c.fable, line: a?.line ?? null, category: c.s.task?.category ?? null, contextTokens: c.s.contextTokens, generation: MODEL_GENERATION, forgotAt: c.persisted.forgotAt, codebase: c.codebase ? codebaseKey(c.codebase) : null, plan: c.persisted.plan ?? null }
    },
    async limits(_input: Record<string, never> = {}) {
      const c = current
      if (!c) return null
      const last = c.s.quotaSamples[c.s.quotaSamples.length - 1] ?? null
      return { last, weekly: weeklyForecast(c), fiveHour: forecast(c.s, now(), 'five-hour', c.persisted.ledger), fit: fitCheck(c.s, c.persisted.fit, env(c)) }
    },
    /** This machine's own learning (numbers and hashed word features), for the person's sync. */
    async learned(_input: Record<string, never> = {}) {
      return current ? (JSON.parse(JSON.stringify(current.persisted.learned)) as Learned) : null
    },
    /**
     * Learning from the person's other machines. Kept in memory, merged for decisions only, never
     * stored or counted twice; malformed snapshots are dropped, and safety floors still hold.
     */
    async setPeers(input: { learned: unknown[] }) {
      const c = current
      if (!c || !Array.isArray(input?.learned)) return { accepted: 0 }
      c.peers = input.learned.filter(validLearned).slice(0, 10) as Learned[]
      gave(c, 'peers', c.peers.length > 0)
      return { accepted: c.peers.length }
    },
    /** What finished tasks taught, oldest first: numbers, labels, folder names and hashed words, never prompt text. */
    async lessons(input: { since?: number } = {}) {
      const since = input?.since ?? 0
      return JSON.parse(JSON.stringify((current?.persisted.lessons ?? []).filter((l) => l.endedAt > since))) as Lesson[]
    },
    /**
     * Advice from a learner (ModelMancer Pro): validated whole, kept in memory, and applied only
     * within ModelMancer's own safety rules (core/advice.ts). null clears it.
     */
    async setAdvice(input: { advice: unknown }) {
      const c = current
      if (!c) return { accepted: false }
      if (input?.advice === null) {
        c.advice = null
        gave(c, 'advice', false)
        return { accepted: true }
      }
      if (!validAdvice(input?.advice)) return { accepted: false }
      c.advice = JSON.parse(JSON.stringify(input.advice)) as Advice
      gave(c, 'advice', true)
      return { accepted: true }
    },
    /**
     * Team policy from a dashboard (ModelMancer Team, through Pro): floors per path (model, effort,
     * review, risk) and per kind of work, on top of the repository's and the person's settings.
     * They only add care. Refused whole when malformed; kept in memory, never stored; null clears it.
     */
    async setTeamRules(input: { rules: unknown }) {
      const c = current
      if (!c) return { accepted: false }
      if (input?.rules === null) {
        c.teamPolicy = null
        gave(c, 'rules', false)
        return { accepted: true }
      }
      if (!validTeamPolicy(input?.rules)) return { accepted: false }
      c.teamPolicy = JSON.parse(JSON.stringify(input.rules)) as TeamPolicy
      gave(c, 'rules', true)
      const kinds = Object.keys(c.teamPolicy.modelFor ?? {}).length
      log(c, 'team', `team policy: ${c.teamPolicy.rules.length} path rule${c.teamPolicy.rules.length === 1 ? '' : 's'}${kinds ? `, the team's model for ${kinds} kind${kinds === 1 ? '' : 's'} of work` : ''}`)
      return { accepted: true }
    },
    /** Fresher community defaults than this release shipped (validated; the floors still hold). */
    async setDefaults(input: { defaults: unknown }) {
      const c = current
      const d = withKinds(input?.defaults, CATEGORIES)
      if (!c || !validDefaults(d)) return { accepted: false }
      c.defaults = d
      gave(c, 'defaults', true)
      return { accepted: true }
    },
    /** What a team asks of its members (ModelMancer Pro): only ever an ask; each person answers for themselves. */
    async setTeamAsks(input: unknown) {
      const c = current
      if (!c) return { accepted: false }
      const a = input as any
      if (a === null) {
        c.teamAsks = null
        gave(c, 'asks', false)
        return { accepted: true }
      }
      if (!isObject(a) || Object.keys(a).some((k) => k !== 'sharing') || typeof a.sharing !== 'boolean') return { accepted: false }
      c.teamAsks = { sharing: a.sharing }
      gave(c, 'asks', a.sharing)
      // A team's ask is a good moment: asked when the person is next idle (a no stays a no).
      if (a.sharing) shareMoment(c)
      return { accepted: true }
    },
    /** The person's answer to the sharing question, as the setting and the answer decide it. */
    async shareAnswer() {
      const c = current
      if (!c) return 'unasked' as const
      if (c.opt.community === 'off') return 'no' as const
      if (sharing(c)) return 'yes' as const
      return c.persisted.community.consent === 'no' ? ('no' as const) : ('unasked' as const)
    },
    /** Kind of work and size for a piece of text (for example a commit message): labels only. */
    async classify(input: { text: string }) {
      const text = String(input?.text ?? '').slice(0, 2000)
      const read = readTask(text)
      return { category: read.category, size: sizeOf(ownWords(text), read.category).size }
    },
  }
}

export const register: Register = (on, options) => {
  const opt: Opt = {
    mode: String(options.mode ?? 'observe') as Mode,
    fable: String(options.fable ?? 'auto') as FableAccess | 'auto',
    delegation: options.delegation !== false,
    reminders: options.reminders !== false,
    commitReview: String(options.commitReview ?? 'risky') as 'risky' | 'always' | 'off',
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
  const c: Ctx = {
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
    secondStats: { asked: 0, changed: 0, failed: 0 },
    recentToasts: [],
    stretchOverride: null,
    modeTouched: false,
    band: null,
    policy: 'unchecked',
    advice: null,
    shareRow: { moment: false, shown: false, full: false, done: false },
    turnOnRow: { armed: false, shown: false, done: false },
    teamAsks: null,
    addonGave: [],
    contextAdvisedAt: 0,
    fitWarned: [],
    toastTimes: [],
    lastWrongIssue: null,
    rates: null,
    costRun: { key: String(Date.now()), ours: 0, base: null, requests: 0 },
    idle: false,
    cacheTimer: null,
  }
  current = c

  on('engine.create', async ($, e, next) => {
    const beneath = await next(e)
    return { ...beneath, mancer: mancerNoun() }
  })

  // -------------------------------------------------------------------------------------------
  // Session start: read settings, plan, the repo's team rules and what was learned before.

  on('session.start', async ($, e, next) => {
    const r = await next(e)
    await safe($, c, 'start', undefined, async () => {
      c.interactive = e.isInteractive
      c.cwd = e.cwd
      c.updatePath = await updatePathNow($)
      const unset = () => undefined
      c.provider = providerFrom({
        bedrock: await $.env.get('CLAUDE_CODE_USE_BEDROCK').catch(unset),
        vertex: await $.env.get('CLAUDE_CODE_USE_VERTEX').catch(unset),
        foundry: await $.env.get('CLAUDE_CODE_USE_FOUNDRY').catch(unset),
        mantle: await $.env.get('CLAUDE_CODE_USE_MANTLE').catch(unset),
        baseUrl: await $.env.get('ANTHROPIC_BASE_URL').catch(unset),
      })
      const sessionRepo = await $.session.repo().catch(() => null)
      c.repo = String((sessionRepo as any)?.name ?? (sessionRepo as any)?.root ?? c.cwd).split('/').slice(-1)[0] || 'unknown'
      const held = await readStore($).catch(() => null)
      const stored = fromStored(held?.value)
      if (stored) c.saved = stored
      // Anything this session changed before the store was read is kept on top of it.
      c.persisted = c.changes.reduce((p, f) => f(p), c.saved)
      // Fable: "auto" never spends extra on its own. It suggests Fable (credits) where Fable
      // exists; people whose plan includes Fable set fable to "included".
      // How the session pays: a cloud provider or an API key per token; a claude.ai login from its plan.
      const id = (await $.session.identity().catch(() => null)) as { kind?: string } | null
      c.billing = ['bedrock', 'vertex', 'foundry', 'mantle'].includes(c.provider) || (id?.kind && ['api-key', 'console'].includes(id.kind)) ? 'pay-per-use' : id?.kind === 'claude.ai' ? 'subscription' : null
      c.fable = c.opt.fable === 'auto' ? (c.provider === 'gateway' ? 'off' : 'credits') : c.opt.fable
      // Team rules from the repository.
      // Team rules live at the repository root, wherever in the repository the session started.
      const root = String((sessionRepo as any)?.root ?? c.cwd)
      c.root = root
      c.files = await trackedFiles($, root)
      c.codebase = codebaseOf(c.files)
      // Receipts from before 0.3 name only a tier: pin them to the model it meant, once, before a new model takes the tier.
      const pinned = c.persisted.receipts.map(pinModel)
      if (pinned.some((r, i) => r !== c.persisted.receipts[i])) {
        change(c, (p) => ({ ...p, receipts: p.receipts.map(pinModel) }))
        c.dirty = true
      }
      const raw = await $.fs.read(`${root}/.modelmancer.json`).catch(() => null)
      if (typeof raw === 'string') {
        const parsed = parseTeamRules(raw)
        c.team = parsed.rules
        c.teamPaths = parsed.pathRules
        for (const w of parsed.warnings) toast($, c, `ModelMancer: ${w}`)
      }
      // Old model data: said once a week at most, not at every session.
      const ageDays = (now() - Date.parse(DATA_AS_OF)) / 86400_000
      const thisWeek = isoWeek(now())
      if (ageDays > 90 && c.persisted.dataAgeWeek !== thisWeek) {
        change(c, (p) => ({ ...p, dataAgeWeek: thisWeek }))
        c.dirty = true
        toast($, c, `ModelMancer: its model data is ${Math.round(ageDays)} days old, so newer models may be missing. ${c.updatePath === 'synced' ? 'Your copy from claude.ai gets current data by itself when the directory lists a newer version.' : '/plugin update modelmancer@modelmancer brings current data.'}`)
      }
      // The first session on this computer: one note on what it does and how to steer it.
      if (!c.persisted.welcomed && c.interactive) {
        change(c, (p) => ({ ...p, welcomed: true }))
        c.dirty = true
        toast($, c, welcomeNote(c.s.mode === 'on' ? 'on' : 'observe', '/mancer on', '/mancer status'), true)
      }
      await $.command.register({ name: 'mancer', description: 'ModelMancer: status, receipt, week, forecast, plan, share and more (/mancer help lists them)', argumentHint: '[help|status|reading|receipt|week|forecast|fit|plan|stretch|replay|learned|verdict|share|forget|on|off|observe|handoff|log|export|wrong|version]' }).catch(() => {})
      show($, c)
      noticeNewModels($, c)
      await settleCommits($, c).catch(() => {})
      await syncInstall($, c).catch(() => {})
      weeklyNote($, c)
      // Sharing is wanted but waits for a yes to the current wording: ask at the first idle moment.
      if (wantsToShare(c) && !consentCurrent(c)) shareMoment(c)
      // Not awaited: the session never waits on the network.
      void versionCheck($, c).catch(() => {})
      await communityUpload($, c)
    })
    return r
  })

  // -------------------------------------------------------------------------------------------
  // Prompts: overrides, task changes, pace, reminders.

  on('prompt.submit', async ($, e, next) => {
    if (e.command || e.isMeta) return next(e)
    working(c)
    const result = await safe($, c, 'prompt', null, async () => {
      const r = onPrompt(c.s, e.text, env(c))
      c.s = r.state
      bandAfterPrompt(c)
      modeChosen(c, parseOverrides(e.text).overrides.map((o) => o.kind))
      if (r.kind === 'new-task') {
        // Only what the person sent: not another session's, a channel's, a schedule's or a plugin's message.
        if (FROM_PERSON.includes(e.origin?.kind)) {
          noteUnsure(c)
          await secondOpinion($, c, r.text)
        }
      }
      if (r.finished) recordFinished(c, r.finished)
      // Corrections teach the vocabulary, once, in the prompt where the pin is typed: a stronger pin
      // means the pick was too weak, a weaker one that it was too strong.
      if (r.pinnedNow && c.s.task?.choice) {
        const diff = tierRank(r.pinnedNow) - tierRank(c.s.task.choice.tier)
        const text = c.s.task.text
        if (diff !== 0) change(c, (p) => ({ ...p, learned: learnVocab(p.learned, text, diff > 0 ? 1 : -1) }))
      }
      if (r.wrong) {
        const direction = wrongDirection(r.wrong.note)
        const text = c.s.task?.text
        if (text && direction) change(c, (p) => ({ ...p, learned: learnVocab(p.learned, text, direction) }))
        // The note is the person's own text: it goes into the report shown to them, never into storage.
        log(c, 'wrong', direction === 1 ? 'pick too weak' : direction === -1 ? 'pick too strong' : 'no direction given')
        c.lastWrongIssue = wrongIssue(c.s, r.wrong.note, VERSION)
        toast($, c, `ModelMancer: thanks, noted${direction ? ' and learned' : ''}. /mancer wrong shows a ready-to-file anonymous report.`)
      }
      // A mode change is important: it says what ModelMancer does from now on.
      for (const n of r.notes) toast($, c, n, n.startsWith('ModelMancer is '))
      if (r.split) log(c, 'split', c.s.mode === 'on' ? `suggested ${r.split.line}` : `would suggest ${r.split.line}`)
      if (r.kind === 'new-task') {
        const f = fitCheck(c.s, c.persisted.fit, env(c))
        // An unrelated task in a long conversation: suggest a fresh session (rate-limited, backs off).
        const nudge = freshNudge(c.s, env(c), c.persisted.nudge, f)
        const at = now()
        change(c, (p) => ({ ...p, nudge: nudgeAfterTask(p.nudge, at, !!nudge), features: nudge ? countNudge(p.features, 'shown') : p.features }))
        if (nudge) toast($, c, nudge)
        else {
          // Once, and again only when the conversation grew by another 100k tokens.
          const advice = contextAdvice(c.s)
          if (advice && c.s.contextTokens >= c.contextAdvisedAt + 100_000) {
            c.contextAdvisedAt = c.s.contextTokens
            toast($, c, advice)
          }
        }
        maybeObserveNudge(c)
        c.s = noteStartFit(c.s, f)
        // A fit warning once per verdict and limit window in a session: the same warning at every task is noise.
        const fit = fitText(f, now())
        const fitKey = `${f.verdict}|${f.resetsAt.weekly ?? ''}|${f.resetsAt.fiveHour ?? ''}`
        if (fit && !c.fitWarned.includes(fitKey)) {
          c.fitWarned = [...c.fitWarned, fitKey].slice(-20)
          toast($, c, fit)
        }
        // Blast radius: measured after the prompt, so the prompt is never held up by it.
        const terms = c.s.task ? areaTerms(c.s.task.text) : []
        if (terms.length && c.s.task?.size.areaFiles) {
          const id = c.s.task.id
          void importers($, c, terms).then((n) => {
            if (n !== null && c.s.task?.id === id) c.s = withImporters(c.s, Math.max(0, n - (c.s.task.size.areaFiles ?? 0)))
          })
        }
      }
      c.dirty = true
      show($, c)
      return r
    })
    if (!result) return next(e)
    if (!result.text.trim()) return { drop: true } as any
    // Context reaches the model only when it is attached on the way down: a block added to what
    // next(e) answered arrives after the prompt entered and is not sent.
    const handoff = result.kind === 'new-task' ? appHandoff(c.s.task) : null
    const split = c.s.mode !== 'on' || !c.opt.delegation ? [] : handoff ? [handoff] : result.split ? [result.split.note] : []
    const extra = [...(c.opt.reminders ? result.context : []), ...split, ...policyFallback(c)]
    return next(extra.length ? { ...e, text: result.text, context: [...((e as any).context ?? []), ...extra] } : { ...e, text: result.text })
  })

  // -------------------------------------------------------------------------------------------
  // The delegation policy, once in the system prompt.

  on('prompt.compose', async ($, e, next) => {
    const r = await next(e)
    if (!c.opt.delegation || c.s.mode !== 'on' || !Array.isArray(r?.sections)) return r
    if (sentRender(e)) c.policy = 'system'
    // Every section the hooks beneath answered stays, in order; ours goes last, on the session
    // side of the cache boundary (a shared section after a session one would skip this hook), and
    // only once: a copy already in the list (a second install, a re-composed list) is replaced.
    const others = r.sections.filter((s) => s.id !== POLICY_ID)
    return { ...r, sections: [...others, { id: POLICY_ID, text: DELEGATION_POLICY, scope: 'session' } as any] }
  })

  // -------------------------------------------------------------------------------------------
  // Each model request: set the main conversation's model and effort, and learn from usage.

  on('turn.step', async function* ($, e, next) {
    let input = e
    let requested: Tier | null = null
    if (!e.agentId) working(c)
    if (!e.agentId && c.s.mode !== 'off' && c.errors < MAX_ERRORS) {
      try {
        const own = tierOf(e.model)
        if (own) {
          c.s = { ...c.s, baseTier: own, baseEffort: typeof e.effort === 'string' ? e.effort : null }
          const a = applied(c.s, env(c))
          if (a && c.s.mode === 'on') c.s = noteLift(c.s, env(c), { tier: a.tier, effort: typeof e.effort === 'number' ? 'max' : a.effort })
          requested = own
          if (a && c.s.mode === 'on' && typeof e.effort !== 'number') {
            // The team's exact model where it chose one (on the Anthropic API; clouds take the tier's alias).
            const team = a.modelId && c.provider === 'anthropic' ? (/\[1m\]/i.test(e.model) ? `${a.modelId}[1m]` : a.modelId) : null
            const id = team ?? (a.tier === own ? e.model : modelId(c, a.tier, e.model))
            if (id) {
              input = { ...e, model: id, effort: a.effort }
              requested = a.tier
              if (a.tier !== own || a.effort !== e.effort) log(c, 'step', `${own} ${e.effort ?? '-'} → ${a.tier} ${a.effort} · ${a.reasons.slice(0, 2).join(', ')}`)
            }
          }
        }
      } catch (err) {
        c.errors++
        log(c, 'error', `step: ${String((err as Error)?.message ?? err).slice(0, 200)}`)
        input = e
      }
    }
    const helper = e.agentId && c.s.mode === 'on' && c.errors < MAX_ERRORS ? c.helperEffort.get(e.agentId) : undefined
    if (helper) input = (await safe($, c, 'helper effort', e, () => helperStep($, c, helper, e))) ?? e
    const r = yield* next(input)
    // A helper agent's request: what it costs counts towards the task, for learning about splits.
    if (e.agentId && r?.usage) {
      const tier = tierOf(r.usage.model) ?? tierOf(e.model)
      if (tier) await safe($, c, 'helper usage', undefined, () => {
        c.s = onHelperUsage(c.s, tier, r.usage as any, costScaleOf(c.persisted.costCheck))
        logSpend(c, tier, r.usage as any)
      })
    }
    if (!e.agentId && r?.usage) {
      await safe($, c, 'usage', undefined, async () => {
        const answered = tierOf(r.usage!.model)
        logSpend(c, answered ?? requested ?? tierOf(e.model) ?? 'opus', r.usage as any)
        c.s = onMainResponse(c.s, requested ?? tierOf(e.model) ?? 'opus', r.usage as any, env(c), answered)
        const eff = (input.effort ?? 'medium') as Effort
        const out = r.usage!.output_tokens
        if (answered && typeof eff === 'string' && out > 0) change(c, (p) => ({ ...p, cal: learnOutput(p.cal, answered, eff, out) }))
        for (const n of c.s.notes) toast($, c, n)
        c.s = { ...c.s, notes: [] }
        const u = await $.session.usage().catch(() => null)
        checkCost(c, (u as any)?.cost)
        c.s = withCacheInfo(c.s, (u as any)?.promptCache)
        if (u?.rateLimits?.length) {
          c.s = recordQuota(c.s, now(), u.rateLimits)
          logReading(c, u.rateLimits)
          const weekly = u.rateLimits.find((w: any) => w.kind === 'seven_day')
          c.quotaUsed = weekly?.percentUsed ?? c.quotaUsed
          // Only a subscription has these windows; at 100% further work draws on usage credits.
          c.billing = 'subscription'
          c.limitReached = u.rateLimits.some((w: any) => (w.kind === 'seven_day' || w.kind === 'five_hour') && w.percentUsed >= 100)
        }
        // Once there is evidence, warn once if the task turns out bigger than it looked.
        const upd = fitUpdate(c.s, c.persisted.fit, env(c))
        c.s = upd.state
        if (upd.note) toast($, c, upd.note)
        c.dirty = true
        show($, c)
      })
    }
    return r
  })

  on('turn.complete', async ($, e, next) => {
    const r = await next(e)
    if (!e.agentId) await safe($, c, 'turn end', undefined, () => atRest($, c))
    return r
  })

  on('session.compact', async ($, e, next) => {
    const r = await next(e)
    if (!e.agentId) {
      c.s = onCompact(c.s)
      if (c.policy === 'context') c.policy = 'unchecked' // a policy sent as context may be summarized away
    }
    return r
  })

  // -------------------------------------------------------------------------------------------
  // Helper agents: a model and effort per job, a footer for short reports, a brief check.

  on('agent.spawn', async ($, e, next) => {
    // The person or the agent definition already set a model: respect it (it still counts as a split).
    if (e.model || c.s.mode === 'off' || c.errors >= MAX_ERRORS || e.subagentType === 'fork') {
      if (c.s.mode !== 'off' && !e.parentAgentId) await safe($, c, 'agent', undefined, () => {
        c.s = onHelperStart(c.s, e.tool_use_id, null)
      })
      return next(e)
    }
    // A model the agent has of its own stays, as one named in the call does.
    const own = await safe($, c, 'agent model', '?', () => agentModel($, c, e.subagentType, String(e.provider?.plugin ?? 'engine')))
    if (own) {
      if (!e.parentAgentId) c.s = onHelperStart(c.s, e.tool_use_id, null)
      log(c, 'agent', own === '?' ? `${e.subagentType} left as it is: its definition cannot be read here, so it may have a model of its own` : `${e.subagentType} keeps its own model (${own})`)
      return next(e)
    }
    const pick = await safe($, c, 'agent', null, async () => onAgentSpawn(c.s, e.prompt, env(c), { parentTier: c.s.baseTier }))
    // Helpers of the main conversation are judged for learning, only where ModelMancer set their model.
    const counted = (picked: boolean) => {
      if (!e.parentAgentId) c.s = onHelperStart(c.s, e.tool_use_id, picked && pick ? { job: pick.job, category: pick.category, shift: pick.shift } : null)
    }
    if (!pick) {
      counted(false)
      return next(e)
    }
    const { job } = agentCategory(e.prompt)
    const brief = checkBrief(e.prompt, job)
    if (!brief.ok) log(c, 'brief', `${job} agent brief missing: ${brief.missing.join('; ')}`)
    if (c.s.mode !== 'on') {
      counted(false)
      log(c, 'agent', `would use ${pick.line}`)
      return next(e)
    }
    const id = modelId(c, pick.tier, '')
    counted(!!id)
    if (!id) return next(e)
    log(c, 'agent', `${e.subagentType} → ${pick.line}`)
    const prompt = e.prompt.includes('ModelMancer: when you finish') ? e.prompt : e.prompt + RESULT_FOOTER
    const started = await next({ ...e, model: id, prompt } as any)
    // The model was picked for this effort: set on each of the helper's requests (helperStep). A workflow
    // script chooses its agents' effort itself, and Claude Code does not say whether it did.
    const agent = (started as any)?.agentId
    if (typeof agent === 'string' && !e.workflow) {
      if (c.helperEffort.size >= 100) c.helperEffort.delete(c.helperEffort.keys().next().value!)
      c.helperEffort.set(agent, { call: e.tool_use_id, tier: pick.tier, effort: pick.effort, own: null, asked: 0 })
    }
    return started
  })

  // -------------------------------------------------------------------------------------------
  // Tools: file edits raise care on risky paths; checks drive escalation; risky commits get a
  // second opinion first.

  on('tool.call', async ($, e: any, next) => {
    if (e.agentId || c.s.mode === 'off' || c.errors >= MAX_ERRORS) return next(e)
    const tool = e.tool as string
    if (tool === 'TodoWrite' || tool === 'TaskCreate') {
      await safe($, c, 'plan', undefined, () => {
        c.s = onPlanTool(c.s, tool, e)
      })
      return afterTool($, c, e, await next(e))
    }
    if ((tool === 'Edit' || tool === 'Write' || tool === 'MultiEdit' || tool === 'NotebookEdit') && typeof (e.file_path ?? e.notebook_path) === 'string') {
      await safe($, c, 'file', undefined, () => {
        const r = onFileChange(c.s, relativePath(e.file_path ?? e.notebook_path, c.cwd), env(c))
        c.s = r.state
        learnRework(c)
        for (const n of r.notes) toast($, c, n)
        show($, c)
      })
      return afterTool($, c, e, await next(e))
    }
    if (tool !== 'Bash' || typeof e.command !== 'string') return afterTool($, c, e, await next(e))
    const command: string = e.command
    // Second opinion before committing risky changes, once per diff.
    const mode = c.team.commitReview ?? c.opt.commitReview
    if (c.s.mode === 'on' && (mode !== 'off' || !!c.teamPolicy?.rules.some((r) => r.review)) && /\bgit\s+(commit|push)\b/.test(command)) {
      const held = await safe($, c, 'review', null, async () => {
        const staged = await $.process.run(['git', '-C', c.cwd, 'diff', '--cached', '--name-only']).catch(() => null)
        const files = staged?.exitCode === 0 ? staged.stdout.split('\n').filter(Boolean) : []
        if (!files.length) return null
        const t = c.s.task
        const pf = policyFloors(c.teamPolicy, files)
        const d = needsReview(files, mode, c.teamPaths, { cheaper: !!t && levelOf(t) < 0, advised: adviceReview(c.advice, c.repo, files), team: pf.review ? pf.matched[0] : null })
        if (!d.review) return null
        const id = diffId(`${c.s.task?.id ?? 0}|${[...d.files].sort().join('\n')}`)
        if (c.persisted.reviewed.includes(id)) return null
        change(c, (p) => ({ ...p, reviewed: [...p.reviewed, id].slice(-200) }))
        const reviewer = c.fable === 'included' && d.risk === 'critical' && available(c).includes('fable') ? 'Fable high' : 'Opus xhigh'
        log(c, 'review', `held commit: ${d.labels.join(', ')}`)
        c.s = onReviewHeld(c.s, d.reasons)
        // Said on screen too: the commit did not happen, and Claude is asked for a review first.
        toast($, c, `ModelMancer held this commit for a review first (${d.labels.join(', ')}): ${reviewer} reviews the change, then the commit can go ahead.`, true)
        return reviewRequest(d, reviewer)
      })
      if (held) return { deny: held }
    }
    const r: any = await next(e)
    await safe($, c, 'command', undefined, () => {
      const out = onCommand(c.s, command, !!r?.isError, String(r?.text ?? ''), env(c))
      c.s = out.state
      learnRework(c)
      for (const n of out.notes) toast($, c, n)
      if (out.notes.length) show($, c)
    })
    await save($, c)
    return afterTool($, c, e, r, command)
  })

  // -------------------------------------------------------------------------------------------
  // /mancer

  on('command.run', { command: 'mancer' }, async ($, e) => {
    // No word means status; words are read case-insensitively ("/mancer Week" is week).
    const words = e.args.trim().split(/\s+/).filter(Boolean)
    const sub = (words[0] ?? 'status').toLowerCase()
    const rest = words.slice(1)
    const a = applied(c.s, env(c))
    const reply = (text: string) => ({ text, isTextDisplayOnly: true as const })
    switch (sub) {
      case 'help':
      case '-h':
      case '--help':
        return reply(MANCER_HELP)
      case 'on':
      case 'off':
      case 'observe':
        return reply(await chooseMode($, c, sub as 'on' | 'observe' | 'off'))
      case 'why':
      case 'status':
        return reply(
          statusText(c.s, a?.line ?? null, [
            ...modelsLine(c, a?.tier ?? null),
            `reading tasks with a small model: ${readingOn(c) ? `on (asked ${plural(c.secondStats.asked, 'time')}, changed ${plural(c.secondStats.changed, 'pick')}${c.secondStats.failed ? `, ${c.secondStats.failed} failed` : ''})` : 'off (/mancer reading on turns it on)'}`,
            `learning: ${c.advice ? 'built in, plus advice from ModelMancer Pro' : 'built in'} · ${plural(c.persisted.lessons.length, 'lesson')} kept on this computer`,
            ...(c.addonGave.length ? [addonLine(c)] : []),
          ]),
        )
      case 'receipt': {
        // The saved receipts (every session on this computer), newest last; this session's are among them.
        const asked = rest[0] === undefined ? 3 : Number(rest[0])
        if (!Number.isInteger(asked) || asked < 1) return reply(`"${rest[0]}" is not a number of tasks. /mancer receipt 5 shows the last five (at most 20).`)
        const n = Math.min(20, asked)
        const saved = c.persisted.receipts
        const ids = new Set(saved.map((r) => `${r.startedAt}|${r.id}`))
        const all = [...saved, ...c.s.receipts.filter((r) => !ids.has(`${r.startedAt}|${r.id}`))].sort((x, y) => x.endedAt - y.endedAt)
        const list = all.slice(-n)
        if (!list.length) return reply('No finished tasks yet. A task finishes when you start the next one or the session ends.')
        return reply([...(asked > 20 ? ['Showing the last 20 (the most).'] : []), ...list.map((r) => `${localTime(r.endedAt)}${r.repo !== c.repo ? ` · ${r.repo}` : ''}\n${receiptText(r)}`)].join('\n\n'))
      }
      case 'forecast': {
        const w = weeklyForecast(c)
        const f = forecast(c.s, now(), 'five-hour', c.persisted.ledger)
        // Neither window read yet: one line says so, not two.
        return reply(!w && !f ? forecastText(null, now()) : [forecastText(w, now()), forecastText(f, now())].join('\n'))
      }
      case 'plan': {
        const v = rest.join(' ').trim()
        const shipped = (c.defaults ?? COMMUNITY_DEFAULTS)?.rates
        const measured = !!ratesOf(c.persisted.ledger, now()).weekly
        if (!v) return reply(planText(c.persisted.plan, c.persisted.plan ? (shipped?.[`${c.persisted.plan}|*`] ?? null) : null, measured))
        const plan = v === 'unset' || v === 'none' ? null : parsePlan(v)
        if (plan === null && v !== 'unset' && v !== 'none') return reply(`"${v.slice(0, 30)}" is not a plan ModelMancer knows. ${v.toLowerCase().startsWith('team') ? 'For Team, say the seat: team-standard or team-premium. ' : ''}One of: ${PLANS.join(', ')}; or unset.`)
        change(c, (p) => ({ ...p, plan }))
        c.dirty = true
        c.rates = null
        await save($, c)
        return reply(plan ? `Plan set: ${PLAN_NAMES[plan]}.\n${planText(plan, shipped?.[`${plan}|*`] ?? null, measured).split('\n').slice(1, 2).join('')}` : 'Plan cleared.')
      }
      case 'fit':
        return reply([fitText(fitCheck(c.s, c.persisted.fit, env(c)), now(), true) ?? 'Fit check: nothing to say yet.', accuracyText(c.persisted.receipts, ratesNow(c), now())].join('\n'))
      case 'learned':
        return reply(learnedText(c.persisted.learned, c.repo, c.advice))
      case 'forget': {
        const p0 = c.persisted
        const nothing = JSON.stringify(p0.learned) === JSON.stringify(emptyLearned()) && !p0.lessons.length && !p0.recent.length && !c.advice
        if (nothing) return reply("Nothing to forget: ModelMancer hasn't learned anything on this computer yet.")
        if ((rest[0] ?? '').toLowerCase() !== 'yes')
          return reply(
            [
              'This clears what ModelMancer has learned on this computer: its adjusted picks per kind of work and repository, the lessons and recent tasks it learns from, and its feature counts.',
              `${c.advice ? 'The learning advice from ModelMancer Pro is dropped too, and Pro starts over. ' : ''}Your receipts, the decision log, your settings and your sharing answer stay. It cannot be undone.`,
              'To go ahead: /mancer forget yes',
            ].join('\n'),
          )
        const at = now()
        change(c, (p) => ({ ...p, learned: emptyLearned(), lessons: [], recent: [], features: emptyFeatureCounts(), watched: emptyWatched(), forgotAt: at }))
        c.advice = null
        c.dirty = true
        await save($, c)
        return reply('ModelMancer forgot what it had learned on this computer. It starts again from its built-in picks; receipts, the log and your settings are kept.')
      }
      case 'wrong':
        return reply(
          c.lastWrongIssue
            ? `${c.lastWrongIssue}\n\nTo send it: copy the report above into an email to ${SUPPORT_EMAIL}. Nothing is sent by ModelMancer.`
            : 'No m:wrong report in this session yet. When a pick is wrong, type m:wrong and what would have been right (for example m:wrong opus was needed); ModelMancer learns from it and drafts an anonymous report here.',
        )
      case 'log':
        return reply(c.persisted.log.slice(-25).map((l) => `${localTime(l.at).slice(5)} ${l.event}: ${l.detail}${l.n && l.n > 1 ? ` (×${l.n})` : ''}`).join('\n') || 'The log is empty: ModelMancer has not decided anything yet.')
      case 'export':
        return reply(exportLearned(c.persisted.learned, VERSION))
      case 'handoff':
        // A nudge followed: it worked, so it is not counted as passed over.
        if (c.persisted.nudge.pending) {
          change(c, (p) => ({ ...p, nudge: { ...p.nudge, pending: false, ignored: 0 }, features: countNudge(p.features, 'followed') }))
          c.dirty = true
        }
        return { text: HANDOFF_PROMPT }
      case 'week': {
        const start = weekStart(now())
        const rework = c.persisted.lessons.filter((l) => l.rework && l.endedAt >= start).length
        const week = weekReport(c.persisted.receipts, c.persisted.learned, now(), { rework })
        return reply(c.addonGave.length ? `${week}\nAll your machines, with ModelMancer Pro: /pro week.` : week)
      }
      case 'reading': {
        const v = rest[0]?.toLowerCase()
        if (v !== undefined && v !== 'on' && v !== 'off') return reply(notOneOf(rest[0]!, 'a reading setting', ['on', 'off'], 'Use /mancer reading on or off.'))
        if (v) return reply(await chooseReading($, c, v === 'on'))
        return reply(`Reading tasks with a small model: ${readingOn(c) ? 'on' : 'off'}. It gets your message (up to 1,500 characters, without code blocks, quotes and marked pastes), through your own Claude connection, once per new task. ${READING_COMMAND}`)
      }
      case 'stretch': {
        const v = rest[0]?.toLowerCase()
        if (v !== undefined && v !== 'on' && v !== 'off' && v !== 'auto') return reply(notOneOf(rest[0]!, 'a stretch setting', ['on', 'off', 'auto'], 'Use /mancer stretch on, off or auto.'))
        if (v === 'on' || v === 'off' || v === 'auto') {
          c.stretchOverride = v
          return reply(`Stretch mode for this session: ${v}.${v === 'auto' ? ' It turns on near a limit that would run out before it resets.' : ''} New sessions follow the plugin setting.`)
        }
        const why = stretchWanted(c.s, env(c))
        return reply(`Stretch mode: ${c.stretchOverride ?? c.opt.stretch}${why ? ` · active now (${why})` : ' · not active now'}. For this session: /mancer stretch on|off|auto.\n${forecastText(weeklyForecast(c), now())}`)
      }
      case 'verdict': {
        // Local only: the command's recorded outcomes are read here because the person asked.
        c.recorded ??= await readRecorded($)
        const outcomes = sharedOutcomes(c.persisted.receipts, c.recorded)
        const ids = rest[0] ? [rest[0].slice(0, 60)] : c.persisted.models.fresh.map((k) => k.slice(k.indexOf('/') + 1))
        if (!ids.length) return reply('No new models since ModelMancer last checked. /mancer verdict <model id> judges any model it knows against what runs each kind of work now, from your own results.')
        // Your own results only: the full day-one verdict (benchmarks, pooled data) is ModelMancer Pro's.
        const out: string[] = []
        for (const id of ids.slice(0, 5)) {
          const provider = providerOfModel(id)
          const v = provider ? modelVerdict({ model: id, current: currentPicks(outcomes, provider, id), local: outcomes, tool: provider === 'anthropic' ? 'claude-code' : null, codebase: c.codebase }) : null
          out.push(v ? verdictText(v) : notOneOf(id, "a model in ModelMancer's tables", tableModels().map((k) => k.slice(k.indexOf('/') + 1)), 'Model ids are written as the provider writes them, such as claude-opus-5-5.'))
        }
        return reply(out.join('\n\n'))
      }
      case 'share': {
        const cm = c.persisted.community
        const what = (rest[0] ?? 'status').toLowerCase()
        if (!['status', 'on', 'off', 'yes', 'no', 'preview', 'reset'].includes(what)) return reply(notOneOf(rest[0]!, 'a /mancer share option', ['on', 'off', 'preview', 'reset'], 'Use /mancer share on, off, preview or reset; /mancer share alone shows where it stands.'))
        if (what === 'preview') {
          c.recorded ??= await readRecorded($)
          c.tools = await readToolData($, (await readShared($))?.shared ?? null)
          const body = contribution(c)
          c.tools = null
          return reply(previewText(body))
        }
        if (what === 'on' || what === 'off' || what === 'yes' || what === 'no') {
          const yes = what === 'on' || what === 'yes'
          await answerShare($, c, yes)
          if (c.opt.community !== 'ask') return reply(`Saved. The plugin setting "community" in /config is "${c.opt.community}", though, and it decides: ${c.opt.community === 'off' ? 'nothing is sent' : 'weekly counts are shared'}.`)
          return reply(yes ? SHARE_THANKS : SHARE_NO)
        }
        if (what === 'reset') {
          const fresh = freshCommunity()
          change(c, (p) => ({ ...p, community: { ...fresh, consent: p.community.consent, asked: true, version: p.community.version, askedVersion: p.community.askedVersion, historySent: p.community.historySent } }))
          await save($, c)
          // The command line uses the new id too: one install per machine.
          const f = await readShared($).catch(() => null)
          if (f?.exists) await writeShared($, f.dir, { ...f.shared, install: fresh.install })
          return reply('New random install id: earlier contributions can no longer be linked to this install.')
        }
        // In plain words: on or off, and why; the full wording when there is a question to answer.
        const since = cm.answeredAt ? ` since ${localDate(cm.answeredAt)}` : ''
        const state =
          c.opt.community === 'off'
            ? 'off (the "community" setting in /config is off)'
            : sharing(c)
              ? `on${since}${c.opt.community === 'share' ? ' (the "community" setting in /config is share)' : ''}`
              : wantsToShare(c)
                ? 'off: the wording has changed since your yes, so nothing is sent until you agree to it'
                : cm.consent === 'no'
                  ? `off (you said no${since})`
                  : "off (you haven't answered yet)"
        const open = c.opt.community !== 'off' && !sharing(c)
        return reply(
          [
            `Community sharing: ${state}.`,
            ...(open ? ['', CONSENT_TEXT, '', 'Yes: /mancer share on · No: /mancer share off · See exactly what would be sent: /mancer share preview', ''] : []),
            `Last shared: ${cm.lastUpload ? localDate(cm.lastUpload) : 'never'}${COMMUNITY_URL ? '' : ' (the community service is not live yet, so nothing is sent)'}`,
            `Your install id: ${cm.install}. To have your raw contributions deleted, email this id to ${SUPPORT_EMAIL}. /mancer share reset gives this computer a new id.`,
            `Starting picks from shared counts in this release: ${COMMUNITY_DEFAULTS ? `yes, from ${COMMUNITY_DEFAULTS.installs} installs` : 'not yet'}.`,
            ...(sharing(c) ? ['Your past weeks can be shared once too: /mancer replay share preview shows exactly what, /mancer replay share send sends it.'] : []),
          ].join('\n'),
        )
      }
      case 'replay': {
        // Only when the person asks; local only. An error here is reported, never counted against the session.
        try {
          if (rest[0] === 'share') {
            const what = rest[1]
            if (what !== 'preview' && what !== 'send') return reply('Usage: /mancer replay share preview|send [all] [days] [--again]. preview shows exactly what would be sent as a one-time summary of your past weeks (at most 12, counts only); send sends exactly that, only after a yes to community sharing. Nothing is ever sent without both.')
            return reply(await replayShare($, c, what, rest.slice(2)))
          }
          return reply(await replay($, c, rest))
        } catch (err) {
          log(c, 'error', `replay: ${String((err as Error)?.message ?? err).slice(0, 200)}`)
          return reply('ModelMancer replay could not finish; nothing was changed or sent. /mancer log shows why.')
        }
      }
      case 'version': {
        const held = await readStore($, VERSION_CHECK_KEY).catch(() => null)
        const why = await versionCheckOff($, c)
        return reply(versionText(VERSION, storedCheckMemory(held?.value), !why, why, c.updatePath))
      }
      default:
        return reply(notOneOf(words[0]!, 'a /mancer command', MANCER_COMMANDS, '/mancer help lists them all.'))
    }
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const t = await safe($, c, 'band', null, async () => bandWanted(c))
    const props = (e as any).props ?? {}
    const narrow = typeof props.bodyColumns === 'number' && props.bodyColumns < 90
    // Never while Claude is still working, over a survey, or in a band the person collapsed: a row
    // not seen is not counted as passed over. A reason being asked for stays until answered.
    const answering = c.band?.task === t?.id && !!c.band?.asking
    if (props.hasSurvey || props.isCollapsed) return next(e)
    if (!t || (props.isWorking && !answering)) {
      // No rating to ask: in watching mode the turn-on question first, then the sharing question at a
      // good moment, while the person is not mid-work.
      if (!props.isWorking && c.turnOnRow.armed && !c.turnOnRow.done) return turnOnRow($, c, e, narrow)
      if (!props.isWorking && readRowDue(c)) return readRow($, c, e, narrow)
      const due = !props.isWorking && c.shareRow.moment && !c.shareRow.done ? await safe($, c, 'share', null, async () => shareDue(c)) : null
      if (!due) return next(e)
      return shareRow($, c, e, due, narrow)
    }
    const { Box, Button, Text } = $.ui.resolve(e)
    if (c.band?.task !== t.id) c.band = { task: t.id, asking: null, done: false }
    const asking = c.band.asking
    if (asking) {
      // Why: fixed reasons, one press; "skip" keeps the verdict without one. Short words on a narrow screen.
      return (h as any)(Box, null,
        h(Text, { dimColor: true }, `ModelMancer · why ${asking === 'up' ? '👍' : '👎'}? `),
        ...REASONS_FOR[asking].map((r) => h(Button, { key: r, label: narrow ? REASON_SHORT[r] : REASON_LABEL[r], onPress: () => bandPress(c, t.id, asking, r, $) })),
        h(Button, { key: 'skip', label: 'skip', onPress: () => {
          c.band = { task: t.id, asking: null, done: true }
          toast($, c, feedbackThanks(asking, null))
          $.ui.invalidate("ui.render")
        } }),
      )
    }
    return (h as any)(Box, null,
      h(Text, { dimColor: true }, narrow ? 'ModelMancer · this task: ' : 'ModelMancer · how did this task go? '),
      h(Button, { key: 'up', label: '👍 good', onPress: () => bandPress(c, t.id, 'up', null, $) }),
      h(Button, { key: 'down', label: '👎 bad', onPress: () => bandPress(c, t.id, 'down', null, $) }),
    )
  })

  on('session.end', async ($, e, next) => {
    // /clear and a real end both close the open task, so its receipt is kept; a restart of the
    // interface ('other') keeps the session going.
    if (e.reason !== 'other') {
      await safe($, c, 'clear', undefined, async () => {
        const out = onClear(c.s, env(c))
        c.s = out.state
        if (c.policy === 'context') c.policy = 'unchecked'
        if (out.finished) recordFinished(c, out.finished)
      })
    }
    const r = await next(e)
    await save($, c).catch(() => {})
    return r
  })
}
