// What finished tasks, spending and limit readings teach, and what a task is measured against.

import { correctedForecast, FORECAST_KEY, lessonOf, reworkLesson } from '../core/advice'
import { codebaseKey } from '../core/codebase'
import { countFeedback, countReview, countStretch, countWhy, type FeatureCounts } from '../core/community'
import { learnRange, taskCost } from '../core/estimate'
import { learnVocab, reasonDirection, recordOutcome, startOutcome } from '../core/learn'
import { addReading, addSpend, costScaleOf, recordCostCheck } from '../core/ledger'
import { MODEL_GENERATION, type Tier } from '../core/models'
import { learnSteps, requestCost } from '../core/planner'
import { comparedAs, learnFromRework, finishedRef, forecast, learnWeight, levelOf, type Receipt, recordFit, recordFitWork, type Task, teaches, usualStart, watchTask } from '../core/session'
import { type CommitState, dropStaleHashes, dueForSettling, SETTLE_UNTIL_MS, settleReceipt } from '../core/settle'
import { change, type Ctx, env, log, now, wantsToShare } from './context'
import { keptRecent, pinModel, RECEIPT_LIMIT } from './stored'

export const LESSON_LIMIT = 300



export const MAX_FILES = 50_000



/** A task ended: learn from it, keep its receipt. */
export function recordFinished(c: Ctx, f: { task: Task; receipt: Receipt }) {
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
    learned: !learnOutcome ? p.learned : recordOutcome(p.learned, repo, task.category, levelOf(task), started, taskCost(receipt), task.read.risky || task.pathRisk !== 'normal', at, learnWeight(receipt), usualStart(task), comparedAs(task)),
    features: featuresOf(p.features, task, receipt),
    watched: c.s.mode === 'observe' ? watchTask(p.watched, receipt) : p.watched,
    recent: watching ? keptRecent(p.recent, at) : keptRecent([...p.recent, { ...finishedRef(task, { ...env(c), now: receipt.endedAt }), repo }], at),
    lessons: lesson ? [...p.lessons, lesson].slice(-LESSON_LIMIT) : p.lessons,
    fit: !learn ? p.fit : recordFitWork(recordFit(p.fit, repo, task.category, receipt.percentUsed ?? null), receipt),
    // The ranges learn how their figures compared with what the task used (real tasks only).
    ranges: !learn ? p.ranges : learnRange(learnRange(p.ranges, 'usd', task.category, task.size.size, receipt.predictedUsd, taskCost(receipt)), 'requests', task.category, task.size.size, receipt.predictedRequests, receipt.usage.requests),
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
export function learnRework(c: Ctx) {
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
    learned: learnFromRework(p.learned, repo, ref, at),
    receipts: p.receipts.map((r) => (same(r) && r.repo === repo ? { ...r, outcome: 'bad' as const, weak: undefined } : r)),
    // Counted once: it cannot be marked again.
    recent: p.recent.filter((r) => !(same(r) && r.repo === repo)),
  }))
  log(c, 'rework', `task ${ref.id} (${ref.category}): its files needed fixing again`)
  c.dirty = true
}

/** A response's cost at our prices (unscaled), into this session's run and, scaled, into the spend log. */
export function logSpend(c: Ctx, tier: Tier, u: { input_tokens?: number; output_tokens?: number; cache_read_input_tokens?: number; cache_creation_input_tokens?: number; ephemeral_1h_input_tokens?: number }) {
  const raw = requestCost(tier, { input: u.input_tokens ?? 0, cacheRead: u.cache_read_input_tokens ?? 0, cacheWrite: u.cache_creation_input_tokens ?? 0, output: u.output_tokens ?? 0, cacheWrite1h: u.ephemeral_1h_input_tokens ?? 0 })
  if (!(raw > 0)) return
  c.costRun = { ...c.costRun, ours: c.costRun.ours + raw, requests: c.costRun.requests + 1 }
  const usd = raw * costScaleOf(c.persisted.costCheck)
  const at = now()
  change(c, (p) => ({ ...p, ledger: addSpend(p.ledger, tier, usd, at) }))
}

/** A limit reading, into the spend log (kept when a window moved; see core/ledger.ts). */
export function logReading(c: Ctx, windows: readonly { kind: string; percentUsed: number; resetsAt?: string }[]) {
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
export function checkCost(c: Ctx, cost: { usd?: unknown; hasUnknownPrice?: unknown } | undefined) {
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
export function weeklyForecast(c: Ctx) {
  return correctedForecast(forecast(c.s, now(), 'weekly', c.persisted.ledger), c.advice?.predict[FORECAST_KEY], now())
}
