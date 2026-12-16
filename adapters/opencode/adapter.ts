// ModelMancer inside OpenCode (V2 plugin API, checked against OpenCode v2.5.1 source, 2026-12-13).
// The logic, without file I/O, so tests drive it with a fake OpenCode context; the entry
// (modelmancer.ts) connects it to OpenCode and to the files in ~/.modelmancer.
//
// What it uses, all from @opencode/plugin v2.5.1 (packages/plugin/src/promise/*.ts):
//   ctx.session.hook('prompt')                     once per user message: the person's words (prompt.text), or a
//                                                  helper's brief in a subagent's session. Its `prompt.text` is
//                                                  read back into the stored message (core/src/session/prompt.ts
//                                                  prepare): a helper's brief gets the plugin's report footer there.
//   ctx.session.hook('experimental.model.resolve') before every model request: may set another model of the
//                                                  SAME provider and its variant (the effort). Only `primary`
//                                                  requests are changed; titles and compaction keep theirs.
//   ctx.model.list()                               the catalog: which models and variants this setup has
//   ctx.session.get({ sessionID })                 parentID marks a subagent's (helper's) session
//   ctx.agent.list()                               an agent's `model`: one of its own, which its helpers keep
//   ctx.tool.hook('execute.before')                before each tool (core/src/tool.ts): a thrown error fails that
//                                                  call alone, before it runs, with the error's message (plugin/
//                                                  src/promise/adapter.ts toolError): a risky commit is held there
//                                                  for one review. The shell tool is `shell`, its input `command`
//                                                  and `workdir` (core/src/tool/plugin/shell.ts); helpers start
//                                                  through `subagent` (tool/plugin/subagent.ts).
//   ctx.tool.hook('execute.after')                 after each tool: commits and test runs (outcome signals), changed
//                                                  files, read-only streaks. Its `result.content` (text parts) is read
//                                                  back for the model (core/src/tool.ts, tool/runtime.ts
//                                                  normalizeContent): the plugin's mid-task text goes there.
//   ctx.session.hook('context')                    before every agent-loop ('primary') request, with the request's
//                                                  mutable `system: Array<{ type: 'text', text, metadata? }>`
//                                                  (core/src/session/model-request.ts, ai/src/schema/messages.ts):
//                                                  the delegation policy goes there, in on mode, for the main
//                                                  session only. Compaction, title and generate requests run their
//                                                  own hooks, so the policy stays out of them; being part of every
//                                                  request, it is still there after a compaction. Its `messages` are
//                                                  read back too (`{ id?, role, content: [{ type: 'text', text }, …] }`,
//                                                  ai/src/schema/messages.ts): a task's starting text for the model is
//                                                  added to the person's message that started it, on every request of
//                                                  the task, so the provider's prompt cache keeps working. It runs
//                                                  after experimental.model.resolve (context.ts load, then prepare).
//   ctx.event.subscribe(…)                         token usage per step; the person choosing a model themselves
//
// It changes a request only when the model and the variant exist in the catalog: a model or variant that
// does not exist would fail the request (model-resolver.ts). Anything that goes wrong leaves the request
// as OpenCode built it.

import { answeredModel, contextFor, type Conversation, costAt, currentPick, finishedRecords, holdCommit, learnRework, onPlanList, onReviewReport, opinionAsk, type OpinionAsk, takeRework, workRef, type WorkRef, learnFinished, learningOf, learnRanges, lessonFor, noteAsked, type PlanEstimate, planEstimate, noticeModels, observeNote, weekNoteFor, reviewerFor, reviewText, type SeenModels, watchFinished, type WatchMemory, notesFor, onFileChanged, onMainTool, finishOpen, type Finished, helperPick, nearestEffort, newConversation, onCommand, onHelper, onManualModel, onUsage, onUserText, type OutcomeRecord, pickLine, type Settings, type TurnPick, type AdapterReceipt } from '../engine'
import { EFFORTS, type Effort, type Tier, TIERS } from '../../core/models'
import { PROVIDER_IDS, PROVIDER_TABLES, type ProviderId, type ProviderOutcomes } from '../../core/providers'
import type { RepoFacts } from '../../cli/route'
import type { TeamPolicy } from '../../core/policy'
import type { AddonLearning } from '../addon'
import type { Plan } from '../../core/plan'
import type { Lesson } from '../../core/advice'
import type { NudgeMemory } from '../../core/session'
import type { Opinion } from '../../core/second'
import { type Learned, learnVocabFrom } from '../../core/learn'
import type { RangeCals } from '../../core/estimate'
import { COST_MIN_USD, type CostCheck, costScaleOf, recordCostCheck } from '../../core/ledger'
import { checkBrief, delegationPolicyFor, RESULT_FOOTER } from '../../core/delegation'
import { agentCategory } from '../../core/classify'
import { checkReport, reportNote } from '../../core/handback'
import { toolCheckOff } from '../versioncheck'
import { settingsNote, welcomeNote } from '../../core/words'
import { nothingShown, showNote } from '../../core/notices'

/** How OpenCode switches ModelMancer on, and where it says why it picked: for its notes. */
export const OPENCODE_TURN_ON = 'Running modelmancer on (or "mode": "on" in the plugin\'s options)'
export const OPENCODE_STATUS = 'modelmancer receipt'

/** The delegation policy as OpenCode's model reads it, and the mark that finds our copy in a request. */
export const OPENCODE_POLICY = delegationPolicyFor('opencode')
const POLICY_MARK = 'modelmancer:delegation'
/** Tools that only read (files, searches, listings, the web), by OpenCode's names (not verified). */
const READ_ONLY = /^(read|grep|glob|list|ls|webfetch|websearch|codesearch)$/i

/** The parts of OpenCode's plugin context this adapter uses (structural, so a fake can stand in). */
export interface OpenCodeContext {
  readonly options?: Record<string, unknown>
  readonly session: {
    hook(name: string, cb: (ev: any) => unknown, options?: { providerID?: string }): Promise<{ dispose(): Promise<void> }>
    get(input: { sessionID: string }): Promise<any>
  }
  readonly model: { list(input?: unknown): Promise<{ data: readonly any[] }> }
  /** The agents of this setup; `model` is set where an agent has one of its own. */
  readonly agent?: { list(input?: unknown): Promise<any> }
  readonly tool: { hook(name: string, cb: (ev: any) => unknown): Promise<{ dispose(): Promise<void> }> }
  readonly event: { subscribe(options?: { types?: string[]; signal?: AbortSignal }): AsyncIterable<any> }
}

export interface IO {
  repo: RepoFacts
  readOutcomes(): ProviderOutcomes | null
  writeRecord(r: OutcomeRecord): void
  writeReceipt(r: AdapterReceipt): void
  log(line: string): void
  now(): number
  env: Record<string, string | undefined>
  /** Team rules an add-on handed over (adapters/addon.ts), in memory; absent or null: none. */
  policy?: () => TeamPolicy | null
  /** What the add-on handed over besides team rules: peers' learning, a learner's advice, community defaults. */
  learning?: () => AddonLearning
  /** The Claude plan the person stated (`modelmancer plan`), for the limit estimate. */
  plan?: () => Plan | null
  /** Claude picks' learned start shifts (adapters/store.ts learned.json); absent: Claude picks do not learn. */
  readLearned?(): Learned | null
  /** Applies a finished task to the learned start shifts, read fresh (engine.ts learnFinished). */
  updateLearned?(f: (l: Learned) => Learned | null): void
  /** This tool's cost range calibration for a provider (adapters/store.ts ranges.json); absent: the ranges do not learn. */
  readRanges?(provider: ProviderId): RangeCals | null
  /** Applies a finished task to that calibration, read fresh (engine.ts learnRanges). */
  updateRanges?(provider: ProviderId, f: (r: RangeCals) => RangeCals | null): void
  /** Our cost against OpenCode's own per session, for a provider (cost-checks.json), and storing one session's comparison. */
  costChecks?(provider: ProviderId): CostCheck[]
  updateCostChecks?(provider: ProviderId, f: (l: CostCheck[]) => CostCheck[] | null): void
  /** A finished Claude task's lesson for an outside learner (lessons.jsonl, store.ts writeLesson). */
  writeLesson?(l: Lesson): void
  /**
   * The sharing question (adapters/share.ts shareQuestion) when it is time, or null; `shown()` once it
   * was put on screen. The adapter hands it to `notify` with `ask`, and whoever shows it marks it asked.
   */
  shareQuestion?(): { text: string; shown(): void } | null
  /**
   * Keeps a note for the person's screen (adapters/store.ts addNote): OpenCode's server side cannot show
   * one, so its TUI part shows it as a toast (adapters/opencode/tui.ts), else the command line does once,
   * under modelmancer week and receipt. `ask`: the sharing question. Absent: notes go to the log only.
   */
  notify?(line: string, ask?: boolean): void
  /** Whether this tool showed its welcome note already, and remembering that it did. */
  welcomed?(): boolean
  markWelcomed?(): void
  /** The second opinion's call (adapters/opinion.ts askOpinion, with the provider's key from the environment): its answer, or null when it could not be asked (no key). */
  opinion?(provider: ProviderId, ask: OpinionAsk): Promise<{ opinion: Opinion | null } | null>
  /** Tasks finished lately in this repository, with their files (recent.json), and keeping or dropping one. */
  recent?(repo: string): WorkRef[]
  addRecent?(ref: WorkRef): void
  dropRecent?(ref: WorkRef): void
  /** The fresh-session advice's memory across OpenCode's sessions (nudges.json). */
  freshNudge?(): NudgeMemory | null
  keepFreshNudge?(m: NudgeMemory): void
  /** The staged files' paths in this folder's repository (git diff --cached --name-only); null when unknown. */
  stagedFiles?(dir: string): string[] | null
  /** What the command-line tools last saw in the model tables (models.json), and keeping what they hold now. */
  seenModels?(): SeenModels | null
  keepSeenModels?(m: SeenModels): void
  /** This tool's receipts since a time, and the week its weekly note was given (weeks.json). */
  receipts?(from: number): AdapterReceipt[]
  notedWeek?(): string | null
  noteWeek?(week: string): void
  /** This tool's watched tasks and observe-mode nudge (observe.json): read, and a change applied to it read fresh. */
  watch?(): WatchMemory
  updateWatch?(f: (m: WatchMemory) => WatchMemory | null): void
}

/** OpenCode provider ids that are one of ModelMancer's providers (models.dev ids). Others are left alone. */
export function providerOf(providerID: string): ProviderId | null {
  return (PROVIDER_IDS as readonly string[]).includes(providerID) ? (providerID as ProviderId) : null
}

export interface Config {
  mode: 'on' | 'observe' | 'off'
  /** The person set the mode (option or MODELMANCER_MODE): observing by their choice gets no nudge, as in Claude Code. */
  modeSet: boolean
  floor: Tier
  effort: Effort | null
  /**
   * The delegation policy in the main session's system prompt, split suggestions and helper nudges
   * (on mode only); off with "delegation": false.
   */
  delegation: boolean
  /** Risk reminders for the model (on mode only); off with "reminders": false. */
  reminders: boolean
  /** Review before a risky commit, as in Claude Code: risky (default), always or off. */
  commitReview: 'risky' | 'always' | 'off'
  /** Stretch mode, as in Claude Code: on starts routine work one step cheaper; auto (default) needs limit readings OpenCode does not give. */
  stretch: 'auto' | 'on' | 'off'
  /** Trials of a cheaper start for Claude picks, as in Claude Code; off with "trials": false. */
  trials: boolean
  /** The second opinion (core/second.ts): off unless turned on; it sends each new task's words to the provider's small model. */
  secondOpinion: boolean
}

const pickOne = <T extends string>(v: unknown, allowed: readonly T[]): T | null => (typeof v === 'string' && (allowed as readonly string[]).includes(v) ? (v as T) : null)

/** Settings from the plugin's options in opencode.json, then MODELMANCER_* variables. Observe by default. */
export function configFrom(options: Record<string, unknown> | undefined, env: Record<string, string | undefined>): Config {
  const o = options ?? {}
  return {
    mode: pickOne(o.mode, ['on', 'observe', 'off'] as const) ?? pickOne(env.MODELMANCER_MODE, ['on', 'observe', 'off'] as const) ?? 'observe',
    modeSet: (pickOne(o.mode, ['on', 'observe', 'off'] as const) ?? pickOne(env.MODELMANCER_MODE, ['on', 'observe', 'off'] as const)) !== null,
    floor: pickOne(o.floor, TIERS) ?? pickOne(env.MODELMANCER_FLOOR, TIERS) ?? 'haiku',
    effort: pickOne(o.effort, EFFORTS) ?? pickOne(env.MODELMANCER_EFFORT, EFFORTS) ?? null,
    delegation: typeof o.delegation === 'boolean' ? o.delegation : env.MODELMANCER_DELEGATION !== 'off',
    reminders: typeof o.reminders === 'boolean' ? o.reminders : env.MODELMANCER_REMINDERS !== 'off',
    commitReview: pickOne(o.commitReview, ['risky', 'always', 'off'] as const) ?? pickOne(env.MODELMANCER_COMMIT_REVIEW, ['risky', 'always', 'off'] as const) ?? 'risky',
    stretch: pickOne(o.stretch, ['auto', 'on', 'off'] as const) ?? pickOne(env.MODELMANCER_STRETCH, ['auto', 'on', 'off'] as const) ?? 'auto',
    trials: typeof o.trials === 'boolean' ? o.trials : env.MODELMANCER_TRIALS !== 'off',
    // Off by default, as in Claude Code: it sends the person's words of an unclear request to one more call.
    secondOpinion: typeof o.secondOpinion === 'boolean' ? o.secondOpinion : env.MODELMANCER_SECOND_OPINION === 'on',
  }
}

/** A line on options or MODELMANCER_* variables whose value is none they take, or null. */
export const configNote = (options: Record<string, unknown> | undefined, env: Record<string, string | undefined>): string | null => {
  const o = options ?? {}
  return settingsNote([
    { name: 'mode', value: o.mode ?? env.MODELMANCER_MODE, takes: ['on', 'observe', 'off'], used: configFrom(options, env).mode },
    { name: 'floor', value: o.floor ?? env.MODELMANCER_FLOOR, takes: TIERS, used: configFrom(options, env).floor },
    { name: 'effort', value: o.effort ?? env.MODELMANCER_EFFORT, takes: EFFORTS, used: 'no minimum' },
    { name: 'commitReview', value: o.commitReview ?? env.MODELMANCER_COMMIT_REVIEW, takes: ['risky', 'always', 'off'], used: configFrom(options, env).commitReview },
    { name: 'stretch', value: o.stretch ?? env.MODELMANCER_STRETCH, takes: ['auto', 'on', 'off'], used: configFrom(options, env).stretch },
  ])
}

interface Catalog {
  at: number
  /** providerID -> model id -> variant ids */
  models: Map<string, Map<string, string[]>>
}

export interface Adapter {
  /** Registers the hooks and the event loop; returns the cleanup OpenCode calls on shutdown. */
  setup(): Promise<() => Promise<void>>
  /** For tests and the entry: the state of a session. */
  conversation(sessionID: string): Conversation | undefined
}

/** The effort's variant for a model: the same name, or the nearest effort name the model has. Null: leave the default. */
export function variantFor(variants: readonly string[], effort: Effort): string | null {
  if (variants.includes(effort)) return effort
  const efforts = EFFORTS.filter((e) => variants.includes(e))
  if (!efforts.length) return null
  return nearestEffort(efforts, effort)
}

export function createAdapter(ctx: OpenCodeContext, io: IO): Adapter {
  const cfg = configFrom(ctx.options, io.env)
  const root = (ctx as any).location?.directory ?? ''
  const convs = new Map<string, Conversation>()
  // A note for the person: always in the log, and on screen (io.notify) within the limits every tool has
  // (core/notices.ts), as Claude Code shows its toasts.
  let shown = nothingShown()
  const say = (line: string, ask = false) => {
    io.log(line)
    if (!io.notify) return
    const next = showNote(shown, line, io.now(), { asked: ask })
    if (!next) return
    try {
      io.notify(line, ask)
      shown = next
    } catch {
      // in the log at least
    }
  }
  /** Why nothing, or not all of the pick, was applied: said once per cause, in the log and on screen. */
  const told = new Set<string>()
  const once = (line: string) => {
    if (told.has(line)) return
    told.add(line)
    say(line)
  }
  /** The person's newest words per session, held in memory only until the next model request reads them. */
  const pending = new Map<string, string>()
  /** Subagent sessions: their parent, and the helper pick made from their brief. */
  const parents = new Map<string, string | null>()
  const helpers = new Map<string, TurnPick | null>()
  /** Helper sessions whose brief was checked (and given the report footer). */
  const briefed = new Set<string>()
  /** The person chose a model themselves during this task: respected until the next task. */
  const manualTask = new Map<string, number>()
  /** Which model served a step, by assistant message id (for pricing its tokens). */
  const served = new Map<string, string>()
  // Our cost and OpenCode's own (each step's cost) per session, compared every 10 steps once ours reaches $1,
  // as the plugin compares its own with Claude Code's /cost (core/ledger.ts); the scale per provider is read once.
  const costRuns = new Map<string, { key: string; ours: number; theirs: number; steps: number }>()
  const scales = new Map<ProviderId, number>()
  let costSeq = 0
  const scaleFor = (p: ProviderId): number => {
    let k = scales.get(p)
    if (k === undefined) {
      try {
        k = costScaleOf(io.costChecks?.(p) ?? [])
      } catch {
        k = 1
      }
      scales.set(p, k)
    }
    return k
  }
  /**
   * A task's starting text for the model (risk reminders, split suggestion), in memory only, and the
   * person's message it goes beside (found on the task's first request; by id when it has one).
   */
  const starts = new Map<string, { task: number; text: string; at: { id: string | null; index: number } | null }>()
  let catalog: Catalog | null = null
  let outcomes: ProviderOutcomes | null = null
  let learned: Learned | null = null
  let outcomesAt = -Infinity
  const ranges = new Map<ProviderId, RangeCals | null>()

  // Tasks finished lately (rework) and the fresh-session advice's memory: read with the outcomes, at most once a minute.
  let recent: WorkRef[] | null = null
  let freshMemory: NudgeMemory | null = null
  const settings = (provider: ProviderId): Settings => {
    if (io.now() - outcomesAt > 60_000) {
      try {
        outcomes = io.readOutcomes()
      } catch {
        outcomes = null
      }
      try {
        learned = io.readLearned?.() ?? null
      } catch {
        learned = null
      }
      ranges.clear()
      try {
        recent = io.recent?.(io.repo.name) ?? null
      } catch {
        recent = null
      }
      try {
        freshMemory = io.freshNudge?.() ?? null
      } catch {
        freshMemory = null
      }
      outcomesAt = io.now()
    }
    const offered = catalog?.models.get(provider)
    const only = offered ? PROVIDER_TABLES[provider].models.map((m) => m.id).filter((id) => offered.has(id)) : []
    if (!ranges.has(provider)) {
      try {
        ranges.set(provider, io.readRanges?.(provider) ?? null)
      } catch {
        ranges.set(provider, null)
      }
    }
    return { recent, freshMemory, tool: 'opencode', provider, mode: cfg.mode === 'on' ? 'on' : 'observe', floor: cfg.floor, effort: cfg.effort, fable: 'credits', repo: io.repo, outcomes, only, policy: io.policy?.() ?? null, learned, ranges: ranges.get(provider) ?? null, ...learningOf(io.learning), limits: provider === 'anthropic' ? limitsNow() : null, reminders: cfg.reminders, delegation: cfg.delegation, commitReview: cfg.commitReview, stretch: cfg.stretch, trials: cfg.trials ? 'on' : 'off', secondOpinion: cfg.secondOpinion }
  }

  // The weekly limit estimated from the stated plan and the last 7 days of receipts (engine planEstimate), read at most every 5 minutes.
  let limits: { at: number; value: PlanEstimate | null } | null = null
  function limitsNow(): PlanEstimate | null {
    const now = io.now()
    if (limits && now - limits.at < 5 * 60_000) return limits.value
    let value: PlanEstimate | null = null
    try {
      const plan = io.plan?.() ?? null
      value = plan ? planEstimate(io.receipts?.(now - 7 * 86400_000) ?? [], plan, learningOf(io.learning).defaults ?? null, now) : null
    } catch {
      value = null
    }
    limits = { at: now, value }
    return value
  }

  async function refreshCatalog(): Promise<void> {
    if (catalog && io.now() - catalog.at < 60_000) return
    try {
      const { data } = await ctx.model.list()
      const models = new Map<string, Map<string, string[]>>()
      for (const m of data ?? []) {
        if (!m || typeof m.id !== 'string' || typeof m.providerID !== 'string' || m.enabled === false) continue
        const variants = Array.isArray(m.variants) ? m.variants.map((v: any) => (typeof v === 'string' ? v : v?.id)).filter((v: unknown): v is string => typeof v === 'string') : []
        if (!models.has(m.providerID)) models.set(m.providerID, new Map())
        models.get(m.providerID)!.set(m.id, variants)
      }
      catalog = { at: io.now(), models }
    } catch {
      // Keep the last catalog; with none, nothing is changed.
    }
  }

  async function parentOf(sessionID: string): Promise<string | null> {
    if (parents.has(sessionID)) return parents.get(sessionID)!
    let parent: string | null = null
    try {
      const info = await ctx.session.get({ sessionID })
      const s = info?.data ?? info
      parent = typeof s?.parentID === 'string' ? s.parentID : null
    } catch {
      parent = null
    }
    parents.set(sessionID, parent)
    return parent
  }

  /**
   * Whether a helper runs on a model of its own: its agent's, or one named in the call. OpenCode takes
   * the call's model, then the agent's, then the parent session's (core/src/tool/plugin/subagent.ts).
   */
  async function hasOwnModel(agent: unknown, parentID: string, asked: string): Promise<boolean> {
    try {
      const r = await ctx.agent?.list()
      const list = r?.data ?? r
      if (Array.isArray(list) && list.find((a: any) => a?.id === agent)?.model) return true
    } catch {
      return true // not known: left as it is
    }
    const p = await ctx.session.get({ sessionID: parentID }).catch(() => null)
    const of = (p?.data ?? p)?.model
    return typeof of?.id === 'string' && typeof of?.providerID === 'string' && `${of.providerID}/${of.id}` !== asked
  }

  const finish = (f: Finished | null, provider: ProviderId) => {
    if (!f) return
    try {
      const st = settings(provider)
      const { receipt, record } = finishedRecords(f, st, io.now())
      if (receipt) io.writeReceipt(cfg.mode === 'observe' ? ({ ...receipt, observe: true } as AdapterReceipt) : receipt)
      // Observe: OpenCode's own model ran, not the pick, so there is nothing to teach about the pick.
      if (record && cfg.mode === 'on') io.writeRecord(record)
      // Observe: the pick against the model OpenCode asked for, counted for the nudge as in Claude Code.
      if (cfg.mode === 'observe' && io.updateWatch) io.updateWatch((m) => {
        const watched = watchFinished(m.watched, f, st)
        return watched === m.watched ? null : { ...m, watched }
      })
      // A Claude pick: its start learns as in Claude Code (the next settings() reads it within a minute).
      if (cfg.mode === 'on' && io.updateLearned) {
        io.updateLearned((l) => learnFinished(f, receipt, st, l, io.now()))
        outcomesAt = -Infinity
      }
      // The cost ranges learn how the estimate compared with what the task used, as Claude Code's do.
      // Observe: OpenCode's own model ran, not the one the estimate was for.
      if (cfg.mode === 'on' && io.updateRanges) {
        io.updateRanges(provider, (r) => learnRanges(receipt, r))
        outcomesAt = -Infinity
      }
      // A Claude task's lesson, for ModelMancer Pro's learner (its add-on reads lessons.jsonl), as the
      // plugin hands its lessons to Pro in Claude Code. Observe: OpenCode's own model ran.
      const lesson = cfg.mode === 'on' && io.writeLesson ? lessonFor(f, receipt, st) : null
      if (lesson) io.writeLesson!(lesson)
      // Its files, to notice when they need fixing again (rework), as Claude Code keeps its recent tasks.
      const ref = cfg.mode === 'on' ? workRef(f, st, io.now()) : null
      if (ref && io.addRecent) {
        io.addRecent(ref)
        outcomesAt = -Infinity
      }
    } catch {
      io.log('ModelMancer: could not write a receipt')
    }
  }

  /** The conversation for a session on a provider; a provider change ends the open task. */
  const convFor = (sessionID: string, provider: ProviderId): Conversation => {
    const c = convs.get(sessionID)
    if (c && c.provider === provider) return c
    if (c) {
      const r = finishOpen(c)
      finish(r.finished, c.provider)
    }
    const fresh = newConversation(provider)
    convs.set(sessionID, fresh)
    return fresh
  }

  /** Where usage and signals of a session count: a helper's go to its parent's task. */
  const owner = (sessionID: string): string => {
    const p = parents.get(sessionID)
    return p ? owner(p) : sessionID
  }

  async function onPrompt(ev: any): Promise<void> {
    const sessionID = String(ev?.sessionID ?? '')
    const text = ev?.prompt?.text
    if (!sessionID || typeof text !== 'string' || !text.trim()) return
    pending.set(sessionID, text.slice(0, 64 * 1024))
    // A helper's brief, in a conversation ModelMancer routes, once per helper: as Claude Code does when an
    // agent starts, the brief check (a note in the log) and, in on mode, the footer asking for a short report.
    if (cfg.mode === 'off' || briefed.has(sessionID) || !(await parentOf(sessionID)) || !convs.has(owner(sessionID))) return
    briefed.add(sessionID)
    const { job } = agentCategory(text)
    const brief = checkBrief(text, job)
    if (!brief.ok) io.log(`ModelMancer: ${job} agent brief missing: ${brief.missing.join('; ')}`)
    if (cfg.mode === 'on' && !text.includes('ModelMancer: when you finish')) ev.prompt.text = text + RESULT_FOOTER
  }

  async function onResolve(ev: any): Promise<void> {
    if (cfg.mode === 'off' || ev?.kind !== 'primary') return
    const sessionID = String(ev.sessionID ?? '')
    const ref = ev.model
    const provider = ref && typeof ref.providerID === 'string' ? providerOf(ref.providerID) : null
    if (!sessionID || !provider) return
    // A model ModelMancer has no data on stays, as in Claude Code and the proxy.
    if (typeof ref.id === 'string' && !answeredModel(provider, ref.id)) {
      pending.delete(sessionID)
      once(`ModelMancer: not changing ${ref.id.slice(0, 60)}: ModelMancer doesn't know this model.`)
      return
    }
    await refreshCatalog()
    const usable = catalog?.models.get(ref.providerID)
    if (!usable) once(`ModelMancer: OpenCode's list of ${ref.providerID} models could not be read, so your own model runs.`)
    else if (!PROVIDER_TABLES[provider].models.some((m) => usable.has(m.id))) once(`ModelMancer: none of the models it picks from is switched on for ${ref.providerID} in OpenCode, so your own model runs.`)
    const st = settings(provider)
    const text = pending.get(sessionID) ?? null
    pending.delete(sessionID)
    let pick: TurnPick | null
    const parent = await parentOf(sessionID)
    if (parent) {
      // A helper (subagent): one pick from its brief, for its whole run.
      if (!helpers.has(sessionID)) {
        // Asked before the parent's conversation is read: helpers start together, and each adds to it.
        const own = await hasOwnModel(ev.agent, parent, `${ref.providerID}/${ref.id}`)
        if (own) io.log(`ModelMancer: the ${String(ev.agent)} helper keeps its own model (${ref.id})`)
        const parentConv = convs.get(owner(sessionID))
        // A helper started while a commit is held is its reviewer, on the plugin's reviewer model (once).
        const reviewing = parentConv?.task?.reviewHeld
        const p = own ? null : reviewing ? reviewerFor(st, reviewing) : text ? helperPick(text, parentConv?.pick?.model ?? null, st, parentConv?.task?.kept ?? null) : null
        helpers.set(sessionID, p)
        if (parentConv) {
          const next = onHelper(parentConv)
          if (reviewing && next.task) {
            const { reviewHeld: _, ...task } = next.task
            convs.set(owner(sessionID), { ...next, task })
          } else convs.set(owner(sessionID), next)
        }
        if (p) io.log(`${pickLine(p, cfg.mode === 'observe')} (helper)`)
      }
      pick = helpers.get(sessionID) ?? null
    } else {
      // A second opinion on a new task (off unless turned on), before the pick.
      const ask = io.opinion ? opinionAsk(convFor(sessionID, provider), text, st) : null
      const opinion = ask ? await io.opinion!(provider, ask).catch(() => ({ opinion: null })) : null
      const r0 = onUserText(convFor(sessionID, provider), text, opinion ? { ...st, opinion } : st, io.now())
      // The model OpenCode asked for (and its variant, as an effort), at the task's first request.
      const r = { ...r0, conversation: noteAsked(r0.conversation, typeof ref.id === 'string' ? ref.id : null, EFFORTS.includes(ref.variant) ? ref.variant : null) }
      convs.set(sessionID, r.conversation)
      finish(r.finished, provider)
      // A correction of a Claude pick (a pin mid-task, m:wrong) teaches the vocabulary, as in Claude Code.
      if (r.teach && io.updateLearned) {
        const t = r.teach
        io.updateLearned((l) => learnVocabFrom(l, t.features, t.direction))
        outcomesAt = -Infinity
      }
      if (r.nudge) io.keepFreshNudge?.(r.nudge)
      if (r.newTask) {
        if (r.context.length && r.conversation.task) starts.set(sessionID, { task: r.conversation.task.id, text: r.context.join('\n\n'), at: null })
        else starts.delete(sessionID)
      }
      if (r.newTask && r.pick) {
        manualTask.delete(sessionID)
        io.log(pickLine(r.pick, cfg.mode === 'observe', true, r.pick.provider === 'anthropic' ? limitsNow() : null, 'modelmancer on (or "mode": "on" in the plugin\'s options) applies it from the next session.'))
      }
      // Observing because nothing was set: after enough watched tasks, the plugin's note on switching it on.
      if (r.newTask && io.watch && io.updateWatch) {
        const n = observeNote(io.watch(), st, cfg.modeSet, io.now())
        if (n.note && n.next) {
          io.updateWatch(() => n.next)
          say(n.note)
        }
      }
      // The plugin's notes on this message (advice on a long conversation, a follow-up's step), after the pick.
      const said = notesFor(r.conversation, r.pick)
      for (const line of said.notes) say(line)
      convs.set(sessionID, said.conversation)
      const taskId = r.conversation.task?.id
      const manual = taskId !== undefined && manualTask.get(sessionID) === taskId
      // The person's own model runs: the receipt must not name the team's model.
      if (manual && said.conversation.task?.team) {
        const { team: _, ...task } = said.conversation.task
        convs.set(sessionID, { ...said.conversation, task })
      }
      // currentPick: the pick with the team's model where it applies, the person's pins and the team's floors for the files changed so far.
      pick = manual ? null : currentPick(r.conversation, st)
    }
    if (!pick || cfg.mode !== 'on' || pick.provider !== provider) return
    const variants = catalog?.models.get(ref.providerID)?.get(pick.model)
    if (!variants) {
      // Not in this setup's list: changing it would fail the request.
      if (catalog?.models.has(ref.providerID)) once(`ModelMancer: ${pick.modelName} is not switched on for ${ref.providerID} in OpenCode, so your own model runs where it would be picked.`)
      return
    }
    const variant = variantFor(variants, pick.effort)
    if (!variant) once(`ModelMancer: OpenCode offers no effort setting for ${pick.modelName}, so only the model is set.`)
    ev.model = variant ? { providerID: ref.providerID, id: pick.model, variant } : { providerID: ref.providerID, id: pick.model }
  }

  /**
   * Before every agent-loop request of a main session whose provider ModelMancer routes (its pick was
   * made in onResolve, so helpers get a model too). Helpers (subagents) get neither:
   * - the delegation policy, appended to the system prompt; a copy already there is not added again;
   * - the task's starting text for the model, beside the person's message that started the task, as
   *   the Claude Code plugin attaches it beside the prompt. Added to the same message on every request
   *   (the change is not saved), so what comes before stays the same and the prompt cache holds.
   */
  async function onContext(ev: any): Promise<void> {
    if (cfg.mode !== 'on') return
    const sessionID = String(ev?.sessionID ?? '')
    if (!sessionID || !convs.has(sessionID) || (await parentOf(sessionID))) return
    if (cfg.delegation && Array.isArray(ev.system) && !ev.system.some((p: any) => p?.metadata?.modelmancer === POLICY_MARK)) {
      ev.system.push({ type: 'text', text: OPENCODE_POLICY, metadata: { modelmancer: POLICY_MARK } })
    }
    const start = starts.get(sessionID)
    if (!start || !Array.isArray(ev.messages)) return
    if (convs.get(sessionID)?.task?.id !== start.task) return void starts.delete(sessionID)
    const msgs: any[] = ev.messages
    if (!start.at) {
      // The task's first request: the person's message that started it is the last one of theirs.
      let i = msgs.length - 1
      while (i >= 0 && msgs[i]?.role !== 'user') i--
      if (i < 0) return
      start.at = { id: typeof msgs[i].id === 'string' ? msgs[i].id : null, index: i }
    }
    const at = start.at
    const i = at.id ? msgs.findIndex((m) => m?.id === at.id) : msgs[at.index]?.role === 'user' ? at.index : -1
    // Gone (a compaction summed it up): so is the text beside it, as in Claude Code.
    const m = i >= 0 ? msgs[i] : null
    if (!m || !Array.isArray(m.content) || m.content.some((p: any) => p?.type === 'text' && p.text === start.text)) return
    msgs[i] = { ...m, content: [...m.content, { type: 'text', text: start.text }] }
  }

  async function onToolAfter(ev: any): Promise<void> {
    const sessionID = String(ev?.sessionID ?? '')
    const id = owner(sessionID)
    const c = convs.get(id)
    if (!c) return
    const st = settings(c.provider)
    let next = c
    // What the tool returned: `result: { output?, content: [{ type: 'text', text }, …] }` when it
    // completed, `error` when it failed (core/src/tool.ts). Read here, never kept.
    const r = ev?.result
    const texts = [r?.output, ...(Array.isArray(r?.content) ? r.content.map((p: any) => (p?.type === 'text' ? p.text : null)) : []), ev?.error, ev?.error?.message].filter((x) => typeof x === 'string') as string[]
    let reportSays: string | null = null
    const shell = ev?.tool === 'shell' && typeof ev?.input?.command === 'string'
    if (shell) {
      // Its output tells kinds of failure apart.
      next = onCommand(c, ev.input.command, ev.status === 'error', st, texts.join('\n'), io.now(), root)
    }
    // The agent's to-do list (OpenCode's todowrite: `todos`): its steps are the task's size, as TodoWrite in Claude Code.
    else if (/todo/i.test(String(ev?.tool ?? '')) && ev?.status !== 'error' && Array.isArray(ev?.input?.todos)) next = onPlanList(c, ev.input, st, io.now())
    // A helper's report (the subagent tool's result): a held commit's reviewer ends with its REVIEW line.
    // Any other report is checked as in Claude Code (core/handback.ts): what is missing goes beside it. The
    // input's `prompt` is read from OpenCode's source; without one nothing is said.
    else if (/subagent|task/i.test(String(ev?.tool ?? '')) && ev?.status !== 'error') {
      const brief = typeof ev?.input?.prompt === 'string' ? ev.input.prompt : ''
      if (brief && !c.task?.reviewPending && cfg.mode === 'on') {
        const { job } = agentCategory(brief)
        reportSays = reportNote(checkReport(job, brief, texts.join('\n')), job)
      }
      next = onReviewReport(c, texts.join('\n'))
    }
    // A file the agent changed: team path rules, and its risk raises the pick as in Claude Code. OpenCode's edit tools' names and their path field
    // are not verified: any edit/write/patch tool with a filePath or path is taken.
    else if (ev?.status !== 'error' && /edit|write|patch/i.test(String(ev?.tool ?? ''))) {
      const f = ev?.input?.filePath ?? ev?.input?.file_path ?? ev?.input?.path
      if (typeof f === 'string') next = onFileChanged(c, f, root, st, io.now())
    }
    // The main conversation's own tools: read-only streaks and huge outputs on a costly pick (a helper's run is its own).
    // OpenCode's read-only tool names are not verified.
    if (id === sessionID && !(await parentOf(sessionID))) {
      const readOnly = ev?.status !== 'error' && READ_ONLY.test(String(ev?.tool ?? ''))
      next = onMainTool(next, { readOnly, chars: texts.reduce((n, t) => n + t.length, 0), ...(shell ? { command: ev.input.command } : {}) }, st, io.now())
    }
    // A finished task whose files needed fixing again: counted once (engine.ts takeRework), as in Claude Code.
    const rw = takeRework(next, io.now())
    if (rw.rework) {
      next = rw.conversation
      try {
        if (rw.record) io.writeRecord(rw.record)
        if (rw.lesson) io.writeLesson?.(rw.lesson)
        const ref = rw.rework
        io.updateLearned?.((l) => learnRework(ref, l, io.now()))
        io.dropRecent?.(ref)
        if (rw.note) say(rw.note)
        outcomesAt = -Infinity
      } catch {
        // at worst it is not counted
      }
    }
    // The plugin's notes (a risky file, a failing check, a nudge), in this provider's terms.
    const n = notesFor(next, currentPick(next, st))
    for (const line of n.notes) say(line)
    let conv = n.conversation
    // Its text for the model goes beside this tool's result, as in Claude Code; it waits when the tool failed.
    if (ev?.status !== 'error' && r && Array.isArray(r.content)) {
      if (reportSays) r.content = [...r.content, { type: 'text', text: reportSays }]
      const x = contextFor(conv)
      if (x.context.length) {
        r.content = [...r.content, ...x.context.map((text) => ({ type: 'text', text }))]
        conv = x.conversation
      }
    }
    convs.set(id, conv)
  }

  /**
   * Before a tool of the main session runs: a risky `git commit` or `git push` is held for one review
   * (engine.ts holdCommit), as in Claude Code. Returns the text the model gets, or null to let it run.
   */
  async function onToolBefore(ev: any): Promise<string | null> {
    if (cfg.mode !== 'on' || ev?.tool !== 'shell' || typeof ev?.input?.command !== 'string' || !io.stagedFiles) return null
    const sessionID = String(ev?.sessionID ?? '')
    const c = sessionID ? convs.get(sessionID) : undefined
    if (!c || (await parentOf(sessionID))) return null
    const command: string = ev.input.command
    const st = settings(c.provider)
    const w = typeof ev.input.workdir === 'string' ? ev.input.workdir : ''
    const dir = !w ? root || '.' : w.startsWith('/') || !root ? w : `${root.replace(/\/+$/, '')}/${w}`
    const staged = /\bgit\s+(commit|push)\b/.test(command) ? io.stagedFiles(dir) : null
    const r = holdCommit(c, command, staged, st)
    convs.set(sessionID, r.conversation)
    if (!r.held) return null
    io.log(`ModelMancer: held a commit for one review: ${r.held.labels.join(', ')}`)
    return reviewText(r.held, st)
  }

  function onEvent(e: any): void {
    const d = e?.data ?? {}
    const sessionID = typeof d.sessionID === 'string' ? d.sessionID : ''
    if (e?.type === 'session.step.started' && typeof d.assistantMessageID === 'string' && typeof d.model?.id === 'string') {
      served.set(d.assistantMessageID, d.model.id)
      if (served.size > 500) served.delete(served.keys().next().value as string)
    } else if (e?.type === 'session.step.ended' && sessionID) {
      const id = owner(sessionID)
      const c = convs.get(id)
      const t = d.tokens
      if (!c || !t) return
      const model = served.get(d.assistantMessageID) ?? null
      served.delete(d.assistantMessageID)
      const n = (x: unknown) => (typeof x === 'number' && Number.isFinite(x) && x >= 0 ? x : 0)
      // Reasoning tokens are billed as output; OpenCode counts them apart from output.
      const tokens = { input: n(t.input), output: n(t.output) + n(t.reasoning), cacheRead: n(t.cache?.read), cacheWrite: n(t.cache?.write) }
      // OpenCode's own cost of the step (`cost`, its models.dev prices; 0 on a subscription): compared with ours.
      if (c.task && typeof d.cost === 'number' && Number.isFinite(d.cost) && d.cost >= 0 && io.updateCostChecks) {
        const run = costRuns.get(id) ?? { key: `${io.now().toString(36)}-${(++costSeq).toString(36)}`, ours: 0, theirs: 0, steps: 0 }
        run.ours += costAt(c.provider, model ?? c.task.pick.model, tokens)
        run.theirs += d.cost
        run.steps++
        costRuns.set(id, run)
        if (costRuns.size > 50) costRuns.delete(costRuns.keys().next().value as string)
        if (run.steps % 10 === 0 && run.ours >= COST_MIN_USD) {
          try {
            const before = scaleFor(c.provider)
            io.updateCostChecks(c.provider, (l) => recordCostCheck(l, run.key, run.ours, run.theirs, io.now()))
            scales.delete(c.provider)
            const after = scaleFor(c.provider)
            if (after !== before) io.log(`ModelMancer: our cost differs from OpenCode's for ${c.provider}: scaling ours by ${after.toFixed(2)}`)
          } catch {
            // compared again later
          }
        }
      }
      convs.set(id, onUsage(c, model, tokens, id === sessionID, scaleFor(c.provider), io.now()))
    } else if (e?.type === 'session.model.selected' && sessionID && typeof d.model?.id === 'string') {
      // The person chose a model in OpenCode: theirs for the rest of this task; a stronger one is an escalation.
      const c = convs.get(sessionID)
      if (c?.task) {
        convs.set(sessionID, onManualModel(c, d.model.id))
        manualTask.set(sessionID, c.task.id)
      }
    }
  }

  return {
    conversation: (id) => convs.get(id),
    async setup() {
      const regs: { dispose(): Promise<void> }[] = []
      const guard = (f: (ev: any) => Promise<void> | void) => async (ev: any) => {
        try {
          await f(ev)
        } catch {
          // fail open: OpenCode carries on as it would without ModelMancer
        }
      }
      if (cfg.mode === 'off') return async () => {}
      // Models new in the tables since these tools last looked, as Claude Code notices them at a session's start.
      try {
        const n = noticeModels(io.seenModels?.() ?? null)
        if (n.next && io.seenModels) io.keepSeenModels?.(n.next)
        if (n.note && io.seenModels) say(n.note)
        const wrong = configNote(ctx.options, io.env)
        if (wrong) say(wrong)
        // Once a week, at the first session: Claude Code's line about last week, from OpenCode's receipts.
        if (io.receipts && io.notedWeek && io.noteWeek) {
          const w = weekNoteFor('opencode', io.receipts(io.now() - 15 * 86400_000), io.notedWeek(), io.now())
          if (w.week) io.noteWeek(w.week)
          if (w.note) say(w.note)
        }
        // The first time: what ModelMancer does here, how to switch it on, where it says why (core/words.ts welcomeNote).
        if (io.welcomed && io.markWelcomed && !io.welcomed()) {
          say(welcomeNote(cfg.mode === 'on' ? 'on' : 'observe', OPENCODE_TURN_ON, OPENCODE_STATUS, toolCheckOff(io.env) ? null : 'MODELMANCER_VERSION_CHECK=off'))
          io.markWelcomed()
        }
        // Community sharing, with the Claude Code plugin's timing (adapters/share.ts shareQuestion). Asked
        // only where it can be seen: on screen (it is marked asked when shown), never in the log alone.
        const ask = io.notify ? io.shareQuestion?.() : null
        if (ask) say(ask.text, true)
      } catch {
        // nothing to note
      }
      regs.push(await ctx.session.hook('prompt', guard(onPrompt)))
      regs.push(await ctx.session.hook('experimental.model.resolve', guard(onResolve)))
      // Holding a commit throws, which fails that call alone; anything else wrong lets the tool run.
      regs.push(
        await ctx.tool.hook('execute.before', async (ev: any) => {
          let held: string | null = null
          try {
            held = await onToolBefore(ev)
          } catch {
            held = null
          }
          if (held) throw new Error(held)
        }),
      )
      regs.push(await ctx.tool.hook('execute.after', guard(onToolAfter)))
      regs.push(await ctx.session.hook('context', guard(onContext)))
      const stop = new AbortController()
      const loop = (async () => {
        try {
          for await (const e of ctx.event.subscribe({ types: ['session.step.started', 'session.step.ended', 'session.model.selected'], signal: stop.signal })) {
            try {
              onEvent(e)
            } catch {
              // ignore one bad event
            }
          }
        } catch {
          // the stream ended
        }
      })()
      io.log(`ModelMancer for OpenCode: ${cfg.mode}${cfg.mode === 'observe' ? ' (reports picks only; set "mode": "on" to apply them)' : ''}`)
      return async () => {
        stop.abort()
        for (const r of regs) await r.dispose().catch(() => {})
        await Promise.race([loop, Promise.resolve()])
        for (const [id, c] of convs) {
          const r = finishOpen(c)
          convs.set(id, r.conversation)
          finish(r.finished, c.provider)
        }
      }
    },
  }
}
