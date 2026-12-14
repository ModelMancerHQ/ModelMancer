// MM-37: short turns stay out of learning, the log keeps decisions, receipts record the estimate
// and the helper cost, and older stored receipts still load.

import { expect, test } from 'claude-code/testing'
import { isShortTurn, SHORT_TURN_REQUESTS } from '../core/estimate'
import { outcomesFromReceipts } from '../core/providers'
import { appendLog, type LogEntry, LOG_LIMIT, receiptText, STEP_LOG_LIMIT } from '../core/report'
import { defaultEnv, emptyFitHistory, normaliseReceipt, type Receipt, recordFitWork, teaches } from '../core/session'
import { similarTasks, type TaskProfile } from '../core/similar'

const DAY = 86_400_000
const NOW = 200 * DAY
const usage = (requests: number, usd = 0.5) => ({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0, usd, requests })
const receipt = (requests: number, over: Partial<Receipt> = {}): Receipt =>
  ({
    id: 1, category: 'coding', reasons: [], chosen: 'opus high', rival: null, usage: usage(requests), escalations: 0, outcome: 'good', quotaUsed: null,
    startedAt: NOW - DAY, endedAt: NOW - DAY + 1000, repo: 'demo', baselineUsd: 0.5, baseline: 'opus', size: 'medium', files: 3, planSteps: null, predictedUsd: null, provider: 'anthropic',
    short: isShortTurn(requests),
    ...over,
  }) as Receipt

test('the threshold is 8 requests: 7 is a short turn, 8 is not', () => {
  expect(SHORT_TURN_REQUESTS).toBe(8)
  expect(isShortTurn(7)).toBe(true)
  expect(isShortTurn(8)).toBe(false)
  expect(isShortTurn(0)).toBe(true)
})

test('estimate calibration: a 7-request receipt is left out, an 8-request one is learned', () => {
  const h0 = emptyFitHistory()
  expect(recordFitWork(h0, receipt(7)).work!.requests.medium ?? []).toEqual([])
  expect(recordFitWork(h0, receipt(8)).work!.requests.medium).toEqual([8])
  // An older receipt without the flag is judged by its request count.
  const old = { ...receipt(7), short: undefined } as Receipt
  expect(recordFitWork(h0, old).work!.requests.medium ?? []).toEqual([])
})

test('quality first: a bad short turn still teaches its outcome; a good or unknown one does not', () => {
  expect(teaches({ short: true, outcome: 'bad' })).toEqual({ outcome: true, work: false })
  expect(teaches({ short: true, outcome: 'good' })).toEqual({ outcome: false, work: false })
  expect(teaches({ short: true, outcome: 'unknown' })).toEqual({ outcome: false, work: false })
  expect(teaches({ short: false, outcome: 'good' })).toEqual({ outcome: true, work: true })
  expect(teaches({ short: undefined, outcome: 'good' } as any)).toEqual({ outcome: true, work: true })
})

test('similar tasks: short turns are not neighbours; real tasks still are', () => {
  const profile: TaskProfile = { category: 'coding', size: 'medium', files: null, planSteps: null, repo: 'demo', provider: 'anthropic' }
  const shorts = [1, 2, 3, 4, 5].map((i) => receipt(7, { id: i }))
  expect(similarTasks(shorts, profile, NOW)).toBeNull()
  const real = [1, 2, 3, 4, 5].map((i) => receipt(8, { id: i }))
  expect(similarTasks(real, profile, NOW)?.n).toBe(5)
  // Four real plus many short ones are still too few.
  expect(similarTasks([...real.slice(0, 4), ...shorts], profile, NOW)).toBeNull()
})

test('provider outcomes: a short turn adds nothing', () => {
  const o = outcomesFromReceipts([
    { category: 'coding', chosen: 'opus high', outcome: 'good', escalations: 0, short: true },
    { category: 'coding', chosen: 'opus high', outcome: 'good', escalations: 0 },
  ])
  const c = o.cells['anthropic/claude-opus-5-5/high']!.coding!
  expect(c.success + c.escalation + c.failure).toBeLessThan(1.1)
})

test('normaliseReceipt: an old receipt gets sensible defaults; a new one is untouched', () => {
  const { short: _s, helperUsd: _h, predictedRequests: _r, predictedPercent: _p, ...old } = receipt(3)
  const n = normaliseReceipt(old as Receipt)
  expect(n).toMatchObject({ short: true, helperUsd: 0, predictedRequests: null, predictedPercent: null })
  expect(normaliseReceipt({ ...old, usage: usage(12) } as Receipt).short).toBe(false)
  const full = receipt(9, { helperUsd: 0.2, predictedRequests: [5, 9], predictedPercent: null })
  expect(normaliseReceipt(full)).toBe(full)
  expect(() => normaliseReceipt({ id: 1 } as Receipt)).not.toThrow()
})

test('the log merges identical consecutive step lines with a count', () => {
  const e = (event: string, detail: string, at = 1): LogEntry => ({ at, repo: 'r', event, detail })
  let log: LogEntry[] = []
  for (let i = 0; i < 50; i++) log = appendLog(log, e('step', 'opus medium → opus high', i))
  expect(log).toHaveLength(1)
  expect(log[0]).toMatchObject({ n: 50, at: 49 })
  log = appendLog(log, e('task', 'coding'))
  log = appendLog(log, e('step', 'opus medium → opus high'))
  expect(log.map((l) => l.event)).toEqual(['step', 'task', 'step'])
})

test('the log stays bounded and task and shift lines survive a flood of different steps', () => {
  const e = (event: string, detail: string): LogEntry => ({ at: 1, repo: 'r', event, detail })
  let log: LogEntry[] = [e('task', 'first task'), e('shift', 'coding −1')]
  for (let i = 0; i < 1000; i++) log = appendLog(log, e('step', `change ${i}`))
  expect(log.filter((l) => l.event === 'step')).toHaveLength(STEP_LOG_LIMIT)
  expect(log.map((l) => l.event).slice(0, 2)).toEqual(['task', 'shift'])
  expect(log.at(-1)!.detail).toBe('change 999')
  for (let i = 0; i < 1000; i++) log = appendLog(log, e('task', `t${i}`))
  expect(log.length).toBeLessThanOrEqual(LOG_LIMIT)
  expect(log.at(-1)!.detail).toBe('t999')
})

test('the receipt text names a short turn and the helper cost', () => {
  const t = receiptText(receipt(2, { helperUsd: 0.4 }))
  expect(t).toContain('short turn')
  expect(t).toContain('helper agents')
  expect(receiptText(receipt(20))).not.toContain('short turn')
})

test('defaultEnv still builds (test helper sanity)', () => {
  expect(defaultEnv(NOW).now).toBe(NOW)
})

// ---- through the adapter -----------------------------------------------------------------

type Store = { value: any; version: number }
function engine(on: any) {
  on('session.start', (_: any, e: any) => ({ cwd: e.cwd }))
  on('prompt.submit', (_: any, e: any) => ({ text: e.text }))
  on('turn.step', async function* (_: any, e: any) {
    return { turnId: e.turnId, index: e.index, answer: '', toolUses: [], stopReason: 'end_turn', usage: { input_tokens: 2000, output_tokens: 800, cache_read_input_tokens: 150_000, cache_creation_input_tokens: 0, model: e.model } }
  })
  on('session.end', () => ({ sessionId: 's1' }))
}
function store(on: any, init?: any): Store {
  const st: Store = { value: init, version: 0 }
  on('store.get', (_: any, e: any) => {
    const value = e.key === 'persisted' ? st.value : undefined
    return e.isVersioned ? { value, version: st.version } : { value }
  })
  on('store.set', (_: any, e: any) => {
    if (e.key === 'persisted' && (e.ifVersion === undefined || e.ifVersion === st.version)) {
      st.value = JSON.parse(JSON.stringify(e.value))
      st.version += 1
      return { value: e.ifVersion === undefined ? undefined : { isSet: true, version: st.version } }
    }
    return { value: e.ifVersion === undefined ? undefined : { isSet: e.key !== 'persisted', version: st.version } }
  })
  return st
}
async function run($: any, requests: number) {
  await $.session.start({ cwd: '/repo', surface: null, isInteractive: false })
  await $.prompt.submit({ text: 'Refactor the entire billing module' } as any)
  for (let i = 1; i <= requests; i++) {
    const s = $.turn.step({ turnId: `t${i}`, index: 0, model: 'claude-opus-5-5', effort: 'medium', messageCount: i })
    for await (const _ of s) {
      // drain
    }
  }
  await $.session.end({ reason: 'prompt_input_exit' } as any)
}

test('a 7-request task keeps its receipt, flagged, and teaches nothing', async ($, on) => {
  engine(on)
  const st = store(on)
  await run($, 7)
  const r = st.value.receipts as Receipt[]
  expect(r).toHaveLength(1)
  expect(r[0]).toMatchObject({ short: true, helperUsd: 0 })
  expect('predictedRequests' in r[0]!).toBe(true)
  expect(st.value.fit.work.requests).toEqual({})
  expect(st.value.cal.steps?.n ?? 0).toBe(0)
  expect(JSON.stringify(r[0])).not.toContain('billing module')
})

test('an 8-request task is learned from (ModelMancer on: a watched task teaches nothing)', { options: { mode: 'on' } }, async ($, on) => {
  engine(on)
  const st = store(on)
  await run($, 8)
  const r = st.value.receipts as Receipt[]
  expect(r[0]!.short).toBe(false)
  expect(Object.values(st.value.fit.work.requests).flat()).toEqual([8])
  expect(st.value.cal.steps.n).toBe(1)
})

test('an old stored receipt without the new fields still loads, and is kept', async ($, on) => {
  engine(on)
  const old = { id: 7, repo: 'old', category: 'coding', endedAt: 5, outcome: 'good', chosen: 'opus high', usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, usd: 0.1, requests: 3 } }
  const st = store(on, { learned: { version: 1, starts: {}, vocab: {} }, receipts: [old] })
  await run($, 2)
  const r = st.value.receipts as Receipt[]
  expect(r).toHaveLength(2)
  expect(r[0]).toMatchObject({ id: 7, short: true, helperUsd: 0, predictedRequests: null })
})
