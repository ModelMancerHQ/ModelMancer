// The outcome map ("superbrain") data layers: per-provider picking and learning, the tool and
// codebase dimensions, the versioned community contribution with thresholds per cell, and day-one
// model verdicts. Invented data only.

import { expect, test } from 'claude-code/testing'
import { codebaseKey, codebaseOf, LANGUAGES, OUTCOME_TOOLS, parseCodebase, sliceKey, toolOf, validSliceKey } from '../core/codebase'
import { aggregate, BODY_BUDGET, buildContribution, canonical, type Contribution, CONTRIBUTION_FORMAT, hasCounts, publishable, shippedDefaults, SLICE_CELL_LIMIT, validContribution, validDefaults, withinBudget, withoutUnknownModels, withProviderCells, withSliceCells } from '../core/community'
import { emptyLearned, MIN_TASKS_DOWN, MIN_TASKS_UP } from '../core/learn'
import { CATEGORIES, EFFORTS, quality } from '../core/models'
import {
  benchmarkFor,
  candidates,
  categoryCap,
  cellKey,
  confidenceOf,
  emptyOutcomes,
  evidenceFor,
  MAX_SLICES,
  outcomesFromReceipts,
  outputTokens,
  pickFor,
  posterior,
  priceAt,
  priorQuality,
  PROVIDER_IDS,
  PROVIDER_TABLES,
  providerModel,
  providerOfModel,
  type ProviderOutcomes,
  recordProviderOutcome,
  requestUsd,
  strengthOf,
  validOutcomes,
} from '../core/providers'
import { currentPicks, modelVerdict, newModels, tableModels, verdictText } from '../core/verdict'
import { insightLines } from '../community-server/proposal'

const seeded = (seed = 1) => () => ((seed = (seed * 16807) % 2147483647) / 2147483647)
const META = { install: '11111111-2222-4333-8444-555555555555', week: '2026-W50', version: '0.3.0', data: '2026-12-13' }
const DAY = Date.parse('2026-12-13T12:00:00Z')
const TS = { lang: 'typescript' as const, size: 'medium' as const, tests: true }

function times(n: number, o: ProviderOutcomes, f: (o: ProviderOutcomes) => ProviderOutcomes): ProviderOutcomes {
  for (let i = 0; i < n; i++) o = f(o)
  return o
}
const id = (i: number) => `11111111-2222-4333-8444-${String(i).padStart(12, '0')}`

// ---------------------------------------------------------------------------------------------
// Codebase buckets and tools

test('codebase: main language, size bucket and tests from file names only; buckets round-trip', () => {
  const files = ['src/a.ts', 'src/b.ts', 'src/c.tsx', 'src/d.js', 'tests/a.test.ts', 'README.md', 'node_modules/x/index.js', 'node_modules/y/index.js']
  expect(codebaseOf(files)).toEqual({ lang: 'typescript', size: 'small', tests: true })
  expect(codebaseOf(['app.py', 'lib/util.py'])).toEqual({ lang: 'python', size: 'small', tests: false })
  // No dominant language (none holds a fifth of the source files): other.
  const mixed = ['a.go', 'b.rs', 'c.java', 'd.kt', 'e.cs', 'f.rb', 'g.php', 'h.swift', 'i.scala', 'j.ex', 'k.dart']
  expect(codebaseOf(mixed)!.lang).toBe('other')
  expect(codebaseOf(Array.from({ length: 2500 }, (_, i) => `pkg/f${i}.go`))!.size).toBe('large')
  expect(codebaseOf(Array.from({ length: 300 }, (_, i) => `pkg/f${i}.go`))!.size).toBe('medium')
  expect(codebaseOf([])).toBeNull()
  expect(codebaseOf(null)).toBeNull()
  // The label carries no name or path; anything else is refused.
  expect(codebaseKey(TS)).toBe('typescript/medium/tests')
  expect(parseCodebase('typescript/medium/tests')).toEqual(TS)
  expect(parseCodebase('acme-secret/medium/tests')).toBeNull()
  expect(parseCodebase('python/huge/tests')).toBeNull()
  expect(parseCodebase(42)).toBeNull()
  expect(LANGUAGES).toContain('other')
})

test('tools: a fixed list, the command\'s own names accepted, anything else is "other"', () => {
  expect(toolOf('claude')).toBe('claude-code')
  expect(toolOf('OpenCode')).toBe('opencode')
  expect(toolOf('agy')).toBe('antigravity')
  expect(toolOf('gemini-cli')).toBe('gemini-cli')
  expect(toolOf('my-private-fork')).toBe('other')
  expect(toolOf('')).toBeNull()
  expect(toolOf(undefined)).toBeNull()
  expect(sliceKey('opencode')).toBe('opencode')
  expect(sliceKey('opencode', TS)).toBe('opencode|typescript/medium/tests')
  expect(sliceKey('opencode', 'not-a-bucket')).toBe('opencode')
  expect(validSliceKey('opencode|typescript/medium/tests')).toBe(true)
  expect(validSliceKey('opencode')).toBe(true)
  expect(validSliceKey('vim|typescript/medium/tests')).toBe(false)
  expect(validSliceKey('opencode|my-repo')).toBe(false)
  expect(OUTCOME_TOOLS).toContain('claude-code')
})

// ---------------------------------------------------------------------------------------------
// Per-provider picking logic

test('per provider: each has its own rule, effort scale, prices, token use and dated sources', () => {
  for (const p of PROVIDER_IDS) {
    const t = PROVIDER_TABLES[p]
    expect(t.rule.length).toBeGreaterThan(40)
    expect(/^\d{4}-\d{2}-\d{2}$/.test(t.checked)).toBe(true)
    expect(t.effortParam.length).toBeGreaterThan(3)
    for (const m of t.models) {
      expect(providerOfModel(m.id)).toBe(p)
      // Token use and strengths are recorded at efforts the model has (or OpenAI's persistent).
      if (m.tokens) for (let i = 0; i < 5; i++) if (m.tokens[i] !== null) expect(m.efforts).toContain(EFFORTS[i]!)
      if (m.strengths && m.strengths.setting !== 'persistent') expect(m.efforts).toContain(m.strengths.setting)
      // Every kind of work has a published strength or says unknown: nothing in between.
      for (const c of CATEGORIES) {
        const s = strengthOf(p, m, c)
        if (s === 'unknown') continue
        expect(s.source.startsWith('https://artificialanalysis.ai/models/')).toBe(true)
        expect(s.checked).toBe(t.checked)
        expect(Number.isFinite(s.score)).toBe(true)
      }
    }
  }
  expect(providerOfModel('gpt-9')).toBeNull()
  // Kinds of work no benchmark measures the same way for every vendor: unknown.
  for (const c of ['read', 'research', 'architecture'] as const) expect(benchmarkFor(c)).toBeNull()
  expect(benchmarkFor('debugging')).toBe('frontiercode')
  expect(strengthOf('openai', providerModel('openai', 'gpt-6.2-sol')!, 'long-context')).toBe('unknown')
})

test('per provider: strengths per kind of work cap the credit; below every Claude model means no credit', () => {
  const sol = providerModel('openai', 'gpt-6.2-sol')!
  // Sol matches Sonnet but not Opus on the coding benchmark: never credited above Sonnet there.
  expect(categoryCap(sol, 'coding', 'high')).toBe(quality('coding', 'sonnet', 'high'))
  expect(priorQuality(sol, 'coding', 'high')!).toBeLessThanOrEqual(quality('coding', 'sonnet', 'high'))
  // Below every Claude model on GDPval-AA: no writing credit, whatever the general index says.
  expect(categoryCap(sol, 'writing', 'high')).toBeNull()
  expect(priorQuality(sol, 'writing', 'high')).toBeNull()
  // No comparable score: no cap (unknown), the general index alone.
  expect(categoryCap(sol, 'read', 'high')).toBeUndefined()
  expect(priorQuality(sol, 'read', 'high')).not.toBeNull()
  // A cap never raises the credit.
  for (const p of PROVIDER_IDS)
    for (const m of PROVIDER_TABLES[p].models) {
      if (m.claudeTier) continue
      // Steps in apps are measured per effort where a figure exists (APPS_MEASURED), not capped by the general benchmark.
      for (const c of CATEGORIES.filter((c) => c !== 'apps'))
        for (const e of m.efforts) {
          const q = priorQuality(m, c, e)
          const cap = categoryCap(m, c, e)
          if (q !== null && typeof cap === 'number') expect(q).toBeLessThanOrEqual(cap + 1e-9)
        }
    }
})

test('per provider: prices by date and prompt size; each vendor\'s own token use per effort', () => {
  const flash = providerModel('google', 'gemini-3.8-flash')!
  expect(priceAt(flash, Date.parse('2026-12-31T23:00:00Z')).input).toBe(0.75)
  expect(priceAt(flash, Date.parse('2027-01-01T00:00:00Z')).input).toBe(1.5)
  expect(requestUsd(flash, 'high', Date.parse('2027-02-01'))).toBeGreaterThan(requestUsd(flash, 'high', DAY))
  const grok = providerModel('xai', 'grok-4.7')!
  expect(priceAt(grok, DAY, 100_000).input).toBe(2)
  expect(priceAt(grok, DAY, 250_000).input).toBe(4)
  const haiku = providerModel('anthropic', 'claude-haiku-5-5')!
  expect(priceAt(haiku, DAY, 150_000).output).toBe(2.5)
  // A terse model answers in fewer tokens than a verbose one at the same effort: its own numbers.
  const astra = providerModel('openai', 'gpt-6.3-astra')!
  const carbon = providerModel('google', 'gemini-4-carbon')!
  expect(outputTokens(astra, 'high')).toBeLessThan(outputTokens(carbon, 'high'))
  // More effort costs more, for every vendor that publishes it.
  for (const p of PROVIDER_IDS) for (const m of PROVIDER_TABLES[p].models) for (let i = 1; i < m.efforts.length; i++) expect(outputTokens(m, m.efforts[i]!)).toBeGreaterThanOrEqual(outputTokens(m, m.efforts[i - 1]!))
  // An effort with no published token count is carried from the nearest measured one.
  expect(outputTokens(grok, 'medium')).toBeGreaterThan(outputTokens(grok, 'low'))
  expect(outputTokens(grok, 'medium')).toBeLessThan(outputTokens(grok, 'high'))
})

test('per provider: every provider picks from its own table, with a confidence, and only its own learning moves it', () => {
  for (const p of PROVIDER_IDS) {
    const need = quality('read', 'sonnet', 'medium')
    const pick = pickFor({ provider: p, category: 'read', need, at: DAY })!
    expect(providerModel(p, pick.model.id)).not.toBeNull()
    expect(['high', 'medium', 'low', 'none']).toContain(pick.confidence.label)
    // Another provider's results never count for this one.
    const other = PROVIDER_IDS.find((x) => x !== p)!
    const m = PROVIDER_TABLES[other].models[0]!
    const elsewhere = times(40, emptyOutcomes(), (o) => recordProviderOutcome(o, other, m.id, m.efforts[0]!, 'read', 'failure'))
    const again = pickFor({ provider: p, category: 'read', need, at: DAY, local: elsewhere })!
    expect(`${again.model.id} ${again.effort}`).toBe(`${pick.model.id} ${pick.effort}`)
    expect(again.candidates.every((c) => c.evidence.n === 0)).toBe(true)
  }
  // No published score and no results: never picked over a model with a prior...
  const mistral = pickFor({ provider: 'mistral', category: 'coding', need: quality('coding', 'opus', 'medium'), at: DAY })!
  expect(mistral.reaches).toBe(false)
  expect(mistral.confidence.label).toBe('none')
  // ...until its own results show it does the work (promotion needs 15+ with 5% or less going badly).
  const proven = times(30, emptyOutcomes(), (o) => recordProviderOutcome(o, 'mistral', 'mistral-large-4', 'medium', 'coding', 'success', { tool: 'opencode' }))
  const after = pickFor({ provider: 'mistral', category: 'coding', need: quality('coding', 'opus', 'medium'), at: DAY, local: proven, tool: 'opencode' })!
  expect(`${after.model.id} ${after.effort}`).toBe('mistral-large-4 medium')
  expect(after.reaches).toBe(true)
  expect(after.confidence.label).toBe('high')
  // Never promoted on safety-floor work, however many results.
  const sec = times(40, emptyOutcomes(), (o) => recordProviderOutcome(o, 'mistral', 'mistral-large-4', 'medium', 'security', 'success'))
  expect(pickFor({ provider: 'mistral', category: 'security', need: quality('security', 'opus', 'high'), at: DAY, local: sec })!.reaches).toBe(false)
})

// ---------------------------------------------------------------------------------------------
// Per-provider learning with tool and codebase

test('learning: results are kept per tool and per tool and codebase type, on top of the provider total', () => {
  let o = emptyOutcomes()
  o = recordProviderOutcome(o, 'openai', 'gpt-6.2-sol', 'high', 'coding', 'success', { tool: 'codex', codebase: TS })
  o = recordProviderOutcome(o, 'openai', 'gpt-6.2-sol', 'high', 'coding', 'failure', { tool: 'opencode', codebase: 'python/small/no-tests' })
  o = recordProviderOutcome(o, 'openai', 'gpt-6.2-sol', 'high', 'coding', 'success') // no tool: the total only
  const key = cellKey('openai', 'gpt-6.2-sol', 'high')
  const total = o.cells[key]!.coding!
  expect(Math.round((total.success + total.failure) * 100) / 100).toBe(Math.round((0.97 * 0.97 + 0.97 + 1) * 100) / 100)
  expect(o.slices!['codex']![key]!.coding!.success).toBe(1)
  expect(o.slices!['codex|typescript/medium/tests']![key]!.coding!.success).toBe(1)
  expect(o.slices!['opencode|python/small/no-tests']![key]!.coding!.failure).toBe(1)
  expect(Object.keys(o.slices!).sort()).toEqual(['codex', 'codex|typescript/medium/tests', 'opencode', 'opencode|python/small/no-tests'])
  expect(validOutcomes(o)).toBe(true)
  // An older file (no slices) is still valid and gains slices when written again.
  const old = { version: 1, cells: { [key]: { coding: { success: 3, escalation: 0, failure: 0 } } } }
  expect(validOutcomes(old)).toBe(true)
  expect(Object.keys(recordProviderOutcome(old as ProviderOutcomes, 'openai', 'gpt-6.2-sol', 'high', 'coding', 'success', { tool: 'codex' }).slices!)).toEqual(['codex'])
  // Bad slices are refused: an unknown tool, free text in a bucket.
  expect(validOutcomes({ ...o, slices: { vim: {} } })).toBe(false)
  expect(validOutcomes({ ...o, slices: { 'codex|acme/x/y': {} } })).toBe(false)
  // The store stays bounded: no more than MAX_SLICES slices.
  let many = emptyOutcomes()
  for (let i = 0; i < MAX_SLICES + 10; i++) many = recordProviderOutcome(many, 'openai', 'gpt-6.2-sol', 'high', 'coding', 'success', { tool: OUTCOME_TOOLS[i % OUTCOME_TOOLS.length], codebase: { lang: LANGUAGES[i % LANGUAGES.length]!, size: (['small', 'medium', 'large'] as const)[i % 3]!, tests: i % 2 === 0 } })
  expect(Object.keys(many.slices!).length).toBeLessThanOrEqual(MAX_SLICES)
  expect(validOutcomes(many)).toBe(true)
})

test('learning: thin cells fall back step by step: tool and codebase, tool, provider, prior', () => {
  const base = { provider: 'openai' as const, model: 'gpt-6.2-sol', effort: 'high' as const, category: 'coding' as const }
  // Enough in this tool and codebase type: it decides.
  const narrow = times(10, emptyOutcomes(), (o) => recordProviderOutcome(o, 'openai', 'gpt-6.2-sol', 'high', 'coding', 'failure', { tool: 'opencode', codebase: TS }))
  expect(evidenceFor({ ...base, local: narrow, tool: 'opencode', codebase: TS })).toMatchObject({ level: 'tool+codebase', verdict: 'demoted' })
  // Another kind of codebase in the same tool: too thin there, so the tool decides.
  expect(evidenceFor({ ...base, local: narrow, tool: 'opencode', codebase: 'python/small/tests' })).toMatchObject({ level: 'tool', verdict: 'demoted' })
  // Another tool: nothing there, so the provider across tools decides.
  expect(evidenceFor({ ...base, local: narrow, tool: 'codex', codebase: TS })).toMatchObject({ level: 'provider', verdict: 'demoted' })
  // A tool's own cell overrides the provider total when it has enough.
  const mixed = times(30, narrow, (o) => recordProviderOutcome(o, 'openai', 'gpt-6.2-sol', 'high', 'coding', 'success', { tool: 'codex' }))
  expect(evidenceFor({ ...base, local: mixed, tool: 'codex' })).toMatchObject({ level: 'tool', verdict: 'promoted' })
  expect(evidenceFor({ ...base, local: mixed, tool: 'opencode', codebase: TS })).toMatchObject({ level: 'tool+codebase', verdict: 'demoted' })
  // Pooled slices count at their own level.
  const pooled = { opencode: { [cellKey('openai', 'gpt-6.2-sol', 'high')]: { coding: { n: 300, bad: 3, installs: 40 } } } }
  expect(evidenceFor({ ...base, pooledSlices: pooled, tool: 'opencode' })).toMatchObject({ level: 'tool', source: 'pooled', verdict: 'promoted' })
  // Nothing anywhere: the prior decides, and the confidence says so.
  const none = evidenceFor({ ...base, tool: 'opencode', codebase: TS })
  expect(none).toMatchObject({ level: 'provider', n: 0, verdict: 'prior' })
  expect(confidenceOf(80, none).label).toBe('low')
  expect(confidenceOf(null, none).label).toBe('none')
})

test('confidence: results in plain words with a 90% range; more results, narrower range', () => {
  const few = posterior('coding', { success: 9, escalation: 0, failure: 1 }, undefined)
  const many = posterior('coding', { success: 90, escalation: 0, failure: 10 }, undefined)
  expect(many.range[1] - many.range[0]).toBeLessThan(few.range[1] - few.range[0])
  expect(few.range[0]).toBeGreaterThanOrEqual(0)
  expect(few.range[1]).toBeLessThanOrEqual(1)
  expect(confidenceOf(null, few).label).toBe('medium')
  expect(confidenceOf(null, many).label).toBe('high')
  expect(confidenceOf(null, many).text).toContain('90% range')
  expect(MIN_TASKS_UP).toBeLessThan(MIN_TASKS_DOWN)
})

test('receipts: the exact model and the codebase bucket, in Claude Code', () => {
  const o = outcomesFromReceipts([
    { category: 'coding', chosen: 'opus high', outcome: 'good', escalations: 0, model: 'claude-opus-5-5', codebase: 'typescript/medium/tests' },
    { category: 'coding', chosen: 'opus high', outcome: 'good', escalations: 0, model: 'claude-opus-4-1' }, // not in the tables: by tier
    { category: 'review', chosen: 'sonnet medium', outcome: 'bad', escalations: 0 },
  ])
  expect(Object.keys(o.slices!).sort()).toEqual(['claude-code', 'claude-code|typescript/medium/tests'])
  expect(o.slices!['claude-code|typescript/medium/tests']!['anthropic/claude-opus-5-5/high']!.coding!.success).toBe(1)
  expect(o.cells['anthropic/claude-sonnet-5-5/medium']!.review!.failure).toBe(1)
  // Receipts another tool's adapter wrote are already in outcomes.json: not counted again.
  const twice = outcomesFromReceipts([{ category: 'coding', chosen: 'opus high', outcome: 'good', escalations: 0, model: 'claude-opus-5-5', tool: 'opencode' }])
  expect(twice.cells).toEqual({})
  expect(outcomesFromReceipts([{ category: 'coding', chosen: 'opus high', outcome: 'good', escalations: 0, tool: 'claude-code' }]).cells['anthropic/claude-opus-5-5/high']!.coding!.success).toBe(1)
})

// ---------------------------------------------------------------------------------------------
// Community: versioned contribution, thresholds per cell

const sliced = (n = 20) =>
  times(n, emptyOutcomes(), (o) => recordProviderOutcome(o, 'openai', 'gpt-6.2-sol', 'high', 'coding', 'success', { tool: 'opencode', codebase: TS }))

test('contribution format 2: slices are capped, noised, labelled and accepted; older shapes still are', () => {
  const o = sliced()
  const plain = buildContribution(emptyLearned(), META, seeded())
  const c = withSliceCells(withProviderCells(plain, o, seeded(2)), o, seeded(3))
  expect(c.format).toBe(2) // slices only; the evidence and the consent make it 3 (data-format3 tests)
  expect(CONTRIBUTION_FORMAT).toBe(3)
  expect(c.schema).toBe(1) // a service before format 2 still accepts it and keeps the rest
  expect(Object.keys(c.slices!).sort()).toEqual(['opencode', 'opencode|typescript/medium/tests'])
  const cell = c.slices!['opencode']!['openai/gpt-6.2-sol/high']!.coding!
  expect(cell.n).toBeLessThanOrEqual(30)
  expect(validContribution(c)).toBe(true)
  expect(hasCounts(withSliceCells(plain, o, seeded()))).toBe(true)
  expect(canonical(c).slices).toEqual(c.slices)
  expect(canonical(c).format).toBe(2)
  // Nothing to add: unchanged, no format mark (a 0.2-shaped contribution).
  expect(withSliceCells(plain, emptyOutcomes())).toEqual(plain)
  expect(validContribution(plain)).toBe(true)
  // Free text, unknown tools, too many cells or an odd format reject the whole.
  const bad = (x: Partial<Contribution>) => validContribution({ ...c, ...x } as Contribution)
  expect(bad({ slices: { 'opencode|my-repo': {} } })).toBe(false)
  expect(bad({ slices: { opencode: { 'my-repo/x/high': { coding: { n: 1, good: 1, bad: 0 } } } } })).toBe(false)
  expect(bad({ format: 2.5 })).toBe(false)
  const many: NonNullable<Contribution['slices']> = {}
  let k = 0
  for (const p of PROVIDER_IDS) for (const m of PROVIDER_TABLES[p].models) for (const e of m.efforts) for (const cat of ['coding', 'review'] as const) ((many['opencode'] ??= {})[cellKey(p, m.id, e)] ??= {})[cat] = { n: 1, good: 1, bad: 0 }, k++
  expect(k).toBeGreaterThan(SLICE_CELL_LIMIT)
  expect(bad({ slices: many })).toBe(false)
  // A newer plugin's tool or model this service does not know drops that part, not the contribution.
  const newer = { ...c, slices: { ...c.slices, 'future-tool': {}, opencode: { ...c.slices!['opencode'], 'openai/gpt-9/high': { coding: { n: 1, good: 1, bad: 0 } } } } }
  expect(validContribution(newer)).toBe(false)
  expect(validContribution(withoutUnknownModels(newer))).toBe(true)
})

test('contribution: the largest one stays under the body budget older services accept', () => {
  let o = emptyOutcomes()
  for (const p of PROVIDER_IDS)
    for (const m of PROVIDER_TABLES[p].models)
      for (const e of m.efforts)
        for (const cat of ['coding', 'review', 'read', 'writing'] as const) for (const tool of ['opencode', 'codex'] as const) o = recordProviderOutcome(o, p, m.id, e, cat, 'success', { tool, codebase: TS })
  const cats: Contribution['cats'] = {}
  for (const cat of CATEGORIES) cats[cat] = { '-1': { n: 30, good: 30, bad: 30 }, '0': { n: 30, good: 30, bad: 30 }, '1': { n: 30, good: 30, bad: 30 }, '2': { n: 30, good: 30, bad: 30 } }
  const full = withSliceCells(withProviderCells({ ...buildContribution(emptyLearned(), META), cats }, o, () => 0.999), o, () => 0.999)
  const fitted = withinBudget(full)
  expect(JSON.stringify(fitted).length).toBeLessThanOrEqual(BODY_BUDGET)
  expect(validContribution(fitted)).toBe(true)
  expect(Object.keys(fitted.providers!).length).toBeGreaterThan(0) // only slices are dropped
  // Already small: unchanged.
  const small = withSliceCells(buildContribution(emptyLearned(), META), sliced(), seeded())
  expect(withinBudget(small)).toEqual(small)
})

test('pooling: a slice is published only past 30 installs and under a published parent', () => {
  const contrib = (i: number, slices: Contribution['slices']) => ({ ...buildContribution(emptyLearned(), { ...META, install: id(i) }), format: 2, providers: { 'openai/gpt-6.2-sol/high': { coding: { n: 10, good: 9, bad: 1 } } }, slices })
  const cell = { 'openai/gpt-6.2-sol/high': { coding: { n: 10, good: 9, bad: 1 } } }
  // 40 installs: all in OpenCode with TypeScript buckets.
  const all = Array.from({ length: 40 }, (_, i) => contrib(i, { opencode: cell, 'opencode|typescript/medium/tests': cell }))
  const d = aggregate(all, '2026-12-13')
  expect(d.slices!['opencode']!['openai/gpt-6.2-sol/high']!.coding!.installs).toBe(40)
  expect(d.slices!['opencode|typescript/medium/tests']!['openai/gpt-6.2-sol/high']!.coding!.installs).toBe(40)
  expect(validDefaults(d)).toBe(true)
  // The free plugin ships the provider and tool cells; cells cut by codebase type go to Pro only.
  const free = shippedDefaults(d)
  expect(Object.keys(free.slices!)).toEqual(['opencode'])
  expect(free.providers).toEqual(d.providers)
  expect(validDefaults(free)).toBe(true)
  expect(shippedDefaults({ ...d, slices: { 'opencode|typescript/medium/tests': d.slices!['opencode|typescript/medium/tests']! } }).slices).toBeUndefined()
  // The maintainer's weekly email lists the outcome map, even without feature insights.
  expect(insightLines({ ...d, insights: undefined }).join('\n')).toContain('outcome map: 2 cells published by tool and codebase type (opencode, opencode|typescript/medium/tests)')
  // 20 installs: below the threshold, nothing per slice (and no parent either).
  expect(aggregate(all.slice(0, 20), '2026-12-13').slices).toBeUndefined()
  // Older contributions (no slices) still pool into the provider cell.
  const old = Array.from({ length: 35 }, (_, i) => ({ ...contrib(i, undefined), format: undefined, slices: undefined }))
  expect(aggregate(old, '2026-12-13').providers!['openai/gpt-6.2-sol/high']!.coding!.installs).toBe(35)
  expect(validDefaults({ ...d, slices: { 'vim': {} } })).toBe(false)
})

test('pooling: subtracting published cells never isolates fewer than 30 installs', () => {
  // 31 installs in OpenCode, 1 in Codex: publishing OpenCode next to the total would reveal the one in Codex.
  const parent = new Set(Array.from({ length: 32 }, (_, i) => `i${i}`))
  const tools = new Map([['opencode', new Set(Array.from({ length: 31 }, (_, i) => `i${i}`))], ['codex', new Set(['i31'])]])
  expect(publishable(parent, tools, 30)).toEqual([])
  // With 30 or more left out of the published children, it is safe.
  const big = new Set(Array.from({ length: 70 }, (_, i) => `i${i}`))
  const split = new Map([['opencode', new Set(Array.from({ length: 40 }, (_, i) => `i${i}`))], ['codex', new Set(Array.from({ length: 30 }, (_, i) => `i${40 + i}`))]])
  expect(publishable(big, split, 30)).toEqual(['codex', 'opencode'])
  // Exactly covered: nothing left out, safe.
  expect(publishable(new Set(['a', 'b']), new Map([['x', new Set(['a', 'b'])]]), 2)).toEqual(['x'])
  // A withheld child's installs count as left out even when they are in a published one too.
  const p3 = new Set(Array.from({ length: 40 }, (_, i) => `i${i}`))
  const kids = new Map([['opencode', p3], ['codex', new Set(['i0', 'i1'])]])
  expect(publishable(p3, kids, 30)).toEqual([])
  // End to end: 31 OpenCode installs and one Codex install under one parent: neither slice is published.
  const contrib = (i: number, tool: string) => ({ ...buildContribution(emptyLearned(), { ...META, install: id(i) }), format: 2, providers: { 'openai/gpt-6.2-sol/high': { coding: { n: 10, good: 9, bad: 1 } } }, slices: { [tool]: { 'openai/gpt-6.2-sol/high': { coding: { n: 10, good: 9, bad: 1 } } } } })
  const list = [...Array.from({ length: 31 }, (_, i) => contrib(i, 'opencode')), contrib(31, 'codex')]
  const d = aggregate(list, '2026-12-13')
  expect(d.providers!['openai/gpt-6.2-sol/high']!.coding!.installs).toBe(32)
  expect(d.slices).toBeUndefined()
})

// ---------------------------------------------------------------------------------------------
// Day-one verdicts

test('verdicts: new models are noticed once; a first run calls nothing new', () => {
  const all = tableModels()
  expect(all).toContain('openai/gpt-6.2-sol')
  expect(newModels(null)).toEqual([])
  expect(newModels([])).toEqual([])
  expect(newModels(all)).toEqual([])
  const fresh = newModels(all.filter((k) => k !== 'google/gemini-4-neon'))
  expect(fresh.map((x) => `${x.provider}/${x.model.id}`)).toEqual(['google/gemini-4-neon'])
})

test('verdicts: nothing claimed without results; switch, keep and safety floors on results', () => {
  const at = DAY
  // What runs each kind of work now: the most-used model and effort per kind.
  let o = emptyOutcomes()
  for (const cat of ['coding', 'review', 'security', 'writing'] as const) o = times(20, o, (x) => recordProviderOutcome(x, 'openai', 'gpt-6.3-astra', 'high', cat, 'success'))
  o = times(2, o, (x) => recordProviderOutcome(x, 'openai', 'gpt-6.3-astra', 'high', 'coding', 'failure'))
  const current = currentPicks(o, 'openai', 'gpt-6.2-sol')
  expect(current.coding).toEqual({ model: 'gpt-6.3-astra', effort: 'high' })
  // Day one: no results on Sol. No verdict, published scores shown apart.
  const day1 = modelVerdict({ model: 'gpt-6.2-sol', current, local: o, at })!
  expect(day1.switchKinds).toEqual([])
  expect(day1.kinds.every((k) => k.action === 'no-data')).toBe(true)
  expect(day1.summary).toContain('No verdict yet')
  expect(day1.kinds.find((k) => k.category === 'coding')!.why).toContain('not your results')
  // Results come in: Sol does coding as well for less; fails at review; security is a floor.
  let later = times(20, o, (x) => recordProviderOutcome(x, 'openai', 'gpt-6.2-sol', 'high', 'coding', 'success'))
  later = times(10, later, (x) => recordProviderOutcome(x, 'openai', 'gpt-6.2-sol', 'high', 'review', 'failure'))
  later = times(30, later, (x) => recordProviderOutcome(x, 'openai', 'gpt-6.2-sol', 'high', 'security', 'success'))
  const v = modelVerdict({ model: 'gpt-6.2-sol', current, local: later, at })!
  const by = (c: string) => v.kinds.find((k) => k.category === c)!
  expect(by('coding').action).toBe('switch')
  expect(by('coding').confidence).toBe('high')
  expect(by('review').action).toBe('keep')
  expect(by('security').action).toBe('keep')
  expect(by('security').why).toContain('safety floor')
  expect(by('writing').action).toBe('no-data')
  expect(v.switchKinds).toEqual(['coding'])
  expect(v.summary).toContain('Switch coding')
  const text = verdictText(v)
  expect(text).toContain('GPT-6.2 Sol (OpenAI)')
  expect(text).toContain('- coding: switch')
  // A costlier model must be clearly better to be switched to.
  const cur2 = currentPicks(later, 'openai', 'gpt-6.3-astra')
  const up = modelVerdict({ model: 'gpt-6.3-astra', current: cur2, local: later, at })!
  expect(up.switchKinds).not.toContain('coding')
  expect(modelVerdict({ model: 'gpt-9', current, at })).toBeNull()
  // Nothing to compare: says so.
  expect(modelVerdict({ model: 'gpt-6.2-sol', current: {}, at })!.summary).toContain('No kinds of work')
  // Candidates expose the same confidence the verdict uses.
  expect(candidates({ provider: 'openai', category: 'coding', need: 0, at }).every((c) => !!c.confidence.text)).toBe(true)
})
