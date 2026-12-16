// Parity with Claude Code (docs/PARITY.md): the other tools run the plugin's own logic wherever they can.
// Invented prompts only. Nothing here reaches the network or writes ~/.modelmancer.

import { expect, test } from 'claude-code/testing'
import { opinionModel } from '../core/second'
import { finishOpen, learnFinished, newConversation, onCommand, onUsage, onUserText, pickTask, finishedRecords, type Settings } from '../adapters/engine'
import { createAdapter, type IO } from '../adapters/opencode/adapter'
import { createProxy, DEFAULT_PROXY } from '../proxy/handler'
import { emptyLearned, type Learned, recordOutcome, shiftFor } from '../core/learn'
import { EFFORTS, TIERS } from '../core/models'
import { PROVIDER_IDS, PROVIDER_TABLES, type ProviderId } from '../core/providers'

const NOW = Date.parse('2026-12-14T12:00:00Z')
const REPO = { name: 'app', files: null, teamRules: null }
const base = (provider: ProviderId, over: Partial<Settings> = {}): Settings => ({ tool: 'opencode', provider, mode: 'on', floor: 'haiku', effort: null, fable: 'credits', repo: REPO, rand: () => 0.5, outcomes: null, only: null, ...over })
const CODING = 'add a dark mode toggle to the settings page'
const rank = (need: string) => {
  const [t, e] = need.split(' ')
  return TIERS.indexOf(t as any) * 10 + EFFORTS.indexOf(e as any)
}
/** A start learned one level up for coding in this repository: twelve coding tasks went badly. */
function wentBadly(n = 12): Learned {
  let l = emptyLearned()
  for (let i = 0; i < n; i++) l = recordOutcome(l, 'app', 'coding', 0, 'bad', 0.1, false, NOW - (n - i) * 1000)
  return l
}

test('Claude picks start where outcomes taught them to, as in Claude Code; other providers keep their own learning', () => {
  const learned = wentBadly()
  expect(shiftFor(learned, 'app', 'coding')!.shift).toBe(1)
  const plain = pickTask(CODING, base('anthropic'), NOW)!
  const taught = pickTask(CODING, base('anthropic', { learned }), NOW)!
  expect(rank(taught.need)).toBeGreaterThan(rank(plain.need))
  expect(taught.learn).toEqual({ level: 1, seed: 1, risky: false })
  // Another repository has learned nothing.
  expect(pickTask(CODING, base('anthropic', { learned, repo: { ...REPO, name: 'other' } }), NOW)!.need).toBe(plain.need)
  // Other providers learn per model and effort (Settings.outcomes): the start shift would count the same tasks twice.
  for (const p of ['openai', 'google'] as ProviderId[]) {
    expect(pickTask(CODING, base(p, { learned }), NOW)).toEqual(pickTask(CODING, base(p), NOW))
    expect(pickTask(CODING, base(p, { learned }), NOW)!.learn).toBeUndefined()
  }
})

/** A finished task in a conversation: n requests, then the person's words. */
function finished(provider: ProviderId, words: string, requests: number, st = base(provider)) {
  let c = onUserText(newConversation(provider), CODING, st, NOW).conversation
  for (let i = 0; i < requests; i++) c = onUsage(c, null, { input: 1000, output: 100, cacheRead: 0, cacheWrite: 0 })
  if (words === 'tests pass') c = onCommand(c, 'npm test', false)
  else if (words === 'commit only') c = onCommand(c, 'git commit -m x', false)
  else if (words) c = onUserText(c, words, st, NOW + 1).conversation
  return finishOpen(c).finished!
}

test('a finished Claude task teaches its start exactly as the plugin records it; short, unknown and other-provider tasks do not', () => {
  const st = base('anthropic')
  const bad = finished('anthropic', 'm:bad too weak', 9)
  const { receipt } = finishedRecords(bad, st, NOW + 2)
  const l = learnFinished(bad, receipt, st, emptyLearned(), NOW + 2)!
  expect(l.starts['app|coding']!.byShift['0']).toMatchObject({ n: 1, bad: 1 })
  // A bad short turn still counts (quality first); a good one teaches no cheaper start.
  const shortBad = finished('anthropic', 'm:bad too weak', 2)
  expect(learnFinished(shortBad, finishedRecords(shortBad, st, NOW).receipt, st, emptyLearned(), NOW)).not.toBeNull()
  const shortGood = finished('anthropic', 'tests pass', 2)
  expect(learnFinished(shortGood, finishedRecords(shortGood, st, NOW).receipt, st, emptyLearned(), NOW)).toBeNull()
  // A good result backed only by a commit counts half, as the plugin's `weak` receipts do.
  const weak = finished('anthropic', 'commit only', 9)
  expect(learnFinished(weak, finishedRecords(weak, st, NOW).receipt, st, emptyLearned(), NOW)!.starts['app|coding']!.byShift['0']!.good).toBe(0.5)
  const strong = finished('anthropic', 'tests pass', 9)
  expect(learnFinished(strong, finishedRecords(strong, st, NOW).receipt, st, emptyLearned(), NOW)!.starts['app|coding']!.byShift['0']!.good).toBe(1)
  // No outcome known, or another provider: nothing.
  const quiet = finished('anthropic', '', 9)
  expect(learnFinished(quiet, finishedRecords(quiet, st, NOW).receipt, st, emptyLearned(), NOW)).toBeNull()
  const gpt = finished('openai', 'm:bad too weak', 9)
  expect(learnFinished(gpt, finishedRecords(gpt, base('openai'), NOW).receipt, base('openai'), emptyLearned(), NOW)).toBeNull()
})

test('OpenCode: a finished Claude task updates the learned starts (mode on only)', async () => {
  for (const mode of ['on', 'observe']) {
    const hooks: Record<string, (ev: any) => unknown> = {}
    const ctx: any = {
      session: { hook: async (name: string, cb: any) => ((hooks[name] = cb), { dispose: async () => {} }), get: async () => ({ data: {} }) },
      model: { list: async () => ({ data: [{ id: 'claude-sonnet-5-5', providerID: 'anthropic', enabled: true, variants: [{ id: 'low' }, { id: 'medium' }, { id: 'high' }] }, { id: 'claude-opus-5-5', providerID: 'anthropic', enabled: true, variants: [{ id: 'low' }, { id: 'medium' }, { id: 'high' }, { id: 'xhigh' }, { id: 'max' }] }, { id: 'claude-haiku-5-5', providerID: 'anthropic', enabled: true, variants: [{ id: 'low' }, { id: 'medium' }, { id: 'high' }] }] }) },
      tool: { hook: async (name: string, cb: any) => ((hooks[`tool.${name}`] = cb), { dispose: async () => {} }) },
      event: { subscribe: () => ({ async *[Symbol.asyncIterator]() {} }) },
    }
    let learned: Learned | null = null
    let updates = 0
    const io: IO = { repo: REPO, readOutcomes: () => null, writeRecord: () => {}, writeReceipt: () => {}, log: () => {}, now: () => NOW, env: { MODELMANCER_MODE: mode }, readLearned: () => learned, updateLearned: (f) => ((updates++, (learned = f(learned ?? emptyLearned()) ?? learned))) }
    const a = createAdapter(ctx, io)
    const stop = await a.setup()
    await hooks.prompt!({ sessionID: 's1', messageID: 'm1', prompt: { text: CODING } })
    await hooks['experimental.model.resolve']!({ sessionID: 's1', agent: 'build', kind: 'primary', model: { providerID: 'anthropic', id: 'claude-sonnet-5-5' } })
    await hooks.prompt!({ sessionID: 's1', messageID: 'm2', prompt: { text: 'm:bad too weak' } })
    await stop()
    expect(updates).toBe(mode === 'on' ? 1 : 0)
  }
})

test('proxy: Claude picks read and update the learned starts', async () => {
  const enc = new TextEncoder()
  const dec = new TextDecoder()
  const upstream = () => {
    const seen: any[] = []
    const send = async (_url: string, init: any) => {
      seen.push(JSON.parse(dec.decode(init.body)))
      async function* chunks() {
        yield enc.encode('{"id":"r1","usage":{"input_tokens":100,"output_tokens":20}}')
      }
      return { status: 200, headers: [['content-type', 'application/json']], body: chunks() }
    }
    return { send: send as any, seen }
  }
  const sink = () => ({ head() {}, write() {}, end() {}, fail() {} }) as any
  const req = (messages: unknown[]) => ({ method: 'POST', path: '/v1/messages', headers: { host: '127.0.0.1:4141', 'content-type': 'application/json', 'x-api-key': 'sk-test-local', 'anthropic-version': '2023-06-01' }, body: enc.encode(JSON.stringify({ model: 'claude-sonnet-5-5', max_tokens: 10, messages })) })
  const strength = (b: any) => TIERS.indexOf((['haiku', 'sonnet', 'opus', 'fable'].find((t) => String(b.model).includes(t)) ?? 'haiku') as any) * 10 + EFFORTS.indexOf(b.output_config?.effort ?? 'medium')
  let learned: Learned | null = wentBadly()
  const updated: Learned[] = []
  const p = createProxy({ ...DEFAULT_PROXY, mode: 'on' }, REPO, { log: () => {}, onReceipt: () => {}, learned: () => learned, updateLearned: (f) => { const n = f(learned ?? emptyLearned()); if (n) updated.push((learned = n)) }, now: () => NOW })
  const plain = createProxy({ ...DEFAULT_PROXY, mode: 'on' }, REPO, { log: () => {}, onReceipt: () => {}, now: () => NOW })
  const up = upstream()
  const up2 = upstream()
  const first = [{ role: 'user', content: CODING }]
  await p.handle(req(first) as any, up.send, sink())
  await plain.handle(req(first) as any, up2.send, sink())
  expect(strength(up.seen[0])).toBeGreaterThan(strength(up2.seen[0]))
  for (let i = 0; i < 9; i++) await p.handle(req(first) as any, up.send, sink())
  await p.handle(req([...first, { role: 'assistant', content: 'done' }, { role: 'user', content: 'm:bad too weak' }]) as any, up.send, sink())
  p.flush()
  expect(updated.length).toBe(1)
  expect(updated[0]!.starts['app|coding']!.byShift['1']).toMatchObject({ bad: 1 })
})

// ---- Risky files raise the pick mid-task (core/session.ts onFileChange; adapters/engine.ts onFileChanged).

import { applied, commandSignals, defaultEnv, fileRisk, initialState, onFileChange, onPrompt, raisedTask, type State } from '../core/session'
import { currentPick, onFileChanged } from '../adapters/engine'
import { handle, type HookIO } from '../adapters/gemini-cli/hook'
import type { Conversation } from '../adapters/engine'

const SMALL = 'rename the helper in the list view'

/** What Claude Code itself picks for the words, then after the files changed (all Claude tiers, credits Fable). */
function plugin(words: string, files: string[]) {
  const env = { ...defaultEnv(NOW), repo: 'app', limits: { available: ['haiku', 'sonnet', 'opus'] as any, fable: 'off' as const, interactive: false, quotaUsed: null, maxEffort: null } }
  let s = onPrompt({ ...initialState('on'), baseTier: 'haiku' }, words, env, { asTask: true }).state
  const before = applied(s, env)!
  for (const f of files) s = onFileChange(s, f, env).state
  const after = applied(s, env)!
  return { before: `${before.tier} ${before.effort}`, after: `${after.tier} ${after.effort}` }
}

test('a changed file in a migration, money logic or auth raises a Claude pick exactly as Claude Code re-plans it', () => {
  const st = base('anthropic', { fable: 'off' })
  for (const [file, label] of [['db/migrations/0042_orders.sql', 'database migration'], ['src/billing/charge.ts', 'money logic'], ['src/auth/session.ts', 'auth or security code'], ['db/report.sql', 'SQL']] as const) {
    let c = onUserText(newConversation('anthropic'), SMALL, st, NOW).conversation
    const before = currentPick(c, st)!
    c = onFileChanged(c, `/work/app/${file}`, '/work/app', st)
    const after = currentPick(c, st)!
    const want = plugin(SMALL, [file])
    expect(before.need).toBe(want.before)
    expect(after.need).toBe(want.after)
    expect(rank(after.need)).toBeGreaterThan(rank(before.need))
    expect(after.reasons[0]).toBe(`touches ${label}`)
    expect(after.risky).toBe(true)
  }
  // Documentation and ordinary code change nothing; only the path is kept, never the file's content.
  let c = onUserText(newConversation('anthropic'), SMALL, st, NOW).conversation
  const before = currentPick(c, st)
  c = onFileChanged(onFileChanged(c, 'docs/setup.md', '', st), 'src/list/view.ts', '', st)
  expect(currentPick(c, st)).toEqual(before)
  expect(c.task!.kept!.task.pathRisk).toBe('normal')
})

test('twelve changed files: one step more care for the larger scope, as in Claude Code', () => {
  const st = base('anthropic', { fable: 'off' })
  let c = onUserText(newConversation('anthropic'), SMALL, st, NOW).conversation
  const files = Array.from({ length: 12 }, (_, i) => `src/list/part${i}.ts`)
  for (const f of files.slice(0, 11)) c = onFileChanged(c, f, '', st)
  const eleven = currentPick(c, st)!
  c = onFileChanged(c, files[11]!, '', st)
  const twelve = currentPick(c, st)!
  expect(eleven.need).toBe(plugin(SMALL, files.slice(0, 11)).after)
  expect(twelve.need).toBe(plugin(SMALL, files).after)
  expect(rank(twelve.need)).toBeGreaterThan(rank(eleven.need))
  expect(twelve.reasons[0]).toBe('touches large scope')
})

test('.modelmancer.json paths and an add-on\'s path rules mark files risky in the adapters too; other providers raise along their own table', () => {
  const teamRules = JSON.stringify({ paths: { 'src/list/**': 'critical' } })
  for (const p of ['anthropic', 'openai', 'google', 'deepseek'] as ProviderId[]) {
    const st = base(p, { repo: { ...REPO, teamRules } })
    let c = onUserText(newConversation(p), SMALL, st, NOW).conversation
    const before = currentPick(c, st)!
    c = onFileChanged(c, 'src/list/view.ts', '', st)
    const after = currentPick(c, st)!
    expect(c.task!.kept!.task.pathRisk).toBe('critical')
    expect(rank(after.need)).toBeGreaterThan(rank(before.need))
    expect(after.risky).toBe(true)
    // Never weaker than before: a higher need on another table may land on the same model and effort.
    const role = (x: typeof after) => TIERS.indexOf(PROVIDER_TABLES[p].models.find((m) => m.id === x.model)!.role)
    expect(role(after)).toBeGreaterThanOrEqual(role(before))
    if (after.model === before.model) expect(EFFORTS.indexOf(after.effort)).toBeGreaterThanOrEqual(EFFORTS.indexOf(before.effort))
  }
  // An add-on's path rule (core/policy.ts) raises a path's risk; it never lowers one.
  const policy = { version: 1 as const, rules: [{ path: 'src/list/**', risk: 'critical' as const }] }
  const st = base('openai', { policy: policy as any })
  const c = onFileChanged(onUserText(newConversation('openai'), SMALL, st, NOW).conversation, 'src/list/view.ts', '', st)
  expect(c.task!.kept!.task.pathRisk).toBe('critical')
})

test('OpenCode and Gemini CLI: a risky file the agent wrote raises the next request\'s model', async () => {
  // OpenCode
  const hooks: Record<string, (ev: any) => unknown> = {}
  const ctx: any = {
    session: { hook: async (name: string, cb: any) => ((hooks[name] = cb), { dispose: async () => {} }), get: async () => ({ data: {} }) },
    model: { list: async () => ({ data: ['gpt-6-luna', 'gpt-6.1-terra', 'gpt-6.2-sol', 'gpt-6.3-astra'].map((id) => ({ id, providerID: 'openai', enabled: true, variants: ['low', 'medium', 'high', 'xhigh'].map((v) => ({ id: v })) })) }) },
    tool: { hook: async (name: string, cb: any) => ((hooks[`tool.${name}`] = cb), { dispose: async () => {} }) },
    event: { subscribe: () => ({ async *[Symbol.asyncIterator]() {} }) },
  }
  const logs: string[] = []
  const io: IO = { repo: REPO, readOutcomes: () => null, writeRecord: () => {}, writeReceipt: () => {}, log: (l) => void logs.push(l), now: () => NOW, env: { MODELMANCER_MODE: 'on' } }
  const a = createAdapter(ctx, io)
  const stop = await a.setup()
  await hooks.prompt!({ sessionID: 's1', messageID: 'm1', prompt: { text: 'fix the typo in the list view heading' } })
  const ev1: any = { sessionID: 's1', agent: 'build', kind: 'primary', model: { providerID: 'openai', id: 'gpt-6.2-sol' } }
  await hooks['experimental.model.resolve']!(ev1)
  await hooks['tool.execute.after']!({ tool: 'edit', sessionID: 's1', agent: 'build', input: { filePath: 'db/migrations/0042_orders.sql' }, status: 'completed', result: {} })
  const ev2: any = { sessionID: 's1', agent: 'build', kind: 'primary', model: { providerID: 'openai', id: 'gpt-6.2-sol' } }
  await hooks['experimental.model.resolve']!(ev2)
  await stop()
  const strength = (m: any) => ['gpt-6-luna', 'gpt-6.1-terra', 'gpt-6.2-sol', 'gpt-6.3-astra'].indexOf(m.id) * 10 + EFFORTS.indexOf(m.variant)
  // OpenAI reaches the higher need with the same model and effort here: never weaker, and the note says why.
  expect(strength(ev2.model)).toBeGreaterThanOrEqual(strength(ev1.model))
  expect(logs.some((l) => /^ModelMancer: database migration → GPT-6\.2 Sol \w+ \(needs Opus \w+\)$/.test(l))).toBe(true)

  // Gemini CLI: the model only (its thinking level cannot be set from a hook).
  const state = new Map<string, Conversation>()
  const glogs: string[] = []
  const x: HookIO = { env: { MODELMANCER_MODE: 'on' }, now: () => NOW, repo: () => REPO, readOutcomes: () => null, readConversation: (id) => (state.has(id) ? JSON.parse(JSON.stringify(state.get(id))) : null), writeConversation: (id, c) => void state.set(id, JSON.parse(JSON.stringify(c))), writeRecord: () => {}, writeReceipt: () => {}, log: (l) => void glogs.push(l) }
  const g = { session_id: 'g1', transcript_path: '/tmp/t.json', cwd: '/work/app', timestamp: '2026-12-14T12:00:00Z' }
  const beforeModel = () => (handle({ ...g, hook_event_name: 'BeforeModel', llm_request: { model: 'auto', messages: [] } }, x) as any)?.hookSpecificOutput?.llm_request?.model ?? state.get('g1')!.pick!.model
  handle({ ...g, hook_event_name: 'BeforeAgent', prompt: SMALL }, x)
  const m1 = beforeModel()
  handle({ ...g, hook_event_name: 'AfterTool', tool_name: 'write_file', tool_input: { file_path: '/work/app/src/auth/session.ts', content: 'x' }, tool_response: { llmContent: 'ok' } }, x)
  expect(state.get('g1')!.task!.kept!.task.pathRisk).toBe('critical')
  const m2 = beforeModel()
  // Gemini CLI runs every model at its own thinking level (HIGH): a raise that only adds effort changes
  // nothing it can run, and the note says what runs.
  const role = (id: string) => TIERS.indexOf(PROVIDER_TABLES.google.models.find((m) => m.id === id)!.role)
  expect(role(m2)).toBeGreaterThanOrEqual(role(m1))
  expect(state.get('g1')!.pick!.effort).toBe('high')
  const note = glogs.find((l) => l.startsWith('ModelMancer: auth or security code → '))
  if (m2 !== m1) expect(note).toBeDefined()
})

test('fileRisk and raisedTask: the rules the plugin and the adapters share', () => {
  expect(fileRisk('db/migrations/1.sql', [], null)).toEqual({ risk: 'critical', label: 'database migration' })
  expect(fileRisk('docs/a.md', [], null).risk).toBe('cheap')
  // A policy only raises: a critical path stays critical; a normal one becomes what the policy says.
  const policy = { version: 1 as const, rules: [{ path: 'src/**', risk: 'risky' as const }] }
  expect(fileRisk('src/list/view.ts', [], policy as any)).toEqual({ risk: 'risky', label: 'team rule src/**' })
  expect(fileRisk('src/billing/x.ts', [], policy as any).risk).toBe('critical')
  const env = { ...defaultEnv(NOW), repo: 'app' }
  const t = onPrompt(initialState('on'), SMALL, env, { asTask: true }).state.task!
  expect(raisedTask(t, { risk: 'cheap', label: 'docs' }, 1)).toMatchObject({ pathRisk: t.pathRisk, pathLabels: t.pathLabels })
  const up = raisedTask(t, { risk: 'critical', label: 'money logic' }, 12)
  expect(up.pathRisk).toBe('critical')
  expect(up.pathLabels).toEqual([...t.pathLabels, 'money logic', 'large scope'])
  expect(up.read.bump).toBe(t.read.bump + 1)
  // The scope step comes once.
  expect(raisedTask(up, { risk: 'normal', label: 'code' }, 13).read.bump).toBe(up.read.bump)
})

test('commandSignals: what a command says about the outcome, the same for the plugin and the adapters', () => {
  const none = { negative: 0, positive: 0, checksPassedAtEnd: null, committed: false, askedForHelp: false, reverted: false, approved: false, feedback: null, feedbackWhy: null, review: null }
  expect(commandSignals(none, 'git commit -m "x"', false).committed).toBe(true)
  expect(commandSignals(none, 'git push', false).committed).toBe(true)
  expect(commandSignals(none, 'git commit -m "x"', true).committed).toBe(false)
  expect(commandSignals(none, 'git reset --hard HEAD~1', false).reverted).toBe(true)
  expect(commandSignals(none, 'npx tsc --noEmit', true).checksPassedAtEnd).toBe(false)
  expect(commandSignals(none, 'cargo test', false).checksPassedAtEnd).toBe(true)
  expect(commandSignals(none, 'ls -la', false)).toEqual(none)
  // The adapters read commands the same way.
  const st = base('openai')
  let c = onUserText(newConversation('openai'), CODING, st, NOW).conversation
  c = onCommand(onCommand(c, 'npx tsc --noEmit', false, st), 'git push', false, st)
  expect(c.task!.signals).toMatchObject({ checksPassedAtEnd: true, committed: true })
})

// ---------------------------------------------------------------------------------------------
// The plugin's text for the model: risk reminders, split suggestions, helper nudges.

import { contextFor, estimateText, notesFor, onMainTool, pickLine } from '../adapters/engine'
import { HUGE_LOG, hugeLogNudge, READ_STREAK, readStreakNudge } from '../core/split'

const MIGRATION = 'write a database migration that adds a status column to the orders table'
const DEBUG_TASK = 'find the root cause of the race condition in the job queue'
const pluginEnv = () => ({ ...defaultEnv(NOW), repo: 'app', limits: { available: ['haiku', 'sonnet', 'opus'] as any, fable: 'off' as const, interactive: false, quotaUsed: null, maxEffort: null } })

/** What Claude Code attaches beside the prompt for the words (core/session.ts onPrompt). */
function pluginStart(words: string) {
  const r = onPrompt({ ...initialState('on'), baseTier: 'haiku' }, words, pluginEnv(), { asTask: true })
  return { reminders: r.context, split: r.split?.note ?? null }
}

test('a task\'s start: the plugin\'s own risk reminders and split suggestion for the model, in on mode only', () => {
  const st = base('anthropic')
  const mig = onUserText(newConversation('anthropic'), MIGRATION, st, NOW)
  const want = pluginStart(MIGRATION)
  expect(want.reminders.length).toBe(1)
  expect(mig.context).toEqual([...want.reminders, ...(want.split ? [want.split] : [])])
  const dbg = onUserText(newConversation('anthropic'), DEBUG_TASK, st, NOW)
  const wantDbg = pluginStart(DEBUG_TASK)
  expect(wantDbg.split).not.toBeNull()
  expect(dbg.context).toEqual([...wantDbg.reminders, wantDbg.split!])
  // Other providers get the same text: it is about the work, not the model.
  expect(onUserText(newConversation('openai'), MIGRATION, base('openai'), NOW).context[0]).toBe(want.reminders[0]!)
  // Observe mode; reminders off; delegation off (no split suggestion).
  expect(onUserText(newConversation('anthropic'), MIGRATION, base('anthropic', { mode: 'observe' }), NOW).context).toEqual([])
  expect(onUserText(newConversation('anthropic'), MIGRATION, base('anthropic', { reminders: false }), NOW).context).not.toContain(want.reminders[0]!)
  expect(onUserText(newConversation('anthropic'), DEBUG_TASK, base('anthropic', { delegation: false }), NOW).context).toEqual(wantDbg.reminders)
  // A turn that continues the task adds nothing; the split suggestion quotes the words, so it is never stored.
  expect(onUserText(dbg.conversation, 'yes, go ahead', st, NOW + 1).context).toEqual([])
  expect(JSON.stringify(dbg.conversation)).not.toContain('race condition')
})

test('mid-task: a risky file\'s reminder once per task, waiting for the next tool result, as Claude Code attaches it', () => {
  const st = base('openai')
  const file = 'db/migrations/0042_orders.sql'
  const c = onFileChanged(onUserText(newConversation('openai'), SMALL, st, NOW).conversation, file, '', st)
  const env = pluginEnv()
  const want = onFileChange(onPrompt({ ...initialState('on'), baseTier: 'haiku' }, SMALL, env, { asTask: true }).state, file, env).context
  expect(want.length).toBe(1)
  const x = contextFor(c)
  expect(x.context).toEqual(want)
  expect(contextFor(x.conversation).context).toEqual([])
  expect(contextFor(onFileChanged(x.conversation, 'db/migrations/0043_more.sql', '', st)).context).toEqual([])
  const off = base('openai', { reminders: false })
  expect(contextFor(onFileChanged(onUserText(newConversation('openai'), SMALL, off, NOW).conversation, file, '', off)).context).toEqual([])
  const quiet = base('openai', { mode: 'observe' })
  expect(contextFor(onFileChanged(onUserText(newConversation('openai'), SMALL, quiet, NOW).conversation, file, '', quiet)).context).toEqual([])
})

test('helper nudges: a costly pick reading on and on, or a huge output, suggests a helper as in Claude Code; the pick stays', () => {
  const st = base('anthropic')
  let c = onUserText(newConversation('anthropic'), DEBUG_TASK, st, NOW).conversation
  expect(rank(c.pick!.need)).toBeGreaterThanOrEqual(rank('opus low'))
  const before = currentPick(c, st)
  for (let i = 0; i < READ_STREAK - 1; i++) c = onMainTool(c, { readOnly: true, chars: 500 }, st)
  expect(contextFor(c).context).toEqual([])
  c = onMainTool(c, { readOnly: true, chars: 500 }, st)
  expect(contextFor(c).context).toEqual([readStreakNudge(READ_STREAK)])
  expect(currentPick(c, st)).toEqual(before)
  c = contextFor(c).conversation
  c = onMainTool(c, { readOnly: false, chars: HUGE_LOG, command: 'npm test' }, st)
  expect(contextFor(c).context).toEqual([hugeLogNudge(HUGE_LOG)])
  c = contextFor(c).conversation
  // Once each per task.
  for (let i = 0; i < READ_STREAK; i++) c = onMainTool(c, { readOnly: true, chars: 500 }, st)
  c = onMainTool(c, { readOnly: false, chars: HUGE_LOG, command: 'npm test' }, st)
  expect(contextFor(c).context).toEqual([])
  // A pick below Opus: no nudge (the plugin's rule: only a costly pick).
  let cheap = onUserText(newConversation('anthropic'), 'what does the retry helper in the queue module do', st, NOW).conversation
  expect(rank(cheap.pick!.need)).toBeLessThan(rank('opus low'))
  for (let i = 0; i < READ_STREAK; i++) cheap = onMainTool(cheap, { readOnly: true, chars: 500 }, st)
  expect(contextFor(cheap).context).toEqual([])
  // Delegation off (or observe): a note for the log only.
  const quiet = base('anthropic', { delegation: false })
  let q = onUserText(newConversation('anthropic'), DEBUG_TASK, quiet, NOW).conversation
  for (let i = 0; i < READ_STREAK; i++) q = onMainTool(q, { readOnly: true, chars: 500 }, quiet)
  expect(contextFor(q).context).toEqual([])
  expect(notesFor(q, currentPick(q, quiet)).notes).toContain('ModelMancer: would suggest a helper: many read-only steps here')
})

function openCode(mode: string, clock = { at: 0 }) {
  const hooks: Record<string, (ev: any) => unknown> = {}
  const ctx: any = {
    session: { hook: async (name: string, cb: any) => ((hooks[name] = cb), { dispose: async () => {} }), get: async ({ sessionID }: any) => ({ data: { parentID: sessionID === 'child' ? 's5' : undefined } }) },
    model: { list: async () => ({ data: ['gpt-6-luna', 'gpt-6.1-terra', 'gpt-6.2-sol', 'gpt-6.3-astra'].map((id) => ({ id, providerID: 'openai', enabled: true, variants: ['low', 'medium', 'high', 'xhigh'].map((v) => ({ id: v })) })) }) },
    tool: { hook: async (name: string, cb: any) => ((hooks[`tool.${name}`] = cb), { dispose: async () => {} }) },
    event: { subscribe: () => ({ async *[Symbol.asyncIterator]() {} }) },
  }
  const logs: string[] = []
  const io: IO = { repo: REPO, readOutcomes: () => null, writeRecord: () => {}, writeReceipt: () => {}, log: (l) => void logs.push(l), now: () => NOW + clock.at, env: { MODELMANCER_MODE: mode } }
  return { hooks, a: createAdapter(ctx, io), logs }
}
const ask = async (hooks: Record<string, (ev: any) => unknown>, sessionID: string, text: string) => {
  await hooks.prompt!({ sessionID, messageID: `${sessionID}-m`, prompt: { text } })
  await hooks['experimental.model.resolve']!({ sessionID, agent: 'build', kind: 'primary', model: { providerID: 'openai', id: 'gpt-6.2-sol' } })
}
const said = (text: string, id?: string) => ({ ...(id ? { id } : {}), role: 'user', content: [{ type: 'text', text }] })
const texts = (m: any) => m.content.map((p: any) => p.text)

test('OpenCode: the task\'s starting text sits beside the person\'s message on every request, in the same place; mid-task text beside the tool\'s result', async () => {
  const { hooks, a } = openCode('on')
  const stop = await a.setup()
  await ask(hooks, 's1', MIGRATION)
  const reminder = pluginStart(MIGRATION).reminders[0]!
  const earlier = () => said('an earlier question', 'u0')
  const answer = () => ({ role: 'assistant', content: [{ type: 'text', text: 'sure' }] })
  const person = said(MIGRATION, 'u1')
  const req1: any = { sessionID: 's1', system: [], messages: [earlier(), answer(), person] }
  await hooks.context!(req1)
  expect(texts(req1.messages[2])).toEqual([MIGRATION, reminder])
  expect(texts(req1.messages[0])).toEqual(['an earlier question'])
  // The stored message is not changed.
  expect(texts(person)).toEqual([MIGRATION])
  // The next request of the task: the same message gets the same text; later ones are left alone. A retry adds nothing twice.
  const req2: any = { sessionID: 's1', system: [], messages: [earlier(), answer(), said(MIGRATION, 'u1'), answer(), said('the tests need postgres running', 'u2')] }
  await hooks.context!(req2)
  await hooks.context!(req2)
  expect(texts(req2.messages[2])).toEqual([MIGRATION, reminder])
  expect(texts(req2.messages[4])).toEqual(['the tests need postgres running'])
  // Messages without ids: found by place.
  await ask(hooks, 's4', MIGRATION)
  const r4: any = { sessionID: 's4', system: [], messages: [said(MIGRATION)] }
  await hooks.context!(r4)
  const r5: any = { sessionID: 's4', system: [], messages: [said(MIGRATION), answer()] }
  await hooks.context!(r5)
  expect(texts(r5.messages[0])).toEqual([MIGRATION, reminder])

  // Mid-task: a risky file's reminder beside the edit tool's result.
  await ask(hooks, 's2', SMALL)
  const edit: any = { tool: 'edit', sessionID: 's2', agent: 'build', input: { filePath: 'db/migrations/0042_orders.sql' }, status: 'completed', result: { output: 'ok', content: [{ type: 'text', text: 'ok' }] } }
  await hooks['tool.execute.after']!(edit)
  expect(texts(edit.result)).toEqual(['ok', reminder])

  // Nudges: the main session's own read-only tools on a costly pick.
  await ask(hooks, 's3', DEBUG_TASK)
  let last: any = null
  for (let i = 0; i < READ_STREAK; i++) {
    last = { tool: 'read', sessionID: 's3', agent: 'build', input: { filePath: `src/q${i}.ts` }, status: 'completed', result: { content: [{ type: 'text', text: 'x' }] } }
    await hooks['tool.execute.after']!(last)
  }
  expect(texts(last.result).at(-1)).toBe(readStreakNudge(READ_STREAK))
  // A huge failing output: the nudge waits for a result it can go beside.
  await hooks['tool.execute.after']!({ tool: 'shell', sessionID: 's3', agent: 'build', input: { command: 'npm test' }, status: 'error', error: 'x'.repeat(HUGE_LOG) })
  const next: any = { tool: 'read', sessionID: 's3', agent: 'build', input: { filePath: 'src/a.ts' }, status: 'completed', result: { content: [{ type: 'text', text: 'y' }] } }
  await hooks['tool.execute.after']!(next)
  expect(texts(next.result)).toEqual(['y', hugeLogNudge(HUGE_LOG)])
  // A helper's tools are its own run: they do not count for the main conversation's streak.
  await ask(hooks, 's5', DEBUG_TASK)
  await ask(hooks, 'child', 'search the codebase for every caller of enqueueJob and list the files')
  for (let i = 0; i < READ_STREAK + 2; i++) {
    const ev: any = { tool: 'read', sessionID: 'child', agent: 'explore', input: { filePath: `src/c${i}.ts` }, status: 'completed', result: { content: [{ type: 'text', text: 'z' }] } }
    await hooks['tool.execute.after']!(ev)
    expect(texts(ev.result)).toEqual(['z'])
  }
  expect(a.conversation('s5')!.task!.kept!.task.readStreak).toBe(0)
  await stop()

  // Observe mode: nothing is added anywhere.
  const o = openCode('observe')
  const stopO = await o.a.setup()
  await ask(o.hooks, 's1', MIGRATION)
  const q: any = { sessionID: 's1', system: [], messages: [said(MIGRATION, 'u1')] }
  await o.hooks.context!(q)
  expect(texts(q.messages[0])).toEqual([MIGRATION])
  await ask(o.hooks, 's2', SMALL)
  const e2: any = { tool: 'edit', sessionID: 's2', agent: 'build', input: { filePath: 'db/migrations/0042_orders.sql' }, status: 'completed', result: { content: [{ type: 'text', text: 'ok' }] } }
  await o.hooks['tool.execute.after']!(e2)
  expect(texts(e2.result)).toEqual(['ok'])
  await stopO()
})

test('Gemini CLI: risk reminders beside the person\'s words and beside a tool\'s result; no split suggestion or nudge (no helper models there)', () => {
  for (const mode of ['on', 'observe']) {
    const state = new Map<string, Conversation>()
    const x: HookIO = { env: { MODELMANCER_MODE: mode }, now: () => NOW, repo: () => REPO, readOutcomes: () => null, readConversation: (id) => (state.has(id) ? JSON.parse(JSON.stringify(state.get(id))) : null), writeConversation: (id, c) => void state.set(id, JSON.parse(JSON.stringify(c))), writeRecord: () => {}, writeReceipt: () => {}, log: () => {} }
    const g = (id: string) => ({ session_id: id, transcript_path: '/tmp/t.json', cwd: '/work/app', timestamp: '2026-12-14T12:00:00Z' })
    const reminder = pluginStart(MIGRATION).reminders[0]!
    const start = handle({ ...g('g1'), hook_event_name: 'BeforeAgent', prompt: MIGRATION }, x)
    expect((start as any).hookSpecificOutput).toEqual(mode === 'on' ? { hookEventName: 'BeforeAgent', additionalContext: reminder } : undefined)
    expect((handle({ ...g('g2'), hook_event_name: 'BeforeAgent', prompt: DEBUG_TASK }, x) as any).hookSpecificOutput).toBeUndefined()
    handle({ ...g('g3'), hook_event_name: 'BeforeAgent', prompt: SMALL }, x)
    const after = handle({ ...g('g3'), hook_event_name: 'AfterTool', tool_name: 'write_file', tool_input: { file_path: '/work/app/db/migrations/0042_orders.sql', content: 'x' }, tool_response: { llmContent: 'ok' } }, x)
    expect((after as any).hookSpecificOutput).toEqual(mode === 'on' ? { hookEventName: 'AfterTool', additionalContext: reminder } : undefined)
    // The plugin's note on the raised pick (a toast in Claude Code) is shown to the person.
    if (mode === 'on') expect((after as any).systemMessage).toContain('database migration')
    for (let i = 0; i < READ_STREAK; i++) expect(handle({ ...g('g2'), hook_event_name: 'AfterTool', tool_name: 'read_file', tool_input: { file_path: `src/q${i}.ts` }, tool_response: { llmContent: 'x' } }, x)).toEqual({})
    expect(JSON.stringify([...state.values()])).not.toContain('race condition')
  }
})

// ---------------------------------------------------------------------------------------------
// Effort per message: a plan phase, an approval, progress questions, the pace.

/** Claude Code's own pick for each message of a conversation (core/session.ts onPrompt, applied). */
function pluginTurns(turns: [string, number][]) {
  let s: State = { ...initialState('on'), baseTier: 'haiku' }
  return turns.map(([words, at], i) => {
    const env = { ...pluginEnv(), now: NOW + at }
    s = onPrompt(s, words, env, i === 0 ? { asTask: true } : {}).state
    const a = applied(s, env)!
    return `${a.tier} ${a.effort}`
  })
}
const MIN = 60_000
const PLANNED: [string, number][] = [
  ['design the architecture for a plugin system, plan first', 0],
  ['ok, go ahead', 10 * MIN],
  ['any update?', 20 * MIN],
  ['also rename the helper', 20 * MIN + 10_000],
  ['now add a test for the loader that covers a plugin failing to load, a plugin with a missing manifest, and two plugins registering the same command; make sure each case reports a clear error to the person instead of crashing, and keep the existing tests passing. Use the fixtures folder for the sample plugins.', 60 * MIN],
]

test('effort per message as in Claude Code: planning one level up until the plan is approved, progress questions low, quick replies one step lower', () => {
  const want = pluginTurns(PLANNED)
  // The plugin's sequence moves: planning above building, a quick reply below.
  expect(new Set(want).size).toBeGreaterThan(1)
  for (const provider of ['anthropic', 'openai'] as ProviderId[]) {
    const st = base(provider)
    let c = newConversation(provider)
    const got = PLANNED.map(([words, at]) => {
      c = onUserText(c, words, st, NOW + at).conversation
      return currentPick(c, st)!.need
    })
    expect(got).toEqual(want)
    // A message's own effort is for that message: the task keeps the build level.
    expect(c.task!.pick.need).toBe(want[1]!)
  }
  // A long message after a long pause runs at the task's own effort: its length says nothing about how hard the work is.
  const LONG = 'write a loader test that covers a plugin failing to load, a plugin with a missing manifest, a manifest with an unknown field, and two plugins registering the same command. Make sure each case reports a clear error to the person instead of crashing the host, that the error names the plugin and the file, and that the other plugins still load. Keep the existing tests passing, use the fixtures folder for the sample plugins, and keep each case in its own test so a failure points at one cause.'
  expect(LONG.length).toBeGreaterThan(400)
  const paced = pluginTurns([['what does the retry helper in the queue module do', 0], [LONG, 60 * MIN], ['ok', 61 * MIN]])
  const sp = base('anthropic')
  let p = onUserText(newConversation('anthropic'), 'what does the retry helper in the queue module do', sp, NOW).conversation
  p = onUserText(p, LONG, sp, NOW + 60 * MIN).conversation
  expect(currentPick(p, sp)!.need).toBe(paced[1]!)
  const quiet = pluginTurns([[LONG, 0]])
  expect(paced[1]).toBe(quiet[0]!)
  expect(p.task!.pick.need).toBe(quiet[0]!)
  // Risky work keeps its floor: a progress question on a migration stays at high.
  const risky = pluginTurns([[MIGRATION, 0], ['any update?', 5 * MIN]])
  const st = base('anthropic')
  let m = onUserText(newConversation('anthropic'), MIGRATION, st, NOW).conversation
  m = onUserText(m, 'any update?', st, NOW + 5 * MIN).conversation
  expect(currentPick(m, st)!.need).toBe(risky[1]!)
  expect(EFFORTS.indexOf(currentPick(m, st)!.need.split(' ')[1] as any)).toBeGreaterThanOrEqual(EFFORTS.indexOf('high'))
})

test('OpenCode: the variant follows the message (a progress question runs low, the approved plan at the build level)', async () => {
  const clock = { at: 0 }
  const { hooks, a } = openCode('on', clock)
  const stop = await a.setup()
  const variants: string[] = []
  for (const [words, at] of PLANNED.slice(0, 3)) {
    clock.at = at
    await hooks.prompt!({ sessionID: 's1', messageID: words, prompt: { text: words } })
    const ev: any = { sessionID: 's1', agent: 'build', kind: 'primary', model: { providerID: 'openai', id: 'gpt-6.2-sol' } }
    await hooks['experimental.model.resolve']!(ev)
    variants.push(ev.model.variant)
  }
  await stop()
  const order = (v: string) => EFFORTS.indexOf(v as any)
  expect(order(variants[1]!)).toBeLessThan(order(variants[0]!))
  expect(order(variants[2]!)).toBeLessThanOrEqual(order(variants[1]!))
})

test('the estimate is shown: in the log line and the proxy header, as the plugin works it out', () => {
  const p = pickTask(DEBUG_TASK, base('openai'), NOW)!
  expect(p.estimate).not.toBeNull()
  expect(pickLine(p, false)).toContain(` · ${estimateText(p.estimate, null, false)!}`)
  expect(pickLine(p, true)).toContain('would use')
  expect(estimateText([0.1475, 0.4956])).toBe('about $0.15-$0.50 at API prices')
  expect(estimateText([0.1475, 0.4956], null, false)).toBe('about $0.15–$0.50 at API prices')
  expect(estimateText([0.012, 0.0456])).toBe('about $0.012-$0.046 at API prices')
  expect(estimateText(null)).toBeNull()
  expect(estimateText([0, 0])).toBeNull()
})

// ---------------------------------------------------------------------------------------------
// Helpers: the brief check and the short-report footer.

import { checkBrief, RESULT_FOOTER } from '../core/delegation'
import { agentCategory } from '../core/classify'

test('OpenCode: a helper\'s brief gets the plugin\'s brief check and, in on mode, its short-report footer, once', async () => {
  const THIN = 'implement the retry in the queue'
  const FULL = 'implement a retry with exponential backoff in src/queue/worker.ts for jobs that fail with a timeout, at most three attempts, and keep the existing behaviour for other errors. Done when the new test in tests/worker.test.ts passes and the existing tests still pass; report the files you changed.'
  const thin = checkBrief(THIN, agentCategory(THIN).job)
  expect(agentCategory(THIN).job).toBe('build')
  expect(thin.ok).toBe(false)
  expect(checkBrief(FULL, agentCategory(FULL).job).ok).toBe(true)
  for (const mode of ['on', 'observe']) {
    const { hooks, a, logs } = openCode(mode)
    const stop = await a.setup()
    await ask(hooks, 's5', DEBUG_TASK)
    const first: any = { sessionID: 'child', messageID: 'c1', prompt: { text: THIN } }
    await hooks.prompt!(first)
    expect(logs).toContain(`ModelMancer: build agent brief missing: ${thin.missing.join('; ')}`)
    expect(first.prompt.text).toBe(mode === 'on' ? THIN + RESULT_FOOTER : THIN)
    // Later messages to the same helper, and the main session's messages: left alone.
    const again: any = { sessionID: 'child', messageID: 'c2', prompt: { text: 'also check the tests' } }
    await hooks.prompt!(again)
    expect(again.prompt.text).toBe('also check the tests')
    const main: any = { sessionID: 's5', messageID: 'm9', prompt: { text: 'any update?' } }
    await hooks.prompt!(main)
    expect(main.prompt.text).toBe('any update?')
    await stop()
  }
  // A full brief: the footer, no note; a footer already there is not added twice.
  const { hooks, a, logs } = openCode('on')
  const stop = await a.setup()
  await ask(hooks, 's5', DEBUG_TASK)
  const full: any = { sessionID: 'child', messageID: 'c1', prompt: { text: FULL + RESULT_FOOTER } }
  await hooks.prompt!(full)
  expect(full.prompt.text).toBe(FULL + RESULT_FOOTER)
  expect(logs.some((l) => l.includes('brief missing'))).toBe(false)
  await stop()
  // A helper of a conversation ModelMancer does not route (no pick yet): left alone.
  const o = openCode('on')
  const stopO = await o.a.setup()
  const lone: any = { sessionID: 'child', messageID: 'c1', prompt: { text: THIN } }
  await o.hooks.prompt!(lone)
  expect(lone.prompt.text).toBe(THIN)
  await stopO()
})

// ---------------------------------------------------------------------------------------------
// A tool that runs every model at one effort (Gemini CLI: HIGH).

import { pickFor } from '../core/providers'
import { CATEGORIES, quality } from '../core/models'

test('a tool that runs one effort: each model is weighed at it only, and a stronger model is taken where that effort cannot reach the need', () => {
  let stronger = 0
  for (const category of CATEGORIES) {
    for (const tier of TIERS) {
      for (const effort of EFFORTS) {
        const need = quality(category, tier, effort)
        // hard: the provider's balanced default (which replaces a costlier pick on other work) stays out of this.
        const free = pickFor({ provider: 'google', category, need, hard: true, at: NOW })
        const fixed = pickFor({ provider: 'google', category, need, fixedEffort: 'high', hard: true, at: NOW })
        if (!free || !fixed) continue
        if (fixed.model.efforts.includes('high')) expect(fixed.effort).toBe('high')
        // Where some model reaches the need at HIGH, the pick does; otherwise it is the strongest at HIGH.
        const someReach = fixed.candidates.some((c) => c.reaches)
        if (someReach) expect(fixed.reaches).toBe(true)
        else expect(fixed.reasons.some((r) => r.includes('strongest'))).toBe(true)
        // A pick that reaches the need only above HIGH: another model, at HIGH, where one reaches it.
        const sameAtHigh = fixed.candidates.find((c) => c.model.id === free.model.id && c.effort === 'high')
        if (free.reaches && EFFORTS.indexOf(free.effort) > EFFORTS.indexOf('high') && sameAtHigh && !sameAtHigh.reaches && someReach) {
          expect(fixed.model.id).not.toBe(free.model.id)
          stronger++
        }
      }
    }
  }
  expect(stronger).toBeGreaterThan(0)
})

test('Gemini CLI: picks are made at the level it runs, and the need is the task\'s own (not raised by that level)', () => {
  const state = new Map<string, Conversation>()
  const x: HookIO = { env: { MODELMANCER_MODE: 'on' }, now: () => NOW, repo: () => REPO, readOutcomes: () => null, readConversation: (id) => (state.has(id) ? JSON.parse(JSON.stringify(state.get(id))) : null), writeConversation: (id, c) => void state.set(id, JSON.parse(JSON.stringify(c))), writeRecord: () => {}, writeReceipt: () => {}, log: () => {} }
  const g = (id: string) => ({ session_id: id, transcript_path: '/tmp/t.json', cwd: '/work/app', timestamp: '2026-12-14T12:00:00Z' })
  for (const [id, words] of [['a', SMALL], ['b', DEBUG_TASK], ['c', MIGRATION]] as const) {
    handle({ ...g(id), hook_event_name: 'BeforeAgent', prompt: words }, x)
    const pick = state.get(id)!.pick!
    // The need is what Claude Code works out for the words.
    expect(pick.need).toBe(pickTask(words, base('google'), NOW)!.need)
    // The model runs at HIGH, and that reaches the need wherever Google's table can.
    expect(pick.effort).toBe('high')
    const [tier, effort] = pick.need.split(' ') as [any, any]
    const cat = pick.category === 'follow-up' ? 'coding' : pick.category
    const atHigh = pickFor({ provider: 'google', category: cat as any, need: quality(cat as any, tier, effort), fixedEffort: 'high', at: NOW })!
    expect(pick.model).toBe(atHigh.model.id)
  }
})

// ---------------------------------------------------------------------------------------------
// A long conversation: fresh-session and context-size advice at a new task.

import { contextAdvice, freshNudge, freshNudgeMemory, onMainResponse } from '../core/session'
import { inTool } from '../adapters/engine'

test('a long conversation: the plugin\'s fresh-session and context-size advice at a new task, in the tool\'s own commands', () => {
  const FILE = 'src/queue/worker.ts'
  const RELATED = 'add retries with backoff to the worker for failed jobs'
  /** Claude Code: a debugging task that changed the queue's worker, a conversation this big, then the words. */
  const plugin = (tokens: number, words: string) => {
    const env = pluginEnv()
    let s: State = { ...initialState('on'), baseTier: 'haiku' }
    s = onPrompt(s, DEBUG_TASK, env, { asTask: true }).state
    s = onFileChange(s, FILE, env).state
    s = onMainResponse(s, 'opus', { input_tokens: 2000, cache_read_input_tokens: tokens - 2000, cache_creation_input_tokens: 0, output_tokens: 100 }, env, null)
    const later = { ...env, now: NOW + 1000 }
    const r = onPrompt(s, words, later)
    if (r.kind !== 'new-task') return { newTask: false, advice: null }
    return { newTask: true, advice: freshNudge(r.state, later, freshNudgeMemory()) ?? contextAdvice(r.state) }
  }
  const engine = (tokens: number, words: string, tool: Settings['tool'] = 'opencode') => {
    const st = base('openai', { tool })
    let c = onUserText(newConversation('openai'), DEBUG_TASK, st, NOW).conversation
    c = onFileChanged(c, FILE, '', st, NOW)
    c = onUsage(c, null, { input: 2000, output: 100, cacheRead: tokens - 2000, cacheWrite: 0 })
    c = notesFor(c, null).conversation
    const r = onUserText(c, words, st, NOW + 1000)
    return { r, notes: notesFor(r.conversation, r.pick).notes }
  }
  for (const [tokens, words, says] of [
    [160_000, CODING, 'fresh session'],
    [100_000, CODING, null],
    [160_000, RELATED, null],
    [200_000, RELATED, 'rereads it'],
  ] as const) {
    const want = plugin(tokens, words)
    const got = engine(tokens, words)
    expect(got.r.newTask).toBe(want.newTask)
    expect(want.newTask).toBe(true)
    if (says === null) {
      expect(want.advice).toBeNull()
      expect(got.notes).toEqual([])
    } else {
      expect(want.advice).toContain(says)
      expect(got.notes).toEqual([inTool(want.advice!, 'opencode')])
      expect(got.notes[0]).toContain('/new')
      expect(got.notes[0]).not.toContain('/mancer')
      // The proxy cannot name its client's commands.
      const proxy = engine(tokens, words, 'proxy').notes[0]!
      expect(proxy).toBe(inTool(want.advice!, 'proxy'))
      expect(proxy).not.toContain('/mancer')
      expect(proxy).not.toContain('/new')
    }
  }
  // At most once an hour: the next unrelated task soon after gets no second suggestion; the new task's words are not kept.
  const first = engine(160_000, CODING)
  expect(first.r.conversation.nudge!.pending).toBe(true)
  const again = onUserText(notesFor(first.r.conversation, null).conversation, 'write the release notes for the export feature', base('openai'), NOW + 5 * 60_000)
  expect(again.newTask).toBe(true)
  expect(notesFor(again.conversation, null).notes).toEqual([])
  expect(JSON.stringify(again.conversation)).not.toContain('dark mode')
  // Usage of a helper's request does not count as the conversation's size.
  const c = onUsage(first.r.conversation, null, { input: 900, output: 10, cacheRead: 0, cacheWrite: 0 }, false)
  expect(c.contextTokens).toBe(160_000)
})

// ---------------------------------------------------------------------------------------------
// Cost ranges: calibrated as the plugin calibrates its own, and learned the same way.

import { calibrated, learnRange, RANGE_MIN_TASKS, type RangeCals } from '../core/estimate'
import { learnRanges } from '../adapters/engine'

test('cost ranges: the estimate is calibrated with the learned table as Claude Code\'s is, and only the estimate changes', () => {
  const plain = pickTask(CODING, base('openai'), NOW)!
  // A table learned by the plugin's own learnRange: tasks of this kind and size came out above the high figure.
  let table: RangeCals = {}
  for (let i = 0; i < RANGE_MIN_TASKS + 3; i++) table = learnRange(table, 'usd', plain.category, plain.size, plain.estimate!, plain.estimate![1] * 3)
  for (const p of ['anthropic', 'openai', 'google'] as ProviderId[]) {
    const without = pickTask(CODING, base(p), NOW)!
    const taught = pickTask(CODING, base(p, { ranges: table }), NOW)!
    const want = calibrated(table, 'usd', without.category, without.size, without.estimate!)
    // The same figures up to rounding (the vendor's price ratio is applied before or after).
    expect(Math.abs(taught.estimate![0] - want[0])).toBeLessThan(1e-9 * Math.max(1, want[0]))
    expect(Math.abs(taught.estimate![1] - want[1])).toBeLessThan(1e-9 * Math.max(1, want[1]))
    expect(taught.estimate![1]).toBeGreaterThan(without.estimate![1])
    expect(`${taught.model} ${taught.effort}`).toBe(`${without.model} ${without.effort}`)
  }
  // Fewer tasks than the plugin needs: no change.
  const young = learnRange({}, 'usd', plain.category, plain.size, plain.estimate!, plain.estimate![1] * 3)
  expect(pickTask(CODING, base('openai', { ranges: young }), NOW)!.estimate).toEqual(plain.estimate)
})

test('cost ranges: a finished task teaches them as Claude Code\'s learn, from the range shown when it began; a short turn teaches nothing', () => {
  const st = base('openai')
  let c = onUserText(newConversation('openai'), DEBUG_TASK, st, NOW).conversation
  const shown = c.task!.startEstimate!
  expect(shown).toEqual(c.task!.pick.estimate!)
  for (let i = 0; i < 10; i++) c = onUsage(c, null, { input: 40_000, output: 2000, cacheRead: 0, cacheWrite: 0 })
  // A check fails again and again mid-task (the pick may step up): the receipt still predicts what was shown at the start.
  for (let i = 0; i < 4; i++) c = onCommand(c, 'npm test', true, st, `FAIL tests/queue.test.ts\n  expected 1, received ${i}`, NOW + i * 1000)
  const { receipt } = finishedRecords(finishOpen(c).finished!, st, NOW + 60_000)
  expect(receipt!.predictedUsd).toEqual(shown)
  const learned = learnRanges(receipt, {})!
  expect(learned).toEqual(learnRange({}, 'usd', receipt!.category, receipt!.size, shown, receipt!.usage.usd))
  expect(Object.keys(learned).sort()).toEqual([`usd|*|${receipt!.size}`, `usd|${receipt!.category}|${receipt!.size}`])
  // A short turn (fewer requests than the plugin's SHORT_TURN_REQUESTS) teaches nothing.
  let short = onUserText(newConversation('openai'), DEBUG_TASK, st, NOW).conversation
  short = onUsage(short, null, { input: 40_000, output: 2000, cacheRead: 0, cacheWrite: 0 })
  expect(learnRanges(finishedRecords(finishOpen(short).finished!, st, NOW).receipt, {})).toBeNull()
  // No estimate shown: nothing to learn.
  expect(learnRanges({ ...receipt!, predictedUsd: null }, {})).toBeNull()
})

// ---------------------------------------------------------------------------------------------
// Review before a risky commit.

import { needsReview, REVIEW_MANY, reviewRequest } from '../core/review'
import { holdCommit, reviewerFor, reviewText } from '../adapters/engine'

test('commit review: held as Claude Code holds it (on mode, a commit or push, staged files that need a review), once per diff', () => {
  const st = base('openai')
  const c0 = onUserText(newConversation('openai'), CODING, st, NOW).conversation
  const MIG = 'db/migrations/0042_orders.sql'
  const many = Array.from({ length: REVIEW_MANY }, (_, i) => `src/ui/part${i}.ts`)
  for (const [files, mode] of [
    [[MIG], 'risky'],
    [['src/ui/button.ts'], 'risky'],
    [many, 'risky'],
    [['src/ui/button.ts'], 'always'],
    [[MIG], 'off'],
  ] as const) {
    const want = needsReview([...files], mode)
    const r = holdCommit(c0, 'git commit -m "orders status"', files, { ...st, commitReview: mode })
    expect(!!r.held).toBe(want.review)
    if (r.held) expect(r.held).toEqual(want)
  }
  // Each diff once; a push counts too; other commands, observe mode, no staged files: never held.
  const first = holdCommit(c0, 'git commit -m x', [MIG], st)
  expect(first.held).not.toBeNull()
  expect(first.conversation.task!.reviewHeld).toBe(needsReview(['db/migrations/0042_orders.sql'], 'risky').risk)
  expect(holdCommit(first.conversation, 'git commit -m x', [MIG], st).held).toBeNull()
  expect(holdCommit(c0, 'git push origin main', [MIG], st).held).not.toBeNull()
  expect(holdCommit(c0, 'npm test', [MIG], st).held).toBeNull()
  expect(holdCommit(c0, 'git commit -m x', [MIG], { ...st, mode: 'observe' }).held).toBeNull()
  expect(holdCommit(c0, 'git commit -m x', [], st).held).toBeNull()
  expect(holdCommit(c0, 'git commit -m x', null, st).held).toBeNull()
  // The commit that then goes through ends the pending review.
  expect(holdCommit(first.conversation, 'git commit -m x', [MIG], st).conversation.task!.reviewHeld).toBeUndefined()
  // A team rule that always wants a review holds even where review is off; the repository's own setting wins over the tool's.
  const policy = { version: 1, rules: [{ path: 'src/billing/**', review: 'always' as const }] } as any
  expect(holdCommit(c0, 'git commit -m x', ['src/billing/invoice.ts'], { ...st, commitReview: 'off', policy }).held!.reasons).toEqual(['always'])
  const repo = { ...REPO, teamRules: JSON.stringify({ commitReview: 'off' }) }
  expect(holdCommit(c0, 'git commit -m x', [MIG], { ...st, repo }).held).toBeNull()
})

test('commit review: the plugin\'s reviewer (Opus xhigh; Fable high for critical files where Fable is included) as each provider\'s model, in each tool\'s words', () => {
  expect(reviewerFor(base('anthropic'), 'risky')).toMatchObject({ model: 'claude-opus-5-5', effort: 'xhigh' })
  expect(reviewerFor(base('anthropic', { fable: 'included' }), 'critical')).toMatchObject({ model: 'claude-fable-5-2', effort: 'high' })
  expect(reviewerFor(base('anthropic', { fable: 'included' }), 'risky')!.model).toBe('claude-opus-5-5')
  for (const p of ['openai', 'google'] as ProviderId[]) {
    const r = reviewerFor(base(p), 'risky')!
    const role = PROVIDER_TABLES[p].models.find((m) => m.id === r.model)!.role
    expect(TIERS.indexOf(role)).toBeGreaterThanOrEqual(Math.min(TIERS.indexOf('opus'), Math.max(...PROVIDER_TABLES[p].models.map((m) => TIERS.indexOf(m.role)))))
  }
  const d = needsReview(['db/migrations/0042_orders.sql'], 'risky')
  const plugin = reviewRequest(d, 'Opus xhigh').split('\n')
  // A helper of the tool's own reviews it, on the reviewer's model; nothing claims ModelMancer reads its verdict.
  const helper = reviewText(d, base('openai')).split('\n')
  const r = reviewerFor(base('openai'), 'risky')!
  expect(helper[0]).toBe(plugin[0]!)
  expect(helper[1]).toContain('Start one subagent (the subagent tool) with a read-only review brief')
  expect(helper.join('\n')).not.toContain('Agent tool')
  expect(helper.join('\n')).not.toContain('learns from that line')
  expect(helper[3]).toContain(`${r.modelName} ${r.effort}`)
  // Where helpers get no model (Gemini CLI), the main model reviews it, on the reviewer's model.
  const self = reviewText(d, base('google', { reviewer: 'self' }))
  expect(self.split('\n')[0]).toBe(plugin[0]!)
  expect(self).toContain('review the staged diff (git diff --cached) yourself')
  expect(self).toContain(`ModelMancer runs this review on ${reviewerFor(base('google'), 'risky')!.modelName}`)
  expect(self).not.toContain('subagent')
})

test('commit review by the main model: on the reviewer\'s model until the next commit goes through', () => {
  const st = base('google', { reviewer: 'self' })
  const c0 = onUserText(newConversation('google'), SMALL, st, NOW).conversation
  const before = currentPick(c0, st)!
  const held = holdCommit(c0, 'git commit -m x', ['db/migrations/0042_orders.sql'], st).conversation
  const r = reviewerFor(st, 'risky')!
  expect(currentPick(held, st)!.model).toBe(r.model)
  expect(currentPick(held, st)!.model).not.toBe(before.model)
  // A helper reviews instead (the default): the main model stays.
  expect(currentPick(held, { ...st, reviewer: 'helper' })!.model).toBe(before.model)
  const done = holdCommit(held, 'git commit -m x', ['db/migrations/0042_orders.sql'], st).conversation
  expect(currentPick(done, st)!.model).toBe(before.model)
})

// ---------------------------------------------------------------------------------------------
// Notes on the person's screen (Gemini CLI's systemMessage), within the plugin's toast limits.

import { forPerson } from '../adapters/engine'
import { TOAST_LIMIT, TOAST_WINDOW } from '../core/notices'

test('notes on screen: the plugin\'s toast limits (6 in 10 minutes, never the same text twice)', () => {
  const c0 = newConversation('google')
  const lines = Array.from({ length: TOAST_LIMIT + 1 }, (_, i) => `ModelMancer: note ${i}`)
  const a = forPerson(c0, lines, NOW)
  expect(a.lines).toEqual(lines.slice(0, TOAST_LIMIT))
  expect(forPerson(a.conversation, ['ModelMancer: another'], NOW + 1000).lines).toEqual([])
  const later = forPerson(a.conversation, ['ModelMancer: another', 'ModelMancer: note 0'], NOW + TOAST_WINDOW + 1)
  expect(later.lines).toEqual(['ModelMancer: another'])
  expect(forPerson(c0, ['x', 'x', ''], NOW).lines).toEqual(['x'])
  expect(forPerson(c0, [], NOW).conversation).toBe(c0)
})

// ---------------------------------------------------------------------------------------------
// Model fallback: a different model answered (core/session.ts onMainResponse).

import { answeredModel, onAnswered } from '../adapters/engine'
import { MODEL_IDS, tierOf } from '../core/models'

test('fallback: the model a response names, as each provider writes it (a date or version after the id; Claude by role)', () => {
  expect(answeredModel('openai', 'gpt-6.2-sol-2026-11-01')).toBe('gpt-6.2-sol')
  expect(answeredModel('openai', 'gpt-6.2-sol')).toBe('gpt-6.2-sol')
  expect(answeredModel('google', 'models/gemini-4-neon-001')).toBe('gemini-4-neon')
  expect(answeredModel('openai', 'gpt-7-nova')).toBeNull()
  expect(answeredModel('openai', 'gpt-6.2-solar')).toBeNull()
  expect(answeredModel('anthropic', 'claude-opus-4-8')).toBe(MODEL_IDS.anthropic.opus!)
  expect(answeredModel('anthropic', 'claude-sonnet-5')).toBe(MODEL_IDS.anthropic.sonnet!)
})

test('fallback: a pick answered by another model is not picked again in the conversation; after two it only observes (as Claude Code)', () => {
  const st = base('openai')
  const c0 = onUserText(newConversation('openai'), DEBUG_TASK, st, NOW).conversation
  const p = c0.pick!.model
  const other = PROVIDER_TABLES.openai.models.find((m) => m.id !== p)!.id
  // The same model (with a date), observe mode, no model named: nothing changes.
  expect(onAnswered(c0, p, `${p}-2026-11-01`, st)).toBe(c0)
  expect(onAnswered(c0, p, other, { ...st, mode: 'observe' })).toBe(c0)
  expect(onAnswered(c0, p, null, st)).toBe(c0)
  expect(onAnswered(c0, p, 'some-gateway-model', st)).toBe(c0)
  const once = onAnswered(c0, p, other, st)
  expect(once.unavailable).toEqual([p])
  expect(once.observing).toBeUndefined()
  const said = notesFor(once, null)
  expect(said.notes).toEqual([`ModelMancer: ${PROVIDER_TABLES.openai.models.find((m) => m.id === p)!.name} was answered by ${PROVIDER_TABLES.openai.models.find((m) => m.id === other)!.name}; not picking ${PROVIDER_TABLES.openai.models.find((m) => m.id === p)!.name} again in this conversation`])
  // Not again, from this request on: the provider's pick for the same need among the others.
  const now = currentPick(said.conversation, st)!
  expect(now.model).not.toBe(p)
  expect(now.need).toBe(c0.pick!.need)
  // A second pick answered by another model: something else decides the model; the conversation observes.
  const twice = onAnswered(said.conversation, now.model, p === other ? PROVIDER_TABLES.openai.models.find((m) => m.id !== now.model && m.id !== p)!.id : other === now.model ? p : other, st)
  expect(twice.observing).toBe(true)
  expect(twice.task!.observed).toBe(true)
  expect(notesFor(twice, null).notes.slice(-1)[0]).toContain('only observes this conversation')
  expect(onAnswered(twice, now.model, p, st)).toBe(twice)
  // Claude: compared by role, as the plugin does (an older Opus answering for Opus is the same role).
  const cc = onUserText(newConversation('anthropic'), DEBUG_TASK, base('anthropic'), NOW).conversation
  const id = cc.pick!.model
  const role = tierOf(id)!
  expect(onAnswered(cc, id, `${id}-20261101`, base('anthropic'))).toBe(cc)
  const lower = TIERS.find((t) => t !== role && MODEL_IDS.anthropic[t])!
  expect(onAnswered(cc, id, MODEL_IDS.anthropic[lower]!, base('anthropic')).unavailable).toEqual([id])
})

// ---------------------------------------------------------------------------------------------
// Stretch mode (core/session.ts stretchWanted): turned on, routine work starts one step cheaper.

/** Claude Code's own pick for the words, with stretch on or off. */
function pluginStretch(words: string, stretch: 'on' | 'off') {
  const env = { ...pluginEnv(), stretch }
  const r = onPrompt({ ...initialState('on'), baseTier: 'haiku' }, words, env, { asTask: true })
  const a = applied(r.state, env)!
  return { need: `${a.tier} ${a.effort}`, stretched: (r.state.task?.stretch ?? 0) < 0, notes: r.notes }
}

test('stretch mode, turned on: the plugin\'s routine work one step cheaper, in every provider\'s terms; debugging and risky work keep their level', () => {
  for (const words of [CODING, SMALL, DEBUG_TASK, MIGRATION]) {
    const on = pluginStretch(words, 'on')
    const off = pluginStretch(words, 'off')
    for (const p of ['anthropic', 'openai', 'google'] as ProviderId[]) {
      const a = onUserText(newConversation(p), words, base(p, { stretch: 'on' }), NOW)
      const b = onUserText(newConversation(p), words, base(p, { stretch: 'off' }), NOW)
      // What the task needs follows the plugin's own reading, stretched or not.
      if (p !== 'anthropic') {
        expect(a.pick!.need).toBe(on.need)
        expect(b.pick!.need).toBe(off.need)
      } else expect(`${tierOf(a.pick!.model)} ${a.pick!.effort}`).toBe(on.need)
      expect(rank(a.pick!.need) <= rank(b.pick!.need)).toBe(true)
      expect(!!a.conversation.task!.kept?.task.stretch).toBe(on.stretched)
    }
  }
  // Debugging and risky work are never stretched, as in the plugin.
  expect(pluginStretch(DEBUG_TASK, 'on').stretched).toBe(false)
  expect(pluginStretch(MIGRATION, 'on').stretched).toBe(false)
  expect(pluginStretch(CODING, 'on').stretched).toBe(true)
  // auto (the default) needs a subscription's limit readings, which these tools do not give: never here.
  expect(onUserText(newConversation('openai'), CODING, base('openai'), NOW).pick!.need).toBe(pluginStretch(CODING, 'off').need)
})

test('a trial the person raised, or one a failed check rescued, teaches as in Claude Code', () => {
  let learned = emptyLearned()
  for (let i = 0; i < 12; i++) learned = recordOutcome(learned, 'app', 'coding', 0, 'good', 0.1, false, NOW - 1000)
  const st = base('anthropic', { learned, rand: () => 0 })
  const start = () => onUserText(newConversation('anthropic'), CODING, st, NOW).conversation
  const use = (c: ReturnType<typeof start>, n: number) => {
    for (let i = 0; i < n; i++) c = onUsage(c, null, { input: 1000, output: 100, cacheRead: 0, cacheWrite: 0 })
    return c
  }
  const teaches = (c: ReturnType<typeof start>) => {
    const f = finishOpen(onCommand(c, 'npm test', false)).finished!
    expect(f.task.kept!.task.trial).toBe(true)
    return learnFinished(f, finishedRecords(f, st, NOW + 2).receipt, st, learned, NOW + 2)?.starts['app|coding']?.byShift['-1'] ?? null
  }
  expect(teaches(use(start(), 9))).toMatchObject({ n: 1, good: 1, bad: 0 })
  // Raised with a pin, it did not run cheaper throughout: nothing is learned about the cheaper start.
  expect(teaches(use(onUserText(use(start(), 2), 'm:high continue', st, NOW + 1).conversation, 9))).toBeNull()
  // A pin no higher than the pick changes nothing.
  expect(teaches(use(onUserText(use(start(), 2), 'm:low continue', st, NOW + 1).conversation, 9))).toMatchObject({ good: 1 })
  // Rescued by a failed check it counts as not enough, also when it was short.
  for (const n of [2, 9]) {
    const c = use(start(), n)
    const kept = { ...c.task!.kept!, task: { ...c.task!.kept!.task, escalations: 1 } }
    expect(teaches({ ...c, task: { ...c.task!, escalations: 1, kept } })).toMatchObject({ good: 0, bad: 1 })
  }
})

test('stretch mode: the plugin\'s note once per conversation, in each tool\'s terms; the receipt says it ran stretched', () => {
  const plugin = pluginStretch(CODING, 'on').notes.find((n) => n.startsWith('ModelMancer: stretch mode'))!
  for (const [tool, off] of [['opencode', '"stretch": "off"'], ['gemini-cli', 'MODELMANCER_STRETCH=off'], ['proxy', '--stretch off']] as const) {
    const st = base('openai', { tool, stretch: 'on' })
    const a = onUserText(newConversation('openai'), CODING, st, NOW)
    const said = notesFor(a.conversation, a.pick)
    expect(said.notes.length).toBe(1)
    expect(said.notes[0]!.startsWith(plugin.split('/mancer')[0]!)).toBe(true)
    expect(said.notes[0]).toContain(off)
    expect(said.notes[0]).not.toContain('/mancer')
    // A second routine task in the same conversation: not told again.
    const b = onUserText(said.conversation, 'now add a search box to the orders list page', st, NOW + 3_600_000)
    expect(notesFor(b.conversation, b.pick).notes.filter((n) => n.includes('stretch mode'))).toEqual([])
    // The task that ran stretched says so in its receipt, as the plugin's receipts do.
    const used = onUsage(a.conversation, a.pick!.model, { input: 1000, output: 200, cacheRead: 0, cacheWrite: 0 })
    const f = finishOpen(onUsage(onUsage(used, a.pick!.model, null), a.pick!.model, null)).finished
    if (f) expect(finishedRecords(f, st, NOW).receipt?.stretched).toBe(true)
  }
  // Observe mode words it as the plugin does there.
  const o = onUserText(newConversation('openai'), CODING, base('openai', { mode: 'observe', stretch: 'on' }), NOW)
  expect(notesFor(o.conversation, o.pick).notes[0]).toContain('Routine work would run one step cheaper')
})

test('a cheaper start counts as cheaper only where this tool really ran a cheaper model or effort, as in Claude Code', () => {
  const learned: Learned = { ...emptyLearned(), starts: { 'app|coding': { shift: -1, byShift: { '-1': { n: 20, good: 20, bad: 0, usd: 1 } }, changedAt: 0, why: '' } } }
  let cheaper = 0
  let same = 0
  for (const provider of PROVIDER_IDS) {
    for (const [tool, over] of [['opencode', {}], ['proxy', {}], ['gemini-cli', { fixedEffort: 'high' }], ['opencode', { effort: 'high' }]] as [Settings['tool'], Partial<Settings>][]) {
      const st = base(provider, { tool, ...over, stretch: 'on' })
      const a = onUserText(newConversation(provider), CODING, st, NOW)
      const b = onUserText(newConversation(provider), CODING, { ...st, stretch: 'off' }, NOW)
      if (!a.pick || !b.pick) continue
      const changed = `${a.pick.model} ${a.pick.effort}` !== `${b.pick.model} ${b.pick.effort}`
      if (changed) cheaper++
      else same++
      const used = onUsage(onUsage(onUsage(a.conversation, a.pick.model, { input: 1000, output: 200, cacheRead: 0, cacheWrite: 0 }), a.pick.model, null), a.pick.model, null)
      const f = finishOpen(used).finished!
      expect(finishedRecords(f, st, NOW).receipt!.stretched === true).toBe(changed)
      expect((notesFor(a.conversation, a.pick).notes.join(' ').includes('stretch mode'))).toBe(changed)
      if (provider === 'anthropic') expect(a.pick.learn!.level).toBe(changed ? -1 : 0)
    }
  }
  // Both happen: some providers have a cheaper setting that still fits, others do not.
  expect(cheaper).toBeGreaterThan(0)
  expect(same).toBeGreaterThan(0)
  // A learned cheaper start is the same, and the person's own pin cancels it.
  const st = base('anthropic', { learned })
  expect(onUserText(newConversation('anthropic'), CODING, st, NOW).pick!.learn!.level).toBe(-1)
  const pinnedHigh = onUserText({ ...newConversation('anthropic'), pinEffort: 'high' }, CODING, st, NOW)
  expect(pinnedHigh.pick!.effort).toBe('high')
  expect(pinnedHigh.conversation.task!.pick.learn!.level).toBe(0)
  // The command: its receipt says stretch only when the pick changed.
  for (const vendor of ['claude', 'openai', 'google'] as const) {
    const on = routeCommand(CODING, { ...DEFAULT_OPTIONS, vendor, repo: false, stretch: 'on' }, REPO, null, NOW, null, { keep: true })
    const off = routeCommand(CODING, { ...DEFAULT_OPTIONS, vendor, repo: false, stretch: 'off' }, REPO, null, NOW, null, { keep: true })
    expect(routeReceipt(on, NOW)?.stretch).toBe(`${on.model} ${on.effort}` !== `${off.model} ${off.effort}`)
  }
})

// ---------------------------------------------------------------------------------------------
// modelmancer route (Antigravity, Kiro): the plugin's risk reminders and an add-on's team rules.

import { DEFAULT_OPTIONS, render as renderRoute, route as routeCommand, routeReceipt } from '../cli/route'
import type { TeamPolicy } from '../core/policy'

test('route: the plugin\'s risk reminders for the task, in the text and JSON output (never in the flags a tool is started with)', () => {
  const r = routeCommand(MIGRATION, { ...DEFAULT_OPTIONS, repo: false }, REPO, null, NOW)
  expect(r.reminders).toEqual(pluginStart(MIGRATION).reminders)
  const text = renderRoute(r, 'text')
  expect(text).toContain(`  reminder: ${pluginStart(MIGRATION).reminders[0]!.replace(/^ModelMancer reminder for /, 'for ')}`)
  expect(JSON.parse(renderRoute(r, 'json')).reminders).toEqual(r.reminders)
  expect(renderRoute(r, 'args')).not.toContain('reminder')
  expect(routeCommand(SMALL, { ...DEFAULT_OPTIONS, repo: false }, REPO, null, NOW).reminders).toBeUndefined()
})

test('route: an add-on\'s team rules reach the planner as in Claude Code (effort floor per kind of work, the team\'s model)', () => {
  const policy: TeamPolicy = { version: 1, rules: [], effortFloor: { coding: 'xhigh' }, modelFor: { coding: { anthropic: MODEL_IDS.anthropic.opus! } } }
  // Claude Code's own pick with the same rules (core/session.ts Env.policy).
  const env = { ...pluginEnv(), policy }
  const a = applied(onPrompt({ ...initialState('on'), baseTier: 'haiku' }, CODING, env, { asTask: true }).state, env)!
  const r = routeCommand(CODING, { ...DEFAULT_OPTIONS, repo: false }, REPO, null, NOW, null, { policy })
  expect([r.tier, r.effort]).toEqual([a.tier, a.effort])
  const plain = routeCommand(CODING, { ...DEFAULT_OPTIONS, repo: false }, REPO, null, NOW)
  expect(EFFORTS.indexOf(r.effort)).toBeGreaterThanOrEqual(EFFORTS.indexOf('xhigh'))
  expect(EFFORTS.indexOf(r.effort) >= EFFORTS.indexOf(plain.effort)).toBe(true)
  // Another vendor: the floor holds on Claude's scale, then that vendor's model reaches it.
  const o = routeCommand(CODING, { ...DEFAULT_OPTIONS, repo: false, vendor: 'openai' }, REPO, null, NOW, null, { policy })
  expect(o.calibration?.target.endsWith('xhigh') || EFFORTS.indexOf(o.effort) >= EFFORTS.indexOf('xhigh')).toBe(true)
})

// ---------------------------------------------------------------------------------------------
// New models in the tables, and the verdict on them (core/verdict.ts).

import { noticeModels, validSeen, verdictReport } from '../adapters/engine'
import { currentPicks, modelVerdict, tableModels, verdictText } from '../core/verdict'
import { emptyOutcomes, recordProviderOutcome } from '../core/providers'

test('new models: noticed as Claude Code notices them (a first run only takes note), with the command for the verdict', () => {
  const all = tableModels()
  const first = noticeModels(null)
  expect(first).toEqual({ next: { seen: all, fresh: [] }, note: null })
  expect(noticeModels({ seen: all, fresh: ['openai/gpt-6.2-sol'] })).toEqual({ next: null, note: null })
  const gone = ['openai/gpt-6.3-astra', 'google/gemini-4-carbon']
  const n = noticeModels({ seen: all.filter((k) => !gone.includes(k)), fresh: [] })
  expect(n.next).toEqual({ seen: all, fresh: gone })
  // The plugin's own words (hooks/notices.ts noticeNewModels), with the command in place of /mancer verdict.
  expect(n.note).toBe('ModelMancer: new models it now knows: GPT-6.3 Astra, Gemini 4 Carbon. modelmancer verdict shows what your own results say (no verdict until there are some).')
  // A model that left the tables: the list is kept current, nothing to say.
  expect(noticeModels({ seen: [...all, 'openai/gpt-5-old'], fresh: [] })).toEqual({ next: { seen: all, fresh: [] }, note: null })
  expect(validSeen({ seen: ['openai/gpt-6.2-sol', 'BAD KEY', 3], fresh: 'x' })).toEqual({ seen: ['openai/gpt-6.2-sol'], fresh: [] })
  expect(validSeen([1])).toBeNull()
})

test('verdict: the plugin\'s verdict from the results recorded on this machine, for the new models or the one named', () => {
  let o = emptyOutcomes()
  for (let i = 0; i < 12; i++) o = recordProviderOutcome(o, 'openai', 'gpt-6.2-sol', 'high', 'coding', i < 11 ? 'success' : 'failure')
  for (let i = 0; i < 12; i++) o = recordProviderOutcome(o, 'openai', 'gpt-6.1-terra', 'high', 'coding', 'success')
  const want = verdictText(modelVerdict({ model: 'gpt-6.1-terra', current: currentPicks(o, 'openai', 'gpt-6.1-terra'), local: o, tool: null, codebase: null })!)
  expect(verdictReport('gpt-6.1-terra', o, null)).toBe(want)
  expect(verdictReport(null, o, { seen: [], fresh: ['openai/gpt-6.1-terra'] })).toBe(want)
  expect(verdictReport(null, o, null)).toContain('No new models since ModelMancer last checked. modelmancer verdict <model id>')
  expect(verdictReport('not-a-model', o, null)).toBe("not-a-model: not in ModelMancer's tables.")
})

// ---------------------------------------------------------------------------------------------
// The observe-mode nudge (core/session.ts watchTask, observeNudge).

import { emptyWatch, noteAsked, observeNote, validWatch, watchFinished } from '../adapters/engine'
import { emptyWatched, observeNudge, observeNudgeMemory, OBSERVE_NUDGE_AFTER, watchTask } from '../core/session'

const watchSettings = (tool: 'opencode' | 'gemini-cli' | 'proxy', mode: 'on' | 'observe' = 'observe'): Settings => ({ tool, provider: 'openai', mode, floor: 'haiku', effort: null, fable: 'off', repo: { name: 'app', files: null, teamRules: null }, outcomes: null, only: null })

test('observe nudge: the model the tool asked for is kept once per task, by its table id; aliases and unknown models are not', () => {
  const st = watchSettings('opencode')
  const c = onUserText(newConversation('openai'), 'find the root cause of the race condition in the job queue', st, 1000).conversation
  const a = noteAsked(c, 'gpt-6.2-sol', 'high')
  expect(a.task!.asked).toEqual({ model: 'gpt-6.2-sol', effort: 'high' })
  expect(noteAsked(a, 'gpt-6-luna', 'low').task!.asked).toEqual({ model: 'gpt-6.2-sol', effort: 'high' })
  expect(noteAsked(c, 'gpt-6.2-sol-2026-11-01', null).task!.asked).toEqual({ model: 'gpt-6.2-sol', effort: null })
  expect(noteAsked(c, 'auto', 'high').task!.asked).toBeUndefined()
  expect(noteAsked(newConversation('openai'), 'gpt-6.2-sol', 'high').task).toBeNull()
})

test('observe nudge: a finished task is counted as Claude Code counts it, by role then effort against what the tool asked for', () => {
  const st = watchSettings('opencode')
  const c = onUserText(newConversation('openai'), 'find the root cause of the race condition in the job queue', st, 1000).conversation
  const pick = c.task!.pick
  const role = (id: string) => PROVIDER_TABLES.openai.models.find((m) => m.id === id)!.role
  const done = (asked: string, effort: 'low' | 'high' | 'max', requests: number) => ({ task: { ...noteAsked(c, asked, effort).task!, usage: { ...c.task!.usage, requests } }, outcome: 'good' as const })
  for (const asked of PROVIDER_TABLES.openai.models.map((m) => m.id)) {
    for (const effort of ['low', 'high', 'max'] as const) {
      const want = watchTask(emptyWatched(), { chosen: `${role(pick.model)} ${pick.effort}`, baseline: `${role(asked)} ${effort}` })
      expect(watchFinished(emptyWatched(), done(asked, effort, 9), st)).toEqual(want)
    }
  }
  // A short turn, on mode, a task with nothing to compare: not counted.
  expect(watchFinished(emptyWatched(), done('gpt-6.2-sol', 'high', 1), st)).toEqual(emptyWatched())
  expect(watchFinished(emptyWatched(), done('gpt-6.2-sol', 'high', 9), watchSettings('opencode', 'on'))).toEqual(emptyWatched())
  expect(watchFinished(emptyWatched(), { task: { ...c.task!, usage: { ...c.task!.usage, requests: 9 } }, outcome: 'good' }, st)).toEqual(emptyWatched())
})

test('observe nudge: the plugin\'s note and limits, in each tool\'s terms; never when the person set observe', () => {
  const now = Date.parse('2026-12-14T12:00:00Z')
  const m = { watched: { tasks: OBSERVE_NUDGE_AFTER, lighter: 4, more: 1 }, nudge: observeNudgeMemory() }
  const plugin = observeNudge(m.watched, m.nudge, now)!
  expect(plugin).toContain('/mancer on lets it pick, now and in new sessions.')
  const head = plugin.replace(' /mancer on lets it pick, now and in new sessions.', '')
  expect(observeNote(m, watchSettings('opencode'), false, now).note).toBe(`${head} modelmancer on lets it pick from its next session (or "mode": "on" in its options).`)
  expect(observeNote(m, watchSettings('gemini-cli'), false, now).note).toBe(`${head} modelmancer on lets it pick (or MODELMANCER_MODE=on).`)
  expect(observeNote(m, watchSettings('proxy'), false, now).note).toBe(`${head} Start the proxy with --on to let it pick.`)
  const n = observeNote(m, watchSettings('opencode'), false, now)
  expect(n.next).toEqual({ ...m, nudge: { shown: 1, lastAt: now, optedOut: false } })
  // Once a day, three times in all, as in the plugin.
  expect(observeNote(n.next!, watchSettings('opencode'), false, now + 3600_000).note).toBeNull()
  expect(observeNote({ ...m, nudge: { shown: 3, lastAt: 0, optedOut: false } }, watchSettings('opencode'), false, now).note).toBeNull()
  // The person chose observe, or the pick applies: nothing to say.
  expect(observeNote(m, watchSettings('opencode'), true, now)).toEqual({ note: null, next: null })
  expect(observeNote(m, watchSettings('opencode', 'on'), false, now)).toEqual({ note: null, next: null })
  expect(validWatch({ watched: { tasks: 3, lighter: 9, more: 0 }, nudge: { shown: 'x', lastAt: -1, optedOut: 1 } })).toEqual(emptyWatch())
  expect(validWatch(null)).toEqual(emptyWatch())
})

// ---------------------------------------------------------------------------------------------
// Reports from the tools' receipts, and the person's own setting in them (core/report.ts).

import { receiptsText, validReceipt, weekNoteFor, weekText, type AdapterReceipt } from '../adapters/engine'
import { learnedLines, receiptText, weekNote, weekReport, weekStart } from '../core/report'
import { providerModel, requestUsd } from '../core/providers'
import { isoWeek } from '../core/community'

const REPORT_NOW = Date.parse('2026-12-16T12:00:00Z')
const rcpt = (tool: string, id: number, endedAt: number, more: Partial<AdapterReceipt> = {}): AdapterReceipt =>
  ({ id, category: 'coding', reasons: ['a reason'], chosen: 'gpt-6.2-sol high', rival: null, usage: { input: 1000, output: 200, cacheRead: 3000, cacheWrite: 0, usd: 0.5, requests: 9 }, escalations: 0, outcome: 'good', quotaUsed: null, startedAt: endedAt - 60_000, endedAt, repo: 'app', baselineUsd: 0.8, baseline: 'gpt-6.3-astra high', size: 'medium', files: 0, planSteps: null, predictedUsd: null, helperUsd: 0, provider: 'openai', tool, model: 'gpt-6.2-sol', ...more }) as AdapterReceipt

test('receipts: the person\'s own setting is the model the tool asked for, priced as Claude Code prices it', () => {
  const st = { ...watchSettings('opencode', 'on') }
  const c = onUserText(newConversation('openai'), 'find the root cause of the race condition in the job queue', st, 1000).conversation
  const asked = noteAsked(c, 'gpt-6.3-astra', 'xhigh')
  const task = { ...asked.task!, usage: { ...asked.task!.usage, usd: 2, requests: 9 } }
  const p = task.pick
  const r = finishedRecords({ task, outcome: 'good' }, st, 5000).receipt!
  expect(r.baseline).toBe('gpt-6.3-astra xhigh')
  const want = (2 * requestUsd(providerModel('openai', 'gpt-6.3-astra')!, 'xhigh', 5000)) / requestUsd(providerModel('openai', p.model)!, p.effort, 5000)
  expect(Math.abs(r.baselineUsd - want)).toBeLessThan(1e-9)
  // Observing: the tool's own model ran, so the task cost what the setting does.
  const o = finishedRecords({ task, outcome: 'good' }, watchSettings('opencode'), 5000).receipt!
  expect(o.baselineUsd).toBe(2)
  expect(o.baseline).toBe('gpt-6.3-astra xhigh')
  // Nothing asked for that is in the table: as before.
  const plain = finishedRecords({ task: { ...c.task!, usage: { ...c.task!.usage, usd: 2, requests: 9 } }, outcome: 'good' }, st, 5000).receipt!
  expect(plain.baselineUsd).toBe(2)
  expect(plain.baseline).toBe('haiku medium')
  // A Claude task keeps the tier, as the plugin's receipts do.
  const cl = onUserText(newConversation('anthropic'), 'find the root cause of the race condition in the job queue', { ...st, provider: 'anthropic' }, 1000).conversation
  const ca = noteAsked(cl, 'claude-opus-5-5', 'high')
  expect(finishedRecords({ task: { ...ca.task!, usage: { ...ca.task!.usage, usd: 1, requests: 9 } }, outcome: 'good' }, { ...st, provider: 'anthropic' }, 5000).receipt!.baseline).toBe('opus high')
})

test('reports: modelmancer week is Claude Code\'s weekly report per tool; Gemini CLI without costs; learning once', () => {
  const thisWeek = REPORT_NOW - 3600_000
  const lastWeek = weekStart(REPORT_NOW) - 2 * 86400_000
  const oc = [rcpt('opencode', 1, thisWeek), rcpt('opencode', 2, lastWeek, { outcome: 'bad' })]
  const gm = [rcpt('gemini-cli', 1, thisWeek, { usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, usd: 0, requests: 9 }, baselineUsd: 0 })]
  const learned = { ...emptyLearned(), starts: { 'app|coding': { shift: -1, n: 9, changedAt: thisWeek, why: 'nine good on a cheaper start' } } } as unknown as Learned
  const text = weekText({ opencode: oc, 'gemini-cli': gm, proxy: [] }, learned, REPORT_NOW)
  expect(text).toContain(weekReport(oc, emptyLearned(), REPORT_NOW, { label: 'OpenCode on this machine' }))
  expect(text).toContain(weekReport(gm, emptyLearned(), REPORT_NOW, { label: 'Gemini CLI on this machine', noCost: "Gemini CLI's hooks see no token counts" }))
  expect(text).toContain("1 task (costs not known: Gemini CLI's hooks see no token counts)")
  expect(text).not.toContain('the proxy on this machine')
  expect(text.endsWith(['Learned this week (Claude picks):', ...learnedLines(learned, weekStart(REPORT_NOW)).map((l) => `  ${l}`)].join('\n'))).toBe(true)
  expect(weekText({}, null, REPORT_NOW, 'proxy')).toContain('ModelMancer · the proxy on this machine · week since')
  expect(weekText({}, null, REPORT_NOW)).toBe('No finished tasks in OpenCode, Gemini CLI or the proxy this week or last.')
  // modelmancer week last: the same report about last week.
  const back = weekText({ opencode: oc, 'gemini-cli': gm, proxy: [] }, learned, REPORT_NOW, null, true)
  expect(back).toBe(weekReport(oc, emptyLearned(), REPORT_NOW, { label: 'OpenCode on this machine', last: true }))
})

test('reports: modelmancer receipt shows the last tasks as /mancer receipt does, named by tool', () => {
  const list = [rcpt('opencode', 1, 1000), rcpt('gemini-cli', 4, 3000), rcpt('proxy', 7, 2000)]
  expect(receiptsText(list, 2)).toBe([`the proxy · ${receiptText(list[2]!)}`, `Gemini CLI · ${receiptText(list[1]!, false)}`].join('\n\n'))
  expect(receiptsText(list, 5, 'opencode')).toBe(`OpenCode · ${receiptText(list[0]!)}`)
  expect(receiptsText([], 3, 'proxy')).toBe('No finished tasks yet in the proxy.')
  expect(receiptText(list[1]!, false)).toContain('9 requests · tokens and cost not known here')
})

test('reports: the weekly note once a week per tool, in the command line\'s terms', () => {
  const last = [rcpt('opencode', 1, weekStart(REPORT_NOW) - 86400_000)]
  const w = weekNoteFor('opencode', last, null, REPORT_NOW)
  expect(w.week).toBe(isoWeek(REPORT_NOW))
  expect(w.note).toBe(weekNote(last, REPORT_NOW)!.replace('/mancer week last for details.', 'modelmancer week last shows the details.'))
  expect(weekNoteFor('opencode', last, isoWeek(REPORT_NOW), REPORT_NOW)).toEqual({ week: null, note: null })
  expect(weekNoteFor('gemini-cli', last, null, REPORT_NOW).note).toBe('ModelMancer last week: 1 task, 1 went well, 0 went badly. modelmancer week last shows the details.')
  // Nothing last week: the week is kept, nothing said.
  expect(weekNoteFor('proxy', [], null, REPORT_NOW)).toEqual({ week: isoWeek(REPORT_NOW), note: null })
})

test('reports: stored receipt lines are checked; older ones are completed as the plugin completes them', () => {
  const r = rcpt('proxy', 3, REPORT_NOW)
  expect(validReceipt(JSON.parse(JSON.stringify(r)))).toEqual({ ...r, short: false, predictedRequests: null, predictedPercent: null })
  expect(validReceipt({ ...r, startedAt: -1 })).toBeNull()
  const { helperUsd: _, short: __, ...older } = r as any
  expect(validReceipt(older)!.helperUsd).toBe(0)
  expect(validReceipt({ ...r, outcome: 'great' })).toBeNull()
  expect(validReceipt({ ...r, usage: { ...r.usage, usd: -1 } })).toBeNull()
  expect(validReceipt({ ...r, reasons: [1] })).toBeNull()
  expect(validReceipt('x')).toBeNull()
})

// ---------------------------------------------------------------------------------------------
// Learning from other machines, a learner's advice and fresher defaults, handed over by an add-on.

import { askVerdict, MAX_VERDICT_TEXT, policyHolder } from '../adapters/addon'
import { mergePeers, validLearned } from '../core/learn'
import { type Advice, validAdvice } from '../core/advice'
import { COMMUNITY_SCHEMA, type CommunityDefaults, validDefaults } from '../core/community'

/** The planner's options as the engine builds them (adapters/engine.ts optionsFor). */
const optionsForTest = (st: Settings) => ({ ...DEFAULT_OPTIONS, floor: st.floor, effort: st.effort, fable: st.fable, vendor: (st.provider === 'anthropic' ? 'claude' : st.provider) as any, tool: 'opencode' as const, repo: false, fixedEffort: st.fixedEffort ?? null, stretch: st.stretch ?? ('auto' as const) })
const advice = (over: Partial<Advice> = {}): Advice => ({ version: 1, starts: {}, helpers: {}, escalation: {}, split: {}, predict: {}, risky: {}, cats: {}, explain: [], ...over })

test('add-on learning: checked as Claude Code checks it, kept in memory, copied', () => {
  const h = policyHolder()
  const api = h.api('proxy')
  expect(h.learning()).toEqual({ peers: [], advice: null, defaults: null })
  const peer = wentBadly()
  expect(validLearned(peer)).toBe(true)
  expect(api.setPeers({ learned: [peer, { nope: 1 }, ...Array(12).fill(peer)] })).toEqual({ accepted: 10 })
  expect(h.learning().peers.length).toBe(10)
  expect(h.learning().peers[0]).not.toBe(peer)
  expect(api.setPeers({ learned: 'x' as any })).toEqual({ accepted: 0 })
  const a = advice({ starts: { 'app|coding': 1 } })
  expect(validAdvice(a)).toBe(true)
  expect(api.setAdvice({ advice: a })).toEqual({ accepted: true })
  expect(h.learning().advice).toEqual(a)
  expect(api.setAdvice({ advice: { version: 2 } })).toEqual({ accepted: false })
  expect(h.learning().advice).toEqual(a)
  expect(api.setAdvice({ advice: null })).toEqual({ accepted: true })
  expect(h.learning().advice).toBeNull()
  expect(api.setDefaults({ defaults: { schema: 9 } })).toEqual({ accepted: false })
  expect(h.learning().defaults).toBeNull()
})

test('add-on learning: other machines\' learning moves Claude picks exactly as the merged learning would, and is never stored', () => {
  const own = emptyLearned()
  const peers = [wentBadly()]
  const merged = mergePeers(own, peers)
  const withPeers = pickTask(CODING, base('anthropic', { learned: own, peers }), NOW)!
  expect(withPeers).toEqual(pickTask(CODING, base('anthropic', { learned: merged }), NOW)!)
  expect(rank(withPeers.need)).toBeGreaterThan(rank(pickTask(CODING, base('anthropic', { learned: own }), NOW)!.need))
  // The planner given the merged learning picks the same (as `modelmancer route` and Claude Code do).
  const r = routeCommand(CODING, optionsForTest(base('anthropic')), REPO, null, NOW, null, { learned: merged })
  expect(`${r.tier} ${r.effort}`).toBe(withPeers.need)
  // Other providers keep their own learning: no start shifts from anyone.
  expect(pickTask(CODING, base('openai', { peers }), NOW)).toEqual(pickTask(CODING, base('openai'), NOW))
  // What a finished task teaches is learned on this machine's own numbers, read fresh: the peers are not in it.
  const c = onUserText(newConversation('anthropic'), CODING, base('anthropic', { learned: own, peers }), NOW)
  const f = { task: { ...c.conversation.task!, usage: { ...c.conversation.task!.usage, requests: 9, usd: 0.4 } }, outcome: 'good' as const }
  const st = base('anthropic', { learned: own, peers })
  const taught = learnFinished(f, finishedRecords(f, st, NOW + 1).receipt, st, own, NOW + 1)
  expect(JSON.stringify(taught ?? own)).not.toContain(JSON.stringify(peers[0]!.starts))
})

test('add-on learning: a learner\'s advice moves Claude picks as the planner takes it; its review entries hold commits in every tool', () => {
  const a = advice({ starts: { 'app|coding': 1 } })
  const plain = pickTask(CODING, base('anthropic'), NOW)!
  const advised = pickTask(CODING, base('anthropic', { advice: a }), NOW)!
  expect(rank(advised.need)).toBeGreaterThan(rank(plain.need))
  const r = routeCommand(CODING, optionsForTest(base('anthropic')), REPO, null, NOW, null, { advice: a })
  expect(`${r.tier} ${r.effort}`).toBe(advised.need)
  expect(pickTask(CODING, base('openai', { advice: a }), NOW)).toEqual(pickTask(CODING, base('openai'), NOW))
  // Review advice: 'always' for a folder holds a commit there that the rules alone would let through.
  const rev = advice({ review: { 'app|docs': 'always' } })
  for (const p of ['anthropic', 'openai', 'google'] as ProviderId[]) {
    const c = onUserText(newConversation(p), CODING, base(p), NOW).conversation
    expect(holdCommit(c, 'git commit -m "docs"', ['docs/guide.md'], base(p)).held).toBeNull()
    expect(holdCommit(c, 'git commit -m "docs"', ['docs/guide.md'], base(p, { advice: rev })).held).not.toBeNull()
  }
})

test('add-on learning: fresher community defaults reach every provider\'s planner, as the planner takes them', () => {
  const fresh: CommunityDefaults = { schema: COMMUNITY_SCHEMA, generated: '2026-12-01', installs: 200, cats: { coding: { shift: 1, tasks: 500, installs: 60 } } }
  expect(validDefaults(fresh)).toBe(true)
  expect(policyHolder().api('opencode').setDefaults({ defaults: fresh })).toEqual({ accepted: true })
  for (const p of ['anthropic', 'openai', 'google'] as ProviderId[]) {
    const withDefaults = pickTask(CODING, base(p, { defaults: fresh }), NOW)!
    const r = routeCommand(CODING, optionsForTest(base(p, { defaults: fresh })), REPO, null, NOW, null, { community: fresh })
    // The model and effort picked (for another vendor the planner's `effort` is that model's own).
    expect(`${withDefaults.model} ${withDefaults.effort}`).toBe(`${String(r.model).replace(/^[a-z-]+\//, '')} ${r.effort}`)
  }
  expect(rank(pickTask(CODING, base('anthropic', { defaults: fresh }), NOW)!.need)).toBeGreaterThan(rank(pickTask(CODING, base('anthropic'), NOW)!.need))
})

// ---------------------------------------------------------------------------------------------
// Plan limits in the other tools: the stated plan, the weekly limit estimated from receipts and the
// pooled rate, the fit note, stretch auto from the estimate, and the commands.

import { fitNote, limitText, planEstimate, planTextOther, stretchByEstimate } from '../adapters/engine'
import { parseArgs } from '../cli/route'

/** Defaults with a pooled rate for Max 5x: 2% of the weekly limit per dollar, 4% on Opus. */
const RATED: CommunityDefaults = { schema: COMMUNITY_SCHEMA, generated: '2026-12-01', installs: 300, cats: {}, rates: { 'max5|*': { w: 2, installs: 40 }, 'max5|opus': { w: 4, installs: 35 } } }
const claudeRcpt = (id: number, endedAt: number, usd: number, chosen = 'sonnet medium') => rcpt('opencode', id, endedAt, { provider: 'anthropic', chosen, model: chosen.startsWith('opus') ? 'claude-opus-5-5' : 'claude-sonnet-5-5', usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, usd, requests: 9 } })

test('plan limits: the weekly limit estimated from the stated plan, the pooled rate and the last 7 days of Claude tasks', () => {
  expect(validDefaults(RATED)).toBe(true)
  const now = REPORT_NOW
  const list = [claudeRcpt(1, now - 3 * 3600_000, 5), claudeRcpt(2, now - 2 * 86400_000, 10, 'opus high'), claudeRcpt(3, now - 8 * 86400_000, 100), rcpt('proxy', 4, now - 3600_000, { usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, usd: 50, requests: 9 } })]
  const e = planEstimate(list, 'max5', RATED, now)!
  // $5 on Sonnet at 2%/$ and $10 on Opus at 4%/$; the old task and the OpenAI one do not count.
  expect(Math.abs(e.used - (10 + 40))).toBeLessThan(1e-6)
  expect(e.tasks).toBe(2)
  expect(Math.abs(e.perHour - (10 / 24))).toBeLessThan(1e-6)
  expect(e.runsOutAt).toBe(now + ((100 - 50) / (10 / 24)) * 3600_000)
  expect(e.installs).toBe(40)
  // No plan, pay per use, or no pooled rate for the plan: no estimate.
  expect(planEstimate(list, null, RATED, now)).toBeNull()
  expect(planEstimate(list, 'api', RATED, now)).toBeNull()
  expect(planEstimate(list, 'max20', RATED, now)).toBeNull()
  expect(planEstimate(list, 'max5', null, now)).toBeNull()
  // The texts: forecast and plan, in these tools' terms.
  expect(limitText(e, 'max5', now)).toContain('Forecast (estimated): weekly limit 50% used')
  expect(limitText(e, 'max5', now)).toContain('Claude Code and other tools on the same account use the same limit and are not counted here')
  expect(limitText(null, null, now)).toContain('no plan stated')
  expect(limitText(null, 'max20', now)).toContain('need data shared by other Max 20x users')
  expect(limitText(null, 'max20', now)).not.toContain('pooled')
  expect(planTextOther('max5', { installs: 40 })).toContain('data shared by 40 installs on this plan')
  expect(planTextOther(null, null)).toContain('modelmancer plan <plan>')
})

test('plan limits: the fit note gives the task\'s share; stretch auto starts from the estimate, as from a forecast in Claude Code', () => {
  const now = REPORT_NOW
  const e = planEstimate([claudeRcpt(1, now - 3600_000, 44), claudeRcpt(2, now - 2 * 86400_000, 1)], 'max5', RATED, now)!
  expect(Math.abs(e.used - (90))).toBeLessThan(1e-6)
  expect(fitNote(e, [0.5, 2], 'sonnet')).toBe('about 1–4% of the weekly limit (estimated)')
  expect(fitNote(e, [2, 6], 'sonnet')).toBe('about 4–12% of the weekly limit (estimated), may not fit what is left of it')
  expect(fitNote(null, [1, 2], 'sonnet')).toBeNull()
  expect(stretchByEstimate(e)).toContain('about 90% used by these tools (estimated)')
  const low = planEstimate([claudeRcpt(1, now - 3600_000, 5)], 'max5', RATED, now)!
  expect(stretchByEstimate(low)).toBeNull()
  // Stretch auto: a Claude pick starts lower with the estimate near the limit, never another provider's.
  const auto = base('anthropic', { stretch: 'auto' })
  const stretchedBy = (st: Settings) => !!onUserText(newConversation(st.provider), CODING, st, now).conversation.task!.kept?.task.stretch
  expect(stretchedBy({ ...auto, limits: e })).toBe(true)
  expect(stretchedBy(auto)).toBe(false)
  expect(stretchedBy({ ...auto, limits: low })).toBe(false)
  expect(stretchedBy({ ...auto, stretch: 'off', limits: e })).toBe(false)
  expect(stretchedBy({ ...base('openai', { stretch: 'auto' }), limits: e })).toBe(false)
  // As turned on: the same pick as stretch on.
  const on = onUserText(newConversation('anthropic'), CODING, { ...auto, stretch: 'on' }, now).conversation.task!.pick
  const est = onUserText(newConversation('anthropic'), CODING, { ...auto, limits: e }, now).conversation.task!.pick
  expect(`${est.model} ${est.effort}`).toBe(`${on.model} ${on.effort}`)
  // The note says why, once.
  const c = onUserText(newConversation('anthropic'), CODING, { ...auto, limits: e }, now).conversation
  expect((c.notes ?? []).join('\n')).toContain('stretch mode, the weekly limit is about 90% used by these tools (estimated)')
})

test('plan limits: modelmancer plan, forecast and learned parse as Claude Code\'s /mancer commands', () => {
  const d = {} as any
  expect(parseArgs(['plan'], d)).toEqual({ command: 'plan', plan: 'show' })
  expect(parseArgs(['plan', 'max', '20x'], d)).toEqual({ command: 'plan', plan: 'max20' })
  expect(parseArgs(['plan', 'unset'], d)).toEqual({ command: 'plan', plan: null })
  expect((parseArgs(['plan', 'team'], d) as any).message).toContain('team-standard or team-premium')
  expect(parseArgs(['forecast'], d)).toEqual({ command: 'forecast' })
  expect(parseArgs(['learned'], d)).toEqual({ command: 'learned' })
  expect(parseArgs(['forecast', 'x'], d).command).toBe('error')
})

test('OpenCode: a Claude pick\'s log line gives its share of the estimated weekly limit when a plan is stated', async () => {
  const hooks: Record<string, (ev: any) => unknown> = {}
  const ctx: any = {
    session: { hook: async (name: string, cb: any) => ((hooks[name] = cb), { dispose: async () => {} }), get: async () => ({ data: {} }) },
    model: { list: async () => ({ data: ['claude-haiku-5-5', 'claude-sonnet-5-5', 'claude-opus-5-5'].map((id) => ({ id, providerID: 'anthropic', enabled: true, variants: ['low', 'medium', 'high', 'xhigh'].map((v) => ({ id: v })) })) }) },
    tool: { hook: async (name: string, cb: any) => ((hooks[`tool.${name}`] = cb), { dispose: async () => {} }) },
    event: { subscribe: () => ({ async *[Symbol.asyncIterator]() {} }) },
  }
  const logs: string[] = []
  const io: IO = { repo: REPO, readOutcomes: () => null, writeRecord: () => {}, writeReceipt: () => {}, log: (l) => void logs.push(l), now: () => REPORT_NOW, env: { MODELMANCER_MODE: 'on' }, plan: () => 'max5', receipts: () => [claudeRcpt(1, REPORT_NOW - 3600_000, 5)], learning: () => ({ peers: [], advice: null, defaults: RATED }) }
  const a = createAdapter(ctx, io)
  const stop = await a.setup()
  await hooks.prompt!({ sessionID: 's1', messageID: 'm1', prompt: { text: CODING } })
  await hooks['experimental.model.resolve']!({ sessionID: 's1', agent: 'build', kind: 'primary', model: { providerID: 'anthropic', id: 'claude-sonnet-5-5' } })
  await stop()
  expect(logs.find((l) => l.startsWith('ModelMancer: using'))).toMatch(/% of the weekly limit \(estimated\)/)
})

// ---------------------------------------------------------------------------------------------
// The request range shown and learned (OpenCode, the proxy); Gemini CLI's usage estimated from the text.

import { lastAnswerTokens, textTokens } from '../adapters/gemini-cli/hook'
import { rangeKey } from '../core/estimate'

test('request range: Claude picks show it beside the cost, receipts keep it, and the range calibration learns from it', () => {
  const st = base('anthropic')
  const p = pickTask(CODING, st, NOW)!
  expect(p.requests).toBeDefined()
  const [lo, hi] = p.requests!
  expect(pickLine(p, false)).toContain(`, ${lo}–${hi} requests`)
  // Other providers: none shown, as the planner gives none.
  expect(pickTask(CODING, base('openai'), NOW)!.requests).toBeUndefined()
  const c = onUserText(newConversation('anthropic'), CODING, st, NOW).conversation
  const f = { task: { ...c.task!, usage: { ...c.task!.usage, usd: 0.4, requests: 40 } }, outcome: 'good' as const }
  const r = finishedRecords(f, st, NOW + 1000).receipt!
  expect(r.predictedRequests).toEqual([lo, hi])
  const learned = learnRanges(r, {})!
  expect(learned[rangeKey('requests', r.category, r.size)]).toBeDefined()
  expect(learned[rangeKey('usd', r.category, r.size)]).toBeDefined()
  // Usage estimated from the text teaches no range.
  expect(learnRanges({ ...r, estimated: true }, {})).toBeNull()
})

test('Gemini CLI: a main request\'s usage is estimated from its text and the answer before it; receipts say so and reports give costs', () => {
  const msgs = [{ role: 'user', parts: [{ text: 'x'.repeat(400) }] }, { role: 'model', parts: [{ text: 'y'.repeat(80) }] }, { role: 'user', parts: [{ text: 'z'.repeat(40) }] }]
  expect(lastAnswerTokens(msgs)).toBe(20)
  expect(lastAnswerTokens([{ role: 'user', parts: [{ text: 'q' }] }])).toBe(0)
  const state = new Map<string, Conversation>()
  const receipts: unknown[] = []
  const x: HookIO = { env: { MODELMANCER_MODE: 'on' }, now: () => NOW, repo: () => REPO, readOutcomes: () => null, readConversation: (id) => (state.has(id) ? JSON.parse(JSON.stringify(state.get(id))) : null), writeConversation: (id, c) => void state.set(id, JSON.parse(JSON.stringify(c))), writeRecord: () => {}, writeReceipt: (r) => void receipts.push(r), log: () => {} }
  const g = { session_id: 'g9', transcript_path: '/tmp/t.json', cwd: '/work/app', timestamp: '2026-12-14T12:00:00Z' }
  handle({ ...g, hook_event_name: 'BeforeAgent', prompt: CODING }, x)
  handle({ ...g, hook_event_name: 'BeforeModel', llm_request: { model: 'gemini-4-neon', messages: msgs } }, x)
  // A utility model's request only counts as a request.
  handle({ ...g, hook_event_name: 'BeforeModel', llm_request: { model: 'gemma-4-small', messages: msgs } }, x)
  const u = state.get('g9')!.task!.usage
  expect(u.input).toBe(textTokens(msgs)!)
  expect(u.output).toBe(20)
  expect(u.usd).toBeGreaterThan(0)
  expect(u.requests).toBe(2)
  handle({ ...g, hook_event_name: 'SessionEnd' }, x)
  const r = validReceipt(receipts[0])!
  expect(r.estimated).toBe(true)
  expect(receiptsText([r], 1)).toContain('Gemini CLI (costs estimated from the text, about four characters a token)')
  expect(receiptsText([r], 1)).toContain('$')
  expect(weekText({ 'gemini-cli': [r] }, null, NOW + 1000)).toContain('Gemini CLI on this machine (costs estimated from the text')
  // Older receipts without the mark keep the report without costs.
  const old = { ...r, estimated: undefined }
  expect(weekText({ 'gemini-cli': [old] }, null, NOW + 1000)).not.toContain('costs estimated')
})

// ---------------------------------------------------------------------------------------------
// Lessons for ModelMancer Pro's learner from the other tools; the learner's advice for helpers and
// escalations, as in Claude Code.

import { helperPick, lessonFor } from '../adapters/engine'
import { MODEL_GENERATION } from '../core/models'

const ADVICE0: Advice = { version: 1, starts: {}, helpers: {}, escalation: {}, split: {}, predict: {}, risky: {}, cats: {}, explain: [] }

test('lessons: a finished Claude task leaves a lesson in the plugin\'s shape, with hashed word features only', () => {
  const st = base('anthropic')
  let c = onUserText(newConversation('anthropic'), CODING, st, NOW).conversation
  for (let i = 0; i < 9; i++) c = onUsage(c, null, { input: 30_000, output: 1500, cacheRead: 0, cacheWrite: 0 })
  c = onCommand(c, 'npm test', false, st, '', NOW + 5000)
  const f = finishOpen(c).finished!
  const { receipt } = finishedRecords(f, st, NOW + 60_000)
  const l = lessonFor(f, { ...receipt!, tool: 'opencode' }, st)!
  expect(l).not.toBeNull()
  expect(l.tool).toBe('opencode')
  expect(l.repo).toBe(REPO.name)
  expect(l.outcome).toBe(receipt!.outcome)
  expect(l.category).toBe(receipt!.category)
  expect(l.requests).toBe(9)
  expect(l.predicted.usd).toEqual(receipt!.predictedUsd)
  expect(l.model).toBe(receipt!.model)
  expect(l.generation).toBe(MODEL_GENERATION)
  // Hashed word features: numbers below 4096, never the words.
  expect(l.features.length).toBeGreaterThan(0)
  expect(l.features.every((x) => /^\d+$/.test(x) && Number(x) < 4096)).toBe(true)
  expect(JSON.stringify(l)).not.toMatch(/endpoint|pagination|users/i)
  // Another provider, or the team's model: no lesson.
  const g = onUserText(newConversation('openai'), CODING, base('openai'), NOW).conversation
  const gf = finishOpen(g).finished!
  expect(lessonFor(gf, finishedRecords(gf, base('openai'), NOW).receipt, base('openai'))).toBeNull()
  expect(lessonFor({ ...f, task: { ...f.task, team: { model: 'claude-opus-5-5', effort: 'high' } } }, receipt, st)).toBeNull()
  expect(lessonFor(f, null, st)).toBeNull()
})

test('helpers: a learner\'s advice moves a Claude helper\'s level, as in Claude Code; never another provider\'s', () => {
  const brief = 'Implement the pagination helper in src/api/list.ts and update its callers'
  const jobs = ['read', 'review', 'decide', 'build', 'terminal']
  const cats = ['coding', 'debugging', 'search', 'review', 'planning', 'docs', 'refactor', 'testing', 'research', 'writing', 'small-edit', 'architecture', 'security']
  const up: Advice = { ...ADVICE0, helpers: Object.fromEntries(jobs.flatMap((j) => cats.map((c) => [`${j}|${c}`, 2]))) }
  const plain = helperPick(brief, 'claude-sonnet-5-5', base('anthropic'))!
  const advised = helperPick(brief, 'claude-sonnet-5-5', { ...base('anthropic'), advice: up })!
  expect(rank(advised.need)).toBeGreaterThan(rank(plain.need))
  const gpt = helperPick(brief, null, base('openai'))!
  expect(helperPick(brief, null, { ...base('openai'), advice: up })!.need).toBe(gpt.need)
})

test('helpers: the parent task\'s risky files raise a helper that writes code, as in Claude Code', () => {
  const st = base('anthropic')
  let c = onUserText(newConversation('anthropic'), SMALL, st, NOW).conversation
  c = onFileChanged(c, '/work/app/src/auth/session.ts', '/work/app', st, NOW + 1000)
  const brief = 'Implement the token refresh in src/auth/session.ts'
  const alone = helperPick(brief, 'claude-sonnet-5-5', st)!
  const child = helperPick(brief, 'claude-sonnet-5-5', st, c.task!.kept!)!
  expect(rank(child.need)).toBeGreaterThan(rank(alone.need))
})

test('escalations: a learner\'s advice to go to a stronger model first is followed for Claude picks', () => {
  const run = (st: Settings) => {
    let c = onUserText(newConversation('anthropic'), CODING, st, NOW).conversation
    const start = c.task!.pick
    for (let i = 0; i < 3; i++) c = onCommand(c, 'npm test', true, st, 'FAIL tests/queue.test.ts\n  expected 1, received 0', NOW + (i + 1) * 1000)
    return { start, now: currentPick(c, st)!, notes: (c.notes ?? []).join('\n') }
  }
  const st = base('anthropic')
  const first = run({ ...st, advice: { ...ADVICE0, escalation: Object.fromEntries(['coding', 'debugging'].map((k) => [`${REPO.name}|${k}`, { maxAuto: 2, modelFirst: true }])) } })
  const plain = run(st)
  // The model step comes first (here the strongest model allowed already runs, so it says so).
  expect(first.notes).toContain('ModelMancer: more effort rarely fixed failures here')
  expect(plain.notes).not.toContain('more effort rarely fixed failures here')
  expect(TIERS.indexOf(tierOf(first.now.model)!)).toBeGreaterThanOrEqual(TIERS.indexOf(tierOf(first.start.model)!))
})

// ---------------------------------------------------------------------------------------------
// Corrections teach the vocabulary (a pin mid-task, m:wrong, a 👎 reason), and the commit review's
// verdict counts, as in Claude Code.

import { onReviewReport } from '../adapters/engine'
import { features as featuresOf, learnVocab, learnVocabFrom, wrongDirection } from '../core/learn'
import { lastAnswerText } from '../adapters/gemini-cli/hook'

test('vocabulary: learnVocabFrom over hashed features is the plugin\'s learnVocab; m:wrong notes read as Claude Code reads them', () => {
  const l = emptyLearned()
  expect(learnVocabFrom(l, featuresOf(CODING), 1)).toEqual(learnVocab(l, CODING, 1))
  expect(learnVocabFrom(l, [], 1)).toBe(l)
  expect(wrongDirection('too weak for this')).toBe(1)
  expect(wrongDirection('overkill, haiku would do')).toBe(-1)
  expect(wrongDirection('wrong kind of work')).toBe(0)
  for (const n of ['weak', 'opus was needed', 'not strong enough', "it wasn't strong enough", 'zu schwach', 'sonnet was too weak', 'too weak, needs fable', 'needed more effort', 'should have been opus', 'too weak and too slow']) expect(`${n}: ${wrongDirection(n, { tier: 'sonnet', effort: 'high' })}`).toBe(`${n}: 1`)
  for (const n of ['strong', 'too strong', 'opus was overkill', 'zu teuer', 'too expensive for a rename', 'sonnet would do', 'haiku is enough', 'a cheaper model would do']) expect(`${n}: ${wrongDirection(n, { tier: 'opus', effort: 'medium' })}`).toBe(`${n}: -1`)
  // A model or level by name points from what was picked: Opus is up from Sonnet, down from Fable, and says nothing on Opus or without a pick.
  expect(['sonnet', 'fable', 'opus'].map((tier) => wrongDirection('opus would do', { tier: tier as any, effort: 'high' }))).toEqual([1, -1, 0])
  expect(wrongDirection('opus was needed')).toBe(0)
  expect(wrongDirection('sonnet was needed', { tier: 'haiku', effort: 'high' })).toBe(1)
  expect([wrongDirection('xhigh was needed', { tier: 'opus', effort: 'medium' }), wrongDirection('low would do', { tier: 'opus', effort: 'medium' })]).toEqual([1, -1])
  // A direction said in words and a name pointing the other way: not guessed.
  expect(wrongDirection('it needs a stronger model, opus would do', { tier: 'fable', effort: 'high' })).toBe(0)
  // Both ways, a model named as the wrong one, or words about the work and not the pick: not guessed.
  for (const n of [
    'should not be opus', "it isn't a job for haiku", 'not too weak', "it wasn't too strong", 'too weak and too expensive', '', 'opus', 'haiku cannot do this', 'haiku failed', 'sonnet kept failing', 'opus was a waste', 'why opus for a rename?', 'opus war \u00fcbertrieben',
    'the font is too light', 'the threshold is too high', 'die Seite ist zu langsam', 'contrast too low', 'the password check is too weak', 'the page should be faster', 'use less padding',
  ]) expect(`${n}: ${wrongDirection(n)}`).toBe(`${n}: 0`)
})

test('vocabulary: a stronger pin mid-task, or m:wrong with a direction, teaches it for Claude picks in on mode; a pin with a new task does not', () => {
  const st = base('anthropic')
  const c = onUserText(newConversation('anthropic'), SMALL, st, NOW).conversation
  expect(tierOf(currentPick(c, st)!.model)).not.toBe('haiku')
  expect(tierOf(currentPick(c, st)!.model)).not.toBe('fable')
  const up = onUserText(c, 'm:fable', st, NOW + 1000)
  expect(up.teach).toEqual({ features: c.task!.features!, direction: 1 })
  expect((up.conversation.notes ?? []).join('\n')).toContain('ModelMancer: noted, the pick was too weak; learned for requests like this one')
  const down = onUserText(c, 'm:haiku', st, NOW + 1000)
  expect(down.teach).toEqual({ features: c.task!.features!, direction: -1 })
  expect((down.conversation.notes ?? []).join('\n')).toContain('the pick was stronger than needed')
  // The same pin again teaches nothing more.
  expect(onUserText(up.conversation, 'm:fable', st, NOW + 2000).teach).toBeUndefined()
  // m:wrong with a direction is the verdict on the task, learned from once, when it ends; without one it asks.
  const wrong = onUserText(c, 'm:wrong overkill for this', st, NOW + 1000)
  expect(wrong.teach).toBeUndefined()
  expect(wrong.conversation.task!.signals).toMatchObject({ feedback: 'down', feedbackWhy: 'too-costly' })
  expect(wrong.conversation.notes!.at(-1)).toContain('It will try a cheaper start for this kind of work sooner')
  const unsaid = onUserText(c, 'm:wrong not what I meant', st, NOW + 1000).conversation
  expect(unsaid.task!.signals.feedback).toBeNull()
  expect(unsaid.notes!.at(-1)).toContain('m:wrong too weak, or m:wrong too strong')
  // A pin typed with a new task's words: that task's setting.
  expect(onUserText(c, `m:opus ${DEBUG_TASK}`, st, NOW + 1000).teach).toBeUndefined()
  // Observe mode and other providers: nothing taught.
  const obs = base('anthropic', { mode: 'observe' })
  const co = onUserText(newConversation('anthropic'), SMALL, obs, NOW).conversation
  expect(onUserText(co, 'm:wrong too weak', obs, NOW + 1000).conversation.task!.signals.feedback).toBeNull()
  const g = onUserText(newConversation('openai'), SMALL, base('openai'), NOW).conversation
  expect(g.task!.features).toBeUndefined()
  // Every provider's picks hear the verdict (they learn per model and effort).
  expect(onUserText(g, 'm:wrong too weak', base('openai'), NOW + 1000).conversation.task!.signals.feedbackWhy).toBe('too-weak')
})

test('vocabulary: a 👎 reason teaches it when the task ends (m:bad too weak up, m:bad too costly down); receipts keep the verdict and why', () => {
  const st = base('anthropic')
  const run = (words: string) => {
    let c = onUserText(newConversation('anthropic'), CODING, st, NOW).conversation
    for (let i = 0; i < 9; i++) c = onUsage(c, null, { input: 30_000, output: 1500, cacheRead: 0, cacheWrite: 0 })
    c = onUserText(c, words, st, NOW + 5000).conversation
    const f = finishOpen(c).finished!
    const receipt = finishedRecords(f, st, NOW + 60_000).receipt!
    return { f, receipt, learned: learnFinished(f, receipt, st, emptyLearned(), NOW + 60_000) }
  }
  const weak = run('m:bad too weak')
  expect(weak.receipt.feedback).toBe('down')
  expect(weak.receipt.feedbackWhy).toBe('too-weak')
  expect(weak.learned!.vocabUpdates).toBe(1)
  expect(weak.learned!.vocab).toEqual(learnVocabFrom(emptyLearned(), weak.f.task.features!, 1).vocab)
  const costly = run('m:bad too costly')
  expect(costly.receipt.outcome).toBe('good')
  expect(costly.learned!.vocab).toEqual(learnVocabFrom(emptyLearned(), costly.f.task.features!, -1).vocab)
  // No reason, or another reason: the vocabulary is left alone.
  expect(run('m:bad').learned!.vocabUpdates).toBe(0)
  expect(run('m:good').learned?.vocabUpdates ?? 0).toBe(0)
})

test('commit review: the reviewer\'s REVIEW line is the task\'s verdict, as in Claude Code; ISSUES is an objection, CLEAN backs the result', () => {
  const st = base('anthropic')
  let c = onUserText(newConversation('anthropic'), CODING, st, NOW).conversation
  c = holdCommit(c, 'git commit -m auth', ['src/auth/session.ts'], st).conversation
  expect(c.task!.reviewPending).toBe(true)
  expect(onReviewReport(c, 'Looked at it.').task!.reviewPending).toBe(true)
  const issues = onReviewReport(c, 'Found a token leak.\nREVIEW: ISSUES')
  expect(issues.task!.signals.review).toBe('issues')
  expect(issues.task!.reviewPending).toBe(false)
  // Read once: a later report changes nothing.
  expect(onReviewReport(issues, 'REVIEW: CLEAN').task!.signals.review).toBe('issues')
  const clean = onReviewReport(c, 'All good.\nREVIEW: CLEAN')
  const withCommit = onCommand(clean, 'git commit -m auth', false, st)
  const f = finishOpen(withCommit).finished!
  expect(f.outcome).toBe('good')
  const r = finishedRecords(f, st, NOW + 60_000).receipt
  if (r) expect(r.review).toBe('clean')
  // No commit held: a helper's report says nothing.
  const free = onUserText(newConversation('anthropic'), CODING, st, NOW).conversation
  expect(onReviewReport(free, 'REVIEW: ISSUES')).toBe(free)
})

test('Gemini CLI: a held commit\'s review by the main model is read from its answer at the next request', () => {
  const msgs = [{ role: 'user', parts: [{ text: 'review it' }] }, { role: 'model', parts: [{ text: 'Checked the diff.\nREVIEW: ISSUES' }, { functionCall: { name: 'run_shell_command', args: { command: 'ls' } } }] }]
  expect(lastAnswerText(msgs)).toContain('REVIEW: ISSUES')
  expect(lastAnswerText([{ role: 'user', parts: [{ text: 'x' }] }])).toBe('')
  const state = new Map<string, Conversation>()
  const x: HookIO = { env: { MODELMANCER_MODE: 'on' }, now: () => NOW, repo: () => REPO, readOutcomes: () => null, readConversation: (id) => (state.has(id) ? JSON.parse(JSON.stringify(state.get(id))) : null), writeConversation: (id, c) => void state.set(id, JSON.parse(JSON.stringify(c))), writeRecord: () => {}, writeReceipt: () => {}, log: () => {}, stagedFiles: () => ['src/auth/session.ts'] }
  const g = { session_id: 'g7', transcript_path: '/tmp/t.json', cwd: '/work/app', timestamp: '2026-12-14T12:00:00Z' }
  handle({ ...g, hook_event_name: 'BeforeAgent', prompt: CODING }, x)
  const held = handle({ ...g, hook_event_name: 'BeforeTool', tool_name: 'run_shell_command', tool_input: { command: 'git commit -m auth' } }, x) as any
  expect(held.decision).toBe('deny')
  expect(state.get('g7')!.task!.reviewPending).toBe(true)
  handle({ ...g, hook_event_name: 'BeforeModel', llm_request: { model: 'gemini-4-neon', messages: msgs } }, x)
  expect(state.get('g7')!.task!.signals.review).toBe('issues')
})

// ---------------------------------------------------------------------------------------------
// Rework (a fix to a finished task's files, a check failing on them), the fresh-session advice's
// memory across sessions, and the agent's to-do list as the task's size, as in Claude Code.

import { learnRework, onPlanList, takeRework, workRef, type WorkRef } from '../adapters/engine'
import { LATER_REWORK_MS } from '../core/session'

/** A Claude task that changed src/queue/worker.ts and ran 9 requests, finished at `at`. */
function doneQueueTask(st: Settings, at = NOW) {
  let c = onUserText(newConversation(st.provider), CODING, st, at).conversation
  c = onFileChanged(c, '/work/app/src/queue/worker.ts', '/work/app', st, at + 1000)
  for (let i = 0; i < 9; i++) c = onUsage(c, null, { input: 30_000, output: 1500, cacheRead: 0, cacheWrite: 0 })
  return c
}

test('rework: a fix to the same files soon after counts the last task as not good enough, once, as in Claude Code', () => {
  const st = base('anthropic')
  let c = doneQueueTask(st)
  const ran = currentPick(c, st)!
  // The next request sounds like a fix and changes the same file: the last task needed rework.
  const next = onUserText(c, 'fix the bug in the worker, jobs are dropped again', st, NOW + 10 * 60_000)
  expect(next.newTask).toBe(true)
  c = next.conversation
  expect(c.lastFinished!.files).toEqual(['src/queue/worker.ts'])
  expect(c.task!.fix).toBe(true)
  c = onFileChanged(c, '/work/app/src/queue/worker.ts', '/work/app', st, NOW + 11 * 60_000)
  expect(c.rework).toBeDefined()
  const r = takeRework(c, NOW + 11 * 60_000)
  expect(r.rework!.model).toBe(ran.model)
  expect(r.record).toMatchObject({ v: 1, tool: 'opencode', provider: 'anthropic', model: ran.model, effort: ran.effort, category: 'coding', outcome: 'failure' })
  expect(r.lesson).toMatchObject({ outcome: 'bad', rework: true, category: 'coding', tool: 'opencode' })
  expect(r.note).toContain('needed fixing again')
  expect(r.conversation.rework).toBeUndefined()
  // Claude: its start hears a bad outcome.
  const l = learnRework(r.rework!, emptyLearned(), NOW)!
  expect(l.starts['app|coding']!.byShift[String(r.rework!.shift)]).toMatchObject({ bad: 1 })
  // Counted once.
  expect(onFileChanged(r.conversation, '/work/app/src/queue/worker.ts', '/work/app', st, NOW + 12 * 60_000).rework).toBeUndefined()
  // Not a fix, or observe mode, or long after: nothing.
  const plain = onUserText(doneQueueTask(st), 'add a dark mode toggle to the settings page', st, NOW + 10 * 60_000).conversation
  expect(onFileChanged(plain, '/work/app/src/queue/worker.ts', '/work/app', st, NOW + 11 * 60_000).rework).toBeUndefined()
  const obs = base('anthropic', { mode: 'observe' })
  const o = onUserText(doneQueueTask(obs), 'fix the bug in the worker, jobs are dropped again', obs, NOW + 10 * 60_000).conversation
  expect(onFileChanged(o, '/work/app/src/queue/worker.ts', '/work/app', obs, NOW + 11 * 60_000).rework).toBeUndefined()
  const late = onUserText(doneQueueTask(st), 'fix the bug in the worker, jobs are dropped again', st, NOW + 2 * 3600_000).conversation
  expect(late.task!.fix).toBe(true)
  // The earlier task ended when the fix was asked for: its files changed more than 45 minutes later.
  expect(onFileChanged(late, '/work/app/src/queue/worker.ts', '/work/app', st, NOW + 2 * 3600_000 + 46 * 60_000).rework).toBeUndefined()
  // Another provider: a failure for its own model; nothing for Claude's starts or Pro's learner.
  const g = base('openai')
  const gc = onUserText(doneQueueTask(g), 'fix the bug in the worker, jobs are dropped again', g, NOW + 10 * 60_000).conversation
  const gr = takeRework(onFileChanged(gc, '/work/app/src/queue/worker.ts', '/work/app', g, NOW + 11 * 60_000), NOW)
  expect(gr.record).toMatchObject({ provider: 'openai', outcome: 'failure' })
  expect(gr.lesson).toBeNull()
  expect(learnRework(gr.rework!, emptyLearned(), NOW)).toBeNull()
})

test('rework: a check failing on a file a task changed in another session (3 days) blames that task, not this one', () => {
  const ref: WorkRef = { id: 4, category: 'coding', shift: 0, size: 'medium', files: ['src/queue/worker.ts'], endedAt: NOW - 86400_000, risky: false, repo: 'app', tool: 'gemini-cli', provider: 'anthropic', model: 'claude-sonnet-5-5', effort: 'medium' }
  const st = base('anthropic', { recent: [ref] })
  let c = onUserText(newConversation('anthropic'), DEBUG_TASK, st, NOW).conversation
  c = onCommand(c, 'npm test', true, st, 'FAIL src/queue/worker.ts:12\n  expected 1, received 0', NOW + 1000)
  expect(c.rework).toEqual(ref)
  // The current task changed that file itself: its own failure, no blame.
  let own = onUserText(newConversation('anthropic'), DEBUG_TASK, st, NOW).conversation
  own = onFileChanged(own, 'src/queue/worker.ts', '', st, NOW + 500)
  expect(onCommand(own, 'npm test', true, st, 'FAIL src/queue/worker.ts:12', NOW + 1000).rework).toBeUndefined()
  // Older than 3 days, another repository, a passing check, or a file the output does not name: nothing.
  const old = base('anthropic', { recent: [{ ...ref, endedAt: NOW - LATER_REWORK_MS - 1 }] })
  expect(onCommand(onUserText(newConversation('anthropic'), DEBUG_TASK, old, NOW).conversation, 'npm test', true, old, 'FAIL src/queue/worker.ts', NOW + 1000).rework).toBeUndefined()
  const other = base('anthropic', { recent: [{ ...ref, repo: 'shop' }] })
  expect(onCommand(onUserText(newConversation('anthropic'), DEBUG_TASK, other, NOW).conversation, 'npm test', true, other, 'FAIL src/queue/worker.ts', NOW + 1000).rework).toBeUndefined()
  const base2 = onUserText(newConversation('anthropic'), DEBUG_TASK, st, NOW).conversation
  expect(onCommand(base2, 'npm test', false, st, 'ok src/queue/worker.ts', NOW + 1000).rework).toBeUndefined()
  expect(onCommand(base2, 'npm test', true, st, 'FAIL src/queue/worker.tsx', NOW + 1000).rework).toBeUndefined()
  // Counted once in a conversation.
  const taken = takeRework(c, NOW + 2000).conversation
  expect(onCommand(taken, 'npm test', true, st, 'FAIL src/queue/worker.ts', NOW + 3000).rework).toBeUndefined()
})

test('rework: a finished task\'s ref names its files, kind, level and the model it ran on; none without files', () => {
  const st = base('anthropic')
  const c = doneQueueTask(st)
  const f = finishOpen(c).finished!
  const r = workRef(f, st, NOW + 60_000)!
  expect(r).toMatchObject({ files: ['src/queue/worker.ts'], category: 'coding', repo: 'app', tool: 'opencode', provider: 'anthropic', model: currentPick(c, st)!.model, endedAt: NOW + 60_000 })
  expect(r.shift).toBe(f.task.pick.learn!.level)
  let none = onUserText(newConversation('anthropic'), CODING, st, NOW).conversation
  none = onUsage(none, null, { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 })
  expect(workRef(finishOpen(none).finished!, st, NOW)).toBeNull()
})

test('fresh-session advice: its quiet hour and quiet week hold across the tool\'s sessions (nudges.json), as in Claude Code', () => {
  const big = (st: Settings) => {
    let c = onUserText(newConversation('openai'), DEBUG_TASK, st, NOW).conversation
    c = onFileChanged(c, 'src/queue/worker.ts', '', st, NOW)
    c = onUsage(c, null, { input: 2000, output: 100, cacheRead: 158_000, cacheWrite: 0 })
    c = notesFor(c, null).conversation
    return onUserText(c, CODING, st, NOW + 1000)
  }
  const first = big(base('openai'))
  expect(notesFor(first.conversation, null).notes.join('\n')).toContain('fresh session')
  // The memory to keep: shown now, never pending in the file.
  expect(first.nudge).toMatchObject({ lastAt: NOW + 1000, pending: false })
  // Another session within the hour: quiet.
  const again = big(base('openai', { freshMemory: first.nudge! }))
  expect(notesFor(again.conversation, null).notes).toEqual([])
  // Snoozed for the week after three passed over: quiet in any session.
  const snoozed = big(base('openai', { freshMemory: { lastAt: 0, ignored: 0, snoozeUntil: NOW + 86400_000, pending: false } }))
  expect(notesFor(snoozed.conversation, null).notes).toEqual([])
  // Long after: it speaks again.
  const later = big(base('openai', { freshMemory: { ...first.nudge!, lastAt: NOW - 2 * 3600_000 } }))
  expect(notesFor(later.conversation, null).notes.join('\n')).toContain('fresh session')
})

test('to-do list: the agent\'s plan steps size the task and re-plan its pick, as TodoWrite in Claude Code; receipts keep them', () => {
  const st = base('anthropic')
  let c = onUserText(newConversation('anthropic'), SMALL, st, NOW).conversation
  const before = c.task!.kept!.task.size
  const todos = Array.from({ length: 12 }, (_, i) => ({ content: `step ${i}`, status: 'pending' }))
  c = onPlanList(c, { todos }, st, NOW + 1000)
  expect(c.task!.kept!.task.size.planSteps).toBe(12)
  expect(c.task!.kept!.task.size.size).toBe('large')
  expect(before.size).not.toBe('large')
  // The same list again changes nothing.
  expect(onPlanList(c, { todos }, st, NOW + 2000)).toBe(c)
  for (let i = 0; i < 9; i++) c = onUsage(c, null, { input: 30_000, output: 1500, cacheRead: 0, cacheWrite: 0 })
  expect(finishedRecords(finishOpen(c).finished!, st, NOW + 60_000).receipt!.planSteps).toBe(12)
})

// ---------------------------------------------------------------------------------------------
// The second opinion (core/second.ts), off by default as in Claude Code.

import { opinionAsk } from '../adapters/engine'
import { askOpinion, envAuth, opinionReply, opinionRequest } from '../adapters/opinion'

const UNSURE = 'the thing with the export page from yesterday needs another look please, our partner mentioned it twice already'

test('second opinion: asked only when on, for every new task, 60 a conversation; its kind of work is picked for', () => {
  const on = base('anthropic', { secondOpinion: true })
  expect(opinionAsk(newConversation('anthropic'), UNSURE, base('anthropic'))).toBeNull()
  expect(opinionAsk(newConversation('anthropic'), UNSURE, { ...on, mode: 'observe' })).toBeNull()
  expect(opinionAsk(newConversation('anthropic'), CODING, on)).not.toBeNull()
  expect(opinionAsk(newConversation('anthropic'), 'ok', on)).toBeNull()
  const ask = opinionAsk(newConversation('anthropic'), UNSURE, on)!
  expect(ask.model).toBe('claude-haiku-5-5')
  expect(ask.prompt).toContain('export page')
  expect(opinionAsk(newConversation('openai'), UNSURE, { ...on, provider: 'openai' })!.model).toBe(PROVIDER_TABLES.openai.models.find((m) => m.role === 'haiku')!.id)
  expect(opinionAsk({ ...newConversation('anthropic'), opinions: 60 }, UNSURE, on)).toBeNull()
  // Applied at the new task: a hard security task is picked at least as strong, and counted.
  const plain = onUserText(newConversation('anthropic'), UNSURE, on, NOW)
  const told = onUserText(newConversation('anthropic'), UNSURE, { ...on, opinion: { opinion: { category: 'security', sensitive: false } } }, NOW)
  expect(told.conversation.opinions).toBe(1)
  expect(told.conversation.task!.pick.category).toBe('security')
  expect(told.pick!.reasons.join(' ')).toContain('read by a small model')
  const rank = (m: string) => ['haiku', 'sonnet', 'opus', 'fable'].indexOf(providerModel('anthropic', m)!.role)
  expect(rank(told.pick!.model)).toBeGreaterThanOrEqual(rank(plain.pick!.model))
  expect(EFFORTS.indexOf(told.pick!.effort) >= EFFORTS.indexOf(plain.pick!.effort) || rank(told.pick!.model) > rank(plain.pick!.model)).toBe(true)
  // Asked and nothing usable: counted, the rules stand.
  const empty = onUserText(newConversation('anthropic'), UNSURE, { ...on, opinion: { opinion: null } }, NOW)
  expect(empty.conversation.opinions).toBe(1)
  expect(empty.pick).toEqual(plain.pick)
})

test('second opinion call: each provider\'s request, its answer, the key from the environment, and every failure is null', async () => {
  const ask = { model: 'claude-haiku-5-5', system: 'S', prompt: 'P' }
  const a = opinionRequest('anthropic', ask, { base: 'https://api.anthropic.com', key: 'k1' })!
  expect(a.url).toBe('https://api.anthropic.com/v1/messages')
  expect(a.headers).toMatchObject({ 'x-api-key': 'k1', 'anthropic-version': '2023-06-01', 'content-type': 'application/json' })
  expect(JSON.parse(a.body)).toEqual({ model: 'claude-haiku-5-5', max_tokens: 60, system: 'S', messages: [{ role: 'user', content: 'P' }], thinking: { type: 'disabled' }, output_config: { effort: 'low' } })
  const o = opinionRequest('openai', { ...ask, model: 'm' }, { base: 'https://api.openai.com', key: 'k2' })!
  expect(o.url).toBe('https://api.openai.com/v1/chat/completions')
  expect(o.headers.authorization).toBe('Bearer k2')
  const g = opinionRequest('google', { ...ask, model: 'gemini-3.8-flash' }, { base: 'https://generativelanguage.googleapis.com', key: 'k3' })!
  expect(g.url).toBe('https://generativelanguage.googleapis.com/v1beta/models/gemini-3.8-flash:generateContent')
  expect(g.headers['x-goog-api-key']).toBe('k3')
  expect(g.url).not.toContain('k3')
  // xAI: the Responses API at low effort; Mistral at low effort; DeepSeek and Qwen with thinking off. Bearer keys, never in the URL.
  const x = opinionRequest('xai', { ...ask, model: 'grok-4.7' }, { base: 'https://api.x.ai', key: 'kx' })!
  expect(x.url).toBe('https://api.x.ai/v1/responses')
  expect(x.headers.authorization).toBe('Bearer kx')
  expect(JSON.parse(x.body)).toMatchObject({ model: 'grok-4.7', instructions: 'S', input: 'P', reasoning: { effort: 'low' } })
  const mi = opinionRequest('mistral', { ...ask, model: 'mistral-large-4' }, { base: 'https://api.mistral.ai', key: 'km' })!
  expect(mi.url).toBe('https://api.mistral.ai/v1/chat/completions')
  expect(JSON.parse(mi.body)).toMatchObject({ model: 'mistral-large-4', reasoning_effort: 'low', messages: [{ role: 'system', content: 'S' }, { role: 'user', content: 'P' }] })
  const d = opinionRequest('deepseek', { ...ask, model: 'deepseek-flash' }, { base: 'https://api.deepseek.com', key: 'kd' })!
  expect(d.url).toBe('https://api.deepseek.com/chat/completions')
  expect(JSON.parse(d.body)).toMatchObject({ model: 'deepseek-flash', thinking: { type: 'disabled' } })
  const q = opinionRequest('qwen', { ...ask, model: 'qwen4-max' }, { base: 'https://dashscope-intl.aliyuncs.com/compatible-mode', key: 'kq' })!
  expect(q.url).toBe('https://dashscope-intl.aliyuncs.com/compatible-mode/v1/chat/completions')
  expect(JSON.parse(q.body)).toMatchObject({ model: 'qwen4-max', enable_thinking: false })
  for (const r of [x, mi, d, q]) expect(r.url).not.toMatch(/k[xmdq]/)
  expect(opinionReply('xai', { output: [{ type: 'reasoning', summary: [] }, { type: 'message', content: [{ type: 'output_text', text: 'grok' }] }] })).toBe('grok')
  expect(opinionReply('xai', { output_text: 'direct' })).toBe('direct')
  expect(opinionReply('mistral', { choices: [{ message: { content: [{ type: 'thinking', thinking: [] }, { type: 'text', text: 'mis' }] } }] })).toBe('mis')
  expect(opinionReply('deepseek', { choices: [{ message: { content: 'ds' } }] })).toBe('ds')
  expect(opinionReply('qwen', { choices: [{ message: { content: '' } }] })).toBeNull()
  expect(opinionReply('anthropic', { stop_reason: 'end_turn', content: [{ type: 'text', text: 'hi' }] })).toBe('hi')
  expect(opinionReply('anthropic', { stop_reason: 'refusal', content: [{ type: 'text', text: 'hi' }] })).toBeNull()
  expect(opinionReply('openai', { choices: [{ message: { content: 'x' } }] })).toBe('x')
  expect(opinionReply('google', { candidates: [{ content: { parts: [{ text: 'y' }] } }] })).toBe('y')
  expect(opinionReply('google', null)).toBeNull()
  expect(envAuth('anthropic', {})).toBeNull()
  expect(envAuth('anthropic', { ANTHROPIC_API_KEY: 'k', ANTHROPIC_BASE_URL: 'https://gw.example/' })).toEqual({ base: 'https://gw.example', key: 'k' })
  expect(envAuth('openai', { OPENAI_API_KEY: 'k', OPENAI_BASE_URL: 'https://gw.example/v1' })).toEqual({ base: 'https://gw.example', key: 'k' })
  expect(envAuth('google', { GOOGLE_API_KEY: 'g' })!.key).toBe('g')
  expect(envAuth('xai', { XAI_API_KEY: 'k' })).toEqual({ base: 'https://api.x.ai', key: 'k' })
  expect(envAuth('mistral', { MISTRAL_API_KEY: 'k' })!.base).toBe('https://api.mistral.ai')
  expect(envAuth('deepseek', { DEEPSEEK_API_KEY: 'k' })!.base).toBe('https://api.deepseek.com')
  // Qwen's host depends on the account's region.
  expect(envAuth('qwen', { DASHSCOPE_API_KEY: 'k' })!.base).toBe('https://dashscope-intl.aliyuncs.com/compatible-mode')
  expect(envAuth('qwen', { DASHSCOPE_API_KEY: 'k', DASHSCOPE_BASE_URL: 'https://dashscope.aliyuncs.com/compatible-mode/v1' })!.base).toBe('https://dashscope.aliyuncs.com/compatible-mode')
  expect(envAuth('qwen', {})).toBeNull()
  // The model asked: the provider's small model, else its middle one, else the only one it has.
  expect(opinionModel('anthropic')).toBe('claude-haiku-5-5')
  expect(opinionModel('openai')).toBe('gpt-6-luna')
  expect(opinionModel('deepseek')).toBe('deepseek-flash')
  expect(opinionModel('xai')).toBe('grok-4.7')
  expect(opinionModel('mistral')).toBe('mistral-large-4')
  expect(opinionModel('qwen')).toBe('qwen4-max')
  const answer = (body: unknown, ok = true) => async () => ({ ok, json: async () => body })
  const auth = { base: 'https://api.anthropic.com', key: 'k' }
  expect(await askOpinion('anthropic', ask, auth, answer({ content: [{ type: 'text', text: '{"kind":"debugging","sensitive":false}' }] }))).toEqual({ category: 'debugging', sensitive: false })
  expect(await askOpinion('anthropic', ask, auth, answer({}, false))).toBeNull()
  expect(await askOpinion('anthropic', ask, auth, answer({ content: [{ type: 'text', text: 'not json' }] }))).toBeNull()
  expect(await askOpinion('anthropic', ask, auth, async () => { throw new Error('offline') })).toBeNull()
  const slow = (_u: string, init: { signal: AbortSignal }) => new Promise<never>((_, no) => init.signal.addEventListener('abort', () => no(new Error('aborted'))))
  expect(await askOpinion('anthropic', ask, auth, slow, 20)).toBeNull()
})

test("add-on verdict: a function or null; its text shown within the time limit, cleaned and cut, never thrown", async () => {
  const h = policyHolder()
  const api = h.api('route')
  expect(h.verdict()).toBeNull()
  expect(api.setVerdict({ verdict: 'text' })).toEqual({ accepted: false })
  expect(api.setVerdict({ verdict: { f: 1 } })).toEqual({ accepted: false })
  const asked: unknown[] = []
  expect(api.setVerdict({ verdict: async (q: unknown) => (asked.push(q), 'ModelMancer Pro: switch coding\u001b[31m\r\nkeep security\u2028') })).toEqual({ accepted: true })
  expect(await askVerdict(h.verdict(), { model: 'claude-opus-5-5', vs: null })).toBe('ModelMancer Pro: switch coding[31m\nkeep security')
  expect(asked).toEqual([{ model: 'claude-opus-5-5', vs: null }])
  // Not text, empty, thrown, rejected or late: nothing to show.
  for (const f of [async () => 42, async () => '  ', () => { throw new Error('x') }, async () => Promise.reject(new Error('y')), () => new Promise(() => undefined)]) {
    api.setVerdict({ verdict: f })
    expect(await askVerdict(h.verdict(), { model: 'm', vs: 'n' }, 20)).toBeNull()
  }
  // Cut to the limit.
  api.setVerdict({ verdict: () => 'x'.repeat(MAX_VERDICT_TEXT + 50) })
  expect((await askVerdict(h.verdict(), { model: 'm', vs: null }))!.length).toBe(MAX_VERDICT_TEXT)
  expect(api.setVerdict({ verdict: null })).toEqual({ accepted: true })
  expect(h.verdict()).toBeNull()
  expect(await askVerdict(null, { model: 'm', vs: null })).toBeNull()
})

import { soundsLikeFix } from '../core/session'
import { cancel, later, pause } from '../adapters/timers'

test('a fix is told by the plugin\'s own words (rework); the timers run and cancel', async () => {
  expect(soundsLikeFix('fix the bug in the worker, jobs are dropped again')).toBe(true)
  expect(soundsLikeFix('the login does not work')).toBe(true)
  expect(soundsLikeFix('add a dark mode toggle')).toBe(false)
  let ran = 0
  later(() => ran++, 1)
  const t = later(() => ran++, 1)
  cancel(t)
  cancel(undefined)
  await pause(20)
  expect(ran).toBe(1)
})

import { CACHE_WRITE_5M_FACTOR, costAt } from '../adapters/engine'
import { tokensOf } from '../proxy/rewrite'

test('requests are priced as the plugin prices them: Anthropic cache writes, long prompts, prices that change by date', () => {
  const t = { input: 1_000_000, output: 0, cacheRead: 0, cacheWrite: 0 }
  // Sonnet 5.5 at $2 input: a five-minute write at 1.25x, an hour's at 2x.
  expect(costAt('anthropic', 'claude-sonnet-5-5', { ...t, input: 0, cacheWrite: 1_000_000 })).toBe(2 * CACHE_WRITE_5M_FACTOR)
  expect(costAt('anthropic', 'claude-sonnet-5-5', { ...t, input: 0, cacheWrite: 1_000_000, cacheWrite1h: 1_000_000 })).toBe(4)
  expect(costAt('anthropic', 'claude-sonnet-5-5', { ...t, input: 0, cacheWrite: 1_000_000, cacheWrite1h: 400_000 })).toBeGreaterThan(2.5)
  // Haiku 5.5: the whole request at 5x past 100K-token prompts.
  const small = costAt('anthropic', 'claude-haiku-5-5', { input: 50_000, output: 1000, cacheRead: 0, cacheWrite: 0 })
  const big = costAt('anthropic', 'claude-haiku-5-5', { input: 150_000, output: 1000, cacheRead: 0, cacheWrite: 0 })
  expect(big / (150_000 * 0.1 / 1e6 + 1000 * 0.5 / 1e6)).toBeGreaterThan(4.99)
  expect(small).toBe((50_000 * 0.1 + 1000 * 0.5) / 1e6)
  // Gemini 3.8 Flash: the promotional price ends on 1 January 2027.
  const dec = costAt('google', 'gemini-3.8-flash', t, Date.parse('2026-12-20T00:00:00Z'))
  const jan = costAt('google', 'gemini-3.8-flash', t, Date.parse('2027-01-02T00:00:00Z'))
  expect(jan).toBe(dec * 2)
  // Grok 4.7: prompts over 200K tokens at the higher price. OpenAI bills no cache writes apart from input.
  expect(costAt('xai', 'grok-4.7', { ...t, input: 300_000 })).toBe(300_000 * 4 / 1e6)
  expect(costAt('openai', 'gpt-6.2-sol', { ...t, input: 0, cacheWrite: 1_000_000 })).toBe(2)
  expect(costAt('anthropic', 'nope', t)).toBe(0)
  // The proxy reads the hour's writes from Anthropic's usage.
  expect(tokensOf({ input_tokens: 10, output_tokens: 5, cache_creation_input_tokens: 100, cache_creation: { ephemeral_5m_input_tokens: 40, ephemeral_1h_input_tokens: 60 } })).toEqual({ input: 10, output: 5, cacheRead: 0, cacheWrite: 100, cacheWrite1h: 60 })
  expect(tokensOf({ input_tokens: 10, output_tokens: 5 })).toEqual({ input: 10, output: 5, cacheRead: 0, cacheWrite: 0 })
})
