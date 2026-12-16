// Text for the person: receipts (feature), forecasts (feature), status, learned rules, the
// m:wrong feedback issue (feature) and the export of learned settings. Pure formatting.

import type { Advice } from './advice'
import { describeLearned, type Learned } from './learn'
import { DATA_AS_OF } from './models'
import type { ReplaySummary } from './replay'
import type { Fit, Forecast, Receipt, State } from './session'
import { type Rates, riskWords } from './ledger'
import { isShortTurn, taskCost } from './estimate'
import { aboutUsd, AT_API_PRICES, cap, kindLabel, kindName, localTime, OUTCOME_WORDS, pctText, pctWords, pickLabel, plural, usd, weekdayTime } from './words'

const k = (n: number) => (n >= 1000 ? `${Math.round(n / 1000)}k` : String(n))

/** One line of the decision log: numbers and labels, never prompt text. */
export interface LogEntry {
  at: number
  repo: string
  event: string
  detail: string
  /** How many times in a row this same line happened (absent: once). */
  n?: number
}

/** What a log line is about, in words: its stored event names are for the code. */
const LOG_WORDS: Record<string, string> = { step: 'request', second: 'reading', agent: 'helper', brief: 'helper', rework: 'fixed again', nudge: 'tip', wrong: 'your report', community: 'sharing', policy: 'delegation' }

/** The last lines of the decision log, as /mancer log shows them. */
export function logText(log: readonly LogEntry[], count = 25): string {
  const lines = log.slice(-count).map((l) => `${localTime(l.at).slice(5)} ${LOG_WORDS[l.event] ?? l.event}: ${logDetail(l.detail)}${l.n && l.n > 1 ? ` (×${l.n})` : ''}`)
  return lines.join('\n') || 'The log is empty: ModelMancer has not decided anything yet.'
}
/** Picks and kinds of work in a log line as everywhere else ("opus high" → "Opus high"); ids and the rest stay. */
const logDetail = (x: string) =>
  x
    .replace(/(?<![\w./\\-])(haiku|sonnet|opus|fable)(?= (?:low|medium|high|xhigh|max|-)(?:\s|$))/g, (t) => cap(t))
    // Only as a field of its own: a file or folder may be named so.
    .replace(/(?<![\w./\\-])(small-edit|long-context)(?![\w/\\-]|\.\w)/g, (t) => kindName(t))
    .replace(/ · good · /, ` · ${OUTCOME_WORDS.good} · `)
    .replace(/ · bad · /, ` · ${OUTCOME_WORDS.bad} · `)
    .replace(/ · unknown · /, ` · ${OUTCOME_WORDS.unknown} · `)

/** The whole log keeps this many lines. */
export const LOG_LIMIT = 300
/**
 * Per-request `step` lines are the noisy ones: one for every request that was changed. They get a
 * separate, smaller cap so a busy session cannot push task and shift decisions out of the log.
 */
export const STEP_LOG_LIMIT = 100

/**
 * Adds a line to the log. A `step` line identical to the one just before it (same repo, same
 * words) is merged into it with a count instead of added; beyond STEP_LOG_LIMIT the oldest step
 * lines go first, then the oldest of anything past LOG_LIMIT. The log stays bounded.
 */
export function appendLog(log: readonly LogEntry[], entry: LogEntry): LogEntry[] {
  const last = log[log.length - 1]
  if (entry.event === 'step' && last && last.event === 'step' && last.repo === entry.repo && last.detail === entry.detail) {
    return [...log.slice(0, -1), { ...last, at: entry.at, n: (last.n ?? 1) + 1 }]
  }
  let out = [...log, entry]
  let extra = out.filter((l) => l.event === 'step').length - STEP_LOG_LIMIT
  if (extra > 0) out = out.filter((l) => l.event !== 'step' || extra-- <= 0)
  return out.slice(-LOG_LIMIT)
}

/** One receipt in plain lines. `costs` false: a tool that sees no token counts (its tokens and cost are not shown). */
/** A pick as stored ("opus high") as people read it ("Opus high"); another provider's model id stays as it is. */
const claudeLabel = (x: string) => (/^(haiku|sonnet|opus|fable)\b/.test(x) ? cap(x) : x)

export function receiptText(r: Receipt, costs = true): string {
  const u = r.usage
  const lines = [
    `Task ${r.id} · ${kindLabel(r.category, r.reasons)} · ${r.reasons.join(', ')}`,
    `  ${r.observed ? 'ran on your setting' : 'model'}: ${claudeLabel(r.observed ? r.baseline || r.chosen : r.chosen)}${r.escalations ? (r.observed ? ` · would have raised it ${plural(r.escalations, 'time')}` : ` · raised ${plural(r.escalations, 'time')} during the task`) : ''} · ${OUTCOME_WORDS[r.outcome]}`,
    costs ? `  ${plural(u.requests, 'request')} · ${k(u.input + u.cacheRead + u.cacheWrite)} tokens read, ${k(u.output)} written · ${aboutUsd(u.usd)} at API prices` : `  ${plural(u.requests, 'request')} · tokens and cost not known here`,
  ]
  if (r.observed) lines.push(`  ModelMancer only watched: its pick, ${claudeLabel(r.chosen)}, would have cost ${aboutUsd((r.pickUsd ?? u.usd) + (r.helperUsd ?? 0))} ${AT_API_PRICES}`)
  if (r.trial) lines.push('  a trial: started one step cheaper than usual, to see whether that is enough')
  if (r.redoes) lines.push(`  fixed files of task ${r.redoes.id}`)
  if (r.short) lines.push('  short turn: kept here, not used for learning or estimates')
  if (r.helperUsd) lines.push(`  helper agents: ${aboutUsd(r.helperUsd)} more at API prices`)
  if (r.rival) lines.push(`  alternative considered: ${r.rival}`)
  if (typeof r.percentUsed === 'number') lines.push(`  weekly limit used by this task: about ${pctText(r.percentUsed)} (from its cost and the rate measured on this computer)`)
  else if (r.quotaUsed !== null) lines.push(`  the weekly limit moved ${r.quotaUsed.toFixed(1)} points while it ran (other sessions included; no rate measured yet)`)
  if (r.billing) lines.push(`  paid from: ${r.billing === 'plan' ? 'your plan\'s included usage' : r.billing === 'credits' ? 'usage credits, at API rates' : 'API or cloud billing, per token'}`)
  return lines.join('\n')
}

/** `risk`: how likely the window runs out before it resets (core/ledger.ts weeklyRisk), where it is known. */
export function forecastText(f: Forecast | null, now: number, risk: number | null = null): string {
  if (!f) return 'Forecast: not enough usage readings yet (needs a subscription and about 15 minutes of activity).'
  const when = (t: number) => {
    const days = Math.round((t - now) / 86400_000)
    return `${weekdayTime(t)}${days >= 1 ? ` (in ${days} day${days > 1 ? 's' : ''})` : ''}`
  }
  const name = f.window === 'weekly' ? 'weekly limit' : '5-hour limit'
  if (f.used >= 100) return `Forecast: ${name} used up${f.resetsAt ? `; it resets ${when(f.resetsAt)}` : ''}.`
  const chance = risk === null ? '' : ` Risk of running out before it resets, going by your last days: ${riskWords(risk)}.`
  if (f.runsOutAt) return `Forecast: ${name} ${f.used.toFixed(0)}% used, +${f.perHour.toFixed(1)}%/hour → runs out ${when(f.runsOutAt)}${f.resetsAt ? `, resets ${when(f.resetsAt)}` : ''}.${chance}`
  return `Forecast: ${name} ${f.used.toFixed(0)}% used; at this pace it lasts until it resets${f.resetsAt ? ` ${when(f.resetsAt)}` : ''}.${chance}`
}

/** `cost`: what the whole task should cost as it stands (core/session-fit.ts fitCheck), as the status line and /mancer fit give it. */
export function statusText(s: State, line: string | null, extra: string[] = [], cost: readonly [number, number] | null = s.task?.fitAtStart?.usd ?? null): string {
  const t = s.task
  const out = [line ?? 'ModelMancer is off for this session.']
  const mode = s.mode === 'on' ? 'on (it picks the model and effort)' : s.mode === 'observe' ? 'watching (it shows its picks and changes nothing)' : 'off'
  const pinned = [s.pinTier ? cap(s.pinTier) : '', s.pinEffort ?? ''].filter(Boolean).join(' ')
  out.push(`mode: ${mode}${pinned ? ` · you pinned ${pinned} (m:auto hands it back)` : ''}`)
  if (t) {
    out.push(`task ${t.id}: ${kindLabel(t.category, t.read.reasons)}${t.phase === 'plan' ? ' (planning)' : ''} · ${t.read.reasons.join(', ')}`)
    // One amount for the task, the one the status line and the fit check give; the next best is compared, not priced again.
    if (t.choice) out.push(`${s.mode === 'on' ? 'pick' : 'would pick'} for this task: ${pickLabel(t.choice.tier, t.choice.effort)}${t.rival ? ` · next best: ${pickLabel(t.rival.tier, t.rival.effort)}, ${t.choice.cost > 0 ? `costs ${pctWords(t.rival.cost, t.choice.cost)}` : 'costs about the same'}` : ''}`)
    if (t.choice && s.messageEffort && s.messageEffort !== t.choice.effort && !s.pinEffort) out.push('this message only: less effort, because it asks how things stand')
    else if (t.choice && s.messageEffortDelta < 0 && !s.pinEffort) out.push('this message only: one step less effort, because it is a quick reply')
    const est = cost
    if (est && est[0] > 0) out.push(`expected cost of the whole task: ${aboutUsd(est[0])}, seldom over ${usd(est[1])}, ${AT_API_PRICES}`)
    if (t.pathLabels.length) out.push(`touching: ${t.pathLabels.join(', ')}`)
    if (t.escalations) out.push(`raised during the task: ${plural(t.escalations, 'time')}`)
  }
  out.push(`conversation so far: ${k(s.contextTokens)} tokens, sent again with each request${s.unavailable.length ? ` · not available here: ${s.unavailable.map(cap).join(', ')}` : ''}`)
  return [...out, ...extra].join('\n')
}

export function learnedText(l: Learned, repo: string, advice?: Advice | null): string {
  return [
    'What ModelMancer has learned here:',
    ...describeLearned(l, repo).map((x) => `  ${x}`),
    ...(advice?.explain.length ? ['From ModelMancer Pro:', ...advice.explain.map((x) => `  ${x}`)] : []),
    'Reset with /mancer forget.',
  ].join('\n')
}

/** m:wrong: a ready-to-file issue with no prompt text, code, paths or repo names. */
export function wrongIssue(s: State, note: string, version: string): string {
  const t = s.task
  return [
    '### ModelMancer picked the wrong model',
    '',
    `- ModelMancer ${version}, model data ${DATA_AS_OF}`,
    `- category: ${t?.category ?? 'none'} · phase: ${t?.phase ?? '-'}`,
    `- signals: ${t?.read.reasons.join(', ') ?? '-'}`,
    `- chose: ${t?.choice ? `${t.choice.tier} ${t.choice.effort}` : 'unchanged'} · escalations: ${t?.escalations ?? 0}`,
    `- file risk: ${t?.pathRisk ?? '-'} (${t?.pathLabels.join(', ') || 'none'})`,
    `- what would have been right / note: ${note || '(none given)'}`,
    '',
    '_Only the note above is your own text: no prompt text, code, file paths or repository names are included._',
  ].join('\n')
}

/** /mancer export: learned settings as JSON, with no prompt text (vocabulary is hashed). */
export function exportLearned(l: Learned, version: string): string {
  const starts: Record<string, unknown> = {}
  let i = 0
  const repoIds = new Map<string, string>()
  for (const [key, v] of Object.entries(l.starts)) {
    const [repo = '', category = ''] = key.split('|')
    if (!repoIds.has(repo)) repoIds.set(repo, `repo${++i}`)
    starts[`${repoIds.get(repo)}|${category}`] = { shift: v.shift, evidence: v.byShift }
  }
  return JSON.stringify({ modelmancer: version, data: DATA_AS_OF, starts, vocabularyCorrections: l.vocabUpdates }, null, 2)
}

export function fitText(f: Fit, now: number, verbose = false): string | null {
  const pct = (n: number) => (n < 1 ? n.toFixed(1) : Math.round(n).toString())
  const when = (iso?: string) => {
    if (!iso) return ''
    const t = Date.parse(iso)
    const mins = Math.round((t - now) / 60_000)
    return mins < 90 ? ` (resets in ${mins} min)` : ` (resets ${weekdayTime(t)})`
  }
  const from = f.similar ? `from ${f.similar} similar past tasks` : ''
  const money = f.usd ? `${aboutUsd(f.usd[0])}, seldom over ${usd(f.usd[1])}, ${AT_API_PRICES}${from ? ` (${from})` : ''}` : null
  // Requests like it often stay a quick answer, and nothing in the words tells: both cases are said.
  const quick = f.quick ? ` If it stays a quick answer, as about ${Math.round(f.quick.share * 10)} in 10 like it do, it costs ${aboutUsd(f.quick.usd)}.` : ''
  const fresh = f.freshSaving ? ` A fresh session (/mancer handoff) would make it about ${Math.round(f.freshSaving * 100)}% cheaper.` : ''
  if (f.verdict === 'unknown') return verbose ? `Fit check: ${money ? `the whole task should cost ${money}; ` : ''}${f.basis}.${quick}${fresh}` : null
  if (f.verdict === 'fits' && !verbose) return null
  const need = f.need ? `~${pct(f.need[0])}–${pct(f.need[1])}% of the weekly limit` : 'unknown'
  const left = [f.weeklyLeft !== null ? `${pct(f.weeklyLeft)}% weekly left${when(f.resetsAt.weekly)}` : '', f.fiveHourLeft !== null ? `${pct(f.fiveHourLeft)}% of the 5-hour window left${when(f.resetsAt.fiveHour)}` : ''].filter(Boolean).join(', ')
  const head = f.verdict === 'fits' ? '✅ Fits' : f.verdict === 'tight' ? '⚠️ Tight' : '⛔ Probably won\'t fit'
  const tip = f.verdict === 'wont-fit' ? ' Options: wait for the reset, delegate reading and test runs to cheaper helpers, or split the task.' : f.verdict === 'tight' ? ' Consider cheaper helpers for the routine parts.' : ''
  return `ModelMancer fit check: ${head}: this task should need ${need}; you have ${left}. Based on ${f.basis}${from ? `, blended with ${f.similar} similar past tasks` : ''}.${quick}${tip}${fresh}`
}

/** How many recent real tasks the accuracy report looks at. */
export const ACCURACY_TASKS = 30

/**
 * How the estimates did and what the limit rate rests on, for /mancer fit: of the last real tasks
 * (not short turns) with an estimate, how many cost more than the high figure (target: about 1 in
 * 5) and more than the typical one (about half).
 */
export function accuracyText(receipts: readonly Receipt[], rates: Rates | null, now: number): string {
  const real = receipts.filter((r) => !(r.short ?? isShortTurn(r.usage.requests)) && r.predictedUsd && r.predictedUsd[0] > 0).slice(-ACCURACY_TASKS)
  const lines: string[] = []
  if (real.length >= 5) {
    const overHigh = real.filter((r) => taskCost(r) > r.predictedUsd![1]).length
    const overTyp = real.filter((r) => taskCost(r) > r.predictedUsd![0]).length
    lines.push(`Estimate accuracy, last ${real.length} real tasks: cost went over the high figure in ${overHigh} (target about ${Math.round(real.length * 0.2)}) and over the typical figure in ${overTyp} (target about ${Math.round(real.length / 2)}). The ranges adjust after every task.`)
  } else lines.push(`Estimate accuracy: ${real.length} real ${real.length === 1 ? 'task' : 'tasks'} with an estimate so far; a score shows from 5.`)
  const pctOf = (x: number) => (x < 0.1 ? x.toFixed(3) : x.toFixed(2))
  if (rates?.weekly && rates.start) {
    const tiers = Object.entries(rates.byTier).map(([t, r]) => `${t} ${pctOf(r!.perUsd)}%`)
    lines.push(`How fast tasks use your weekly limit: not measured on this computer yet; until it is, estimates use about ${pctOf(rates.weekly.perUsd)}% of the weekly limit per dollar, from ${rates.start.installs} installs on your plan${tiers.length ? `; by model: ${tiers.join(', ')}` : ''}.`)
  } else if (rates?.weekly) {
    const days = rates.since !== null ? Math.max(1, Math.round((now - rates.since) / 86_400_000)) : 0
    const tiers = Object.entries(rates.byTier).map(([t, r]) => `${t} ${pctOf(r!.perUsd)}%`)
    lines.push(`How fast tasks use your weekly limit: about ${pctOf(rates.weekly.perUsd)}% per dollar at API prices, measured on this computer (${Math.round(rates.weekly.points)} points, $${rates.weekly.usd.toFixed(0)}, ${days} ${days === 1 ? 'day' : 'days'})${tiers.length ? `; by model: ${tiers.join(', ')}` : ''}.`)
  } else lines.push('How fast tasks use your weekly limit: not measured yet. It needs about a day of work on a Claude subscription.')
  if (rates && rates.other >= 1) lines.push(`${Math.round(rates.other)} weekly ${Math.round(rates.other) === 1 ? 'point' : 'points'} moved while nothing was spent here (claude.ai or another computer) and ${Math.round(rates.other) === 1 ? 'was' : 'were'} left out.`)
  return lines.join('\n')
}

// ---------------------------------------------------------------------------------------------
// Weekly report (feature): what the week cost against the person's own setting, and why

/** Monday 00:00 of the week holding `t`, in the person's own time zone (`back`: so many weeks earlier). */
export function weekStart(t: number, back = 0): number {
  const d = new Date(t)
  d.setHours(0, 0, 0, 0)
  // By the calendar, not by hours: a week with a clock change has 167 or 169.
  d.setDate(d.getDate() - ((d.getDay() + 6) % 7) - 7 * back)
  // Where the clocks change at midnight, the day it lands on can begin at another hour.
  d.setHours(0, 0, 0, 0)
  return d.getTime()
}

export interface WeekSums {
  tasks: number
  usd: number
  baselineUsd: number
  raised: { n: number; usd: number; by: Record<string, number> }
  lowered: { n: number; usd: number }
  good: number
  bad: number
  unknown: number
  helperUsd: number
  /** Tokens re-read from the conversation's cache, and all tokens. */
  cacheRead: number
  tokens: number
  /** Requests answered: what a conversation's size is worked out from. */
  requests: number
  stretched: number
  feedback: number
  /**
   * Tasks ModelMancer only watched (observe mode): they ran on the person's own setting, so they
   * count in usd and baselineUsd alike; pickUsd is what its picks would have cost.
   */
  observed: { n: number; usd: number; pickUsd: number }
  /**
   * Work done again: tasks that fixed the files of an earlier task that ran cheaper than the person's
   * own setting. The setting might not have needed them, so they count as spent and get no baseline:
   * a saving is what is left after them. Fixes after other tasks count as ordinary work.
   */
  redone: { n: number; usd: number }
  /** Trials of a cheaper start, and how many of them went well or badly. */
  trials: { n: number; good: number; bad: number }
  /** What each kind of work cost. */
  byKind: Record<string, number>
  /** Tasks per kind of work whose start was not enough: raised on the way, or too weak in the person's own words. */
  stronger: Record<string, number>
  /** Tasks the person called stronger than needed. */
  overdone: number
}

/** "5 went well · 1 went badly · 3 no clear outcome (1 found later) · 2 rated by you". */
export function outcomeLine(s: Pick<WeekSums, 'good' | 'bad' | 'unknown' | 'feedback'>, rework?: number): string {
  return `${s.good} ${OUTCOME_WORDS.good} · ${s.bad} ${OUTCOME_WORDS.bad}${rework ? ` (${rework} found later)` : ''} · ${s.unknown} ${OUTCOME_WORDS.unknown}${s.feedback ? ` · ${s.feedback} rated by you` : ''}`
}

/**
 * The cost line of a week: "12 tasks · $4.20 at API prices · on your own setting ≈ $5.10 (−18%)". A
 * week ModelMancer only watched says what its picks would have cost instead; a mixed week says both.
 */
export function costLine(s: WeekSums): string[] {
  const applied = s.tasks - s.observed.n
  const watched = s.observed.n
    ? `ModelMancer only watched ${s.observed.n === s.tasks ? 'these' : plural(s.observed.n, 'task')}: they ran on your own setting${s.observed.n === s.tasks ? '' : ` (${usd(s.observed.usd)})`}; its picks would have cost ${aboutUsd(s.observed.pickUsd)}, ${than(s.observed.pickUsd, s.observed.usd)} what ran`
    : null
  if (!applied) return [`${plural(s.tasks, 'task')} · ${usd(s.usd)} ${AT_API_PRICES}`, watched!]
  const base = s.baselineUsd - s.observed.usd
  const spent = s.usd - s.observed.usd
  const against = !s.redone.n ? `${than(spent, base)} your own setting (${aboutUsd(base)})`
    : base < 0.005 ? `all for fixing earlier cheaper work, so it comes off what that saved`
    : `${than(spent, base)} your own setting (${aboutUsd(base)}), with ${usd(s.redone.usd)} for fixing earlier cheaper work counted against it`
  const main = `${plural(s.observed.n ? applied : s.tasks, 'task')}${s.observed.n ? ' with its picks' : ''} · ${usd(spent)} ${AT_API_PRICES} · ${against}`
  return watched ? [main, watched] : [main]
}

/** Sums of the receipts that ended in [from, to). Short turns count for cost, not for outcomes. */
export function weekSums(receipts: readonly Receipt[], from: number, to: number): WeekSums {
  const s: WeekSums = { tasks: 0, usd: 0, baselineUsd: 0, raised: { n: 0, usd: 0, by: {} }, lowered: { n: 0, usd: 0 }, good: 0, bad: 0, unknown: 0, helperUsd: 0, cacheRead: 0, tokens: 0, requests: 0, stretched: 0, feedback: 0, observed: { n: 0, usd: 0, pickUsd: 0 }, redone: { n: 0, usd: 0 }, trials: { n: 0, good: 0, bad: 0 }, byKind: {}, stronger: {}, overdone: 0 }
  for (const r of receipts) {
    if (r.endedAt < from || r.endedAt >= to) continue
    const cost = r.usage.usd + (r.helperUsd ?? 0)
    s.tasks += 1
    s.usd += cost
    s.byKind[r.category] = (s.byKind[r.category] ?? 0) + cost
    // Watched: its pick did not run, so nothing says whether it was enough.
    if (!r.observed) {
      if (r.escalations > 0 || r.feedbackWhy === 'too-weak') s.stronger[r.category] = (s.stronger[r.category] ?? 0) + 1
      if (r.feedbackWhy === 'too-costly') s.overdone += 1
    }
    // Without a baseline (nothing was changed or nothing was spent) the task cost what the setting would have.
    // Watched (observe mode): it ran on the person's own setting, so that is the baseline, whatever an
    // older receipt stored (before 0.5.6 a watched task's baseline was scaled the wrong way).
    const base = r.observed ? cost : (Number.isFinite(r.baselineUsd) && r.baselineUsd > 0 ? r.baselineUsd : r.usage.usd) + (r.helperUsd ?? 0)
    const redone = !r.observed && !!r.redoes && ranCheaper(receipts, r)
    s.baselineUsd += redone ? 0 : base
    if (redone) {
      s.redone.n += 1
      s.redone.usd += cost
    }
    if (r.observed) {
      s.observed.n += 1
      s.observed.usd += cost
      s.observed.pickUsd += (Number.isFinite(r.pickUsd) ? r.pickUsd! : r.usage.usd) + (r.helperUsd ?? 0)
    }
    const diff = r.observed || redone ? 0 : cost - base
    if (diff > 0.005) {
      s.raised.n += 1
      s.raised.usd += diff
      s.raised.by[r.category] = (s.raised.by[r.category] ?? 0) + 1
    } else if (diff < -0.005) {
      s.lowered.n += 1
      s.lowered.usd += -diff
    }
    if (!r.short || r.outcome === 'bad') s[r.outcome] += 1
    s.helperUsd += r.helperUsd ?? 0
    s.cacheRead += r.usage.cacheRead
    s.requests += r.usage.requests
    s.tokens += r.usage.input + r.usage.output + r.usage.cacheRead + r.usage.cacheWrite
    if (r.stretched) s.stretched += 1
    if (r.trial) {
      s.trials.n += 1
      if (r.outcome !== 'unknown') s.trials[r.outcome] += 1
    }
    if (r.feedback) s.feedback += 1
  }
  return s
}

/** Whether the task that `r` had to fix ran cheaper than the person's own setting would have. Not known any more: no. */
function ranCheaper(receipts: readonly Receipt[], r: Receipt): boolean {
  const e = receipts.find((x) => x.id === r.redoes!.id && x.endedAt === r.redoes!.endedAt && x.repo === r.repo)
  return !!e && !e.observed && Number.isFinite(e.baselineUsd) && e.baselineUsd - e.usage.usd > 0.005
}

const pct = (a: number, b: number) => (b > 0 ? Math.round((a / b) * 100) : 0)
/** "12% less than", "8% more than" or "about the same as": a cost against another, in words. */
const than = (a: number, b: number) => {
  const w = pctWords(a, b)
  return w === 'about the same' ? 'about the same as' : `${w} than`
}

/** The highest few of a count or a cost per kind of work, as "debugging 3, coding 1". */
const topKinds = (by: Record<string, number>, show: (n: number) => string) =>
  Object.entries(by).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([c, n]) => `${kindName(c)} ${show(n)}`).join(', ')

/** Which work the start was not enough for, and how often it was more than needed. */
function strengthLines(s: WeekSums): string[] {
  const n = Object.values(s.stronger).reduce((a, b) => a + b, 0)
  return [
    ...(n ? [`Needed more than it started with: ${plural(n, 'task')} (${topKinds(s.stronger, String)})`] : []),
    ...(s.overdone ? [`Stronger than needed, you said: ${plural(s.overdone, 'task')}`] : []),
  ]
}

/** The start shifts learning changed from `start` (until `end`), one line each (/mancer week's "Learned this week"). */
export function learnedLines(learned: Learned, start: number, end = Infinity): string[] {
  return Object.entries(learned.starts)
    .filter(([, st]) => st.changedAt >= start && st.changedAt < end && st.why)
    .map(([key, st]) => `${kindName(key.split('|')[1] ?? '')} in ${key.split('|')[0]}: ${st.shift === 0 ? 'back to the usual start' : `starts ${plural(Math.abs(st.shift), 'level')} ${st.shift > 0 ? 'higher' : 'lower'}`} (${st.why})`)
}

/**
 * /mancer week: this week and last week, from the receipts (this machine), with what learning changed.
 * `noCost`: why costs are not known (a tool that sees no token counts): tasks and outcomes only.
 * `last`: all of last week instead, against the week before it.
 */
export function weekReport(receipts: readonly Receipt[], learned: Learned, now: number, opts: { rework?: number; label?: string; noCost?: string; last?: boolean } = {}): string {
  const start = weekStart(now, opts.last ? 1 : 0)
  const end = opts.last ? weekStart(now) : now + 1
  const week = weekSums(receipts, start, end)
  const last = weekSums(receipts, weekStart(now, opts.last ? 2 : 1), start)
  const learnedThen = learnedLines(learned, start, end)
  const learnedHead = `Learned ${opts.last ? 'last' : 'this'} week:`
  const day = (t: number) => new Date(t).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' })
  const out = [`ModelMancer · ${opts.label ?? 'this machine'} · ${opts.last ? `last week, ${day(start)} to ${day(end - 1)}` : `week since ${day(start)}`}`]
  if (!week.tasks) out.push(opts.last ? 'No finished tasks last week.' : 'No finished tasks yet this week.')
  else if (opts.noCost) {
    out.push(`${plural(week.tasks, 'task')} (costs not known: ${opts.noCost})`)
    out.push(`Outcomes: ${outcomeLine(week, opts.rework)}`, ...strengthLines(week))
    if (learnedThen.length) out.push(learnedHead, ...learnedThen.slice(0, 5).map((l) => `  ${l}`))
  } else {
    out.push(...costLine(week))
    if (week.raised.n) {
      out.push(`Raised for quality: ${plural(week.raised.n, 'task')} (+${usd(week.raised.usd)}): ${topKinds(week.raised.by, String)}`)
    }
    if (week.lowered.n) out.push(`Run cheaper: ${plural(week.lowered.n, 'task')} (−${usd(week.lowered.usd)})${week.stretched ? `, ${week.stretched} in stretch mode` : ''}`)
    if (week.redone.n) out.push(`Done again: ${plural(week.redone.n, 'task')} (${usd(week.redone.usd)}) fixed files of earlier tasks that had run cheaper`)
    if (week.trials.n) out.push(`Tried a cheaper start: ${plural(week.trials.n, 'task')} (${week.trials.good} ${OUTCOME_WORDS.good}, ${week.trials.bad} ${OUTCOME_WORDS.bad})`)
    out.push(`Outcomes: ${outcomeLine(week, opts.rework)}`, ...strengthLines(week))
    if (learnedThen.length) out.push(learnedHead, ...learnedThen.slice(0, 5).map((l) => `  ${l}`))
    if (Object.keys(week.byKind).length > 1 && week.usd >= 0.01) out.push(`Most was spent on: ${topKinds(week.byKind, usd)}`)
    const reread = pct(week.cacheRead, week.tokens)
    const helpers = pct(week.helperUsd, week.usd)
    out.push(`Where it went: ${reread}% of tokens were the conversation being re-read${helpers ? ` · helper agents ${helpers}% of cost` : ''}`)
    // Only where conversations really are long: some re-reading is part of every one.
    if (reread >= 90 && week.cacheRead / Math.max(1, week.requests) >= LONG_CONVERSATION) out.push('Tip: start unrelated tasks in a fresh session (/mancer handoff writes a summary to paste); long conversations cost the most.')
  }
  if (last.tasks) {
    const lastCost = opts.noCost
      ? ''
      : last.observed.n === last.tasks
        ? ` · ${usd(last.usd)} on your own setting, its picks ${aboutUsd(last.observed.pickUsd)}`
        : ` · ${usd(last.usd)} · ${than(last.usd, last.baselineUsd)} your own setting (${aboutUsd(last.baselineUsd)})`
    out.push(`${opts.last ? 'The week before' : 'Last week'}: ${plural(last.tasks, 'task')}${lastCost} · ${last.good} ${OUTCOME_WORDS.good} · ${last.bad} ${OUTCOME_WORDS.bad}`)
  }
  return out.join('\n')
}

/** Re-read tokens per request from which a week's conversations count as long. */
const LONG_CONVERSATION = 100_000

/** The short Monday note about last week, or null when last week had no finished tasks. `costs` false: without them. */
export function weekNote(receipts: readonly Receipt[], now: number, costs = true): string | null {
  const start = weekStart(now)
  const last = weekSums(receipts, weekStart(now, 1), start)
  if (!last.tasks) return null
  const more = topKinds(last.stronger, String)
  const outcomes = `${last.good} ${OUTCOME_WORDS.good}, ${last.bad} ${OUTCOME_WORDS.bad}${more ? `; needed more than it started with: ${more}` : ''}`
  if (!costs) return `ModelMancer last week: ${plural(last.tasks, 'task')}, ${outcomes}. /mancer week last for details.`
  // Watched only: what ran was the person's setting; say what the picks would have cost.
  if (last.observed.n === last.tasks) return `ModelMancer last week (watching only): ${plural(last.tasks, 'task')} on your own setting, ${usd(last.usd)} ${AT_API_PRICES}; its picks would have cost ${aboutUsd(last.observed.pickUsd)}. ${outcomes}. /mancer week last for details.`
  return `ModelMancer last week: ${plural(last.tasks, 'task')}, ${usd(last.usd)} ${AT_API_PRICES} (your own setting ${aboutUsd(last.baselineUsd)}), ${outcomes}. /mancer week last for details.`
}

// ---------------------------------------------------------------------------------------------
// History replay (/mancer replay): what it would have picked against what ran

/** What a replay read, for its header line. */
export interface ReplayRead {
  scope: 'this project' | 'all projects'
  days: number
  conversations: number
  skipped: number
  /** Conversations in the window left out because a cap was reached (200 conversations, 50 MB). */
  leftOut: number
  /** Conversations that could not be read at all. */
  unreadable: number
}

const pickName = (key: string) => {
  const [tier, effort] = key.split(' ')
  return `${cap(tier ?? '')} ${effort === '?' ? '(effort unknown)' : effort ?? ''}`.trim()
}
/** The top one or two `tier effort` of a mix, with their share of requests. */
const mixText = (mix: Record<string, number>) => {
  const total = Object.values(mix).reduce((a, b) => a + b, 0)
  if (!total) return '-'
  return Object.entries(mix)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .filter(([, n], i) => i === 0 || Math.round((n / total) * 100) > 0)
    .slice(0, 2)
    .map(([key, n]) => `${pickName(key)} ${Math.round((n / total) * 100)}%`)
    .join(', ')
}

/** /mancer replay: per kind of work, what ran against what it would have picked. Estimates, said so. */
export function replayText(sum: ReplaySummary, read: ReplayRead): string {
  const out = [`ModelMancer replay · ${read.scope} · last ${read.days} days · local only, nothing sent, no prompt text kept`]
  const notes = [`Read ${plural(read.conversations, 'conversation')}`]
  if (read.skipped) notes.push(`skipped ${plural(read.skipped, 'line')} it could not read`)
  else notes.push('skipped no lines')
  if (read.unreadable) notes.push(`${plural(read.unreadable, 'conversation')} could not be opened`)
  if (read.leftOut) notes.push(`left out ${plural(read.leftOut, 'older conversation')} (at most 200 conversations and 50 MB per run)`)
  out.push(notes.join(', ') + '.')
  if (!sum.tasks) {
    out.push(`No typed requests found in the last ${read.days} days.`)
    return out.join('\n')
  }
  out.push(
    `${plural(sum.tasks, 'task')} (${sum.short} short): ran ${aboutUsd(sum.usdRan)}, its picks ${aboutUsd(sum.usdPick)} (estimate at API prices, ${pctWords(sum.usdPick, sum.usdRan)}). More care on ${sum.more}, lighter on ${sum.lighter}.`,
  )
  out.push('')
  for (const kd of sum.kinds) {
    out.push(`${kindName(kd.category)}: ${plural(kd.tasks, 'task')}${kd.short ? ` (${kd.short} short)` : ''} · more care on ${kd.more}${kd.lighter ? `, lighter on ${kd.lighter}` : ''}`)
    out.push(`  ran ${mixText(kd.ran)} · would pick ${mixText(kd.pick)}`)
    out.push(`  est. ${usd(kd.usdRan)} ran → ${usd(kd.usdPick)} picked`)
  }
  out.push('')
  const foot = ['Estimates: the logged tokens at API prices; the pick re-prices them with its own output per model and effort.']
  if (sum.effortUnknown) foot.push(`Effort is unknown where the log does not record it (${plural(sum.effortUnknown, 'task')}).`)
  if (sum.unpriced) foot.push(`${plural(sum.unpriced, 'answer')} from models without known prices are not counted.`)
  foot.push('In the main conversation it never picks a weaker model than the one that ran; what ran may include ModelMancer\'s own earlier picks.')
  out.push(...foot)
  return out.join('\n')
}
