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
export async function settleCommits($: any, c: Ctx) {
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

const MAX_FILES = 50_000

/** The repository's tracked file paths; null outside a git repository. */
export async function trackedFiles($: any, root: string): Promise<string[] | null> {
  const r = await $.process.run(['git', '-C', root, 'ls-files']).catch(() => null)
  if (r?.exitCode !== 0 || typeof r.stdout !== 'string') return null
  return r.stdout.split('\n', MAX_FILES).filter(Boolean)
}

/**
 * How many files import the area a task names: the blast radius of a change there. One bounded
 * `git grep` (fixed terms of letters, digits and dashes only), given up on after 1.5 seconds.
 */
export async function importers($: any, c: Ctx, terms: string[]): Promise<number | null> {
  if (!terms.length || !c.files) return null
  // git grep is line-based and reads each line of a pattern as its own pattern: `.*` stays on one line.
  const pattern = `(import|require|from|include|using|use).*(${terms.join('|')})`
  const run = $.process.run(['git', '-C', c.root, 'grep', '-l', '-i', '-E', '--max-count=1', pattern]).catch(() => null)
  const r = await Promise.race([run, $.clock.sleep(1500).then(() => null)]).catch(() => null)
  if (!r || (r.exitCode !== 0 && r.exitCode !== 1) || typeof r.stdout !== 'string') return null
  return r.stdout.split('\n').filter(Boolean).length
}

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
