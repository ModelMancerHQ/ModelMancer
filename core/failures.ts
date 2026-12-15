// Smart escalation (feature): reads why a check failed, because different failures need
// different fixes. Following Anthropic's guidance: "under-tried → more effort, knowledge gap →
// bigger model". Pure functions.

import { allCommands, bareWords, checkOf, type ShellCommand } from './shell'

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
const anyOf = (flags: string, parts: RegExp[]) => new RegExp(parts.map((p) => `(?:${p.source})`).join('|'), flags)

/** The run as a whole failed, whatever a count of single tests says. */
const RUN_FAILED = [
  /^[ \t]*FAIL[ \t]+\S*[.\/]\S*[ \t]*(?:\(\d[^)\n]*\)|\[[^\]\n]*\]|[\d.]+s|>[^\n]*)?[ \t]*$/, // a test file, by name
  /^Test Suites:[^\n]{0,80}\b[1-9]\d* failed/,
  /^\W{0,6}cancelled [1-9]\d*[ \t]*$/,
  /threshold[^\n]{0,80}not met|does not meet[^\n]{0,40}threshold/, // coverage
  /Command failed with exit code [1-9]\d*\.?[ \t]*$|exiting with code [1-9]|Process completed with exit code [1-9]|^[ \t]*● Test suite failed to run/,
  /ERR_PNPM_RECURSIVE_RUN_FIRST_FAIL|^[ \t]*Failed:[ \t]+\S+#\S+|^\W{0,6}[1-9]\d*\/\d+ failed/, // several packages
  /^(?:zsh: |bash: line \d+: +\d+ )?(?:[Ss]egmentation fault|Killed)\b/,
  /^(?:✖ )?Failed to compile|error during build|^\[!\] \S*Error\b|error TS\d+|^[^\s:]+\.go:\d+:\d+: /, // compilers and bundlers
  /^npm (?:ERR!|error)|ELIFECYCLE/,
  /[1-9]\d* problems? \([1-9]\d* errors?|ESLint found too many warnings|^Found [1-9]\d* errors? in /, // linters and type checks
  // Another runner's or wrapper's last word, behind a clean count.
  /^=+ [^\n]{0,80}\b[1-9]\d* (?:failed|errors?)\b[^\n]{0,80}=+[ \t]*$|^[ \t]*[1-9]\d* (?:failed|interrupted|did not run|uncaught exceptions?|unhandled rejections?)[ \t]*$/,
  /^\W{0,6}\d+ passed, [1-9]\d* failed|^[ \t]*(?:(?:Type )?Errors|Test Files)[ \t]+[1-9]\d* (?:errors?|failed)|^[ \t]*not ok \d+(?![^\n]*# (?:TODO|SKIP))/,
  /^(?:Abort trap|Terminated\b|Aborted\b|FATAL ERROR:|INTERNALERROR>)|^(?:\S+: )?(?:line \d+: +)?\d+ Killed\b|^zsh: killed\b|^Node\.js v\d|^➤ YN0000: [^\n]*\bfailed\b|^exit status [1-9]/,
  /^error: (?:script "[^"\n]*" exited with code [1-9]|doctest failed|test failed|Uncaught\b)|^g?make(?:\[\d+\])?: \*\*\* |^lerna ERR!/,
  /^(?:ERROR: )?Coverage failure|less than fail-under|^[ \t]*[\w.-]+: FAIL(?: code [1-9]|[ \t]*$)/,
]
const SAYS_FAILED = anyOf('im', [
  ...RUN_FAILED,
  /\b[1-9]\d* (?:tests? )?(?:fail|failed|failing|failures?|errors?)\b|^\s*(?:FAIL|FAILED)\b|^--- FAIL|test result: FAILED|\bFAILED \(/,
  /^\S* ?fail [1-9]|^✖ failing tests|^Failed! |\b(?:Failures|Errors): [1-9]/,
  /BUILD FAIL(?:ED|URE)|\*\* (?:TEST|BUILD) FAILED \*\*|error\[E\d+\]|could not compile|^make(?:\[\d+\])?: \*\*\*/,
  /^E {3,}(?:assert|\w*Error)\b|^Traceback \(most recent call last\)/,
  /Code style issues found|\bwould reformat\b/,
])
const SAYS_PASSED = anyOf('im', [
  /\b\d+ (?:tests? )?(?:pass|passed|passing)\b|test result: ok|^ok\s+\S+|^OK(?: \(|, but there were issues|$)|^\S* ?fail 0\s*$|^Passed! /,
  /BUILD SUCCE(?:SS|EDED)|^\s*Finished .*profile/,
  /All checks passed|Validation passed|Success: no issues found|All matched files use|\d+ files? (?:would be|already|left) (?:left )?(?:unchanged|formatted)/,
  /Found 0 errors|\b0 (?:fail|failed|failures|errors)\b/,
])

/** A bundler's step went well: later steps may still fail, in words of their own. */
const STEP_PASSED = /^\W{0,4}(?:built in [\d.]+ ?m?s|Compiled successfully)/im
const ANY_TROUBLE = /error|fail|exit(?:ed|ing)|unhandled|cannot|could not|couldn't|invalid|^Node\.js v\d/im

/** A test that passed, by its name. */
const PASSED_LINE = /^[ \t]*(?!\W{0,6}\d+ passed, [1-9]\d* failed)(?:✔|✓|√|ok \d+|\(pass\)|PASS\b|--- PASS)[^\n]*$|^[^\n]{0,500}(?:\.\.\. ok|\bPASSED)[ \t]*(?:\[[^\]\n]{0,20}\])?[ \t]*$/gm
/** The runner's own count of tests: none failed, or some did. */
const COUNTS_NONE = /^\W{0,6}fail(?:ed|ures?)?:? 0[ \t]*$|^[ \t]*0 fail[ \t]*$|^Tests:[ \t]+(?:\d+ (?:skipped|todo|passed), )*\d+ passed, \d+ total|^[ \t]*Tests[ \t]+\d+ passed \(\d+\)|^ok \| \d+ passed \| 0 failed/m
const COUNTS_SOME = anyOf('m', [...RUN_FAILED, /^\W{0,6}fail(?:ed|ures?)?:? [1-9]|^[ \t]*[1-9]\d* fail\b|^Tests:[^\n]{0,80}\b[1-9]\d* failed|\d fail\n(?:[^\n]*expect\(\) calls[ \t]*\n)?[ \t]*[1-9]\d* errors?[ \t]*$/])

/** What a check's own output says: failed (false), passed (true), or nothing clear (null). */
export function outputVerdict(output: string): boolean | null {
  const o = output.slice(-20_000).replace(/\x1b\[[\d;]*m/g, '').replace(/\r\n/g, '\n')
  const rest = o.replace(PASSED_LINE, '')
  // A runner's own count decides before any other words: a test may be named "shows 2 errors".
  if (COUNTS_NONE.test(o) && !COUNTS_SOME.test(rest)) return true
  return SAYS_FAILED.test(rest) ? false : SAYS_PASSED.test(o) || (STEP_PASSED.test(o) && !ANY_TROUBLE.test(o)) ? true : null
}

const shortHash = (text: string): string => {
  let h = 0
  for (let i = 0; i < text.length; i++) h = (h * 31 + text.charCodeAt(i)) | 0
  return (h >>> 0).toString(36)
}

/** `! npm test`: its exit code says the opposite. */
const turned = (c: ShellCommand): boolean => c.words.slice(0, 3).includes('!')

const PRINTS = /^(echo|printf)$/
const CODE = /\$\?|\$\{PIPESTATUS\[0\]\}/
const PRINTED_FAILURE = /\b\w*(?:exit|code|status|result|rc)\w*\W{0,4}[1-9]\d{0,2}[ \t]*$/im

/**
 * The exit code a line prints itself right behind the check (`npm test; echo "exit: $?"`): whether it was
 * 0; null when it prints none. Found by the words printed around it, and when several print the same words,
 * by its place among them.
 */
function printedExit(all: readonly ShellCommand[], i: number, output: string): boolean | null {
  // `$?` is the code of the command right before it; PIPESTATUS[0] that of the first in the pipe.
  let at = i + 1
  while (all[at - 1]?.then === '|') at++
  const text = (c: ShellCommand | undefined) => (c && PRINTS.test(c.words[0] ?? '') ? c.words.slice(1).join(' ').replace(/\\n$/, '') : '')
  const mine = text(all[at])
  const code = mine.match(CODE)?.[0]
  if (!code || all[at - 1]!.then !== ';' || (code === '$?' && at !== i + 1) || (at > i + 1 && all[i - 1]?.then === '|')) return null
  const [before, after] = [mine.slice(0, mine.indexOf(code)), mine.slice(mine.indexOf(code) + code.length)]
  if (/\$/.test(before + after)) return null
  const plain = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const printed = [...output.matchAll(new RegExp(`^[ \\t]*${plain(before)}(\\d{1,3})${plain(after)}[ \\t\\r]*$`, 'gm'))]
  const same = all.map((c, k) => ({ k, t: text(c) })).filter((x) => x.t === mine)
  return printed.length === same.length ? Number(printed[same.findIndex((x) => x.k === at)]![1]) === 0 : null
}

/** The folder it was to run in is not there: the check never ran. */
const NO_FOLDER = /^[^\n]{0,60}\bcd:[^\n]{0,200}(?:no such file or directory|not a directory)/im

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
  // An exit code it printed and nobody could place: then a good count is not the last word.
  const read = outputVerdict(output)
  const said = read && /\$\?|PIPESTATUS/.test(command) && PRINTED_FAILURE.test(output) ? null : read
  if (failed && said === null && NO_FOLDER.test(output) && all.slice(0, at[0]!.i).some((c) => c.words[0] === 'cd')) return at.map((x) => ({ key: x.key, scope: x.scope, passed: null }))
  // From the check to the end, does its failure reach the exit code?
  const reaches = (i: number) => all.slice(i, -1).every((c) => c.then === '&&' || (c.then === '|' && pipefail) || (c.then === ';' && stops))
  const here = at.filter((x) => all[x.i]!.then !== '&')
  const printed = here.map((x) => (failed || turned(all[x.i]!) || reaches(x.i) ? null : printedExit(all, x.i, output)))
  const runs: CheckRun[] = here.map((x, i) => ({ key: x.key, scope: x.scope, passed: failed ? null : turned(all[x.i]!) ? said : reaches(x.i) ? true : printed[i] ?? said }))
  const last = here.at(-1)
  if (last && turned(all[last.i]!)) return runs.map((r, i) => (i < runs.length - 1 ? r : { ...r, passed: said ?? (last.i === all.length - 1 && all[last.i]!.words[0] === '!' ? failed : null) }))
  if (!failed || !runs.length) {
    // With one output for several checks, it cannot say which of them failed: the last one speaks.
    return runs.length > 1 && said === false ? runs.map((r, i) => (r.passed === false && printed[i] === null && i < runs.length - 1 ? { ...r, passed: null } : r)) : runs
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
