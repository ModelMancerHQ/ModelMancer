// The person's own model and effort: known before the first pick, and part of the choice of a model,
// not put on top of it afterwards. Invented requests only.

import { expect, test } from 'claude-code/testing'
import { DEFAULT_OPTIONS, route } from '../cli/route'
import type { Effort, Tier } from '../core/models'
import { costOf, DEFAULT_LIMITS, effortRank, type Situation } from '../core/planner'
import { applied, defaultEnv, type Env, initialState, onMainResponse, onPrompt, ownEffort, type State, withOwn } from '../core/session'

const NOW = Date.UTC(2026, 11, 16, 12)
const NO_REPO = { name: 'app', files: null, teamRules: null }
const env = (over: Partial<Env> = {}): Env => ({ ...defaultEnv(NOW), repo: 'demo', trials: 'off', ...over })
const own = (tier: Tier, effort: Effort | null): State => ({ ...initialState('on'), baseTier: tier, baseEffort: effort })
const ask = (s: State, text: string, e = env()) => onPrompt(s, text, e).state
const pick = (s: State, e = env()) => {
  const a = applied(s, e)!
  return `${a.tier} ${a.effort}`
}

const READ = 'Where is the retry limit set? Name the file.'
const EDIT = 'fix the typo in the README heading'
const CODE = 'add a retry with backoff to the http client'
const BUG = 'find the root cause of the flaky login test'

test('a question or a small edit never moves a Sonnet user to a dearer model', () => {
  for (const text of [READ, EDIT]) expect([text, pick(ask(own('sonnet', 'high'), text))]).toEqual([text, 'sonnet high'])
})

test('the model is chosen at the effort it will run at', () => {
  // Before: planned as Opus low, then run as Opus high.
  for (const tier of ['haiku', 'sonnet', 'opus'] as Tier[]) for (const effort of ['high', 'xhigh', 'max'] as Effort[]) for (const text of [READ, EDIT, CODE, BUG]) {
    const s = ask(own(tier, effort), text)
    const a = applied(s, env())!
    expect([tier, effort, text, s.task!.choice!.tier, s.task!.choice!.effort]).toEqual([tier, effort, text, a.tier, a.effort])
  }
})

test("the model's usual effort is not carried to a stronger one; more than usual is", () => {
  expect(pick(ask(own('sonnet', 'high'), CODE))).toBe('opus medium')
  expect(pick(ask(own('sonnet', 'xhigh'), CODE))).toBe('opus high')
  expect(pick(ask(own('sonnet', 'max'), CODE))).toBe('opus max')
  expect(ownEffort(own('sonnet', 'high'), 'sonnet')).toBe('high')
  expect(ownEffort(own('sonnet', 'high'), 'opus')).toBe('medium')
  expect(ownEffort(own('opus', 'high'), 'fable')).toBe('high')
  expect(ownEffort(own('opus', 'medium'), 'opus')).toBeNull()
  expect(ownEffort(own('opus', null), 'opus')).toBeNull()
})

test('never below the own model and effort, whatever the work', () => {
  for (const effort of ['high', 'xhigh', 'max'] as Effort[]) for (const text of [READ, EDIT, CODE, BUG]) {
    const a = applied(ask(own('opus', effort), text), env())!
    expect(effortRank(a.effort)).toBeGreaterThanOrEqual(effortRank(effort))
  }
  // Work that starts high keeps its level on the stronger model.
  expect(pick(ask(own('sonnet', 'high'), BUG))).toBe('opus high')
})

test("an admin's limit holds over the own effort, and a model is still found", () => {
  const e = env({ limits: { ...DEFAULT_LIMITS, maxEffort: 'medium' } })
  expect(pick(ask(own('sonnet', 'xhigh'), READ, e), e)).toBe('sonnet medium')
})

test('the own model learned after the task was planned plans it again, only before it ran', () => {
  const s = ask(initialState('on'), READ)
  expect(s.task!.choice!.tier).toBe('opus')
  expect(pick(withOwn(s, 'sonnet', 'high', env()))).toBe('sonnet high')
  const ran = onMainResponse(s, 'opus', { input_tokens: 10, output_tokens: 10 } as any, env(), 'opus')
  expect(withOwn(ran, 'sonnet', 'high', env()).task!.choice).toEqual(ran.task!.choice)
  // Nothing new: the same state.
  const same = withOwn(s, 'sonnet', 'high', env())
  expect(withOwn(same, 'sonnet', 'high', env())).toBe(same)
})

test('the choice compares what each model costs at that effort', () => {
  const s: Situation = { category: 'small-edit', current: null, contextTokens: 0, floor: 'sonnet', limits: DEFAULT_LIMITS }
  expect(costOf('sonnet', 'high', s).cost).toBeLessThan(costOf('opus', 'high', s).cost)
})

test('--effort stays a minimum on the command line, and the model is chosen at it', () => {
  const at = (floor: Tier, text: string) => {
    const r = route(text, { ...DEFAULT_OPTIONS, repo: false, floor, effort: 'high' }, NO_REPO, null, NOW)
    return `${r.tier} ${r.effort}`
  }
  expect(at('sonnet', CODE)).toBe('opus high')
  expect(at('sonnet', EDIT)).toBe('sonnet high')
})
