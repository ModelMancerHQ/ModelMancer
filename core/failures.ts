// Smart escalation (feature): reads why a check failed, because different failures need
// different fixes. Following Anthropic's guidance: "under-tried → more effort, knowledge gap →
// bigger model". Pure functions.

import { allCommands, bareWords, checkOf } from './shell'

export type FailureKind =
  | 'mechanical' // syntax, type, import, lint, formatting: retry at the same level
  | 'logic' // assertion or wrong behaviour: more effort
  | 'environment' // missing tool, network, permissions, timeouts: not the model's fault
  | 'unknown'

const MECHANICAL = /\b(SyntaxError|IndentationError|TypeError: .* is not a function|error TS\d+|TS\d{4}:|cannot find (module|name|symbol)|ModuleNotFoundError|ImportError|unresolved import|undefined: |is not defined|expected .* found|unexpected token|lint|eslint|prettier|ruff|flake8|E\d{3} |W\d{3} |rustc.*E0\d{3}|error\[E0\d{3}\]|mypy|incompatible type)/i
const LOGIC = /\b(AssertionError|assert(ion)? failed|expected:? .{0,80}(received|got|but was|actual)|toEqual|toBe\(|FAIL(ED)?\b|\d+ (failed|failing)|panicked at|wrong answer|mismatch|snapshot)/i
const ENVIRONMENT = /\b(command not found|No such file or directory|ENOENT|EACCES|permission denied|ECONNREFUSED|ETIMEDOUT|timed? ?out|network|rate limit|out of memory|killed|docker daemon|could not resolve host|certificate)/i

export function failureKind(output: string): FailureKind {
  const o = output.slice(-20_000)
  if (ENVIRONMENT.test(o) && !LOGIC.test(o)) return 'environment'
  if (LOGIC.test(o)) return 'logic'
  if (MECHANICAL.test(o)) return 'mechanical'
  return 'unknown'
}

/** A stable key for the check a command runs, so variants of one test command count together; null: it runs none. */
export function checkKey(command: string): string | null {
  for (const c of allCommands(command)) {
    const key = checkOf(c)
    if (key) return key
  }
  return null
}

/** One check a command ran. `passed`: null when neither the exit code nor the output says. */
export interface CheckRun {
  key: string
  passed: boolean | null
  /** A short hash of what it was asked to check: a subset passing says nothing of the whole suite. */
  scope: string
}

// How tools say it themselves, for when the exit code is another command's (`npm test | tail`).
const SAYS_FAILED =
  /\b[1-9]\d* (tests? )?(fail|failed|failing|failures?|errors?)\b|^\s*(FAIL|FAILED)\b|^--- FAIL|test result: FAILED|\bFAILED \(|error TS\d+|^npm (ERR!|error)|ELIFECYCLE|BUILD FAIL(ED|URE)|[1-9]\d* problems? \([1-9]|error\[E\d+\]|^\S* ?fail [1-9]|^✖ failing tests|^E {3,}(assert|\w*Error)\b|Code style issues found|\bwould reformat\b|^Traceback \(most recent call last\)|^make(\[\d+\])?: \*\*\*|could not compile|\b(Failures|Errors): [1-9]|\*\* (TEST|BUILD) FAILED \*\*|^(✖ )?Failed to compile|^\[!\] \S*Error\b|Command failed with exit code [1-9]|ERR_PNPM_RECURSIVE_RUN_FIRST_FAIL|^[ \t]*Failed:[ \t]+\S+#\S+|^\W{0,6}[1-9]\d*\/\d+ failed|^(bash: line \d+: +\d+ )?(Segmentation fault|Killed)\b|error during build|threshold[^\n]{0,80}not met|does not meet[^\n]{0,40}threshold|^\W{0,6}cancelled [1-9]\d*[ \t]*$/im
const SAYS_PASSED =
  /\b\d+ (tests? )?(pass|passed|passing)\b|test result: ok|^ok\s+\S+|^OK( \(|$)|^\S* ?fail 0\s*$|BUILD SUCCESS|All checks passed|Validation passed|Success: no issues found|All matched files use|\d+ files? (would be|already|left) (left )?(unchanged|formatted)|Found 0 errors|\b0 (fail|failed|failures|errors)\b|^\s*Finished .*profile/im

/** A test that passed, by its name. */
const PASSED_LINE = /^[ \t]*(?:✔|✓|√|ok \d+|\(pass\)|PASS\b|--- PASS)[^\n]*$|^[^\n]{0,500}(?:\.\.\. ok|\bPASSED)[ \t]*(?:\[[^\]\n]{0,20}\])?[ \t]*$/gm
const COUNTS_NONE = /^\W{0,6}fail(?:ed|ures?)?:? 0[ \t]*$|^[ \t]*0 fail[ \t]*$|^Tests:[ \t]+(?:\d+ (?:skipped|todo|passed), )*\d+ passed, \d+ total/m
const COUNTS_SOME = /^\W{0,6}fail(?:ed|ures?)?:? [1-9]|^[ \t]*[1-9]\d* fail\b|^Tests:[^\n]{0,80}\b[1-9]\d* failed|^\W{0,6}cancelled [1-9]\d*[ \t]*$|^Test Suites:[^\n]{0,80}\b[1-9]\d* failed|\d fail\n[ \t]*[1-9]\d* errors?[ \t]*$|^[ \t]*FAIL[ \t]+\S*[.\/]\S*|threshold[^\n]{0,80}not met|does not meet[^\n]{0,40}threshold|Command failed with exit code [1-9]|ERR_PNPM_RECURSIVE_RUN_FIRST_FAIL|^[ \t]*Failed:[ \t]+\S+#\S+|^\W{0,6}[1-9]\d*\/\d+ failed|^(bash: line \d+: +\d+ )?(Segmentation fault|Killed)\b|^Failed to compile|error during build|^npm (ERR!|error)|ELIFECYCLE|error TS\d+|[1-9]\d* problems? \([1-9]/m

/** What a check's own output says: failed (false), passed (true), or nothing clear (null). */
export function outputVerdict(output: string): boolean | null {
  const o = output.slice(-20_000).replace(/\x1b\[[\d;]*m/g, '')
  // A runner's own count decides before any other words: a test may be named "shows 2 errors".
  if (COUNTS_NONE.test(o) && !COUNTS_SOME.test(o)) return true
  return SAYS_FAILED.test(o.replace(PASSED_LINE, '')) ? false : SAYS_PASSED.test(o) ? true : null
}

const shortHash = (text: string): string => {
  let h = 0
  for (let i = 0; i < text.length; i++) h = (h * 31 + text.charCodeAt(i)) | 0
  return (h >>> 0).toString(36)
}

/** Runs in the background: its result comes later, and is not this command's. */
const IN_BACKGROUND = /^\s*(Command (was )?(running|moved|started) (in|to) (the )?background|Background (command|task) started)/i

/**
 * The checks a finished command ran and how each went. The line's exit code is its last command's:
 * it speaks for a check only where nothing after the check hides it. Otherwise the output decides.
 */
export function checkRuns(command: string, failed: boolean, output: string): CheckRun[] {
  const all = allCommands(command)
  const at = all.map((c, i) => ({ i, key: checkOf(c), scope: shortHash(c.words.join(' ')) })).filter((x): x is { i: number; key: string; scope: string } => !!x.key)
  if (!at.length || IN_BACKGROUND.test(output)) return []
  const pipefail = /\bset\s+-[a-z]*o\s+pipefail\b/.test(command)
  const stops = /\bset\s+-[a-z]*e/.test(command)
  const said = outputVerdict(output)
  // From the check to the end, does its failure reach the exit code?
  const reaches = (i: number) => all.slice(i, -1).every((c) => c.then === '&&' || (c.then === '|' && pipefail) || (c.then === ';' && stops))
  const here = at.filter((x) => all[x.i]!.then !== '&')
  const runs: CheckRun[] = here.map((x) => ({ key: x.key, scope: x.scope, passed: failed ? null : reaches(x.i) ? true : said }))
  if (!failed || !runs.length) {
    // With one output for several checks, it cannot say which of them failed: the last one speaks.
    return runs.length > 1 && said === false ? runs.map((r, i) => (r.passed === false && i < runs.length - 1 ? { ...r, passed: null } : r)) : runs
  }
  // Something failed. A type, lint or syntax error belongs to the first check of that sort, else the last one ran.
  const kind = failureKind(output)
  const first = kind === 'mechanical' ? runs.findIndex((r) => /tsc|lint|type|mypy|pyright|ruff|vet|clippy|build|check/i.test(r.key)) : -1
  const who = first >= 0 ? first : runs.length - 1
  // Nothing but the check can have failed, or the output says it did. (A grep behind it also ends with 1 when it finds nothing.)
  const others = all.slice(here[here.length - 1]!.i + 1).some((c) => !/^(echo|printf|true|tail|head|cat|tee|sed|awk|wc|sort)$/.test(bareWords(c.words)[0] ?? ''))
  const result = said === true && others ? true : said === null && others ? null : false
  const led = (i: number) => all.slice(here[i]!.i, here[who]!.i).every((c) => c.then === '&&')
  return runs.map((r, i) => (i === who ? { ...r, passed: result } : i < who && led(i) ? { ...r, passed: true } : r))
}

/** A short fingerprint of a failure, to tell a repeat of the same failure from a new one. */
export function failureFingerprint(output: string): string {
  const lines = output.split('\n').filter((l) => /error|fail|assert|expected|panic|exception/i.test(l)).slice(0, 6)
  return shortHash(lines.join('|').replace(/\d+(\.\d+)?/g, '#').replace(/0x[0-9a-f]+/gi, '#').replace(/\s+/g, ' '))
}

export interface CheckHistory {
  /** Results in order: true passed, false failed; with the fingerprint of each failure. */
  runs: { passed: boolean; fingerprint?: string; kind?: FailureKind; changedSince: boolean; /** What was asked to be checked (CheckRun). */ scope?: string; /** Nothing had been changed in the task yet. */ before?: true }[]
}

/**
 * Flaky: the same check both passed and failed with no file changed in between. One test file passing
 * and the whole suite failing is no such thing.
 */
export function isFlaky(h: CheckHistory): boolean {
  for (let i = 1; i < h.runs.length; i++) {
    const a = h.runs[i - 1]!
    const b = h.runs[i]!
    // `changedSince` on a run means files changed after it: flaky only if nothing changed between a and b.
    if (a.passed !== b.passed && !a.changedSince && a.scope === b.scope && a.kind !== 'environment' && b.kind !== 'environment') return true
  }
  return false
}

export type EscalationStep = 'none' | 'retry' | 'effort' | 'model' | 'debugging' | 'ask'

/**
 * What to do after a failed check:
 * - environment: nothing; mechanical: retry at the same level, and add effort once there have
 *   been 4 failures with the last 3 mechanical;
 * - logic, first repeat: one more effort; same logic failure again after that: a stronger model;
 * - what failed before anything was changed is where the task began, not a failed attempt;
 * - flaky: treat as a debugging task; past the automatic limit: hand back to the person.
 */
export function nextStep(h: CheckHistory, autoEscalations: number, maxAuto = 2): EscalationStep {
  const last = h.runs[h.runs.length - 1]
  if (!last || last.passed) return 'none'
  if (isFlaky(h)) return 'debugging'
  if (last.kind === 'environment') return 'none'
  // A failure from before the first change counts only where no change was ever seen (an edit may have gone unseen).
  const tried = h.runs.some((r) => !r.before || r.changedSince)
  const fails = h.runs.filter((r) => !r.passed && r.kind !== 'environment' && !(tried && r.before))
  if (!fails.length) return 'none'
  if (last.kind === 'mechanical') return fails.slice(-3).every((r) => r.kind === 'mechanical') && fails.length >= 4 ? (autoEscalations < maxAuto ? 'effort' : 'ask') : 'retry'
  const sameAsBefore = fails.length >= 2 && fails[fails.length - 2]!.fingerprint === last.fingerprint
  if (fails.length < 2) return 'retry'
  if (autoEscalations >= maxAuto) return 'ask'
  return sameAsBefore && autoEscalations >= 1 ? 'model' : 'effort'
}
