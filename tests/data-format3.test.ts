// Contribution format 3 (research data): size bands, quality evidence, consent version, history
// source, and the 7-day undo check's pure parts. The server side is in community-worker.test.ts.

import { expect, test } from 'claude-code/testing'
import { aggregate, BODY_BUDGET, buildContribution, canonical, CELL_CAP, CONSENT_TEXT, CONSENT_VERSION, CONTRIBUTION_FORMAT, type Contribution, hasCounts, MINUTE_BANDS, minuteBand, previewText, taskTokens, tallyEstimates, tallyReceipts, TOKEN_BANDS, tokenBand, validContribution, validDefaults, withEvidence, withinBudget, withProviderCells, withSliceCells } from '../core/community'
import { emptyLearned } from '../core/learn'
import { commitHashOf, dropStaleHashes, dueForSettling, SETTLE_BATCH, settleReceipt } from '../core/settle'
import { applied, defaultEnv, initialState, onClear, onCommand, onHelperUsage, onMainResponse, onPrompt, type Receipt } from '../core/session'
import { emptyOutcomes, outcomesFromReceipts, receiptTarget, sliceKeysFor } from '../core/providers'

const META = { install: '11111111-2222-4333-8444-555555555555', week: '2026-W50', version: '0.3.1', data: '2026-12-11' }
const NOW = Date.parse('2026-12-13T12:00:00Z')
const DAY = 86400_000
const zero = () => 0.5 // Laplace noise of exactly 0
const USAGE = { input: 4000, output: 2000, cacheRead: 30_000, cacheWrite: 0, usd: 0.3, requests: 40 }

function receipt(i: number, extra: Partial<Receipt> = {}): Receipt {
  return { id: i, repo: 'r', category: 'coding', reasons: [], chosen: 'opus high', rival: null, usage: USAGE, escalations: 0, outcome: 'good', quotaUsed: null, startedAt: NOW - 20 * 60_000, endedAt: NOW - 60_000, baselineUsd: 0.3, baseline: 'opus high', size: 'medium', files: 2, planSteps: null, predictedUsd: null, short: false, model: 'claude-opus-5-5', shift: 0, codebase: 'typescript/small/tests', ...extra } as Receipt
}

test('size bands: tokens and minutes fall in fixed bands at the edges', () => {
  expect([0, 9_999, 10_000, 49_999, 50_000, 199_999, 200_000, 999_999, 1_000_000].map(tokenBand)).toEqual(['t0', 't0', 't1', 't1', 't2', 't2', 't3', 't3', 't4'])
  expect([0, 1.9, 2, 9.9, 10, 29.9, 30, 89.9, 90, 500].map(minuteBand)).toEqual(['m0', 'm0', 'm1', 'm1', 'm2', 'm2', 'm3', 'm3', 'm4', 'm4'])
  expect(TOKEN_BANDS).toHaveLength(5)
  expect(MINUTE_BANDS).toHaveLength(5)
  // input + output + cache, and the helper agents' tokens on top.
  expect(taskTokens({ usage: USAGE })).toBe(36_000)
  expect(taskTokens({ usage: USAGE, helperTokens: 5000 })).toBe(41_000)
})

test('a receipt counts where the outcome counts do: one rule', () => {
  expect(receiptTarget(receipt(1))).toEqual({ model: 'claude-opus-5-5', effort: 'high', kind: 'success' })
  expect(receiptTarget(receipt(1, { outcome: 'unknown' }))).toBeNull()
  expect(receiptTarget(receipt(1, { short: true }))).toBeNull()
  expect(receiptTarget(receipt(1, { provider: 'openai' }))).toBeNull()
  expect(receiptTarget(receipt(1, { outcome: 'bad' }))!.kind).toBe('failure')
  expect(sliceKeysFor({ tool: 'claude-code', codebase: 'typescript/small/tests' })).toEqual(['claude-code', 'claude-code|typescript/small/tests'])
  expect(sliceKeysFor({ tool: 'no-such-tool' })).toEqual(['other'])
  expect(sliceKeysFor({})).toEqual([])
  const o = outcomesFromReceipts([receipt(1), receipt(2, { outcome: 'unknown' })], emptyOutcomes())
  expect(o.cells['anthropic/claude-opus-5-5/high']!.coding!.success).toBe(1)
})

test('DATA-1/2: the tallies count bands, checks, commits, explore and undone commits, from this week only', () => {
  const rs = [
    receipt(1, { checksAtEnd: 'pass', committed: true, usage: { ...USAGE, input: 100, output: 100, cacheRead: 0 } }), // t0, 19.0 min -> m2
    receipt(2, { checksAtEnd: 'fail', explored: true, helperTokens: 300_000, startedAt: NOW - 100 * 60_000 }), // t3, m4
    receipt(3, { endedAt: NOW - 9 * DAY, startedAt: NOW - 9 * DAY - 60_000 }), // too old for the week
    receipt(4, { endedAt: NOW - 12 * DAY, startedAt: NOW - 12 * DAY - 60_000, undone: true, settledAt: NOW - DAY }), // settled this week: only `undo`
    receipt(5, { endedAt: NOW - 12 * DAY, startedAt: NOW - 12 * DAY - 60_000, undone: false, settledAt: NOW - DAY }), // settled, kept: nothing
  ]
  const t = tallyReceipts(rs, NOW)
  const cell = t.providers['anthropic/claude-opus-5-5/high']!.coding!
  expect(cell.tasks).toBe(2)
  expect(cell.tok).toEqual({ t0: 1, t3: 1 })
  expect(cell.min).toEqual({ m2: 1, m4: 1 })
  expect(cell.pass).toBe(1)
  expect(cell.fail).toBe(1)
  expect(cell.com).toBe(1)
  expect(cell.exp).toBe(1)
  expect(cell.undo).toBe(1)
  // The same tasks in the tool and tool-and-codebase slices, and by the level they ran at.
  expect(t.slices['claude-code']!['anthropic/claude-opus-5-5/high']!.coding!.tasks).toBe(2)
  expect(t.slices['claude-code|typescript/small/tests']!['anthropic/claude-opus-5-5/high']!.coding!.tasks).toBe(2)
  expect(t.cats.coding!['0']!.tasks).toBe(2)
  // No clock, an unknown outcome, or an unknown category adds nothing.
  expect(tallyReceipts([receipt(6, { outcome: 'unknown' }), receipt(7, { endedAt: NOW + 5 * DAY })], NOW).providers).toEqual({})
})

test('DATA-1/2: evidence goes only onto existing cells, capped at CELL_CAP and noised, never negative', () => {
  const rs = Array.from({ length: 80 }, (_, i) => receipt(i, { checksAtEnd: 'pass', committed: true }))
  const o = outcomesFromReceipts(rs)
  const base = withSliceCells(withProviderCells(buildContribution(emptyLearned(), META, zero), o, zero), o, zero)
  const c = withEvidence(base, tallyReceipts(rs, NOW), 2, zero)
  expect(c.format).toBe(CONTRIBUTION_FORMAT)
  expect(c.consent).toBe(2)
  const cell = c.providers!['anthropic/claude-opus-5-5/high']!.coding!
  // 80 tasks are scaled to the cap of 30, as n is.
  expect(cell.n).toBe(CELL_CAP)
  expect(cell.tok).toEqual({ t1: CELL_CAP })
  expect(cell.chk).toEqual({ pass: CELL_CAP, fail: 0 })
  expect(cell.com).toBe(CELL_CAP)
  expect(cell.undo).toBeUndefined()
  expect(cell.exp).toBeUndefined()
  expect(c.slices!['claude-code']!['anthropic/claude-opus-5-5/high']!.coding!.tok).toEqual({ t1: CELL_CAP })
  expect(validContribution(c)).toBe(true)
  // With real noise: still valid, still within the cap, never below zero.
  for (let seed = 1; seed < 40; seed++) {
    let x = seed
    const r = () => ((x = (x * 16807) % 2147483647) / 2147483647)
    const n = withEvidence(base, tallyReceipts(rs, NOW), 2, r)
    expect(validContribution(n)).toBe(true)
  }
  // No cell, no evidence: an install with no providers cell gets none made up.
  const bare = withEvidence(buildContribution(emptyLearned(), META, zero), tallyReceipts(rs, NOW), 2, zero)
  expect(bare.providers).toBeUndefined()
  expect(hasCounts(bare)).toBe(false)
})

test('wk: the weekly counts are the tasks of the same 7 days as the evidence, apart from the cumulative n, good and bad', () => {
  const rs = [
    receipt(1), // good
    receipt(2, { outcome: 'bad' }), // bad (failure)
    receipt(3, { escalations: 1 }), // good outcome, escalated: bad in provider cells
    receipt(4, { endedAt: NOW - 9 * DAY, startedAt: NOW - 9 * DAY - 60_000 }), // older than the week: in the cumulative counts only
    receipt(5, { endedAt: NOW - 12 * DAY, startedAt: NOW - 12 * DAY - 60_000, undone: true, settledAt: NOW - DAY }), // settled this week: undo only, no weekly task
    receipt(6, { short: true }), // a short turn that went well: nowhere
    receipt(7, { outcome: 'unknown' }), // nowhere
  ]
  const t = tallyReceipts(rs, NOW)
  const p = t.providers['anthropic/claude-opus-5-5/high']!.coding!
  expect([p.tasks, p.good, p.bad]).toEqual([3, 1, 2])
  const k = t.cats.coding!['0']!
  expect([k.tasks, k.good, k.bad]).toEqual([3, 2, 1]) // start-level cells follow the outcome: two good (the escalated one too), one bad
  const o = outcomesFromReceipts(rs)
  const base = withSliceCells(withProviderCells(buildContribution(emptyLearned(), META, zero), o, zero), o, zero)
  const c = withEvidence(base, t, 2, zero)
  const cell = c.providers!['anthropic/claude-opus-5-5/high']!.coding!
  // The cumulative counts cover 4 tasks (the older one too); wk only the 3 of this week.
  expect(cell.n).toBeGreaterThan(3.5) // decayed, but covers the older task too
  expect(cell.wk).toEqual({ n: 3, good: 1, bad: 2 })
  expect(c.slices!['claude-code|typescript/small/tests']!['anthropic/claude-opus-5-5/high']!.coding!.wk).toEqual({ n: 3, good: 1, bad: 2 })
  expect(Object.keys(cell.wk!).sort()).toEqual(['bad', 'good', 'n'])
  expect(validContribution(c)).toBe(true)
  // A cell with only a settled undo has no weekly tasks, so no wk.
  const onlyUndo = withEvidence(withProviderCells(buildContribution(emptyLearned(), META, zero), outcomesFromReceipts([rs[4]!]), zero), tallyReceipts([rs[4]!], NOW), 2, zero)
  expect(onlyUndo.providers!['anthropic/claude-opus-5-5/high']!.coding!.wk).toBeUndefined()
  expect(onlyUndo.providers!['anthropic/claude-opus-5-5/high']!.coding!.undo).toBe(1)
  // Capped at CELL_CAP like the rest: 80 tasks scale to 30, good and bad in proportion.
  const many = Array.from({ length: 80 }, (_, i) => receipt(i, i % 4 === 0 ? { outcome: 'bad' } : {}))
  const big = withEvidence(withProviderCells(buildContribution(emptyLearned(), META, zero), outcomesFromReceipts(many), zero), tallyReceipts(many, NOW), 2, zero)
  expect(big.providers!['anthropic/claude-opus-5-5/high']!.coding!.wk).toEqual({ n: 30, good: 22.5, bad: 7.5 })
  // Noised: still valid, within the cap, never negative.
  for (let seed = 1; seed < 40; seed++) {
    let x = seed
    const r = () => ((x = (x * 16807) % 2147483647) / 2147483647)
    const n = withEvidence(base, t, 2, r)
    expect(validContribution(n)).toBe(true)
  }
})

test('DATA-1: the body stays under BODY_BUDGET: slices go first, then the evidence of the smallest provider cells', () => {
  const o = emptyOutcomes()
  // Many models, all with evidence.
  const rs: Receipt[] = []
  const models = ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5']
  for (const m of models) for (const e of ['low', 'medium', 'high', 'xhigh', 'max']) for (const cat of ['coding', 'debugging', 'review', 'read', 'architecture', 'security', 'small-edit']) rs.push(receipt(rs.length, { model: m, chosen: `${m.includes('opus') ? 'opus' : m.includes('sonnet') ? 'sonnet' : 'haiku'} ${e}`, category: cat as never, checksAtEnd: 'pass', committed: true, explored: true }))
  const outcomes = outcomesFromReceipts(rs, o)
  const tallies = tallyReceipts(rs, NOW)
  const full = withEvidence(withSliceCells(withProviderCells(buildContribution(emptyLearned(), META, () => 0.999), outcomes, () => 0.999), outcomes, () => 0.999), tallies, 2, () => 0.999)
  const fitted = withinBudget(full)
  expect(JSON.stringify(fitted).length).toBeLessThanOrEqual(BODY_BUDGET)
  expect(validContribution(fitted)).toBe(true)
  expect(fitted.consent).toBe(2) // the consent and format stay
  expect(fitted.format).toBe(3)
  // Whatever evidence is dropped to fit, the weekly counts stay with their cells (even when evidence is dropped, below).
  expect(Object.values(fitted.providers!).flatMap((byCat) => Object.values(byCat)).every((x) => x!.wk !== undefined)).toBe(true)
  // Small contribution: unchanged.
  const small = withEvidence(buildContribution(emptyLearned(), META, zero), tallies, 2, zero)
  expect(withinBudget(small)).toEqual(small)
})

test('DATA-4/validation: every new field is checked strictly', () => {
  const o = outcomesFromReceipts([receipt(1, { checksAtEnd: 'pass', committed: true })])
  const good = withEvidence(withProviderCells(buildContribution(emptyLearned(), META, zero), o, zero), tallyReceipts([receipt(1, { checksAtEnd: 'pass', committed: true })], NOW), 2, zero)
  expect(validContribution(good)).toBe(true)
  const key = 'anthropic/claude-opus-5-5/high'
  const withCell = (extra: Record<string, unknown>, top: Record<string, unknown> = {}) => ({ ...good, ...top, providers: { [key]: { coding: { n: 5, good: 4, bad: 1, ...extra } } } })
  expect(validContribution(withCell({ tok: { t0: 1 }, min: { m1: 2 }, chk: { pass: 1, fail: 0 }, com: 1, undo: 0, exp: 0 }))).toBe(true)
  for (const bad of [
    { tok: { t9: 1 } }, // unknown band
    { tok: { m0: 1 } }, // a minute band in the token field
    { min: { t0: 1 } },
    { tok: { t0: -1 } },
    { tok: { t0: Number.NaN } },
    { tok: { t0: CELL_CAP + 1 } },
    { tok: [1, 2] },
    { min: 'm0' },
    { chk: { pass: 1 } },
    { chk: { pass: 1, fail: 1, other: 1 } },
    { chk: { pass: -1, fail: 0 } },
    { chk: { pass: '1', fail: 0 } },
    { com: -1 },
    { undo: CELL_CAP + 1 },
    { exp: Number.POSITIVE_INFINITY },
    { exp: '3' },
  ]) expect(validContribution(withCell(bad))).toBe(false)
  // Consent: required in format 3, an integer from 1.
  const { consent: _c, ...noConsent } = good
  expect(validContribution(noConsent)).toBe(false)
  expect(validContribution({ ...good, consent: 0 })).toBe(false)
  expect(validContribution({ ...good, consent: 1.5 })).toBe(false)
  expect(validContribution({ ...good, consent: '2' })).toBe(false)
  expect(validContribution({ ...good, consent: 100 })).toBe(false)
  // Evidence needs format 3; formats 1 and 2 stay as they were.
  expect(validContribution({ ...withCell({ tok: { t0: 1 } }), format: 2 })).toBe(false)
  const { format: _f, consent: _k, ...old } = withCell({})
  expect(validContribution(old)).toBe(true)
  expect(validContribution({ ...old, format: 2 })).toBe(true)
  // Source: live, history (format 3 only), nothing else.
  expect(validContribution({ ...good, source: 'live' })).toBe(true)
  expect(validContribution({ ...good, source: 'history' })).toBe(true)
  expect(validContribution({ ...good, source: 'imported' })).toBe(false)
  expect(validContribution({ ...old, format: 2, source: 'history' })).toBe(false)
  // Evidence in category cells too.
  expect(validContribution({ ...good, cats: { coding: { '0': { n: 5, good: 5, bad: 0, tok: { t5: 1 } } } } })).toBe(false)
})

test('canonical keeps the known evidence fields in a fixed order and nothing else', () => {
  const key = 'anthropic/claude-opus-5-5/high'
  const c = { ...buildContribution(emptyLearned(), META, zero), format: 3, consent: 2, source: 'history' as const, providers: { [key]: { coding: { n: 5, good: 4, bad: 1, exp: 1, undo: 1, com: 2, chk: { fail: 1, pass: 3 }, min: { m2: 1, m0: 2 }, tok: { t2: 1, t0: 2, zzz: 9 }, note: 'x' } } } } as unknown as Contribution
  const out = canonical(c)
  expect(out.consent).toBe(2)
  expect(out.source).toBe('history')
  const cell = out.providers![key]!.coding!
  expect(Object.keys(cell)).toEqual(['n', 'good', 'bad', 'tok', 'min', 'chk', 'com', 'undo', 'exp'])
  expect(cell.tok).toEqual({ t0: 2, t2: 1 })
  expect(Object.keys(cell.min!)).toEqual(['m0', 'm2'])
  expect(Object.keys(cell.chk!)).toEqual(['pass', 'fail'])
  // Live is the default and is not written; formats below 3 carry no consent.
  expect(canonical({ ...c, source: 'live' }).source).toBeUndefined()
  expect(canonical({ ...c, format: 2 }).consent).toBeUndefined()
})

test('DATA-1: pooled band medians appear only where 30+ installs sent bands; history never moves live defaults', () => {
  const key = 'anthropic/claude-opus-5-5/high'
  const make = (i: number, tok: boolean, source?: 'history'): Contribution => ({
    ...buildContribution(emptyLearned(), { ...META, install: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}` }),
    format: 3,
    consent: 2,
    ...(source ? { source } : {}),
    providers: { [key]: { coding: { n: 10, good: 9, bad: 1, ...(tok ? { tok: { t1: 6, t2: 3, t3: 1 }, min: { m1: 8, m2: 2 } } : {}) } } },
  })
  const many = Array.from({ length: 30 }, (_, i) => make(i, true))
  const d = aggregate(many, '2026-12-13')
  expect(d.providers![key]!.coding!.tok).toEqual({ p25: 't1', median: 't1', p75: 't2', installs: 30 })
  expect(d.providers![key]!.coding!.min).toEqual({ p25: 'm1', median: 'm1', p75: 'm1', installs: 30 })
  expect(validDefaults(d)).toBe(true)
  // 29 installs with bands, 1 without: the cell is published, the bands are not.
  const few = aggregate([...many.slice(0, 29), make(99, false)], '2026-12-13')
  expect(few.providers![key]!.coding!.installs).toBe(30)
  expect(few.providers![key]!.coding!.tok).toBeUndefined()
  // History contributions are left out of the live pool entirely.
  const hist = aggregate([...many.slice(0, 29), make(50, true, 'history')], '2026-12-13')
  expect(hist.providers).toBeUndefined()
  expect(hist.installs).toBe(29)
  // A malformed spread is not a valid default.
  const broken = JSON.parse(JSON.stringify(d))
  broken.providers[key].coding.tok.median = 'x9'
  expect(validDefaults(broken)).toBe(false)
})

test('DATA-4: the consent text and its version', () => {
  expect(CONSENT_VERSION).toBe(2)
  expect(CONSENT_TEXT.startsWith('Share anonymous weekly counts?')).toBe(true)
  expect(CONSENT_TEXT).toContain('at least 30 installs')
  expect(CONSENT_TEXT).toContain('deleted after 26 weeks')
  expect(CONSENT_TEXT).toContain('/mancer share preview')
  expect(previewText(buildContribution(emptyLearned(), META, zero))).toContain('tok and min')
})

test('DATA-2: the commit hash git prints is read, and nothing else of the line', () => {
  expect(commitHashOf('[main abc1234] Fix the login bug\n 1 file changed')).toBe('abc1234')
  expect(commitHashOf('[main (root-commit) 0a1b2c3d] first')).toBe('0a1b2c3d')
  expect(commitHashOf('[feature/x 1234567890abcdef1234567890abcdef12345678] msg')).toBe('1234567890abcdef1234567890abcdef12345678')
  expect(commitHashOf('nothing to commit, working tree clean')).toBeNull()
  expect(commitHashOf('[main xyz] not a hash')).toBeNull()
})

test('DATA-2: due receipts are the unsettled ones 7 to 14 days old in this repository, at most a batch', () => {
  const r = (i: number, ageDays: number, extra: Partial<Receipt> = {}) => receipt(i, { endedAt: NOW - ageDays * DAY, commits: ['abc1234'], ...extra })
  const list = [r(0, 3), r(1, 8), r(2, 15), r(3, 10, { repo: 'other' }), r(4, 10, { settledAt: NOW }), r(5, 10, { commits: [] }), r(6, 13)]
  expect(dueForSettling(list, 'r', NOW)).toEqual([1, 6])
  const many = Array.from({ length: SETTLE_BATCH + 10 }, (_, i) => r(i, 9))
  expect(dueForSettling(many, 'r', NOW)).toHaveLength(SETTLE_BATCH)
})

test('DATA-2: a receipt settles undone on any undone commit, kept only when all are kept, else not at all; hashes go', () => {
  const base = receipt(1, { commits: ['aaaaaaa', 'bbbbbbb'], committed: true })
  const undone = settleReceipt(base, ['kept', 'undone'], NOW)
  expect(undone.undone).toBe(true)
  expect(undone.settledAt).toBe(NOW)
  expect(undone.commits).toBeUndefined()
  const kept = settleReceipt(base, ['kept', 'kept'], NOW)
  expect(kept.undone).toBe(false)
  expect(kept.commits).toBeUndefined()
  // No answer from git (or part of one): unchanged, hashes kept, looked at again.
  expect(settleReceipt(base, ['kept', 'unknown'], NOW)).toBe(base)
  expect(settleReceipt(base, ['unknown', 'unknown'], NOW)).toBe(base)
  expect(settleReceipt(base, [], NOW)).toBe(base)
  // Too old to judge: the hashes are dropped without a verdict.
  const old = receipt(2, { endedAt: NOW - 20 * DAY, commits: ['ccccccc'] })
  const fresh = receipt(3, { endedAt: NOW - 3 * DAY, commits: ['ddddddd'] })
  const out = dropStaleHashes([old, fresh], NOW)
  expect(out[0]!.commits).toBeUndefined()
  expect(out[0]!.settledAt).toBeUndefined()
  expect(out[1]).toBe(fresh)
})

test('DATA-2: a task keeps the hashes of its commits (an amend replaces the last), the checks and the helpers\' tokens on its receipt', () => {
  const env = { ...defaultEnv(NOW - 600_000), repo: 'demo' }
  let s = onPrompt(initialState('on'), 'implement the discount rules in the cart service', env).state
  s = onMainResponse(s, 'opus', { input_tokens: 1000, output_tokens: 500, cache_read_input_tokens: 9000 }, env, 'opus')
  s = onHelperUsage(s, 'sonnet', { input_tokens: 100, output_tokens: 200, cache_read_input_tokens: 700 })
  s = onCommand(s, 'npm test', false, 'ok', env).state
  s = onCommand(s, 'git commit -m "x"', false, '[main aaaaaaa] x\n 1 file changed', env).state
  s = onCommand(s, 'git commit --amend --no-edit', false, '[main bbbbbbb] x\n 1 file changed', env).state
  s = onCommand(s, 'git commit -m "y"', false, '[main ccccccc] y', env).state
  s = onCommand(s, 'git commit -m "failed"', true, '[main ddddddd] hooks failed', env).state
  expect(s.task!.commits).toEqual(['bbbbbbb', 'ccccccc'])
  const out = onClear(s, { ...env, now: NOW })
  const r = out.finished!.receipt
  expect(r.commits).toEqual(['bbbbbbb', 'ccccccc'])
  expect(r.committed).toBe(true)
  expect(r.checksAtEnd).toBe('pass')
  expect(r.helperTokens).toBe(1000)
  expect(typeof r.shift).toBe('number')
  expect(taskTokens(r)).toBe(1000 + 500 + 9000 + 1000)
  expect(applied).toBeDefined()
})

test('wk: dropping evidence to fit the budget keeps the weekly counts of that cell', () => {
  const cell = { n: 5.5, good: 4.5, bad: 1.5, tok: { t0: 1.5, t1: 3.5, t2: 2.5, t3: 1.5, t4: 0.5 }, min: { m0: 1.5, m1: 3.5, m2: 2.5, m3: 1.5, m4: 0.5 }, chk: { pass: 2.5, fail: 0.5 }, com: 2.5, undo: 0.5, exp: 0.5, wk: { n: 3.5, good: 2.5, bad: 1.5 } }
  const providers: Record<string, Record<string, typeof cell>> = {}
  // Enough cells to be over the budget with their evidence, under it without.
  const keys = ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5'].flatMap((m) => ['low', 'medium', 'high', 'xhigh', 'max'].map((e) => `anthropic/${m}/${e}`))
  for (const k of keys) providers[k] = Object.fromEntries(['coding', 'debugging', 'review', 'read', 'architecture', 'security', 'small-edit', 'writing', 'docs', 'research'].map((c) => [c, cell]))
  const c = { ...buildContribution(emptyLearned(), META, zero), format: 3, consent: 2, providers } as Contribution
  const fitted = withinBudget(c)
  const cells = Object.values(fitted.providers!).flatMap((b) => Object.values(b))
  expect(cells.every((x) => x!.wk !== undefined)).toBe(true)
  expect(JSON.stringify(c).length).toBeGreaterThan(BODY_BUDGET)
  expect(cells.some((x) => x!.tok === undefined)).toBe(true)
})

test('a watched task (observe mode) is evidence for nothing: not the pick, its start level or the estimates', () => {
  const ran = receipt(1, { shift: 0 } as Partial<Receipt>)
  const watched = receipt(2, { shift: 0, observed: true } as Partial<Receipt>)
  // The same task with ModelMancer on counts everywhere.
  expect(receiptTarget(ran)).not.toBeNull()
  expect(Object.keys(tallyReceipts([ran], NOW).cats)).toEqual(['coding'])
  // Watched, it ran on the person's own setting: nothing for the pick.
  expect(receiptTarget(watched)).toBeNull()
  expect(tallyReceipts([watched], NOW).cats).toEqual({})
  expect(tallyReceipts([watched], NOW).providers).toEqual({})
  expect(tallyEstimates([watched], NOW).size).toBe(0)
  expect(outcomesFromReceipts([watched], emptyOutcomes())).toEqual(emptyOutcomes())
})
