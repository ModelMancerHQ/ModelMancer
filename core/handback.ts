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
/** The helper says of its own job that it is not finished; not what it found about some other job. */
const NOT_DONE = new RegExp(
  [
    /(?<!\bat first,? )\b(?:I|we) (?:was|were|am|are|wasn't|weren't) (?:not able|unable|able) to (?:complete|finish|access|run|do)\b(?<!\b(?:was|were|am|are) able to \w+)/,
    /(?:^|[.!\n]) ?(?:unable to|could not|couldn't|was not able to) (?:complete|finish) (?:the|this|my) (?:task|job|work)\b/,
    /\b(?:I|we) (?:have not|haven't) (?:finished|completed)\b/,
    /\b(?:I|we) (?:could not|couldn't|did not|didn't|cannot|can't) (?:complete|finish) (?:the|this|my|it|all)\b|\bI (?:[^.\n]{0,60}\band )?gave up\b|\bwe gave up[ \t]*(?:[.!\n]|$)/,
    /(?:\b(?:I|we)(?: have|'ve| am| are)?|(?:^|[.!\n])) ?(?:ran|run|running) out of (?:time|context|turns|tokens|budget)\b/,
    /\b(?:(?:the|this|my) (?:task|work)|(?:this|my) job) (?:is|was|remains) (?:not (?:yet )?(?:complete|completed|finished|done)|incomplete|unfinished)\b(?! (?:until|unless|when|if|before|while|because)\b)/,
    /\b(?:aufgabe|arbeit) ist (?:noch )?nicht (?:fertig|abgeschlossen|erledigt)\b|\bich bin (?:noch )?nicht fertig\b/,
    /(?:\bich (?:konnte|kann)|(?:^|[.!\n]) ?konnte) [^.\n]{0,80}nicht (?:abschlie(?:ß|ss)en|beenden|fertigstellen|zu Ende)\b/,
  ].map((r) => r.source).join('|'),
  'i',
)
const QUOTED = /"[^"\n]{0,300}"|“[^”\n]{0,300}”|`[^`\n]{0,300}`/g
/** The whole report is the error that ended the helper. */
const BROKE_OFF = /^(?:API Error\b|Request (?:timed out|failed)\b|Error: (?:\d{3}\b|[A-Z_]{4,}\b|[^\n]{0,200}\b(?:timed? ?out|aborted|overloaded|rate limit|connection|interrupted|exceeded|refused|denied)\b)[^\n]{0,300}$)/i
/** A finding about an error names the line it is at. */
const AT_LINE = /\.(?!com|net|org|io|dev)[a-z]{1,4}:\d/i
/** The change is said to be unchecked, or its tests to fail. */
const UNCHECKED = /\b(?:not|never) (?:yet )?(?:been )?tested\b|\btests? (?:was|were) not run\b|\buntested\b|\b(?:did not|didn't|have not|haven't|could not|couldn't) (?:run|test|verify|check)\b|\b(?:un|nicht |nicht )getestet\b/i
/** It names a part that is left to do. */
const PART_LEFT = /\b(?:partially|partly|only half|halfway) (?:done|finished|complete[d]?)\b|\bstill (?:to do|needs? the same)\b|^TODO:|\bI stopped before\b|\bteilweise (?:fertig|erledigt)\b/im
const STILL_FAILS = /\btests? (?:(?:are )?still )?(?:fail|failing)(?=[ \t]*(?:[.:!\n]|$))|\btests? schlagen (?:noch )?fehl\b|\b[1-9]\d* failed, \d+ passed\b/i
/** A path, a file name with an extension, or code in backticks. */
const PLACE = /[\w@.-]{1,80}\/[\w@./-]{1,200}|\b[\w-]{1,80}\.[a-z][a-z0-9]{0,4}\b|`[^`\n]{2,200}`|\b(?:README|CHANGELOG|LICENSE|Dockerfile|Makefile)\b/i
const CHECKED = /\b(?:test(?:s|ed|ing)?|verif(?:y|ied|ication)|validated|confirmed|check(?:s|ed)?|build(?:s)?|built|compile[sd]?|lint(?:ed)?|typecheck(?:ed|s)?|type-check(?:ed|s)?|ran|pass(?:es|ed|ing)?|green|getestet|kompiliert|baut)\b|(?<!\p{L})(?:gepr(?:ü|ue)ft|(?:ü|ue)berpr(?:ü|ue)ft|pr(?:ü|ue)fung(?:en)?|gr(?:ü|ue)n)(?!\p{L})/iu
/** Nothing had to be changed: there is no file to name and no change to check. */
const NO_CHANGE = /\bno (?:code |file )?changes? (?:(?:was|were|is|are) )?(?:needed|necessary|required)\b|\bno edits? (?:was|were|is|are) (?:needed|necessary|required)\b|\bnothing needed (?:changing|to (?:be )?change)|\bkeine (?:Ä|Ae)nderung(?:en)? (?:n(?:ö|oe)tig|notwendig)/i
/** Nothing was found, said as such. */
const NOTHING = /\b(?:no|none|not|nothing|zero|never|keine?[nrs]?|nichts?|nirgends)\b/i
/** A brief that asks where something is: its answer names places. */
const ASKS_WHERE = /\b(?:find|locate|list|search|where|which files?|inventory|every (?:file|place|caller|use|usage))\b/i

/** Whether a helper's report answers its brief: something in it, the places it found, the files it changed and how it checked them. */
export function checkReport(job: AgentJob, brief: string, report: string): ReportCheck {
  const r = report.slice(0, REPORT_CHARS).replace(/\u2019/g, "'").trim()
  if (!/[\p{L}\p{N}]/u.test(r)) return { bad: true, missing: ['it is empty'] }
  if (BROKE_OFF.test(r) && !AT_LINE.test(r)) return { bad: true, missing: ['it broke off with an error'] }
  // Said where it sums up: at the start or the end, not about something it read in between.
  const own = r.replace(QUOTED, ' ')
  if (NOT_DONE.test(own.slice(0, 400)) || NOT_DONE.test(own.slice(-600))) {
    // Done but for a part it names is worth having.
    const partly = job !== 'build' && PLACE.test(r) && /\bbut (?:I |we )?(?:did find|have found|found)\b/i.test(own)
    return { bad: !partly, missing: [partly ? 'it says a part of the job is not finished' : 'it says the job is not finished'] }
  }
  const missing: string[] = []
  if (job === 'build' && (PART_LEFT.test(own.slice(0, 400)) || PART_LEFT.test(own.slice(-600)))) missing.push('it says a part of the job is not finished')
  if (job === 'build' && !NO_CHANGE.test(r)) {
    if (!PLACE.test(r)) missing.push('it names no changed file')
    const end = own.slice(-600)
    if (STILL_FAILS.test(end)) missing.push('it says tests still fail')
    else if (UNCHECKED.test(end)) missing.push('it says the change was not checked')
    else if (!CHECKED.test(r)) missing.push('it does not say how the change was checked')
  } else if (job === 'read' && ASKS_WHERE.test(brief.slice(0, 4000)) && !PLACE.test(r) && !NOTHING.test(r)) missing.push('it names no file or place')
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
