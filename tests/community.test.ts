import { expect, test } from 'claude-code/testing'
import { aggregate, buildContribution, canonical, CELL_CAP, type Contribution, isoWeek, laplace, startShift, validContribution } from '../core/community'
import { emptyLearned, type Learned, recordOutcome } from '../core/learn'

const META = { install: '11111111-2222-4333-8444-555555555555', week: '2026-W50', version: '0.1.0', data: '2026-12-11' }
const seeded = (seed = 1) => () => ((seed = (seed * 16807) % 2147483647) / 2147483647)

function learnedWith(category: 'coding' | 'security', good: number, bad: number): Learned {
  let l = emptyLearned()
  let t = 0
  for (let i = 0; i < good; i++) l = recordOutcome(l, 'secret-repo', category, 0, 'good', 0.1, false, (t += 1000))
  for (let i = 0; i < bad; i++) l = recordOutcome(l, 'secret-repo', category, 0, 'bad', 0.1, false, (t += 1000))
  return l
}

test('ISO weeks, including year boundaries', () => {
  expect(isoWeek(Date.parse('2026-12-11T12:00:00Z'))).toBe('2026-W50')
  expect(isoWeek(Date.parse('2027-01-01T12:00:00Z'))).toBe('2026-W53')
  expect(isoWeek(Date.parse('2025-12-29T12:00:00Z'))).toBe('2026-W01')
})

test('contributions: numbers only, capped, noised, never the repository name', () => {
  const c = buildContribution(learnedWith('coding', 50, 5), META, seeded())
  const json = JSON.stringify(c)
  expect(json).not.toContain('secret-repo')
  expect(Object.keys(c)).toEqual(['schema', 'install', 'week', 'version', 'data', 'cats'])
  const cell = c.cats.coding!['0']!
  expect(cell.n).toBeLessThanOrEqual(CELL_CAP)
  expect(validContribution(c)).toBe(true)
})

test('noise is centred on zero', () => {
  const r = seeded(7)
  let sum = 0
  for (let i = 0; i < 4000; i++) sum += laplace(2, r)
  expect(Math.abs(sum / 4000)).toBeLessThan(0.2)
})

test('the server rejects anything unexpected', () => {
  const ok = buildContribution(learnedWith('coding', 10, 1), META, seeded())
  expect(validContribution({ ...ok, install: 'me@example.com' })).toBe(false)
  expect(validContribution({ ...ok, cats: { coding: { '0': { n: 1e9, good: 0, bad: 0 } } } })).toBe(false)
  expect(validContribution({ ...ok, cats: { 'my-client': {} } })).toBe(false)
  expect(validContribution({ ...ok, schema: 2 })).toBe(false)
  expect(validContribution(null)).toBe(false)
})

const contrib = (i: number, cat: 'coding' | 'security', n: number, bad: number, shift = '0'): Contribution => ({
  schema: 1,
  install: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
  week: '2026-W50',
  version: '0.1.0',
  data: '2026-12-11',
  cats: { [cat]: { [shift]: { n, good: n - bad, bad } } },
})

test('aggregation: enough evidence moves defaults; too little does not', () => {
  const many = Array.from({ length: 40 }, (_, i) => contrib(i, 'coding', 10, 4))
  expect(aggregate(many, '2026-12-11').cats.coding).toMatchObject({ shift: 1, installs: 40 })
  expect(aggregate(many.slice(0, 10), '2026-12-11').cats.coding).toBeUndefined()
  const easy = Array.from({ length: 40 }, (_, i) => contrib(i, 'coding', 10, 0))
  expect(aggregate(easy, '2026-12-11').cats.coding!.shift).toBe(-1)
})

test('aggregation: never a cheaper start for safety-floor categories', () => {
  const easy = Array.from({ length: 40 }, (_, i) => contrib(i, 'security', 10, 0))
  expect(aggregate(easy, '2026-12-11').cats.security!.shift).toBe(0)
})

test('aggregation: a few poisoners cannot move a healthy default', () => {
  const honest = Array.from({ length: 36 }, (_, i) => contrib(i, 'coding', 10, 1))
  const poison = Array.from({ length: 4 }, (_, i) => contrib(100 + i, 'coding', CELL_CAP, CELL_CAP))
  expect(aggregate([...honest, ...poison], '2026-12-11').cats.coding!.shift).toBe(0)
  // One install sending many weeks counts once.
  const spam = Array.from({ length: 50 }, (_, i) => ({ ...contrib(999, 'coding', CELL_CAP, CELL_CAP), week: `2026-W${String(i + 1).padStart(2, '0')}` }))
  expect(aggregate([...honest, ...spam], '2026-12-11').cats.coding!.shift).toBe(0)
})

test('aggregation: rows that claim more bad than tasks cannot outweigh honest ones', () => {
  const honest = Array.from({ length: 100 }, (_, i) => contrib(i, 'coding', 10, 1))
  const lever = Array.from({ length: 20 }, (_, i) => ({ ...contrib(200 + i, 'coding', 0.1, 0), cats: { coding: { '0': { n: 0.1, good: 0, bad: CELL_CAP } } } }))
  expect(lever.every(validContribution)).toBe(true) // honest noise can push bad past n: not rejected
  expect(aggregate([...honest, ...lever], '2026-12-11').cats.coding!.shift).toBe(0)
  const key = 'openai/gpt-6.2-sol/high'
  const withProvider = (c: Contribution, cell: { n: number; good: number; bad: number }): Contribution => ({ ...c, providers: { [key]: { coding: cell } } })
  const pooled = aggregate([...honest.map((c) => withProvider(c, { n: 10, good: 9, bad: 1 })), ...lever.map((c) => withProvider(c, { n: 0.1, good: 0, bad: CELL_CAP }))], '2026-12-11').providers![key]!.coding!
  expect(pooled.bad / pooled.n).toBeLessThan(0.11)
})

test('start shift: local learning wins once it has evidence; floors hold', () => {
  const d = { schema: 1 as const, generated: '', installs: 50, cats: { coding: { shift: 1, tasks: 500, installs: 50 }, security: { shift: -1, tasks: 500, installs: 50 } } }
  expect(startShift(null, 0, d, 'coding')).toBe(1)
  expect(startShift(0, 20, d, 'coding')).toBe(0)
  expect(startShift(null, 0, d, 'security')).toBe(0)
  expect(startShift(null, 0, null, 'coding')).toBe(0)
})

test('the server keeps only known fields and well-formed versions', () => {
  const ok = buildContribution(learnedWith('coding', 10, 1), META, seeded())
  const extra = { ...ok, email: 'x@y.z', cats: { coding: { ...ok.cats.coding, '0': { ...ok.cats.coding!['0']!, note: 'hi' } } } } as never
  const kept = JSON.stringify(canonical(extra))
  expect(kept).not.toContain('email')
  expect(kept).not.toContain('note')
  expect(validContribution({ ...ok, version: '<script>' })).toBe(false)
})
