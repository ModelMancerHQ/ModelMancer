// A risky commit is held once for a review, and what the reviewer said.

import { adviceReview } from '../core/advice'
import { parseTeamRules } from '../core/paths'
import { policyFloors } from '../core/policy'
import { diffId, needsReview, type ReviewDecision, reviewRequest } from '../core/review'
import { reviewVerdict } from '../core/session'
import { reviewerFor } from './engine-pick'
import type { Conversation, Settings } from './engine-state'

const COMMIT = /\bgit\s+(commit|push)\b/

/**
 * A shell command the tool is about to run in the main conversation. As the plugin does in on mode:
 * a `git commit` or `git push` whose staged files need a review (risky or critical paths, a team rule
 * that always wants one, many files, work done at a cheaper setting) is held once per diff, with the
 * plugin's reasons. `staged`: the staged files' paths (git diff --cached --name-only), read by the
 * adapter for a commit only. A commit that goes through ends a pending review.
 */
export function holdCommit(c: Conversation, command: string, staged: readonly string[] | null, st: Settings): { conversation: Conversation; held: ReviewDecision | null } {
  if (st.mode !== 'on' || c.off || !COMMIT.test(command)) return { conversation: c, held: null }
  const team = parseTeamRules(st.repo.teamRules ?? '{}')
  const mode = team.rules.commitReview ?? st.commitReview ?? 'risky'
  const files = [...(staged ?? [])]
  let held: ReviewDecision | null = null
  if (files.length && (mode !== 'off' || !!st.policy?.rules.some((r) => r.review))) {
    const pf = policyFloors(st.policy, files)
    // Work done at a cheaper setting than usual: a Claude pick whose learned start is below the normal level.
    const d = needsReview(files, mode, team.pathRules, { cheaper: (c.task?.pick.learn?.level ?? 0) < 0, advised: adviceReview(st.advice, st.repo.name, files), team: pf.review ? pf.matched[0] : null })
    const id = d.review ? diffId(`${c.task?.id ?? 0}|${[...d.files].sort().join('\n')}`) : null
    if (id && !(c.reviewed ?? []).includes(id)) {
      held = d
      c = { ...c, reviewed: [...(c.reviewed ?? []), id].slice(-200) }
    }
  }
  if (held && c.task) return { conversation: { ...c, task: { ...c.task, reviewHeld: held.risk, reviewPending: true } }, held }
  // The commit goes through: a review asked for earlier is over.
  if (!held && c.task?.reviewHeld) {
    const { reviewHeld: _, ...task } = c.task
    return { conversation: { ...c, task }, held: null }
  }
  return { conversation: c, held }
}

/**
 * A review's report, where the tool hands it back (OpenCode: the reviewer helper's result; Gemini
 * CLI: the main model's answer): its last REVIEW line is the verdict for the task (core/session.ts
 * reviewVerdict), as in Claude Code. ISSUES counts as one objection, CLEAN backs a good outcome.
 * Read for that line only, never kept.
 */
export function onReviewReport(c: Conversation, text: string): Conversation {
  if (!c.task?.reviewPending) return c
  const verdict = reviewVerdict(text)
  if (!verdict) return c
  return { ...c, task: { ...c.task, reviewPending: false, signals: { ...c.task.signals, review: verdict } } }
}

/**
 * What the model is told when a commit is held: the plugin's request (core/review.ts reviewRequest)
 * in this tool's terms. A subagent of the tool's own reviews it (its model set to the reviewer's),
 * or, where helpers cannot get a model (reviewer self), the main model on the reviewer's model.
 * The reviewer's REVIEW line is asked for, for the main model to act on; it does not reach ModelMancer here.
 */
export function reviewText(d: ReviewDecision, st: Settings): string {
  const r = reviewerFor(st, d.risk)
  const on = r ? `${r.modelName} ${r.effort}` : 'a stronger model'
  const [first, start, verdict, last] = reviewRequest(d, on).split('\n')
  const ask = verdict!.replace(' ModelMancer learns from that line.', '')
  if (st.reviewer === 'self') {
    return [
      first,
      'Before committing again, review the staged diff (git diff --cached) yourself, read-only: correctness, security, data safety and rollback; report blocking issues first, with file and line; do not edit files during the review.',
      'End the review with one line: "REVIEW: CLEAN" if you found no blocking issues, or "REVIEW: ISSUES" if you did.',
      `ModelMancer runs this review on ${on}. Fix any blocking issues, then commit again; this diff will not be held a second time.`,
    ].join('\n')
  }
  return [first, start!.replace('Start one helper agent (Agent tool, subagent_type "general-purpose") with', 'Start one subagent (the subagent tool) with'), ask, last].join('\n')
}
