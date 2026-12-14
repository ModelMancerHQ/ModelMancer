// Smart escalation (feature): reads why a check failed, because different failures need
// different fixes. Following Anthropic's guidance: "under-tried → more effort, knowledge gap →
// bigger model". Pure functions.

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

/** A stable key for a check command, so variants of one test command count together. */
export function checkKey(command: string): string | null {
  const m = command.match(/\b(pytest|jest|vitest|mocha|playwright test|cypress run|go (test|vet|build)|cargo (test|build|check|clippy)|npm (run )?(test|build|lint|check|typecheck)|pnpm (run )?(test|build|lint|typecheck)|yarn (test|build|lint|typecheck)|bun test|deno test|tsc|ruff|mypy|eslint|rubocop|rspec|phpunit|make (test|check|build|lint)|gradlew? (test|build|check)|mvn (test|verify|package)|dotnet (test|build)|swift (test|build)|xcodebuild|claude plugin (test|validate)|python3? -m (pytest|unittest))\b/)
  return m ? m[0] : null
}

/** A short fingerprint of a failure, to tell a repeat of the same failure from a new one. */
export function failureFingerprint(output: string): string {
  const lines = output.split('\n').filter((l) => /error|fail|assert|expected|panic|exception/i.test(l)).slice(0, 6)
  const norm = lines.join('|').replace(/\d+(\.\d+)?/g, '#').replace(/0x[0-9a-f]+/gi, '#').replace(/\s+/g, ' ')
  let h = 0
  for (let i = 0; i < norm.length; i++) h = (h * 31 + norm.charCodeAt(i)) | 0
  return (h >>> 0).toString(36)
}

export interface CheckHistory {
  /** Results in order: true passed, false failed; with the fingerprint of each failure. */
  runs: { passed: boolean; fingerprint?: string; kind?: FailureKind; changedSince: boolean }[]
}

/**
 * Flaky: the check both passed and failed with no file changed in between.
 */
export function isFlaky(h: CheckHistory): boolean {
  for (let i = 1; i < h.runs.length; i++) {
    const a = h.runs[i - 1]!
    const b = h.runs[i]!
    // `changedSince` on a run means files changed after it: flaky only if nothing changed between a and b.
    if (a.passed !== b.passed && !a.changedSince) return true
  }
  return false
}

export type EscalationStep = 'none' | 'retry' | 'effort' | 'model' | 'debugging' | 'ask'

/**
 * What to do after a failed check:
 * - environment: nothing; mechanical: retry at the same level, and add effort once there have
 *   been 4 failures with the last 3 mechanical;
 * - logic, first repeat: one more effort; same logic failure again after that: a stronger model;
 * - flaky: treat as a debugging task; past the automatic limit: hand back to the person.
 */
export function nextStep(h: CheckHistory, autoEscalations: number, maxAuto = 2): EscalationStep {
  const last = h.runs[h.runs.length - 1]
  if (!last || last.passed) return 'none'
  if (isFlaky(h)) return 'debugging'
  if (last.kind === 'environment') return 'none'
  const fails = h.runs.filter((r) => !r.passed)
  if (last.kind === 'mechanical') return fails.slice(-3).every((r) => r.kind === 'mechanical') && fails.length >= 4 ? (autoEscalations < maxAuto ? 'effort' : 'ask') : 'retry'
  const sameAsBefore = fails.length >= 2 && fails[fails.length - 2]!.fingerprint === last.fingerprint
  if (fails.length < 2) return 'retry'
  if (autoEscalations >= maxAuto) return 'ask'
  return sameAsBefore && autoEscalations >= 1 ? 'model' : 'effort'
}
