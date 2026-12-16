// Usage accuracy: one-hour cache writes, the spend log and the limit rate it measures, the pooled
// forecast, range calibration, the cross-check with Claude Code's own cost estimate, and the report.

import { expect, test } from 'claude-code/testing'
import { CACHE_WRITE_1H_FACTOR, requestCost } from '../core/planner'
import { HAIKU_PRICE_JUMP_TOKENS, MODEL_IDS, PRICES, type Tier, TIERS } from '../core/models'
import { priceAt, providerModel, type RequestTokens, tokensUsd } from '../core/providers'
import { costAt } from '../adapters/engine'
import {
  activeHours,
  activeShare,
  addReading,
  addSpend,
  costScaleOf,
  emptyLedger,
  type Ledger,
  OTHER_USE_USD,
  POINT_EVERY_MS,
  rateFor,
  ratesOf,
  recordCostCheck,
  taskPercent,
  validCostChecks,
  validLedger,
} from '../core/ledger'
import { calibrated, learnRange, RANGE_MIN_TASKS, rangeKey, validRanges } from '../core/estimate'
import { defaultEnv, emptyFitHistory, fitCheck, forecast, initialState, onPrompt, recordQuota } from '../core/session'
import { accuracyText } from '../core/report'

const H = 3600_000
const DAY = 24 * H
const NOW = Date.UTC(2026, 11, 14, 12)
const near = (a: number, b: number, eps = 1e-9) => expect(Math.abs(a - b)).toBeLessThan(eps)

// --- Prices ------------------------------------------------------------------------------------

test('a one-hour cache write costs 2x input; without the split every write is priced as five minutes', () => {
  const base = { input: 0, cacheRead: 0, cacheWrite: 1_000_000, output: 0 }
  near(requestCost('opus', base), PRICES.opus.cacheWrite5m)
  near(requestCost('opus', { ...base, cacheWrite1h: 1_000_000 }), PRICES.opus.input * CACHE_WRITE_1H_FACTOR)
  near(requestCost('opus', { ...base, cacheWrite1h: 250_000 }), (750_000 * PRICES.opus.cacheWrite5m + 250_000 * PRICES.opus.input * 2) / 1e6)
  // A split larger than the whole is held to the whole.
  near(requestCost('fable', { ...base, cacheWrite1h: 5_000_000 }), PRICES.fable.input * 2)
})

test('self-check: sample requests reprice to the list prices by hand', () => {
  // Opus 5.5: $4 in, $0.20 cache read, $5 five-minute write, $8 one-hour write, $20 out (per million).
  near(requestCost('opus', { input: 1000, cacheRead: 100_000, cacheWrite: 10_000, cacheWrite1h: 10_000, output: 1000 }), (4000 + 20_000 + 80_000 + 20_000) / 1e6)
  // Fable 5.2: $8 in, $0.20 read, $10 / $16 writes, $40 out.
  near(requestCost('fable', { input: 2000, cacheRead: 50_000, cacheWrite: 4000, cacheWrite1h: 1000, output: 3000 }), (16_000 + 10_000 + 3000 * 10 + 1000 * 16 + 120_000) / 1e6)
  // Sonnet 5.5: $2 in, $0.10 read, $2.50 write, $10 out.
  near(requestCost('sonnet', { input: 1000, cacheRead: 200_000, cacheWrite: 8000, output: 500 }), (2000 + 20_000 + 20_000 + 5000) / 1e6)
  // Haiku 5.5 past 100k prompt tokens: five times everything.
  near(requestCost('haiku', { input: 1000, cacheRead: 120_000, cacheWrite: 0, output: 1000 }), ((1000 * 0.1 + 120_000 * 0.01 + 1000 * 0.5) * 5) / 1e6)
})

// The two price calculations before they became one (core/providers.ts tokensUsd), kept here to show
// that no number moved: Claude Code's (core/planner.ts requestCost) and the other tools' (adapters/engine-work.ts costAt).
function requestCostBefore(tier: Tier, u: RequestTokens): number {
  const p = PRICES[tier]
  const jump = tier === 'haiku' && u.input + u.cacheRead + u.cacheWrite > HAIKU_PRICE_JUMP_TOKENS ? 5 : 1
  const hour = Math.max(0, Math.min(u.cacheWrite, u.cacheWrite1h ?? 0))
  const writes = (u.cacheWrite - hour) * p.cacheWrite5m + hour * p.input * CACHE_WRITE_1H_FACTOR
  return ((u.input * p.input + u.cacheRead * p.cacheRead + writes + u.output * p.output) * jump) / 1e6
}
function costAtBefore(tier: Tier, t: RequestTokens): number {
  const p = priceAt(providerModel('anthropic', MODEL_IDS.anthropic[tier]!)!, NOW, t.input + t.cacheRead + t.cacheWrite)
  const hour = Math.max(0, Math.min(t.cacheWrite, t.cacheWrite1h ?? 0))
  const writes = (t.cacheWrite - hour) * p.input * 1.25 + hour * p.input * CACHE_WRITE_1H_FACTOR
  return (t.input * p.input + writes + t.cacheRead * (p.cachedInput ?? p.input) + t.output * p.output) / 1e6
}

test('one price calculation: Claude Code\'s request cost is the same to the last digit, for every model, short and long prompts, cache reads and writes', () => {
  const moved: string[] = []
  let n = 0
  for (const tier of TIERS)
    for (const input of [0, 1, 999, 12_345, 99_999, 100_000, 100_001, 150_000, 1_000_000])
      for (const cacheRead of [0, 7, 120_000, 2_000_000])
        for (const cacheWrite of [0, 7, 4000, 1_000_000])
          for (const output of [0, 1, 777])
            for (const cacheWrite1h of [undefined, 0, 1, 2500, 10_000_000]) {
              const u: RequestTokens = { input, cacheRead, cacheWrite, output, ...(cacheWrite1h === undefined ? {} : { cacheWrite1h }) }
              n++
              const before = requestCostBefore(tier, u)
              if (requestCost(tier, u) !== before) moved.push(`${tier} ${JSON.stringify(u)}: ${before} -> ${requestCost(tier, u)}`)
              // The other tools' Claude requests: the same price, to floating-point rounding (the sum is taken in another order).
              const other = costAt('anthropic', MODEL_IDS.anthropic[tier]!, u, NOW)
              if (Math.abs(other - costAtBefore(tier, u)) > 1e-12 * Math.max(1e-9, other)) moved.push(`costAt ${tier} ${JSON.stringify(u)}`)
              if (other !== requestCost(tier, u, NOW)) moved.push(`apart ${tier} ${JSON.stringify(u)}`)
            }
  expect(n).toBe(4 * 9 * 4 * 4 * 3 * 5)
  expect(moved).toEqual([])
  // Haiku past 100K prompt tokens: the whole request at 5x, as before.
  expect(requestCost('haiku', { input: 100_001, cacheRead: 0, cacheWrite: 0, output: 0 })).toBe((100_001 * 0.1 * 5) / 1e6)
})

test('a price that changes on a date reaches Claude Code\'s request cost as it reaches the other tools', () => {
  const sonnet = providerModel('anthropic', MODEL_IDS.anthropic.sonnet!)!
  const dated = { ...sonnet, priceRules: [{ from: '2027-01-01', price: { input: 3, cachedInput: 0.3, output: 15 }, note: 'a later price' }] }
  const u = { input: 1_000_000, cacheRead: 1_000_000, cacheWrite: 1_000_000, output: 1_000_000 }
  expect(tokensUsd('anthropic', dated, u, Date.parse('2026-12-31T23:00:00Z'))).toBe(requestCost('sonnet', u))
  near(tokensUsd('anthropic', dated, u, Date.parse('2027-01-01T00:00:00Z')), 3 + 0.3 + 3 * 1.25 + 15)
  // Other providers bill cache writes as input.
  expect(tokensUsd('openai', providerModel('openai', 'gpt-6.2-sol')!, { input: 0, cacheRead: 0, cacheWrite: 1_000_000, output: 0 })).toBe(2)
})

// --- The spend log -----------------------------------------------------------------------------

/**
 * A week of work across sessions where the weekly limit moves 1 point per $10 spent. Readings are
 * whole points, so most stretches show no movement, as most tasks did.
 */
function steadyLog(dollars: number, perPoint = 10, start = NOW - 3 * DAY, tier: 'opus' | 'fable' = 'opus'): Ledger {
  let l = emptyLedger()
  const reset = NOW + 4 * DAY
  for (let i = 0; i < dollars; i++) {
    const at = start + i * 10 * 60_000
    l = addSpend(l, tier, 1, at)
    l = addReading(l, at, { weekly: Math.floor(l.spend / perPoint), five: null, wReset: reset })
  }
  return l
}

test('spend adds up per model and marks the active hours; nothing negative or empty counts', () => {
  let l = addSpend(emptyLedger(), 'opus', 1.5, NOW)
  l = addSpend(l, 'fable', 0.5, NOW + 60_000)
  l = addSpend(l, 'opus', 1, NOW + 2 * H)
  expect(l.spend).toBe(3)
  expect(l.tiers).toEqual({ opus: 2.5, fable: 0.5 })
  expect(l.hours).toEqual([Math.floor(NOW / H), Math.floor(NOW / H) + 2])
  expect(addSpend(l, 'opus', -1, NOW)).toBe(l)
  expect(addSpend(l, 'opus', 0, NOW)).toBe(l)
})

test('a reading is kept only when a window moved, reset, or half an hour passed with spend', () => {
  let l = addSpend(emptyLedger(), 'opus', 1, NOW)
  l = addReading(l, NOW, { weekly: 10, five: 20 })
  expect(l.points.length).toBe(1)
  expect(addReading(l, NOW + 60_000, { weekly: 10, five: 20.5 })).toBe(l) // under a point on the five-hour window
  expect(addReading(l, NOW + 60_000, { weekly: 10.1, five: 20 }).points.length).toBe(2)
  expect(addReading(l, NOW + POINT_EVERY_MS, { weekly: 10, five: 20 })).toBe(l) // nothing spent since
  const spent = addSpend(l, 'opus', 1, NOW + 60_000)
  expect(addReading(spent, NOW + POINT_EVERY_MS, { weekly: 10, five: 20 }).points.length).toBe(2)
  expect(addReading(l, NOW, { weekly: null, five: null })).toBe(l)
})

test('the rate pools every session: stretches that did not move the limit count too', () => {
  const l = steadyLog(60)
  const r = ratesOf(l, NOW)
  // 1 point per $10 = 0.1% per dollar, though most single stretches moved 0 points.
  near(r.weekly!.perUsd, 0.1, 0.02)
  expect(r.other).toBe(0)
  near(rateFor(r, 'opus')!, r.byTier.opus!.perUsd)
  // The old way (per stretch that moved, dropping the rest) would read 1% per dollar: ten times too high.
  const moving = l.points.filter((p, i) => i > 0 && p.weekly! > l.points[i - 1]!.weekly!).length
  expect(moving).toBeGreaterThan(3)
})

test('the limit moving with no spend here is other use (claude.ai, another computer), left out', () => {
  let l = steadyLog(60)
  const last = l.points[l.points.length - 1]!
  // Three points move in an hour while this computer spends nothing.
  l = addReading(l, last.at + H, { weekly: last.weekly! + 3, five: null, wReset: last.wReset })
  const r = ratesOf(l, NOW + 2 * H)
  expect(r.other).toBe(3)
  near(r.weekly!.perUsd, 0.1, 0.02)
  expect(OTHER_USE_USD).toBeGreaterThan(0)
})

test('a window reset in between, or too little evidence, gives no rate', () => {
  expect(ratesOf(steadyLog(20), NOW).weekly).toBeNull() // 2 points: not yet trusted
  let l = steadyLog(60)
  const last = l.points[l.points.length - 1]!
  l = addSpend(l, 'opus', 1, last.at + H)
  l = addReading(l, last.at + H, { weekly: 0, five: null, wReset: last.wReset! + 7 * DAY })
  near(ratesOf(l, NOW + 2 * H).weekly!.perUsd, 0.1, 0.02)
  expect(ratesOf(emptyLedger(), NOW)).toEqual({ weekly: null, five: null, byTier: {}, other: 0, pooled: { points: 0, usd: 0 }, since: null })
})

test('a model gets its own rate from stretches spent almost all on it (Fable counting differently)', () => {
  // Opus: 1 point per $10. Then Fable: 1 point per $4.
  let l = steadyLog(60)
  const reset = l.points[l.points.length - 1]!.wReset!
  for (let i = 0; i < 40; i++) {
    const at = NOW - DAY + i * 10 * 60_000
    l = addSpend(l, 'fable', 1, at)
    const fableSpend = l.tiers.fable ?? 0
    l = addReading(l, at, { weekly: 6 + Math.floor(fableSpend / 4), five: null, wReset: reset })
  }
  const r = ratesOf(l, NOW)
  near(r.byTier.opus!.perUsd, 0.1, 0.02)
  near(r.byTier.fable!.perUsd, 0.25, 0.04)
  expect(rateFor(r, 'fable')).toBe(r.byTier.fable!.perUsd)
  // A model without its own rate takes the pooled one.
  expect(rateFor(r, 'sonnet')).toBe(r.weekly!.perUsd)
  near(taskPercent(2, 'fable', r)!, 2 * r.byTier.fable!.perUsd)
  expect(taskPercent(2, 'opus', null)).toBeNull()
})

test('a stored log is checked field by field; junk starts fresh', () => {
  const l = steadyLog(30)
  expect(validLedger(JSON.parse(JSON.stringify(l)))).toEqual(l)
  expect(validLedger({ v: 2 })).toEqual(emptyLedger())
  expect(validLedger('x')).toEqual(emptyLedger())
  const bad = validLedger({ v: 1, spend: -5, tiers: { opus: 'a', gpt: 3 }, points: [{ at: 1, spend: 1, weekly: 'x', tiers: {} }, { nope: 1 }], hours: [1.5, 2, 2, 'x'] })
  expect(bad.spend).toBe(0)
  expect(bad.tiers).toEqual({})
  expect(bad.points).toEqual([{ at: 1, weekly: null, five: null, spend: 1, tiers: {} }])
  expect(bad.hours).toEqual([2])
})

// --- Pace -----------------------------------------------------------------------------------------

test('the pooled pace counts active hours, so a busy afternoon does not run on through the night', () => {
  // A week of history: active 6 hours a day. Today, 10 points in 5 active hours.
  let l = emptyLedger()
  for (let d = 7; d >= 1; d--) for (let h = 0; h < 6; h++) l = addSpend(l, 'opus', 1, NOW - d * DAY + h * H)
  const reset = NOW + 3 * DAY
  const start = NOW - 5 * H
  for (let h = 0; h <= 5; h++) {
    const at = start + h * H
    l = addSpend(l, 'opus', 5, at)
    l = addReading(l, at, { weekly: 50 + 2 * h, five: null, wReset: reset })
  }
  near(activeShare(l, NOW)!, 6 * 7 / (7 * 24), 0.05)
  expect(activeHours(l, start, NOW)).toBe(6)
  const pooled = forecast(initialState(), NOW, 'weekly', l)!
  // Straight line: 2 points an hour, out in 20 hours. Spread over the usual active share: much later.
  expect(pooled.used).toBe(60)
  expect(pooled.perHour).toBeLessThan(1)
  const straight = forecast(recordQuota(recordQuota(initialState(), start, [{ kind: 'seven_day', percentUsed: 50 }]), NOW, [{ kind: 'seven_day', percentUsed: 60 }]), NOW, 'weekly')!
  near(straight.perHour, 2, 1e-6)
  expect(pooled.runsOutAt === null || pooled.runsOutAt > straight.runsOutAt!).toBe(true)
  // A log of under a day: no usual share yet, the straight line over the readings.
  expect(activeShare(addSpend(emptyLedger(), 'opus', 1, NOW), NOW)).toBeNull()
})

// --- Range calibration --------------------------------------------------------------------------

test('ranges learn to mean what they say: half above typical, one in five above high', () => {
  // Estimates show [1, 2]; real tasks cost 1.5 to 3.5 (median 2.5): typical is too low.
  let cals = {}
  const actuals = [1.5, 2, 2.5, 3, 3.5, 2.2, 2.8, 1.8, 3.2, 2.5]
  let shown: [number, number] = [1, 2]
  for (let round = 0; round < 20; round++)
    for (const a of actuals) {
      shown = calibrated(cals, 'usd', 'coding', 'medium', [1, 2])
      cals = learnRange(cals, 'usd', 'coding', 'medium', shown, a)
    }
  shown = calibrated(cals, 'usd', 'coding', 'medium', [1, 2])
  const above = (v: number) => actuals.filter((a) => a > v).length / actuals.length
  expect(above(shown[0])).toBeGreaterThanOrEqual(0.3)
  expect(above(shown[0])).toBeLessThanOrEqual(0.7)
  expect(above(shown[1])).toBeLessThanOrEqual(0.3)
  // The size's calibration across kinds of work learns too, for kinds with no history yet.
  expect((cals as any)[rangeKey('usd', '*', 'medium')].n).toBe(200)
  expect(calibrated(cals, 'usd', 'debugging', 'medium', [1, 2])[0]).toBeGreaterThan(1)
})

test('a calibration is used only after enough tasks, and stored ones are checked', () => {
  let cals = {}
  for (let i = 0; i < RANGE_MIN_TASKS - 1; i++) cals = learnRange(cals, 'requests', 'coding', 'small', [5, 10], 30)
  expect(calibrated(cals, 'requests', 'coding', 'small', [5, 10])).toEqual([5, 10])
  cals = learnRange(cals, 'requests', 'coding', 'small', [5, 10], 30)
  expect(calibrated(cals, 'requests', 'coding', 'small', [5, 10])[0]).toBeGreaterThan(5)
  expect(learnRange(cals, 'usd', 'coding', 'small', null, 3)).toBe(cals)
  expect(learnRange(cals, 'usd', 'coding', 'small', [0, 1], 3)).toBe(cals)
  expect(validRanges({ 'usd|coding|small': { typ: 2, high: 1, n: 5 }, 'evil|x|y': { typ: 1, high: 1, n: 1 }, 'usd|coding|large': { typ: 99, high: 1, n: 1 } })).toEqual({ 'usd|coding|small': { typ: 2, high: 1, n: 5 } })
})

test('the fit check: cost corrected by this person\'s calibration, share from the measured rate; a learner\'s correction wins', () => {
  const rates = ratesOf(steadyLog(60), NOW)
  let cals = {}
  const s0 = onPrompt(initialState('on'), 'add a dark mode toggle to the settings page', { ...defaultEnv(NOW), repo: 'demo' }).state
  const cat = s0.task!.category
  const size = s0.task!.size.size
  for (let i = 0; i < 10; i++) cals = learnRange(cals, 'usd', cat, size, [1, 2], 10) // always far above
  const s = recordQuota(s0, NOW, [{ kind: 'seven_day', percentUsed: 40 }])
  const plain = fitCheck(s, emptyFitHistory(), { ...defaultEnv(NOW), repo: 'demo', rates })
  const tuned = fitCheck(s, emptyFitHistory(), { ...defaultEnv(NOW), repo: 'demo', rates, ranges: cals })
  expect(tuned.usd![0]).toBeGreaterThan(plain.usd![0])
  near(tuned.need![0], tuned.usd![0] * rates.weekly!.perUsd, 1e-9)
  // Pro's learner has its own correction for this kind and size: it is used instead.
  const advice = { predict: { [`usd|${cat}|${size}`]: { bias: 0, widen: 1, n: 10 } } } as any
  const pro = fitCheck(s, emptyFitHistory(), { ...defaultEnv(NOW), repo: 'demo', rates, ranges: cals, advice })
  near(pro.usd![0], plain.usd![0], 1e-9)
  // No rate measured yet: no share from the cost.
  const none = fitCheck(s, emptyFitHistory(), { ...defaultEnv(NOW), repo: 'demo', rates: ratesOf(emptyLedger(), NOW) })
  expect(none.need).toBeNull()
})

// --- Cross-check with Claude Code's estimate -------------------------------------------------------

test('our cost is scaled only when Claude Code\'s own estimate differs by more than 5%', () => {
  let list = recordCostCheck([], 'a', 10, 10.3, NOW)
  list = recordCostCheck(list, 'b', 5, 5.1, NOW)
  list = recordCostCheck(list, 'c', 8, 8.2, NOW)
  expect(costScaleOf(list)).toBe(1)
  let drift = recordCostCheck([], 'a', 10, 12, NOW)
  expect(costScaleOf(drift)).toBe(1) // one session is not enough
  drift = recordCostCheck(drift, 'b', 4, 4.8, NOW)
  drift = recordCostCheck(drift, 'c', 20, 24, NOW)
  near(costScaleOf(drift), 1.2, 1e-9)
  // The same session updates its entry; under $1 nothing is recorded; the scale is clamped.
  expect(recordCostCheck(drift, 'c', 30, 33, NOW).length).toBe(3)
  expect(recordCostCheck(drift, 'd', 0.5, 5, NOW).length).toBe(3)
  const wild = ['a', 'b', 'c'].reduce((l, k) => recordCostCheck(l, k, 10, 50, NOW), [] as ReturnType<typeof recordCostCheck>)
  expect(costScaleOf(wild)).toBe(1.5)
  expect(validCostChecks([{ key: 'a', ratio: 1.1, usd: 3, at: 1 }, { key: 'b', ratio: -1, usd: 3, at: 1 }, 'x'])).toEqual([{ key: 'a', ratio: 1.1, usd: 3, at: 1 }])
})

// --- Report ----------------------------------------------------------------------------------------

test('the report counts how the estimates did and says what the rate rests on', () => {
  const receipt = (usd: number, i: number) => ({ id: i, usage: { requests: 20, usd }, predictedUsd: [1, 2], short: false }) as any
  const receipts = [0.5, 1.5, 1.5, 2.5, 0.8, 1.2, 3, 1.1, 0.9, 1.4].map(receipt)
  const l = steadyLog(60)
  const text = accuracyText(receipts, ratesOf(l, NOW), NOW)
  expect(text).toContain('last 10 real tasks: cost went over the high figure in 2 (target about 2) and over the typical figure in 7 (target about 5)')
  expect(text).toContain('How fast tasks use your weekly limit: about 0.10% per dollar at API prices, measured on this computer')
  expect(text).toContain('by model: opus')
  expect(accuracyText([], null, NOW)).toContain('How fast tasks use your weekly limit: not measured yet. It needs about a day of work on a Claude subscription.')
  expect(accuracyText(receipts.slice(0, 3), ratesOf(steadyLog(20), NOW), NOW)).toContain('a score shows from 5')
})

// --- Through the plugin ------------------------------------------------------------------------------

test('the plugin logs every response\'s spend and the limit readings, and checks its cost against Claude Code\'s', { options: { mode: 'on' } }, async ($, on) => {
  let stored: any = { fit: { weekly: { 'repo|coding': [4, 5] }, work: { requests: {}, perStep: [], rate: [0.5, 0.9, 1.2] } } }
  let n = 0
  on('session.start', (_: any, e: any) => ({ cwd: e.cwd }))
  on('prompt.submit', (_: any, e: any) => ({ text: e.text }))
  on('turn.step', async function* (_: any, e: any) {
    n++
    return { turnId: e.turnId, index: e.index, answer: '', toolUses: [], stopReason: 'end_turn', usage: { input_tokens: 1000, output_tokens: 1000, cache_read_input_tokens: 100_000, cache_creation_input_tokens: 10_000, ephemeral_5m_input_tokens: 0, ephemeral_1h_input_tokens: 10_000, model: 'claude-opus-5-5' } }
  })
  // Claude Code's own estimate runs 10% above ours; the weekly limit moves a point every 8 requests.
  on('session.usage', (): any => ({ value: { startedAt: 0, context: {}, rateLimits: [{ kind: 'seven_day', percentUsed: 20 + Math.floor(n / 8), resetsAt: '2026-12-20T00:00:00Z' }], cost: { usd: n * 0.124 * 1.1 } } }))
  on('tool.call', (): any => ({ ref: 1, result: {}, text: 'ok', isError: false }))
  on('session.end', () => ({ sessionId: 's1' }))
  on('store.get', (_: any, e: any) => {
    const value = e.key === 'persisted' ? (JSON.parse(JSON.stringify(stored ?? null)) ?? undefined) : undefined
    return e.isVersioned ? { value, version: 0 } : { value }
  })
  on('store.set', (_: any, e: any): any => {
    if (e.key === 'persisted') stored = JSON.parse(JSON.stringify(e.value))
    return { value: e.ifVersion === undefined ? undefined : { isSet: true, version: 0 } }
  })
  on('ui.status', () => ({ value: undefined }))
  await $.session.start({ cwd: '/repo', surface: null, isInteractive: false })
  await $.prompt.submit({ text: 'Add a late fee to the billing module' } as any)
  for (let i = 1; i <= 24; i++) {
    const s = $.turn.step({ turnId: `t${i}`, index: 0, model: 'claude-opus-5-5', effort: 'medium', messageCount: i } as any)
    for await (const _ of s) {
      // drain
    }
  }
  await $.tool.call({ tool: 'Bash', command: 'echo done', tool_use_id: 'b1' } as any)
  // Each request: $0.124 at list prices, with the one-hour write at 2x input.
  near(stored.ledger.spend, 24 * 0.124, 1e-6)
  near(stored.ledger.tiers.opus, 24 * 0.124, 1e-6)
  expect(stored.ledger.points.length).toBeGreaterThanOrEqual(3)
  expect(stored.ledger.points.map((p: any) => p.weekly)).toContain(23)
  // The comparison with Claude Code's estimate: 10% more, over the same requests.
  expect(stored.costCheck.length).toBe(1)
  near(stored.costCheck[0].ratio, 1.1, 1e-6)
  // The per-task limit data of older versions is dropped; requests and dollars stay.
  expect(stored.fit.v).toBe(2)
  expect(stored.fit.weekly).toEqual({})
  expect(stored.fit.work.rate).toEqual([])
})
