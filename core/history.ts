// Sharing a one-time summary of past history (DATA-7), after `/mancer replay`.
//
// Never automatic: the person types `/mancer replay share preview` to see the exact bodies and
// `/mancer replay share send` to send them, after a yes to community sharing at the current consent
// version. This file is the pure part: replayed tasks in, one contribution per past ISO week out
// (format 3, `source: 'history'`), with the same fixed labels, caps and noise as the weekly counts
// (core/community.ts `evidenceOf`). Only counts and labels: no text, path, file or project name, no
// hash, and no model id outside the known provider keys.
//
// What counts, as in the receipts (core/providers.ts `receiptTarget`): a task with a known outcome
// and a known model and effort, not a short turn (under 8 requests). A task whose log recorded no
// effort, or whose model is not in the tables, is skipped and counted in the preview; an effort is
// never invented. A task belongs to the week it started in (a receipt, to the week it ended).

import { CATEGORIES, type Category } from './models'
import { COMMUNITY_SCHEMA, type Cell, type Consent, CONSENT_VERSION, CONTRIBUTION_FORMAT, type Contribution, emptyTally, estCells, estGroupOf, estKey, type EstTally, evidenceOf, isoWeek, minuteBand, PROVIDER_CELL_LIMIT, requestBand, SLICE_CELL_LIMIT, type Tally, tokenBand, validContribution, withinBudget } from './community'
import { cellKey, knownKey, providerOfModel, sliceKeysFor } from './providers'
import type { ReplayTask } from './replay'
import { plural } from './words'


/** At most this many past weeks are shared (the service accepts the last 12 full weeks). */
export const HISTORY_WEEKS = 12
const WEEK = 7 * 86400_000

/** A replayed task and whether it ran in this repository (only these get the codebase bucket). */
export interface HistoryInput {
  task: ReplayTask
  here: boolean
}

/** Why tasks were left out, by reason. */
export interface HistorySkips {
  /** Under 8 requests, as in receipts. */
  short: number
  /** The log recorded no effort for what ran (or the model does not offer it): not guessed. */
  unknownEffort: number
  /** The model is not one ModelMancer's tables know, so no provider key names it. */
  unknownModel: number
  /** No outcome could be told from the conversation. */
  unknownOutcome: number
  /** Outside the weeks that can be shared: this week, older than 12 weeks, or a week the read window only partly covers. */
  outOfRange: number
  /** In a week already sent (without --again). */
  alreadySent: number
}

export interface HistorySummary {
  /** The weeks with a body, oldest first. */
  weeks: string[]
  /** Tasks in those bodies' outcome cells. */
  tasks: number
  /** Tasks in those bodies' request counts (every task that was not a short turn, whatever its outcome). */
  requestTasks: number
  /** Provider cells and slice cells in them (before any budget trimming). */
  cells: number
  skipped: HistorySkips
  /** Weeks already sent that were left out; they are included again with --again. */
  sentBefore: string[]
}

export interface HistoryDraft {
  bodies: Contribution[]
  summary: HistorySummary
}

export interface HistoryOptions {
  install: string
  version: string
  data: string
  /** The consent version agreed to. */
  consent: number
  now: number
  /** The current repository's codebase bucket key (core/codebase.ts codebaseKey), or null. */
  codebase: string | null
  /** The oldest start (ms) the conversations were read from: a week that began before it is only partly covered and is left out. */
  since?: number
  /** Weeks already sent, left out unless `again`. */
  sent?: readonly string[]
  again?: boolean
  rand?: () => number
}

/** The ISO weeks that can be shared at `now`: 1 to 12 weeks before the current one, newest first, with the start of each (ms, Monday UTC). */
export function historyWeeks(now: number): { week: string; start: number }[] {
  const out: { week: string; start: number }[] = []
  for (let i = 1; i <= HISTORY_WEEKS; i++) {
    const t = now - i * WEEK
    const d = new Date(t)
    d.setUTCHours(0, 0, 0, 0)
    d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7))
    out.push({ week: isoWeek(t), start: d.getTime() })
  }
  return out
}

type Rows<T> = Map<string, T>

/**
 * One contribution per shareable past week from the replayed tasks: provider cells (`provider/model/effort`
 * by kind of work) and slice cells (tool `claude-code`, and its codebase bucket for this repository
 * only), each with `wk` (the week's tasks, good, bad), size bands, checks and commits; no `undo`, no
 * `exp`. Also request bands per model, kind of work and size (`est`, without accuracy: no estimate
 * was shown then), from every task that was not a short turn, whatever its outcome. Capped, noised
 * and kept within the body budget like the weekly counts. Pure.
 */
export function buildHistory(inputs: readonly HistoryInput[], o: HistoryOptions): HistoryDraft {
  const rand = o.rand ?? Math.random
  const allowed = new Map(historyWeeks(o.now).map((w) => [w.week, w.start]))
  const sent = new Set(o.again ? [] : o.sent ?? [])
  const skipped: HistorySkips = { short: 0, unknownEffort: 0, unknownModel: 0, unknownOutcome: 0, outOfRange: 0, alreadySent: 0 }
  const sentBefore = new Set<string>()
  type Week = { providers: Rows<Tally>; slices: Rows<Tally>; tasks: number; est: Map<string, EstTally> }
  const weekOf = (week: string): Week => {
    const w = weeks.get(week) ?? { providers: new Map(), slices: new Map(), tasks: 0, est: new Map() }
    weeks.set(week, w)
    return w
  }
  const weeks = new Map<string, Week>()
  for (const { task: t, here } of inputs) {
    const start = allowed.get(t.week)
    if (start === undefined || (o.since !== undefined && start < o.since)) {
      skipped.outOfRange++
      continue
    }
    if (sent.has(t.week)) {
      skipped.alreadySent++
      sentBefore.add(t.week)
      continue
    }
    if (t.short) {
      skipped.short++
      continue
    }
    // Request bands need no outcome: how many requests the task took, by who ran it.
    const ek = t.model ? estKey(estGroupOf({ provider: providerOfModel(t.model) ?? undefined, model: t.model, chosen: '' }), t.category, t.size) : null
    if (ek && t.requests > 0) {
      const est = weekOf(t.week).est
      const x = est.get(ek) ?? { n: 0, usd: [0, 0, 0], req: [0, 0, 0], r: {} }
      est.set(ek, x)
      x.n++
      const b = requestBand(t.requests)
      x.r[b] = (x.r[b] ?? 0) + 1
    }
    if (t.outcome === 'unknown') {
      skipped.unknownOutcome++
      continue
    }
    if (!t.ran?.effort) {
      skipped.unknownEffort++
      continue
    }
    const provider = t.model ? providerOfModel(t.model) : null
    if (!provider || !t.model) {
      skipped.unknownModel++
      continue
    }
    const key = cellKey(provider, t.model, t.ran.effort)
    if (!knownKey(key) || !CATEGORIES.includes(t.category)) {
      skipped.unknownEffort++
      continue
    }
    const bad = t.outcome === 'bad' || t.signals.escalations > 0
    const w = weekOf(t.week)
    w.tasks++
    const bump = (rows: Rows<Tally>, id: string) => {
      const x = rows.get(id) ?? emptyTally()
      rows.set(id, x)
      x.tasks++
      if (bad) x.bad++
      else x.good++
      const tb = tokenBand(t.tokens.input + t.tokens.output + t.tokens.cacheRead + t.tokens.cacheWrite)
      x.tok[tb] = (x.tok[tb] ?? 0) + 1
      const mb = minuteBand(Math.max(0, t.minutes) || 0)
      x.min[mb] = (x.min[mb] ?? 0) + 1
      if (t.signals.checksPassedAtEnd === true) x.pass++
      if (t.signals.checksPassedAtEnd === false) x.fail++
      if (t.signals.committed) x.com++
    }
    bump(w.providers, JSON.stringify([key, t.category]))
    for (const sk of sliceKeysFor({ tool: 'claude-code', codebase: here ? o.codebase : null })) bump(w.slices, JSON.stringify([sk, key, t.category]))
  }
  const bodies: Contribution[] = []
  const summary: HistorySummary = { weeks: [], tasks: 0, requestTasks: 0, cells: 0, skipped, sentBefore: [...sentBefore].sort() }
  // The cell as the weekly counts make it, with the weekly counts also as its n, good and bad (history has no cumulative counts).
  const cellOf = (t: Tally): Cell | null => {
    const ev = evidenceOf(t, rand)
    return ev?.wk ? { n: ev.wk.n, good: ev.wk.good, bad: ev.wk.bad, ...ev } : null
  }
  for (const [week, w] of [...weeks].sort((a, b) => a[0].localeCompare(b[0]))) {
    const providers: NonNullable<Contribution['providers']> = {}
    const slices: NonNullable<Contribution['slices']> = {}
    const most = <T extends Tally>(rows: Rows<T>, limit: number) => [...rows].sort((a, b) => b[1].tasks - a[1].tasks || a[0].localeCompare(b[0])).slice(0, limit)
    for (const [id, t] of most(w.providers, PROVIDER_CELL_LIMIT)) {
      const [key, category] = JSON.parse(id) as [string, Category]
      const cell = cellOf(t)
      if (cell) (providers[key] ??= {})[category] = cell
    }
    for (const [id, t] of most(w.slices, SLICE_CELL_LIMIT)) {
      const [sk, key, category] = JSON.parse(id) as [string, string, Category]
      const cell = cellOf(t)
      if (cell) ((slices[sk] ??= {})[key] ??= {})[category] = cell
    }
    const est = estCells(w.est, rand)
    if (!Object.keys(providers).length && !Object.keys(slices).length && !Object.keys(est).length) continue
    const body = withinBudget({ schema: COMMUNITY_SCHEMA, install: o.install, week, version: o.version.slice(0, 20), data: o.data.slice(0, 20), cats: {}, format: CONTRIBUTION_FORMAT, consent: o.consent, source: 'history', providers, ...(Object.keys(slices).length ? { slices } : {}), ...(Object.keys(est).length ? { est } : {}) })
    // Never send what the service would refuse.
    if (!validContribution(body)) continue
    bodies.push(body)
    summary.weeks.push(week)
    summary.tasks += w.tasks
    summary.requestTasks += [...w.est.values()].reduce((n, x) => n + x.n, 0)
    summary.cells += w.providers.size + w.slices.size + Object.keys(est).length
  }
  return { bodies, summary }
}

/** What stops history sharing, or null when it may go ahead. Never asks: a yes is the person's own, through /mancer share on. */
export function historyShareBlock(o: { consent: Consent; version: number; setting: 'ask' | 'share' | 'off'; url: string }): string | null {
  if (o.setting === 'off') return 'Sharing is turned off by the plugin setting "community": "off". Nothing was built or sent.'
  if (o.consent !== 'yes') return 'Sharing past history needs your yes to weekly sharing first. Read the wording with /mancer share, and say yes with /mancer share on. Nothing was built or sent.'
  if (o.version < CONSENT_VERSION) return 'The wording of sharing has changed since your yes, so nothing is sent until you say yes again: /mancer share shows the wording, /mancer share on agrees to it. Nothing was built or sent.'
  if (!o.url) return 'The community service is not live yet, so there is nowhere to send history. Nothing was built or sent.'
  return null
}


/** The plain summary shown above the bodies in the preview. */
export function historySummaryText(s: HistorySummary): string[] {
  const lines = [s.weeks.length ? `${plural(s.weeks.length, 'week')} (${s.weeks[0]}${s.weeks.length > 1 ? ` to ${s.weeks[s.weeks.length - 1]}` : ''}), ${plural(s.tasks, 'task')} with an outcome, request counts of ${plural(s.requestTasks, 'task')}, in ${plural(s.cells, 'cell')}.` : 'Nothing to send: no past week has tasks that can be shared.']
  const k = s.skipped
  const why: string[] = []
  if (k.short) why.push(`${plural(k.short, 'short task')} (under 8 requests)`)
  if (k.unknownEffort) why.push(`${plural(k.unknownEffort, 'task')} whose effort the conversation did not record (never guessed)`)
  if (k.unknownModel) why.push(`${plural(k.unknownModel, 'task')} on a model not in ModelMancer's tables`)
  if (k.unknownOutcome) why.push(`${plural(k.unknownOutcome, 'task')} with no clear outcome`)
  if (k.outOfRange) why.push(`${plural(k.outOfRange, 'task')} outside the weeks that can be shared (this week, older than 12 weeks, or a week the days read only partly cover)`)
  if (k.alreadySent) why.push(`${plural(k.alreadySent, 'task')} in weeks already sent`)
  lines.push(why.length ? `Skipped: ${why.join('; ')}.` : 'Skipped: nothing.')
  if (s.sentBefore.length) lines.push(`Already sent, left out: ${s.sentBefore.join(', ')} (add --again to send them again; the service keeps one row per week, so a resend replaces).`)
  return lines
}

/** What `/mancer replay share preview` shows: the summary, then the exact JSON bodies that `send` posts, one per week. */
export function historyPreviewText(d: HistoryDraft, read: { scope: string; days: number; partial: boolean; again: boolean }): string {
  const out = [`This is exactly what ModelMancer would send as your history summary (${read.scope}, last ${read.days} days read; numbers have noise added on this device). Nothing is sent by this preview.`, ...historySummaryText(d.summary)]
  if (read.partial) out.push('Some conversations were left out by the read limits, so the oldest weeks may be incomplete.')
  if (!d.bodies.length) return out.join('\n')
  out.push('```json', JSON.stringify(d.bodies, null, 2), '```')
  out.push('One body per week, marked source "history" so the service keeps it apart from live data and the community starting points. Per cell: wk is that week\'s tasks (n, good, bad), tok and min tasks per size band (as in /mancer share preview), chk tasks whose checks passed or failed at the end, com tasks that ended in a commit. est is per model, kind of work and size: n tasks and r tasks per request band (r0 under 4, r1 4-7, r2 8-15, r3 16-31, r4 32-63, r5 64-127, r6 128 or more), from every task that was not a short turn, whatever its outcome. consent is the version of the sharing text you agreed to.')
  out.push(`To send exactly these: /mancer replay share send${read.again ? ' --again' : ''} (with the same days${read.scope === 'all projects' ? ' and all' : ''}). Weeks sent are remembered here and not sent twice unless you add --again.`)
  return out.join('\n')
}
