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
    /\b(?:(?:the|this|my) (?:task|work)|(?:this|my) job) (?:could not|couldn't|cannot|can't) be (?:completed|finished|done)\b/,
    /\b(?:aufgabe|arbeit) ist (?:noch )?nicht (?:fertig|abgeschlossen|erledigt)\b|\bich bin (?:noch )?nicht fertig\b/,
    /(?:\bich (?:konnte|kann)|(?:^|[.!\n]) ?konnte) (?:[^.\n]|\.(?=\w)){0,80}nicht (?:abschlie(?:ß|ss)en|beenden|fertigstellen|zu Ende)\b/,
  ].map((r) => r.source).join('|'),
  'i',
)
/** A change said to be unfinished, or a build or test run that could not be got to work; for helpers that build. */
const CHANGE_NOT_DONE = new RegExp(
  [
    /\b(?:the |this |my )?(?:implementation|fix|change|changes|feature|refactor(?:ing)?|migration|patch|update|port|rewrite) (?:is|are|remains?) (?:still )?(?:not (?:yet )?(?:completed?|finished|done|implemented)|incomplete|unfinished|unimplemented|(?:only )?half[ -](?:done|finished))\b(?! (?:until|unless|when|if|before|while)\b)/,
    /(?<!\bat first,? )\b(?:I|we)(?: (?:was|were|am|are)|'m|'re) (?:not able|unable) to (?:get|make|fix|build|compile|implement|write|apply)\b/,
    /(?:^|[.!\n]) ?(?:could not|couldn't|unable to|was not able to) (?:complete|finish)\b(?=[ \t]*(?:[:;,.\n]|$))/,
  ].map((r) => r.source).join('|'),
  'i',
)
const QUOTED = /"[^"\n]{0,300}"|“[^”\n]{0,300}”|`[^`\n]{0,300}`/g
/** The whole report is the error that ended the helper. */
const BROKE_OFF = /^(?:API Error\b|Request (?:timed out|failed)\b|Error: (?:\d{3}\b|[A-Z_]{4,}\b|[^\n]{0,200}\b(?:timed? ?out|aborted|overloaded|rate limit|connection|interrupted|exceeded|refused|denied)\b)[^\n]{0,300}$)/i
/** The error that ends a helper begins like one; a finding may only begin with the word ("Error: handling is done in core/errors.ts"). */
const CRASHED = /^Error: (?:\d{3}\b|[A-Z_]{4,}\b|(?:[Cc]annot|[Cc]ould not|[Uu]nable|[Ff]ailed|[Nn]o such|[Ss]pawn|[Cc]onnect|[Rr]equest|[Pp]rompt is too long|[Tt]ool use|Claude)\b|(?:[Oo]verloaded|[Aa]borted|[Ii]nterrupted|[Tt]imed out)\b|(?:[Tt]h(?:e|is) )?(?:API |network |model )?(?:[Oo]peration|[Rr]equest|[Rr]esponse|[Ss]tream|[Cc]onnection|[Ss]ocket|[Ss]ession|[Ss]erver|[Mm]odel|[Ff]etch|[Cc]all)(?: (?:was|has|been|got)){0,2} (?:aborted|lost|closed|reset|dropped|timed out|time out|overloaded|interrupted|refused|terminated|exceeded|cancell?ed)\b)/
const NAMES_SOURCE = /\b[\w-]{1,80}\.(?:[cm]?[jt]sx?|py|go|rs|rb|java|kt|cs|php|swift|cpp|c|h|md)\b/
/** It stopped at what it was about to do. */
const STOPPED_BEFORE = /^(?:(?:now|next|first|okay|ok|good)[,. ]+)?(?:let me|I'll|I will)\b[^\n]{0,200}:$/i
/** A finding about an error names the line it is at. */
const AT_LINE = /\.(?!com|net|org|io|dev)[a-z]{1,4}:\d/i
/** The change is said to be unchecked, or its tests to fail. */
const UNCHECKED = /\b(?:not|never) (?:yet )?(?:been )?tested\b|\btests? (?:was|were) not run\b|\buntested\b|\b(?:did not|didn't|have not|haven't|could not|couldn't|(?:not able|unable) to) (?:run|test|verify|check)\b|\b(?:un|nicht |nicht )getestet\b|\btests?\b[^.\n]{0,40}\bnicht (?:ausgef(?:ü|ue)hrt|ausf(?:ü|ue)hren|gelaufen|laufen lassen)/i
/** It names a part that is left to do. */
const PART_LEFT = /\b(?:partially|partly|only half|halfway) (?:done|finished|complete[d]?)\b|\bstill (?:to do|needs? the same)\b|^TODO:|\bI stopped before\b|\bteilweise (?:fertig|erledigt)\b/im
/** Failing now; "tests were failing before" says nothing about now. */
const STILL_FAILS = /\b(?:tests?|suite) (?:are|is) (?:(?:still|now|currently) )?(?:failing|red|broken(?! (?:into|down|up|out)\b))\b|\b[1-9]\d* (?:(?:out )?of \d+ )?(?:unit )?tests? (?:(?:still|now) )?fail\b(?! (?:on|unless|if)\b)|\btests? (?:still )?(?:do|does|did)(?: not|n't) pass\b|\b(?:build|compilation) (?:is (?:still )?(?:broken|failing)|(?:still )?fails)\b|\b(?:it|code|project|package) (?:still )?(?:does not|doesn't) (?:build|compile)\b|\btests? (?:(?:are )?still )?(?:fail|failing)(?=[ \t]*(?:[.:!\n]|$))|\btests? (?:(?:still|now|currently) )?fail(?: currently)?(?= (?:with|in|at|because|due|if|unless|on (?:CI|windows|linux|mac\w*|main|node|python))\b)|\btests? currently fail\b|\bpass(?:es|ed)?,? except\b|\b(?:build|lint(?:er|ing)?|type-?check(?:er|ing)?) (?:is (?:now |currently )?(?:broken|failing|red)|(?:still |now )?(?:fails|reports [1-9]\d* errors?))\b|: [1-9]\d* (?:failing|failed)\b|\btests? (?:sind|ist) (?:noch |jetzt )?rot\b|\bschlagen (?:noch )?(?:\d+ |einige )?tests? fehl\b|\btests? laufen (?:noch )?nicht durch\b|\b[1-9]\d* failed, \d+ passed\b|\b\d+ (?:tests? )?pass(?:ed|ing)?,? (?:and |but )?[1-9]\d* (?:tests? )?fail(?:s|ed|ing)?\b|\b(?:one|an?|npm|pnpm|yarn|bun|go|cargo) test (?:still )?fails\b|\b(?:tests?|build) schl(?:agen|(?:ä|ae)gt) (?:noch )?fehl\b/i
/** The tests said to be fine: all of them, not some. */
const TESTS_PASS = /(?:\b(?:tests?|everything|suite|they|\d+)|\ball(?= (?:\d|tests?|pass|green|of them)))(?: (?:are|is|all|now|also|again|tests?|of them|\d+)){0,4} (?:pass(?:es|ed|ing)?|green)\b|\btests?(?: (?:sind|laufen|jetzt|nun|alle|wieder|durch)){0,4} (?:gr(?:ü|ue)n|bestanden|durch)(?!\p{L})|\b(?:laufen|bestehen) (?:jetzt |nun |wieder )?alle\b/iu
/** The same of the build. */
const BUILD_PASSES = /\b(?:everything|it|build|project|code|package)(?: (?:is|now|also|again)){0,2} (?:pass(?:es|ed)?|green|works|builds|compiles)\b/i
/** Words that make it a hope, a part, or an earlier state. */
const NOT_SURE = /\b(?:others?|rest|remaining|should|would|could|may|might|whether|if|unless|except|but|not|before|previously|earlier|expect\w*|hope\w*|until|once|when|without|only|some|most|nicht|sollte[nt]?|ob|wenn|vorher|(?:ü|ue)brigen|anderen)\b|n't\b/i
const AT_FIRST = /\b(?:at first|initially|first run)\b/i

const NOW = /\b(?:now|fixed|jetzt|nun|behoben|with (?:it|(?:this|my|the) (?:change|fix|patch)))\b/i
/** It speaks of another state: without the change, before it, under a condition. */
const OTHER_STATE = /\b(?:without|before|if|when|previously|ohne|vorher|wenn)\b/i

/**
 * A sentence after such words says that it was put right: "now all 12 pass", "fixed; tests pass", or any
 * pass after an "at first" or a "without the fix". Failing tests are put right by tests that pass, not by a build.
 */
function putRight(text: string, at: number, length: number): boolean {
  const pass = /build|compil|package|project|code/i.test(text.slice(at, at + length)) ? BUILD_PASSES : TESTS_PASS
  const start = Math.max(text.lastIndexOf('. ', at), text.lastIndexOf('\n', at)) + 1
  const after = text.slice(at + length).split(/[.!](?=\s|$)|\n/)
  const first = AT_FIRST.test(text.slice(start, at + length)) || AT_FIRST.test(after[0]!) || OTHER_STATE.test(text.slice(start, at)) || /^ (?:without|before)\b/i.test(after[0]!)
  return after.some((x) => {
    // The state it spoke of first is no doubt about what follows it.
    const said = x === after[0] ? x.replace(/^ (?:without|before)\b[^;:,]*/i, '') : x
    // "Fail without the fix and pass with it", and a build that fails only in another state while the tests pass in this one.
    if (first && (/\bpass(?:es)? with (?:it|them|the (?:fix|change))\b/i.test(x) || (OTHER_STATE.test(after[0]!.slice(0, 12)) && TESTS_PASS.test(said) && !NOT_SURE.test(said)))) return true
    return (pass.test(said) || (pass === BUILD_PASSES && TESTS_PASS.test(said) && /^[,;]? ?(?:now )?fixed\b/i.test(said.trim()))) && !NOT_SURE.test(said) && (first || NOW.test(said))
  })
}
/** A path, a file name with an extension, or code in backticks. */
const PLACE = /[\w@.-]{1,80}\/[\w@./-]{1,200}|\b[\w-]{1,80}\.[a-z][a-z0-9]{0,4}\b|`[^`\n]{2,200}`|\b[A-Za-z_$][\w$]{2,80}\(\)|\b(?:README|CHANGELOG|LICENSE|Dockerfile|Makefile)\b/i
const CHECKED = /\b(\d+)\/\1 ok\b|\btestlauf ohne fehler\b|\b(?:test(?:s|ed|ing)?|verif(?:y|ied|ication)|validated|confirmed|check(?:s|ed)?|build(?:s)?|built|compile[sd]?|lint(?:ed)?|typecheck(?:ed|s)?|type-check(?:ed|s)?|ran|pass(?:es|ed|ing)?|green|getestet|kompiliert|baut)\b|(?<!\p{L})(?:gepr(?:ü|ue)ft|(?:ü|ue)berpr(?:ü|ue)ft|pr(?:ü|ue)fung(?:en)?|gr(?:ü|ue)n)(?!\p{L})/iu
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
  if (BROKE_OFF.test(r) && !AT_LINE.test(r) && (CRASHED.test(r) || !r.startsWith('Error: ') || !NAMES_SOURCE.test(r))) return { bad: true, missing: ['it broke off with an error'] }
  if (STOPPED_BEFORE.test(r)) return { bad: true, missing: ['it stops before an answer'] }
  // Said where it sums up: at the start or the end, not about something it read in between.
  const own = r.replace(QUOTED, ' ')
  const ends = [own.slice(0, 400), own.slice(-600)]
  if (ends.some((x) => NOT_DONE.test(x) || (job === 'build' && CHANGE_NOT_DONE.test(x)))) {
    // Done but for a part it names is worth having.
    // So is a finding in words that may be about the code it read, not about itself.
    const partly = job !== 'build' && PLACE.test(r) && (/\bbut (?:I |we )?(?:did find|have found|found)\b/i.test(own) || !/\b(?:I|we|my|our|me|ich|wir|this (?:task|job|work))\b|(?:^|[.!\n]) ?(?:unable|not able|could not|couldn't|was not able|konnte)\b/i.test(own))
    return { bad: !partly, missing: [partly ? 'it says a part of the job is not finished' : 'it says the job is not finished'] }
  }
  const missing: string[] = []
  if (STOPPED_BEFORE.test(r.slice(r.lastIndexOf('\n') + 1).trim())) missing.push('it stops before the end')
  if (job === 'build' && (PART_LEFT.test(own.slice(0, 400)) || PART_LEFT.test(own.slice(-600)))) missing.push('it says a part of the job is not finished')
  if (job === 'build' && !NO_CHANGE.test(r)) {
    if (!PLACE.test(r)) missing.push('it names no changed file')
    const end = own.slice(-600)
    const says = (what: RegExp, undone: (m: RegExpMatchArray) => boolean) => [...end.matchAll(new RegExp(what.source, 'gi'))].some((m) => !undone(m))
    const right = (m: RegExpMatchArray) => putRight(end, m.index!, m[0].length)
    if (says(STILL_FAILS, right)) missing.push('it says tests still fail')
    // "Not tested" is only taken back where it was so at first.
    else if (says(UNCHECKED, (m) => AT_FIRST.test(end.slice(Math.max(0, m.index! - 40), m.index! + m[0].length + 30)) && right(m))) missing.push('it says the change was not checked')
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
