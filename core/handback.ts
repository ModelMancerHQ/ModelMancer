// What a helper agent hands back: the notice Claude Code sends when one that ran in the background
// is done, and whether its report says enough to be relied on. A helper on a cheaper model saves
// nothing when the main conversation builds on a report that is empty, unfinished or unchecked.

import type { AgentJob } from './classify'

export interface HelperNotice {
  /** The Agent call that started it, where the notice names it. */
  call: string | null
  /** The helper's own id. */
  agent: string | null
  failed: boolean
  /** Its report; null: the notice carries none (a shell command's, a progress event). */
  report: string | null
}

const NOTICE_CHARS = 200_000

/** The text between a tag and its last end (a report may name the same tag), or null. */
function between(text: string, tag: string, last = false): string | null {
  const at = text.indexOf(`<${tag}>`)
  if (at < 0) return null
  const end = last ? text.lastIndexOf(`</${tag}>`) : text.indexOf(`</${tag}>`, at)
  return end < at ? null : text.slice(at + tag.length + 2, end).trim()
}

/** A notice of finished background work, read from the message Claude Code sends; null when the text is none. */
export function helperNotice(text: string): HelperNotice | null {
  const t = text.slice(0, NOTICE_CHARS)
  const at = t.indexOf('<task-notification>')
  if (at < 0) return null
  // The ids and the status stand before the report: nothing the report says is taken for them.
  const start = t.indexOf('<result>', at)
  const head = start < 0 ? t.slice(at) : t.slice(at, start)
  const status = between(head, 'status')
  if (!status) return null
  return { call: between(head, 'tool-use-id'), agent: between(head, 'task-id'), failed: /^(failed|error|killed|stopped|cancell?ed)$/i.test(status), report: start < 0 ? null : between(t.slice(at), 'result', true) }
}

export interface ReportCheck {
  /** Nothing to rely on: empty, or it says itself that the job is not done. Counts against the pick. */
  bad: boolean
  /** What is missing, in words for the model. */
  missing: string[]
}

const REPORT_CHARS = 20_000
const NOT_DONE = /\b(I|we) (was|were|am|are) (not able|unable) to (complete|finish|access|run|do)\b|\b(I|we) (could not|couldn't|did not|didn't|cannot|can't) (complete|finish) (the|this|my|it|all)\b|\b(ran|running) out of (time|context|turns|tokens|budget)\b|\b(task|work|job) (is|was|remains) (not (yet )?(complete|completed|finished|done)|incomplete|unfinished)\b/i
/** The whole report is the error that ended the helper. */
const BROKE_OFF = /^(API Error\b|Request (timed out|failed)\b|Error:[^\n]{0,300}$)/i
/** A path, a file name with an extension, or code in backticks. */
const PLACE = /[\w@.-]{1,80}\/[\w@./-]{1,200}|\b[\w-]{1,80}\.[a-z][a-z0-9]{0,4}\b|`[^`\n]{2,200}`/i
const CHECKED = /\b(test(s|ed|ing)?|verif(y|ied|ication)|check(s|ed)?|build(s)?|built|compile[sd]?|lint(ed)?|typecheck(ed|s)?|type-check(ed|s)?|ran|pass(es|ed|ing)?)\b/i
/** A brief that asks where something is: its answer names places. */
const ASKS_WHERE = /\b(find|locate|list|search|where|which files?|inventory|every (file|place|caller|use|usage))\b/i

/** Whether a helper's report answers its brief: something in it, the places it found, the files it changed and how it checked them. */
export function checkReport(job: AgentJob, brief: string, report: string): ReportCheck {
  const r = report.slice(0, REPORT_CHARS).trim()
  if (!/[\p{L}\p{N}]/u.test(r)) return { bad: true, missing: ['it is empty'] }
  if (BROKE_OFF.test(r)) return { bad: true, missing: ['it broke off with an error'] }
  // Said where it sums up: at the start or the end, not about something it read in between.
  if (NOT_DONE.test(r.slice(0, 400)) || NOT_DONE.test(r.slice(-600))) return { bad: true, missing: ['it says the job is not finished'] }
  const missing: string[] = []
  if (job === 'build') {
    if (!PLACE.test(r)) missing.push('it names no changed file')
    if (!CHECKED.test(r)) missing.push('it does not say how the change was checked')
  } else if (job === 'read' && ASKS_WHERE.test(brief.slice(0, 4000)) && !PLACE.test(r) && !/\b(no|none|not|nothing|zero|never)\b/i.test(r)) missing.push('it names no file or place')
  return { bad: false, missing }
}

/** What Claude reads beside such a report. */
export function reportNote(c: ReportCheck, job: AgentJob): string | null {
  if (!c.missing.length) return null
  const then = c.bad
    ? 'Do not build on it: ask that helper to finish, or do this part here.'
    : job === 'build'
      ? 'Before you rely on it, look at the diff and run the check for it yourself.'
      : 'Before you rely on it, ask that helper for the places, or confirm its main claim in one file.'
  return `ModelMancer: check this helper's report first: ${c.missing.join(' and ')}. ${then}`
}
