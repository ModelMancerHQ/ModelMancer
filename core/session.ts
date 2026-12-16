// The session engine: one State per conversation. Adapters feed it events (a prompt, a file
// edit, a check result, a model response, a compaction) and ask it what the next request should
// use. Pure: every function takes a state and returns a new one. No I/O, no clock reads (the
// adapter passes `now`).
//
// This file: the person's messages, the end of a task, and the model's answers. By topic beside it:
// session-state (what is kept), session-pick (model and effort), session-work (files and commands),
// session-helpers (helper agents), session-fit (forecasts and limits), session-nudges (hints).
// Everything is imported from here.

import { adviceSplit, adviceStart, categoryHint, categoryInNote } from './advice'
import { accepts, goAhead, greets, justThanks, kindOf, type MessageKind, ownWords, parseOverrides, readTask, resumes, satisfied, sensitiveStep, type TaskRead, unknownOverride } from './classify'
import { type ReviewReason, startShift } from './community'
import { isShortTurn } from './estimate'
import { bigAppJob } from './kinds'
import { type FeedbackReason, heldBack, judgeOutcome, type Learned, levelOf, NO_DOWNSHIFT, type OutcomeSignals, outcomeWeight, ranStretched, REASON_LABEL, REASONS_FOR, recordOutcome, shiftFor, vocabBump, wrongReason } from './learn'
import { taskPercent } from './ledger'
import { type Category, type Tier, tierOf } from './models'
import { costOf, describe, effortRank, maxTier, requestCost, rungAt, tierRank } from './planner'
import { areaTerms, filesInArea, planStepsFrom, sizeOf } from './scope'
import { stretchUnsafe, stretchWanted } from './session-fit'
import { planTask, ranAt, rungIndex, trialWanted } from './session-pick'
import { billingOf, CACHE_1H_MS, CACHE_5M_MS, type Env, type FinishedRef, initialState, limitsFor, RAPID_MS, type Receipt, type State, type Task, zeroUsage } from './session-state'
import { reminderFor } from './session-work'
import { proposeSplit, type SplitPlan } from './split'

export { billingOf, CACHE_1H_MS, CACHE_5M_MS, CACHE_SHOW_TOKENS, cacheCold, cacheEnds, cacheNote, cacheTtl, defaultEnv, type Env, type FinishedRef, type HelperRun, initialState, type Mode, normaliseReceipt, type Receipt, REWORK_MS, soundsLikeFix, soundReceipt, type State, type Task, teaches, type Usage, withCacheInfo } from './session-state'
export { type Applied, applied, atUsualStart, changeNote, comparedAs, costSuffix, learnWeight, noteLift, noteRan, ownEffort, pickLine, planTask, rungIndex, trialWanted, usualStart, withOwn } from './session-pick'
export { commandFiles, commandSignals, fileRisk, LATER_REWORK_MS, mentions, onCommand, onFileChange, raisedTask, reminderFor, thinkAboutFailure, thinkAboutRisk } from './session-work'
export { appHandoff, onAgentSpawn, onCopy, onHelperDone, onHelperId, onHelperOwnEffort, onHelperReport, onHelperStart, onHelperUsage, onMainTool, reviewVerdict } from './session-helpers'
export { emptyFitHistory, type Fit, fitCheck, type FitHistory, fitUpdate, type FitVerdict, type Forecast, forecast, looping, noteStartFit, recordFit, recordFitWork, recordQuota, STRETCH_AT, stretchWanted } from './session-fit'
export { contextAdvice, emptyWatched, FRESH_AT, freshNudge, freshNudgeMemory, HANDOFF_PROMPT, nudgeAfterTask, type NudgeInput, type NudgeMemory, OBSERVE_NUDGE_AFTER, OBSERVE_NUDGE_MAX, observeNudge, type ObserveNudgeMemory, observeNudgeMemory, pickDirection, SHORTEN_KEEP, type Watched, watchedSummary, watchTask } from './session-nudges'
export { levelOf, ranStretched }

export interface Wrong {
  note: string
  why: 'too-weak' | 'too-costly' | null
}

/**
 * The pick for this task was wrong (m:wrong, /mancer wrong …). A note that says which way is the
 * person's verdict on the task, as m:bad with that reason: it is learned from once, when the task ends.
 * Not while only watching: the pick did not run.
 */
export function markWrong(s: State, note: string): { state: State; wrong: Wrong } {
  if (!s.task) return { state: s, wrong: { note, why: null } }
  const why = s.mode === 'on' ? wrongReason(note, s.task.choice) : null
  const marked = { ...s, task: { ...s.task, corrected: true, wrongCategory: categoryInNote(note) ?? s.task.wrongCategory } }
  return { state: why ? giveFeedback(marked, 'down', why) : marked, wrong: { note, why } }
}

export interface PromptResult {
  state: State
  /** The prompt with m: overrides removed (empty when it held only overrides). */
  text: string
  kind: MessageKind
  /** Blocks to attach beside the prompt for the model (reminders), in "on" mode. */
  context: string[]
  /** One-line notes for the person. */
  notes: string[]
  /** Set when the person typed m:wrong. `why`: the verdict it gave on the task, when the note says which way. */
  wrong?: Wrong
  /** A model pinned by an override typed in this very prompt (a correction to learn from once). */
  pinnedNow?: Tier
  /** The task that just ended, for learning and receipts. */
  finished?: { task: Task; receipt: Receipt }
  /** A split of the new task into helper-agent parts, when one is worth it (its note goes beside the prompt in on mode). */
  split?: SplitPlan
}

/** What a message says about the task so far (`own`: the person's own words in it). The same in every tool. */
export function messageSignals<S extends OutcomeSignals>(signals: S, kind: MessageKind, own: string): S {
  const sig = { ...signals }
  if (kind === 'negative') sig.negative++
  if (kind === 'positive' && satisfied(own)) sig.positive++
  if (/\b(revert|undo|roll ?back)\b/i.test(own) && own.length < 200) sig.reverted = true
  // "ok, do it" after a plan or an answer: what the task produced was useful.
  if (kind === 'approval' && accepts(own)) sig.approved = true
  return sig
}

/** What a receipt says of how its task started and what the person made of it. The same in every tool. */
export function receiptMarks(outcome: Receipt['outcome'], signals: OutcomeSignals, t: Pick<Task, 'trial' | 'cheaper'> & Parameters<typeof ranStretched>[0] | null, redoes: Receipt['redoes']): Partial<Receipt> {
  return {
    // A good result backed only by a commit is weak.
    ...(outcome === 'good' && outcomeWeight(signals) < 1 ? { weak: true as const } : {}),
    ...(t && ranStretched(t) ? { stretched: true as const } : {}),
    ...(t?.trial && t.cheaper ? { trial: true as const } : {}),
    ...(t?.cheaper ? { cheaper: true as const } : {}),
    ...(redoes ? { redoes } : {}),
    ...(signals.feedback ? { feedback: signals.feedback, guessed: judgeOutcome({ ...signals, feedback: null, feedbackWhy: null }), ...(signals.feedbackWhy ? { feedbackWhy: signals.feedbackWhy } : {}) } : {}),
    ...(signals.review ? { review: signals.review } : {}),
  }
}

/** A finished task needed fixing again: its start level hears a bad outcome too (the good it was first counted as stays). */
export const learnFromRework = (l: Learned, repo: string, ref: FinishedRef, now: number): Learned => recordOutcome(l, repo, ref.category, ref.shift, 'bad', 0, ref.risky, now, 1, Math.max(0, ref.shift))

/**
 * A message from the person. `asTask`: the adapter knows this is a task (a command's input), so a
 * short message that would read as a reply in a conversation starts a task instead.
 */
export function onPrompt(s0: State, raw: string, env: Env, opts: { asTask?: boolean } = {}): PromptResult {
  const { overrides, rest } = parseOverrides(raw)
  let s: State = { ...s0, messageEffort: null, messageEffortDelta: 0, notes: [] }
  const notes: string[] = []
  let wrong: Wrong | undefined
  let feedback: { value: 'up' | 'down'; why: FeedbackReason | null } | undefined
  let pinnedNow: Tier | undefined
  const typo = unknownOverride(rest, overrides.length > 0)
  if (typo) notes.push(typo)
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
    } else if (o.kind === 'wrong') wrong = { note: o.note, why: null }
    else if (o.kind === 'feedback') feedback = { value: o.value, why: o.why }
  }
  // m:good / m:bad: the person's verdict on the task so far (before this message can finish it).
  if (feedback && s.task) {
    s = giveFeedback(s, feedback.value, feedback.why)
    notes.push(feedbackThanks(feedback.value, feedback.why))
  } else if (feedback) notes.push('ModelMancer: there is no task yet to rate.')
  // A correction of the current task's pick, for learning how sure the readings are.
  if (wrong) ({ state: s, wrong } = markWrong(s, wrong.note))
  const text = rest
  if (!text.trim()) return { state: s, text, kind: 'follow-up', context: [], notes, wrong }

  const read0 = kindOf(text)
  // With no task yet there is nothing to follow: a few words are the first one.
  const first = !s.task && text.length <= 60 && text.trim().split(/\s+/).length >= 3 && !resumes(text) && !greets(text)
  const kind: MessageKind = read0 === 'follow-up' && (opts.asTask || first) ? 'new-task' : read0
  const now = env.now
  // Pace: quick back-and-forth lowers effort for this message. A message's length says nothing
  // about how hard the work is, so a long one never raises it.
  const gap = s.lastPromptAt ? now - s.lastPromptAt : Infinity
  const previousPrompt = s.lastPromptAt
  s = { ...s, lastPromptAt: now }
  const own = ownWords(text)
  // A go-ahead, an objection or a "continue" is short and carries the whole task: it keeps its effort,
  // and so does a task a failed check has raised (that raise may have waited for this very message).
  if (gap < RAPID_MS && own.length < 200 && kind === 'follow-up' && !resumes(own) && !s.task?.escalations) s = { ...s, messageEffortDelta: -1 }

  let finished: PromptResult['finished']
  let split: SplitPlan | undefined
  let t = s.task
  if (t) {
    const sig = messageSignals(t.signals, kind, own)
    // An objection right after helper agents reported counts against their work.
    const helpers = kind === 'negative' ? t.helpers.map((h) => (h.verdict === null && h.doneAt !== null && h.doneAt >= previousPrompt ? { ...h, verdict: 'bad' as const } : h)) : t.helpers
    t = { ...t, signals: sig, helpers }
    s = { ...s, task: t }
  }
  // A question about progress or a thank-you needs no thought.
  if (kind === 'progress' || (kind === 'positive' && justThanks(own)) || greets(own)) s = { ...s, messageEffort: 'low' }
  // "yes, send it": the app task started as a quick step and now does something others see.
  else if (t && kind !== 'new-task' && t.category === 'apps' && !t.read.sensitive && sensitiveStep(text, kind)) {
    s = applyRead(s, { ...t.read, sensitive: true, bump: Math.min(2, t.read.bump + 1) }, env)
    t = s.task!
  }
  if (kind === 'approval' && t?.phase === 'plan') s = { ...s, task: { ...t, phase: 'build' } }
  // "do all four" after an answer or a proposal: from here on the task is the work it named.
  // So is what follows a routine step, unless it is one too ("build it like that").
  if (t && (kind === 'approval' || kind === 'negative' || ((kind === 'follow-up' || (kind === 'positive' && !justThanks(own))) && t.read.quick && !resumes(own) && !readTask(text).quick))) s = toTheWork(s, kind === 'approval' ? goAhead(text) : null, env)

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
    const usual = advised ?? startShift(learned ? learned.shift : null, learned ? Object.values(learned.byShift).reduce((n, e) => n + e.n, 0) : 0, env.community ?? null, read.category)
    // Trials off: nothing learned starts work cheaper.
    // Where the start has moved down, a tenth of the tasks still start as before: what they cost is what the lower start is measured against.
    const asBefore = env.trials !== 'off' && s.mode === 'on' && heldBack(usual, env.rand)
    const usualShift = env.trials === 'off' ? Math.max(0, usual) : asBefore ? 0 : usual
    // Stretch: routine work one step cheaper while a limit would run out before it resets; never
    // below the lowest start, never for floor kinds of work or risky readings.
    const stretchWhy = stretchWanted(s, env)
    const stretch = stretchWhy && !read.risky && !read.sensitive && !NO_DOWNSHIFT.includes(read.category) && !stretchUnsafe(env, read.category) && usualShift > -1 ? -1 : 0
    // A trial: this task alone starts one step cheaper, and its result decides about the others.
    const trial = !stretch && !asBefore && usualShift === 0 && size.size !== 'large' && vocabBump(env.learned, own) <= 0 && trialWanted(s, env, read)
    const learnedShift = trial ? -1 : usualShift
    if (!stretchWhy && s.stretchTold) s = { ...s, stretchTold: false }
    const task: Task = {
      id: s.nextTaskId,
      startedAt: now,
      text: own.slice(0, 200),
      read,
      category: read.category,
      ...(bigAppJob(own, text) ? { many: true as const } : {}),
      learnedShift,
      stretch,
      ...(trial ? { trial: true as const } : {}),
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
      nudged: { reads: 0, log: 0 },
    }
    s = planTask({ ...s, task, nextTaskId: s.nextTaskId + 1, receipts: finished ? [...s.receipts, finished.receipt].slice(-50) : s.receipts }, env)
    const c = s.task!.choice
    // Said once, and only when it really makes something cheaper.
    if (ranStretched(s.task!) && !s.stretchTold) {
      notes.push(`ModelMancer: stretch mode, ${stretchWhy}. ${s.mode === 'on' ? 'Routine work runs' : 'Routine work would run'} one step cheaper; debugging, security, architecture, risky files and escalations keep their level. /mancer stretch off turns it off.`)
      s = { ...s, stretchTold: true }
    }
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
  // What ran: a raise that came too late for the running request is no part of it.
  const runs = ranAt(t, s)
  const ran = runs[0]!
  const receipt: Receipt = {
    id: t.id,
    category: t.category,
    reasons: t.read.reasons,
    chosen: t.choice ? `${ran.tier} ${ran.effort}` : 'unchanged',
    rival: t.rival ? describe(t.rival) : null,
    usage: t.usage,
    escalations: t.escalations,
    outcome,
    ...receiptMarks(outcome, t.signals, t, t.redoes),
    quotaUsed: t.quotaAtStart !== null && env.limits.quotaUsed !== null ? Math.max(0, env.limits.quotaUsed - t.quotaAtStart) : null,
    startedAt: t.startedAt,
    endedAt: env.now,
    repo: env.repo,
    baselineUsd: t.usage.usd,
    baseline: `${t.base?.tier ?? s.baseTier} ${(t.base ? t.base.effort : s.baseEffort) ?? 'medium'}`,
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
  // nothing about the pick (hooks/learning.ts recordFinished) and counts as no evidence for it.
  if (s.mode === 'observe') receipt.observed = true
  // Counterfactual: the same task on the person's own setting, priced with the same model of cost.
  if (t.choice && t.usage.usd > 0) {
    const sit = { category: t.category, current: null, contextTokens: Math.max(1, s.contextTokens), floor: 'haiku' as Tier, limits: env.limits, cal: env.cal }
    // Request by request: a "thanks" at low effort at the end does not make the whole task one at low effort.
    const mine = runs.reduce((sum, r) => sum + r.n * costOf(r.tier, r.effort, sit).cost, 0) / runs.reduce((n, r) => n + r.n, 0)
    const base = costOf(t.base?.tier ?? s.baseTier, (t.base ? t.base.effort : s.baseEffort) ?? 'medium', sit).cost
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

/** How long what a response wrote to the cache is kept, where it wrote something and said for how long. */
export function writtenTtl(u: { cache_creation_input_tokens?: number; ephemeral_1h_input_tokens?: number }): number | null {
  if (!(Number(u.cache_creation_input_tokens) > 0) || typeof u.ephemeral_1h_input_tokens !== 'number') return null
  return u.ephemeral_1h_input_tokens > 0 ? CACHE_1H_MS : CACHE_5M_MS
}

/** A main-conversation model response arrived. */
export function onMainResponse(s: State, requested: Tier, usage: { model?: string; input_tokens?: number; output_tokens?: number; cache_read_input_tokens?: number; cache_creation_input_tokens?: number; ephemeral_1h_input_tokens?: number } | null, env: Env, answeredTier: Tier | null): State {
  let state: State = { ...s, lastMainRequestAt: env.now, justCompacted: false, cacheUntil: null }
  if (!usage) return state
  const ttl = writtenTtl(usage)
  if (ttl) state.cacheTtlMs = ttl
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
  // A cheaper step is judged again: the new reading may be one that never runs cheaper.
  return planTask({ ...s, task: { ...s.task, read: merged, category: read.category, cheaper: undefined, phase: read.planFirst ? 'plan' : s.task.phase } }, env)
}

/** Kinds of work that end in an answer: a go-ahead after one starts the building. */
const ANSWERS: readonly Category[] = ['read', 'research', 'review', 'business', 'writing', 'long-context']

/**
 * The person answered with a go-ahead or an objection: a routine step is none any more, and a
 * go-ahead for work just laid out is that work, with more care when it is several things at once.
 * The pick only ever rises by it.
 */
function toTheWork(s: State, go: { many: boolean } | null, env: Env): State {
  const t = s.task!
  if (!go && !t.read.quick) return s
  const { quick: _, ...read } = t.read
  const builds = !!go && ANSWERS.includes(t.category) && !t.filesChanged.length
  const next = applyRead(s, { ...read, category: builds ? 'coding' : read.category, bump: Math.min(2, read.bump + (go?.many ? 1 : 0)), reasons: go?.many ? [...new Set(['several things at once', ...read.reasons])] : read.reasons, planFirst: false }, env)
  const a = t.choice
  const b = next.task!.choice
  return a && b && (tierRank(b.tier) < tierRank(a.tier) || (b.tier === a.tier && effortRank(b.effort) < effortRank(a.effort))) ? { ...s, task: { ...t, read } } : next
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
