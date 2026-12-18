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
  /[1-9]\d* problems? \([1-9]\d* errors?|ESLint found too many warnings|^Found [1-9]\d* errors?(?: in |\.?[ \t]*(?:\(|\[|$))/, // linters and type checks
  // Another runner's or wrapper's last word, behind a clean count.
  /^=+ [^\n]{0,80}\b[1-9]\d* (?:failed|errors?)\b[^\n]{0,80}=+[ \t]*$|^[ \t]*[1-9]\d* (?:failed|interrupted|did not run|uncaught exceptions?|unhandled rejections?)[ \t]*$/,
  /^\W{0,6}\d+ passed, [1-9]\d* failed|^[ \t]*(?:(?:Type )?Errors|Test Files)[ \t]+[1-9]\d* (?:errors?|failed)|^[ \t]*not ok \d+(?![^\n]*# (?:TODO|SKIP))/,
  /^(?:Abort trap|Terminated\b|Aborted\b|FATAL ERROR:|INTERNALERROR>)|^(?:\S+: )?(?:line \d+: +)?\d+ Killed\b|^zsh: killed\b|^Node\.js v\d|^➤ YN0000: [^\n]*\bfailed\b|^exit status [1-9]/,
  /^error: (?:script "[^"\n]*" exited with code [1-9]|doctest failed|test failed|Uncaught\b)|^g?make(?:\[\d+\])?: \*\*\* |^lerna ERR!/,
  /^(?:ERROR: )?Coverage failure|less than fail-under|^[ \t]*[\w.-]+: FAIL(?: code [1-9]|[ \t]*$)/,
]
const SAYS_FAILED = anyOf('im', [
  ...RUN_FAILED,
  /\b[1-9]\d* (?:tests? )?(?:fail|failed|failing|failures?|errors?)\b|^[ \t]*(?:FAIL|FAILED)\b|^--- FAIL|test result: FAILED|\bFAILED \(/,
  /^\S* ?fail [1-9]|^✖ failing tests|^Failed! |\b(?:Failures|Errors): [1-9]/,
  /BUILD FAIL(?:ED|URE)|\*\* (?:TEST|BUILD) FAILED \*\*|error\[E\d+\]|could not compile|^make(?:\[\d+\])?: \*\*\*/,
  /^E {3,}(?:assert|\w*Error)\b|^Traceback \(most recent call last\)/,
  /Code style issues found|\bwould reformat\b|^Would reformat: /,
])
/** The same as the tools write it: "Failed to load cache" in a log is none of them. */
const SAYS_FAILED_EXACTLY = new RegExp(SAYS_FAILED.source, 'm')
const SAYS_PASSED = anyOf('im', [
  /\b\d+ (?:tests? )?(?:pass|passed|passing)\b|test result: ok|^ok\s+\S+|^OK(?: \(|, but there were issues|$)|^\S* ?fail 0\s*$|^Passed! /,
  /BUILD SUCCE(?:SS|EDED)|^[ \t]*Finished .*profile/,
  /All checks passed|Validation passed|Success: no issues found|All matched files use|\d+ files? (?:would be|already|left) (?:left )?(?:unchanged|formatted)/,
  /Found 0 errors|\b0 (?:fail|failed|failures|errors)\b/,
])

/** A bundler's step went well: later steps may still fail, in words of their own. */
const STEP_PASSED = /^\W{0,4}(?:built in [\d.]+ ?m?s|Compiled successfully)/im
const ANY_TROUBLE = /error|fail|exit(?:ed|ing)|unhandled|cannot|could not|couldn't|invalid|^Node\.js v\d/im

/** A test that passed, by its name. */
const PASSED_LINE = /^[ \t]*(?!\W{0,6}\d+ passed, [1-9]\d* failed)(?:✔|✓|√|ok \d+|\(pass\)|PASS\b|--- PASS)[^\n]*$|^[^\n]{0,500}(?:\.\.\. ok|\bPASSED)[ \t]*(?:\[[^\]\n]{0,20}\])?[ \t]*$/gm
/** The runner's own count of tests: none failed, or some did. */
const COUNTS_NONE = /^\W{0,6}fail(?:ed|ures?)?:? 0[ \t]*$|^[ \t]*0 fail[ \t]*$|^Tests:[ \t]+(?:\d+ (?:skipped|todo|passed), )*\d+ passed, \d+ total|^[ \t]*Tests[ \t]+\d+ passed \(\d+\)|^ok \| \d+ passed \| 0 failed[^\n]*/gm
const COUNTS_SOME = anyOf('m', [...RUN_FAILED, /^\W{0,6}fail(?:ed|ures?)?:? [1-9]|^[ \t]*[1-9]\d* fail\b|^Tests:[^\n]{0,80}\b[1-9]\d* failed|\d fail\n(?:[^\n]*expect\(\) calls[ \t]*\n)?[ \t]*[1-9]\d* errors?[ \t]*$/])

/** A runner's word that something failed, wherever it stands: a later package that passed does not undo it. */
const RUNNER_FAILED = /^(?:--- )?FAIL(?:ED)?\b|^panic:|test result: FAILED|^E {3,}\S|^[ \t]*[1-9]\d* failing\b|^Traceback \(most recent call last\)/m
/** A runner's last word that all went well: Go's `ok pkg 0.1s`, unittest's `OK`, and the summaries of pytest, cargo and mocha. */
const RUNNER_OK = anyOf('gm', [
  /^ok[ \t]+\S+[ \t]+(?:[\d.]+s|\(cached\))[^\n]*$/,
  /^Ran [1-9]\d* tests? in [\d.]+s\n+OK(?: \([^)\n]*\))?[ \t]*$/,
  /^=+ [^\n]{0,80}\b\d+ passed\b[^\n]{0,120} in [\d.]+m?s[^\n]{0,40}=+[ \t]*$/,
  /^test result: ok\.[^\n]*$/,
  /^[ \t]*\d+ passing \([\d.]+m?s\)[ \t]*$/,
])

/** Before a runner's good last word: a step that failed on its own terms, though a log could hold such words too. Then nothing is clear. */
const MAYBE_FAILED = anyOf('im', [
  /^\W{0,6}[1-9]\d* (?:tests? )?(?:fail|failed|failing|failures?)\b|\b[1-9]\d* (?:failed|failures?), \d|\b(?:Failures|Errors): [1-9]|\bFAILED \(/,
  /^\W{0,4}[1-9]\d* errors?(?:, \d+ warnings?\b[^\n]*| generated\.?)?[ \t]*$/,
  /\b(?:exit(?:ed)?|failed)\b[^\n]{0,30}\b(?:code|status|with):? [1-9]|^nox > [^\n]*\bfailed\b|\bbuild failed\b/,
  /^\W{0,6}[1-9]\d* errors? in [\d.]+m?s|\bcommand not found\b|^[^\n]{1,100}\.{3,}(?:\([^)\n]{0,40}\))?Failed[ \t]*$/,
  // A compiler's or linter's line about a place in a file, or its own name before the error.
  /^[\w./\\-]{1,200}\.[a-z]\w{0,4}:\d+:\d+:? |^(?:[^\s:]{1,200}: )?[\w.+-]{1,40}: (?:fatal )?error: |^ERROR: [^\n]*\b(?:incorrectly|not formatted|violations?)\b/,
])
/** What a count of errors in a log looks like; every other sign of a failure is a tool's own word. */
const COUNTED_ERRORS = /\b[1-9]\d* (?:tests? )?(?:fail|failed|failing|failures?|errors?)\b|\b(?:Failures|Errors): [1-9]/gi
/** After a runner's good last word: the script or task runner around it speaks of a failure. */
const WRAPPER_TROUBLE = /^(?:error|fatal)\b|(?<![\w./\\-])fail(?:ed|ure)\b(?![\w/\\-]|\.\w| to exit gracefully)|\bexit(?:ed)?\b[^\n]{0,20}\b(?:code|status|with):? [1-9]/im

/** Where a runner's tests begin, by its own last word: what comes between the two may be what the tests print. */
const TESTS_BEGIN: [word: RegExp, begin: RegExp][] = [
  [/^Ran /, /^/], // unittest prints no beginning: a test may print a traceback before its dot, so what came before is unclear, never passed
  [/^=/, /^=+ test session starts =+$/m], // pytest
  [/^test result/, /^running \d+ tests?$/m], // cargo
  [/^ok/, /^=== RUN\b/m], // go test -v
  [/ passing \(/, /^\n {2}\S[^\n]*\n/m], // mocha: the first group's name, set in after an empty line
]
/** A runner's, npm's or make's own word that something failed: taken as that, though a test may print such a line too. */
const TESTS_FAILED = /^[ \t]*--- FAIL\b|^FAIL(?:\t|[ \t]*$)|^test result: FAILED|^test [^\n]{1,300} \.\.\. FAILED[ \t]*$|^[ \t]*[1-9]\d* failing[ \t]*$|^FAILED \(|^(?:FAILED|ERROR) \S+(?:::|\.py\b)|^=+ [^\n]{0,80}\b[1-9]\d* (?:failed|errors?)\b[^\n]{0,80}=+[ \t]*$|^E {3,}\S|^INTERNALERROR>|^Tests:[^\n]{0,80}\b[1-9]\d* failed|^npm (?:ERR!|error)|^g?make(?:\[\d+\])?: \*\*\* |^error: could not compile|^(?:ERROR|FAIL)\b[^\n]{0,40}\bcoverage\b/im

/**
 * One runner's tests ended well by its own last word, and every sign of a failure stands among what its
 * tests printed. Those signs may be a log ("exit status 1" in a test of an exit code), so they say nothing.
 */
function onlyLogged(rest: string, last: RegExpMatchArray | undefined): boolean {
  if (!last || TESTS_FAILED.test(rest)) return false
  const after = rest.slice(last.index! + last[0].length)
  if (SAYS_FAILED.test(after) || MAYBE_FAILED.test(after) || WRAPPER_TROUBLE.test(after)) return false
  // Part by part, each up to its runner's good last word: nothing may have failed before its tests began.
  let from = 0
  for (const word of [...rest.slice(0, last.index!).matchAll(RUNNER_OK), last]) {
    const part = rest.slice(from, word.index!)
    const begin = part.search(TESTS_BEGIN.find(([w]) => w.test(word[0]))?.[1] ?? /$^/)
    if (SAYS_FAILED.test(begin < 0 ? part : part.slice(0, begin))) return false
    from = word.index! + word[0].length
  }
  return true
}

/**
 * What a check's own output says: failed (false), passed (true), or nothing clear (null). `alone`: it is
 * one check's output, so words about errors before the runner's last word are its log, not another check's result.
 */
export function outputVerdict(output: string, alone = true): boolean | null {
  const o = output.slice(-20_000).replace(/\x1b\[[\d;]*m/g, '').replace(/\r\n/g, '\n')
  const rest = o.replace(PASSED_LINE, '')
  const ends = (what: RegExp) => [...rest.matchAll(what)].at(-1)
  const [count, word] = [ends(COUNTS_NONE), ends(RUNNER_OK)]
  // A runner's last good word, its count of tests or its summary. It stands for the tests, not for what ran around them.
  const last = !count || (word && word.index! > count.index!) ? word : count
  const after = last ? rest.slice(last.index! + last[0].length) : ''
  if (last && !COUNTS_SOME.test(rest) && (count || !RUNNER_FAILED.test(rest)) && !SAYS_FAILED.test(after)) {
    const before = rest.slice(0, last.index!)
    // Only a count of errors can be a log's; a formatter, compiler or build that failed before the tests still failed.
    // With a count of its own, a line that begins with FAIL is a program's word: the runner would have counted it.
    if (SAYS_FAILED_EXACTLY.test((last === count ? before.replace(/^[ \t]*FAIL(?:ED)?\b[^\n]*/gm, '') : before).replace(COUNTED_ERRORS, ''))) return alone && onlyLogged(rest, word) ? null : false
    if (MAYBE_FAILED.test(before) || MAYBE_FAILED.test(after) || WRAPPER_TROUBLE.test(after)) return null
    // With several checks in one output, a count of errors may be another one's.
    return alone || !SAYS_FAILED.test(before) ? true : null
  }
  if (SAYS_FAILED.test(rest)) return alone && onlyLogged(rest, word) ? null : false
  if (last && (RUNNER_FAILED.test(rest) || WRAPPER_TROUBLE.test(after))) return null
  return SAYS_PASSED.test(o) || (STEP_PASSED.test(o) && !ANY_TROUBLE.test(o)) ? true : null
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
  while (all[at - 1]?.joint === '|') at++
  const text = (c: ShellCommand | undefined) => (c && PRINTS.test(c.words[0] ?? '') ? c.words.slice(1).join(' ').replace(/\\n$/, '') : '')
  const mine = text(all[at])
  const code = mine.match(CODE)?.[0]
  if (!code || all[at - 1]!.joint !== ';' || (code === '$?' && at !== i + 1) || (at > i + 1 && all[i - 1]?.joint === '|')) return null
  const [before, after] = [mine.slice(0, mine.indexOf(code)), mine.slice(mine.indexOf(code) + code.length)]
  if (/\$/.test(before + after)) return null
  const plain = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const printed = [...output.matchAll(new RegExp(`^[ \\t]*${plain(before)}(\\d{1,3})${plain(after)}[ \\t\\r]*$`, 'gm'))]
  const same = all.map((c, k) => ({ k, t: text(c) })).filter((x) => x.t === mine)
  return printed.length === same.length ? Number(printed[same.findIndex((x) => x.k === at)]![1]) === 0 : null
}

/** Where Node.js or Python says that a program crashed, not which one. */
const CRASH_LINE = /^(?:Node\.js v\d|Traceback \(most recent call last\))[^\n]*$/gm
/** A program of one's own, or one that starts such a program. */
const PROGRAM = /^(?:node|deno|bun|tsx|npx|npm|pnpm|yarn|uv|python[\d.]*|bash|sh|zsh|\.{0,2}\/\S+)$/

const READS_BACK = /^(?:tail|head|cat|less|more|grep|egrep|fgrep|rg|sed|awk|tac|bat)$/

/** One file, however it is written: `./out.log`, `${LOG}`. */
const fileName = (w: string) => w.replace(/^(?:\.\/)+/, '').replace(/\$\{(\w+)\}/g, '$$$1')

/**
 * Its own output went to a file, and nothing after it reads that file back: what was printed is another
 * command's. Words printed only for how it ended (`npm test > log && echo OK || echo FAILED`) still count.
 */
function unseen(all: readonly ShellCommand[], i: number): boolean {
  const { away, joint } = all[i]!
  if (!away) return false
  const files = away.files.map(fileName)
  const after = all.slice(i + 1)
  if (/^(?:&&|\|\|)$/.test(joint) && after.every((c) => PRINTS.test(c.words[0] ?? ''))) return false
  return !after.some((c) => READS_BACK.test(bareWords(c.words)[0] ?? '') && c.words.some((w) => files.includes(fileName(w))))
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
  let read = outputVerdict(output, at.length === 1)
  // A crash among good results, where another program ran too: it may be that program's, so nothing is clear.
  if (read === false && all.some((c) => !checkOf(c) && PROGRAM.test(bareWords(c.words)[0] ?? '')) && outputVerdict(output.replace(CRASH_LINE, ''), at.length === 1) === true) read = null
  const said = read && /\$\?|PIPESTATUS/.test(command) && PRINTED_FAILURE.test(output) ? null : read
  if (failed && said === null && NO_FOLDER.test(output) && all.slice(0, at[0]!.i).some((c) => c.words[0] === 'cd')) return at.map((x) => ({ key: x.key, scope: x.scope, passed: null }))
  // With only its standard output gone, a failure on the screen is still its own where it is the only check (Jest writes to standard error).
  const saidOf = (i: number) => (!unseen(all, i) || (said === false && at.length === 1 && !all[i]!.away!.errors) ? said : null)
  // From the check to the end, does its failure reach the exit code?
  const reaches = (i: number) => all.slice(i, -1).every((c) => c.joint === '&&' || (c.joint === '|' && pipefail) || (c.joint === ';' && stops))
  const here = at.filter((x) => all[x.i]!.joint !== '&')
  const printed = here.map((x) => (failed || turned(all[x.i]!) || reaches(x.i) ? null : printedExit(all, x.i, output)))
  const runs: CheckRun[] = here.map((x, i) => ({ key: x.key, scope: x.scope, passed: failed ? null : turned(all[x.i]!) ? saidOf(x.i) : reaches(x.i) ? true : printed[i] ?? saidOf(x.i) }))
  const last = here.at(-1)
  if (last && turned(all[last.i]!)) return runs.map((r, i) => (i < runs.length - 1 ? r : { ...r, passed: saidOf(last.i) ?? (last.i === all.length - 1 && all[last.i]!.words[0] === '!' ? failed : null) }))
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
  const own = saidOf(here[who]!.i)
  const result = own === true && others ? true : own === null && others ? null : false
  const led = (i: number) => all.slice(here[i]!.i, here[who]!.i).every((c) => c.joint === '&&')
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
