// What people read about their tasks: the week, receipts, new models, a verdict, the line of a pick.

import { workLabel } from '../cli/route'
import { isoWeek } from '../core/community'
import { emptyLearned, type Learned } from '../core/learn'
import { tierOf } from '../core/models'
import { PROVIDER_IDS, providerModel, type ProviderOutcomes } from '../core/providers'
import { learnedLines, receiptText, weekNote, weekReport, weekStart } from '../core/report'
import { type Receipt, soundReceipt } from '../core/session'
import { currentPicks, modelVerdict, noticeModels as noticeNew, type SeenModels, verdictText } from '../core/verdict'
import { pickLabel } from '../core/words'
import type { AdapterReceipt } from './engine-finish'
import { estimateText, fitNote, type PlanEstimate } from './engine-limits'
import { count, inTool, num, type TurnPick } from './engine-state'

// Reports from the tools' receipts (<tool>-receipts.jsonl), as Claude Code's /mancer week, /mancer
// receipt and its weekly note give them from its own.

/** The tools that write receipts, and their names in reports. */
export const REPORT_TOOLS = ['opencode', 'gemini-cli', 'proxy'] as const

export type ReportTool = (typeof REPORT_TOOLS)[number]

const TOOL_NAME: Record<ReportTool, string> = { opencode: 'OpenCode', 'gemini-cli': 'Gemini CLI', proxy: 'the proxy' }

/** Gemini CLI's hooks see no token counts: its receipts carry none, so its reports show no costs. */
const NO_COST: Partial<Record<ReportTool, string>> = { 'gemini-cli': "Gemini CLI's hooks see no token counts" }

/** Gemini CLI's costs are estimated from the text since receipts carry `estimated`; older ones have none. */
const ESTIMATED = 'costs estimated from the text, about four characters a token'

const costsOf = (tool: ReportTool, list: readonly Receipt[]) => !NO_COST[tool] || list.some((r) => (r as Partial<AdapterReceipt>).estimated)

const OUTCOME_SET = new Set(['good', 'bad', 'unknown'])

/** A stored receipt line, checked to the fields the reports read; anything else is skipped. */
export function validReceipt(x: unknown): AdapterReceipt | null {
  if (typeof x !== 'object' || x === null || Array.isArray(x)) return null
  const r = x as Record<string, any>
  const u = r.usage
  if (!num(r.id) || !num(r.endedAt) || !num(r.startedAt) || typeof r.category !== 'string' || typeof r.chosen !== 'string' || !OUTCOME_SET.has(r.outcome)) return null
  if (typeof u !== 'object' || u === null || !['input', 'output', 'cacheRead', 'cacheWrite', 'usd', 'requests'].every((k) => num(u[k]))) return null
  if (!Array.isArray(r.reasons) || !r.reasons.every((w: unknown) => typeof w === 'string')) return null
  return soundReceipt(r) as AdapterReceipt | null
}

/**
 * `modelmancer week`: Claude Code's weekly report (core/report.ts weekReport) for each tool with tasks
 * this week or last (or the one asked for), then what learning changed (learned.json, shared by them).
 */
export function weekText(byTool: Partial<Record<ReportTool, readonly Receipt[]>>, learned: Learned | null, now: number, only: ReportTool | null = null, lastWeek = false): string {
  const start = weekStart(now, lastWeek ? 1 : 0)
  const out: string[] = []
  for (const tool of only ? [only] : REPORT_TOOLS) {
    const list = (byTool[tool] ?? []).filter((r) => r.endedAt >= weekStart(now, lastWeek ? 2 : 1) && (!lastWeek || r.endedAt < weekStart(now)))
    if (!list.length && !only) continue
    const costs = costsOf(tool, list)
    const label = `${TOOL_NAME[tool]} on this machine${costs && NO_COST[tool] ? ` (${ESTIMATED})` : ''}`
    out.push(inTool(weekReport(list, emptyLearned(), now, { label, ...(lastWeek ? { last: true } : {}), ...(costs ? {} : { noCost: NO_COST[tool] }) }), tool))
  }
  if (!out.length) out.push(`No finished tasks in OpenCode, Gemini CLI or the proxy ${lastWeek ? 'last week or the week before' : 'this week or last'}.`)
  const changes = learned ? learnedLines(learned, start, lastWeek ? weekStart(now) : Infinity) : []
  if (changes.length) out.push([`Learned ${lastWeek ? 'last' : 'this'} week (Claude picks):`, ...changes.slice(0, 5).map((l) => `  ${l}`)].join('\n'))
  return out.join('\n\n')
}

/** `modelmancer receipt`: the last finished tasks (all tools, or one), as /mancer receipt shows them. */
export function receiptsText(list: readonly AdapterReceipt[], count: number, only: ReportTool | null = null): string {
  const mine = list.filter((r) => (REPORT_TOOLS as readonly string[]).includes(r.tool) && (!only || r.tool === only)).sort((a, b) => a.endedAt - b.endedAt).slice(-Math.max(1, Math.min(20, count)))
  if (!mine.length) return `No finished tasks yet${only ? ` in ${TOOL_NAME[only]}` : ''}.`
  return mine.map((r) => `${TOOL_NAME[r.tool as ReportTool]}${r.estimated ? ` (${ESTIMATED})` : ''} · ${receiptText(r, !NO_COST[r.tool as ReportTool] || !!r.estimated)}`).join('\n\n')
}

/**
 * Once a week, at a tool's first session: Claude Code's line about last week (core/report.ts weekNote),
 * from that tool's receipts. The week to keep (null: unchanged) and the note (null: none).
 */
export function weekNoteFor(tool: ReportTool, receipts: readonly Receipt[], noted: string | null, now: number): { week: string | null; note: string | null } {
  const week = isoWeek(weekStart(now) + 3.5 * 86400_000)
  if (noted === week) return { week: null, note: null }
  const note = weekNote(receipts, now, costsOf(tool, receipts))
  return { week, note: note ? inTool(note, tool) : null }
}

/** Models new in the tables since these tools last looked, as Claude Code notices them at a session's start. */
export const noticeModels = (prev: SeenModels | null) => noticeNew(prev, 'modelmancer verdict')

/** The models a verdict is about: the one named, else the ones new in the tables since these tools last looked. */
export const verdictIds = (model: string | null, seen: SeenModels | null): string[] => (model ? [model.slice(0, 60)] : (seen?.fresh ?? []).map((k) => k.slice(k.indexOf('/') + 1)))

/**
 * The verdict on a model (or on the models new since these tools last looked) from the results
 * recorded on this machine (outcomes.json: every command-line tool), as Claude Code's /mancer verdict
 * gives it from its own: against what runs each kind of work now.
 */
export function verdictReport(model: string | null, outcomes: ProviderOutcomes | null, seen: SeenModels | null): string {
  const ids = verdictIds(model, seen)
  if (!ids.length) return 'No new models since ModelMancer last checked. modelmancer verdict <model id> judges any model it knows against what runs each kind of work now, from your own results.'
  const out: string[] = []
  for (const id of ids.slice(0, 5)) {
    const provider = PROVIDER_IDS.find((p) => providerModel(p, id))
    const v = provider ? modelVerdict({ model: id, current: currentPicks(outcomes, provider, id), local: outcomes, tool: null, codebase: null }) : null
    out.push(v ? verdictText(v) : `${id}: not in ModelMancer's tables.`)
  }
  return out.join('\n\n')
}

/** A pick as people say it (core/words.ts pickLabel): "Opus high" for Claude, "GPT-6.2 Sol high" for others. */
export function pickName(p: Pick<TurnPick, 'provider' | 'model' | 'modelName' | 'effort'>): string {
  if (p.provider === 'anthropic') return pickLabel(tierOf(p.model) ?? p.modelName.replace(/^Claude /, ''), p.effort)
  return pickLabel(p.modelName, p.effort)
}

/** What a pick needs, on Claude's scale, as people say it: "Opus high". */
export const needLabel = (need: string): string => {
  const [t, e] = need.split(' ')
  return pickLabel(t ?? need, e)
}

/**
 * One line for a log or a toast: labels only. In observe mode it says ModelMancer is only watching;
 * `apply`: this tool's way to switch it on, added in observe mode ("MODELMANCER_MODE=on applies it.").
 */
export function pickLine(p: TurnPick, observe: boolean, cost = true, limits: PlanEstimate | null = null, apply: string | null = null): string {
  const est = cost ? estimateText(p.estimate, p.requests ?? null, false) : null
  const fit = cost && p.provider === 'anthropic' ? fitNote(limits, p.estimate, tierOf(p.model)) : null
  const kind = workLabel(p.category, p.reasons)
  const reasons = p.reasons.filter((x) => !kind.startsWith(x))
  const head = observe ? `ModelMancer (watching only): would use` : 'ModelMancer: using'
  return `${head} ${pickName(p)} · ${kind}${reasons.length ? `, ${reasons.slice(0, 2).join(', ')}` : ''}${est ? ` · ${est}` : ''}${fit ? ` · ${fit}` : ''}${observe && apply ? `. ${apply}` : ''}`
}
