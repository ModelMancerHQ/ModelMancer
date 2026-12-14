// Pre-commit second opinion (feature): before a commit or push that touches risky files, ask
// for one independent review by a helper agent. Only for risky diffs, once per diff.

import { type PathRule, type PathRisk, riskOf } from './paths'
import type { ReviewReason } from './community'

export type CommitReviewMode = 'risky' | 'always' | 'off'

export interface ReviewDecision {
  review: boolean
  risk: PathRisk
  labels: string[]
  files: string[]
  /** Why a review was asked for (fixed labels, for learning where reviews pay off). */
  reasons: ReviewReason[]
}

/** A commit of at least this many files gets a review in risky mode. */
export const REVIEW_MANY = 8

/** What else, besides risky files, asks for a review: a task run cheaper than usual, and what a learner advised. */
export interface ReviewContext {
  /** The task ran below its normal level (a learned cheaper start, or stretch mode). */
  cheaper?: boolean
  /** A learner's advice for these files: always review, or skip where reviews never find anything. */
  advised?: 'always' | 'skip' | null
  /** The staged files match a team rule that always wants a review: it holds even where review is off. */
  team?: string | null
}

/** Decides whether staged files need a review before committing. */
export function needsReview(files: string[], mode: CommitReviewMode, teamPaths: PathRule[] = [], ctx: ReviewContext = {}): ReviewDecision {
  const risky: string[] = []
  const labels = new Set<string>()
  let top: PathRisk = 'normal'
  for (const f of files) {
    const v = riskOf(f, teamPaths)
    if (v.risk === 'critical' || v.risk === 'risky') {
      risky.push(f)
      labels.add(v.label)
      if (v.risk === 'critical') top = 'critical'
      else if (top !== 'critical') top = 'risky'
    }
  }
  if (!files.length) return { review: false, risk: top, labels: [], files: [], reasons: [] }
  if (ctx.team) {
    labels.add(`a team rule (${ctx.team})`)
    return { review: true, risk: top, labels: [...labels], files: risky.length ? risky : files.slice(0, 20), reasons: ['always'] }
  }
  if (mode === 'off') return { review: false, risk: top, labels: [], files: [], reasons: [] }
  const reasons: ReviewReason[] = []
  if (risky.length) reasons.push('risky')
  if (ctx.cheaper) {
    reasons.push('cheaper')
    labels.add('work done at a cheaper setting than usual')
  }
  if (files.length >= REVIEW_MANY) {
    reasons.push('many')
    labels.add(`${files.length} files`)
  }
  if (ctx.advised === 'always') labels.add('a place where reviews often found issues')
  const shown = risky.length ? risky : files.slice(0, 20)
  if (mode === 'always') return { review: true, risk: top, labels: [...labels], files: shown, reasons: reasons.length ? reasons : ['always'] }
  // Risky files always get their review; the other reasons may be skipped where reviews never find anything.
  const review = risky.length > 0 || ctx.advised === 'always' || (reasons.length > 0 && ctx.advised !== 'skip')
  return { review, risk: top, labels: [...labels], files: shown, reasons: review && !reasons.length ? ['risky'] : reasons }
}

/** A stable id for a set of staged changes, so each diff is reviewed once. */
export function diffId(stat: string): string {
  let h = 5381
  for (let i = 0; i < stat.length; i++) h = ((h << 5) + h + stat.charCodeAt(i)) | 0
  return (h >>> 0).toString(36)
}

/** What the main model is told when ModelMancer holds a commit for review. */
export function reviewRequest(d: ReviewDecision, reviewerModel: string): string {
  const files = d.files.slice(0, 15).join(', ') + (d.files.length > 15 ? `, and ${d.files.length - 15} more` : '')
  return [
    `ModelMancer held this commit for one independent review: it touches ${d.labels.join(', ') || 'risky files'} (${files}).`,
    `Start one helper agent (Agent tool, subagent_type "general-purpose") with a read-only review brief: review the staged diff (git diff --cached) for correctness, security, data safety and rollback; report blocking issues first, with file and line; do not edit files.`,
    `Ask the reviewer to end its report with one line: "REVIEW: CLEAN" if it found no blocking issues, or "REVIEW: ISSUES" if it did. ModelMancer learns from that line.`,
    `ModelMancer will run that reviewer on ${reviewerModel}. Fix any blocking issues it finds, then commit again; this diff will not be held a second time.`,
  ].join('\n')
}
