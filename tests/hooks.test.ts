// Hook tests: the adapter running in Claude Code's test kit. The test's own hooks sit beneath
// the plugin and stand for the engine.

import { expect, test } from 'claude-code/testing'
import { mancerNoun } from '../hooks/register'
import { DELEGATION_POLICY } from '../core/delegation'

type Seen = { model: string; effort: unknown }[]

function engine(on: any, seen: Seen) {
  on('session.start', (_: any, e: any) => ({ cwd: e.cwd }))
  on('prompt.submit', (_: any, e: any) => ({ text: e.text }))
  on('turn.step', async function* (_: any, e: any) {
    seen.push({ model: e.model, effort: e.effort })
    return { turnId: e.turnId, index: e.index, answer: '', toolUses: [], stopReason: 'end_turn', usage: { input_tokens: 2000, output_tokens: 800, cache_read_input_tokens: 150_000, cache_creation_input_tokens: 0, model: e.model } }
  })
  on('agent.spawn', (_: any, e: any) => ({ model: e.model ?? 'inherit', agentId: 'a1', prompt: e.prompt }))
}

async function step($: any, n: number, model = 'claude-opus-5-5', effort: any = 'medium') {
  const s = $.turn.step({ turnId: `t${n}`, index: 0, model, effort, messageCount: n })
  for await (const _ of s) {
    // drain
  }
  return s.result
}

test('on: a migration task gets more effort, on the same model', { options: { mode: 'on' } }, async ($, on) => {
  const seen: Seen = []
  engine(on, seen)
  await $.session.start({ cwd: '/repo', surface: null, isInteractive: true })
  await $.prompt.submit({ text: 'Write the data migration that splits the orders.address column' } as any)
  await step($, 1)
  expect(seen[0]!.model).toBe('claude-opus-5-5')
  expect(['high', 'xhigh']).toContain(seen[0]!.effort as string)
})

test('observe (default): nothing is changed', async ($, on) => {
  const seen: Seen = []
  engine(on, seen)
  await $.session.start({ cwd: '/repo', surface: null, isInteractive: true })
  await $.prompt.submit({ text: 'Write the data migration that splits the orders.address column' } as any)
  await step($, 1)
  expect(seen[0]).toEqual({ model: 'claude-opus-5-5', effort: 'medium' })
})

test('m: overrides are removed from the prompt and pin the choice', { options: { mode: 'on' } }, async ($, on) => {
  const seen: Seen = []
  engine(on, seen)
  await $.session.start({ cwd: '/repo', surface: null, isInteractive: true })
  const r: any = await $.prompt.submit({ text: 'm:sonnet m:low rename foo to bar in utils' } as any)
  expect(r.text).toBe('rename foo to bar in utils')
  await step($, 1)
  expect(seen[0]).toEqual({ model: 'claude-sonnet-5-5', effort: 'low' })
})

test('a read-only helper agent gets a cheaper model; a set model is respected', { options: { mode: 'on' } }, async ($, on) => {
  const seen: Seen = []
  engine(on, seen)
  await $.session.start({ cwd: '/repo', surface: null, isInteractive: true })
  const read: any = await $.agent.spawn({ prompt: 'Find every file that reads the RETRY_LIMIT setting. Read-only, do not edit anything.', description: 'find retry config', subagentType: 'Explore' } as any)
  expect(read.model).not.toContain('opus')
  const pinned: any = await $.agent.spawn({ prompt: 'Find every file that reads RETRY_LIMIT. Read-only.', description: 'x', subagentType: 'Explore', model: 'opus' } as any)
  expect(pinned.model).toBe('opus')
})

test('/mancer status answers', async ($, on) => {
  engine(on, [])
  await $.session.start({ cwd: '/repo', surface: null, isInteractive: true })
  const r: any = await $.command.run({ command: 'mancer', args: 'status' } as any)
  expect(r.text).toContain('mode: watching (it shows its picks and changes nothing)')
})

test('the delegation policy is added only in on mode', { options: { mode: 'on' } }, async ($, on) => {
  on('prompt.compose', () => ({ sections: [] }))
  engine(on, [])
  await $.session.start({ cwd: '/repo', surface: null, isInteractive: true })
  const r = await $.prompt.compose({ model: 'claude-opus-5-5', promptModel: 'claude-opus-5-5', surfaces: [], tools: [], outputStyle: null, traits: [] } as any)
  expect(r.sections.some((s: any) => s.id === 'modelmancer:delegation')).toBe(true)
})

// MM-23: other plugins on prompt.compose. The test's own hooks are the engine; `prepend` loads a
// plugin above ModelMancer, `append` one beneath it.
const COMPOSE = { model: 'claude-opus-5-5', promptModel: 'claude-opus-5-5', surfaces: [], tools: [], outputStyle: null, traits: [] } as any

function core(on: any, contexts: unknown[][]) {
  on('session.start', (_: any, e: any) => ({ cwd: e.cwd }))
  on('prompt.compose', () => ({ sections: [{ id: 'intro', text: 'core intro', scope: 'shared' }, { id: 'env', text: 'core env', scope: 'session' }] }))
  on('prompt.submit', (_: any, e: any) => {
    contexts.push([...(e.context ?? [])])
    return { text: e.text, context: e.context }
  })
}

const above = {
  name: 'other-above',
  tier: 'prepend' as const,
  register(on: any) {
    on('prompt.compose', async (_: any, e: any, next: any) => {
      const r = await next(e)
      return { sections: [...r.sections, { id: 'other-above:notes', text: 'above', scope: 'session' }] }
    })
  },
}
const below = {
  name: 'other-below',
  tier: 'append' as const,
  register(on: any) {
    on('prompt.compose', async (_: any, e: any, next: any) => {
      const r = await next(e)
      // Its own section, and a stale copy of ModelMancer's (a second install, say).
      return { sections: [...r.sections, { id: 'other-below:notes', text: 'below', scope: 'session' }, { id: 'modelmancer:delegation', text: 'old policy', scope: 'session' }] }
    })
  },
}
const answersAlone = {
  name: 'other-alone',
  tier: 'prepend' as const,
  register(on: any) {
    // Answers the whole list itself and never calls next: nothing beneath it runs.
    on('prompt.compose', () => ({ sections: [{ id: 'other-alone:prompt', text: 'its own prompt', scope: 'shared' }] }))
  },
}

test('MM-23: plugins above and below on prompt.compose keep their sections; the policy is there once', { options: { mode: 'on' }, plugins: [above, below] }, async ($, on) => {
  const contexts: unknown[][] = []
  core(on, contexts)
  await $.session.start({ cwd: '/repo', surface: null, isInteractive: true })
  const r = await $.prompt.compose(COMPOSE)
  expect(r.sections.map((s: any) => s.id)).toEqual(['intro', 'env', 'other-below:notes', 'modelmancer:delegation', 'other-above:notes'])
  const ours = r.sections.filter((s: any) => s.id === 'modelmancer:delegation')
  expect(ours.length).toBe(1)
  expect(ours[0]!.text).toBe(DELEGATION_POLICY)
  expect(ours[0]!.scope).toBe('session')
  // The system prompt carries it, so it is not sent again beside the prompt.
  await $.prompt.submit({ text: 'Add a CSV export to the reports page with date filters' } as any)
  expect(contexts[0]!.some((x) => x === DELEGATION_POLICY)).toBe(false)
})

test('MM-23: a plugin above that answers prompt.compose alone: the policy goes with the prompt, once', { options: { mode: 'on' }, plugins: [answersAlone] }, async ($, on) => {
  const contexts: unknown[][] = []
  core(on, contexts)
  await $.session.start({ cwd: '/repo', surface: null, isInteractive: true })
  const r = await $.prompt.compose(COMPOSE)
  expect(r.sections.some((s: any) => s.id === 'modelmancer:delegation')).toBe(false) // the case that skipped the policy
  await $.prompt.submit({ text: 'Add a CSV export to the reports page with date filters' } as any)
  await $.prompt.submit({ text: 'Now add pagination to the reports API endpoint' } as any)
  expect(contexts[0]!.filter((x) => x === DELEGATION_POLICY).length).toBe(1)
  expect(contexts[1]!.some((x) => x === DELEGATION_POLICY)).toBe(false)
})

test('MM-23: in observe mode no policy is sent, whatever is installed', { plugins: [answersAlone] }, async ($, on) => {
  const contexts: unknown[][] = []
  core(on, contexts)
  await $.session.start({ cwd: '/repo', surface: null, isInteractive: true })
  await $.prompt.submit({ text: 'Add a CSV export to the reports page with date filters' } as any)
  expect(contexts[0]!.some((x) => x === DELEGATION_POLICY)).toBe(false)
})

// The engine composes a plugin's own `$.prompt.compose` without that plugin's hooks, so only the
// compose hook itself can tell whether the system prompt carries the policy. `hostPrompt` is a host
// that sends its own system prompt (the desktop app): prompt.compose never reaches ModelMancer.
function hostPrompt(on: any, contexts: unknown[][]) {
  on('session.start', (_: any, e: any) => ({ cwd: e.cwd }))
  on('session.compact', (_: any, e: any) => ({ messages: e.messages }))
  on('session.end', () => ({ sessionId: 's1' }))
  on('prompt.submit', (_: any, e: any) => {
    contexts.push([...(e.context ?? [])])
    return { text: e.text, context: e.context }
  })
}
const policyCount = (ctx: unknown[]) => ctx.filter((x) => x === DELEGATION_POLICY).length

test('a host that sends its own system prompt: the policy goes with the prompt once, and again after compaction and /clear', { options: { mode: 'on' } }, async ($, on) => {
  const contexts: unknown[][] = []
  hostPrompt(on, contexts)
  await $.session.start({ cwd: '/repo', surface: null, isInteractive: true })
  await $.prompt.submit({ text: 'Add a CSV export to the reports page with date filters' } as any)
  await $.prompt.submit({ text: 'Now add pagination to the reports API endpoint' } as any)
  expect(policyCount(contexts[0]!)).toBe(1)
  expect(policyCount(contexts[1]!)).toBe(0)
  await $.session.compact({ trigger: 'auto', messages: [{ role: 'user', text: 'earlier work', toolUses: [] }] } as any)
  await $.prompt.submit({ text: 'Then write the tests for the pagination' } as any)
  expect(policyCount(contexts[2]!)).toBe(1)
  await $.session.end({ reason: 'clear' } as any)
  await $.prompt.submit({ text: 'Add a CSV export to the invoices page' } as any)
  expect(policyCount(contexts[3]!)).toBe(1)
  const r: any = await $.command.run({ command: 'mancer', args: 'log' } as any)
  expect(r.text).toContain('has not carried the delegation policy')
  expect(r.text).not.toContain('another plugin')
})

test('once the system prompt carries the policy, compaction and /clear do not send it beside the prompt', { options: { mode: 'on' } }, async ($, on) => {
  const contexts: unknown[][] = []
  hostPrompt(on, contexts)
  on('prompt.compose', () => ({ sections: [{ id: 'intro', text: 'core intro', scope: 'shared' }] }))
  await $.session.start({ cwd: '/repo', surface: null, isInteractive: true })
  // The terminal renders the first system prompt after the first prompt is submitted: one copy
  // beside it then, rather than a first turn without the policy.
  await $.prompt.submit({ text: 'Add a CSV export to the reports page with date filters' } as any)
  expect(policyCount(contexts[0]!)).toBe(1)
  const r = await $.prompt.compose(COMPOSE)
  expect(r.sections.filter((s: any) => s.id === 'modelmancer:delegation').length).toBe(1)
  await $.session.compact({ trigger: 'auto', messages: [{ role: 'user', text: 'earlier work', toolUses: [] }] } as any)
  await $.prompt.submit({ text: 'Now add pagination to the reports API endpoint' } as any)
  await $.session.end({ reason: 'clear' } as any)
  await $.prompt.submit({ text: 'Add a CSV export to the invoices page' } as any)
  expect(policyCount(contexts[1]!)).toBe(0)
  expect(policyCount(contexts[2]!)).toBe(0)
})

test('a /context measurement or a teammate render does not count as carrying the policy', { options: { mode: 'on' } }, async ($, on) => {
  const contexts: unknown[][] = []
  hostPrompt(on, contexts)
  on('prompt.compose', () => ({ sections: [{ id: 'intro', text: 'core intro', scope: 'shared' }] }))
  await $.session.start({ cwd: '/repo', surface: null, isInteractive: true })
  await $.prompt.compose({ ...COMPOSE, traits: ['analysis'] })
  await $.prompt.compose({ ...COMPOSE, traits: ['teammate'] })
  await $.prompt.submit({ text: 'Add a CSV export to the reports page with date filters' } as any)
  expect(policyCount(contexts[0]!)).toBe(1)
})

test('risk reminders are attached on the way down, so they reach the model', { options: { mode: 'on' } }, async ($, on) => {
  const contexts: unknown[][] = []
  core(on, contexts)
  await $.session.start({ cwd: '/repo', surface: null, isInteractive: true })
  await $.prompt.submit({ text: 'Write the data migration that splits the orders.address column' } as any)
  expect(contexts[0]!.some((x) => typeof x === 'string' && x.includes('reminder for this migration'))).toBe(true)
})


test('second opinion (when enabled) re-plans an unsure task', { options: { mode: 'on', secondOpinion: true } }, async ($, on) => {
  const seen: Seen = []
  engine(on, seen)
  let asked = 0
  on('model.complete', () => {
    asked++
    return { value: { isAnswered: true, text: '{"kind":"architecture","sensitive":false}', usage: { input_tokens: 50, output_tokens: 10, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }, model: 'claude-haiku-5-5' } }
  })
  await $.session.start({ cwd: '/repo', surface: null, isInteractive: true })
  await $.prompt.submit({ text: 'Please take a look at the thing we talked about yesterday and sort out what makes sense for the next steps', origin: { kind: 'composer' } } as any)
  await step($, 1)
  expect(asked).toBe(1)
  expect(['high', 'xhigh']).toContain(seen[0]!.effort as string)
})

test('fails open: a broken store never blocks the conversation', { options: { mode: 'on' } }, async ($, on) => {
  const seen: Seen = []
  engine(on, seen)
  on('store.get', () => {
    throw new Error('disk on fire')
  })
  on('store.set', () => {
    throw new Error('disk on fire')
  })
  await $.session.start({ cwd: '/repo', surface: null, isInteractive: true })
  await $.prompt.submit({ text: 'Write the database migration that adds an index to orders' } as any)
  await step($, 1)
  expect(seen.length).toBe(1)
  expect(typeof seen[0]!.model).toBe('string')
})

test('a session that ends keeps the open task as a receipt', async ($, on) => {
  const seen: Seen = []
  engine(on, seen)
  on('session.end', () => ({ sessionId: 's1' }))
  await $.session.start({ cwd: '/repo', surface: null, isInteractive: false })
  await $.prompt.submit({ text: 'Refactor the entire billing module' } as any)
  await step($, 1)
  const before: any = await $.command.run({ command: 'mancer', args: 'receipt' } as any)
  expect(before.text).toContain('No finished tasks')
  await $.session.end({ reason: 'prompt_input_exit' } as any)
  const after: any = await $.command.run({ command: 'mancer', args: 'receipt' } as any)
  expect(after.text).not.toContain('No finished tasks')
  // Each receipt shows its tokens and cost (the first one included): Claude Code always sees them.
  expect(after.text).toContain('at API prices')
  expect(after.text).not.toContain('tokens and cost not known')
})

test('$.mancer: classify gives labels only, and every call is safe without a session', async () => {
  // The test kit does not build engine nouns: call the interface the engine would expose.
  const m = mancerNoun()
  expect(await m.classify({ text: 'Migrate the entire billing module to the new API' })).toMatchObject({ size: 'large' })
  expect(await m.classify({ text: 'rename foo to bar in utils.ts' })).toMatchObject({ category: 'small-edit', size: 'small' })
  expect(await m.setDefaults({ defaults: { schema: 9 } })).toEqual({ accepted: false })
  expect(await m.setPeers({ learned: 'nope' as any })).toEqual({ accepted: 0 })
})

test('share preview includes the outcomes `modelmancer record` saved, read from $MODELMANCER_HOME', async ($, on) => {
  engine(on, [])
  const read: string[] = []
  on('env.get', (_: any, e: any) => ({ value: e.name === 'MODELMANCER_HOME' ? '/home/me/.mm' : undefined }))
  on('fs.read', (_: any, e: any) => {
    read.push(e.path)
    if (e.path === '/home/me/.mm/outcomes.json') return { value: JSON.stringify({ version: 1, cells: { 'openai/gpt-6.2-sol/high': { coding: { success: 9, escalation: 0, failure: 1 } } } }) }
    throw new Error('not found')
  })
  await $.session.start({ cwd: '/repo', surface: null, isInteractive: true })
  expect(read).not.toContain('/home/me/.mm/outcomes.json') // not sharing: not read at start
  const r: any = await $.command.run({ command: 'mancer', args: 'share preview' } as any)
  expect(read).toContain('/home/me/.mm/outcomes.json')
  expect(r.text).toContain('"openai/gpt-6.2-sol/high"')
})

// ---------------------------------------------------------------------------------------------
// Splitting, nudges, advice and lessons through the adapter

const SPLITTABLE = 'Find every place that reads the RETRY_LIMIT setting across the whole repo, then refactor the retry logic across the services to use the new config module and update the tests'

test('a split suggestion goes beside the prompt in on mode only; observe mode only logs it', { options: { mode: 'on' } }, async ($, on) => {
  const contexts: unknown[][] = []
  core(on, contexts)
  await $.session.start({ cwd: '/repo', surface: null, isInteractive: true })
  await $.prompt.submit({ text: SPLITTABLE } as any)
  expect(contexts[0]!.some((x) => String(x).startsWith('ModelMancer split suggestion'))).toBe(true)
  await $.command.run({ command: 'mancer', args: 'observe' } as any)
  await $.prompt.submit({ text: SPLITTABLE.replace('RETRY_LIMIT', 'TIMEOUT_MS') } as any)
  expect(contexts[1]!.some((x) => String(x).startsWith('ModelMancer split suggestion'))).toBe(false)
  const log: any = await $.command.run({ command: 'mancer', args: 'log' } as any)
  expect(log.text).toContain('split: suggested split: search/read')
  expect(log.text).toContain('split: would suggest split: search/read')
})

test('a long read-only streak in the main conversation gets a nudge beside a tool result, and another at twice as many steps', { options: { mode: 'on' } }, async ($, on) => {
  engine(on, [])
  on('tool.call', (_: any, e: any): any => ({ ref: 1, result: {}, text: e.tool === 'Bash' ? 'x'.repeat(60_000) : 'ok', isError: false, ...(e.tool === 'Read' ? { isReadOnly: true } : {}) }))
  await $.session.start({ cwd: '/repo', surface: null, isInteractive: true })
  await $.prompt.submit({ text: SPLITTABLE } as any)
  await step($, 1)
  const contexts: string[][] = []
  for (let i = 0; i < 14; i++) {
    const r: any = await $.tool.call({ tool: 'Read', file_path: `/repo/src/f${i}.ts`, tool_use_id: `r${i}` } as any)
    contexts.push([...(r.context ?? [])])
  }
  expect(contexts.flat().filter((c) => c.includes('read-only steps in a row')).map((c) => Number(/(\d+) read-only/.exec(c)![1]))).toEqual([6, 12])
  const big: any = await $.tool.call({ tool: 'Bash', command: 'npm test', tool_use_id: 'b1' } as any)
  expect((big.context ?? []).join(' ')).toContain('k tokens')
})

test('lessons are kept for a learner and /mancer forget clears them', { options: { mode: 'on' } }, async ($, on) => {
  engine(on, [])
  await $.session.start({ cwd: '/repo', surface: null, isInteractive: true })
  await $.prompt.submit({ text: 'add a dark mode toggle to the settings page' } as any)
  await step($, 1)
  await $.prompt.submit({ text: 'now write the release notes for version 2 of the app' } as any)
  const status: any = await $.command.run({ command: 'mancer', args: 'status' } as any)
  expect(status.text).toContain('learning: built in · 1 lesson kept on this computer')
  // forget asks first, then clears.
  const ask: any = await $.command.run({ command: 'mancer', args: 'forget' } as any)
  expect(ask.text).toContain('To go ahead: /mancer forget yes')
  expect(((await $.command.run({ command: 'mancer', args: 'status' } as any)) as any).text).toContain('1 lesson kept')
  const done: any = await $.command.run({ command: 'mancer', args: 'forget yes' } as any)
  expect(done.text).toContain('It starts again from its built-in picks')
  const after: any = await $.command.run({ command: 'mancer', args: 'status' } as any)
  expect(after.text).toContain('0 lessons kept')
  const again: any = await $.command.run({ command: 'mancer', args: 'forget' } as any)
  expect(again.text).toContain('Nothing to forget')
})

test('$.mancer: lessons and advice are safe without a session', async () => {
  // The test kit does not build engine nouns and loads its own copy of the plugin; this copy has no session.
  const m = mancerNoun()
  expect(await m.lessons()).toEqual([])
  expect(await m.setAdvice({ advice: null })).toEqual({ accepted: false })
  expect(await m.setTeamRules({ rules: null })).toEqual({ accepted: false })
  expect(await m.setTeamRules({ rules: { version: 1, rules: [] } })).toEqual({ accepted: false })
})

test('helper agents started and reported through the adapter count towards the task, with their cost', { options: { mode: 'on' } }, async ($, on) => {
  engine(on, [])
  on('tool.call', (): any => ({ ref: 1, result: {}, text: 'found 3 places', isError: false }))
  await $.session.start({ cwd: '/repo', surface: null, isInteractive: true })
  await $.prompt.submit({ text: SPLITTABLE } as any)
  await step($, 1)
  await $.agent.spawn({ prompt: 'Find every file that reads RETRY_LIMIT. Read-only, do not edit anything.', description: 'find', subagentType: 'Explore', tool_use_id: 'tu9' } as any)
  const helperStep = $.turn.step({ turnId: 'h1', index: 0, model: 'claude-sonnet-5-5', effort: 'medium', messageCount: 1, agentId: 'a1' } as any)
  for await (const _ of helperStep) {
    // drain
  }
  await $.tool.call({ tool: 'Agent', prompt: 'x', tool_use_id: 'tu9' } as any)
  await $.prompt.submit({ text: 'now write the release notes for version 2 of the app' } as any)
  const log: any = await $.command.run({ command: 'mancer', args: 'log' } as any)
  expect(log.text).toMatch(/task: \w+ · .* · 1 helper/)
  const receipt: any = await $.command.run({ command: 'mancer', args: 'receipt 1' } as any)
  expect(receipt.text).toContain('helper agents: ≈')
})

test('parallel sessions: a save keeps what another session saved meanwhile', async ($, on) => {
  const seen: Seen = []
  engine(on, seen)
  on('session.end', () => ({ sessionId: 's1' }))
  let stored: any
  let version = 0
  // A store as Claude Code keeps it: versioned reads and conditional writes where asked for.
  on('store.get', (_: any, e: any) => {
    const value = e.key === 'persisted' ? stored : undefined
    // A versioned read's version rides beside the value, as Claude Code answers it.
    return e.isVersioned ? { value, version } : { value }
  })
  on('store.set', (_: any, e: any): any => {
    if (e.key === 'persisted' && (e.ifVersion === undefined || e.ifVersion === version)) {
      stored = JSON.parse(JSON.stringify(e.value))
      version += 1
      return { value: e.ifVersion === undefined ? undefined : { isSet: true, version } }
    }
    return { value: e.ifVersion === undefined ? undefined : { isSet: e.key !== 'persisted', version } }
  })
  await $.session.start({ cwd: '/repo', surface: null, isInteractive: false })
  await $.prompt.submit({ text: 'Refactor the entire billing module' } as any)
  await step($, 1)
  // Another session saves its own finished task in the meantime.
  const other = { id: 99, repo: 'other-repo', category: 'writing', endedAt: 5, outcome: 'good', usage: { usd: 0.1, requests: 2 } }
  stored = { ...(stored ?? {}), learned: stored?.learned ?? { version: 1, starts: {}, vocab: {} }, receipts: [...(stored?.receipts ?? []), other] }
  version += 1
  await $.session.end({ reason: 'prompt_input_exit' } as any)
  const repos = (stored.receipts as { repo: string }[]).map((r) => r.repo)
  expect(repos).toContain('other-repo')
  expect(repos.filter((r) => r !== 'other-repo').length).toBe(1)
})

test('parallel sessions: a conditional write that misses is retried on the newer copy, keeping both sessions\' receipts', async ($, on) => {
  engine(on, [])
  on('session.end', () => ({ sessionId: 's1' }))
  let stored: any
  let version = 0
  let rejected = 0
  let conditional = 0
  const other = { id: 99, repo: 'other-repo', category: 'writing', endedAt: 5, outcome: 'good', usage: { usd: 0.1, requests: 2 } }
  // Versioned reads; the first conditional write loses a race with another session's write.
  on('store.get', (_: any, e: any) => ({ value: e.key === 'persisted' ? stored : undefined, version }))
  on('store.set', (_: any, e: any): any => {
    if (e.key !== 'persisted') return { value: undefined }
    if (e.ifVersion !== undefined) conditional++
    if (e.ifVersion !== undefined && rejected === 0) {
      rejected++
      stored = { ...(stored ?? {}), learned: stored?.learned ?? { version: 1, starts: {}, vocab: {} }, receipts: [...(stored?.receipts ?? []), other] }
      version += 1
      return { value: { isSet: false, version } }
    }
    if (e.ifVersion !== undefined && e.ifVersion !== version) return { value: { isSet: false, version } }
    stored = JSON.parse(JSON.stringify(e.value))
    version += 1
    return { value: e.ifVersion === undefined ? undefined : { isSet: true, version } }
  })
  await $.session.start({ cwd: '/repo', surface: null, isInteractive: false })
  await $.prompt.submit({ text: 'Refactor the entire billing module' } as any)
  await step($, 1)
  await $.session.end({ reason: 'prompt_input_exit' } as any)
  // Claude Code versions without versioned stores (2.1.327) never send a conditional write: there
  // the save is a plain read then write, and only the newer engines reach the retry.
  const repos = (stored.receipts as { repo: string }[]).map((r) => r.repo)
  expect(repos.filter((r) => r !== 'other-repo').length).toBe(1)
  if (conditional) {
    expect([rejected, conditional]).toEqual([1, 2])
    expect(repos).toContain('other-repo')
  }
})

// --- Outcomes found later (tests/outcomes.test.ts has the engine side) ------------------------

/** A store as Claude Code keeps it, seeded with `seed`; `get()` reads what the plugin saved. */
function store(on: any, seed?: unknown) {
  let stored: any = seed
  on('session.end', () => ({ sessionId: 's1' }))
  on('store.get', (_: any, e: any) => (e.isVersioned ? { value: e.key === 'persisted' ? stored : undefined, version: 1 } : { value: e.key === 'persisted' ? stored : undefined }))
  on('store.set', (_: any, e: any): any => {
    if (e.key === 'persisted') stored = JSON.parse(JSON.stringify(e.value))
    return { value: e.ifVersion === undefined ? undefined : { isSet: true, version: 1 } }
  })
  return { get: () => stored }
}

test('a finished task keeps the files it changed, for this repository, to notice later rework', { options: { mode: 'on' } }, async ($, on) => {
  engine(on, [])
  on('tool.call', (): any => ({ ref: 1, result: {}, text: 'ok', isError: false }))
  const s = store(on)
  await $.session.start({ cwd: '/repo', surface: null, isInteractive: true })
  await $.prompt.submit({ text: 'add a payment retry button to the checkout page' } as any)
  await step($, 1)
  await $.tool.call({ tool: 'Edit', file_path: '/repo/src/checkout/pay.ts', old_string: 'a', new_string: 'b' } as any)
  await $.prompt.submit({ text: 'now write the release notes for version 2 of the app' } as any)
  await $.session.end({ reason: 'prompt_input_exit' } as any)
  const recent = s.get().recent as { files: string[]; repo: string }[]
  expect(recent.length).toBe(1)
  expect(recent[0]!.files).toEqual(['src/checkout/pay.ts'])
  expect(recent[0]!.repo).toBe(s.get().receipts[0].repo)
})

test('a fix in a later session marks the earlier task bad once, and its start level hears of it', { options: { mode: 'on' } }, async ($, on) => {
  engine(on, [])
  on('tool.call', (): any => ({ ref: 1, result: {}, text: 'ok', isError: false }))
  const endedAt = Date.now() - 20 * 3600_000
  const usage = { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, usd: 0.4, requests: 12 }
  const receipt = { id: 7, category: 'coding', reasons: [], chosen: 'opus high', rival: null, usage, escalations: 0, outcome: 'good', quotaUsed: null, startedAt: endedAt - 600_000, endedAt, repo: 'repo' }
  const ref = { id: 7, category: 'coding', shift: 0, size: 'medium', files: ['src/checkout/pay.ts'], endedAt, risky: false, repo: 'repo' }
  const s = store(on, { receipts: [receipt], recent: [ref], learned: { version: 1, starts: {}, vocab: {}, vocabUpdates: 0 } })
  await $.session.start({ cwd: '/repo', surface: null, isInteractive: true })
  await $.prompt.submit({ text: 'the payment retry button is broken, fix it' } as any)
  await step($, 1)
  await $.tool.call({ tool: 'Edit', file_path: '/repo/src/checkout/pay.ts', old_string: 'a', new_string: 'b' } as any)
  await $.session.end({ reason: 'prompt_input_exit' } as any)
  const saved = s.get()
  expect(saved.receipts.find((r: any) => r.id === 7 && r.endedAt === endedAt).outcome).toBe('bad')
  expect(saved.learned.starts['repo|coding'].byShift['0'].bad).toBe(1)
  // Counted once: the earlier task is no longer kept for rework.
  expect(saved.recent.some((r: any) => r.id === 7 && r.endedAt === endedAt)).toBe(false)
  const log: any = await $.command.run({ command: 'mancer', args: 'log' } as any)
  expect(log.text).toContain('fixed again: task')
})

test('a big app job: the note to hand it over, and the helper runs at the effort its model was picked for', { options: { mode: 'on' } }, async ($, on) => {
  const seen: Seen = []
  const contexts: unknown[][] = []
  on('session.start', (_: any, e: any) => ({ cwd: e.cwd }))
  on('prompt.submit', (_: any, e: any) => (contexts.push([...(e.context ?? [])]), { text: e.text }))
  on('turn.step', async function* (_: any, e: any) {
    seen.push({ model: e.model, effort: e.effort })
    return { turnId: e.turnId, index: e.index, answer: '', toolUses: [], stopReason: 'end_turn', usage: { input_tokens: 2000, output_tokens: 800, cache_read_input_tokens: 1000, cache_creation_input_tokens: 0, model: e.model } }
  })
  on('agent.spawn', (_: any, e: any) => ({ model: e.model ?? 'inherit', agentId: 'a1', prompt: e.prompt }))
  on('agent.list', () => ({ value: [{ id: 'a1', type: 'general-purpose' }] }) as any)
  await $.session.start({ cwd: '/repo', surface: null, isInteractive: true })
  await $.prompt.submit({ text: 'label every ticket in the Jira backlog by product area' } as any)
  expect(contexts[0]!.some((x) => String(x).includes('App work:'))).toBe(true)
  const h: any = await $.agent.spawn({ prompt: 'App work: in Jira, label tickets A-1 to A-40 by product area. Leave closed ones alone.', description: 'label', subagentType: 'general-purpose', tool_use_id: 'tu1' } as any)
  expect(h.model).toContain('sonnet')
  const helper = $.turn.step({ turnId: 'h1', index: 0, model: 'claude-sonnet-5-5', effort: 'medium', messageCount: 1, agentId: 'a1' } as any)
  for await (const _ of helper) {
    // drain
  }
  expect(seen[seen.length - 1]).toEqual({ model: 'claude-sonnet-5-5', effort: 'xhigh' })
  // Another helper keeps the effort Claude Code gives it.
  const other = $.turn.step({ turnId: 'h2', index: 0, model: 'claude-sonnet-5-5', effort: 'medium', messageCount: 1, agentId: 'zz' } as any)
  for await (const _ of other) {
    // drain
  }
  expect(seen[seen.length - 1]!.effort).toBe('medium')
})

test('helpers run at the effort picked for their job; one with its own effort, another model or no level keeps what it has', { options: { mode: 'on' } }, async ($, on) => {
  const seen: Seen = []
  on('session.start', (_: any, e: any) => ({ cwd: e.cwd }))
  on('prompt.submit', (_: any, e: any) => ({ text: e.text }))
  on('turn.step', async function* (_: any, e: any) {
    seen.push({ model: e.model, effort: e.effort })
    return { turnId: e.turnId, index: e.index, answer: '', toolUses: [], stopReason: 'end_turn', usage: { input_tokens: 2000, output_tokens: 800, cache_read_input_tokens: 1000, cache_creation_input_tokens: 0, model: e.model } }
  })
  let n = 0
  on('agent.spawn', (_: any, e: any) => ({ model: e.model ?? 'inherit', agentId: `h${++n}`, prompt: e.prompt }))
  let listed = 0
  const ids = ['h1', 'h2', 'h4', 'h5']
  on('agent.list', () => (listed++, { value: ids.map((id) => ({ id, type: 'x', ...(id === 'h2' ? { effort: 'low' } : {}) })) }) as any)
  await $.session.start({ cwd: '/repo', surface: null, isInteractive: true })
  await $.prompt.submit({ text: 'add a dark mode toggle to the settings page' } as any)
  const spawn = (prompt: string, more = {}) => $.agent.spawn({ prompt, description: 'x', subagentType: 'general-purpose', tool_use_id: `tu${n + 1}`, ...more } as any) as Promise<any>
  const ask = async (agentId: string, model: string, effort: unknown) => {
    for await (const _ of $.turn.step({ turnId: agentId, index: 0, model, effort, messageCount: 1, agentId } as any)) {
      // drain
    }
    return seen[seen.length - 1]!.effort
  }
  const read = 'Find every file that imports the settings store. Read only.'
  const h1 = await spawn(read)
  expect(h1.model).toContain('sonnet')
  expect(await ask('h1', h1.model, 'xhigh')).toBe('medium')
  expect(await ask('h1', h1.model, 'xhigh')).toBe('medium')
  expect(listed).toBe(1)
  // Its definition or the call set an effort.
  await spawn(read)
  expect(await ask('h2', h1.model, 'low')).toBe('low')
  // Never listed: stays.
  await spawn(read)
  for (let i = 0; i < 4; i++) expect(await ask('h3', h1.model, 'xhigh')).toBe('xhigh')
  // A workflow's, forced to another model, or a request without a level.
  await spawn(read, { workflow: { runId: 'wf_1', agentIndex: 1 } })
  expect(await ask('h4', h1.model, 'xhigh')).toBe('xhigh')
  await spawn(read)
  expect(await ask('h5', 'claude-opus-5-5', 'xhigh')).toBe('xhigh')
  expect(await ask('h5', h1.model, undefined)).toBeUndefined()
  expect(await ask('h5', h1.model, 'xhigh')).toBe('medium')
  // Listed a request later: from then on.
  await spawn(read)
  expect(await ask('h6', h1.model, 'xhigh')).toBe('xhigh')
  ids.push('h6')
  expect(await ask('h6', h1.model, 'xhigh')).toBe('medium')
})

test('an agent with a model of its own keeps it, wherever it is defined; the others get a pick', { options: { mode: 'on' } }, async ($, on) => {
  const agent = (name: string, model = '') => `---\nname: ${name}\ndescription: x\n${model}---\nFind.\n`
  const disk: Record<string, string> = {
    '/repo/.claude/agents/any.md': agent('opus-scout', 'model: opus\n'),
    '/repo/.claude/agents/sub/n.md': agent('plain-scout'),
    '/repo/.claude/agents/i.md': agent('inherits', 'model: inherit\n'),
    '/repo/.claude/agents/e.md': agent('Explore', 'model: opus\n'),
    '/home/me/.claude/agents/mine.md': agent('mine', 'model: haiku\n'),
    '/home/me/.claude/plugins/installed_plugins.json': JSON.stringify({ plugins: { 'kit@shop': [{ installPath: '/cache/kit/1' }], 'local@folder': [{ installPath: '/cache/old' }] } }),
    '/home/me/.claude/plugins/known_marketplaces.json': JSON.stringify({ folder: { source: { source: 'directory' }, installLocation: '/market' } }),
    '/cache/kit/1/agents/deep/audit.md': '---\ndescription: x\nmodel: opus\n---\nAudit.\n',
    '/cache/kit/1/agents/plain.md': agent('plain'),
    '/cache/old/agents/a.md': agent('a'),
    '/market/.claude-plugin/marketplace.json': JSON.stringify({ plugins: [{ name: 'local', source: './plugins/local' }, { name: 'up', source: '../market/plugins/up' }] }),
    '/market/plugins/local/.claude-plugin/plugin.json': JSON.stringify({ name: 'local', agents: ['./extra/a.md'] }),
    '/market/plugins/local/extra/a.md': agent('a', 'model: opus\n'),
    '/market/plugins/up/agents/u.md': agent('u', 'model: opus\n'),
    '/home/me/.claude/plugins/synced/org/team/agents/t.md': agent('t', 'model: opus\n'),
  }
  const vars: Record<string, string> = { HOME: '/home/me' }
  on('env.get', (_: any, e: any) => ({ value: vars[e.name] }) as any)
  on('fs.read', (_: any, e: any) => {
    if (disk[e.path] === undefined) throw new Error('no such file')
    return { value: disk[e.path] } as any
  })
  let lists = 0
  on('fs.list', (_: any, e: any) => {
    lists++
    // Folders without end, as in a very big tree.
    if (e.path.startsWith('/big/')) return { value: Array.from({ length: 6 }, (_x, i) => ({ name: `d${i}`, kind: 'dir', size: 0, mtimeMs: 0, isLink: false })) } as any
    const names = new Map<string, string>()
    for (const p of Object.keys(disk)) if (p.startsWith(`${e.path}/`)) {
      const rest = p.slice(e.path.length + 1).split('/')
      names.set(rest[0]!, rest.length > 1 ? 'dir' : 'file')
    }
    if (!names.size) throw new Error('no such folder')
    return { value: [...names].map(([name, kind]) => ({ name, kind, size: 1, mtimeMs: 0, isLink: false })) } as any
  })
  on('session.repo', () => ({ value: { root: '/repo', name: 'repo' } }) as any)
  on('session.start', (_: any, e: any) => ({ cwd: e.cwd }))
  on('prompt.submit', (_: any, e: any) => ({ text: e.text }))
  on('agent.spawn', (_: any, e: any) => ({ model: e.model ?? 'own', agentId: 'a', prompt: e.prompt }))
  await $.session.start({ cwd: '/repo/src', surface: null, isInteractive: true })
  await $.prompt.submit({ text: 'add a dark mode toggle to the settings page' } as any)
  let n = 0
  const run = async (subagentType: string, plugin: string) => ((await $.agent.spawn({ prompt: 'Find every file that imports the settings store. Read only.', description: 'x', subagentType, provider: { plugin, tier: plugin === 'engine' ? 'core' : 'user' }, tool_use_id: `t${++n}` } as any)) as any).model
  const root = await run('opus-scout', 'project')
  expect(root).toBe('own')
  expect(await run('Explore', 'project')).toBe('own')
  expect(await run('mine', 'user')).toBe('own')
  expect(await run('kit:deep:audit', 'kit@shop')).toBe('own')
  expect(await run('local:a', 'local@folder')).toBe('own')
  expect(await run('team:t', 'team@synced')).toBe('own')
  // Nowhere to read it: left as it is.
  expect(await run('cli-scout', 'flag')).toBe('own')
  expect(await run('x:y', 'x@inline')).toBe('own')
  expect(await run('up:u', 'up@folder')).toBe('own')
  // No model of their own.
  for (const [type, from] of [['plain-scout', 'project'], ['inherits', 'project'], ['kit:plain', 'kit@shop'], ['Explore', 'engine'], ['general-purpose', 'engine']] as const) expect(await run(type, from)).toContain('sonnet')
  const log: any = await $.command.run({ command: 'mancer', args: 'log' } as any)
  for (const [type, model] of [['opus-scout', 'opus'], ['Explore', 'opus'], ['mine', 'haiku'], ['kit:deep:audit', 'opus'], ['local:a', 'opus'], ['team:t', 'opus']]) expect(log.text).toContain(`${type} keeps its own model (${model})`)
  for (const type of ['cli-scout', 'x:y', 'up:u']) expect(log.text).toContain(`${type} left as it is`)
  // Claude Code's own small helpers keep the model they come with.
  for (const type of ['claude-code-guide', 'web-fetch', 'statusline-setup']) expect(await run(type, 'engine')).toBe('own')
  // One model for all helpers, set by the person: Explore does not follow it, unless it is forced.
  vars.CLAUDE_CODE_SUBAGENT_MODEL = 'opus'
  expect(await run('general-purpose', 'engine')).toBe('own')
  expect(await run('plain-scout', 'project')).toBe('own')
  expect(await run('Explore', 'engine')).toContain('sonnet')
  // `inherit` in the definition comes before it.
  expect(await run('inherits', 'project')).toContain('sonnet')
  // Helpers started together share one read, and a folder without end is read only so far.
  lists = 0
  vars.CLAUDE_CONFIG_DIR = '/big'
  expect(await Promise.all(Array.from({ length: 10 }, () => run('mine', 'user')))).toEqual(Array(10).fill('own'))
  expect(lists).toBeGreaterThan(50)
  expect(lists).toBeLessThan(101)
  vars.CLAUDE_CODE_SUBAGENT_MODEL_FORCE = '1'
  expect(await run('Explore', 'engine')).toBe('own')
})

for (const known of [true, false]) test(`a Sonnet user's first question stays on Sonnet (${known ? 'the app says the model' : 'known from the first request'})`, { options: { mode: 'on' } }, async ($, on) => {
  const seen: Seen = []
  engine(on, seen)
  if (known) on('session.model', () => ({ value: 'claude-sonnet-5-5' }))
  await $.session.start({ cwd: '/repo', surface: null, isInteractive: true })
  await $.prompt.submit({ text: 'Where is the retry limit set? Name the file.' } as any)
  await step($, 1, 'claude-sonnet-5-5', 'high')
  expect(seen).toEqual([{ model: 'claude-sonnet-5-5', effort: 'high' }])
})
