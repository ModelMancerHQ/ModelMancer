// Store tests through the adapter: the importer search, overlapping saves and a corrupt store.
// The test's own hooks sit beneath the plugin and stand for the engine.

import { expect, test } from 'claude-code/testing'
import { change, MAX_ERRORS, newCtx, optionsOf } from '../hooks/context'
import { save } from '../hooks/register'
import { logText } from '../core/report'

function engine(on: any) {
  on('session.start', (_: any, e: any) => ({ cwd: e.cwd }))
  on('prompt.submit', (_: any, e: any) => ({ text: e.text }))
  on('turn.step', async function* (_: any, e: any) {
    return { turnId: e.turnId, index: e.index, answer: '', toolUses: [], stopReason: 'end_turn', usage: { input_tokens: 2000, output_tokens: 800, cache_read_input_tokens: 150_000, cache_creation_input_tokens: 0, model: e.model } }
  })
  on('tool.call', (): any => ({ ref: 1, result: {}, text: 'ok', isError: false }))
  on('session.end', () => ({ sessionId: 's1' }))
}

async function step($: any, n: number) {
  const s = $.turn.step({ turnId: `t${n}`, index: 0, model: 'claude-opus-5-5', effort: 'medium', messageCount: n })
  for await (const _ of s) {
    // drain
  }
  return s.result
}

// The plugin's types have no timers; the test runtime does.
const wait = (ms: number) => new Promise((r) => (globalThis as any).setTimeout(r, ms))
const tick = () => wait(5)

/**
 * A store where the last write wins (as on Claude Code without versioned stores), whose writes can
 * be held, standing for a slow disk. Where versions are asked for, it answers one that never moves.
 */
function plainStore(on: any, initial?: unknown) {
  const s = { stored: initial as any, writes: 0, hold: false, held: [] as (() => void)[] }
  on('store.get', (_: any, e: any) => {
    const value = e.key === 'persisted' ? (JSON.parse(JSON.stringify(s.stored ?? null)) ?? undefined) : undefined
    return e.isVersioned ? { value, version: 0 } : { value }
  })
  on('store.set', async (_: any, e: any): Promise<any> => {
    if (e.key !== 'persisted') return { value: undefined }
    const value = JSON.parse(JSON.stringify(e.value))
    if (s.hold) await new Promise<void>((r) => s.held.push(r))
    s.stored = value
    s.writes++
    return { value: e.ifVersion === undefined ? undefined : { isSet: true, version: 0 } }
  })
  return s
}

// F2-1 -----------------------------------------------------------------------------------------

test('F2-1: the importer search reaches git as one line, and its count sizes the task', { options: { mode: 'on' } }, async ($, on) => {
  engine(on)
  const greps: string[][] = []
  on('process.run', (_: any, e: any): any => {
    const argv: string[] = e.argv
    if (argv.includes('ls-files')) return { value: { exitCode: 0, stdout: 'src/billing/invoice.ts\nsrc/billing/tax.ts\nsrc/app.ts\n', stderr: '' } }
    if (argv.includes('grep')) {
      greps.push(argv)
      // git grep treats each line of a pattern as its own pattern: a newline in it is an error.
      if (argv.some((a) => a.includes('\n'))) return { value: { exitCode: 128, stdout: '', stderr: 'fatal: brackets ([ ]) not balanced' } }
      return { value: { exitCode: 0, stdout: Array.from({ length: 30 }, (_, i) => `src/f${i}.ts`).join('\n') + '\n', stderr: '' } }
    }
    return { value: { exitCode: 1, stdout: '', stderr: '' } }
  })
  // The kit's clock answers at once; a real 1.5 s wait lets the search answer first.
  on('clock.sleep', () => wait(200).then(() => ({ value: undefined })))
  await $.session.start({ cwd: '/repo', surface: null, isInteractive: true })
  await $.prompt.submit({ text: 'Add a late fee to the billing module' } as any)
  await tick()
  expect(greps.length).toBe(1)
  expect(greps[0]!.some((a) => a.includes('\n'))).toBe(false)
  // The pattern follows -e, and -- ends the options: no word of a message can be read as one.
  expect(greps[0]![greps[0]!.length - 1]).toBe('--')
  const pattern = greps[0]![greps[0]!.indexOf('-e') + 1]!
  expect(new RegExp(pattern, 'i').test("import { total } from './billing/invoice'")).toBe(true)
  // 30 importers less the 2 files in the area: the size read says so.
  const fit: any = await $.command.run({ command: 'mancer', args: 'fit' } as any)
  expect(fit.text).toContain('imported by 28')
})

// F2-2 -----------------------------------------------------------------------------------------

test('F2-2: changes made while a save is in flight are all stored, each once', { options: { mode: 'on' } }, async ($, on) => {
  engine(on)
  const store = plainStore(on)
  await $.session.start({ cwd: '/repo', surface: null, isInteractive: false })
  const tasks = ['Add a CSV export to the reports page', 'Write the release notes for version 2', 'Add pagination to the users endpoint', 'Fix the flaky login test in the CI']
  await $.prompt.submit({ text: tasks[0] } as any)
  await step($, 1)
  // Saves are held on their writes while three more finished tasks are saved; the last one lands first.
  store.hold = true
  const pending: Promise<unknown>[] = []
  for (let i = 1; i < 4; i++) {
    await $.prompt.submit({ text: tasks[i] } as any)
    await step($, i + 1)
    pending.push($.tool.call({ tool: 'Bash', command: `echo ${i}`, tool_use_id: `b${i}` } as any))
    await tick()
  }
  store.hold = false
  while (store.held.length) {
    store.held.pop()!()
    await tick()
  }
  await Promise.all(pending)
  await $.session.end({ reason: 'prompt_input_exit' } as any)
  const ids = (store.stored.receipts as { id: number }[]).map((r) => r.id)
  expect(ids.length).toBe(4)
  expect(new Set(ids).size).toBe(4)
})

test('F2-2: on a versioned store, overlapping saves neither lose nor repeat a change', { options: { mode: 'on' } }, async ($, on) => {
  engine(on)
  let stored: any
  let version = 0
  const held: (() => void)[] = []
  let hold = false
  on('store.get', (_: any, e: any) => ({ value: e.key === 'persisted' ? JSON.parse(JSON.stringify(stored ?? null)) ?? undefined : undefined, version }))
  on('store.set', async (_: any, e: any): Promise<any> => {
    if (e.key !== 'persisted') return { value: undefined }
    if (hold) await new Promise<void>((r) => held.push(r))
    if (e.ifVersion !== undefined && e.ifVersion !== version) return { value: { isSet: false, version } }
    stored = JSON.parse(JSON.stringify(e.value))
    version += 1
    return { value: e.ifVersion === undefined ? undefined : { isSet: true, version } }
  })
  await $.session.start({ cwd: '/repo', surface: null, isInteractive: false })
  const tasks = ['Add a CSV export to the reports page', 'Write the release notes for version 2', 'Add pagination to the users endpoint', 'Fix the flaky login test in the CI']
  await $.prompt.submit({ text: tasks[0] } as any)
  await step($, 1)
  hold = true
  const pending: Promise<unknown>[] = []
  for (let i = 1; i < 4; i++) {
    await $.prompt.submit({ text: tasks[i] } as any)
    await step($, i + 1)
    pending.push($.tool.call({ tool: 'Bash', command: `echo ${i}`, tool_use_id: `b${i}` } as any))
    await tick()
  }
  hold = false
  while (held.length) {
    held.pop()!()
    await tick()
  }
  await Promise.all(pending)
  await $.session.end({ reason: 'prompt_input_exit' } as any)
  const ids = (stored.receipts as { id: number }[]).map((r) => r.id)
  expect(ids.length).toBe(4)
  expect(new Set(ids).size).toBe(4)
})

// F2-3 -----------------------------------------------------------------------------------------

const LEARNED = { version: 1, starts: { 'repo|coding': { shift: 1, byShift: { '1': { n: 3, good: 3, bad: 0, usd: 1 } } } }, vocab: { '123': 0.5 }, vocabUpdates: 4 }
const OLD_RECEIPT = { id: 99, repo: 'other-repo', category: 'writing', endedAt: 5, outcome: 'good', usage: { usd: 0.1, requests: 2 } }

async function oneSession($: any) {
  await $.session.start({ cwd: '/repo', surface: null, isInteractive: false })
  await $.prompt.submit({ text: 'Add a CSV export to the reports page' } as any)
  await step($, 1)
  await $.session.end({ reason: 'prompt_input_exit' } as any)
}

test('F2-3: receipts that are not a list: the rest is kept, start completes, saves work', { options: { mode: 'on' } }, async ($, on) => {
  engine(on)
  const store = plainStore(on, { learned: LEARNED, receipts: 'oops', log: [{ at: 1, repo: 'r', event: 'x', detail: 'kept' }] })
  await oneSession($)
  expect(store.writes).toBeGreaterThan(0)
  expect(store.stored.learned.starts['repo|coding']).toEqual(LEARNED.starts['repo|coding'])
  expect(store.stored.receipts.length).toBe(1)
  expect(store.stored.log.some((l: any) => l.detail === 'kept')).toBe(true)
  expect(store.stored.log.some((l: any) => l.event === 'error')).toBe(false)
})

test('F2-3: an unusable learned record starts fresh and keeps the other fields', { options: { mode: 'on' } }, async ($, on) => {
  engine(on)
  const store = plainStore(on, { learned: { version: 1, starts: 'x', vocab: null }, receipts: [OLD_RECEIPT], reviewed: ['abc'] })
  await oneSession($)
  expect(store.stored.learned.version).toBe(1)
  expect(typeof store.stored.learned.starts).toBe('object')
  expect(store.stored.receipts.map((r: any) => r.repo)).toContain('other-repo')
  expect(store.stored.receipts.length).toBe(2)
  expect(store.stored.reviewed).toEqual(['abc'])
})

test('R-6: broken entries inside stored learning are dropped on load; good ones are kept', { options: { mode: 'on' } }, async ($, on) => {
  engine(on)
  const starts = { ...LEARNED.starts, 'repo|debugging': null, 'repo|review': { shift: 'x', byShift: {} }, 'repo|writing': { shift: 0, byShift: null } }
  const store = plainStore(on, { learned: { ...LEARNED, starts, vocab: { '123': 0.5, '456': 'heavy', '789': null } } })
  await oneSession($)
  expect(store.stored.learned.starts['repo|coding']).toEqual(LEARNED.starts['repo|coding'])
  expect(Object.keys(store.stored.learned.starts).filter((k) => k !== 'repo|coding')).toEqual([])
  expect(store.stored.learned.vocab).toEqual({ '123': 0.5 })
  expect(store.stored.log.some((l: any) => l.event === 'error')).toBe(false)
})

test('F2-3: every field malformed at once: defaults, and the session runs and saves', { options: { mode: 'on' } }, async ($, on) => {
  engine(on)
  const store = plainStore(on, { learned: LEARNED, receipts: [null, 'x', 7, OLD_RECEIPT], lessons: 7, forgotAt: 'yesterday', cal: 5, log: {}, reviewed: 'abc', fit: 'x', community: 'x' })
  await oneSession($)
  const p = store.stored
  expect(p.receipts.map((r: any) => r.repo)).toEqual(['other-repo', expect.any(String)])
  expect(Array.isArray(p.lessons)).toBe(true)
  expect(p.forgotAt).toBe(0)
  expect(typeof p.cal.steps.mean).toBe('number')
  expect(Array.isArray(p.log)).toBe(true)
  expect(p.log.some((l: any) => l.event === 'error')).toBe(false)
  expect(p.reviewed).toEqual([])
  expect(typeof p.fit.weekly).toBe('object')
  expect(p.community.consent).toBe('unasked')
  expect(typeof p.community.install).toBe('string')
  expect(p.learned.starts['repo|coding']).toEqual(LEARNED.starts['repo|coding'])
})

test('F2-3: a community record with one bad part keeps the person\'s answer', { options: { mode: 'on' } }, async ($, on) => {
  engine(on)
  const store = plainStore(on, { learned: LEARNED, community: { consent: 'no', install: 5, lastUpload: 'never', asked: true } })
  await oneSession($)
  const cm = store.stored.community
  expect(cm.consent).toBe('no')
  expect(cm.asked).toBe(true)
  expect(typeof cm.install).toBe('string')
  expect(cm.lastUpload).toBe(0)
  const status: any = await $.command.run({ command: 'mancer', args: 'share' } as any)
  expect(status.text).toContain('Community sharing: off (you said no')
})

// Saves that fail -----------------------------------------------------------------------------

test('a save that keeps losing to another session gives up after four tries and says so in /mancer log', async () => {
  const c = newCtx(optionsOf({}))
  change(c, (p) => ({ ...p, reportedWeek: '2026-W50' }))
  let tries = 0
  // A versioned store where another session writes in between every time.
  const $: any = { store: { get: async () => ({ value: undefined, version: tries }), set: async () => (tries++, { isSet: false, version: tries }) } }
  await save($, c)
  expect(tries).toBe(4)
  expect(logText(c.persisted.log)).toContain('error: save: another session kept writing; gave up after 4 tries, kept for the next save')
  // Not one of the errors that switch ModelMancer off; the change waits for the next save, with the log line.
  expect(c.errors).toBe(0)
  let stored: any
  $.store.set = async (_key: string, value: unknown) => ((stored = value), { isSet: true, version: tries + 1 })
  await save($, c)
  expect(stored.reportedWeek).toBe('2026-W50')
  expect(stored.log.filter((l: any) => l.event === 'error').map((l: any) => l.detail)).toEqual(['save: another session kept writing; gave up after 4 tries, kept for the next save'])
  expect(c.changes.length).toBe(0)
})

test('a store that cannot be written is said in /mancer log, once per save, and never switches ModelMancer off', { options: { mode: 'on' } }, async ($, on) => {
  engine(on)
  on('store.get', (_: any, e: any) => (e.isVersioned ? { value: undefined, version: 0 } : { value: undefined }))
  // The kit reports a handler that throws as a store without that call: the save fails either way.
  on('store.set', () => {
    throw new Error('disk on fire')
  })
  await $.session.start({ cwd: '/repo', surface: null, isInteractive: false })
  await $.prompt.submit({ text: 'Add a CSV export to the reports page' } as any)
  await step($, 1)
  // More failed saves than the errors that switch it off.
  for (let i = 0; i <= MAX_ERRORS; i++) await $.tool.call({ tool: 'Bash', command: `echo ${i}`, tool_use_id: `b${i}` } as any)
  const log: any = await $.command.run({ command: 'mancer', args: 'log' } as any)
  const failed = log.text.split('\n').filter((l: string) => l.includes('error: save: '))
  expect(failed.length).toBeGreaterThan(MAX_ERRORS)
  expect(log.text).not.toContain('error: tool')
  const status: any = await $.command.run({ command: 'mancer', args: 'status' } as any)
  expect(status.text).toContain('mode: on')
})
