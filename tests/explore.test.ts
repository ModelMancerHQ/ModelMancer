// Explore (the `explore` setting, DATA-10): now and then a task starts on an equally fine
// neighbour of the pick, never for the safety kinds of work, never above the person's own setting,
// never below a floor, never outside on mode. Invented prompts only; the random source is injected.

import { expect, test } from 'claude-code/testing'
import { readTask } from '../core/classify'
import { NO_DOWNSHIFT, recordOutcome, emptyLearned } from '../core/learn'
import { allOptions, DEFAULT_LIMITS, equallyFine, neighbourIn, plan, type Situation } from '../core/planner'
import { rungAt } from '../core/planner'
import { applied, defaultEnv, type Env, EXPLORE_RATE, explorable, exploreSwap, exploreWanted, initialState, learnWeight, onClear, onCommand, onFileChange, onPrompt, type State } from '../core/session'

const NOW = Date.UTC(2026, 11, 10, 12)
const CODING = 'add a dark mode toggle to the settings page and wire it to the theme store'

/** On mode, a long conversation: the cache re-read dominates, so opus medium and high tie on cost. */
const on = (over: Partial<State> = {}): State => ({ ...initialState('on'), contextTokens: 300_000, baseTier: 'opus', ...over })
const env = (over: Partial<Env> = {}): Env => ({ ...defaultEnv(NOW), explore: 'on', rand: () => 0.05, ...over })

test('explore: the band holds the pick first, and the neighbour is one step from it', () => {
  const sit: Situation = { category: 'coding', current: null, contextTokens: 300_000, floor: 'opus', limits: DEFAULT_LIMITS }
  const target = rungAt('coding', 0)
  const band = equallyFine(target, sit)
  expect(band[0]).toEqual(plan(target, sit))
  expect(band.length).toBeGreaterThan(1)
  const n = neighbourIn(band[0]!, band)!
  expect(n.tier).toBe('opus')
  expect(n.effort).toBe('medium')
  // Nothing one step away: no neighbour.
  expect(neighbourIn(band[0]!, [band[0]!])).toBeNull()
  // Nothing reaches the target: an empty band (plan then takes the highest quality allowed).
  const only = { ...sit, limits: { ...DEFAULT_LIMITS, available: ['haiku' as const] }, floor: 'haiku' as const }
  expect(equallyFine(rungAt('coding', 3), only)).toEqual([])
  expect(plan(rungAt('coding', 3), only)!.tier).toBe('haiku')
  expect(allOptions(only).length).toBeGreaterThan(0)
})

test('explore: a drawn coding task starts on the neighbour; the status line and the receipt say so', () => {
  const r = onPrompt(on(), CODING, env())
  const t = r.state.task!
  expect(t.exploreDrawn).toBe(true)
  expect(t.choice).toMatchObject({ tier: 'opus', effort: 'medium' })
  expect(t.explored).toBe(true)
  const a = applied(r.state, env())!
  expect(a.line).toContain('· explore')
  const done = onClear(r.state, env())
  expect(done.finished!.receipt.explored).toBe(true)
  // Without the draw: the normal pick, no mark.
  const plain = onPrompt(on(), CODING, env({ rand: () => 0.5 }))
  expect(plain.state.task!.choice).toMatchObject({ tier: 'opus', effort: 'high' })
  expect(applied(plain.state, env())!.line).not.toContain('explore')
  expect(onClear(plain.state, env()).finished!.receipt.explored).toBeUndefined()
})

test('explore: off by default, off in observe mode, and only below the rate', () => {
  const read = readTask(CODING)
  expect(exploreWanted(on(), { rand: () => 0 }, read)).toBe(false) // setting missing = off
  expect(exploreWanted(on(), { explore: 'off', rand: () => 0 }, read)).toBe(false)
  expect(exploreWanted(on(), { explore: 'on' }, read)).toBe(false) // no random source: never
  expect(exploreWanted(initialState('observe'), { explore: 'on', rand: () => 0 }, read)).toBe(false)
  expect(exploreWanted(initialState('off'), { explore: 'on', rand: () => 0 }, read)).toBe(false)
  expect(exploreWanted(on(), { explore: 'on', rand: () => EXPLORE_RATE - 0.001 }, read)).toBe(true)
  expect(exploreWanted(on(), { explore: 'on', rand: () => EXPLORE_RATE }, read)).toBe(false)
  // Observe: nothing is swapped and the line never says explore.
  const obs = onPrompt(on({ mode: 'observe' }), CODING, env({ rand: () => 0 }))
  expect(obs.state.task!.exploreDrawn).toBeUndefined()
  expect(applied(obs.state, env())!.line).not.toContain('explore')
  // Drawn in on mode, then the person switches to observe: the swap ends at the next plan.
  const drawn = onPrompt(on(), CODING, env())
  const later = onFileChange({ ...drawn.state, mode: 'observe' }, 'src/ui/toggle.tsx', env())
  expect(applied(later.state, env())!.line).not.toContain('explore')
})

test('explore: never for the safety kinds of work, risky work, unsure readings or a pinned pick', () => {
  const base = readTask(CODING)
  let draws = 0
  const counting = { explore: 'on' as const, rand: () => (draws++, 0) }
  for (const category of NO_DOWNSHIFT) expect(exploreWanted(on(), counting, { ...base, category })).toBe(false)
  expect(exploreWanted(on(), counting, { ...base, risky: true })).toBe(false)
  expect(exploreWanted(on(), counting, { ...base, confidence: 0.3 })).toBe(false)
  expect(exploreWanted(on(), counting, { ...base, thinkMax: true })).toBe(false)
  expect(exploreWanted(on({ pinTier: 'opus' }), counting, base)).toBe(false)
  expect(exploreWanted(on({ pinEffort: 'high' }), counting, base)).toBe(false)
  expect(draws).toBe(0) // the random source is not even asked
  expect(explorable(on(), counting, base)).toBe(true)
  // Through the engine: a debugging and a security task with a draw that always hits.
  for (const text of ['find the root cause of the flaky login test that fails on CI', 'audit the session handling for auth bypass and secrets in logs']) {
    const r = onPrompt(on(), text, env({ rand: () => 0 }))
    expect(NO_DOWNSHIFT).toContain(r.state.task!.category)
    expect(r.state.task!.explored).toBeUndefined()
    expect(applied(r.state, env())!.line).not.toContain('explore')
  }
})

test('explore: never above the cost of the person own setting, below their higher effort, or below floors', () => {
  // Own setting Opus low: the neighbour (Opus medium) costs more than it, so no swap.
  const cheapOwn = onPrompt(on({ baseEffort: 'low' }), CODING, env())
  expect(cheapOwn.state.task!.explored).toBe(false)
  expect(applied(cheapOwn.state, env())!.line).not.toContain('explore')
  // Own setting Opus high (an explicit higher effort): never explored below it.
  const highOwn = onPrompt(on({ baseEffort: 'high' }), CODING, env())
  expect(highOwn.state.task!.explored).toBe(false)
  // A repository effort floor for coding.
  const floored = onPrompt(on(), CODING, env({ team: { effortFloor: { coding: 'high' } } }))
  expect(floored.state.task!.explored).toBe(false)
  // A team dashboard effort floor.
  const dash = onPrompt(on(), CODING, env({ policy: { version: 1, rules: [], effortFloor: { coding: 'high' } } }))
  expect(dash.state.task!.explored).toBe(false)
  // A team path rule on a file the task changes: the swap ends there.
  const ruled = onPrompt(on(), CODING, env({ policy: { version: 1, rules: [{ path: 'src/theme/**', effort: 'xhigh' }] } }))
  expect(ruled.state.task!.explored).toBe(true)
  const ruleEnv = env({ policy: { version: 1, rules: [{ path: 'src/theme/**', effort: 'xhigh' }] } })
  const after = onFileChange(ruled.state, 'src/theme/store.ts', ruleEnv)
  expect(applied(after.state, ruleEnv)!.effort).toBe('xhigh')
  expect(applied(after.state, ruleEnv)!.line).not.toContain('explore')
  // exploreSwap directly: below the model floor is refused.
  const s = onPrompt(on(), CODING, env({ rand: () => 0.5 })).state
  const sit: Situation = { category: 'coding', current: null, contextTokens: 300_000, floor: 'fable', limits: DEFAULT_LIMITS }
  expect(exploreSwap(s, s.task!, s.task!.choice!, rungAt('coding', 0), sit, env())).toBeNull()
})

test('explore: a risky file or a failing check ends the swap; escalation works as usual', () => {
  const r = onPrompt(on(), CODING, env())
  expect(r.state.task!.explore).toEqual({ tier: 'opus', effort: 'medium' })
  const risky = onFileChange(r.state, 'db/migrations/007_theme.sql', env())
  expect(risky.state.task!.explore).toBeNull()
  expect(applied(risky.state, env())!.effort).not.toBe('medium')
  expect(applied(risky.state, env())!.line).not.toContain('explore')
  // Failing twice the same way: escalates past the explored start.
  let s = r.state
  const fail = 'FAIL src/theme.test.ts\n  expected dark, received light'
  s = onCommand(s, 'npm test', true, fail, { ...env(), now: NOW + 60_000 }).state
  s = onCommand(s, 'npm test', true, fail, { ...env(), now: NOW + 120_000 }).state
  expect(s.task!.escalations).toBeGreaterThan(0)
  expect(s.task!.explore).toBeNull()
  expect(applied(s, env())!.line).not.toContain('explore')
  // The receipt still says the task was explored (it started on the neighbour).
  expect(onClear(s, env()).finished!.receipt.explored).toBe(true)
})

test('explore: an explored good counts half for a cheaper start, an explored bad as a normal bad', () => {
  expect(learnWeight({})).toBe(1)
  expect(learnWeight({ weak: true })).toBe(0.5)
  expect(learnWeight({ explored: true })).toBe(0.5)
  // One explored failure moves the start exactly as one normal failure does.
  let normal = emptyLearned()
  let explored = emptyLearned()
  for (let i = 0; i < 9; i++) {
    normal = recordOutcome(normal, 'r', 'coding', 0, i < 3 ? 'bad' : 'good', 1, false, NOW, 1)
    explored = recordOutcome(explored, 'r', 'coding', 0, i < 3 ? 'bad' : 'good', 1, false, NOW, i < 3 ? learnWeight({ explored: true }) : 1)
  }
  expect(explored.starts['r|coding']!.byShift['0']!.bad).toBe(normal.starts['r|coding']!.byShift['0']!.bad)
  expect(explored.starts['r|coding']!.shift).toBe(normal.starts['r|coding']!.shift)
})
