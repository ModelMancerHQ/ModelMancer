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
// This file: what happens on a message and at the end of a task. By topic beside it: engine-state,
// engine-pick, engine-work, engine-finish, engine-review, engine-limits, engine-report, engine-watch.
// Everything is imported from here.
//
// Privacy: prompt text is read here only to classify it, in memory. Nothing returned for receipts,
// records or logs contains prompt text, keys or headers.

import { replan } from '../cli/route'
import { kindOf, ownWords, parseOverrides, unknownOverride, readTask } from '../core/classify'
import { features, judgeOutcome, SAY_WHICH_WAY, wrongReason } from '../core/learn'
import { type Effort, EFFORTS, type Tier } from '../core/models'
import { nothingShown, type Shown, showNote } from '../core/notices'
import { providerModel } from '../core/providers'
import { merge as mergeOpinion, opinionModel, promptFor as opinionPrompt, SECOND_OPINION_DEFAULTS, shouldAsk, SYSTEM as OPINION_SYSTEM } from '../core/second'
import { appHandoff, applyRead, atUsualStart, contextAdvice, feedbackThanks, freshNudge, freshNudgeMemory, messageSignals, nudgeAfterTask, type NudgeMemory, onPrompt as engineFollowUp, planTask, ranStretched, soundsLikeFix } from '../core/session'
import { allows, avoiding, carryOn, currentPick, moreFor, optionsFor, planned, RANK, toPick } from './engine-pick'
import { needLabel, pickName } from './engine-report'
import { type Conversation, type Finished, hash, inTool, noSignals, type Settings, type Step, type Task, type TurnPick, zero } from './engine-state'
import { workRef } from './engine-work'

export { ADAPTER_VERSION, type AdapterTool, type Conversation, type Finished, hash, inTool, newConversation, type Settings, type Step, type Task, teamPolicyFrom, type TurnPick } from './engine-state'
export { answeredModel, currentPick, helperPick, learningOf, nearestEffort, onAnswered, pickTask, pinned, reviewerFor, teamPick, withPolicy } from './engine-pick'
export { emptyWatch, envWithMode, noteAsked, observeNote, validWatch, watchFinished, type WatchMemory } from './engine-watch'
export { needLabel, noticeModels, pickLine, pickName, receiptsText, REPORT_TOOLS, type ReportTool, validReceipt, verdictIds, verdictReport, weekNoteFor, weekText } from './engine-report'
export { CACHE_WRITE_5M_FACTOR, costAt, finishOpen, learnRework, type MainTool, onCommand, onFileChanged, onHelper, onMainTool, onManualModel, onPlanList, onUsage, takeRework, type Tokens, validWorkRef, type WorkRef, workRef } from './engine-work'
export { type AdapterReceipt, finishedRecords, learnFinished, learnRanges, lessonFor, type OutcomeRecord, settleFinished, settleRework, type TaskSinks } from './engine-finish'
export { holdCommit, onReviewReport, reviewText } from './engine-review'
export { estimateText, fitNote, limitText, type PlanEstimate, planEstimate, planRates, planSetText, planTextOther, stretchByEstimate } from './engine-limits'
export { type SeenModels, validSeen } from '../core/verdict'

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

/**
 * The notes a tool can show on the person's screen (Gemini CLI's systemMessage), within the
 * limits every tool has (core/notices.ts showNote).
 */
export function forPerson(c: Conversation, lines: readonly string[], now: number): { conversation: Conversation; lines: string[] } {
  if (!lines.length) return { conversation: c, lines: [] }
  let shown: Shown = c.shown ?? nothingShown()
  const out: string[] = []
  for (const l of lines) {
    const next = showNote(shown, l, now)
    if (!next) continue
    out.push(l)
    shown = next
  }
  return { conversation: out.length ? { ...c, shown } : c, lines: out }
}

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
    const typo = unknownOverride(rest, overrides.length > 0)
    if (typo) c = { ...c, notes: [...(c.notes ?? []), typo].slice(-10) }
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
      // As in Claude Code (core/session.ts): nothing to rate or correct yet, or a pick that did not run, is said.
      else if (o.kind === 'feedback') c = { ...c, notes: [...(c.notes ?? []), 'ModelMancer: there is no task yet to rate.'].slice(-10) }
      else if (o.kind === 'wrong' && !task) c = { ...c, notes: [...(c.notes ?? []), 'ModelMancer: there is no task yet whose pick could be wrong.'].slice(-10) }
      else if (o.kind === 'wrong' && (st.mode !== 'on' || c.off)) c = { ...c, notes: [...(c.notes ?? []), `ModelMancer: thanks, noted. It ${c.off ? 'is off' : 'only watches'} here, so its pick did not run and there is nothing to learn from.`].slice(-10) }
      // m:wrong <note>: the note is the person's own text, read for which way and never kept. Which way is
      // the person's verdict on the task, as m:bad with that reason (core/session.ts markWrong).
      else if (o.kind === 'wrong' && task && st.mode === 'on' && !c.off) {
        const [tier, effort] = (c.pick?.need ?? '').split(' ') as [Tier, Effort]
        const why = wrongReason(o.note, c.pick ? { tier, effort } : null)
        if (why) task = { ...task, signals: { ...task.signals, feedback: 'down', feedbackWhy: why } }
        c = { ...c, notes: [...(c.notes ?? []), why ? feedbackThanks('down', why) : `ModelMancer: thanks, noted. ${SAY_WHICH_WAY}`].slice(-10) }
      }
    }
    const words = rest.trim()
    const kind = words ? kindOf(words) : null
    if (task && kind) {
      task = { ...task, signals: messageSignals(task.signals, kind, ownWords(words)) }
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
  const notes = [...(c.notes ?? []), ...r.notes.filter((n) => !c.notes?.includes(n))].slice(-10)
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
