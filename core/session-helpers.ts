// Helper agents: the model and effort each starts with, what its report says, and when one would help.

import { adviceHelper } from './advice'
import { agentCategory, type AgentJob } from './classify'
import { checkReport, reportNote } from './handback'
import { APP_HANDOFF } from './kinds'
import type { Category, Effort, Tier } from './models'
import { rungBumpFor } from './paths'
import { maxEffort, minEffort, plan, requestCost, rungAt, rungBelow, tierRank } from './planner'
import { effortFloorFor, reachableTier } from './policy'
import { baseRung, belowLowest } from './session-pick'
import { defaultEnv, type Env, limitsFor, type State, type Task } from './session-state'
import { copyNudge, HUGE_LOG, hugeLogNudge, NUDGES, readStreakNudge, REDO_STREAK, streakDue, worthHelper } from './split'

/** What the model is told about a big job in an app: a helper does the steps, the conversation keeps its model. Null: no such job. */
export const appHandoff = (t: Task | null | undefined): string | null => (t?.category === 'apps' && t.many ? APP_HANDOFF : null)

/** A helper agent is being started: pick its model and effort from its brief. */
export function onAgentSpawn(s: State, prompt: string, env: Env, opts: { parentTier: Tier }): { tier: Tier; effort: Effort; job: AgentJob; category: Category; shift: number; reasons: string[]; line: string } | null {
  if (s.mode === 'off') return null
  const { job, read } = agentCategory(prompt)
  const limits = limitsFor(s, env)
  // Agents start with a fresh context: no switch cost, and the brief is all they read at first.
  const contextTokens = 15_000 + Math.ceil(prompt.length / 4)
  // The parent's task risk carries over to agents that write.
  const raised = s.task && job === 'build' ? rungBumpFor(s.task.pathRisk) : 0
  const pick = (shift: number) => {
    const below = shift < 0 && raised === 0 && belowLowest(read, shift)
    const target = below ? rungBelow(read.category) : rungAt(read.category, baseRung(read, shift) + raised)
    return plan(target, { category: read.category, current: null, contextTokens, floor: read.sensitive ? reachableTier('opus', limits) : 'haiku', limits, cal: env.cal })
  }
  // Where helpers for this job were learned to need more (or less) than the default.
  const advised = adviceHelper(env.advice, job, read.category)
  const choice = pick(advised)
  if (!choice) return null
  // Less counts only when it really is (as levelOf for the main conversation).
  const usual = advised < 0 ? pick(advised + 1) : null
  const shift = usual && choice.cost >= usual.cost - 1e-12 ? advised + 1 : advised
  let effort = choice.effort
  if (read.risky && job === 'build') effort = maxEffort(effort, 'high')
  // The team's effort floor for the helper's kind of work holds for helpers too.
  const least = effortFloorFor(read.category, env.team.effortFloor, env.policy)
  if (least) effort = maxEffort(effort, least)
  if (env.limits.maxEffort) effort = minEffort(effort, env.limits.maxEffort)
  const label = job === 'read' ? 'read-only job' : job === 'review' ? 'review' : job === 'decide' ? 'decision' : job === 'terminal' ? 'terminal job' : read.category === 'apps' ? 'app work' : 'building'
  // The kind of work only when it says more than the job: not "read-only job, read-only".
  const reasons = [label, ...read.reasons.slice(0, 1).filter((r) => !label.startsWith(r))]
  if (shift > 0) reasons.push('learned: these helpers need more')
  else if (shift < 0) reasons.push('learned: these helpers do well on less')
  return { tier: choice.tier, effort, job, category: read.category, shift, reasons, line: `${choice.tier} ${effort} · ${reasons.join(', ')}` }
}

/** A helper agent was started for the current task. `picked`: ModelMancer chose its model (on mode). */
export function onHelperStart(s: State, id: string, picked: { job: AgentJob; category: Category; shift: number; brief?: string } | null): State {
  const t = s.task
  if (!t) return s
  const helpers = picked && id ? [...t.helpers, { id, ...picked, doneAt: null, verdict: null }].slice(-30) : t.helpers
  return { ...s, task: { ...t, helpers, helpersUsed: t.helpersUsed + 1, readStreak: 0, readChars: 0 } }
}

/** The helper runs at an effort of its own (its definition's or the call's): how it does says nothing about the pick. */
export function onHelperOwnEffort(s: State, id: string): State {
  return s.task ? { ...s, task: { ...s.task, helpers: s.task.helpers.filter((h) => h.id !== id) } } : s
}

/** A helper agent reported back (or failed). */
export function onHelperDone(s: State, id: string, failed: boolean, now: number, text = ''): State {
  const t = s.task
  if (!t || !id) return s
  const helpers = t.helpers.map((h) => (h.id === id && h.doneAt === null ? { ...h, doneAt: now, verdict: failed ? ('bad' as const) : h.verdict } : h))
  const done = helpers.find((h) => h.id === id)
  const redoWatch = done && done.job === 'read' && done.verdict === null ? id : t.redoWatch
  // The commit reviewer's verdict: its last REVIEW line.
  const verdict = t.reviewPending && !failed ? reviewVerdict(text) : null
  const signals = verdict ? { ...t.signals, review: verdict } : t.signals
  return { ...s, task: { ...t, helpers, redoWatch, readStreak: 0, readChars: 0, signals, reviewPending: verdict ? false : t.reviewPending } }
}

/** A reviewer's verdict from its report: the last `REVIEW: CLEAN` or `REVIEW: ISSUES` line. */
export function reviewVerdict(text: string): 'clean' | 'issues' | null {
  const all = [...text.matchAll(/REVIEW:\s*(CLEAN|ISSUES)\b/gi)]
  const last = all.at(-1)?.[1]?.toUpperCase()
  return last === 'CLEAN' ? 'clean' : last === 'ISSUES' ? 'issues' : null
}

/** A helper agent's request was answered: its cost counts towards the task (for judging splits). */
export function onHelperUsage(s: State, tier: Tier, u: { input_tokens?: number; output_tokens?: number; cache_read_input_tokens?: number; cache_creation_input_tokens?: number; ephemeral_1h_input_tokens?: number }, costScale = 1): State {
  const t = s.task
  if (!t) return s
  const usd = requestCost(tier, { input: u.input_tokens ?? 0, cacheRead: u.cache_read_input_tokens ?? 0, cacheWrite: u.cache_creation_input_tokens ?? 0, output: u.output_tokens ?? 0, cacheWrite1h: u.ephemeral_1h_input_tokens ?? 0 }) * costScale
  const tokens = (u.input_tokens ?? 0) + (u.output_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0)
  return { ...s, task: { ...t, helperUsd: t.helperUsd + usd, helperTokens: (t.helperTokens ?? 0) + tokens } }
}

/** A brief for a search, to see which model a helper for one would get. */
const LOOK = 'Find every file that uses this setting. Read-only, do not edit anything.'

/**
 * A tool finished in the main conversation. Counts read-only steps in a row and huge command
 * output, and returns a short nudge for the model (beside the tool result) to hand that kind of work
 * to a helper, where a helper's model would cost clearly less than this one; again at twice as much.
 * A search redone here right after a search helper reported counts against that helper.
 */
export function onMainTool(s: State, r: { readOnly: boolean; chars: number; command?: string }, env: Env = defaultEnv()): { state: State; nudge: string | null } {
  const t = s.task
  if (!t) return { state: s, nudge: null }
  const readStreak = r.readOnly ? t.readStreak + 1 : 0
  const readChars = r.readOnly ? (t.readChars ?? 0) + r.chars : 0
  let helpers = t.helpers
  // Searching again right after a search helper reported, before any other step: its report was not enough.
  let redoWatch = r.readOnly ? t.redoWatch : null
  if (redoWatch && readStreak >= REDO_STREAK) {
    const id = redoWatch
    helpers = helpers.map((h) => (h.id === id && h.verdict === null ? { ...h, verdict: 'bad' as const } : h))
    redoWatch = null
  }
  let nudged = t.nudged
  let nudge: string | null = null
  const main = t.choice && s.mode === 'on' ? t.choice.tier : s.baseTier
  // The model a helper for this would get here, learned levels and team rules included.
  const helper = (brief: string) => onAgentSpawn(s, brief, env, { parentTier: main })?.tier
  const worth = (job: 'read' | 'terminal', brief: string, chars: number) => {
    const h = helper(brief)
    return !!h && worthHelper(job, main, t.size.size, h, chars)
  }
  const reads = Number(nudged.reads)
  const logs = Number(nudged.log)
  if (r.readOnly && streakDue(readStreak, readChars, reads) && worth('read', LOOK, readChars)) {
    nudge = readStreakNudge(readStreak, tierRank(helper(LOOK) ?? main) < tierRank(main))
    nudged = { ...nudged, reads: reads + 1 }
  } else if (r.command && logs < NUDGES && r.chars >= HUGE_LOG * 2 ** logs && worth('terminal', 'Run the test suite and report the failures.', r.chars)) {
    nudge = hugeLogNudge(r.chars)
    nudged = { ...nudged, log: logs + 1 }
  }
  return { state: { ...s, task: { ...t, readStreak, readChars, nudged, helpers, redoWatch } }, nudge }
}

/** A copy of the conversation was started for a job that could be briefed: said once a task. */
export function onCopy(s: State, brief: string): { state: State; nudge: string | null } {
  const t = s.task
  if (!t || t.nudged.copy || !['read', 'terminal'].includes(agentCategory(brief).job)) return { state: s, nudge: null }
  return { state: { ...s, task: { ...t, nudged: { ...t.nudged, copy: true } } }, nudge: copyNudge() }
}

/** Says which helper a call started, so its report is known when it comes by a notice. */
export function onHelperId(s: State, id: string, agent: string): State {
  return s.task ? { ...s, task: { ...s.task, helpers: s.task.helpers.map((h) => (h.id === id ? { ...h, agent } : h)) } } : s
}

/** A helper's report, checked before Claude builds on it: the state with the helper done, and what to say beside it. */
export function onHelperReport(s: State, who: { call?: string | null; agent?: string | null }, failed: boolean, report: string, now: number): { state: State; note: string | null } {
  const h = s.task?.helpers.find((x) => x.doneAt === null && ((!!who.call && x.id === who.call) || (!!who.agent && x.agent === who.agent)))
  // One whose model someone else chose, or of an earlier task: its review line still counts.
  if (!h) return { state: who.call ? onHelperDone(s, who.call, failed, now, report) : s, note: null }
  const check = failed ? null : checkReport(h.job, h.brief ?? '', report)
  return { state: onHelperDone(s, h.id, failed || !!check?.bad, now, report), note: check ? reportNote(check, h.job) : null }
}
