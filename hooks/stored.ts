// What is kept between sessions: read with checks, written as changes on top of what another session
// saved meanwhile.

import type { Lesson } from '../core/advice'
import { emptyFeatureCounts, validFeatureCounts } from '../core/community'
import { validRanges } from '../core/estimate'
import { emptyLearned, type Learned, withoutUntested } from '../core/learn'
import { validCostChecks, validLedger } from '../core/ledger'
import { MODEL_IDS, tierOf } from '../core/models'
import { validPlan } from '../core/plan'
import { type Calibration, emptyCalibration } from '../core/planner'
import type { LogEntry } from '../core/report'
import { emptyFitHistory, emptyWatched, type FinishedRef, type FitHistory, freshNudgeMemory, LATER_REWORK_MS, type NudgeMemory, type ObserveNudgeMemory, observeNudgeMemory, type Receipt, soundReceipt, type Watched } from '../core/session'
import { validSeen } from '../core/verdict'
import { type Ctx, finiteNumber, freshCommunity, isObject, listOf, log, now, type Persisted } from './context'
import { LESSON_LIMIT } from './learning'

export const RECEIPT_LIMIT = 3000

/** Finished tasks kept per repository to notice later rework (file paths only, this machine only, LATER_REWORK_MS). */
const RECENT_PER_REPO = 50

/** The exact Claude model a receipt's tier meant in this release: later models never inherit its result. Proxy receipts are not Claude's. */
export function pinModel(r: Receipt): Receipt {
  // A watched task ran on the person's own setting, not on the pick: its receipt names that model.
  const ran = r.observed ? r.baseline : r.chosen
  if (r.model || r.provider === 'openai' || typeof ran !== 'string') return r
  const tier = tierOf(ran.split(' ')[0])
  const id = tier ? MODEL_IDS.anthropic[tier] : undefined
  return id ? { ...r, model: id } : r
}

/**
 * Reads the stored data with its version. Claude Code versions without versioned reads answer the
 * plain value: then the version is null.
 */
export async function readStore($: any, key = 'persisted'): Promise<{ value: unknown; version: number | null }> {
  const r = (await ($.store.get as any)(key, { isVersioned: true })) as unknown
  const v = r as { value?: unknown; version?: unknown } | null
  if (v && typeof v === 'object' && typeof v.version === 'number' && Object.keys(v).every((k) => k === 'value' || k === 'version')) return { value: v.value, version: v.version }
  return { value: r, version: null }
}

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
export function keptRecent(list: FinishedRef[], at: number): FinishedRef[] {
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
export function fromStored(saved: unknown): Persisted | null {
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
    log: listOf<LogEntry>(v.log, (l) => isObject(l) && finiteNumber(l.at) && typeof l.event === 'string' && typeof l.detail === 'string').map((l) => (typeof l.repo === 'string' ? l : { ...l, repo: '' })),
    reviewed: listOf<string>(v.reviewed, (x) => typeof x === 'string'),
    fit,
    receipts: (Array.isArray(v.receipts) ? (v.receipts as unknown[]) : []).map(soundReceipt).filter((r): r is Receipt => r !== null),
    community: storedCommunity(v.community),
    models: validSeen(v.models) ?? { seen: [], fresh: [] },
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
export function save($: any, c: Ctx): Promise<void> {
  const run = c.saving.then(() => saveNow($, c))
  c.saving = run.catch(() => {})
  return run
}

/** Tries of a save whose versioned write found another session's write in between. */
const SAVE_TRIES = 4

/**
 * A save that did not get through, said once in the decision log (/mancer log). It is not one of the
 * engine's errors (context.ts safe): a store that cannot be written never switches ModelMancer off.
 */
export function saveFailed(c: Ctx, why: string): void {
  log(c, 'error', `save: ${why.slice(0, 200)}`)
}

async function saveNow($: any, c: Ctx) {
  if (!c.changes.length) return
  const n = c.changes.length
  try {
    for (let attempt = 0; attempt < SAVE_TRIES; attempt++) {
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
    // Another session wrote in between every time: the changes stay for the next save.
    saveFailed(c, `another session kept writing; gave up after ${SAVE_TRIES} tries, kept for the next save`)
  } catch (err) {
    // fail open: the changes stay for the next save
    saveFailed(c, String((err as Error)?.message ?? err))
  }
}
