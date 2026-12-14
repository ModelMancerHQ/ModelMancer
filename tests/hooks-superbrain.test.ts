// The outcome map through the adapter: receipts and lessons carry the exact model and the codebase
// bucket (never a path), a model new in the tables gets one note and a verdict that claims nothing
// without results, and the community preview carries the tool and codebase slices.
// The test's own hooks sit beneath the plugin and stand for the engine.

import { expect, test } from 'claude-code/testing'
import { tableModels } from '../core/verdict'

function engine(on: any) {
  on('session.start', (_: any, e: any) => ({ cwd: e.cwd }))
  on('prompt.submit', (_: any, e: any) => ({ text: e.text }))
  on('turn.step', async function* (_: any, e: any) {
    return { turnId: e.turnId, index: e.index, answer: '', toolUses: [], stopReason: 'end_turn', usage: { input_tokens: 2000, output_tokens: 800, cache_read_input_tokens: 20_000, cache_creation_input_tokens: 0, model: e.model } }
  })
  on('tool.call', (): any => ({ ref: 1, result: {}, text: 'ok', isError: false }))
  on('session.end', () => ({ sessionId: 's1' }))
  // A small TypeScript repository with tests.
  on('process.run', (_: any, e: any): any => (e.argv.includes('ls-files') ? { value: { exitCode: 0, stdout: 'src/acme-billing/a.ts\nsrc/acme-billing/b.ts\ntests/a.test.ts\nREADME.md\n', stderr: '' } } : { value: { exitCode: 1, stdout: '', stderr: '' } }))
}

async function step($: any, n: number) {
  const s = $.turn.step({ turnId: `t${n}`, index: 0, model: 'claude-opus-5-5', effort: 'medium', messageCount: n })
  for await (const _ of s) {
    // drain
  }
  return s.result
}

function store(on: any, seed?: unknown) {
  let stored: any = seed
  on('store.get', (_: any, e: any) => (e.isVersioned ? { value: e.key === 'persisted' ? stored : undefined, version: 1 } : { value: e.key === 'persisted' ? stored : undefined }))
  on('store.set', (_: any, e: any): any => {
    if (e.key === 'persisted') stored = JSON.parse(JSON.stringify(e.value))
    return { value: e.ifVersion === undefined ? undefined : { isSet: true, version: 1 } }
  })
  return { get: () => stored }
}

function toasts(on: any): string[] {
  const seen: string[] = []
  on('ui.toast', (_: any, e: any) => {
    seen.push(typeof e === 'string' ? e : String(e?.text ?? e?.message ?? JSON.stringify(e)))
    return { value: undefined }
  })
  return seen
}

const USAGE = { input: 1000, output: 500, cacheRead: 20_000, cacheWrite: 0, usd: 0.3, requests: 40 }
const receipt = (i: number, extra: Record<string, unknown> = {}) => ({ id: i, repo: 'r', category: 'coding', reasons: [], chosen: 'opus high', rival: null, usage: USAGE, escalations: 0, outcome: 'good', quotaUsed: null, startedAt: 1, endedAt: 2, baselineUsd: 0.3, baseline: 'opus high', size: 'medium', files: 2, planSteps: null, predictedUsd: null, short: false, ...extra })

test('a finished task carries the exact model and the codebase bucket; older receipts are pinned to the model they meant', { options: { mode: 'on' } }, async ($, on) => {
  engine(on)
  const s = store(on, { receipts: [receipt(1, { chosen: 'sonnet high' })] })
  await $.session.start({ cwd: '/repo', surface: null, isInteractive: false })
  await $.prompt.submit({ text: 'Add a CSV export to the reports page' } as any)
  await step($, 1)
  await $.session.end({ reason: 'prompt_input_exit' } as any)
  const p = s.get()
  expect(p.receipts[0].model).toBe('claude-sonnet-5-5')
  const last = p.receipts[p.receipts.length - 1]
  expect(last.model).toMatch(/^claude-[a-z]+-\d/)
  expect(last.codebase).toBe('typescript/small/tests')
  expect(p.lessons[p.lessons.length - 1]).toMatchObject({ tool: 'claude-code', codebase: 'typescript/small/tests', model: last.model })
  // Buckets only: no file or folder name is kept with them.
  expect(JSON.stringify(p.receipts)).not.toContain('acme-billing')
})

test('a model new in the tables: one note, and /mancer verdict claims nothing without results', async ($, on) => {
  engine(on)
  const seen = toasts(on)
  const s = store(on, { models: { seen: tableModels().filter((k) => k !== 'google/gemini-4-neon'), fresh: [] } })
  await $.session.start({ cwd: '/repo', surface: null, isInteractive: true })
  expect(seen.filter((t) => t.includes('new models it now knows'))).toHaveLength(1)
  expect(seen.find((t) => t.includes('new models it now knows'))).toContain('Gemini 4 Neon')
  const v: any = await $.command.run({ command: 'mancer', args: 'verdict' } as any)
  expect(v.text).toContain('Gemini 4 Neon (Google Gemini)')
  expect(v.text).not.toContain('Switch')
  const named: any = await $.command.run({ command: 'mancer', args: 'verdict gpt-9' } as any)
  expect(named.text).toContain("is not a model in ModelMancer's tables")
  await $.session.end({ reason: 'prompt_input_exit' } as any)
  expect(s.get().models.fresh).toEqual(['google/gemini-4-neon'])
  expect(s.get().models.seen.length).toBe(tableModels().length)
})

test('first run: the tables are noted without any note', async ($, on) => {
  engine(on)
  const seen = toasts(on)
  const s = store(on)
  await $.session.start({ cwd: '/repo', surface: null, isInteractive: true })
  await $.session.end({ reason: 'prompt_input_exit' } as any)
  expect(seen.some((t) => t.includes('new models it now knows'))).toBe(false)
  expect(s.get().models.seen.length).toBe(tableModels().length)
  const v: any = await $.command.run({ command: 'mancer', args: 'verdict' } as any)
  expect(v.text).toContain('No new models since ModelMancer last checked')
})

test('share preview: results per tool and codebase type go with the counts, as labels only', async ($, on) => {
  engine(on)
  store(on, { receipts: Array.from({ length: 5 }, (_, i) => receipt(i, { model: 'claude-opus-5-5', codebase: 'typescript/small/tests' })) })
  await $.session.start({ cwd: '/repo', surface: null, isInteractive: true })
  const r: any = await $.command.run({ command: 'mancer', args: 'share preview' } as any)
  expect(r.text).toContain('"claude-code|typescript/small/tests"')
  expect(r.text).toContain('"format": 3')
  expect(r.text).toContain('"consent": 2')
  expect(r.text).not.toContain('acme-billing')
})

/** A real task (10 requests), rated good, finished by the next message. */
async function ratedTask($: any) {
  await $.session.start({ cwd: '/repo', surface: null, isInteractive: true })
  await $.prompt.submit({ text: 'Add a CSV export to the reports page' } as any)
  for (let i = 1; i <= 10; i++) await step($, i)
  await $.prompt.submit({ text: 'm:good value' } as any)
  await $.prompt.submit({ text: 'Write the release notes for version 3 of the app' } as any)
}

test('watching: a finished task teaches nothing, leaves no lesson, and its receipt names the model that ran', { options: { mode: 'observe' } }, async ($, on) => {
  engine(on)
  const s = store(on)
  await ratedTask($)
  const receipt: any = await $.command.run({ command: 'mancer', args: 'receipt 1' } as any)
  expect(receipt.text).toContain('ran on your setting: Opus medium')
  expect(receipt.text).toContain('ModelMancer only watched')
  await $.session.end({ reason: 'prompt_input_exit' } as any)
  const p = s.get()
  const first = p.receipts.find((r: any) => r.category !== undefined && r.outcome === 'good')
  expect(first.observed).toBe(true)
  // The setting ran (Opus, from the request), whatever the pick was.
  expect(first.model).toBe('claude-opus-5-5')
  expect(Object.keys(p.learned.starts)).toEqual([])
  expect(p.lessons).toEqual([])
  expect(p.recent).toEqual([])
})

test('the same task with ModelMancer on teaches its start level and leaves a lesson', { options: { mode: 'on' } }, async ($, on) => {
  engine(on)
  const s = store(on)
  await ratedTask($)
  await $.session.end({ reason: 'prompt_input_exit' } as any)
  const p = s.get()
  expect(p.receipts.find((r: any) => r.outcome === 'good').observed).toBeUndefined()
  expect(Object.keys(p.learned.starts).length).toBeGreaterThan(0)
  expect(p.lessons.length).toBeGreaterThan(0)
})
