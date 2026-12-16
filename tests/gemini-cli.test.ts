// The Gemini CLI hook with recorded payload shapes (packages/core/src/hooks/types.ts and
// hookTranslator.ts at gemini-cli 1ae374fd57f7) and an in-memory store.

import { expect, test } from 'claude-code/testing'
import { CHARS_PER_TOKEN, CLI_THINKING, handle, type HookIO, modeOf, offered, textTokens, viaProxy } from '../adapters/gemini-cli/hook'
import { contextAdvice } from '../core/session'
import { inTool } from '../adapters/engine'
import { pickLine } from '../adapters/engine'
import { tableModels } from '../core/verdict'
import { type AdapterReceipt, type Conversation, emptyWatch, type OutcomeRecord, type WatchMemory } from '../adapters/engine'
import { OBSERVE_NUDGE_AFTER } from '../core/session'

const DEBUG = 'find the root cause of the race condition in the job queue zebra-marker'
const base = { session_id: 'g1', transcript_path: '/tmp/t.json', cwd: '/work/app', timestamp: '2026-12-13T12:00:00Z' }

function io(env: Record<string, string> = {}) {
  const state = new Map<string, Conversation>()
  const receipts: AdapterReceipt[] = []
  const records: OutcomeRecord[] = []
  const logs: string[] = []
  const x: HookIO = {
    env,
    now: () => Date.parse('2026-12-13T12:00:00Z'),
    repo: () => ({ name: 'app', files: null, teamRules: null }),
    readOutcomes: () => null,
    readConversation: (id) => (state.has(id) ? JSON.parse(JSON.stringify(state.get(id))) : null),
    writeConversation: (id, c) => void state.set(id, JSON.parse(JSON.stringify(c))),
    writeRecord: (r) => void records.push(r),
    writeReceipt: (r) => void receipts.push(r),
    log: (l) => void logs.push(l),
  }
  return { x, state, receipts, records, logs }
}

const model = (m: string) => ({ ...base, hook_event_name: 'BeforeModel', llm_request: { model: m, messages: [{ role: 'user', content: 'x' }], config: { temperature: 1, topP: 0.95, topK: 64 } } })

test('settings: observe by default; the proxy takes over when Gemini CLI points at it; the model list can be narrowed', () => {
  expect(modeOf({})).toBe('observe')
  expect(modeOf({ MODELMANCER_MODE: 'on' })).toBe('on')
  expect(viaProxy({ GOOGLE_GEMINI_BASE_URL: 'http://127.0.0.1:4141' })).toBe(true)
  expect(viaProxy({ GOOGLE_GEMINI_BASE_URL: 'https://gw.example' })).toBe(false)
  expect(offered({})).toContain('gemini-4-neon')
  expect(offered({ MODELMANCER_GEMINI_MODELS: 'gemini-3.8-flash, not-a-model' })).toEqual(['gemini-3.8-flash'])
})

test('on: the user message picks a Gemini model; BeforeModel switches the main model only', () => {
  const s = io({ MODELMANCER_MODE: 'on' })
  const first = handle({ ...base, hook_event_name: 'BeforeAgent', prompt: DEBUG }, s.x)
  const c = s.state.get('g1')!
  // On screen, as Claude Code's status line: the pick, without its cost unless asked for.
  expect(first).toEqual({ systemMessage: pickLine(c.pick!, false, false) })
  expect(c.pick!.provider).toBe('google')
  // The pick is recorded at the thinking level Gemini CLI really sends (a hook cannot change it).
  expect(c.pick!.effort).toBe(CLI_THINKING)
  const out: any = handle(model('gemini-3.8-flash'), s.x)
  if (c.pick!.model === 'gemini-3.8-flash') expect(out).toEqual({})
  else expect(out).toEqual({ hookSpecificOutput: { hookEventName: 'BeforeModel', llm_request: { model: c.pick!.model } } })
  expect(handle(model('auto'), s.x)).toMatchObject({ hookSpecificOutput: { llm_request: { model: c.pick!.model } } })
  // A utility or other model is left alone, and the output never carries config (it would clear topP / topK).
  expect(handle(model('gemini-3.1-flash-lite'), s.x)).toEqual({})
  expect(JSON.stringify(handle(model('auto'), s.x))).not.toContain('config')
  expect(s.state.get('g1')!.task!.usage.requests).toBe(4)
  expect(JSON.stringify([...s.state.values()]) + s.logs.join('\n')).not.toContain('zebra-marker')
})

test('observe, off and proxy: nothing is switched', () => {
  for (const env of [{}, { MODELMANCER_MODE: 'off' }, { MODELMANCER_MODE: 'on', GOOGLE_GEMINI_BASE_URL: 'http://localhost:4141' }] as Record<string, string>[]) {
    const s = io(env)
    handle({ ...base, hook_event_name: 'BeforeAgent', prompt: DEBUG }, s.x)
    expect(handle(model('auto'), s.x)).toEqual({})
  }
  const s = io({})
  handle({ ...base, hook_event_name: 'BeforeAgent', prompt: DEBUG }, s.x)
  expect(s.logs[0]).toMatch(/would use Gemini/)
})

test('m:off and pins: the person decides', () => {
  const s = io({ MODELMANCER_MODE: 'on' })
  handle({ ...base, hook_event_name: 'BeforeAgent', prompt: 'm:opus ' + DEBUG }, s.x)
  // What it says is what runs.
  expect(s.logs.join('\n')).toContain('using Gemini 4 Carbon')
  expect(handle(model('auto'), s.x)).toMatchObject({ hookSpecificOutput: { llm_request: { model: 'gemini-4-carbon' } } })
  handle({ ...base, hook_event_name: 'BeforeAgent', prompt: 'm:off' }, s.x)
  expect(handle(model('auto'), s.x)).toEqual({})
})

test('outcomes: shell commands and the person\'s words; SessionEnd writes the receipt and the record', () => {
  const s = io({ MODELMANCER_MODE: 'on' })
  handle({ ...base, hook_event_name: 'BeforeAgent', prompt: DEBUG }, s.x)
  for (let i = 0; i < 9; i++) handle(model('auto'), s.x)
  handle({ ...base, hook_event_name: 'AfterTool', tool_name: 'run_shell_command', tool_input: { command: 'npm test' }, tool_response: { llmContent: 'ok', returnDisplay: 'ok' } }, s.x)
  expect(s.state.get('g1')!.task!.signals.checksPassedAtEnd).toBe(true)
  handle({ ...base, hook_event_name: 'AfterTool', tool_name: 'run_shell_command', tool_input: { command: 'npm test' }, tool_response: { llmContent: '', error: { message: 'exit 1' } } }, s.x)
  expect(s.state.get('g1')!.task!.signals.checksPassedAtEnd).toBe(false)
  handle({ ...base, hook_event_name: 'BeforeAgent', prompt: 'm:bad too weak' }, s.x)
  handle({ ...base, hook_event_name: 'SessionEnd', reason: 'exit' }, s.x)
  expect(s.receipts[0]).toMatchObject({ tool: 'gemini-cli', provider: 'google', outcome: 'bad', category: 'debugging', usage: { requests: 9 } })
  expect(s.records[0]).toMatchObject({ tool: 'gemini-cli', provider: 'google', effort: CLI_THINKING, category: 'debugging', outcome: 'failure' })
  expect(s.state.get('g1')!.task).toBeNull()
  // Bad input never throws.
  expect(handle(null, s.x)).toEqual({})
  expect(handle({ hook_event_name: 'Notification' }, s.x)).toEqual({})
})

test('team rules from an add-on: files the agent wrote raise the model for the rest of the task', () => {
  const s = io({ MODELMANCER_MODE: 'on' })
  const policy = { version: 1 as const, rules: [{ path: 'payments/**', model: 'opus' as const }] }
  const x = { ...s.x, policy: () => policy }
  handle({ ...base, hook_event_name: 'BeforeAgent', prompt: 'fix the typo in the README heading' }, x)
  handle({ ...base, hook_event_name: 'AfterTool', tool_name: 'write_file', tool_input: { file_path: '/work/app/payments/charge.ts', content: 'x' }, tool_response: { llmContent: 'ok' } }, x)
  expect(s.state.get('g1')!.task!.files).toEqual(['payments/charge.ts'])
  expect(handle(model('auto'), x)).toMatchObject({ hookSpecificOutput: { llm_request: { model: 'gemini-4-carbon' } } })
})

test('team rules from an add-on: the team\'s Gemini model for the kind of work; failing checks step up as in Claude Code', () => {
  const s = io({ MODELMANCER_MODE: 'on' })
  const policy = { version: 1 as const, rules: [], modelFor: { coding: { google: 'gemini-3.8-flash', openai: 'gpt-6-luna' } } }
  const x = { ...s.x, policy: () => policy }
  handle({ ...base, hook_event_name: 'BeforeAgent', prompt: 'add a dark mode toggle to the settings page' }, x)
  expect(s.state.get('g1')!.task!.team!.model).toBe('gemini-3.8-flash')
  expect(handle(model('auto'), x)).toMatchObject({ hookSpecificOutput: { llm_request: { model: 'gemini-3.8-flash' } } })
  // Retry, more effort, then a stronger model (core/failures.ts nextStep); the output tells the kind of failure.
  for (let i = 0; i < 3; i++) handle({ ...base, hook_event_name: 'AfterTool', tool_name: 'run_shell_command', tool_input: { command: 'npm test' }, tool_response: { llmContent: 'FAIL a.test.ts\nAssertionError: expected 3 to equal 4', error: { message: 'exit 1' } } }, x)
  expect(s.state.get('g1')!.task!.escalations).toBe(2)
  expect(s.state.get('g1')!.task!.stepUp).toBeDefined()
  expect(s.logs.some((l) => l.includes('failed again → more effort'))).toBe(true)
  // Nothing of the output is kept.
  expect(JSON.stringify([...s.state.values()])).not.toContain('AssertionError')
  const out: any = handle(model('auto'), x)
  expect(out.hookSpecificOutput?.llm_request?.model ?? 'unchanged').not.toBe('gemini-3.8-flash')
  // Not offered by this setup (MODELMANCER_GEMINI_MODELS): the own pick.
  const t = io({ MODELMANCER_MODE: 'on', MODELMANCER_GEMINI_MODELS: 'gemini-4-neon,gemini-4-carbon' })
  handle({ ...base, hook_event_name: 'BeforeAgent', prompt: 'add a dark mode toggle to the settings page' }, { ...t.x, policy: () => policy })
  expect(t.state.get('g1')!.task!.team).toBeUndefined()
})

test('commit review: BeforeTool holds a risky commit once; the main model reviews it on the reviewer\'s model until the next commit goes through', () => {
  const s = io({ MODELMANCER_MODE: 'on' })
  const dirs: string[] = []
  s.x.stagedFiles = (dir) => (dirs.push(dir), ['db/migrations/0042_orders.sql'])
  handle({ ...base, hook_event_name: 'BeforeAgent', prompt: 'rename the helper in the list view' }, s.x)
  const normal = (handle(model('auto'), s.x) as any).hookSpecificOutput.llm_request.model
  const tool = (command: string, extra: Record<string, unknown> = {}) => handle({ ...base, hook_event_name: 'BeforeTool', tool_name: 'run_shell_command', tool_input: { command, ...extra } }, s.x) as any
  expect(tool('npm test')).toEqual({})
  expect(dirs).toEqual([])
  const held = tool('git commit -m "orders status"', { dir_path: 'packages/db' })
  expect(held.decision).toBe('deny')
  expect(held.reason).toContain('ModelMancer held this commit for one independent review')
  expect(held.reason).toContain('yourself')
  expect(dirs).toEqual(['/work/app/packages/db'])
  // The review runs on the reviewer's model, at the level Gemini CLI runs.
  const reviewing = (handle(model('auto'), s.x) as any).hookSpecificOutput.llm_request.model
  expect(held.reason).toContain(`ModelMancer runs this review on `)
  expect(reviewing).not.toBe(normal)
  // The same diff goes through the second time, and the pick is back.
  expect(tool('git commit -m "orders status"')).toEqual({})
  expect((handle(model('auto'), s.x) as any).hookSpecificOutput?.llm_request?.model ?? normal).toBe(normal)
  // Other tools, observe mode, and MODELMANCER_COMMIT_REVIEW=off: never held.
  expect(handle({ ...base, hook_event_name: 'BeforeTool', tool_name: 'write_file', tool_input: { file_path: 'a' } }, s.x)).toEqual({})
  for (const env of [{ MODELMANCER_MODE: 'observe' }, { MODELMANCER_MODE: 'on', MODELMANCER_COMMIT_REVIEW: 'off' }] as Record<string, string>[]) {
    const o = io(env)
    o.x.stagedFiles = () => ['db/migrations/0042_orders.sql']
    handle({ ...base, hook_event_name: 'BeforeAgent', prompt: 'rename the helper in the list view' }, o.x)
    expect(handle({ ...base, hook_event_name: 'BeforeTool', tool_name: 'run_shell_command', tool_input: { command: 'git commit -m x' } }, o.x)).toEqual({})
  }
})

test('on screen: the pick at a new task (would use, in observe), its cost when asked for, the plugin\'s notes; off switches', () => {
  const show = (env: Record<string, string>, prompts: string[]) => {
    const s = io(env)
    return prompts.map((prompt) => (handle({ ...base, hook_event_name: 'BeforeAgent', prompt }, s.x) as any).systemMessage as string | undefined)
  }
  const [start, same] = show({ MODELMANCER_MODE: 'on' }, [DEBUG, 'ok, go on'])
  expect(start).toMatch(/^ModelMancer: using Gemini /)
  expect(start).not.toContain('$')
  // A message in the same task shows no pick again.
  expect(same ?? '').not.toContain('ModelMancer: using')
  expect(show({ MODELMANCER_MODE: 'observe' }, [DEBUG])[0]).toMatch(/^ModelMancer \(watching only\): would use Gemini .*\. modelmancer on applies it\.$/)
  expect(show({ MODELMANCER_MODE: 'on', MODELMANCER_STATUS_COST: 'on' }, [DEBUG])[0]).toContain('at API prices')
  expect(show({ MODELMANCER_MODE: 'on', MODELMANCER_STATUS_LINE: 'off' }, [DEBUG])[0]).toBeUndefined()
  expect(show({ MODELMANCER_MODE: 'on', MODELMANCER_NOTES: 'off' }, [DEBUG])[0]).toBeUndefined()
  expect(show({ MODELMANCER_MODE: 'on' }, ['m:off ' + DEBUG])[0]).toBeUndefined()
  // A note the plugin would toast (a risky file raised the pick) reaches the screen beside the tool's result.
  const s = io({ MODELMANCER_MODE: 'on' })
  handle({ ...base, hook_event_name: 'BeforeAgent', prompt: 'rename the helper in the list view' }, s.x)
  const after: any = handle({ ...base, hook_event_name: 'AfterTool', tool_name: 'write_file', tool_input: { file_path: '/work/app/db/migrations/0042_orders.sql', content: 'x' }, tool_response: { llmContent: 'ok' } }, s.x)
  expect(after.systemMessage ?? '').toBe(s.logs.filter((l) => !/^ModelMancer( \(watching only\))?: (using|would use) /.test(l)).slice(-1)[0] ?? '')
})

test('new models: noticed at a session\'s first message, on screen and in the log; not again in the session', () => {
  const s = io({ MODELMANCER_MODE: 'on' })
  const all = tableModels()
  let seen = { seen: all.filter((k) => k !== 'google/gemini-4-carbon'), fresh: [] as string[] }
  s.x.seenModels = () => seen
  s.x.keepSeenModels = (m) => void (seen = m)
  const first: any = handle({ ...base, hook_event_name: 'BeforeAgent', prompt: DEBUG }, s.x)
  expect(first.systemMessage).toContain('ModelMancer: new models it now knows: Gemini 4 Carbon. modelmancer verdict shows')
  expect(s.logs.some((l) => l.includes('new models it now knows'))).toBe(true)
  expect(seen).toEqual({ seen: all, fresh: ['google/gemini-4-carbon'] })
  const next: any = handle({ ...base, hook_event_name: 'BeforeAgent', prompt: 'ok, go on' }, s.x)
  expect(next.systemMessage ?? '').not.toContain('new models it now knows')
})

test('observe nudge: tasks watched against the model Gemini CLI asked for; the note on screen at a new task, never if observe was set', () => {
  const s = io({})
  let mem: WatchMemory = emptyWatch()
  s.x.watch = () => mem
  s.x.updateWatch = (g) => void (mem = g(mem) ?? mem)
  handle({ ...base, hook_event_name: 'BeforeAgent', prompt: DEBUG }, s.x)
  for (let i = 0; i < 9; i++) handle(model('gemini-4-carbon'), s.x)
  expect(s.state.get('s1')?.task?.asked ?? [...s.state.values()][0]!.task!.asked).toEqual({ model: 'gemini-4-carbon', effort: CLI_THINKING })
  handle({ ...base, hook_event_name: 'BeforeAgent', prompt: 'now write the release notes for version two' }, s.x)
  expect(mem.watched.tasks).toBe(1)
  // An alias says nothing about the model: the task is not compared.
  for (let i = 0; i < 9; i++) handle(model('auto'), s.x)
  handle({ ...base, hook_event_name: 'BeforeAgent', prompt: DEBUG }, s.x)
  expect(mem.watched.tasks).toBe(1)
  mem = { ...mem, watched: { tasks: OBSERVE_NUDGE_AFTER, lighter: 2, more: 0 } }
  const out: any = handle({ ...base, hook_event_name: 'BeforeAgent', prompt: 'now write the release notes for version two' }, s.x)
  expect(out.systemMessage).toContain(`ModelMancer has watched ${OBSERVE_NUDGE_AFTER} tasks: it would have picked a lighter setting for 2. modelmancer on lets it pick (or MODELMANCER_MODE=on).`)
  expect(mem.nudge.shown).toBe(1)
  // Observe set by the person: no note.
  const t = io({ MODELMANCER_MODE: 'observe' })
  let mem2: WatchMemory = { watched: { tasks: OBSERVE_NUDGE_AFTER, lighter: 2, more: 0 }, nudge: { shown: 0, lastAt: 0, optedOut: false } }
  t.x.watch = () => mem2
  t.x.updateWatch = (g) => void (mem2 = g(mem2) ?? mem2)
  const quiet: any = handle({ ...base, hook_event_name: 'BeforeAgent', prompt: DEBUG }, t.x)
  expect(quiet.systemMessage ?? '').not.toContain('has watched')
  expect(mem2.nudge.shown).toBe(0)
})

test('context advice: the conversation sized from the request\'s text, so the plugin\'s advice comes at a new task', () => {
  expect(textTokens([{ role: 'user', content: 'abcd'.repeat(10) }, { role: 'model', parts: [{ text: 'abcdefgh' }] }])).toBe(12)
  expect(textTokens(undefined)).toBeNull()
  expect(textTokens([])).toBeNull()
  const s = io({ MODELMANCER_MODE: 'on' })
  handle({ ...base, hook_event_name: 'BeforeAgent', prompt: DEBUG }, s.x)
  const big = 'x'.repeat(200_000 * CHARS_PER_TOKEN)
  for (let i = 0; i < 9; i++) handle({ ...base, hook_event_name: 'BeforeModel', llm_request: { model: 'auto', messages: [{ role: 'user', content: big }], config: {} } }, s.x)
  // An unrelated task: first the plugin's fresh-session note (core/session.ts freshNudge), in Gemini CLI's terms.
  const out: any = handle({ ...base, hook_event_name: 'BeforeAgent', prompt: 'now write the release notes for version two' }, s.x)
  expect(out.systemMessage).toContain('ModelMancer: this conversation is 200k tokens, and every request re-reads it. This task looks unrelated to the last one')
  expect(out.systemMessage).toContain('Ask for a handoff summary (goal, what is done, next steps) and paste it into a new conversation.')
  // Within the hour that note waits; the plugin's advice on keeping it smaller comes instead (contextAdvice).
  for (let i = 0; i < 9; i++) handle({ ...base, hook_event_name: 'BeforeModel', llm_request: { model: 'auto', messages: [{ role: 'user', content: big }], config: {} } }, s.x)
  const later: any = handle({ ...base, hook_event_name: 'BeforeAgent', prompt: DEBUG }, s.x)
  expect(later.systemMessage).toContain(inTool(contextAdvice({ contextTokens: 200_000 })!, 'gemini-cli'))
  // A utility model's request (not in Google's table) does not size the main conversation.
  const t = io({ MODELMANCER_MODE: 'on' })
  handle({ ...base, hook_event_name: 'BeforeAgent', prompt: DEBUG }, t.x)
  for (let i = 0; i < 9; i++) handle({ ...base, hook_event_name: 'BeforeModel', llm_request: { model: 'gemma-3-utility', messages: [{ role: 'user', content: big }], config: {} } }, t.x)
  const quiet: any = handle({ ...base, hook_event_name: 'BeforeAgent', prompt: 'now write the release notes for version two' }, t.x)
  expect(quiet.systemMessage ?? '').not.toContain('tokens, and every request rereads it')
})

test('weekly note: at a session\'s first message once a week, on screen, without costs', () => {
  const s = io({ MODELMANCER_MODE: 'on' })
  let noted: string | null = null
  const ended = s.x.now() - 8 * 86400_000
  s.x.receipts = () => [{ id: 1, category: 'coding', reasons: ['x'], chosen: 'gemini-4-carbon high', rival: null, usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, usd: 0, requests: 9 }, escalations: 0, outcome: 'bad', quotaUsed: null, startedAt: ended - 1000, endedAt: ended, repo: 'app', baselineUsd: 0, baseline: 'x', size: 'small', files: 0, planSteps: null, predictedUsd: null, helperUsd: 0, provider: 'google', tool: 'gemini-cli', model: 'gemini-4-carbon' } as AdapterReceipt]
  s.x.notedWeek = () => noted
  s.x.noteWeek = (w) => void (noted = w)
  const out: any = handle({ ...base, hook_event_name: 'BeforeAgent', prompt: DEBUG }, s.x)
  expect(out.systemMessage).toContain('ModelMancer last week: 1 task, 0 went well, 1 went badly. modelmancer week last shows the details.')
  expect(noted).toMatch(/^\d{4}-W\d{2}$/)
  const next: any = handle({ ...base, session_id: 'other', hook_event_name: 'BeforeAgent', prompt: DEBUG }, s.x)
  expect(next.systemMessage ?? '').not.toContain('last week')
})
