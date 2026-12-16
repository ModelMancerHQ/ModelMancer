// The OpenCode plugin against a fake OpenCode context shaped like v2.5.1's plugin API
// (packages/plugin/src/promise/*.ts): hook events and event envelopes as OpenCode sends them.

import { expect, test } from 'claude-code/testing'
import { configFrom, createAdapter, type IO, OPENCODE_POLICY, type OpenCodeContext, providerOf, variantFor } from '../adapters/opencode/adapter'
import { DELEGATION_POLICY, delegationPolicyFor } from '../core/delegation'
import { type AdapterReceipt, emptyWatch, type OutcomeRecord, type SeenModels, type WatchMemory, weekNoteFor } from '../adapters/engine'
import { weekStart } from '../core/report'
import { isoWeek } from '../core/community'
import { OBSERVE_NUDGE_AFTER, pickDirection } from '../core/session'
import { tableModels } from '../core/verdict'
import { PROVIDER_TABLES } from '../core/providers'

const DEBUG = 'find the root cause of the race condition in the job queue zebra-marker'
const NOW = Date.parse('2026-12-13T12:00:00Z')

function fake(opts: { parents?: Record<string, string>; catalog?: any[] } = {}) {
  const hooks: Record<string, (ev: any) => unknown> = {}
  const events: any[] = []
  let wake: (() => void) | null = null
  const ctx: OpenCodeContext = {
    options: {},
    session: {
      hook: async (name, cb) => ((hooks[name] = cb), { dispose: async () => {} }),
      get: async ({ sessionID }) => ({ id: sessionID, parentID: opts.parents?.[sessionID] }),
    },
    model: {
      list: async () => ({
        data: opts.catalog ?? [
          { id: 'gpt-6-luna', providerID: 'openai', enabled: true, variants: [{ id: 'low' }, { id: 'medium' }, { id: 'high' }, { id: 'xhigh' }] },
          { id: 'gpt-6.1-terra', providerID: 'openai', enabled: true, variants: [{ id: 'low' }, { id: 'medium' }, { id: 'high' }, { id: 'xhigh' }] },
          { id: 'gpt-6.2-sol', providerID: 'openai', enabled: true, variants: [{ id: 'low' }, { id: 'medium' }, { id: 'high' }, { id: 'xhigh' }] },
          { id: 'gpt-6.3-astra', providerID: 'openai', enabled: true, variants: [{ id: 'low' }, { id: 'medium' }, { id: 'high' }, { id: 'xhigh' }] },
          { id: 'gemini-4-neon', providerID: 'google', enabled: true, variants: [{ id: 'low' }, { id: 'medium' }, { id: 'high' }] },
          { id: 'gemini-4-hydrogen', providerID: 'google', enabled: true, variants: [{ id: 'low' }, { id: 'medium' }, { id: 'high' }] },
          { id: 'llama-9', providerID: 'ollama', enabled: true, variants: [] },
        ],
      }),
    },
    tool: { hook: async (name, cb) => ((hooks[`tool.${name}`] = cb), { dispose: async () => {} }) },
    event: {
      subscribe: () => ({
        async *[Symbol.asyncIterator]() {
          for (;;) {
            while (events.length) yield events.shift()
            await new Promise<void>((r) => (wake = r))
          }
        },
      }),
    },
  }
  const receipts: AdapterReceipt[] = []
  const records: OutcomeRecord[] = []
  const logs: string[] = []
  const io = (mode: string): IO => ({ repo: { name: 'app', files: null, teamRules: null }, readOutcomes: () => null, writeRecord: (r) => records.push(r), writeReceipt: (r) => receipts.push(r), log: (l) => logs.push(l), now: () => NOW, env: { MODELMANCER_MODE: mode } })
  const emit = async (e: any) => {
    events.push(e)
    wake?.()
    await new Promise((r) => (globalThis as any).setTimeout(r, 2))
  }
  return { ctx, hooks, receipts, records, logs, io, emit }
}

const resolveEv = (sessionID: string, providerID: string, id: string, kind = 'primary') => ({ sessionID, agent: 'build', kind, model: { providerID, id } })

test('settings: observe by default; options win over variables; unknown providers are left alone', () => {
  expect(configFrom(undefined, {})).toEqual({ mode: 'observe', modeSet: false, floor: 'haiku', effort: null, delegation: true, reminders: true, commitReview: 'risky', stretch: 'auto', trials: true, secondOpinion: false })
  expect(configFrom({}, { MODELMANCER_MODE: 'observe' }).modeSet).toBe(true)
  expect(configFrom({ mode: 'observe' }, {}).modeSet).toBe(true)
  expect(configFrom({ commitReview: 'always' }, { MODELMANCER_COMMIT_REVIEW: 'off' }).commitReview).toBe('always')
  expect(configFrom({}, { MODELMANCER_COMMIT_REVIEW: 'off' }).commitReview).toBe('off')
  expect(configFrom({ stretch: 'on' }, {}).stretch).toBe('on')
  expect(configFrom({}, { MODELMANCER_STRETCH: 'off' }).stretch).toBe('off')
  expect(configFrom({}, {}).stretch).toBe('auto')
  expect(configFrom({ trials: false }, {}).trials).toBe(false)
  expect(configFrom({}, { MODELMANCER_TRIALS: 'off' }).trials).toBe(false)
  expect(configFrom({ mode: 'on', floor: 'sonnet' }, { MODELMANCER_MODE: 'off', MODELMANCER_EFFORT: 'high' })).toEqual({ mode: 'on', modeSet: true, floor: 'sonnet', effort: 'high', delegation: true, reminders: true, commitReview: 'risky', stretch: 'auto', trials: true, secondOpinion: false })
  expect(configFrom({ delegation: false }, {}).delegation).toBe(false)
  expect(configFrom({}, { MODELMANCER_DELEGATION: 'off' }).delegation).toBe(false)
  expect(providerOf('openai')).toBe('openai')
  expect(providerOf('ollama')).toBeNull()
  expect(variantFor(['low', 'medium', 'high'], 'xhigh')).toBe('high')
  expect(variantFor(['low', 'high', 'max'], 'medium')).toBe('high')
  expect(variantFor([], 'high')).toBeNull()
})

test('on: each user message sets the model and variant from the session provider\'s own table; tool turns keep it', async () => {
  const f = fake()
  const a = createAdapter(f.ctx, f.io('on'))
  const stop = await a.setup()
  await f.hooks.prompt!({ sessionID: 's1', messageID: 'm1', prompt: { text: DEBUG } })
  const ev = resolveEv('s1', 'openai', 'gpt-6.2-sol')
  await f.hooks['experimental.model.resolve']!(ev)
  expect(ev.model.providerID).toBe('openai')
  expect(ev.model.id).toMatch(/^gpt-6/)
  expect(['low', 'medium', 'high', 'xhigh']).toContain((ev.model as any).variant)
  // The next step of the same turn: same pick. A title request: left alone.
  const ev2 = resolveEv('s1', 'openai', 'gpt-6.2-sol')
  await f.hooks['experimental.model.resolve']!(ev2)
  expect(ev2.model).toEqual(ev.model)
  const title = resolveEv('s1', 'openai', 'gpt-6-luna', 'title')
  await f.hooks['experimental.model.resolve']!(title)
  expect(title.model).toEqual({ providerID: 'openai', id: 'gpt-6-luna' })
  // Google session: a Gemini model with a Gemini thinking level.
  await f.hooks.prompt!({ sessionID: 's2', messageID: 'm1', prompt: { text: DEBUG } })
  const g = resolveEv('s2', 'google', 'gemini-4-neon')
  await f.hooks['experimental.model.resolve']!(g)
  expect(['gemini-4-neon', 'gemini-4-hydrogen']).toContain(g.model.id)
  // A provider ModelMancer has no table for is never touched.
  await f.hooks.prompt!({ sessionID: 's3', messageID: 'm1', prompt: { text: DEBUG } })
  const o = resolveEv('s3', 'ollama', 'llama-9')
  await f.hooks['experimental.model.resolve']!(o)
  expect(o.model).toEqual({ providerID: 'ollama', id: 'llama-9' })
  expect(f.logs.join('\n')).not.toContain('zebra-marker')
  await stop()
})

test('a model the catalog lacks is never set (it would fail the request)', async () => {
  const f = fake({ catalog: [{ id: 'gpt-6.2-sol', providerID: 'openai', enabled: true, variants: [{ id: 'low' }, { id: 'high' }] }] })
  const a = createAdapter(f.ctx, f.io('on'))
  await a.setup()
  await f.hooks.prompt!({ sessionID: 's1', messageID: 'm1', prompt: { text: DEBUG } })
  const ev = resolveEv('s1', 'openai', 'gpt-6.2-sol')
  await f.hooks['experimental.model.resolve']!(ev)
  expect(ev.model.id).toBe('gpt-6.2-sol')
  expect(['low', 'high']).toContain((ev.model as any).variant)
})

test('observe: reports the pick, changes nothing, teaches nothing', async () => {
  const f = fake()
  const a = createAdapter(f.ctx, f.io('observe'))
  const stop = await a.setup()
  await f.hooks.prompt!({ sessionID: 's1', messageID: 'm1', prompt: { text: DEBUG } })
  const ev = resolveEv('s1', 'openai', 'gpt-6.2-sol')
  await f.hooks['experimental.model.resolve']!(ev)
  expect(ev.model).toEqual({ providerID: 'openai', id: 'gpt-6.2-sol' })
  expect(f.logs.some((l) => l.includes('would use GPT-6'))).toBe(true)
  for (let i = 0; i < 9; i++) await f.emit({ type: 'session.step.ended', data: { sessionID: 's1', assistantMessageID: `a${i}`, tokens: { input: 10, output: 5, reasoning: 1, cache: { read: 0, write: 0 } } } })
  await f.hooks.prompt!({ sessionID: 's1', messageID: 'm2', prompt: { text: 'm:bad' } })
  await f.hooks['experimental.model.resolve']!(resolveEv('s1', 'openai', 'gpt-6.2-sol'))
  await stop()
  expect(f.records.length).toBe(0)
  expect((f.receipts[0] as any).observe).toBe(true)
})

test('outcomes: usage, commits and the person\'s words make a receipt and a record for that provider and tool', async () => {
  const f = fake()
  const a = createAdapter(f.ctx, f.io('on'))
  const stop = await a.setup()
  await f.hooks.prompt!({ sessionID: 's1', messageID: 'm1', prompt: { text: DEBUG } })
  const ev = resolveEv('s1', 'openai', 'gpt-6.2-sol')
  await f.hooks['experimental.model.resolve']!(ev)
  for (let i = 0; i < 9; i++) {
    await f.emit({ type: 'session.step.started', data: { sessionID: 's1', assistantMessageID: `a${i}`, agent: 'build', model: ev.model } })
    await f.emit({ type: 'session.step.ended', data: { sessionID: 's1', assistantMessageID: `a${i}`, finish: 'tool-calls', cost: 0.01, tokens: { input: 1000, output: 100, reasoning: 50, cache: { read: 2000, write: 0 } } } })
  }
  await f.hooks['tool.execute.after']!({ tool: 'shell', sessionID: 's1', agent: 'build', input: { command: 'npm test' }, status: 'completed', result: {} })
  await f.hooks.prompt!({ sessionID: 's1', messageID: 'm2', prompt: { text: 'perfect, thanks' } })
  await f.hooks['experimental.model.resolve']!(resolveEv('s1', 'openai', 'gpt-6.2-sol'))
  await stop()
  expect(f.receipts[0]).toMatchObject({ tool: 'opencode', provider: 'openai', model: ev.model.id, outcome: 'good', category: 'debugging', usage: { input: 9000, output: 1350, cacheRead: 18000, requests: 9 } })
  expect(f.records[0]).toMatchObject({ tool: 'opencode', provider: 'openai', model: ev.model.id, effort: (ev.model as any).variant, category: 'debugging', outcome: 'success' })
  expect(JSON.stringify(f.receipts)).not.toContain('zebra-marker')
})

test('the person picking a model themselves is respected for the task, and a stronger one counts as an escalation', async () => {
  const f = fake()
  const a = createAdapter(f.ctx, f.io('on'))
  await a.setup()
  await f.hooks.prompt!({ sessionID: 's1', messageID: 'm1', prompt: { text: 'fix the typo in the README heading' } })
  await f.hooks['experimental.model.resolve']!(resolveEv('s1', 'openai', 'gpt-6.2-sol'))
  await f.emit({ type: 'session.model.selected', data: { sessionID: 's1', model: { providerID: 'openai', id: 'gpt-6.3-astra' } } })
  const ev = resolveEv('s1', 'openai', 'gpt-6.3-astra')
  await f.hooks['experimental.model.resolve']!(ev)
  expect(ev.model).toEqual({ providerID: 'openai', id: 'gpt-6.3-astra' })
  expect(a.conversation('s1')!.task!.escalations).toBe(1)
})

test('helpers: a subagent session gets its own pick from its brief, and counts toward its parent\'s task', async () => {
  const f = fake({ parents: { child: 's1' } })
  const a = createAdapter(f.ctx, f.io('on'))
  await a.setup()
  await f.hooks.prompt!({ sessionID: 's1', messageID: 'm1', prompt: { text: DEBUG } })
  await f.hooks['experimental.model.resolve']!(resolveEv('s1', 'openai', 'gpt-6.2-sol'))
  await f.hooks.prompt!({ sessionID: 'child', messageID: 'c1', prompt: { text: 'Search the codebase for every use of the job queue lock and list the files' } })
  const ev = resolveEv('child', 'openai', 'gpt-6.2-sol')
  await f.hooks['experimental.model.resolve']!(ev)
  expect(ev.model.id).toMatch(/^gpt-6/)
  expect(a.conversation('s1')!.task!.helpers).toBe(1)
  await f.emit({ type: 'session.step.ended', data: { sessionID: 'child', assistantMessageID: 'x', tokens: { input: 10, output: 1, reasoning: 0, cache: { read: 0, write: 0 } } } })
  expect(a.conversation('s1')!.task!.usage.requests).toBe(1)
  expect(a.conversation('child')).toBeUndefined()
})

test('helpers: a report that is empty or names nothing it was asked to find is flagged beside it, in on mode', async () => {
  const brief = 'Search the codebase for every use of the job queue lock and list the files'
  const said = async (mode: 'on' | 'observe', output: string) => {
    const f = fake({})
    await createAdapter(f.ctx, f.io(mode)).setup()
    await f.hooks.prompt!({ sessionID: 's1', messageID: 'm1', prompt: { text: DEBUG } })
    await f.hooks['experimental.model.resolve']!(resolveEv('s1', 'openai', 'gpt-6.2-sol'))
    const result = { content: [{ type: 'text', text: output }] }
    await f.hooks['tool.execute.after']!({ tool: 'subagent', sessionID: 's1', id: 'h1', status: 'completed', input: { prompt: brief }, result })
    return result.content.slice(1).map((x) => x.text).join(' ')
  }
  expect(await said('on', '')).toContain('it is empty')
  expect(await said('on', 'I looked at everything and the lock is used in several places.')).toContain('names no file')
  expect(await said('on', 'The lock is taken in src/queue/lock.ts and released in src/queue/worker.ts.')).not.toContain('check this helper')
  expect(await said('observe', '')).toBe('')
})

test('helpers: one whose agent has a model of its own, or whose call named one, keeps it', async () => {
  const f = fake({ parents: { own: 's1', plain: 's1', named: 's1' } })
  const ctx = { ...f.ctx, agent: { list: async () => (await new Promise((r) => setTimeout(r, 2)), { data: [{ id: 'audit', model: { providerID: 'openai', id: 'gpt-6.2-sol' } }, { id: 'explore' }] }) }, session: { ...f.ctx.session, get: async ({ sessionID }: any) => ({ id: sessionID, parentID: sessionID === 's1' ? undefined : 's1', model: { providerID: 'openai', id: 'gpt-6.2-sol' } }) } }
  const a = createAdapter(ctx as any, f.io('on'))
  await a.setup()
  await f.hooks.prompt!({ sessionID: 's1', messageID: 'm1', prompt: { text: DEBUG } })
  await f.hooks['experimental.model.resolve']!(resolveEv('s1', 'openai', 'gpt-6.2-sol'))
  const run = async (sessionID: string, agent: string, model: string) => {
    await f.hooks.prompt!({ sessionID, messageID: sessionID, prompt: { text: 'Search the codebase for every use of the job queue lock and list the files' } })
    const ev = { ...resolveEv(sessionID, 'openai', model), agent }
    await f.hooks['experimental.model.resolve']!(ev)
    return ev.model
  }
  expect(await run('own', 'audit', 'gpt-6.2-sol')).toEqual({ providerID: 'openai', id: 'gpt-6.2-sol' })
  expect(await run('named', 'explore', 'gpt-6.3-astra')).toEqual({ providerID: 'openai', id: 'gpt-6.3-astra' })
  expect(await run('plain', 'explore', 'gpt-6.2-sol')).not.toEqual({ providerID: 'openai', id: 'gpt-6.2-sol' })
  expect(a.conversation('s1')!.task!.helpers).toBe(3)
  // Started together: each is counted.
  await Promise.all(['p1', 'p2', 'p3'].map((id) => run(id, 'explore', 'gpt-6.2-sol')))
  expect(a.conversation('s1')!.task!.helpers).toBe(6)
})

test('team rules from an add-on: an edited file under a team path raises the model within the provider', async () => {
  const f = fake()
  const policy = { version: 1 as const, rules: [{ path: 'payments/**', model: 'opus' as const }] }
  const a = createAdapter({ ...f.ctx, location: { directory: '/work/app' } } as any, { ...f.io('on'), policy: () => policy })
  await a.setup()
  await f.hooks.prompt!({ sessionID: 's1', messageID: 'm1', prompt: { text: 'fix the typo in the README heading' } })
  await f.hooks['experimental.model.resolve']!(resolveEv('s1', 'openai', 'gpt-6.2-sol'))
  await f.hooks['tool.execute.after']!({ tool: 'edit', sessionID: 's1', agent: 'build', input: { filePath: '/work/app/payments/charge.ts' }, status: 'completed', result: {} })
  const ev = resolveEv('s1', 'openai', 'gpt-6.2-sol')
  await f.hooks['experimental.model.resolve']!(ev)
  expect(ev.model.id).toBe('gpt-6.3-astra')
})

test('team rules from an add-on: the team\'s model for the kind of work, in the catalog only; failing checks step up as in Claude Code; the receipt names it', async () => {
  const f = fake()
  const policy = { version: 1 as const, rules: [], modelFor: { coding: { openai: 'gpt-6-luna' } } }
  const a = createAdapter(f.ctx, { ...f.io('on'), policy: () => policy })
  const stop = await a.setup()
  await f.hooks.prompt!({ sessionID: 's1', messageID: 'm1', prompt: { text: 'add a dark mode toggle to the settings page' } })
  let ev = resolveEv('s1', 'openai', 'gpt-6.2-sol')
  await f.hooks['experimental.model.resolve']!(ev)
  expect(ev.model.id).toBe('gpt-6-luna')
  // Retry, more effort, then a stronger model (core/failures.ts nextStep).
  for (let i = 0; i < 3; i++) await f.hooks['tool.execute.after']!({ tool: 'shell', sessionID: 's1', agent: 'build', input: { command: 'npm test' }, status: 'error', result: { output: 'FAIL a.test.ts\nAssertionError: expected 3 to equal 4' } })
  expect(a.conversation('s1')!.task!.escalations).toBe(2)
  expect(a.conversation('s1')!.task!.stepUp).toBe('sonnet')
  expect(f.logs.some((l) => /failed again → more effort \(GPT-[\d.]+ \w+ \w+ \(needs \w+ \w+\)\)/.test(l))).toBe(true)
  expect(JSON.stringify(a.conversation('s1'))).not.toContain('AssertionError')
  ev = resolveEv('s1', 'openai', 'gpt-6.2-sol')
  await f.hooks['experimental.model.resolve']!(ev)
  expect(ev.model.id).not.toBe('gpt-6-luna')
  await stop()
  // A catalog without the team's model: OpenCode keeps ModelMancer's own pick.
  const g = fake({ catalog: [{ id: 'gpt-6.2-sol', providerID: 'openai', enabled: true, variants: [{ id: 'medium' }] }, { id: 'gpt-6.3-astra', providerID: 'openai', enabled: true, variants: [{ id: 'medium' }] }] })
  const b = createAdapter(g.ctx, { ...g.io('on'), policy: () => policy })
  const stopB = await b.setup()
  await g.hooks.prompt!({ sessionID: 's2', messageID: 'm1', prompt: { text: 'add a dark mode toggle to the settings page' } })
  const ev2 = resolveEv('s2', 'openai', 'gpt-6.3-astra')
  await g.hooks['experimental.model.resolve']!(ev2)
  expect(ev2.model.id).toBe('gpt-6.2-sol')
  // The receipt names the team's model while the task ran on it; the person choosing a model drops it.
  const h = fake()
  const c = createAdapter(h.ctx, { ...h.io('on'), policy: () => policy })
  const stopC = await c.setup()
  await h.hooks.prompt!({ sessionID: 's3', messageID: 'm1', prompt: { text: 'add a dark mode toggle to the settings page' } })
  await h.hooks['experimental.model.resolve']!(resolveEv('s3', 'openai', 'gpt-6.2-sol'))
  for (let i = 0; i < 4; i++) await h.emit({ type: 'session.step.ended', data: { sessionID: 's3', assistantMessageID: `a${i}`, tokens: { input: 10, output: 1, reasoning: 0, cache: { read: 0, write: 0 } } } })
  await stopC()
  expect(h.receipts[0]!.model).toBe('gpt-6-luna')
  const k = fake()
  const d = createAdapter(k.ctx, { ...k.io('on'), policy: () => policy })
  const stopD = await d.setup()
  await k.hooks.prompt!({ sessionID: 's4', messageID: 'm1', prompt: { text: 'add a dark mode toggle to the settings page' } })
  await k.hooks['experimental.model.resolve']!(resolveEv('s4', 'openai', 'gpt-6.2-sol'))
  await k.emit({ type: 'session.model.selected', data: { sessionID: 's4', model: { id: 'gpt-6.3-astra' } } })
  await k.hooks['experimental.model.resolve']!(resolveEv('s4', 'openai', 'gpt-6.3-astra'))
  expect(d.conversation('s4')!.task!.team).toBeUndefined()
  await stopB()
  await stopD()
})

const contextEv = (sessionID: string) => ({ sessionID, agent: 'build', model: { providerID: 'openai', id: 'gpt-6.2-sol' }, system: [{ type: 'text', text: 'OpenCode system prompt' }], messages: [], tools: {} })
const policyParts = (ev: any) => ev.system.filter((p: any) => p.text === OPENCODE_POLICY)

test('delegation policy: the same rules as in Claude Code, in OpenCode\'s words', () => {
  // All but Claude Code's own word on copies of the conversation: OpenCode has none.
  const rules = (t: string) => t.split('\n').slice(2, -1).filter((l) => !l.includes('a fork'))
  expect(rules(OPENCODE_POLICY)).toEqual(rules(DELEGATION_POLICY))
  expect(OPENCODE_POLICY).toContain('helper agent (a subagent)')
  expect(OPENCODE_POLICY).not.toContain('Agent tool')
  expect(OPENCODE_POLICY).not.toContain('fork')
  expect(DELEGATION_POLICY).toContain('not a fork')
  expect(delegationPolicyFor('opencode')).toBe(OPENCODE_POLICY)
  expect(delegationPolicyFor('claude-code')).toBe(DELEGATION_POLICY)
})

test('on: the main session\'s requests carry the delegation policy once each; helpers never do', async () => {
  const f = fake({ parents: { child: 's1' } })
  const a = createAdapter(f.ctx, f.io('on'))
  await a.setup()
  await f.hooks.prompt!({ sessionID: 's1', messageID: 'm1', prompt: { text: DEBUG } })
  await f.hooks['experimental.model.resolve']!(resolveEv('s1', 'openai', 'gpt-6.2-sol'))
  const first = contextEv('s1')
  await f.hooks.context!(first)
  expect(policyParts(first).length).toBe(1)
  expect(first.system[0]!.text).toBe('OpenCode system prompt')
  // The same request built again (a retry): not added twice. The next request: added again.
  await f.hooks.context!(first)
  expect(policyParts(first).length).toBe(1)
  const next = contextEv('s1')
  await f.hooks.context!(next)
  expect(policyParts(next).length).toBe(1)
  // A helper (subagent) session.
  await f.hooks.prompt!({ sessionID: 'child', messageID: 'm2', prompt: { text: 'search the codebase for every caller of enqueueJob and report the files' } })
  await f.hooks['experimental.model.resolve']!(resolveEv('child', 'openai', 'gpt-6.2-sol'))
  const helper = contextEv('child')
  await f.hooks.context!(helper)
  expect(policyParts(helper).length).toBe(0)
})

test('observe mode, delegation off, or a provider ModelMancer does not route: no policy', async () => {
  for (const [mode, options, provider] of [['observe', {}, 'openai'], ['on', { delegation: false }, 'openai'], ['on', {}, 'ollama']] as const) {
    const f = fake()
    ;(f.ctx as any).options = options
    const a = createAdapter(f.ctx, f.io(mode))
    await a.setup()
    await f.hooks.prompt!({ sessionID: 's1', messageID: 'm1', prompt: { text: DEBUG } })
    await f.hooks['experimental.model.resolve']!(resolveEv('s1', provider, provider === 'ollama' ? 'llama-9' : 'gpt-6.2-sol'))
    const ev = contextEv('s1')
    await f.hooks.context!(ev)
    expect(policyParts(ev).length).toBe(0)
  }
})

test('a long conversation: the plugin\'s advice on a new unrelated task is in the log at that message; a helper\'s requests are not the conversation\'s size', async () => {
  const f = fake({ parents: { child: 's1' } })
  const a = createAdapter(f.ctx, f.io('on'))
  const stop = await a.setup()
  await f.hooks.prompt!({ sessionID: 's1', messageID: 'm1', prompt: { text: DEBUG } })
  await f.hooks['experimental.model.resolve']!(resolveEv('s1', 'openai', 'gpt-6.2-sol'))
  await f.emit({ type: 'session.step.ended', data: { sessionID: 's1', assistantMessageID: 'a1', tokens: { input: 2000, output: 100, reasoning: 0, cache: { read: 168000, write: 0 } } } })
  await f.hooks.prompt!({ sessionID: 'child', messageID: 'c1', prompt: { text: 'Search the codebase for every use of the job queue lock and list the files' } })
  await f.hooks['experimental.model.resolve']!(resolveEv('child', 'openai', 'gpt-6.2-sol'))
  await f.emit({ type: 'session.step.ended', data: { sessionID: 'child', assistantMessageID: 'x1', tokens: { input: 900, output: 10, reasoning: 0, cache: { read: 0, write: 0 } } } })
  expect(a.conversation('s1')!.contextTokens).toBe(170000)
  await f.hooks.prompt!({ sessionID: 's1', messageID: 'm2', prompt: { text: 'add a dark mode toggle to the settings page' } })
  await f.hooks['experimental.model.resolve']!(resolveEv('s1', 'openai', 'gpt-6.2-sol'))
  const advice = f.logs.filter((l) => l.includes('170k tokens'))
  expect(advice.length).toBe(1)
  expect(advice[0]).toContain('fresh session')
  expect(advice[0]).toContain('/new')
  expect(advice[0]).not.toContain('/mancer')
  await stop()
})

test('cost ranges: a finished task teaches OpenCode\'s range calibration for its provider in on mode, not in observe', async () => {
  for (const mode of ['on', 'observe']) {
    const f = fake()
    const tables = new Map<string, any>()
    const io: IO = { ...f.io(mode), readRanges: (p) => tables.get(p) ?? null, updateRanges: (p, fn) => void (fn(tables.get(p) ?? {}) && tables.set(p, fn(tables.get(p) ?? {}))) }
    const a = createAdapter(f.ctx, io)
    const stop = await a.setup()
    await f.hooks.prompt!({ sessionID: 's1', messageID: 'm1', prompt: { text: DEBUG } })
    await f.hooks['experimental.model.resolve']!(resolveEv('s1', 'openai', 'gpt-6.2-sol'))
    for (let i = 0; i < 10; i++) await f.emit({ type: 'session.step.ended', data: { sessionID: 's1', assistantMessageID: `a${i}`, tokens: { input: 1000, output: 100, reasoning: 0, cache: { read: 2000, write: 0 } } } })
    await stop()
    const r = f.receipts[0] as any
    expect(r.predictedUsd).not.toBeNull()
    if (mode === 'on') {
      expect(Object.keys(tables.get('openai') ?? {}).sort()).toEqual([`usd|*|${r.size}`, `usd|${r.category}|${r.size}`])
      expect(tables.has('google')).toBe(false)
    } else expect(tables.size).toBe(0)
  }
})

test('commit review: a risky commit of the main session is held once, before it runs; the next subagent is its reviewer, on the reviewer\'s model', async () => {
  const f = fake({ parents: { r1: 's1', h2: 's1' } })
  const asked: string[] = []
  const io: IO = { ...f.io('on'), stagedFiles: (dir) => (asked.push(dir), ['db/migrations/0042_orders.sql']) }
  ;(f.ctx as any).location = { directory: '/work/app' }
  const a = createAdapter(f.ctx, io)
  const stop = await a.setup()
  await f.hooks.prompt!({ sessionID: 's1', messageID: 'm1', prompt: { text: 'add a status column to the orders table' } })
  await f.hooks['experimental.model.resolve']!(resolveEv('s1', 'openai', 'gpt-6.2-sol'))
  const before = f.hooks['tool.execute.before']!
  // Other commands run without reading git.
  await before({ tool: 'shell', sessionID: 's1', id: 'c0', input: { command: 'npm test' } })
  expect(asked).toEqual([])
  let message = ''
  try {
    await before({ tool: 'shell', sessionID: 's1', id: 'c1', input: { command: 'git commit -m "orders status"', workdir: 'packages/db' } })
  } catch (e) {
    message = (e as Error).message
  }
  expect(message).toContain('ModelMancer held this commit for one independent review')
  expect(message).toContain('the subagent tool')
  expect(asked).toEqual(['/work/app/packages/db'])
  expect(f.logs.some((l) => l.includes('held a commit for one review'))).toBe(true)
  // The next subagent is the reviewer: the reviewer's model, once.
  await f.hooks.prompt!({ sessionID: 'r1', messageID: 'r1m', prompt: { text: 'Review the staged diff read-only and report blocking issues.' } })
  const rev = resolveEv('r1', 'openai', 'gpt-6.2-sol')
  await f.hooks['experimental.model.resolve']!(rev)
  const reviewer = message.match(/run that reviewer on (.+?) (low|medium|high|xhigh|max)\./)!
  expect(rev.model.id).toBe(PROVIDER_TABLES.openai.models.find((m) => m.name === reviewer[1])!.id)
  expect((rev.model as any).variant).toBe(reviewer[2])
  await f.hooks.prompt!({ sessionID: 'h2', messageID: 'h2m', prompt: { text: 'Search the codebase for every use of the job queue lock and list the files' } })
  const later = resolveEv('h2', 'openai', 'gpt-6.2-sol')
  await f.hooks['experimental.model.resolve']!(later)
  expect(f.logs.filter((l) => l.includes('(helper)')).length).toBe(2)
  // The same diff is not held again.
  await before({ tool: 'shell', sessionID: 's1', id: 'c2', input: { command: 'git commit -m "orders status"' } })
  // A subagent's own commit is not held.
  await before({ tool: 'shell', sessionID: 'h2', id: 'c3', input: { command: 'git commit -m "x"' } })
  await stop()
})

test('commit review: observe mode and "commitReview": "off" never hold a commit', async () => {
  for (const [mode, options] of [['observe', {}], ['on', { commitReview: 'off' }]] as const) {
    const f = fake()
    ;(f.ctx as any).options = options
    const io: IO = { ...f.io(mode), stagedFiles: () => ['db/migrations/0042_orders.sql'] }
    const a = createAdapter(f.ctx, io)
    const stop = await a.setup()
    await f.hooks.prompt!({ sessionID: 's1', messageID: 'm1', prompt: { text: 'add a status column to the orders table' } })
    await f.hooks['experimental.model.resolve']!(resolveEv('s1', 'openai', 'gpt-6.2-sol'))
    // Resolves: the commit runs.
    await f.hooks['tool.execute.before']!({ tool: 'shell', sessionID: 's1', id: 'c1', input: { command: 'git commit -m x' } })
    await stop()
  }
})

test('new models: noticed at start in the log, as Claude Code notices them, and the list kept', async () => {
  const f = fake()
  let kept: SeenModels | null = null
  const all = tableModels()
  const io: IO = { ...f.io('on'), seenModels: () => ({ seen: all.filter((k) => k !== 'openai/gpt-6.3-astra'), fresh: [] }), keepSeenModels: (m) => void (kept = m) }
  const stop = await createAdapter(f.ctx, io).setup()
  expect(f.logs).toContain('ModelMancer: new models it now knows: GPT-6.3 Astra. modelmancer verdict shows what your own results say (no verdict until there are some).')
  expect(kept).toEqual({ seen: all, fresh: ['openai/gpt-6.3-astra'] })
  await stop()
})

test('observe nudge: a watched task is counted against the model OpenCode asked for, and the note comes at a new task', async () => {
  const f = fake()
  let mem: WatchMemory = emptyWatch()
  // Observe by default (no mode set anywhere): the person did not choose it.
  const io: IO = { ...f.io('observe'), env: {}, watch: () => mem, updateWatch: (g) => void (mem = g(mem) ?? mem) }
  const stop = await createAdapter({ ...f.ctx, options: {} }, io).setup()
  await f.hooks.prompt!({ sessionID: 's1', messageID: 'm1', prompt: { text: DEBUG } })
  await f.hooks['experimental.model.resolve']!({ ...resolveEv('s1', 'openai', 'gpt-6-luna'), model: { providerID: 'openai', id: 'gpt-6-luna', variant: 'low' } })
  for (let i = 0; i < 9; i++) await f.emit({ type: 'session.step.ended', data: { sessionID: 's1', assistantMessageID: `a${i}`, tokens: { input: 10, output: 5, reasoning: 1, cache: { read: 0, write: 0 } } } })
  await f.hooks.prompt!({ sessionID: 's1', messageID: 'm2', prompt: { text: 'now write the release notes for version two' } })
  await f.hooks['experimental.model.resolve']!(resolveEv('s1', 'openai', 'gpt-6-luna'))
  const r = f.receipts[0] as any
  const role = (id: string) => PROVIDER_TABLES.openai.models.find((m) => m.id === id)!.role
  const d = pickDirection(`${role(r.model)} ${r.chosen.split(' ')[1]}`, `${role('gpt-6-luna')} low`)
  expect(mem.watched).toEqual({ tasks: 1, lighter: d < 0 ? 1 : 0, more: d > 0 ? 1 : 0 })
  expect(f.logs.some((l) => l.includes('has watched'))).toBe(false)
  // Enough watched tasks: the plugin's note at the next new task, in OpenCode's terms, once.
  mem = { ...mem, watched: { tasks: OBSERVE_NUDGE_AFTER, lighter: 3, more: 1 } }
  await f.hooks.prompt!({ sessionID: 's1', messageID: 'm3', prompt: { text: DEBUG } })
  await f.hooks['experimental.model.resolve']!(resolveEv('s1', 'openai', 'gpt-6-luna'))
  expect(f.logs.filter((l) => l.startsWith(`ModelMancer has watched ${OBSERVE_NUDGE_AFTER} tasks`)).length).toBe(1)
  expect(f.logs.some((l) => l.endsWith('modelmancer on lets it pick from its next session (or "mode": "on" in its options).'))).toBe(true)
  expect(mem.nudge.shown).toBe(1)
  await stop()
})

test('observe nudge: none when the person set observe themselves', async () => {
  const f = fake()
  let mem: WatchMemory = { watched: { tasks: OBSERVE_NUDGE_AFTER, lighter: 3, more: 1 }, nudge: { shown: 0, lastAt: 0, optedOut: false } }
  const io: IO = { ...f.io('observe'), env: {}, watch: () => mem, updateWatch: (g) => void (mem = g(mem) ?? mem) }
  const stop = await createAdapter({ ...f.ctx, options: { mode: 'observe' } }, io).setup()
  await f.hooks.prompt!({ sessionID: 's1', messageID: 'm1', prompt: { text: DEBUG } })
  await f.hooks['experimental.model.resolve']!(resolveEv('s1', 'openai', 'gpt-6-luna'))
  expect(f.logs.some((l) => l.includes('has watched'))).toBe(false)
  expect(mem.nudge.shown).toBe(0)
  await stop()
})

test('weekly note: once a week at start, from OpenCode\'s receipts, in the log', async () => {
  const f = fake()
  let noted: string | null = null
  const ended = weekStart(NOW) - 86400_000
  const r = { id: 1, category: 'coding', reasons: ['x'], chosen: 'gpt-6.2-sol high', rival: null, usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, usd: 0.25, requests: 9 }, escalations: 0, outcome: 'good', quotaUsed: null, startedAt: ended - 1000, endedAt: ended, repo: 'app', baselineUsd: 0.25, baseline: 'x', size: 'small', files: 0, planSteps: null, predictedUsd: null, helperUsd: 0, provider: 'openai', tool: 'opencode', model: 'gpt-6.2-sol' } as AdapterReceipt
  const io: IO = { ...f.io('on'), receipts: () => [r], notedWeek: () => noted, noteWeek: (w) => void (noted = w) }
  const first = await createAdapter(f.ctx, io).setup()
  await first()
  expect(f.logs).toContain(weekNoteFor('opencode', [r], null, NOW).note!)
  expect(f.logs).toContain('ModelMancer last week: 1 task, $0.25 at API prices (your own setting ≈ $0.25), 1 went well, 0 went badly. modelmancer week last shows the details.')
  expect(noted).toBe(isoWeek(NOW))
  const again = await createAdapter(f.ctx, io).setup()
  await again()
  expect(f.logs.filter((l) => l.startsWith('ModelMancer last week:')).length).toBe(1)
})

test('second opinion in OpenCode: off by default; on, asked before the pick; no key means not asked', async () => {
  const UNSURE = 'the thing with the export page from yesterday needs another look please, our partner mentioned it twice already'
  const run = async (env: Record<string, string>, answer: { opinion: any } | null) => {
    const f = fake()
    const asked: string[] = []
    const io = { ...f.io('on'), env: { MODELMANCER_MODE: 'on', ...env }, opinion: async (_p: string, ask: { model: string }) => (asked.push(ask.model), answer) }
    const a = createAdapter(f.ctx, io)
    const stop = await a.setup()
    await f.hooks.prompt!({ sessionID: 's1', messageID: 'm1', prompt: { text: UNSURE } })
    await f.hooks['experimental.model.resolve']!(resolveEv('s1', 'openai', 'gpt-6.2-sol'))
    const c = a.conversation('s1')!
    await stop()
    return { asked, c }
  }
  const off = await run({}, { opinion: { category: 'security', sensitive: false } })
  expect(off.asked).toEqual([])
  const on = await run({ MODELMANCER_SECOND_OPINION: 'on' }, { opinion: { category: 'security', sensitive: false } })
  expect(on.asked).toEqual(['gpt-6-luna'])
  expect(on.c.opinions).toBe(1)
  expect(on.c.task!.pick.category).toBe('security')
  const noKey = await run({ MODELMANCER_SECOND_OPINION: 'on' }, null)
  expect(noKey.asked.length).toBe(1)
  expect(noKey.c.opinions).toBeUndefined()
  expect(noKey.c.task!.pick.category).toBe('coding')
})

test('cost: OpenCode\'s own cost per step is compared with ours, and ours is scaled where they drift apart, as with Claude Code\'s /cost', async () => {
  const f = fake()
  let checks: any[] = []
  const io = { ...f.io('on'), costChecks: () => checks, updateCostChecks: (_p: string, g: (l: any[]) => any[] | null) => void (checks = g(checks) ?? checks) }
  const a = createAdapter(f.ctx, io)
  await a.setup()
  // Three sessions, each $1.50 at our prices and $1.95 at OpenCode's (1.3x).
  for (const s of ['s1', 's2', 's3']) {
    await f.hooks.prompt!({ sessionID: s, messageID: `${s}m`, prompt: { text: DEBUG } })
    const ev = resolveEv(s, 'openai', 'gpt-6.2-sol')
    await f.hooks['experimental.model.resolve']!(ev)
    for (let i = 0; i < 10; i++) {
      await f.emit({ type: 'session.step.started', data: { sessionID: s, assistantMessageID: `${s}a${i}`, agent: 'build', model: { providerID: 'openai', id: 'gpt-6.2-sol' } } })
      // 75K input at $2 per million = $0.15 a step at our prices.
      await f.emit({ type: 'session.step.ended', data: { sessionID: s, assistantMessageID: `${s}a${i}`, finish: 'tool-calls', cost: 0.195, tokens: { input: 75_000, output: 0, reasoning: 0, cache: { read: 0, write: 0 } } } })
    }
  }
  expect(checks).toHaveLength(3)
  expect(Math.abs(checks[0].ratio - 1.3)).toBeLessThan(1e-6)
  expect(f.logs.some((l) => l.includes('scaling ours by 1.30'))).toBe(true)
  // From then on the task's dollars follow OpenCode's: a step of $0.15 at our prices counts $0.195.
  const before = a.conversation('s3')!.task!.usage.usd
  await f.emit({ type: 'session.step.started', data: { sessionID: 's3', assistantMessageID: 's3x', agent: 'build', model: { providerID: 'openai', id: 'gpt-6.2-sol' } } })
  await f.emit({ type: 'session.step.ended', data: { sessionID: 's3', assistantMessageID: 's3x', finish: 'stop', cost: 0.195, tokens: { input: 75_000, output: 0, reasoning: 0, cache: { read: 0, write: 0 } } } })
  expect(Math.abs(a.conversation('s3')!.task!.usage.usd - before - 0.195)).toBeLessThan(1e-9)
  // A subscription (cost 0) is never compared.
  checks = []
  await f.emit({ type: 'session.step.ended', data: { sessionID: 's3', assistantMessageID: 's3y', finish: 'stop', cost: 0, tokens: { input: 75_000, output: 0, reasoning: 0, cache: { read: 0, write: 0 } } } })
  expect(checks).toHaveLength(0)
})
