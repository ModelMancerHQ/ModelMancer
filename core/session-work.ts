// What the work itself tells: files changed, commands run, checks passed or failed, risky places.

import { adviceEscalation, adviceRisk } from './advice'
import { type CheckHistory, checkRuns, failureFingerprint, failureKind, nextStep } from './failures'
import type { OutcomeSignals } from './learn'
import type { Tier } from './models'
import { higherRisk, type PathRisk, type PathRule, riskOf } from './paths'
import { autoTiers, effortRank, tierRank } from './planner'
import { policyFloors, type TeamPolicy } from './policy'
import { applied, cap, changeNote, planTask } from './session-pick'
import { type Env, type FinishedRef, limitsFor, soundsLikeFix, REWORK_MS, type State, type Task } from './session-state'
import { commitHashOf } from './settle'
import { allCommands, gitVerb, shellWrites } from './shell'
import { pickLabel } from './words'

/** Whether `text` names `path` as a whole path (`src/a.ts:12` or `/abs/src/a.ts`, not `src/a.tsx` or `xsrc/a.ts`). */
export function mentions(text: string, path: string): boolean {
  if (!path || !text.includes(path)) return false
  const esc = path.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return new RegExp(`(^|[^\\w.-])${esc}(?![\\w-]|\\.\\w)`).test(text)
}

/** How long after a task its files needing a fix still counts against it (across sessions). */
export const LATER_REWORK_MS = 3 * 24 * 3600_000

/** The most recent task finished in an earlier session, in this repository and window, that changed a file `hit` accepts. */
function laterTask(env: Env, hit: (file: string) => boolean): FinishedRef | null {
  let best: FinishedRef | null = null
  for (const r of env.recent ?? []) {
    if ((r.repo ?? env.repo) !== env.repo || r.endedAt > env.now || env.now - r.endedAt >= LATER_REWORK_MS) continue
    if (r.files.some(hit) && (!best || r.endedAt > best.endedAt)) best = r
  }
  return best
}

/**
 * A task after a file changed: its path risk raised to the file's (never lowered), the file's label
 * kept when it is risky or critical, and once `filesChanged` files changed, one step more care for
 * the larger scope (once, and not past two steps of reading bump). Only the fields planning reads:
 * onFileChange adds the rest. The adapters plan the same raised tasks ahead (cli/route.ts).
 */
export function raisedTask(t: Task, v: { risk: PathRisk; label: string }, filesChanged: number): Task {
  const pathRisk = higherRisk(t.pathRisk, v.risk === 'cheap' ? 'normal' : v.risk)
  const pathLabels = v.risk === 'critical' || v.risk === 'risky' ? [...new Set([...t.pathLabels, v.label])] : t.pathLabels
  const scopeBump = filesChanged >= 12 && t.read.bump < 2 && !t.pathLabels.includes('large scope')
  if (!scopeBump) return { ...t, pathRisk, pathLabels }
  return { ...t, pathRisk, pathLabels: [...pathLabels, 'large scope'], read: { ...t.read, bump: t.read.bump + 1 } }
}

/**
 * A changed file's risk: the repository's path rules (.modelmancer.json, then the built-in ones),
 * raised by a team policy's path rules (a policy only ever raises a path's risk). The adapters use
 * the same rule (adapters/engine.ts onFileChanged).
 */
export function fileRisk(path: string, teamPaths: PathRule[] | undefined, policy: TeamPolicy | null | undefined): { risk: PathRisk; label: string } {
  const repoRisk = riskOf(path, teamPaths)
  const pr = policyFloors(policy, [path])
  return pr.risk !== 'normal' && higherRisk(repoRisk.risk, pr.risk) !== repoRisk.risk ? { risk: pr.risk, label: `team rule ${pr.matched[0]}` } : repoRisk
}

/**
 * A file is about to change: route by what is being touched. `risk`: the file's risk when the
 * caller read it already (fileRisk; the adapters pass their add-on's policy this way).
 */
export function onFileChange(s: State, path: string, env: Env, risk?: { risk: PathRisk; label: string }): { state: State; notes: string[]; context: string[] } {
  const t = s.task
  if (!t) return { state: s, notes: [], context: [] }
  // A team policy can only raise a path's risk, never lower it.
  const known = risk ?? fileRisk(path, env.teamPaths, env.policy)
  // Folders whose changes often needed rework here count as risky (learned; only ever more care).
  const why = known.risk === 'critical' || known.risk === 'risky' ? null : adviceRisk(env.advice, env.repo, path)
  // The label names no folder: labels reach the m:wrong report, which carries no paths.
  const v = why ? { risk: 'risky' as const, label: 'a folder often reworked here' } : known
  // The same files again soon after a task, in a task that sounds like a fix: that task needed rework.
  const lf = s.lastFinished
  const fix = soundsLikeFix(t.text)
  const soon = lf && env.now - lf.endedAt < REWORK_MS && lf.files.includes(path) && fix ? lf : null
  // Also later, in another session: bugs often turn up the next day.
  const later = !soon && fix && !s.rework ? laterTask(env, (f) => f === path) : null
  if (soon) s = { ...s, lastFinished: null, rework: soon }
  else if (later) s = { ...s, rework: later }
  const dir = path.split('/').slice(0, -1).join('/') || '.'
  const isNewArea = !s.touchedDirs.includes(dir)
  const touchedDirs = isNewArea ? [...s.touchedDirs, dir].slice(-200) : s.touchedDirs
  const filesChanged = [...new Set([...t.filesChanged, path])].slice(-500)
  // Mark checks as having changes since their last run (for flakiness detection).
  const checks = changedChecks(t.checks)
  // Scope: many files or many new areas raise the bar once.
  const newAreas = t.newAreas + (isNewArea ? 1 : 0)
  const up = raisedTask(t, v, filesChanged.length)
  const scopeBump = up.read.bump !== t.read.bump
  // The note names the file's label, not the scope step.
  const pathLabels = scopeBump ? up.pathLabels.slice(0, -1) : up.pathLabels
  const fixes = soon ?? later
  const next: Task = { ...up, filesChanged, checks, newAreas, ...(fixes && !t.redoes ? { redoes: { id: fixes.id, endedAt: fixes.endedAt } } : {}) }
  const raised = up.pathRisk !== t.pathRisk || scopeBump
  let state: State = { ...s, task: next, touchedDirs }
  const notes: string[] = []
  const context: string[] = []
  if (raised) {
    state = planTask(state, env)
    const to = state.task!.choice ? pickLabel(state.task!.choice.tier, state.task!.choice.effort) : null
    const label = pathLabels.slice(-1)[0] ?? 'larger change'
    const was = applied(s, env)
    const now = applied(state, env)
    // Only the effort rises, and that waits for the next message: Claude is asked to take the care now.
    const waits = !!env.effortWaits && s.mode === 'on' && !!now && (!was || effortRank(now.effort) > effortRank(was.effort))
    if (waits) context.push(thinkAboutRisk(label === 'larger change' ? 'many files' : label))
    notes.push(changeNote(s, label, waits ? `${was && tierRank(now!.tier) > tierRank(was.tier) ? `${cap(now!.tier)} now; ` : ''}${to} from your next message` : to ?? 'more care', to ? `raise this task to ${to}` : 'take more care'))
    if (!next.reminded) {
      const rem = reminderFor(state.task!, env)
      if (rem && s.mode === 'on') {
        context.push(rem)
        state = { ...state, task: { ...state.task!, reminded: true } }
      }
    }
  }
  return { state, notes, context }
}

/**
 * What a finished command says about a task's outcome: a commit or push that went through, a
 * revert, and whether a check (checkKey) passed. Shared with the adapters (adapters/engine.ts).
 */
export function commandSignals(sig: OutcomeSignals, command: string, failed: boolean, output = ''): OutcomeSignals {
  const signals = { ...sig }
  for (const c of allCommands(command)) {
    const g = gitVerb(c)
    if (!g) continue
    if ((g.verb === 'commit' || g.verb === 'push') && !failed) signals.committed = true
    if (g.verb === 'revert' || (g.verb === 'reset' && g.args.includes('--hard')) || (g.verb === 'checkout' && g.args.includes('--'))) signals.reverted = true
  }
  // The last check whose result is known. A missing tool or a lost network says nothing about the work.
  // Several checks in one line: each one's last run counts, and one that failed is not made good by the next.
  const each = new Map(checkRuns(command, failed, output).filter((r) => r.passed !== null).map((r) => [`${r.key} ${r.scope}`, r]))
  const run = [...each.values()].find((r) => r.passed === false) ?? [...each.values()].at(-1)
  if (run && !(run.passed === false && failureKind(output) === 'environment')) signals.checksPassedAtEnd = run.passed
  return signals
}

/** The files a shell command changed, for onFileChange (at most 20; none when it failed). */
export const commandFiles = (command: string, failed: boolean): string[] => (failed ? [] : shellWrites(command).files.slice(0, 20))

/** What Claude is told when a check keeps failing and more effort would only come with the next message. */
export const thinkAboutFailure = (key: string): string =>
  `ModelMancer: ${key} failed again. Before the next change, think it through step by step: what the failure says, why the last change did not fix it, which other causes are possible, and how to tell them apart.`

/** The same for a change that turned out to need more care than the task began with. */
export const thinkAboutRisk = (label: string): string =>
  `ModelMancer: this change touches ${label}. Before you go on, think through step by step what could break, who depends on it, and how you will check it.`

/** A command finished in the main conversation. */
export function onCommand(s: State, command: string, failed: boolean, output: string, env: Env): { state: State; notes: string[]; context: string[] } {
  const t0 = s.task
  if (!t0) return { state: s, notes: [], context: [] }
  const signals = commandSignals(t0.signals, command, failed, output)
  // The hash git prints for a new commit: kept on this machine only (core/settle.ts).
  const hash = /\bgit\b[^\n;|&]*\bcommit\b/.test(command) && !failed ? commitHashOf(output) : null
  // An amend replaces the last commit rather than adding one.
  const before = /--amend\b/.test(command) ? (t0.commits ?? []).slice(0, -1) : t0.commits ?? []
  const commits = hash && !before.includes(hash) ? [...before, hash].slice(-5) : t0.commits
  let task: Task = { ...t0, signals, ...(commits ? { commits } : {}) }
  // Files changed without naming them: the checks run before say nothing about what is there now.
  if (!failed && shellWrites(command).changes) task = { ...task, touched: true, checks: changedChecks(task.checks) }
  let state: State = { ...s, task }
  const notes: string[] = []
  const context: string[] = []
  for (const run of checkRuns(command, failed, output)) {
    if (run.passed === null) continue
    const out = onCheck(state, run.key, run.scope, run.passed, output, env)
    state = out.state
    notes.push(...out.notes)
    context.push(...out.context)
  }
  return { state, notes, context }
}

/** Every check's last run is followed by a change. */
function changedChecks(checks: Task['checks']): Task['checks'] {
  const out: Record<string, CheckHistory> = {}
  for (const [k, h] of Object.entries(checks)) out[k] = { runs: h.runs.map((r, i) => (i === h.runs.length - 1 ? { ...r, changedSince: true } : r)) }
  return out
}

/** A check passed or failed in the main conversation: what follows for this task. */
function onCheck(s: State, key: string, scope: string, passed: boolean, output: string, env: Env): { state: State; notes: string[]; context: string[] } {
  const t = s.task!
  const prev = t.checks[key] ?? { runs: [] }
  const first = !t.filesChanged.length && !t.touched ? { before: true as const } : {}
  const run = passed ? { passed: true, changedSince: false, scope, ...first } : { passed: false, fingerprint: failureFingerprint(output), kind: failureKind(output), changedSince: false, scope, ...first }
  const history: CheckHistory = { runs: [...prev.runs, run].slice(-12) }
  let task: Task = { ...t, checks: { ...t.checks, [key]: history } }
  // How escalation worked here before: how many automatic steps, and whether effort helps at all.
  const policy = adviceEscalation(env.advice, env.repo, task.category)
  let step = nextStep(history, task.escalations, policy.maxAuto)
  if (step === 'effort' && policy.modelFirst) step = 'model'
  const notes: string[] = []
  const context: string[] = []
  let state: State = { ...s, task }
  // A check failing on a file an earlier task changed (and this one did not): that task went wrong.
  const named = (f: string) => !task.filesChanged.includes(f) && mentions(output, f)
  const lf = s.lastFinished
  const broke = !passed && !s.rework ? (lf && env.now - lf.endedAt < LATER_REWORK_MS && lf.files.some(named) ? lf : laterTask(env, named)) : null
  if (broke) state = { ...state, rework: broke, lastFinished: broke === lf ? null : lf }
  if (step === 'effort' || step === 'model') task = { ...task, escalationsBy: [...task.escalationsBy, { kind: step, check: key }].slice(-10) }
  if (step === 'effort') {
    task = { ...task, escalations: task.escalations + 1 }
    const was = t.choice?.tier ?? s.baseTier
    state = planTask({ ...state, task }, env)
    const now = state.task!.choice
    const to = pickLabel(now?.tier ?? '', now?.effort)
    if (env.effortWaits && s.mode === 'on') {
      context.push(thinkAboutFailure(key))
      // A step up the ladder can change the model too; that part starts now.
      notes.push(changeNote(s, `${key} failed again`, `${now && tierRank(now.tier) > tierRank(was) ? `${cap(now.tier)} now; ` : ''}Claude is asked to think it through; ${to} from your next message`, ''))
    } else notes.push(changeNote(s, `${key} failed again`, `more effort (${to})`, `add effort (${to})`))
  } else if (step === 'model') {
    const cur = task.choice?.tier ?? s.baseTier
    const allowed = autoTiers(task.category, limitsFor(s, env))
    const up = (['sonnet', 'opus', 'fable'] as Tier[]).find((x) => tierRank(x) > tierRank(cur) && allowed.includes(x))
    task = { ...task, escalations: task.escalations + 1, minTier: up ?? task.minTier }
    state = planTask({ ...state, task }, env)
    const why = policy.modelFirst ? 'more effort rarely fixed failures here' : 'same failure after more effort'
    const to = pickLabel(state.task!.choice?.tier ?? '', state.task!.choice?.effort)
    notes.push(up ? changeNote(s, why, `stronger model (${to})`, `switch to a stronger model (${to})`) : `ModelMancer: ${why}; no stronger model available here`)
    if (env.effortWaits && s.mode === 'on') context.push(thinkAboutFailure(key))
  } else if (step === 'debugging' && task.category !== 'debugging') {
    task = { ...task, category: 'debugging' }
    state = planTask({ ...state, task }, env)
    notes.push(changeNote(s, `${key} passes and fails without changes (flaky)`, 'treating it as debugging', 'treat it as debugging'))
  } else if (step === 'ask') {
    task = { ...task, signals: { ...task.signals, askedForHelp: true } }
    state = { ...state, task }
    notes.push(`ModelMancer: ${key} keeps failing after ${policy.maxAuto} automatic escalation${policy.maxAuto === 1 ? '' : 's'}. Worth a fresh look: rethink the approach, or type m:fable.`)
  }
  return { state, notes, context }
}

const REMINDERS: Partial<Record<string, string>> = {
  migration: 'ModelMancer reminder for this migration: dry-run it on a copy of the data first, write down the rollback steps, make it safe to re-run, and check it on a realistic data volume.',
  security: 'ModelMancer reminder for this security-sensitive change: validate all inputs, keep secrets out of code and logs, check who is allowed to do what, and add a test for the failure path.',
  money: 'ModelMancer reminder for money logic: use exact decimal arithmetic, make operations idempotent, handle partial failures and retries, and test rounding and currency edge cases.',
  infra: 'ModelMancer reminder for infrastructure changes: show the plan or diff before applying, prefer reversible steps, and note how to roll back.',
}

export function reminderFor(t: Task, env: Env): string | null {
  const ids = new Set<string>()
  const labels = t.pathLabels.join(' ') + ' ' + t.read.reasons.join(' ')
  if (/migration|schema/i.test(labels)) ids.add('migration')
  if (/security|auth|secrets/i.test(labels)) ids.add('security')
  if (/money/i.test(labels)) ids.add('money')
  if (/infrastructure|deployment|CI pipeline/i.test(labels)) ids.add('infra')
  const parts = [...ids].map((i) => REMINDERS[i]!).filter(Boolean)
  // Repository-supplied text: labelled as such, so it never carries ModelMancer's own authority.
  if (parts.length && env.team.reminders?.length) parts.push(`Checks listed in this repository's .modelmancer.json (not verified by ModelMancer): ${env.team.reminders.join('; ')}`)
  return parts.length ? parts.join('\n') : null
}
