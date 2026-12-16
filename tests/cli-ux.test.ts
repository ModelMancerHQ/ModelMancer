// The command line's words: help and errors, route's output, plan and forecast, sharing, the add-on's
// sharing calls, notes on screen in OpenCode and Gemini CLI, the proxy's own words, and the receipts of
// tasks ModelMancer only watched.

import { expect, test } from 'claude-code/testing'
import { COMMANDS, commandHelp, DEFAULT_OPTIONS, forRoute, parseArgs, render, route, USAGE, workLabel } from '../cli/route'
import { finishedRecords, finishOpen, limitText, needLabel, newConversation, noteAsked, onUsage, onUserText, pickLine, pickName, planSetText, planTextOther, type Settings, verdictReport } from '../adapters/engine'
import { policyHolder } from '../adapters/addon'
import { INSTALL_PLACEHOLDER, type ShareIO, shareCommand } from '../adapters/share'
import { createAdapter, type IO } from '../adapters/opencode/adapter'
import { showNotes } from '../adapters/opencode/notes'
import { handle, type HookIO } from '../adapters/gemini-cli/hook'
import { DEFAULT_PROXY, startMode, parseProxyArgs, PROXY_USAGE, PROXY_VERSION } from '../proxy/handler'
import { logLine } from '../proxy/rewrite'
import { RELEASE } from '../core/release'
import { emptyOutcomes, recordProviderOutcome } from '../core/providers'
import type { Conversation } from '../adapters/engine'

const NOW = Date.parse('2026-12-14T12:00:00Z')
const NO_REPO = { name: 'app', files: null, teamRules: null }
const st = (over: Partial<Settings> = {}): Settings => ({ tool: 'opencode', provider: 'openai', mode: 'on', floor: 'haiku', effort: null, fable: 'credits', repo: NO_REPO, outcomes: null, only: null, ...over })

test('flags: -h and --help after any command give its help, never a task; -v is the version; unknown short options are refused', () => {
  for (const c of COMMANDS) {
    expect(parseArgs([c, '-h'])).toEqual(c === 'help' ? { command: 'help' } : { command: 'help', topic: c })
    expect(parseArgs([c, '--help'])).toEqual(c === 'help' ? { command: 'help' } : { command: 'help', topic: c })
  }
  expect(parseArgs(['route', '--floor', 'sonnet', '-h', 'fix', 'it'])).toEqual({ command: 'help', topic: 'route' })
  // After --, "-h" is the task's own word.
  expect(parseArgs(['route', '--', '-h'])).toMatchObject({ command: 'route', task: '-h' })
  expect(parseArgs(['help', 'record'])).toEqual({ command: 'help', topic: 'record' })
  expect(parseArgs(['-v'])).toEqual({ command: 'version' })
  expect(parseArgs(['version'])).toEqual({ command: 'version', full: true })
  expect((parseArgs(['route', '-x', 'fix']) as any).message).toBe('unknown option -x (to pass a task that starts with "-", put -- before it)')
  expect(parseArgs(['route', '-'])).toMatchObject({ task: '-' })
  // Help: the version and the aliases, commands by use.
  expect(USAGE).toContain('-v, --version')
  expect(USAGE).toContain('-h, --help')
  const at = (c: string) => USAGE.indexOf(`  modelmancer ${c}`)
  expect(at('route') < at('record') && at('record') < at('week') && at('week') < at('receipt') && at('receipt') < at('verdict')).toBe(true)
  expect(commandHelp('record')).toContain('bedrock')
  expect(commandHelp('route')).toContain('--floor <model>')
  expect(commandHelp('week')).toContain('modelmancer week')
})

test('errors name the bad value and the closest valid one; record takes route\'s providers', () => {
  const msg = (argv: string[]) => (parseArgs(argv) as { message?: string }).message ?? ''
  expect(msg(['route', '--floor', 'sonet', 'x'])).toContain('"sonet" is not a model --floor takes. Did you mean sonnet?')
  expect(msg(['route', '--effort', 'hihg', 'x'])).toContain('Did you mean high?')
  expect(msg(['route', '--format', 'jsno', 'x'])).toContain('Did you mean json?')
  expect(msg(['route', '--flor', 'x'])).toContain('Did you mean --floor?')
  expect(msg(['route', '--provider', 'opnai', 'x'])).toContain('Did you mean openai?')
  expect(msg(['rout', 'x'])).toContain('Did you mean route?')
  expect(msg(['record', '--provider', 'openai', '--model', 'gpt-6.2-sool', '--effort', 'high', '--category', 'coding', 'success'])).toContain('Did you mean gpt-6.2-sol?')
  expect(msg(['record', '--provider', 'openai', '--model', 'gpt-6.2-sol', '--effort', 'high', '--category', 'codng', 'success'])).toContain('Did you mean coding?')
  expect(msg(['record', '--provider', 'openai', '--model', 'gpt-6.2-sol', '--effort', 'high', '--category', 'coding', 'sucess'])).toContain('Did you mean success?')
  expect(msg(['record', '--tool', 'route'])).toContain('"route" is not a value --tool takes')
  for (const cloud of ['bedrock', 'vertex']) expect(parseArgs(['record', '--provider', cloud, '--model', 'claude-opus-5-5', '--effort', 'high', '--category', 'coding', 'success'])).toMatchObject({ command: 'record', record: { provider: 'anthropic' } })
  expect(msg(['receipt', '0'])).toContain('from 1 to 20')
  expect(parseArgs(['receipt', '30'])).toEqual({ command: 'receipt', tool: null, count: 20, capped: true })
  expect(msg(['plan', 'max6'])).toContain('Did you mean max5?')
  expect(msg(['share', 'of'])).toContain('Did you mean off?')
})

test('route for another provider: plain quality words with the next step, the default-model sentence as a note', () => {
  const o = { ...DEFAULT_OPTIONS, vendor: 'openai' as const, repo: false }
  const r = route('find the root cause of the flaky login test', o, NO_REPO, null, NOW)
  const text = render(r, 'text')
  expect(text).not.toMatch(/scale|prior only|Claude opus|list prices|OpenAI prices/)
  expect(text).toMatch(/quality: (below|expected to match) Claude Opus \(\w+\) on debugging by published scores/)
  if (!r.calibration!.reaches) expect(text).toContain('; for a stronger pick: --floor gpt-6.3-astra')
  const [, summary] = text.split('\n')
  expect(summary).not.toContain('default for OpenAI')
  expect(text).toContain('  note: GPT-6.2 Sol is the default for OpenAI')
  // JSON keeps every key; money to the cent.
  const j = JSON.parse(render(r, 'json'))
  for (const k of ['category', 'size', 'tier', 'effort', 'model', 'calibration', 'estimate', 'start', 'warnings']) expect(Object.hasOwn(j, k)).toBe(true)
  for (const n of j.estimate.usd) expect(Math.round(n * 100) / 100).toBe(n)
})

test('route: a migration reads as risky work, not "security"; planning says the build effort; Claude Code\'s words translated', () => {
  const mig = route('write a data migration for the orders table', { ...DEFAULT_OPTIONS, repo: false }, NO_REPO, null, NOW)
  expect(render(mig, 'text').split('\n')[1]).toMatch(/^ {2}data migration \(handled as risky work\) · /)
  expect(workLabel('security', ['security', 'data migration'])).toBe('security')
  expect(workLabel('debugging', ['data migration'])).toBe('debugging')
  const plan = route('design the architecture for a plugin system, plan first', { ...DEFAULT_OPTIONS, repo: false }, NO_REPO, null, NOW)
  const line = render(plan, 'text').split('\n').find((l) => l.includes('plan first'))!
  expect(plan.buildEffort).toBeDefined()
  expect(line).toBe(plan.buildEffort === plan.effort ? `  plan first, then build once the plan is approved (both at ${plan.effort} effort)` : `  plan first at ${plan.effort} effort, then build at ${plan.buildEffort} once the plan is approved`)
  // The stretch note in route's terms.
  const s = route('rename the variable count to total', { ...DEFAULT_OPTIONS, repo: false, stretch: 'on' }, NO_REPO, null, NOW)
  const t = render(s, 'text')
  expect(t).toContain('--stretch off (or MODELMANCER_STRETCH=off) turns it off.')
  expect(t).not.toContain('/mancer')
  expect(forRoute('Done. /mancer handoff writes a summary. Next.')).toBe('Done. Next.')
  expect(forRoute('See /mancer week.')).toBe('See modelmancer week.')
})

test('plan and forecast: plain about estimates that need other people\'s data; no repetition, one pair of brackets', () => {
  expect(planSetText('max5', null)).toBe("Plan set: Max 5x. Limit estimates for these tools need data shared by other Max 5x users, which isn't available yet; Claude Code measures your limit itself (/mancer forecast).")
  const empty = planTextOther(null, null)
  expect(empty).not.toMatch(/\([^()]*\(/)
  expect(empty.split('\n').length).toBe(3)
  const set = planTextOther('max5', null)
  expect(set).not.toContain('team-premium')
  expect(set).not.toContain('pooled')
  expect(limitText(null, 'max5', NOW)).not.toMatch(/pooled|shipped/)
  expect(planSetText(null, null)).toBe('Plan cleared.')
})

test('picks as people say them: "Opus high", the need capitalised; observe says it is watching and how to apply', () => {
  const r = onUserText(newConversation('anthropic'), 'fix the login redirect bug', st({ provider: 'anthropic' }), NOW)
  expect(pickName(r.pick!)).toMatch(/^(Haiku|Sonnet|Opus|Fable) (low|medium|high|xhigh|max)$/)
  expect(needLabel('opus high')).toBe('Opus high')
  const line = pickLine(r.pick!, true, false, null, 'MODELMANCER_MODE=on applies it.')
  expect(line).toMatch(/^ModelMancer \(watching only\): would use (Opus|Sonnet|Haiku) \w+ · .*\. MODELMANCER_MODE=on applies it\.$/)
  expect(pickLine(r.pick!, false, false, null, 'x')).not.toContain('. x')
})

test('add-on API: setTeamAsks takes { sharing: boolean } only, in memory; shareAnswer reads the command line\'s answer', () => {
  let answer: 'yes' | 'no' | 'unasked' = 'unasked'
  const h = policyHolder({ shareAnswer: () => answer })
  const api = h.api('opencode')
  expect(h.teamAsks()).toBe(false)
  for (const bad of [null, undefined, 1, 'yes', [], {}, { sharing: 'true' }, { sharing: 1 }, { sharing: true, extra: 1 }, { share: true }]) expect(api.setTeamAsks(bad as any)).toEqual({ accepted: false })
  expect(h.teamAsks()).toBe(false)
  expect(api.setTeamAsks({ sharing: true })).toEqual({ accepted: true })
  expect(h.teamAsks()).toBe(true)
  expect(api.setTeamAsks({ sharing: false })).toEqual({ accepted: true })
  expect(h.teamAsks()).toBe(false)
  expect(api.shareAnswer()).toBe('unasked')
  answer = 'no'
  expect(api.shareAnswer()).toBe('no')
  expect(policyHolder().api('proxy').shareAnswer()).toBe('unasked')
  expect(policyHolder({ shareAnswer: () => { throw new Error('x') } }).api('route').shareAnswer()).toBe('unasked')
})

test('verdict: results only on the model asked about say there is nothing to compare it with yet, and what to record', () => {
  let o = emptyOutcomes()
  o = recordProviderOutcome(o, 'openai', 'gpt-6.2-sol', 'high', 'coding', 'success', {})
  o = recordProviderOutcome(o, 'openai', 'gpt-6.2-sol', 'high', 'debugging', 'failure', {})
  const text = verdictReport('gpt-6.2-sol', o, null)
  expect(text).toContain('your 2 recorded results are all on this model, so there is nothing to compare it with yet. Record results on another OpenAI model first.')
  expect(text).not.toContain('nothing runs on')
  expect(verdictReport('gpt-6.2-sol', null, null)).toContain('Record results on OpenAI models first.')
})

test('a watched task\'s receipt: the actual cost stays the baseline, and it says what the pick would have cost', () => {
  const s = st({ mode: 'observe' })
  let c = onUserText(newConversation('openai'), 'find the root cause of the flaky login test', s, NOW).conversation
  c = noteAsked(c, 'gpt-6.3-astra', 'high')
  for (let i = 0; i < 6; i++) c = onUsage(c, 'gpt-6.3-astra', { input: 4000, output: 800, cacheRead: 0, cacheWrite: 0 })
  const f = finishOpen(c).finished!
  const { receipt } = finishedRecords(f, s, NOW + 60_000)
  expect(receipt!.observed).toBe(true)
  expect(receipt!.baselineUsd).toBe(receipt!.usage.usd)
  expect(receipt!.pickUsd!).toBeGreaterThan(0)
  // The pick is cheaper than Astra high here, so it would have cost less.
  expect(receipt!.pickUsd!).toBeLessThan(receipt!.usage.usd)
  // Picked (on mode): no observed mark, no pickUsd.
  const on = finishedRecords(f, st(), NOW + 60_000).receipt!
  expect(on.observed).toBeUndefined()
  expect(on.pickUsd).toBeUndefined()
})

test('share: status in plain words, the preview without a random id or fences, share on explains route\'s tools', () => {
  const f: Record<string, string> = {}
  let n = 0
  const io: ShareIO = { read: (name) => f[name] ?? null, write: (name, text) => void (f[name] = text), newId: () => `id-${++n}` }
  const status = shareCommand(io, 'status', NOW, () => 0.5)
  expect(status.split('\n')[0]).toBe("Community sharing from the command line: off (you haven't answered yet).")
  const p1 = shareCommand(io, 'preview', NOW, () => 0.5)
  const p2 = shareCommand(io, 'preview', NOW, () => 0.5)
  expect(p1).toBe(p2)
  expect(p1).toContain(`"install": "${INSTALL_PLACEHOLDER}"`)
  expect(p1).not.toContain('```')
  expect(p1).not.toContain('/mancer plan (')
  const on = shareCommand(io, 'on', NOW)
  expect(on).toContain('the picks it gives for any tool, such as Antigravity or Kiro')
  expect(shareCommand(io, 'status', NOW).split('\n')[0]).toBe('Community sharing from the command line: on (since 2026-12-14).')
  shareCommand(io, 'off', NOW)
  expect(shareCommand(io, 'status', NOW).split('\n')[0]).toBe('Community sharing from the command line: off (you said no).')
})

test('OpenCode: notes go to the screen through notify (within the toast limits), the welcome once, the sharing question only where it can be seen', async () => {
  const hooks: Record<string, (ev: any) => unknown> = {}
  const ctx: any = {
    options: { mode: 'observe' },
    session: { hook: async (name: string, cb: any) => ((hooks[name] = cb), { dispose: async () => {} }), get: async () => ({ data: {} }) },
    model: { list: async () => ({ data: [] }) },
    tool: { hook: async (name: string, cb: any) => ((hooks[`tool.${name}`] = cb), { dispose: async () => {} }) },
    event: { subscribe: () => ({ async *[Symbol.asyncIterator]() {} }) },
  }
  const logs: string[] = []
  const shown: { line: string; ask: boolean }[] = []
  let welcomed = false
  let asked = 0
  const io: IO = {
    repo: NO_REPO, readOutcomes: () => null, writeRecord: () => {}, writeReceipt: () => {}, log: (l) => void logs.push(l), now: () => NOW, env: {},
    notify: (line, ask = false) => void shown.push({ line, ask }),
    welcomed: () => welcomed,
    markWelcomed: () => void (welcomed = true),
    shareQuestion: () => ({ text: 'ModelMancer: share? Yes: modelmancer share on', shown: () => void asked++ }),
  }
  const stop = await createAdapter(ctx, io).setup()
  await stop()
  expect(shown.map((s) => s.line)[0]).toMatch(/^ModelMancer is watching: .*Running modelmancer on \(or "mode": "on" in the plugin's options\) lets it pick\./)
  expect(shown.find((s) => s.ask)?.line).toBe('ModelMancer: share? Yes: modelmancer share on')
  // Whoever shows it marks it asked (the TUI part or the command line), not the adapter.
  expect(asked).toBe(0)
  expect(logs).toContain(shown[0]!.line)
  // Started again: no second welcome.
  const again = await createAdapter(ctx, io).setup()
  await again()
  expect(shown.filter((s) => s.line.startsWith('ModelMancer is watching')).length).toBe(1)
  // Without a way to show it: no question at all.
  const quiet: string[] = []
  const s2 = await createAdapter(ctx, { ...io, notify: undefined, log: (l) => void quiet.push(l) }).setup()
  await s2()
  expect(quiet.some((l) => l.includes('share?'))).toBe(false)
})

test('OpenCode TUI part: waiting notes become toasts once; the sharing question is marked asked when shown', () => {
  const toasts: any[] = []
  const queue = [{ text: 'ModelMancer: new in its tables: GPT-7' }, { text: 'ModelMancer: share?', ask: true as const }]
  let asked = 0
  const io = { take: () => queue.splice(0), asked: () => void asked++ }
  expect(showNotes({ ui: { toast: { show: (o) => void toasts.push(o) } } }, io)).toBe(2)
  expect(toasts[0]).toMatchObject({ title: 'ModelMancer', message: 'new in its tables: GPT-7', variant: 'info' })
  expect(asked).toBe(1)
  expect(showNotes({ ui: { toast: { show: (o) => void toasts.push(o) } } }, io)).toBe(0)
  // No toast API: nothing taken, the command line shows them later.
  let taken = false
  expect(showNotes({}, { take: () => ((taken = true), []), asked: () => {} })).toBe(0)
  expect(taken).toBe(false)
})

test('Gemini CLI: the welcome note and the sharing question on screen at a session\'s first message, marked when shown', () => {
  const state = new Map<string, Conversation>()
  let welcomed = false
  let asked = 0
  const io: HookIO = {
    env: { MODELMANCER_MODE: 'observe' }, now: () => NOW, repo: () => NO_REPO, readOutcomes: () => null,
    readConversation: (id) => (state.has(id) ? JSON.parse(JSON.stringify(state.get(id))) : null),
    writeConversation: (id, c) => void state.set(id, JSON.parse(JSON.stringify(c))),
    writeRecord: () => {}, writeReceipt: () => {}, log: () => {},
    welcomed: () => welcomed, markWelcomed: () => void (welcomed = true),
    shareQuestion: () => ({ text: 'ModelMancer: share?', shown: () => void asked++ }),
  }
  const out: any = handle({ session_id: 'g1', cwd: '/work/app', hook_event_name: 'BeforeAgent', prompt: 'write a data migration for the orders table' }, io)
  const lines = out.systemMessage.split('\n')
  expect(lines[0]).toMatch(/^ModelMancer is watching: .*modelmancer on lets it pick\./)
  expect(lines[1]).toMatch(/^ModelMancer \(watching only\): would use Gemini [\w. ]+ · data migration \(handled as risky work\).*\. modelmancer on applies it\.$/)
  expect(lines[lines.length - 1]).toBe('ModelMancer: share?')
  expect(asked).toBe(1)
  // Notes off: neither shown nor marked.
  const off: any = handle({ session_id: 'g2', cwd: '/work/app', hook_event_name: 'BeforeAgent', prompt: 'add a button' }, { ...io, env: { MODELMANCER_MODE: 'observe', MODELMANCER_NOTES: 'off' } })
  expect(off.systemMessage).toBeUndefined()
  expect(asked).toBe(1)
})

test('proxy: the release version, --version and -v, the command\'s floor names, plain log words', () => {
  expect(PROXY_VERSION).toBe(RELEASE)
  expect(parseProxyArgs(['--version'])).toEqual({ version: true })
  expect(parseProxyArgs(['-v'])).toEqual({ version: true })
  expect(parseProxyArgs(['--floor', 'neon'])).toMatchObject({ options: { floor: 'sonnet' } })
  expect(parseProxyArgs(['--floor', 'gpt-6.3-astra'])).toMatchObject({ options: { floor: 'opus' } })
  expect((parseProxyArgs(['--obsrve']) as any).error).toContain('Did you mean --observe?')
  expect(PROXY_USAGE).toContain('--stretch auto|on|off')
  expect(PROXY_USAGE).toContain('luna, terra, sol, astra, hydrogen, neon, carbon')
  expect(DEFAULT_PROXY.mode).toBe('observe')
  // As the other tools: the start line, then the mode chosen for all of them, else watching.
  expect([startMode({ mode: 'observe' }, null), startMode({ mode: 'observe' }, 'on'), startMode({ mode: 'observe' }, 'off'), startMode({ mode: 'observe', modeSet: true }, 'on'), startMode({ mode: 'on', modeSet: true }, 'observe')]).toEqual(['observe', 'on', 'observe', 'observe', 'on'])
  expect(parseProxyArgs(['--on'])).toMatchObject({ options: { mode: 'on', modeSet: true } })
  const line = logLine({ shape: 'openai-chat', requested: 'gpt-6.2-sol', pick: { model: 'gpt-6.3-astra', effort: 'high', category: 'data migration (handled as risky work)', size: 'large' }, observe: false, newTask: true, status: 200, ms: 12, tokens: { input: 10, output: 2, cacheRead: 0, cacheWrite: 0 } })
  expect(line).toBe('OpenAI chat request for gpt-6.2-sol: using gpt-6.3-astra high (new task: data migration (handled as risky work), large) · status 200 · 12 ms · tokens: 10 in, 2 out')
  expect(logLine({ shape: null, requested: null, pick: null, observe: false, newTask: false, status: 502, ms: 1, tokens: null })).toBe('other request for -: left as asked · status 502 · 1 ms')
})
