// The end of a task: its receipt, its outcome record, and what is learned from it.

import { type Lesson, lessonOf } from '../core/advice'
import { learnRange, type RangeCals, SHORT_TURN_REQUESTS, taskCost } from '../core/estimate'
import { type Learned, learnVocabFrom, outcomeWeight, reasonDirection, recordOutcome, startOutcome } from '../core/learn'
import { type Effort, MODEL_GENERATION } from '../core/models'
import { type OutcomeKind, type ProviderId, providerModel, requestUsd } from '../core/providers'
import { comparedAs, learnWeight, type Receipt, receiptMarks, teaches } from '../core/session'
import { categoryOf } from './engine-pick'
import type { AdapterTool, Finished, Settings, TurnPick } from './engine-state'

/** A receipt in the plugin's shape, tagged with the tool and the provider. */
export type AdapterReceipt = Receipt & { tool: AdapterTool; provider: ProviderId; model: string; /** Usage estimated from the text (Gemini CLI), not counted by the provider. */ estimated?: true }

/** One finished task's outcome: what `modelmancer record` takes, plus the tool. */
export interface OutcomeRecord {
  v: 1
  at: number
  tool: AdapterTool
  provider: ProviderId
  model: string
  effort: Effort
  category: Receipt['category']
  outcome: OutcomeKind
}

/** The receipt and the outcome record for a finished task. Short turns and unknown outcomes teach nothing. */
export function finishedRecords(f: Finished, st: Settings, endedAt: number): { receipt: AdapterReceipt | null; record: OutcomeRecord | null } {
  const t = f.task
  // The team's model, where the task's last request ran on it: the receipt and the record name it,
  // as the Claude Code plugin's receipts do.
  const p: TurnPick = t.team && providerModel(t.pick.provider, t.team.model) ? { ...t.pick, model: t.team.model, effort: t.team.effort, teamModel: t.team.model, reasons: [`team's model for ${categoryOf(t.pick.category)}`, ...t.pick.reasons].slice(0, 3) } : t.pick
  const category = (p.category === 'follow-up' ? 'coding' : p.category) as Receipt['category']
  const tier = providerModel(p.provider, p.model)?.role ?? 'sonnet'
  const short = t.usage.requests > 0 && t.usage.requests < SHORT_TURN_REQUESTS
  // The person's own setting is the model the tool asked for (Task.asked). Counterfactual, as Claude Code
  // prices it (core/session.ts finish): the same task on that model, scaled by what one request costs on
  // each. Observing, what ran was that model: the task cost what the setting does.
  const asked = t.asked ? providerModel(p.provider, t.asked.model) : null
  const askedEffort: Effort = t.asked?.effort ?? asked?.defaultEffort ?? 'medium'
  const ran = providerModel(p.provider, p.model)
  const baseline = asked ? (p.provider === 'anthropic' ? `${asked.role} ${askedEffort}` : `${asked.id} ${askedEffort}`) : `${st.floor} ${st.effort ?? 'medium'}`
  const picked = st.mode === 'on' && !t.observed
  const baselineUsd = asked && ran && picked && t.usage.usd > 0 ? (t.usage.usd * requestUsd(asked, askedEffort, endedAt)) / Math.max(1e-12, requestUsd(ran, p.effort, endedAt)) : t.usage.usd
  // Watching only: the setting ran, so the pick is the counterfactual (core/session.ts finish prices it the same way):
  // what the same requests would have cost on the pick, scaled by what one request costs on each.
  const pickUsd = !picked && asked && ran && t.usage.usd > 0 ? (t.usage.usd * requestUsd(ran, p.effort, endedAt)) / Math.max(1e-12, requestUsd(asked, askedEffort, endedAt)) : null
  const receipt: AdapterReceipt | null = t.usage.requests
    ? {
        id: t.id,
        category,
        reasons: p.reasons,
        // Claude work keeps the tier, as the plugin's receipts do; other providers name their model.
        chosen: p.provider === 'anthropic' ? `${tier} ${p.effort}` : `${p.model} ${p.effort}`,
        rival: null,
        usage: t.usage,
        escalations: t.escalations,
        outcome: f.outcome,
        quotaUsed: null,
        startedAt: t.startedAt,
        endedAt,
        repo: st.repo.name,
        baselineUsd,
        baseline,
        ...(picked ? {} : { observed: true as const, ...(pickUsd !== null ? { pickUsd } : {}) }),
        size: p.size,
        // The files it changed, as Claude Code's receipts count them (similar past tasks are matched on it).
        files: t.files?.length ?? 0,
        planSteps: t.kept?.task.size.planSteps ?? null,
        // The range shown when the task began, as the plugin's receipts keep it (older conversations: the last one).
        predictedUsd: t.startEstimate !== undefined ? t.startEstimate : p.estimate,
        predictedRequests: t.startRequests !== undefined ? t.startRequests : p.requests ?? null,
        ...receiptMarks(f.outcome, t.signals, t.kept?.task ?? null, t.redoes),
        ...(t.estimated ? { estimated: true as const } : {}),
        helperUsd: 0,
        ...(short ? { short: true } : {}),
        provider: p.provider,
        tool: st.tool,
        model: p.model,
      }
    : null
  const kind: OutcomeKind | null = f.outcome === 'bad' ? 'failure' : f.outcome === 'good' ? (t.escalations > 0 ? 'escalation' : 'success') : null
  // Escalations teach even when nothing else was said: the pick was too weak for the work.
  const outcome: OutcomeKind | null = kind ?? (t.escalations > 0 ? 'escalation' : null)
  const effort = providerModel(p.provider, p.model)?.efforts.includes(p.effort) ? p.effort : null
  // As in the plugin (core/session.ts teaches): a short turn teaches only when it went badly.
  const record: OutcomeRecord | null = outcome && effort && t.usage.requests > 0 && (!short || outcome !== 'success') ? { v: 1, at: endedAt, tool: st.tool, provider: p.provider, model: p.model, effort, category, outcome } : null
  return { receipt, record }
}

/**
 * What a finished Claude task teaches the start shifts (Settings.learned), exactly as the Claude
 * Code plugin records it (hooks/learning.ts recordFinished): the level the task ran at, its outcome
 * weighted as there, risky work never teaching a cheaper start. Null when it teaches nothing: not a
 * Claude pick, a short turn, an unknown outcome, or no receipt. `learned`: read fresh from the store.
 */
export function learnFinished(f: Finished, receipt: AdapterReceipt | null, st: Settings, learned: Learned, endedAt: number): Learned | null {
  if (f.task.pick.provider !== 'anthropic' || !receipt) return null
  let out = learned
  const l = f.task.pick.learn
  // The team's model ran: the own start was not tested.
  const started = f.task.kept ? startOutcome(f.task.kept.task, f.outcome) : f.outcome
  if (l && started !== 'unknown' && teaches({ ...receipt, outcome: started }).outcome && !f.task.pick.teamModel && !f.task.team) {
    // A good result backed only by a commit is weak and counts half (core/session.ts sets `weak` the same way).
    const weak = f.outcome === 'good' && outcomeWeight(f.task.signals) < 1
    out = recordOutcome(out, st.repo.name, receipt.category, l.level, started, receipt.usage.usd + (receipt.helperUsd ?? 0), l.risky, endedAt, learnWeight(weak ? { weak: true } : {}), l.seed, f.task.kept ? comparedAs(f.task.kept.task) : null)
  }
  // "Quality too low" / "cost more than needed" (m:bad too weak, m:bad too costly): which way the pick
  // was off teaches the vocabulary, as Claude Code's finished tasks do.
  const dir = reasonDirection(f.task.signals.feedbackWhy)
  if (dir && f.task.features?.length) out = learnVocabFrom(out, f.task.features, dir as 1 | -1)
  return out === learned ? null : out
}

/**
 * The lesson a finished Claude task leaves for an outside learner (ModelMancer Pro), in the plugin's
 * shape (core/advice.ts lessonOf): the plugin's own task as the engine kept it, the receipt, and the
 * hashed word features, never the words. Claude picks the person's own start ran on only (not the
 * team's model), as learnFinished. The tool writes it to lessons.jsonl; Pro's add-on learns from it.
 */
export function lessonFor(f: Finished, receipt: AdapterReceipt | null, st: Settings): Lesson | null {
  const k = f.task.kept?.task
  if (!receipt || !k || f.task.pick.provider !== 'anthropic' || st.provider !== 'anthropic' || f.task.pick.teamModel || f.task.team) return null
  const l = lessonOf({ ...k, text: '' }, { ...receipt, repo: receipt.repo || st.repo.name }, MODEL_GENERATION)
  const tool = (['opencode', 'proxy', 'gemini-cli', 'route'] as const).find((t) => t === receipt.tool)
  // What was shown when the task began, as the receipt keeps it (the engine's ranges, not the plugin's fit).
  const predicted = { usd: receipt.predictedUsd ?? l.predicted.usd, requests: receipt.predictedRequests ?? l.predicted.requests, percent: l.predicted.percent }
  return { ...l, predicted, features: (f.task.features ?? []).slice(0, 400), ...(tool ? { tool } : {}) }
}

/**
 * What a finished task teaches this tool's cost ranges, as the Claude Code plugin learns its own
 * (hooks/learning.ts recordFinished: core/estimate.ts learnRange, real tasks only): whether what it
 * used came out above the typical and the high figure shown when it began. Null: nothing to learn.
 * The request range is not shown in these tools, so only the cost range learns.
 */
export function learnRanges(receipt: AdapterReceipt | null, ranges: RangeCals): RangeCals | null {
  // Usage estimated from the text (Gemini CLI) teaches no range: only measured usage does.
  if (!receipt || receipt.estimated || !teaches(receipt).work || !receipt.size) return null
  // The cost range, and the request range where one was shown (Claude picks), as the plugin learns both.
  const withUsd = receipt.predictedUsd ? learnRange(ranges, 'usd', receipt.category, receipt.size, receipt.predictedUsd, taskCost(receipt)) : ranges
  const next = receipt.predictedRequests ? learnRange(withUsd, 'requests', receipt.category, receipt.size, receipt.predictedRequests, receipt.usage.requests) : withUsd
  return next === ranges ? null : next
}
