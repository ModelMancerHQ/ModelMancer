// The end of a task in each tool that is not Claude Code: what the proxy, OpenCode and Gemini CLI write
// when a task finishes and when a finished task turns out to need fixing again (rework). One path does
// it for all three (adapters/engine-finish.ts settleFinished, settleRework); what differs on purpose is
// named there.

import { expect, test } from 'claude-code/testing'
import { createAdapter, type IO, type OpenCodeContext } from '../adapters/opencode/adapter'
import { handle, type HookIO } from '../adapters/gemini-cli/hook'
import { type Conversation, emptyWatch } from '../adapters/engine'
import { emptyLearned } from '../core/learn'
import { PROVIDER_TABLES } from '../core/providers'
import { createProxy, DEFAULT_PROXY, type ProxyRequest, type Sink, type Upstream } from '../proxy/handler'

const TASK = 'add retry with backoff to the job queue worker so failed jobs are retried'
const FIX = 'fix the bug in the worker, jobs are dropped again'
const NOW = Date.parse('2026-12-13T12:00:00Z')
const LATER = NOW + 10 * 60_000

type Mode = 'on' | 'observe'

/** What a tool wrote, in order: the kind of each write and what it held. */
function recorder() {
  const writes: [string, any][] = []
  const put = (kind: string, value: unknown) => void writes.push([kind, value])
  return {
    writes,
    put,
    kinds: () => writes.map(([k]) => k),
    first: (kind: string) => writes.find(([k]) => k === kind)?.[1],
    /** Learning applied to an empty record: what it would store (null: nothing). */
    learned: (fn: (l: any) => any) => put('learned', fn(emptyLearned())),
    ranges: (fn: (r: any) => any) => put('ranges', fn({})),
    note: (line: string) => (/needed fixing again/.test(line) ? put('note', line) : undefined),
  }
}

// ---- The proxy: Claude's Messages API, as Claude Code or another tool sends it
const enc = new TextEncoder()
const send: Upstream = async () => {
  async function* one() {
    yield enc.encode('{"id":"r","usage":{"input_tokens":30000,"output_tokens":1500}}')
  }
  return { status: 200, headers: [['content-type', 'application/json']], body: one() }
}
const out = (): Sink => ({ head() {}, async write() {}, end() {}, started: false, fail() {} })
const msg = (messages: unknown[]): ProxyRequest => ({ method: 'POST', path: '/v1/messages', headers: { host: '127.0.0.1:4141', 'content-type': 'application/json', session_id: 'p1' }, body: enc.encode(JSON.stringify({ model: 'claude-sonnet-5-5', max_tokens: 100, messages })) })
const edit = (id: string) => [
  { role: 'assistant', content: [{ type: 'tool_use', id, name: 'Edit', input: { file_path: '/w/app/src/queue/worker.ts' } }] },
  { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'ok' }] },
]

async function proxyRun(mode: Mode) {
  const r = recorder()
  let at = NOW
  const p = createProxy({ ...DEFAULT_PROXY, mode, cwd: '/w/app' }, { name: 'app', files: null, teamRules: null }, {
    log: r.note,
    onReceipt: (x) => r.put('receipt', x),
    onRecord: (x) => r.put('record', x),
    learned: () => emptyLearned(),
    updateLearned: r.learned,
    ranges: () => null,
    updateRanges: (provider, fn) => r.put('ranges', [provider, fn({})]),
    onLesson: (x) => r.put('lesson', x),
    recent: () => [],
    addRecent: (x) => r.put('addRecent', x),
    dropRecent: (x) => r.put('dropRecent', x),
    now: () => at,
  })
  const first = [{ role: 'user', content: TASK }, ...edit('e1')]
  await p.handle(msg([{ role: 'user', content: TASK }]), send, out())
  for (let i = 0; i < 9; i++) await p.handle(msg(first), send, out())
  // The person says it went well; the next task finishes this one.
  const good = [...first, { role: 'assistant', content: 'done' }, { role: 'user', content: 'm:good' }]
  await p.handle(msg(good), send, out())
  at = LATER
  const fix = [...good, { role: 'assistant', content: 'noted' }, { role: 'user', content: FIX }]
  await p.handle(msg(fix), send, out())
  await p.handle(msg([...fix, ...edit('e2')]), send, out())
  return r
}

// ---- OpenCode: its plugin hooks, with Claude models in its catalog
async function openCodeRun(mode: Mode) {
  const r = recorder()
  let at = NOW
  const hooks: Record<string, (ev: any) => unknown> = {}
  const events: any[] = []
  let wake: (() => void) | null = null
  const ctx: OpenCodeContext = {
    options: {},
    session: { hook: async (name, cb) => ((hooks[name] = cb), { dispose: async () => {} }), get: async ({ sessionID }) => ({ id: sessionID }) },
    model: { list: async () => ({ data: PROVIDER_TABLES.anthropic.models.map((m) => ({ id: m.id, providerID: 'anthropic', enabled: true, variants: m.efforts.map((id) => ({ id })) })) }) },
    tool: { hook: async (name, cb) => ((hooks[`tool.${name}`] = cb), { dispose: async () => {} }) },
    event: {
      subscribe: () => ({
        async *[Symbol.asyncIterator]() {
          for (;;) {
            while (events.length) yield events.shift()
            await new Promise<void>((ok) => (wake = ok))
          }
        },
      }),
    },
  }
  const emit = async (e: any) => {
    events.push(e)
    wake?.()
    await new Promise((ok) => (globalThis as any).setTimeout(ok, 2))
  }
  const io: IO = {
    env: { MODELMANCER_MODE: mode },
    repo: { name: 'app', files: null, teamRules: null },
    readOutcomes: () => null,
    writeReceipt: (x) => r.put('receipt', x),
    writeRecord: (x) => r.put('record', x),
    log: r.note,
    now: () => at,
    readLearned: () => emptyLearned(),
    updateLearned: r.learned,
    readRanges: () => null,
    updateRanges: (provider, fn) => r.put('ranges', [provider, fn({})]),
    writeLesson: (x) => r.put('lesson', x),
    recent: () => [],
    addRecent: (x) => r.put('addRecent', x),
    dropRecent: (x) => r.put('dropRecent', x),
    updateWatch: (fn) => r.put('watch', fn(emptyWatch())),
  }
  const a = createAdapter({ ...ctx, location: { directory: '/w/app' } } as any, io)
  const stop = await a.setup()
  const resolve = () => hooks['experimental.model.resolve']!({ sessionID: 's1', agent: 'build', kind: 'primary', model: { providerID: 'anthropic', id: 'claude-sonnet-5-5' } })
  const changed = () => hooks['tool.execute.after']!({ tool: 'edit', sessionID: 's1', agent: 'build', input: { filePath: '/w/app/src/queue/worker.ts' }, status: 'completed', result: {} })
  await hooks.prompt!({ sessionID: 's1', messageID: 'm1', prompt: { text: TASK } })
  await resolve()
  await changed()
  for (let i = 0; i < 9; i++) await emit({ type: 'session.step.ended', data: { sessionID: 's1', assistantMessageID: `a${i}`, tokens: { input: 30000, output: 1500, reasoning: 0, cache: { read: 0, write: 0 } } } })
  await hooks.prompt!({ sessionID: 's1', messageID: 'm2', prompt: { text: 'm:good' } })
  await resolve()
  at = LATER
  await hooks.prompt!({ sessionID: 's1', messageID: 'm3', prompt: { text: FIX } })
  await resolve()
  await changed()
  await stop()
  return r
}

// ---- Gemini CLI: the hook's events, with a store in memory
function geminiRun(mode: Mode) {
  const r = recorder()
  let at = NOW
  const state = new Map<string, Conversation>()
  const io: HookIO = {
    env: { MODELMANCER_MODE: mode },
    now: () => at,
    repo: () => ({ name: 'app', files: null, teamRules: null }),
    readOutcomes: () => null,
    readConversation: (id) => (state.has(id) ? JSON.parse(JSON.stringify(state.get(id))) : null),
    writeConversation: (id, c) => void state.set(id, JSON.parse(JSON.stringify(c))),
    writeRecord: (x) => r.put('record', x),
    writeReceipt: (x) => r.put('receipt', x),
    log: r.note,
    recent: () => [],
    addRecent: (x) => r.put('addRecent', x),
    dropRecent: (x) => r.put('dropRecent', x),
    updateWatch: (fn) => r.put('watch', fn(emptyWatch())),
  }
  const base = { session_id: 'g1', transcript_path: '/tmp/t.json', cwd: '/w/app', timestamp: '2026-12-13T12:00:00Z' }
  const changed = () => handle({ ...base, hook_event_name: 'AfterTool', tool_name: 'replace', tool_input: { file_path: '/w/app/src/queue/worker.ts' }, tool_response: {} }, io)
  handle({ ...base, hook_event_name: 'BeforeAgent', prompt: TASK }, io)
  changed()
  for (let i = 0; i < 9; i++) handle({ ...base, hook_event_name: 'BeforeModel', llm_request: { model: 'auto', messages: [{ role: 'user', content: TASK }], config: {} } }, io)
  handle({ ...base, hook_event_name: 'BeforeAgent', prompt: 'm:good' }, io)
  at = LATER
  handle({ ...base, hook_event_name: 'BeforeAgent', prompt: FIX }, io)
  changed()
  return r
}

const FINISHED_ON = ['receipt', 'record', 'learned', 'ranges', 'lesson', 'addRecent']
const REWORK_ON = ['record', 'lesson', 'learned', 'dropRecent', 'note']

test('a finished task, on: each tool writes its receipt, then the outcome record, what is learned, the lesson and the files, in that order', async () => {
  const p = await proxyRun('on')
  const o = await openCodeRun('on')
  const g = geminiRun('on')
  expect(p.kinds()).toEqual([...FINISHED_ON, ...REWORK_ON])
  // OpenCode's stop finishes the open fix task too: it ran no request, so it teaches nothing.
  expect(o.kinds()).toEqual([...FINISHED_ON, ...REWORK_ON, 'learned', 'ranges'])
  expect(o.writes.slice(-2)).toEqual([['learned', null], ['ranges', ['anthropic', null]]])
  // Gemini CLI keeps no learned starts, cost ranges or lessons: its picks are never Claude's, its usage is estimated.
  expect(g.kinds()).toEqual(['receipt', 'record', 'addRecent', 'record', 'dropRecent', 'note'])
  // The receipt: the proxy adds the Claude provider it called and per-token billing; nobody marks it observed.
  expect(p.first('receipt')).toMatchObject({ tool: 'proxy', provider: 'anthropic', billing: 'api', outcome: 'good', chosen: 'opus medium' })
  expect(o.first('receipt')).toMatchObject({ tool: 'opencode', provider: 'anthropic', outcome: 'good', chosen: 'opus medium' })
  expect(g.first('receipt')).toMatchObject({ tool: 'gemini-cli', provider: 'google', outcome: 'good', estimated: true })
  for (const r of [p, o, g]) expect(r.first('receipt').observe).toBeUndefined()
  expect(o.first('receipt').billing).toBeUndefined()
  // The same Claude task gives the same record in both tools that run Claude, and its start learns the same.
  const record = { v: 1, at: LATER, provider: 'anthropic', model: 'claude-opus-5-5', effort: 'medium', category: 'coding', outcome: 'success' }
  expect(p.first('record')).toEqual({ ...record, tool: 'proxy' })
  expect(o.first('record')).toEqual({ ...record, tool: 'opencode' })
  expect(g.first('record')).toMatchObject({ tool: 'gemini-cli', provider: 'google', outcome: 'success' })
  for (const r of [p, o]) expect(r.first('learned')).toMatchObject({ starts: { 'app|coding': { byShift: { '0': { n: 1, good: 1, bad: 0 } } } } })
  expect(p.first('ranges')[0]).toBe('anthropic')
  expect(p.first('ranges')[1]).not.toBeNull()
  expect(p.first('lesson')).toMatchObject({ outcome: 'good', category: 'coding', tool: 'proxy' })
  expect(o.first('lesson')).toMatchObject({ outcome: 'good', category: 'coding', tool: 'opencode' })
  for (const r of [p, o, g]) expect(r.first('addRecent')).toMatchObject({ files: ['src/queue/worker.ts'], repo: 'app' })
})

test('rework, on: a fix to the finished task\'s files counts once in each tool: a failure for its model, a bad start and a late lesson for Claude, no longer a recent task', async () => {
  const p = await proxyRun('on')
  const o = await openCodeRun('on')
  const g = geminiRun('on')
  for (const r of [p, o, g]) {
    const records = r.writes.filter(([k]) => k === 'record').map(([, v]) => v)
    expect(records).toHaveLength(2)
    // The same model, effort and kind of work as the finished task, now a failure.
    expect(records[1]).toEqual({ ...records[0], outcome: 'failure' })
    // The task it found is the one kept as recent: dropped, and said once.
    expect(r.first('dropRecent')).toEqual(r.first('addRecent'))
    expect(r.writes.filter(([k]) => k === 'note')).toHaveLength(1)
  }
  for (const r of [p, o]) {
    const lessons = r.writes.filter(([k]) => k === 'lesson').map(([, v]) => v)
    expect(lessons[1]).toMatchObject({ outcome: 'bad', rework: true, category: 'coding' })
    const learned = r.writes.filter(([k]) => k === 'learned').map(([, v]) => v)
    expect(learned[1]).not.toBeNull()
  }
  expect(p.writes.filter(([k]) => k === 'learned')[1]).toEqual(o.writes.filter(([k]) => k === 'learned')[1])
})

test('a finished task, observe: each tool writes the receipt marked observed and teaches nothing; OpenCode and Gemini CLI count it for the nudge', async () => {
  const p = await proxyRun('observe')
  const o = await openCodeRun('observe')
  const g = geminiRun('observe')
  // The proxy keeps no watched tasks; with no recent task kept, no rework is found either.
  expect(p.kinds()).toEqual(['receipt'])
  expect(o.kinds()).toEqual(['receipt', 'watch', 'watch'])
  expect(g.kinds()).toEqual(['receipt', 'watch'])
  for (const r of [p, o, g]) expect(r.first('receipt')).toMatchObject({ observe: true, observed: true, outcome: 'good' })
  expect(p.first('receipt').billing).toBe('api')
  // OpenCode knew the model it asked for: the finished task is watched (Gemini CLI asked for auto: nothing to compare).
  expect(o.first('watch').watched).not.toEqual(emptyWatch().watched)
  expect(g.first('watch')).toBeNull()
})
