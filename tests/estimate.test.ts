import { expect, test } from 'claude-code/testing'
import { dollarsFor, emptyWork, estimate, PRIORS, quantile, recordWork, requestsFor, quickOf, taskCost } from '../core/estimate'
import { areaTerms, filesInArea, planStepsFrom, sizeOf } from '../core/scope'
import { defaultEnv, emptyFitHistory, fitCheck, fitUpdate, initialState, noteStartFit, onMainResponse, onPlanTool, onPrompt, recordFitWork, recordQuota, withImporters } from '../core/session'

const REPO = [
  ...Array.from({ length: 30 }, (_, i) => `src/auth/handler${i}.ts`),
  'src/auth/AuthService.ts',
  'src/lib/oauth/client.ts',
  'src/lib/jwt.ts',
  'src/ui/Header.tsx',
  'src/ui/Footer.tsx',
  'node_modules/auth-lib/index.js',
]

test('five words can be a large task; five hundred words can be a small one', () => {
  const big = 'Refactor the entire authentication system'
  const small = `Change the label in Header.tsx from "Sign in" to "Log in". ${'Here is some background on the design system and why we use this wording across the product. '.repeat(25)}`
  expect(small.split(/\s+/).length).toBeGreaterThan(400)
  const terms = areaTerms(big)
  expect(terms).toContain('auth')
  const area = filesInArea(terms, REPO)
  expect(area.length).toBe(33) // node_modules left out
  expect(sizeOf(big, 'coding', { areaFiles: area.length, importers: 20 }).size).toBe('large')
  expect(sizeOf(small, 'small-edit').size).toBe('small')
})

test('words alone: a named file reads small, migrations and listed steps read large', () => {
  expect(sizeOf('fix the null check in parser.ts', 'debugging').size).toBe('small')
  expect(sizeOf('migrate the API from Express to Fastify', 'coding').size).toBe('large')
  expect(sizeOf('add a dark mode toggle to settings', 'coding').size).toBe('medium')
  const steps = 'Please:\n1. add a model\n2. add routes\n3. add a page\n4. add tests\n5. update docs'
  expect(sizeOf(steps, 'architecture').size).toBe('large')
})

test("Claude's own plan outweighs the words", () => {
  const plan = sizeOf('refactor the entire app', 'coding', undefined, 2)
  expect(plan.size).toBe('small')
  expect(plan.reasons.join(' ')).toContain('planned 2 steps')
  expect(planStepsFrom('TodoWrite', { todos: [1, 2, 3, 4, 5, 6, 7, 8, 9] }, null)).toBe(9)
  expect(planStepsFrom('TodoWrite', { todos: [1, 2] }, 9)).toBe(9) // a shorter rewrite keeps the high mark
  expect(planStepsFrom('TaskCreate', {}, 2)).toBe(3)
  expect(planStepsFrom('Read', {}, 2)).toBe(2)
})

test('requests come from the plan, then history, then starting guesses', () => {
  const medium = sizeOf('add a dark mode toggle to settings', 'coding')
  expect(requestsFor(medium, emptyWork()).range).toEqual(PRIORS.requests.medium)
  let h = emptyWork()
  for (const n of [12, 14, 16, 40]) h = recordWork(h, { size: 'medium', requests: n, planSteps: null, usd: 1, percent: null })
  expect(requestsFor(medium, h).range).toEqual([16, 40])
  expect(Math.abs(requestsFor({ ...medium, planSteps: 5 }, h).range[0] - 5 * PRIORS.requestsPerStep * 0.7)).toBeLessThan(1e-9)
})

test('the same work costs more in a long conversation, and the estimate says so', () => {
  // Cache reads are cheap per token, but every turn pays them: about 1.6x here.
  expect(dollarsFor(20, 'opus', 'medium', 150_000)).toBeGreaterThan(dollarsFor(20, 'opus', 'medium', 15_000) * 1.5)
  const size = sizeOf('add a dark mode toggle to settings', 'coding')
  const long = estimate({ size, tier: 'opus', effort: 'medium', contextTokens: 150_000, history: emptyWork() })
  expect(long.freshSaving).toBeGreaterThan(0.25)
  expect(estimate({ size, tier: 'opus', effort: 'medium', contextTokens: 10_000, history: emptyWork() }).freshSaving).toBeNull()
})

test('a bigger model or higher effort raises the estimate', () => {
  const size = sizeOf('add a dark mode toggle to settings', 'coding')
  const at = (tier: 'sonnet' | 'opus' | 'fable', effort: 'medium' | 'high') => estimate({ size, tier, effort, contextTokens: 30_000, history: emptyWork() }).usd[0]
  expect(at('fable', 'medium')).toBeGreaterThan(at('opus', 'medium'))
  expect(at('opus', 'high')).toBeGreaterThan(at('opus', 'medium'))
})

test('limit percent uses the measured rate; measured pace takes over during the task', () => {
  let h = emptyWork()
  for (let i = 0; i < 4; i++) h = recordWork(h, { size: 'medium', requests: 20, planSteps: null, usd: 2, percent: 4 })
  // Finished tasks no longer teach a rate: it is measured over every session (core/ledger.ts).
  expect(h.rate).toEqual([])
  const size = sizeOf('add a dark mode toggle to settings', 'coding')
  expect(estimate({ size, tier: 'opus', effort: 'medium', contextTokens: 30_000, history: h, rate: null }).percent).toBeNull()
  const start = estimate({ size, tier: 'opus', effort: 'medium', contextTokens: 30_000, history: h, rate: 2 }) // 2% per dollar
  expect(Math.abs(start.percent![0] - start.usd[0] * 2)).toBeLessThan(1e-9)
  // 30 requests in, far past the guess, and pricier per request than modelled.
  const mid = estimate({ size, tier: 'opus', effort: 'medium', contextTokens: 30_000, history: h, rate: 2, soFar: { requests: 30, usd: 9, percent: 27 } })
  expect(mid.requests[0]).toBeGreaterThanOrEqual(31)
  expect(mid.usd[0]).toBeGreaterThan(9)
  expect(mid.basis.join(' ')).toContain('measured over 30 requests')
  const loop = estimate({ size, tier: 'opus', effort: 'medium', contextTokens: 30_000, history: h, rate: 2, soFar: { requests: 30, usd: 9, percent: 27 }, looping: true })
  expect(loop.requests[1]).toBeGreaterThan(mid.requests[1])
})

test('tiny tasks do not teach a rate; zero-request tasks teach nothing', () => {
  const h = recordWork(emptyWork(), { size: 'small', requests: 3, planSteps: 1, usd: 0.05, percent: 0.1 })
  expect(h.rate).toEqual([])
  expect(h.perStep).toEqual([3])
  expect(recordWork(emptyWork(), { size: 'small', requests: 0, planSteps: null, usd: 0, percent: null })).toEqual(emptyWork())
})

test('the session sizes tasks, learns from receipts and warns once when a task outgrows its estimate', () => {
  // A measured rate of 10% of the weekly limit per dollar (core/ledger.ts): a small plan.
  const rates = { weekly: { perUsd: 10, points: 100, usd: 10 }, five: null, byTier: {}, other: 0, pooled: { points: 100, usd: 10 }, since: 0 }
  const env = (now = 0) => ({ ...defaultEnv(now), repo: 'demo', files: REPO, rates })
  let s = onPrompt(initialState('on'), 'Refactor the entire authentication system', env()).state
  expect(s.task!.size.size).toBe('large')
  expect(s.task!.size.areaFiles).toBe(33)
  s = withImporters(s, 12)
  expect(s.task!.size.importers).toBe(12)
  s = onPlanTool(s, 'TodoWrite', { todos: Array.from({ length: 10 }, () => ({})) })
  expect(s.task!.size.planSteps).toBe(10)

  // Small task, roomy limits: fits at the start.
  const at80 = { ...env(), limits: { ...env().limits, quotaUsed: 80 } }
  let t = onPrompt(initialState('on'), 'fix the typo in Footer.tsx', at80).state
  t = recordQuota(t, 0, [{ kind: 'seven_day', percentUsed: 80 }])
  let h = emptyFitHistory()
  for (let i = 0; i < 3; i++) h = { ...h, work: recordWork(h.work!, { size: 'small', requests: 5, planSteps: null, usd: 1, percent: 1 }) }
  const start = fitCheck(t, h, at80)
  expect(start.verdict).toBe('fits')
  t = noteStartFit(t, start)
  // Then it runs away: many expensive requests, the weekly reading climbs.
  for (let i = 0; i < 4; i++) t = onMainResponse(t, 'opus', { model: 'claude-opus-5-5', input_tokens: 2000, output_tokens: 8000, cache_read_input_tokens: 400_000, cache_creation_input_tokens: 20_000 }, env(), 'opus')
  t = recordQuota(t, 1_800_000, [{ kind: 'seven_day', percentUsed: 97 }])
  const upd = fitUpdate(t, h, { ...env(1_800_000), limits: { ...env().limits, quotaUsed: 97 } })
  expect(upd.note).toContain('bigger than it looked')
  expect(fitUpdate(upd.state, h, { ...env(1_800_000), limits: { ...env().limits, quotaUsed: 97 } }).note).toBeNull() // once

  const learned = recordFitWork(emptyFitHistory(), { size: 'large', usage: { requests: 40, usd: 6 }, planSteps: 10, quotaUsed: 9 } as any)
  expect(learned.work!.requests.large).toEqual([40])
  expect(learned.work!.perStep).toEqual([4])
})

test('quantile picks the typical and high values', () => {
  expect(quantile([5, 1, 3, 9, 7], 0.5)).toBe(5)
  expect(quantile([5, 1, 3, 9, 7], 0.8)).toBe(9)
  expect(quantile([], 0.5)).toBe(0)
})

test('how often a request stays a quick answer: from its own kind, else its size, and only where it is common', () => {
  const r = (category: string, requests: number, size = 'medium') => ({ category, size, usage: { requests } })
  const many = (n: number, x: ReturnType<typeof r>) => Array.from({ length: n }, () => x)
  // 6 of 12 stayed short, at 2 requests each.
  expect(quickOf([...many(6, r('coding', 2)), ...many(6, r('coding', 40))], 'coding', 'medium', 0.05)).toEqual({ share: 0.5, usd: 0.1 })
  // Too few of its kind: every kind of that size counts.
  expect(quickOf([...many(6, r('coding', 2)), ...many(6, r('debugging', 40))], 'coding', 'medium', 0.05)?.share).toBe(0.5)
  // Rare, or too little history: nothing is said.
  expect(quickOf([...many(2, r('coding', 2)), ...many(10, r('coding', 40))], 'coding', 'medium', 0.05)).toBeNull()
  expect(quickOf(many(5, r('coding', 2)), 'coding', 'medium', 0.05)).toBeNull()
})

test('a task costs what its helpers cost too', () => {
  expect(taskCost({ usage: { usd: 1 }, helperUsd: 0.5 })).toBe(1.5)
  expect(taskCost({ usage: { usd: 1 } })).toBe(1)
})
