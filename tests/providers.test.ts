import { expect, test } from 'claude-code/testing'
import { aggregate, buildContribution, canonical, type Contribution, hasCounts, PROVIDER_CELL_LIMIT, sharedOutcomes, validContribution, validDefaults, withoutUnknownModels, withProviderCells } from '../core/community'
import { emptyLearned } from '../core/learn'
import { EFFORTS, PRICES, quality } from '../core/models'
import {
  candidates,
  cellKey,
  costRatio,
  effortRatio,
  emptyOutcomes,
  indexAt,
  knownKey,
  outcomesFromReceipts,
  outputTokens,
  pickFor,
  posterior,
  PROVIDER_IDS,
  PROVIDER_TABLES,
  providerModel,
  type ProviderOutcomes,
  priorQuality,
  recordProviderOutcome,
  requestUsd,
  transfer,
  validOutcomes,
} from '../core/providers'

const seeded = (seed = 1) => () => ((seed = (seed * 16807) % 2147483647) / 2147483647)
const META = { install: '11111111-2222-4333-8444-555555555555', week: '2026-W50', version: '0.1.0', data: '2026-12-11' }

function times(n: number, o: ProviderOutcomes, f: (o: ProviderOutcomes) => ProviderOutcomes): ProviderOutcomes {
  for (let i = 0; i < n; i++) o = f(o)
  return o
}

test('tables: every provider has models with sane prices, efforts and defaults', () => {
  for (const p of PROVIDER_IDS) {
    const t = PROVIDER_TABLES[p]
    expect(t.models.length).toBeGreaterThan(0)
    for (const m of t.models) {
      expect(m.price.input).toBeGreaterThan(0)
      expect(m.price.output).toBeGreaterThan(m.price.input)
      if (m.price.cachedInput !== null) expect(m.price.cachedInput).toBeLessThan(m.price.input)
      expect(m.efforts.every((e) => EFFORTS.includes(e))).toBe(true)
      if (m.defaultEffort) expect(m.efforts).toContain(m.defaultEffort)
      if (m.index) for (let i = 0; i < 5; i++) if (m.index[i] !== null) expect(m.efforts).toContain(EFFORTS[i]!)
      expect(m.notes.length).toBeGreaterThan(10)
    }
  }
  // Claude's table is the engine's own data, not a copy that can drift.
  const opus = providerModel('anthropic', 'claude-opus-5-5')!
  expect(opus.price.output).toBe(PRICES.opus.output)
  expect(priorQuality(opus, 'coding', 'high')).toBe(quality('coding', 'opus', 'high'))
  expect(providerModel('openai', 'gpt-9')).toBeNull()
})

test('priors: unpublished efforts are derived conservatively, and never above a higher effort', () => {
  // The steepest published drop: going down costs, going up earns nothing.
  expect(effortRatio('max', 'xhigh')).toBeLessThan(1)
  expect(effortRatio('high', 'xhigh')).toBe(1)
  expect(effortRatio('xhigh', 'low')).toBeLessThanOrEqual(effortRatio('xhigh', 'high'))
  const sol = providerModel('openai', 'gpt-6.2-sol')!
  expect(indexAt(sol, 'max')).toBe(57)
  expect(indexAt(sol, 'xhigh')!).toBeLessThan(57)
  // Never below a lower effort's measured score.
  const grok = providerModel('xai', 'grok-4.7')!
  expect(indexAt(grok, 'medium')!).toBeGreaterThanOrEqual(31)
  // No score at all: no prior.
  const flash = providerModel('google', 'gemini-3.8-flash')!
  expect(indexAt({ ...flash, index: null }, 'high')).toBeNull()
  expect(priorQuality({ ...flash, index: null }, 'coding', 'high')).toBeNull()
  // A general score, but below every Claude model on the coding benchmark: no coding credit either.
  expect(indexAt(flash, 'high')).toBe(31)
  expect(priorQuality(flash, 'coding', 'high')).toBeNull()
  for (const p of PROVIDER_IDS)
    for (const m of PROVIDER_TABLES[p].models) {
      if (m.claudeTier) continue
      const qs = m.efforts.filter((e) => e !== 'max').map((e) => priorQuality(m, 'coding', e))
      for (let i = 1; i < qs.length; i++) if (qs[i] !== null && qs[i - 1] !== null) expect(qs[i]!).toBeGreaterThanOrEqual(qs[i - 1]!)
    }
})

test('transfer: an index gets the quality of the strongest Claude model it matches at that effort', () => {
  // Opus high's own index carries to Opus high's coding quality.
  expect(transfer('coding', 'high', 52)).toBe(quality('coding', 'opus', 'high'))
  expect(transfer('coding', 'high', 51.9)).toBe(quality('coding', 'sonnet', 'high'))
  // Below every Claude model at that effort: no credit.
  expect(transfer('coding', 'max', 20)).toBeNull()
  // Low effort is judged against low effort: read work at low skips checks for Claude too.
  expect(transfer('read', 'low', 60)).toBe(quality('read', 'fable', 'low'))
})

test('outcomes: recorded per provider, model, effort and category; unknown models are ignored', () => {
  let o = emptyOutcomes()
  o = recordProviderOutcome(o, 'openai', 'gpt-6.2-sol', 'high', 'coding', 'success')
  o = recordProviderOutcome(o, 'openai', 'gpt-6.2-sol', 'high', 'coding', 'escalation')
  o = recordProviderOutcome(o, 'openai', 'gpt-9', 'high', 'coding', 'success')
  const c = o.cells[cellKey('openai', 'gpt-6.2-sol', 'high')]!.coding!
  expect(Math.abs(c.success - 0.97) < 1e-9).toBe(true)
  expect(c.escalation).toBe(1)
  expect(Object.keys(o.cells)).toEqual(['openai/gpt-6.2-sol/high'])
  expect(knownKey('openai/gpt-6.2-sol/high')).toBe(true)
  expect(knownKey('mistral/mistral-large-4/max')).toBe(false)
  expect(knownKey('openai/../../etc/high')).toBe(false)
  expect(validOutcomes(o)).toBe(true)
  expect(validOutcomes({ version: 1, cells: { 'my-repo/x/high': {} } })).toBe(false)
  expect(validOutcomes({ version: 1, cells: { 'openai/gpt-6.2-sol/high': { coding: { success: -1, escalation: 0, failure: 0 } } } })).toBe(false)
  expect(validOutcomes(null)).toBe(false)
})

test('receipts from the plugin count as Anthropic outcomes', () => {
  const o = outcomesFromReceipts([
    { category: 'coding', chosen: 'opus high', outcome: 'good', escalations: 0 },
    { category: 'coding', chosen: 'opus high', outcome: 'good', escalations: 1 },
    { category: 'debugging', chosen: 'sonnet medium', outcome: 'bad', escalations: 0 },
    { category: 'coding', chosen: 'unchanged', outcome: 'good', escalations: 0 },
    { category: 'coding', chosen: 'opus high', outcome: 'unknown', escalations: 0 },
  ])
  const c = o.cells['anthropic/claude-opus-5-5/high']!.coding!
  expect(Math.abs(c.success + c.escalation - 1.97) < 1e-9).toBe(true)
  expect(c.escalation).toBe(1)
  expect(o.cells['anthropic/claude-sonnet-5-5/medium']!.debugging!.failure).toBe(1)
})

test('posterior: Beta-binomial, minimum samples before it overrides, never promotes on safety-floor work', () => {
  expect(posterior('coding', undefined, undefined)).toMatchObject({ n: 0, source: 'none', verdict: 'prior', badRate: 0.5 })
  expect(posterior('coding', { success: 1, escalation: 3, failure: 3 }, undefined).verdict).toBe('prior') // 7 < 8 tasks
  expect(posterior('coding', { success: 2, escalation: 3, failure: 3 }, undefined).verdict).toBe('demoted')
  expect(posterior('coding', { success: 20, escalation: 0, failure: 0 }, undefined).verdict).toBe('promoted')
  expect(posterior('security', { success: 40, escalation: 0, failure: 0 }, undefined).verdict).toBe('prior')
  // Pooled evidence counts until local evidence has the minimum, then local wins.
  expect(posterior('coding', { success: 1, escalation: 0, failure: 0 }, { n: 100, bad: 60 })).toMatchObject({ source: 'local+pooled', verdict: 'demoted' })
  expect(posterior('coding', undefined, { n: 100, bad: 1 })).toMatchObject({ source: 'pooled', verdict: 'promoted' })
  expect(posterior('coding', { success: 10, escalation: 0, failure: 0 }, { n: 100, bad: 60 })).toMatchObject({ source: 'local', verdict: 'prior' })
})

test('the pick: cheapest that reaches the need, quality first, learning moves it', () => {
  const need = quality('coding', 'opus', 'medium')
  // Hard work: the cheapest model expected to reach the need.
  const p = pickFor({ provider: 'openai', category: 'coding', need, hard: true })!
  expect(p.reaches).toBe(true)
  expect(p.model.id).toBe('gpt-6.3-astra')
  expect(p.effort).not.toBe('max') // max only when asked
  expect(p.confidence.label).toBe('low') // published scores only
  expect(pickFor({ provider: 'openai', category: 'coding', need, allowMax: true })!.candidates.some((c) => c.effort === 'max')).toBe(true)
  // Evidence that Sol xhigh does this work: it is cheaper, so it wins even on hard work.
  const learned = times(30, emptyOutcomes(), (o) => recordProviderOutcome(o, 'openai', 'gpt-6.2-sol', 'xhigh', 'coding', 'success'))
  expect(pickFor({ provider: 'openai', category: 'coding', need, local: learned, hard: true })!.model.id).toBe('gpt-6.2-sol')
  // The same through pooled community counts.
  expect(pickFor({ provider: 'openai', category: 'coding', need, hard: true, pooled: { 'openai/gpt-6.2-sol/xhigh': { coding: { n: 200, bad: 4, installs: 40 } } } })!.model.id).toBe('gpt-6.2-sol')
  // A floor by role, a minimum effort, and only the models a tool offers.
  const floored = candidates({ provider: 'openai', category: 'read', need: 0, floor: 'sonnet', minEffort: 'high', only: ['gpt-6-luna', 'gpt-6.1-terra', 'gpt-6.2-sol'] })
  expect(floored.every((c) => c.model.id === 'gpt-6.2-sol' && ['high', 'xhigh'].includes(c.effort))).toBe(true)
  // Nothing offered: no pick.
  expect(pickFor({ provider: 'openai', category: 'read', need: 0, only: [] })).toBeNull()
  // Nothing reaches it: the strongest, said plainly.
  const weak = pickFor({ provider: 'mistral', category: 'debugging', need: quality('debugging', 'opus', 'high') })!
  expect(weak.reaches).toBe(false)
  expect(weak.effort).toBe('high')
  expect(weak.reasons.join(' ')).toContain('no Mistral model is expected to reach')
})

test('costs: Claude token counts, list prices, cached input where published', () => {
  const opus = providerModel('anthropic', 'claude-opus-5-5')!
  const astra = providerModel('openai', 'gpt-6.3-astra')!
  expect(outputTokens(opus, 'high')).toBeGreaterThan(outputTokens(opus, 'medium'))
  expect(outputTokens(astra, 'xhigh')).toBeGreaterThan(outputTokens(astra, 'medium'))
  expect(requestUsd(astra, 'high')).toBeGreaterThan(requestUsd(providerModel('openai', 'gpt-6.2-sol')!, 'high'))
  // Qwen publishes no cached price: the full input price is used.
  const qwen = providerModel('qwen', 'qwen4-max')!
  expect(requestUsd(qwen, 'high')).toBeGreaterThan((50_000 * 1.5) / 1e6)
  expect(Math.abs(costRatio(opus, 'high', 'opus', 'high') - 1) < 1e-9).toBe(true)
  expect(costRatio(astra, 'high', 'opus', 'high')).toBeGreaterThan(1)
})

test('community: provider cells are capped, noised, validated, pooled and canonical', () => {
  const local = times(50, emptyOutcomes(), (o) => recordProviderOutcome(o, 'openai', 'gpt-6.2-sol', 'high', 'coding', 'success'))
  const c = withProviderCells(buildContribution(emptyLearned(), META, seeded()), local, seeded(3))
  expect(Object.keys(c.providers!)).toEqual(['openai/gpt-6.2-sol/high'])
  expect(c.providers!['openai/gpt-6.2-sol/high']!.coding!.n).toBeLessThanOrEqual(30)
  expect(validContribution(c)).toBe(true)
  expect(canonical(c).providers).toEqual(c.providers)
  // Nothing to add: the contribution is unchanged (older shape).
  const plain = buildContribution(emptyLearned(), META, seeded())
  expect(withProviderCells(plain, emptyOutcomes())).toEqual(plain)
  // Free text in a key, an unknown category or too many cells rejects the whole.
  const bad = (providers: unknown) => validContribution({ ...c, providers } as Contribution)
  expect(bad({ 'secret-repo/x/high': { coding: { n: 1, good: 1, bad: 0 } } })).toBe(false)
  expect(bad({ 'openai/gpt-6.2-sol/high': { poetry: { n: 1, good: 1, bad: 0 } } })).toBe(false)
  expect(bad({ 'openai/gpt-6.2-sol/high': { coding: { n: 99, good: 1, bad: 0 } } })).toBe(false)
  const many: Record<string, Record<string, { n: number; good: number; bad: number }>> = {}
  let k = 0
  for (const p of PROVIDER_IDS) for (const m of PROVIDER_TABLES[p].models) for (const e of m.efforts) for (const cat of ['coding', 'review', 'read', 'writing'] as const) (many[cellKey(p, m.id, e)] ??= {})[cat] = { n: 1, good: 1, bad: 0 }, k++
  expect(k).toBeGreaterThan(PROVIDER_CELL_LIMIT)
  expect(bad(many)).toBe(false)
  // Pooled: only cells enough installs sent, as evidence counts.
  const installs = Array.from({ length: 35 }, (_, i) => ({ ...c, install: `11111111-2222-4333-8444-${String(i).padStart(12, '0')}`, providers: { 'openai/gpt-6.2-sol/high': { coding: { n: 10, good: 9, bad: 1 } } } }))
  const d = aggregate(installs, '2026-12-12')
  expect(d.providers!['openai/gpt-6.2-sol/high']!.coding!.installs).toBe(35)
  expect(validDefaults(d)).toBe(true)
  expect(aggregate(installs.slice(0, 5), '2026-12-12').providers).toBeUndefined()
  expect(validDefaults({ ...d, providers: { 'nope/x/y': {} } })).toBe(false)
  expect(validDefaults({ ...d, providers: { 'openai/gpt-6.2-sol/high': { coding: { n: 1, bad: 5, installs: 3 } } } })).toBe(false)
})


test('balanced default: OpenAI runs Sol at the engine\'s effort unless the work is hard or Sol failed at it', () => {
  const need = quality('coding', 'opus', 'medium')
  const d = pickFor({ provider: 'openai', category: 'coding', need, balancedEffort: 'medium' })!
  expect(d.model.id).toBe('gpt-6.2-sol')
  expect(d.effort).toBe('medium')
  expect(d.reasons.join(' ')).toContain('default for OpenAI')
  // Sol demoted for this kind of work by recorded failures: back to the cheapest that reaches the need.
  const failing = times(12, emptyOutcomes(), (o) => recordProviderOutcome(o, 'openai', 'gpt-6.2-sol', 'medium', 'coding', 'failure'))
  const after = pickFor({ provider: 'openai', category: 'coding', need, balancedEffort: 'medium', local: failing })!
  expect(`${after.model.id} ${after.effort}`).not.toBe('gpt-6.2-sol medium')
  // A cheaper model that reaches the need is still taken over the default.
  expect(pickFor({ provider: 'openai', category: 'read', need: 0, balancedEffort: 'low' })!.model.id).not.toBe('gpt-6.3-astra')
})

test('community: recorded and receipt outcomes are shared; unknown outcomes and bad files are not', () => {
  const recorded = times(12, emptyOutcomes(), (o) => recordProviderOutcome(o, 'openai', 'gpt-6.2-sol', 'high', 'coding', 'success'))
  const receipts = [
    { category: 'debugging' as const, chosen: 'opus high', outcome: 'bad' as const, escalations: 0 },
    // A proxy receipt: no outcome, and an OpenAI model the plugin's tiers do not name.
    { category: 'coding' as const, chosen: 'opus high', outcome: 'unknown' as const, escalations: 0, provider: 'openai' },
    { category: 'coding' as const, chosen: 'sonnet medium', outcome: 'good' as const, escalations: 0, provider: 'openai' },
  ]
  const o = sharedOutcomes(receipts, JSON.parse(JSON.stringify(recorded)))
  expect(Object.keys(o.cells).sort()).toEqual(['anthropic/claude-opus-5-5/high', 'openai/gpt-6.2-sol/high'])
  expect(o.cells['anthropic/claude-opus-5-5/high']!.debugging!.failure).toBe(1)
  expect(o.cells['anthropic/claude-opus-5-5/high']!.coding).toBeUndefined()
  // A recorded file that is not well-formed is ignored, not trusted.
  expect(Object.keys(sharedOutcomes(receipts, { version: 1, cells: { 'my-repo/x/high': {} } }).cells)).toEqual(['anthropic/claude-opus-5-5/high'])
  expect(Object.keys(sharedOutcomes([], 'not json').cells)).toEqual([])
  // Into a contribution: noised, capped and valid, and something worth sending without start counts.
  const plain = buildContribution(emptyLearned(), META, seeded())
  expect(hasCounts(plain)).toBe(false)
  const c = withProviderCells(plain, o, seeded(5))
  expect(hasCounts(c)).toBe(true)
  expect(validContribution(c)).toBe(true)
  const cell = c.providers!['openai/gpt-6.2-sol/high']!.coding!
  expect(cell.n).not.toBe(recorded.cells['openai/gpt-6.2-sol/high']!.coding!.success) // never the raw count
  expect(cell.n).toBeLessThanOrEqual(30)
})

test('community: the largest contribution fits the service body limit', () => {
  const full: ProviderOutcomes = emptyOutcomes()
  for (const p of PROVIDER_IDS) for (const m of PROVIDER_TABLES[p].models) for (const e of m.efforts) for (const cat of ['coding', 'review', 'read', 'writing', 'debugging', 'security'] as const) (full.cells[cellKey(p, m.id, e)] ??= {})[cat] = { success: 99, escalation: 99, failure: 99 }
  const c = withProviderCells(buildContribution(emptyLearned(), META, seeded()), full, () => 0.999)
  const cats: Contribution['cats'] = {}
  for (const cat of ['coding', 'review', 'read', 'writing', 'debugging', 'security', 'architecture', 'reasoning'] as const) cats[cat] = { '-1': { n: 30, good: 30, bad: 30 }, '0': { n: 30, good: 30, bad: 30 }, '1': { n: 30, good: 30, bad: 30 }, '2': { n: 30, good: 30, bad: 30 } }
  const body = JSON.stringify({ ...c, cats })
  expect(validContribution(JSON.parse(body))).toBe(true)
  expect(body.length).toBeLessThan(32_768) // community-server/worker.ts MAX_BODY
})

test('the service keeps a contribution whose only problem is a model it does not know yet', () => {
  const ok = withProviderCells(buildContribution(emptyLearned(), META), recordProviderOutcome(emptyOutcomes(), 'openai', 'gpt-6.2-sol', 'medium', 'coding', 'success'))
  const withNew = { ...ok, providers: { ...ok.providers, 'openai/gpt-9-future/high': { coding: { n: 3, good: 2, bad: 1 } } } }
  expect(validContribution(withNew)).toBe(false)
  const kept = withoutUnknownModels(withNew) as typeof ok
  expect(validContribution(kept)).toBe(true)
  expect(Object.keys(kept.providers ?? {})).toEqual(Object.keys(ok.providers ?? {}))
  expect(withoutUnknownModels('x')).toBe('x')
})

test('failures never lead to less effort on the same model', () => {
  const failing = times(15, emptyOutcomes(), (o) => recordProviderOutcome(o, 'openai', 'gpt-6.2-sol', 'high', 'debugging', 'failure'))
  for (const need of [quality('debugging', 'opus', 'high'), quality('debugging', 'sonnet', 'medium')])
    for (const balancedEffort of ['medium', 'high'] as const) {
      const p = pickFor({ provider: 'openai', category: 'debugging', need, balancedEffort, local: failing })!
      expect(p.model.id === 'gpt-6.2-sol' && ['low', 'medium', 'high'].includes(p.effort)).toBe(false)
    }
})

test('where every effort of the strongest model has failed, its highest stays', () => {
  for (const provider of PROVIDER_IDS) {
    let o = emptyOutcomes()
    for (const m of PROVIDER_TABLES[provider].models) for (const e of m.efforts) o = times(14, o, (x) => recordProviderOutcome(x, provider, m.id, e, 'security', 'failure'))
    const p = pickFor({ provider, category: 'security', need: 60, local: o, hard: true })!
    const tried = p.candidates.filter((c) => c.model.id === p.model.id).map((c) => EFFORTS.indexOf(c.effort as never))
    expect(`${provider}: ${EFFORTS.indexOf(p.effort as never)}`).toBe(`${provider}: ${Math.max(...tried)}`)
  }
})
