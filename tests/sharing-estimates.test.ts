// Sharing how estimates did, how many requests tasks take and how much of a limit a dollar uses:
// the stated plan, rate bands and starting rates, estimate cells and limit bands in a contribution,
// their checks on the service, the weekly research totals and the pooled defaults they become.

import { expect, test } from 'claude-code/testing'
import {
  aggregate,
  canonical,
  communityPrior,
  type Contribution,
  EST_CELL_LIMIT,
  EST_GROUPS,
  estCells,
  estGroupOf,
  estKey,
  requestBand,
  tallyEstimates,
  toolContribution,
  validContribution,
  validDefaults,
  validEstKey,
  withEstimates,
  withinBudget,
  withLimitBands,
  withoutUnknownModels,
} from '../core/community'
import { addReading, addSpend, bandRate, emptyLedger, type Ledger, rateBand, ratesOf, type Rates, startingRates } from '../core/ledger'
import { CATEGORIES } from '../core/models'
import { parsePlan, planText, validPlan } from '../core/plan'
import { SIZES } from '../core/scope'
import { requestsFor, emptyWork, recordWork } from '../core/estimate'
import { accuracyText } from '../core/report'
import { insightLines } from '../community-server/proposal'
import { mergeTotals, weeklyTotals } from '../community-server/weekly'

const H = 3600_000
const DAY = 24 * H
const NOW = Date.UTC(2026, 11, 14, 12)
const mid = () => 0.5 // no noise
const near = (a: number, b: number, eps = 1e-9) => expect(Math.abs(a - b)).toBeLessThan(eps)
const uuid = (i: number) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`
const base = (i: number, extra: Partial<Contribution> = {}): Contribution => ({ schema: 1, install: uuid(i), week: '2026-W50', version: '0.5.4', data: '2026-12-14', cats: {}, format: 3, consent: 2, ...extra })

/** A week of work where the weekly limit moves 1 point per $10 (about 0.1% per dollar). */
function measuredLog(end = NOW): Ledger {
  let l = emptyLedger()
  const reset = end + 4 * DAY
  for (let i = 0; i < 60; i++) {
    const at = end - 3 * DAY + i * 10 * 60_000
    l = addSpend(l, 'opus', 1, at)
    l = addReading(l, at, { weekly: Math.floor(l.spend / 10), five: Math.floor(l.spend / 2) % 100, wReset: reset, fReset: reset })
  }
  return l
}

// --- The stated plan ----------------------------------------------------------------------------

test('a plan is one of a fixed list; Team needs its seat; anything else is refused', () => {
  expect(parsePlan('max 20x')).toBe('max20')
  expect(parsePlan('Max-5x')).toBe('max5')
  expect(parsePlan('team-premium')).toBe('team-premium')
  expect(parsePlan('premium')).toBe('team-premium')
  expect(parsePlan('team')).toBeNull()
  expect(parsePlan('free tier')).toBeNull()
  expect(validPlan('enterprise')).toBe('enterprise')
  expect(validPlan('gold')).toBeNull()
  expect(planText(null, null, false)).toContain('Your plan: not set.')
  expect(planText('max20', { installs: 41 }, false)).toContain('forecasts start from 41 other installs on this plan')
  expect(planText('max20', null, true)).toContain('measured on this computer')
})

// --- Rate bands and starting rates ------------------------------------------------------------------

test('a rate is shared as a 25% band; the band middle stands for it', () => {
  expect(rateBand(0.138)).toBe(-9)
  expect(bandRate(-9)).toBeGreaterThan(1.25 ** -9)
  expect(bandRate(-9)).toBeLessThan(1.25 ** -8)
  expect(rateBand(1)).toBe(0)
  expect(rateBand(1e-12)).toBe(-30)
  expect(rateBand(1e12)).toBe(20)
  expect(rateBand(0)).toBeNull()
  expect(rateBand(null)).toBeNull()
})

test('until a rate is measured, estimates start from the rate pooled on the stated plan; measured always wins', () => {
  const none = ratesOf(emptyLedger(), NOW)
  const pooled = { 'max20|*': { w: 0.15, f: 2, installs: 40 }, 'max20|fable': { w: 0.3, installs: 31 } }
  const start = startingRates(none, 'max20', pooled)
  expect(start.weekly!.perUsd).toBe(0.15)
  expect(start.five!.perUsd).toBe(2)
  expect(start.byTier.fable!.perUsd).toBe(0.3)
  expect(start.start).toEqual({ plan: 'max20', installs: 40 })
  expect(startingRates(none, null, pooled)).toBe(none)
  expect(startingRates(none, 'api', pooled)).toBe(none)
  expect(startingRates(none, 'pro', pooled)).toBe(none)
  const measured = ratesOf(measuredLog(), NOW)
  expect(startingRates(measured, 'max20', pooled)).toBe(measured)
  // The report says where the starting rate comes from.
  expect(accuracyText([], start, NOW)).toContain('estimates use about 0.15% of the weekly limit per dollar, from 40 installs on your plan')
})

// --- Estimate cells --------------------------------------------------------------------------------

test('estimate cells are keyed by who ran the work, kind of work and size, fixed labels only', () => {
  expect(estKey('opus', 'coding', 'medium')).toBe('opus|coding|medium')
  expect(estKey('openai', 'debugging', 'large')).toBe('openai|debugging|large')
  expect(estKey('anthropic', 'coding', 'medium')).toBeNull()
  expect(estKey('opus', 'poetry', 'medium')).toBeNull()
  expect(estKey('opus', 'coding', 'huge')).toBeNull()
  expect(validEstKey('fable|security|small')).toBe(true)
  expect(validEstKey('*|coding|small')).toBe(false)
  expect(validEstKey('*|coding|small', true)).toBe(true)
  expect(validEstKey('opus|coding|small|x')).toBe(false)
  expect(estGroupOf({ chosen: 'opus high' })).toBe('opus')
  expect(estGroupOf({ provider: 'bedrock', model: 'claude-fable-5-2', chosen: 'fable high' })).toBe('fable')
  expect(estGroupOf({ provider: 'openai', model: 'gpt-6.2', chosen: 'gpt-6.2 high' })).toBe('openai')
  expect(estGroupOf({ provider: 'nobody', chosen: 'mystery high' })).toBeNull()
  expect(requestBand(3)).toBe('r0')
  expect(requestBand(8)).toBe('r2')
  expect(requestBand(500)).toBe('r6')
})

const receipt = (o: Record<string, unknown> = {}) =>
  ({ id: 1, category: 'coding', size: 'medium', chosen: 'opus high', usage: { requests: 20, usd: 1.5, input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, predictedUsd: [1, 2], predictedRequests: [10, 30], endedAt: NOW - H, startedAt: NOW - 2 * H, outcome: 'good', escalations: 0, ...o }) as any

test('how the estimates did: below typical, between, above high; short turns and old tasks left out', () => {
  const t = tallyEstimates(
    [
      receipt(),
      receipt({ usage: { requests: 40, usd: 0.5 } }),
      receipt({ usage: { requests: 9, usd: 3 } }),
      receipt({ usage: { requests: 5, usd: 3 }, short: true }),
      receipt({ usage: { requests: 20, usd: 3 }, endedAt: NOW - 8 * DAY }),
      receipt({ predictedUsd: null, chosen: 'fable xhigh', category: 'security', size: 'large' }),
    ],
    NOW,
  )
  expect([...t.keys()].sort()).toEqual(['fable|security|large', 'opus|coding|medium'])
  const opus = t.get('opus|coding|medium')!
  expect(opus.n).toBe(3)
  expect(opus.usd).toEqual([1, 1, 1])
  expect(opus.req).toEqual([1, 1, 1])
  expect(opus.r).toEqual({ r3: 1, r4: 1, r2: 1 })
  // No range shown: requests count, accuracy does not.
  expect(t.get('fable|security|large')!.usd).toEqual([0, 0, 0])
  const cells = estCells(t, mid)
  expect(cells['opus|coding|medium']).toEqual({ n: 3, usd: [1, 1, 1], req: [1, 1, 1], r: { r2: 1, r3: 1, r4: 1 } })
  expect(cells['fable|security|large']).toEqual({ n: 1, req: [0, 1, 0], r: { r3: 1 } })
  expect(withEstimates(base(1), new Map(), mid)).toEqual(base(1))
})

test('estimate counts are capped per cell and at most a fixed number of cells go', () => {
  const big = new Map([['opus|coding|medium', { n: 300, usd: [100, 100, 100] as [number, number, number], req: [0, 0, 0] as [number, number, number], r: { r3: 300 } }]])
  const cell = estCells(big, mid)['opus|coding|medium']!
  expect(cell.n).toBe(30)
  expect(cell.usd).toEqual([10, 10, 10])
  expect(cell.r).toEqual({ r3: 30 })
  const many = new Map<string, any>()
  for (const g of ['opus', 'fable', 'sonnet', 'haiku', 'openai', 'google'])
    for (const c of ['coding', 'debugging', 'security', 'writing', 'research', 'architecture', 'review', 'search'])
      for (const z of ['small', 'medium', 'large']) many.set(`${g}|${c}|${z}`, { n: 2, usd: [1, 1, 0], req: [0, 0, 0], r: { r2: 2 } })
  expect(Object.keys(estCells(many, mid)).length).toBeLessThanOrEqual(EST_CELL_LIMIT)
})

// --- Limit bands ------------------------------------------------------------------------------------

test('only a measured rate is shared, as bands, with the stated plan', () => {
  const measured = ratesOf(measuredLog(), NOW)
  const c = withLimitBands(base(1), measured, 'team-premium', mid)
  expect(c.lim!.plan).toBe('team-premium')
  expect(c.lim!.w!['*']).toBe(rateBand(measured.weekly!.perUsd))
  expect(c.lim!.w!.opus).toBe(rateBand(measured.byTier.opus!.perUsd))
  expect(c.lim!.f).toBe(rateBand(measured.five!.perUsd))
  expect(validContribution(c)).toBe(true)
  // Nothing measured, or only a starting rate pooled from others: nothing goes.
  expect(withLimitBands(base(1), ratesOf(emptyLedger(), NOW), 'max20', mid).lim).toBeUndefined()
  const start: Rates = { ...ratesOf(emptyLedger(), NOW), weekly: { perUsd: 0.2, points: 0, usd: 0 }, start: { plan: 'max20', installs: 30 } }
  expect(withLimitBands(base(1), start, 'max20', mid).lim).toBeUndefined()
  expect(withLimitBands(base(1), null, 'max20', mid).lim).toBeUndefined()
  // Noise moves a band by a little, never past the limits.
  let r = 0
  const jitter = () => [0.05, 0.95, 0.3, 0.999][r++ % 4]!
  const noisy = withLimitBands(base(1), measured, 'unknown', jitter)
  expect(Math.abs(noisy.lim!.w!['*']! - c.lim!.w!['*']!)).toBeLessThanOrEqual(3)
  expect(validContribution(noisy)).toBe(true)
})

// --- The service's checks ----------------------------------------------------------------------------

test('the service takes estimate cells and limit bands only in their fixed shape', () => {
  const est = { 'opus|coding|medium': { n: 3, usd: [1, 1, 1] as [number, number, number], r: { r3: 3 } } }
  const lim = { plan: 'max20' as const, w: { '*': -9, opus: -9 }, f: 2 }
  expect(validContribution(base(1, { est, lim }))).toBe(true)
  expect(validContribution(base(1, { est: { 'opus|coding|medium': { n: 3, r: { r3: 3 } } }, source: 'history' }))).toBe(true)
  // Accuracy needs a shown estimate: history has none. Limit bands are live only.
  expect(validContribution(base(1, { est, source: 'history' }))).toBe(false)
  expect(validContribution(base(1, { lim, source: 'history' }))).toBe(false)
  // Format 3 only.
  expect(validContribution({ ...base(1, { est }), format: 2, consent: undefined })).toBe(false)
  for (const bad of [
    { 'opus|coding|medium': { n: 0 } },
    { 'opus|coding|medium': { n: 31 } },
    { 'opus|coding|medium': { n: 3, note: 1 } },
    { 'opus|coding|medium': { n: 3, usd: [1, 1] } },
    { 'opus|coding|medium': { n: 3, r: { r9: 1 } } },
    { 'gpt|coding|medium': { n: 3 } },
    { '*|coding|medium': { n: 3 } },
  ])
    expect(validContribution(base(1, { est: bad as never }))).toBe(false)
  const keys = EST_GROUPS.flatMap((g) => CATEGORIES.flatMap((c) => SIZES.map((z) => `${g}|${c}|${z}`)))
  expect(validContribution(base(1, { est: Object.fromEntries(keys.slice(0, EST_CELL_LIMIT).map((k) => [k, { n: 1 }])) }))).toBe(true)
  expect(validContribution(base(1, { est: Object.fromEntries(keys.slice(0, EST_CELL_LIMIT + 1).map((k) => [k, { n: 1 }])) }))).toBe(false)
  for (const bad of [{ plan: 'gold', w: { '*': 1 } }, { plan: 'max20' }, { plan: 'max20', w: { '*': 99 } }, { plan: 'max20', w: { gpt: 1 } }, { plan: 'max20', w: { '*': 1.5 } }, { plan: 'max20', f: 1, x: 2 }])
    expect(validContribution(base(1, { lim: bad as never }))).toBe(false)
})

test('a newer plugin\'s labels are dropped, not the contribution; what is stored has a fixed shape', () => {
  const sent = base(1, { est: { 'opus|coding|medium': { r: { r3: 2 }, n: 2 }, 'opus-6|coding|medium': { n: 2 } } as never, lim: { plan: 'max40', w: { '*': -9, opus6: -8 } } as never })
  const kept = withoutUnknownModels(sent) as Contribution
  expect(Object.keys(kept.est!)).toEqual(['opus|coding|medium'])
  expect(kept.lim).toEqual({ plan: 'unknown', w: { '*': -9 } })
  expect(validContribution(kept)).toBe(true)
  const stored = canonical(kept)
  expect(JSON.stringify(stored.est)).toBe('{"opus|coding|medium":{"n":2,"r":{"r3":2}}}')
  expect(stored.lim).toEqual({ plan: 'unknown', w: { '*': -9 } })
  // History keeps request bands, never limit bands.
  expect(canonical({ ...kept, source: 'history' }).lim).toBeUndefined()
})

test('a body over budget drops estimate cells, smallest first', () => {
  const est: Record<string, any> = {}
  let i = 0
  for (const g of ['opus', 'fable', 'sonnet', 'haiku', 'openai', 'google', 'xai', 'mistral', 'deepseek', 'qwen'])
    for (const c of ['coding', 'debugging', 'security', 'writing', 'research', 'architecture', 'review', 'search', 'reasoning', 'orchestration'])
      for (const z of ['small', 'medium', 'large']) est[`${g}|${c}|${z}`] = { n: 1 + (i++ % 29), usd: [10.1, 10.1, 10.1], req: [10.1, 10.1, 10.1], r: { r0: 1.1, r1: 1.1, r2: 1.1, r3: 1.1, r4: 1.1, r5: 1.1, r6: 1.1 } }
  const out = withinBudget(base(1, { est }))
  expect(JSON.stringify(out).length).toBeLessThanOrEqual(30_000)
  const left = Object.values(out.est!).map((x) => x.n)
  const dropped = Object.entries(est).filter(([k]) => !(k in out.est!)).map(([, x]) => x.n)
  expect(Math.min(...left)).toBeGreaterThanOrEqual(Math.max(...dropped))
})

// --- Pooled defaults ----------------------------------------------------------------------------------

test('30 installs make a starting request guess and a plan rate; fewer, nothing', () => {
  const contribs = Array.from({ length: 30 }, (_, i) =>
    base(i, {
      est: { 'opus|coding|medium': { n: 10, usd: [3, 4, 3], req: [5, 3, 2], r: i % 4 === 0 ? { r4: 10 } : { r3: 10 } } },
      lim: { plan: i < 20 ? 'max20' : i < 25 ? 'unknown' : 'api', w: { '*': -9, opus: -9 }, f: 2 },
    }),
  )
  const d = aggregate(contribs, '2026-12-14')
  expect(d.priors!['opus|coding|medium']).toEqual({ typ: 23, high: 45, installs: 30 })
  expect(d.priors!['*|coding|medium']).toEqual({ typ: 23, high: 45, installs: 30 })
  expect(d.insights!.accuracy!['opus|coding|medium']).toEqual({ n: 300, usd: [90, 120, 90], req: [150, 90, 60], installs: 30 })
  // 20 installs on Max 20x: not enough for a plan rate; unknown and pay-per-use plans never make one.
  expect(d.rates).toBeUndefined()
  expect(validDefaults(d)).toBe(true)
  const plan = aggregate(Array.from({ length: 30 }, (_, i) => base(i, { lim: { plan: 'max20', w: { '*': i < 16 ? -9 : -8, fable: -6 }, f: 2 } })), '2026-12-14')
  expect(plan.rates!['max20|*']).toEqual({ w: Math.round(bandRate(-9) * 10_000) / 10_000, f: Math.round(bandRate(2) * 10_000) / 10_000, installs: 30 })
  near(plan.rates!['max20|fable']!.w, bandRate(-6), 1e-4)
  expect(validDefaults(plan)).toBe(true)
  // History never moves the defaults.
  expect(aggregate(contribs.map((c) => ({ ...c, source: 'history' as const, lim: undefined })), '2026-12-14').priors).toBeUndefined()
  expect(aggregate(contribs.slice(0, 29), '2026-12-14').priors).toBeUndefined()
})

test('pooled defaults are checked; the closest starting guess is used, and only until there is history', () => {
  const ok = { schema: 1, generated: '2026-12-14', installs: 30, cats: {} }
  expect(validDefaults({ ...ok, priors: { 'opus|coding|medium': { typ: 20, high: 10, installs: 30 } } })).toBe(false)
  expect(validDefaults({ ...ok, priors: { 'gpt|coding|medium': { typ: 10, high: 20, installs: 30 } } })).toBe(false)
  expect(validDefaults({ ...ok, rates: { 'gold|*': { w: 0.1, installs: 30 } } })).toBe(false)
  expect(validDefaults({ ...ok, rates: { 'max20|*': { w: 0, installs: 30 } } })).toBe(false)
  const d = { ...ok, priors: { 'fable|coding|medium': { typ: 11, high: 23, installs: 31 }, '*|coding|medium': { typ: 23, high: 45, installs: 60 } } } as any
  expect(validDefaults(d)).toBe(true)
  expect(communityPrior(d, 'fable', 'coding', 'medium')!.typ).toBe(11)
  expect(communityPrior(d, 'opus', 'coding', 'medium')!.typ).toBe(23)
  expect(communityPrior(d, 'opus', 'coding', 'large')).toBeNull()
  expect(communityPrior(null, 'opus', 'coding', 'medium')).toBeNull()
  const size = { size: 'medium', planSteps: null, reasons: [] } as any
  const prior = communityPrior(d, 'fable', 'coding', 'medium')
  expect(requestsFor(size, emptyWork(), prior)).toEqual({ range: [11, 23], basis: 'a medium task (pooled from 31 installs until there is history)' })
  let h = emptyWork()
  for (let i = 0; i < 3; i++) h = recordWork(h, { size: 'medium', requests: 40, planSteps: null, usd: 1, percent: null })
  expect(requestsFor(size, h, prior).range).toEqual([40, 40])
  expect(requestsFor(size, emptyWork(), null).range).toEqual([10, 30])
})

// --- The weekly research totals ------------------------------------------------------------------------

test('weekly totals sum estimate cells and count installs per rate band, from 10 installs, published from 30', () => {
  const rows = Array.from({ length: 12 }, (_, i) => ({ c: base(i, { est: { 'opus|coding|medium': { n: 2, usd: [1, 0, 1], r: { r3: 2 } } }, lim: { plan: 'max20', w: { '*': i < 6 ? -9 : -8 }, f: 2 } }), source: 'live' as const }))
  const old = { c: base(99, { consent: 1, est: { 'opus|coding|medium': { n: 2, r: { r3: 2 } } } }), source: 'live' as const }
  const t = weeklyTotals('2026-W50', [...rows, old])
  expect(t.est).toEqual([{ key: 'opus|coding|medium', source: 'live', installs: 12, pub: false, n: 24, usd: [12, 0, 12], r: { r3: 24 } }])
  expect(t.lim).toEqual([
    { plan: 'max20', window: 'f', tier: '*', bands: { '2': 12 }, installs: 12, pub: false },
    { plan: 'max20', window: 'w', tier: '*', bands: { '-9': 6, '-8': 6 }, installs: 12, pub: false },
  ])
  expect(t.installs).toBe(12)
  expect(weeklyTotals('2026-W50', rows.slice(0, 9)).est).toBeUndefined()
  // A later pool without these rows keeps them.
  const merged = mergeTotals(t, weeklyTotals('2026-W50', []))
  expect(merged.est).toEqual(t.est)
  expect(merged.lim).toEqual(t.lim)
})

test('the owner\'s mail shows how the estimates did, the starting guesses and the plan rates', () => {
  const d = aggregate(Array.from({ length: 30 }, (_, i) => base(i, { est: { 'opus|coding|medium': { n: 10, usd: [3, 4, 3], r: { r3: 10 } } }, lim: { plan: 'max20', w: { '*': -9 } } })), '2026-12-14')
  const text = insightLines(d).join('\n')
  expect(text).toContain('estimates, opus|coding|medium: cost over typical 70%, over high 30%')
  expect(text).toContain('request starting guesses: 2 cells')
  expect(text).toContain('limit rate, max20|*')
})

// --- Other tools ------------------------------------------------------------------------------------------

test('the command line sends how the other tools\' estimates did, never the plugin\'s own receipts', () => {
  const r = (o: Record<string, unknown>) => receipt({ tool: 'codex', provider: 'openai', model: 'gpt-6.2', chosen: 'gpt-6.2 high', predictedRequests: undefined, ...o })
  const c = toolContribution({ install: uuid(1), week: '2026-W50', version: '0.5.4', data: '2026-12-14', consent: 2, outcomes: null, receipts: [r({}), r({ tool: 'claude-code', chosen: 'opus high', provider: 'anthropic', model: 'claude-opus-5-5' })], now: NOW }, mid)
  expect(Object.keys(c.est!)).toEqual(['openai|coding|medium'])
  expect(c.est!['openai|coding|medium']).toEqual({ n: 1, usd: [0, 1, 0], r: { r3: 1 } })
  expect(c.lim).toBeUndefined()
  expect(validContribution(c)).toBe(true)
})

// --- Through the plugin -----------------------------------------------------------------------------------

test('/mancer plan stores the plan; the weekly counts carry it with the measured rate', { options: { mode: 'on' } }, async ($, on) => {
  let stored: any = { ledger: measuredLog(Date.now()), community: { consent: 'yes', install: uuid(7), lastUpload: Date.now(), asked: true, version: 2, askedVersion: 2, historySent: [] } }
  on('session.start', (_: any, e: any) => ({ cwd: e.cwd }))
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
  const ask: any = await $.command.run({ command: 'mancer', args: 'plan' } as any)
  expect(ask.text).toContain('Your plan: not set.')
  expect(ask.text).toContain('measured on this computer')
  const team: any = await $.command.run({ command: 'mancer', args: 'plan team' } as any)
  expect(team.text).toContain('say the seat: team-standard or team-premium')
  const set: any = await $.command.run({ command: 'mancer', args: 'plan team premium' } as any)
  expect(set.text).toContain('Plan set: Team, premium seat.')
  expect(stored.plan).toBe('team-premium')
  const preview: any = await $.command.run({ command: 'mancer', args: 'share preview' } as any)
  const body = JSON.parse(preview.text.slice(preview.text.indexOf('```json') + 7, preview.text.lastIndexOf('```')))
  expect(body.lim.plan).toBe('team-premium')
  expect(typeof body.lim.w['*']).toBe('number')
  expect(validContribution(body)).toBe(true)
  const unset: any = await $.command.run({ command: 'mancer', args: 'plan unset' } as any)
  expect(unset.text).toBe('Plan cleared.')
  expect(stored.plan).toBeNull()
})
