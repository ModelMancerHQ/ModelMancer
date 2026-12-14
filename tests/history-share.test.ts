// DATA-7: sharing a one-time summary of past history after /mancer replay. The pure builder
// (core/history.ts), the gate, and the commands through the adapter. Fixtures are invented; no real
// conversation is read and nothing touches the network.

import { expect, test } from 'claude-code/testing'
import { BODY_BUDGET, CELL_CAP, COMMUNITY_URL, CONSENT_VERSION, emptyTally, evidenceOf, isoWeek, validContribution, validEstKey } from '../core/community'
import { CATEGORIES } from '../core/models'
import { knownKey } from '../core/providers'
import { buildHistory, HISTORY_WEEKS, type HistoryInput, historyPreviewText, historyShareBlock, historySummaryText, historyWeeks } from '../core/history'
import type { ReplayTask } from '../core/replay'

const NOW = Date.parse('2026-12-13T12:00:00Z') // a Sunday, ISO week 2026-W50
const WEEK_MS = 7 * 86400_000
const zero = () => 0.5 // Laplace noise of exactly 0
const INSTALL = '11111111-2222-4333-8444-555555555555'
const META = { install: INSTALL, version: '0.3.1', data: '2026-12-11', consent: CONSENT_VERSION, now: NOW, codebase: 'typescript/small/tests', rand: zero }
const W = (ago: number) => historyWeeks(NOW)[ago - 1]!.week

function task(over: Partial<ReplayTask> = {}): ReplayTask {
  return {
    week: W(2),
    startedAt: NOW - 14 * 86400_000,
    endedAt: NOW - 14 * 86400_000 + 600_000,
    minutes: 12,
    category: 'coding',
    size: 'medium',
    short: false,
    requests: 12,
    tokens: { input: 1000, output: 2000, cacheRead: 30_000, cacheWrite: 0 },
    ran: { tier: 'opus', effort: 'high' },
    model: 'claude-opus-5-5',
    ranMix: { 'opus high': 12 },
    pick: { tier: 'opus', effort: 'high' },
    direction: 0,
    usdRan: 1,
    usdPick: 1,
    unpriced: 0,
    outcome: 'good',
    signals: { negative: 0, positive: 1, committed: true, reverted: false, checksPassedAtEnd: true, approved: false, escalations: 0 },
    ...over,
  }
}
const here = (t: ReplayTask): HistoryInput => ({ task: t, here: true })
const away = (t: ReplayTask): HistoryInput => ({ task: t, here: false })
const KEY = 'anthropic/claude-opus-5-5/high'

test('weeks: 1 to 12 before the current one are shared; this week, older ones and a partly read week are left out', () => {
  expect(historyWeeks(NOW).map((w) => w.week)).toEqual(Array.from({ length: HISTORY_WEEKS }, (_, i) => isoWeek(NOW - (i + 1) * WEEK_MS)))
  expect(HISTORY_WEEKS).toBe(12)
  const inputs = [0, 1, 2, 12, 13, 20].map((ago) => here(task({ week: isoWeek(NOW - ago * WEEK_MS) })))
  const d = buildHistory(inputs, META)
  expect(d.summary.weeks).toEqual([W(12), W(2), W(1)])
  expect(d.summary.skipped.outOfRange).toBe(3) // this week, 13 and 20 weeks ago
  expect(d.bodies.map((b) => b.week)).toEqual([W(12), W(2), W(1)])
  // The days read began inside week 3: that week is only partly covered, so it is not sent.
  const start3 = historyWeeks(NOW)[2]!.start
  const partial = buildHistory([here(task({ week: W(3) })), here(task({ week: W(2) }))], { ...META, since: start3 + 86400_000 })
  expect(partial.summary.weeks).toEqual([W(2)])
  expect(partial.summary.skipped.outOfRange).toBe(1)
  const whole = buildHistory([here(task({ week: W(3) }))], { ...META, since: start3 })
  expect(whole.summary.weeks).toEqual([W(3)])
})

test('skips: short turns, unknown effort, unknown model and unknown outcome are left out and counted; nothing is guessed', () => {
  const inputs = [
    here(task()), // counted
    here(task({ short: true })),
    here(task({ ran: { tier: 'opus', effort: null } })), // the log recorded no effort
    here(task({ ran: null })),
    here(task({ model: null })),
    here(task({ model: 'opus' })), // the tier name, not a model id
    here(task({ model: 'my-secret-model-9' })),
    here(task({ outcome: 'unknown' })),
    here(task({ ran: { tier: 'haiku', effort: 'max' }, model: 'claude-haiku-5-5' })), // a known model; its effort has to be offered
  ]
  const d = buildHistory(inputs, META)
  expect(d.summary.skipped).toMatchObject({ short: 1, unknownEffort: 2 + (knownKey('anthropic/claude-haiku-5-5/max') ? 0 : 1), unknownModel: 3, unknownOutcome: 1, outOfRange: 0, alreadySent: 0 })
  const json = JSON.stringify(d.bodies)
  expect(json).not.toContain('my-secret-model-9')
  expect(json).not.toContain('"opus"')
  expect(d.bodies).toHaveLength(1)
  expect(d.bodies[0]!.providers![KEY]!.coding!.wk!.n).toBe(1 + (knownKey('anthropic/claude-haiku-5-5/max') ? 0 : 0))
})

test('the body: format 3, history, consent, wk and evidence per provider and slice cell; no undo or exp; the codebase bucket only for this repository', () => {
  const inputs = [
    here(task()),
    here(task({ outcome: 'bad', signals: { ...task().signals, committed: false, checksPassedAtEnd: false } })),
    here(task({ signals: { ...task().signals, escalations: 1 }, tokens: { input: 100, output: 100, cacheRead: 0, cacheWrite: 0 }, minutes: 1 })),
    away(task()),
  ]
  const d = buildHistory(inputs, META)
  expect(d.bodies).toHaveLength(1)
  const b = d.bodies[0]!
  expect(b).toMatchObject({ schema: 1, install: INSTALL, week: W(2), format: 3, source: 'history', consent: CONSENT_VERSION, version: '0.3.1', cats: {} })
  const cell = b.providers![KEY]!.coding!
  // 4 tasks: 2 good, 2 bad (a failure, and one that escalated). The cell's n, good and bad are the weekly counts.
  expect(cell.wk).toEqual({ n: 4, good: 2, bad: 2 })
  expect([cell.n, cell.good, cell.bad]).toEqual([4, 2, 2])
  expect(cell.tok).toEqual({ t0: 1, t1: 3 })
  expect(cell.min).toEqual({ m0: 1, m2: 3 })
  expect(cell.chk).toEqual({ pass: 3, fail: 1 })
  expect(cell.com).toBe(3)
  expect(cell.undo).toBeUndefined()
  expect(cell.exp).toBeUndefined()
  expect(Object.keys(b.slices!).sort()).toEqual(['claude-code', 'claude-code|typescript/small/tests'])
  expect(b.slices!['claude-code']![KEY]!.coding!.wk).toEqual({ n: 4, good: 2, bad: 2 })
  // Only the three tasks that ran in this repository are in its codebase bucket.
  expect(b.slices!['claude-code|typescript/small/tests']![KEY]!.coding!.wk).toEqual({ n: 3, good: 1, bad: 2 })
  expect(validContribution(b)).toBe(true)
  expect(JSON.stringify(b).length).toBeLessThanOrEqual(BODY_BUDGET)
  // Without a current codebase, no bucket at all, even for tasks that ran here.
  const none = buildHistory(inputs, { ...META, codebase: null })
  expect(Object.keys(none.bodies[0]!.slices!)).toEqual(['claude-code'])
})

test('caps and noise are the weekly counts\': at most CELL_CAP tasks per cell, never negative, always valid', () => {
  const many = Array.from({ length: 80 }, (_, i) => here(task(i % 4 === 0 ? { outcome: 'bad' } : {})))
  const d = buildHistory(many, META)
  expect(d.bodies[0]!.providers![KEY]!.coding!.wk).toEqual({ n: CELL_CAP, good: 22.5, bad: 7.5 })
  expect(d.summary.tasks).toBe(80)
  for (let seed = 1; seed < 40; seed++) {
    let x = seed
    const r = () => ((x = (x * 16807) % 2147483647) / 2147483647)
    const n = buildHistory(many, { ...META, rand: r })
    expect(validContribution(n.bodies[0])).toBe(true)
    const wk = n.bodies[0]!.providers![KEY]!.coding!.wk!
    expect([wk.n, wk.good, wk.bad].every((v) => v >= 0 && v <= CELL_CAP)).toBe(true)
  }
  // The weeks and the cells stay under the body budget with every kind of work and several models.
  const wide: HistoryInput[] = []
  for (const model of ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5']) for (const effort of ['low', 'medium', 'high', 'xhigh', 'max'] as const) for (const category of CATEGORIES) wide.push(here(task({ model, ran: { tier: model.includes('opus') ? 'opus' : model.includes('sonnet') ? 'sonnet' : 'haiku', effort }, category })))
  const w = buildHistory(wide, { ...META, rand: () => 0.999 })
  expect(w.bodies).toHaveLength(1)
  expect(JSON.stringify(w.bodies[0]).length).toBeLessThanOrEqual(BODY_BUDGET)
  expect(validContribution(w.bodies[0])).toBe(true)
})

test('nothing but counts and fixed labels is in a body: no text, path, name, hash or unknown model id', () => {
  const d = buildHistory([here(task()), here(task({ week: W(5), category: 'debugging' })), away(task({ week: W(7), category: 'security', model: 'claude-sonnet-5-5', ran: { tier: 'sonnet', effort: 'medium' } }))], META)
  const cellKeys = new Set(['n', 'good', 'bad', 'tok', 'min', 'chk', 'com', 'wk'])
  const bands = new Set(['t0', 't1', 't2', 't3', 't4', 'm0', 'm1', 'm2', 'm3', 'm4', 'pass', 'fail'])
  const top = new Set(['schema', 'install', 'week', 'version', 'data', 'cats', 'format', 'consent', 'source', 'providers', 'slices', 'est'])
  for (const b of d.bodies) {
    expect(Object.keys(b).every((k) => top.has(k))).toBe(true)
    expect(Object.keys(b.cats)).toEqual([])
    const cells: Record<string, unknown>[] = []
    for (const [key, byCat] of Object.entries(b.providers!)) {
      expect(knownKey(key)).toBe(true)
      for (const [cat, cell] of Object.entries(byCat)) {
        expect(CATEGORIES).toContain(cat as never)
        cells.push(cell as never)
      }
    }
    for (const [slice, byKey] of Object.entries(b.slices!)) {
      expect(slice === 'claude-code' || /^claude-code\|[a-z]+\/(small|medium|large)\/(tests|no-tests)$/.test(slice)).toBe(true)
      for (const [key, byCat] of Object.entries(byKey)) {
        expect(knownKey(key)).toBe(true)
        for (const cell of Object.values(byCat)) cells.push(cell as never)
      }
    }
    for (const cell of cells) {
      const visit = (o: Record<string, unknown>, allowed: Set<string>) => {
        for (const [k, v] of Object.entries(o)) {
          expect(allowed.has(k)).toBe(true)
          if (v && typeof v === 'object') visit(v as Record<string, unknown>, new Set(['n', 'good', 'bad', ...bands]))
          else expect(typeof v).toBe('number')
        }
      }
      visit(cell, cellKeys)
    }
    // Request counts: fixed model, kind of work and size labels, request bands only.
    for (const [key, cell] of Object.entries(b.est ?? {})) {
      expect(validEstKey(key)).toBe(true)
      expect(Object.keys(cell).every((k) => k === 'n' || k === 'r')).toBe(true)
      expect(Object.keys(cell.r ?? {}).every((k) => /^r[0-6]$/.test(k))).toBe(true)
    }
  }
  const json = JSON.stringify(d.bodies)
  for (const bad of ['/', 'shop', 'README', 'commit', 'hash']) expect(json.replace(/typescript\/small\/tests|anthropic\/claude-[a-z0-9-]+\/[a-z]+/g, '').replace(/2026-W\d\d|2026-12-11/g, '')).not.toContain(bad === '/' ? 'src/' : bad)
})

test('weeks already sent are left out unless --again; the summary says so', () => {
  const inputs = [here(task({ week: W(1) })), here(task({ week: W(2) })), here(task({ week: W(2) }))]
  const first = buildHistory(inputs, { ...META, sent: [W(2)] })
  expect(first.summary.weeks).toEqual([W(1)])
  expect(first.summary.sentBefore).toEqual([W(2)])
  expect(first.summary.skipped.alreadySent).toBe(2)
  const again = buildHistory(inputs, { ...META, sent: [W(2)], again: true })
  expect(again.summary.weeks).toEqual([W(2), W(1)].sort())
  expect(again.summary.sentBefore).toEqual([])
})

test('the preview text: a plain summary, the full bodies, the skips and how to send; no bodies when there is nothing to send', () => {
  const d = buildHistory([here(task()), here(task({ short: true })), here(task({ ran: { tier: 'opus', effort: null } })), here(task({ week: W(4) }))], { ...META, sent: [W(4)] })
  const lines = historySummaryText(d.summary)
  expect(lines[0]).toContain('1 week')
  expect(lines[0]).toContain('1 task')
  expect(lines[1]).toContain('1 short task')
  expect(lines[1]).toContain('effort the conversation did not record')
  expect(lines.join('\n')).toContain('Already sent, left out')
  const text = historyPreviewText(d, { scope: 'this project', days: 30, partial: true, again: false })
  expect(JSON.parse(/```json\n([\s\S]*?)\n```/.exec(text)![1]!)).toEqual(d.bodies)
  expect(text).toContain('/mancer replay share send')
  expect(text).toContain('left out by the read limits')
  expect(historyPreviewText(d, { scope: 'all projects', days: 84, partial: false, again: true })).toContain('send --again (with the same days and all)')
  const empty = buildHistory([here(task({ short: true }))], META)
  expect(historySummaryText(empty.summary)[0]).toContain('Nothing to send')
  expect(historyPreviewText(empty, { scope: 'this project', days: 30, partial: false, again: false })).not.toContain('```json')
})

test('evidenceOf and emptyTally: a tally with tasks gives the weekly counts, an empty one gives nothing', () => {
  expect(evidenceOf(emptyTally(), zero)).toBeNull()
  expect(evidenceOf(undefined, zero)).toBeNull()
  const t = emptyTally()
  t.tasks = 2
  t.good = 1
  t.bad = 1
  t.tok.t1 = 2
  expect(evidenceOf(t, zero)).toEqual({ tok: { t1: 2 }, wk: { n: 2, good: 1, bad: 1 } })
})

test('gate: no yes, an older wording, the setting off, or no community service each stop it, and never ask', () => {
  const ok = { consent: 'yes' as const, version: CONSENT_VERSION, setting: 'ask' as const, url: COMMUNITY_URL }
  expect(historyShareBlock(ok)).toBeNull()
  expect(historyShareBlock({ ...ok, setting: 'share' })).toBeNull()
  expect(historyShareBlock({ ...ok, consent: 'unasked' })).toContain('needs your yes')
  expect(historyShareBlock({ ...ok, consent: 'no' })).toContain('needs your yes')
  expect(historyShareBlock({ ...ok, version: CONSENT_VERSION - 1 })).toContain('wording of sharing has changed')
  expect(historyShareBlock({ ...ok, version: 0 })).toContain('wording of sharing has changed')
  expect(historyShareBlock({ ...ok, setting: 'off' })).toContain('turned off')
  expect(historyShareBlock({ ...ok, url: '' })).toContain('not live yet')
  for (const bad of [{ ...ok, consent: 'no' as const }, { ...ok, version: 0 }, { ...ok, url: '' }]) expect(historyShareBlock(bad)).toContain('Nothing was built or sent')
})

// ---------------------------------------------------------------------------------------------
// The commands, through the adapter

const DAY = 86400_000
const ROOT = '/home/me/.claude/projects'
const HERE = `${ROOT}/-work-shop`
const CWD = '/work/shop'
let n = 0
const line = (at: number, type: 'user' | 'assistant', message: unknown, extra: Record<string, unknown> = {}) => JSON.stringify({ type, timestamp: new Date(at).toISOString(), cwd: CWD, isSidechain: false, uuid: `u${n++}`, message, ...extra })
const prompt = (at: number, text: string) => line(at, 'user', { role: 'user', content: text })
const answer = (at: number, content: unknown[] = [{ type: 'text', text: 'working' }]) => line(at, 'assistant', { id: `m${n++}`, role: 'assistant', model: 'claude-opus-5-5', content, usage: { input_tokens: 10, output_tokens: 900, cache_read_input_tokens: 40_000, cache_creation_input_tokens: 500 } }, { effort: 'xhigh' })

/** An invented conversation: one feature task, ten answers, a passing check, a thank-you. */
function conversation(at: number): string {
  const out = [prompt(at, 'add a dark mode toggle to the settings page and wire it to the theme store')]
  for (let i = 0; i < 10; i++) out.push(answer(at + (i + 1) * 60_000, i === 8 ? [{ type: 'tool_use', id: 'b1', name: 'Bash', input: { command: 'npm test' } }] : undefined))
  out.push(line(at + 11 * 60_000, 'user', { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'b1', is_error: false, content: 'ok' }] }))
  out.push(prompt(at + 12 * 60_000, 'thanks, works'))
  return out.join('\n')
}

function setup(on: any, convos: Record<string, string>, extra: { fetchOk?: () => boolean } = {}) {
  const w = { posts: [] as any[], fetchAll: 0, reads: [] as string[] }
  on('session.start', (_: any, e: any) => ({ cwd: e.cwd }))
  on('session.info', () => ({ value: { transcriptPath: `${HERE}/current.jsonl` } }))
  on('prompt.submit', (_: any, e: any) => ({ text: e.text }))
  on('session.end', () => ({ sessionId: 's1' }))
  on('process.run', (_: any, e: any): any => ({ value: { exitCode: e.argv.includes('ls-files') ? 0 : 1, stdout: e.argv.includes('ls-files') ? 'src/a.ts\nsrc/b.ts\ntests/a.test.ts\n' : '', stderr: '' } }))
  on('fs.list', (_: any, e: any) => {
    if (e.path === ROOT) return { value: [{ name: '-work-shop', kind: 'dir', size: 0, mtimeMs: 0 }] }
    if (e.path === HERE) return { value: Object.entries(convos).map(([name, text]) => ({ name, kind: 'file', size: text.length, mtimeMs: Date.now() })) }
    throw new Error('ENOENT')
  })
  on('fs.read', (_: any, e: any) => {
    w.reads.push(e.path)
    const text = convos[e.path.slice(HERE.length + 1)]
    if (text === undefined) throw new Error('EACCES')
    return { value: text.slice(e.offset ?? 0, (e.offset ?? 0) + (e.length ?? text.length)) }
  })
  on('http.fetch', (_: any, e: any) => {
    w.fetchAll++
    const mine = String(e.url) === COMMUNITY_URL
    if (mine) w.posts.push(JSON.parse(e.init?.body ?? 'null'))
    const ok = mine && extra.fetchOk ? extra.fetchOk() : true
    return { value: { status: ok ? 204 : 500, ok, headers: {}, text: '' } }
  })
  on('ui.toast', () => ({ value: undefined }))
  on('ui.status', () => ({ value: undefined }))
  return w
}

function store(on: any, seed: unknown) {
  let stored: any = seed
  on('store.get', (_: any, e: any) => (e.isVersioned ? { value: e.key === 'persisted' ? stored : undefined, version: 1 } : { value: e.key === 'persisted' ? stored : undefined }))
  on('store.set', (_: any, e: any): any => {
    if (e.key === 'persisted') stored = JSON.parse(JSON.stringify(e.value))
    return { value: e.ifVersion === undefined ? undefined : { isSet: true, version: 1 } }
  })
  return { get: () => stored }
}

const community = (extra: Record<string, unknown> = {}) => ({ consent: 'yes', install: INSTALL, lastUpload: Date.now(), asked: true, version: CONSENT_VERSION, askedVersion: CONSENT_VERSION, ...extra })
const start = ($: any) => $.session.start({ cwd: CWD, surface: null, isInteractive: true })
/** The JSON bodies printed in a preview. */
const bodiesIn = (text: string): any[] => JSON.parse(/```json\n([\s\S]*?)\n```/.exec(text)![1]!)
const twoWeeks = () => ({ 'a.jsonl': conversation(Date.now() - 14 * DAY), 'b.jsonl': conversation(Date.now() - 21 * DAY) })

test('plain /mancer replay says the summary can be shared and how to preview it; it sends nothing', async ($, on) => {
  const w = setup(on, twoWeeks())
  store(on, { community: community() })
  await start($)
  const before = w.posts.length
  const r: any = await $.command.run({ command: 'mancer', args: 'replay' } as any)
  expect(r.text).toContain('/mancer replay share preview')
  expect(r.text).toContain('Nothing is sent unless you then type send')
  const all: any = await $.command.run({ command: 'mancer', args: 'replay all 60' } as any)
  expect(all.text).toContain('/mancer replay share preview all 60')
  expect(w.posts.length).toBe(before)
})

test('preview shows the exact bodies; send posts exactly those, records the weeks, and refuses to resend without --again', async ($, on) => {
  const w = setup(on, twoWeeks())
  const s = store(on, { community: community() })
  await start($)
  const p: any = await $.command.run({ command: 'mancer', args: 'replay share preview' } as any)
  expect(p.text).toContain('2 weeks')
  expect(p.text).toContain('2 tasks')
  expect(p.text).toContain('Skipped:')
  expect(p.text).not.toContain('dark mode')
  const shown = bodiesIn(p.text)
  expect(shown).toHaveLength(2)
  expect(shown.map((b: any) => b.week)).toEqual([isoWeek(Date.now() - 21 * DAY), isoWeek(Date.now() - 14 * DAY)])
  for (const b of shown) expect(b).toMatchObject({ schema: 1, install: INSTALL, format: 3, source: 'history', consent: CONSENT_VERSION, cats: {} })
  expect(shown.every((b: any) => validContribution(b))).toBe(true)
  // Nothing was sent by the preview.
  expect(w.posts).toHaveLength(0)
  const sent: any = await $.command.run({ command: 'mancer', args: 'replay share send' } as any)
  expect(sent.text).toContain('Sent 2 weeks')
  // The same bodies, byte for byte.
  expect(w.posts).toEqual(shown)
  expect(w.posts.map((b: any) => JSON.stringify(b))).toEqual(shown.map((b: any) => JSON.stringify(b)))
  expect(s.get().community.historySent).toEqual(shown.map((b: any) => b.week))
  // The codebase bucket is only for this repository's tasks.
  expect(Object.keys(shown[0].slices).sort()).toEqual(['claude-code', 'claude-code|typescript/small/tests'])
  // A second preview leaves the sent weeks out; a send without a fresh preview is refused.
  const p2: any = await $.command.run({ command: 'mancer', args: 'replay share preview' } as any)
  expect(p2.text).toContain('Nothing to send')
  expect(p2.text).toContain('Already sent, left out')
  const none: any = await $.command.run({ command: 'mancer', args: 'replay share send' } as any)
  expect(none.text).toContain('Nothing was sent: you have not previewed')
  expect(w.posts).toHaveLength(2)
  // --again: previewed and sent again, one row per week on the service replaces.
  const p3: any = await $.command.run({ command: 'mancer', args: 'replay share preview --again' } as any)
  expect(bodiesIn(p3.text)).toHaveLength(2)
  // A send without the flag does not use the --again preview.
  const wrong: any = await $.command.run({ command: 'mancer', args: 'replay share send' } as any)
  expect(wrong.text).toContain('Nothing was sent: you have not previewed')
  const again: any = await $.command.run({ command: 'mancer', args: 'replay share send --again' } as any)
  expect(again.text).toContain('Sent 2 weeks')
  expect(w.posts).toHaveLength(4)
})

test('send: only weeks the service accepted are marked as sent; a failure stops and can be retried', async ($, on) => {
  let calls = 0
  const w = setup(on, twoWeeks(), { fetchOk: () => ++calls !== 2 })
  const s = store(on, { community: community() })
  await start($)
  const before = w.posts.length
  await $.command.run({ command: 'mancer', args: 'replay share preview' } as any)
  const r: any = await $.command.run({ command: 'mancer', args: 'replay share send' } as any)
  expect(r.text).toContain('Sent 1 of 2 weeks')
  expect(r.text).toContain('not marked as sent')
  expect(s.get().community.historySent).toHaveLength(1)
  expect(w.posts.length - before).toBe(2)
  // The retry sends the week that failed only, from the same preview.
  const retry: any = await $.command.run({ command: 'mancer', args: 'replay share send' } as any)
  expect(retry.text).toContain('Sent 1 week')
  expect(s.get().community.historySent).toHaveLength(2)
})

test('no yes, an older yes, the setting "off": the commands say so, read nothing and send nothing', async ($, on) => {
  const w = setup(on, twoWeeks())
  store(on, { community: community({ consent: 'unasked', version: 0, askedVersion: 0 }) })
  await start($)
  for (const what of ['preview', 'send']) {
    const r: any = await $.command.run({ command: 'mancer', args: `replay share ${what}` } as any)
    expect(r.text).toContain('needs your yes')
  }
  expect(w.reads.filter((p) => p.endsWith('.jsonl'))).toEqual([]) // no conversation was opened
  expect(w.posts).toHaveLength(0)
})

test('an older consent wording stops the commands', async ($, on) => {
  const w = setup(on, twoWeeks())
  store(on, { community: community({ version: CONSENT_VERSION - 1, askedVersion: CONSENT_VERSION }) })
  await start($)
  for (const what of ['preview', 'send']) expect((await ($ as any).command.run({ command: 'mancer', args: `replay share ${what}` })).text).toContain('wording of sharing has changed')
  expect(w.posts).toHaveLength(0)
})

test('the setting "off" stops the commands', { options: { community: 'off' } }, async ($, on) => {
  const w = setup(on, twoWeeks())
  store(on, { community: community() })
  await start($)
  expect((await ($ as any).command.run({ command: 'mancer', args: 'replay share preview' })).text).toContain('turned off')
  expect(w.posts).toHaveLength(0)
})

test('never automatic: a session with a yes and old history sends no history by itself, and a bare "share" word does nothing', async ($, on) => {
  const w = setup(on, twoWeeks())
  store(on, { community: community({ lastUpload: Date.now() }), receipts: [] })
  await start($)
  await $.session.end({ reason: 'prompt_input_exit' } as any)
  expect(w.posts.filter((b: any) => b?.source === 'history')).toHaveLength(0)
  const r: any = await $.command.run({ command: 'mancer', args: 'replay share' } as any)
  expect(r.text).toContain('Usage: /mancer replay share preview|send')
  expect(w.posts).toHaveLength(0)
})

test('a conversation with no usable effort or model is skipped and counted, never guessed; only its request count goes', async ($, on) => {
  const noEffort = conversation(Date.now() - 14 * DAY).replace(/,"effort":"xhigh"/g, '')
  const w = setup(on, { 'a.jsonl': noEffort })
  store(on, { community: community() })
  await start($)
  const p: any = await $.command.run({ command: 'mancer', args: 'replay share preview' } as any)
  expect(p.text).toContain('whose effort the conversation did not record')
  // No outcome cell guesses an effort; the request count needs none (model, kind of work and size
  // only). The plugin's own noise can drop a one-task count, so the body may not exist at all.
  const bodies = p.text.includes('```json') ? JSON.parse(p.text.slice(p.text.indexOf('```json') + 7, p.text.lastIndexOf('```'))) : []
  for (const body of bodies) {
    expect(body.providers).toEqual({})
    expect(body.slices).toBeUndefined()
    expect(Object.keys(body.est)).toEqual(['opus|coding|medium'])
    expect(Object.keys(body.est['opus|coding|medium']).every((k) => k === 'n' || k === 'r')).toBe(true)
  }
  await $.command.run({ command: 'mancer', args: 'replay share send' } as any)
  expect(w.posts).toHaveLength(bodies.length)
})

test('a task without a recorded effort adds its request count, never an outcome cell', () => {
  const d = buildHistory([here(task({ ran: { tier: 'opus', effort: null } as never }))], META)
  expect(d.summary.skipped.unknownEffort).toBe(1)
  expect(d.summary.tasks).toBe(0)
  expect(d.summary.requestTasks).toBe(1)
  expect(d.bodies).toHaveLength(1)
  expect(d.bodies[0]!.providers).toEqual({})
  expect(d.bodies[0]!.est).toEqual({ 'opus|coding|medium': { n: 1, r: { r2: 1 } } })
  expect(historySummaryText(d.summary)[0]).toContain('0 tasks with an outcome, request counts of 1 task, in 1 cell')
})
