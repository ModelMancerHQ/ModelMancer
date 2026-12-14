// Estimates from similar finished tasks: which receipts count, how they are blended, and what the
// fit check says about it.

import { expect, test } from 'claude-code/testing'
import { fitText } from '../core/report'
import { defaultEnv, emptyFitHistory, fitCheck, initialState, onPrompt, type Receipt } from '../core/session'
import { blendRange, MIN_SIMILAR, SIMILAR_DAYS, similarTasks, type TaskProfile } from '../core/similar'

const DAY = 86_400_000
const NOW = 200 * DAY

const near = (a: number, b: number) => expect(Math.abs(a - b)).toBeLessThan(1e-6 * Math.max(1, Math.abs(b)))

const receipt = (over: Partial<Receipt> = {}): Receipt =>
  ({
    id: 1,
    category: 'coding',
    reasons: [],
    chosen: 'opus',
    rival: null,
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, usd: 0.5, requests: 20 },
    escalations: 0,
    outcome: 'good',
    quotaUsed: null,
    startedAt: NOW - DAY,
    endedAt: NOW - DAY + 1000,
    repo: 'demo',
    baselineUsd: 0.5,
    baseline: 'opus',
    size: 'medium',
    files: 3,
    planSteps: null,
    predictedUsd: null,
    provider: 'anthropic',
    ...over,
  }) as Receipt

const costs = (xs: number[], over: Partial<Receipt> = {}) => xs.map((usd, i) => receipt({ id: i, usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, usd, requests: 20 }, ...over }))

const profile: TaskProfile = { category: 'coding', size: 'medium', files: null, planSteps: null, repo: 'demo', provider: 'anthropic' }

test('fewer than five matches: no similar estimate', () => {
  expect(MIN_SIMILAR).toBe(5)
  expect(similarTasks(costs([0.3, 0.4, 0.5, 0.6]), profile, NOW)).toBeNull()
  expect(similarTasks(costs([0.3, 0.4, 0.5, 0.6, 0.8]), profile, NOW)?.n).toBe(5)
  // A receipt without a known cost is not a match.
  expect(similarTasks([...costs([0.3, 0.4, 0.5, 0.6]), receipt({ usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, usd: 0, requests: 0 } })], profile, NOW)).toBeNull()
})

test('similar tasks give the 20th to 80th percentile of their cost, nearest eight at most', () => {
  const s = similarTasks(costs([0.3, 0.4, 0.5, 0.6, 0.8]), profile, NOW)!
  expect(s.usd[0]).toBeLessThanOrEqual(0.4)
  expect(s.usd[1]).toBeGreaterThanOrEqual(0.6)
  expect(s.usd[0]).toBeLessThanOrEqual(s.usd[1])
  expect(s.requests).toEqual([20, 20])
  expect(s.percent).toBeNull()
  // Twelve receipts: only the eight nearest (same size) count, so the far, large, expensive ones do not.
  const many = [...costs([0.4, 0.4, 0.4, 0.4, 0.5, 0.5, 0.5, 0.5]), ...costs([9, 9, 9, 9], { size: 'large', repo: 'other' })]
  const m = similarTasks(many, profile, NOW)!
  expect(m.n).toBe(8)
  expect(m.usd[1]).toBeLessThanOrEqual(0.5)
})

test('a different category, provider or age is ignored', () => {
  const five = [0.3, 0.4, 0.5, 0.6, 0.8]
  expect(similarTasks(costs(five, { category: 'debugging' }), profile, NOW)).toBeNull()
  expect(similarTasks(costs(five, { provider: 'bedrock' }), profile, NOW)).toBeNull()
  expect(similarTasks(costs(five, { endedAt: NOW - (SIMILAR_DAYS + 1) * DAY }), profile, NOW)).toBeNull()
  expect(similarTasks(costs(five, { endedAt: NOW - (SIMILAR_DAYS - 1) * DAY }), profile, NOW)?.n).toBe(5)
  // Mixed: four fitting receipts plus one of another category are still too few.
  expect(similarTasks([...costs(five.slice(0, 4)), ...costs([1], { category: 'debugging' })], profile, NOW)).toBeNull()
})

test('closer receipts weigh more: size and repository decide who is nearest', () => {
  const same = costs([0.2, 0.2, 0.2, 0.2, 0.2])
  const far = costs([5, 5, 5, 5, 5], { size: 'large', repo: 'other' })
  const s = similarTasks([...same, ...far], profile, NOW)!
  expect(s.n).toBe(8)
  expect(s.usd[1]).toBeLessThan(5)
  const withPercent = similarTasks(costs([0.3, 0.4, 0.5, 0.6, 0.8], { percentUsed: 2 }), profile, NOW)!
  expect(withPercent.percent).toEqual([2, 2])
  // How far the limit moved while a task ran mixes in other sessions: not used.
  expect(similarTasks(costs([0.3, 0.4, 0.5, 0.6, 0.8], { quotaUsed: 2 }), profile, NOW)!.percent).toBeNull()
})

test('blendRange: weight n/(n+5) goes to the neighbours, in log space', () => {
  const model: [number, number] = [1, 4]
  const sim: [number, number] = [0.25, 1]
  // n = 5: half and half; the geometric middle of each end.
  const [lo, hi] = blendRange(model, sim, 5)
  near(lo, 0.5)
  near(hi, 2)
  // n = 15: weight 0.75 towards the neighbours.
  const [lo15, hi15] = blendRange(model, sim, 15)
  near(lo15, Math.exp(0.25 * Math.log(1) + 0.75 * Math.log(0.25)))
  near(hi15, Math.exp(0.25 * Math.log(4) + 0.75 * Math.log(1)))
  // No neighbours: unchanged. Never an inverted range.
  expect(blendRange(model, sim, 0)).toEqual(model)
  const [a, b] = blendRange([1, 2], [5, 3], 8)
  expect(a).toBeLessThanOrEqual(b)
})

const started = (receipts: Receipt[]) => {
  const e = { ...defaultEnv(NOW), repo: 'demo', provider: 'anthropic', history: receipts }
  const s = onPrompt({ ...initialState('on'), baseTier: 'opus', baseEffort: 'medium' }, 'implement the export button on the invoices page', e).state
  return { s, e }
}

test('the fit check moves towards what similar tasks cost, and says so', () => {
  const { s, e } = started([])
  const plain = fitCheck(s, emptyFitHistory(), e)
  expect(plain.similar ?? 0).toBe(0)
  const t = s.task!
  // Ten receipts of the same kind and size, each far cheaper than the model's guess.
  const cheap = costs([0.01, 0.01, 0.02, 0.02, 0.02, 0.03, 0.03, 0.03], { category: t.category, size: t.size.size })
  const withHistory = fitCheck(s, emptyFitHistory(), { ...e, history: cheap })
  expect(withHistory.similar).toBe(8)
  expect(withHistory.usd![1]).toBeLessThan(plain.usd![1])
  expect(withHistory.usd![0]).toBeLessThanOrEqual(withHistory.usd![1])
  // Too few receipts: nothing changes.
  const few = fitCheck(s, emptyFitHistory(), { ...e, history: cheap.slice(0, 4) })
  expect(few.usd).toEqual(plain.usd)
  // Another provider's receipts do not count.
  expect(fitCheck(s, emptyFitHistory(), { ...e, history: cheap, provider: 'bedrock' }).usd).toEqual(plain.usd)
  const text = fitText({ ...withHistory, verdict: 'unknown' }, NOW, true)!
  expect(text).toContain('from 8 similar past tasks')
  expect(fitText({ ...plain, verdict: 'unknown' }, NOW, true)!).not.toContain('similar')
  expect(fitText({ ...withHistory, verdict: 'wont-fit', need: [2, 4], weeklyLeft: 1 }, NOW)!).toContain('similar past tasks')
})
