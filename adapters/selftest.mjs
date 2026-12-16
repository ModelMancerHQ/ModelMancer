#!/usr/bin/env node
// Checks the adapters as the tools run them, which the plugin test kit cannot: the Gemini CLI hook as
// separate processes (JSON on stdin and stdout, state and receipts on disk), and the OpenCode plugin
// loaded by Node from its entry file with a fake OpenCode context. Everything is written to a
// throwaway folder; nothing is sent anywhere. No downloads, no Gemini CLI or OpenCode needed.
//
//   node adapters/selftest.mjs

import { spawn, spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import assert from 'node:assert/strict'

const here = dirname(fileURLToPath(import.meta.url))
const home = mkdtempSync(join(tmpdir(), 'mm-adapters-'))
// Every command started here inherits no provider key and no second opinion: nothing may reach a provider.
for (const k of ['ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'GEMINI_API_KEY', 'GOOGLE_API_KEY', 'XAI_API_KEY', 'MISTRAL_API_KEY', 'DEEPSEEK_API_KEY', 'DASHSCOPE_API_KEY', 'MODELMANCER_SECOND_OPINION']) delete process.env[k]
process.env.MODELMANCER_HOME = home
// Nothing may reach the network from here: the daily version check is off for every tool this starts.
process.env.MODELMANCER_VERSION_CHECK = 'off'
const PROMPT = 'find the root cause of the race condition in the job queue zebra-marker'

// ---- Gemini CLI: the hook as Gemini CLI runs it (node ${extensionPath}/hook.mjs)
const hook = (payload, env = {}) => {
  const r = spawnSync(process.execPath, [join(here, 'gemini-cli', 'hook.mjs')], { input: JSON.stringify(payload), encoding: 'utf8', env: { ...process.env, MODELMANCER_HOME: home, MODELMANCER_MODE: 'on', ...env } })
  assert.equal(r.status, 0, r.stderr)
  return JSON.parse(r.stdout.trim().split('\n').pop())
}
const base = { session_id: 'sess-1', transcript_path: '/tmp/x.json', cwd: here, timestamp: '2026-12-13T12:00:00Z' }
// On screen (systemMessage): the pick at a new task, without its cost by default.
const shown = hook({ ...base, hook_event_name: 'BeforeAgent', prompt: PROMPT })
assert.deepEqual(Object.keys(shown), ['systemMessage'])
// The first time, the welcome note comes first (once: welcomed.json, owner only).
assert.match(shown.systemMessage, /^ModelMancer picks the model and effort for each task\. .*modelmancer receipt shows why\.\nModelMancer: using Gemini /)
assert.doesNotMatch(shown.systemMessage, /\$/)
assert.equal(statSync(join(home, 'welcomed.json')).mode & 0o777, 0o600)
assert.match(hook({ ...base, session_id: 'sess-0', hook_event_name: 'BeforeAgent', prompt: PROMPT }).systemMessage, /^ModelMancer: using Gemini /)
const out = hook({ ...base, hook_event_name: 'BeforeModel', llm_request: { model: 'auto', messages: [{ role: 'user', content: PROMPT }], config: {} } })
assert.equal(out.hookSpecificOutput.hookEventName, 'BeforeModel')
assert.match(out.hookSpecificOutput.llm_request.model, /^gemini-/)
assert.deepEqual(Object.keys(out.hookSpecificOutput.llm_request), ['model'])
for (let i = 0; i < 8; i++) hook({ ...base, hook_event_name: 'BeforeModel', llm_request: { model: 'auto', messages: [], config: {} } })
hook({ ...base, hook_event_name: 'AfterTool', tool_name: 'run_shell_command', tool_input: { command: 'git commit -m "fix"' }, tool_response: { llmContent: 'ok' } })
hook({ ...base, hook_event_name: 'BeforeAgent', prompt: 'perfect, thanks' })
hook({ ...base, hook_event_name: 'SessionEnd', reason: 'exit' })
assert.deepEqual(hook({ ...base, hook_event_name: 'BeforeModel', llm_request: { model: 'auto' } }, { MODELMANCER_MODE: 'observe' }), {})
// Observe by default: tasks watched against the model Gemini CLI asked for (observe.json, counts only);
// after enough of them, the plugin's note on screen at a new task.
{
  const { writeFileSync } = await import('node:fs')
  const env = { MODELMANCER_MODE: '' }
  const b = { ...base, session_id: 'sess-watch' }
  hook({ ...b, hook_event_name: 'BeforeAgent', prompt: PROMPT }, env)
  for (let i = 0; i < 9; i++) hook({ ...b, hook_event_name: 'BeforeModel', llm_request: { model: 'gemini-4-carbon', messages: [], config: {} } }, env)
  hook({ ...b, hook_event_name: 'BeforeAgent', prompt: 'now write the release notes for version two' }, env)
  assert.equal(JSON.parse(readFileSync(join(home, 'observe.json'), 'utf8'))['gemini-cli'].watched.tasks, 1)
  assert.equal(statSync(join(home, 'observe.json')).mode & 0o777, 0o600)
  writeFileSync(join(home, 'observe.json'), JSON.stringify({ 'gemini-cli': { watched: { tasks: 10, lighter: 2, more: 0 }, nudge: { shown: 0, lastAt: 0, optedOut: false } } }))
  const said = hook({ ...b, hook_event_name: 'BeforeAgent', prompt: PROMPT }, env)
  assert.match(said.systemMessage, /ModelMancer has watched 10 tasks: it would have picked a lighter setting for 2\. modelmancer on lets it pick \(or MODELMANCER_MODE=on\)\./)
  assert.equal(JSON.parse(readFileSync(join(home, 'observe.json'), 'utf8'))['gemini-cli'].nudge.shown, 1)
  // `modelmancer on` (mode.json) applies picks from the next message where MODELMANCER_MODE is not set;
  // a set variable still wins.
  const cli = spawnSync(process.execPath, [join(here, '..', 'cli', 'modelmancer.mjs'), 'on'], { encoding: 'utf8', env: { ...process.env, MODELMANCER_HOME: home, MODELMANCER_MODE: '' } })
  assert.equal(cli.status, 0, cli.stderr)
  assert.match(cli.stdout, /^ModelMancer is on in OpenCode and Gemini CLI from their next session/)
  assert.equal(statSync(join(home, 'mode.json')).mode & 0o777, 0o600)
  const m = { ...base, session_id: 'sess-saved' }
  assert.match(hook({ ...m, hook_event_name: 'BeforeAgent', prompt: PROMPT }, env).systemMessage, /^ModelMancer: using Gemini /)
  assert.match(hook({ ...m, hook_event_name: 'BeforeModel', llm_request: { model: 'auto', messages: [], config: {} } }, env).hookSpecificOutput.llm_request.model, /^gemini-/)
  assert.deepEqual(hook({ ...m, hook_event_name: 'BeforeModel', llm_request: { model: 'auto' } }, { MODELMANCER_MODE: 'observe' }), {})
  rmSync(join(home, 'mode.json'))
}
// Broken input: still {} and exit 0.
// The second opinion turned on without a Gemini key: no call (no network here), the hook answers as before.
{
  const r = hook({ ...base, session_id: 'sess-op', hook_event_name: 'BeforeAgent', prompt: 'the thing with the export page from yesterday needs another look please, our partner mentioned it twice already' }, { MODELMANCER_SECOND_OPINION: 'on', GEMINI_API_KEY: '', GOOGLE_API_KEY: '' })
  assert.equal(typeof r, 'object')
  const conv = JSON.parse(readFileSync(join(home, 'state', 'gemini-cli-sess-op.json'), 'utf8'))
  assert.equal(conv.opinions, undefined)
  assert.ok(conv.task)
}
const bad = spawnSync(process.execPath, [join(here, 'gemini-cli', 'hook.mjs')], { input: '{not json', encoding: 'utf8', env: { ...process.env, MODELMANCER_HOME: home } })
assert.equal(bad.status, 0)
assert.equal(bad.stdout.trim(), '{}')

const receipt = JSON.parse(readFileSync(join(home, 'gemini-cli-receipts.jsonl'), 'utf8').trim().split('\n')[0])
assert.equal(receipt.tool, 'gemini-cli')
assert.equal(receipt.provider, 'google')
assert.equal(receipt.outcome, 'good')
const record = JSON.parse(readFileSync(join(home, 'outcomes.jsonl'), 'utf8').trim().split('\n')[0])
assert.deepEqual([record.tool, record.provider, record.outcome], ['gemini-cli', 'google', 'success'])
const learned = JSON.parse(readFileSync(join(home, 'outcomes.json'), 'utf8'))
assert.ok(Object.keys(learned.cells).some((k) => k.startsWith('google/')))

// ---- Gemini CLI: a risky commit is held once (BeforeTool deny), reading the staged files from a real git
// repository in a throwaway folder (local git only; nothing is fetched or pushed).
{
  const { mkdirSync, writeFileSync } = await import('node:fs')
  const repo = mkdtempSync(join(tmpdir(), 'mm-commit-'))
  const git = (...args) => assert.equal(spawnSync('git', ['-C', repo, ...args], { encoding: 'utf8' }).status, 0, `git ${args[0]}`)
  git('init', '-q')
  mkdirSync(join(repo, 'db', 'migrations'), { recursive: true })
  writeFileSync(join(repo, 'db', 'migrations', '0042_orders.sql'), 'alter table orders add column status text;\n')
  git('add', '.')
  const g = { ...base, session_id: 'sess-commit', cwd: repo }
  hook({ ...g, hook_event_name: 'BeforeAgent', prompt: 'add a status column to the orders table' })
  const shell = (command) => hook({ ...g, hook_event_name: 'BeforeTool', tool_name: 'run_shell_command', tool_input: { command } })
  assert.deepEqual(shell('git status'), {})
  const held = shell('git commit -m "orders status"')
  assert.equal(held.decision, 'deny')
  assert.match(held.reason, /held this commit for one independent review/)
  assert.match(held.reason, /db\/migrations\/0042_orders\.sql/)
  assert.deepEqual(shell('git commit -m "orders status"'), {})
}

// ---- OpenCode: the plugin's entry file loaded by Node, with a fake context
const { default: plugin } = await import(join(here, 'opencode', 'modelmancer.ts'))
assert.equal(plugin.id, 'modelmancer')
const hooks = {}
const ctx = {
  options: { mode: 'on' },
  location: { directory: here },
  session: { hook: async (n, cb) => ((hooks[n] = cb), { dispose: async () => {} }), get: async () => ({}) },
  model: { list: async () => ({ data: ['gpt-6-luna', 'gpt-6.1-terra', 'gpt-6.2-sol', 'gpt-6.3-astra'].map((id) => ({ id, providerID: 'openai', enabled: true, variants: [{ id: 'low' }, { id: 'medium' }, { id: 'high' }, { id: 'xhigh' }] })) }) },
  tool: { hook: async (n, cb) => ((hooks[`tool.${n}`] = cb), { dispose: async () => {} }) },
  event: { subscribe: () => ({ async *[Symbol.asyncIterator]() {} }) },
}
const cleanup = await plugin.setup(ctx)
assert.equal(typeof cleanup, 'function', 'the plugin did not start')
await hooks.prompt({ sessionID: 'oc1', messageID: 'm1', prompt: { text: PROMPT } })
const ev = { sessionID: 'oc1', agent: 'build', kind: 'primary', model: { providerID: 'openai', id: 'gpt-6.2-sol' } }
await hooks['experimental.model.resolve'](ev)
assert.match(ev.model.id, /^gpt-6/)
assert.ok(['low', 'medium', 'high', 'xhigh'].includes(ev.model.variant))
await cleanup()
assert.ok(existsSync(join(home, 'opencode.log')))
// Its notes wait for the screen (opencode-notes.json, owner only): the welcome note, once.
{
  const kept = JSON.parse(readFileSync(join(home, 'opencode-notes.json'), 'utf8')).notes
  assert.equal(kept.filter((n) => /^ModelMancer picks the model and effort/.test(n.text)).length, 1)
  assert.equal(statSync(join(home, 'opencode-notes.json')).mode & 0o777, 0o600)
  assert.ok(JSON.parse(readFileSync(join(home, 'welcomed.json'), 'utf8')).tools.includes('opencode'))
  // Started again: no second welcome.
  const again = await plugin.setup(ctx)
  await again()
  assert.equal(JSON.parse(readFileSync(join(home, 'opencode-notes.json'), 'utf8')).notes.filter((n) => /^ModelMancer picks/.test(n.text)).length, 1)
}

// ---- Community sharing on Node: off until `modelmancer share on`, owner-only shared file, one send a week.
// No add-on from the person's own setup: a real one would reach its server.
// No provider key and no second opinion unless a check sets them: nothing here may reach a provider.
const NO_KEYS = { ANTHROPIC_API_KEY: '', OPENAI_API_KEY: '', GEMINI_API_KEY: '', GOOGLE_API_KEY: '', XAI_API_KEY: '', MISTRAL_API_KEY: '', DEEPSEEK_API_KEY: '', DASHSCOPE_API_KEY: '', MODELMANCER_SECOND_OPINION: '' }
const cli = (args, extra = {}) => spawnSync(process.execPath, [join(here, '..', 'cli', 'modelmancer.mjs'), ...args], { encoding: 'utf8', env: { ...process.env, MODELMANCER_HOME: home, MODELMANCER_ADDON: '', ...NO_KEYS, ...extra } })
const share = await import(join(here, 'share.ts'))
const store = await import(join(here, 'store.ts'))
const sent = []
const fakeFetch = async (url, init) => (sent.push({ url, body: JSON.parse(init.body) }), { ok: true })
assert.equal(await share.maybeShare(store.shareIO(home), fakeFetch, Date.now()), 'off')
const status = cli(['share'])
assert.equal(status.status, 0, status.stderr)
assert.match(status.stdout, /Share anonymous weekly counts\?/)
assert.match(status.stdout, /"format": 3/)
assert.equal(cli(['share', 'on']).status, 0)
assert.equal(statSync(join(home, 'community.json')).mode & 0o777, 0o600)
const sharedFile = JSON.parse(readFileSync(join(home, 'community.json'), 'utf8'))
assert.match(sharedFile.install, /^[0-9a-f-]{36}$/)
const result = await share.maybeShare(store.shareIO(home), fakeFetch, Date.now())
assert.ok(result === 'sent' || result === 'empty', result)
assert.equal(await share.maybeShare(store.shareIO(home), fakeFetch, Date.now()), 'tried')
assert.ok(sent.length <= 1)
for (const s of sent) assert.equal(s.body.install, sharedFile.install)
assert.equal(cli(['share', 'off']).status, 0)

// ---- OpenCode's notes nobody saw: once under modelmancer week (or receipt), then not again; the TUI part shows them as toasts.
{
  const first = cli(['week'])
  assert.equal(first.status, 0, first.stderr)
  assert.match(first.stdout, /From OpenCode \(\d+ notes? not shown there yet\):\n  ModelMancer picks the model and effort/)
  assert.doesNotMatch(cli(['receipt']).stdout, /From OpenCode/)
  const tui = await import(join(here, 'opencode', 'notes.ts'))
  const entry = (await import(join(here, 'opencode', 'tui.ts'))).default
  assert.equal(entry.id, 'modelmancer-notes')
  // The entry starts and stops on a context without a toast API.
  const stopTui = await entry.setup({})
  assert.equal(typeof stopTui, 'function')
  await stopTui()
  store.addNote('opencode', 'ModelMancer: a note for the screen', Date.now(), false, home)
  const toasts = []
  assert.equal(tui.showNotes({ ui: { toast: { show: (o) => toasts.push(o) } } }, { take: () => store.takeNotes('opencode', 3, home), asked: () => {} }), 1)
  assert.deepEqual(toasts.map((t) => [t.title, t.message]), [['ModelMancer', 'a note for the screen']])
  assert.doesNotMatch(cli(['week']).stdout, /From OpenCode/)
}

// ---- Privacy: no prompt text anywhere on disk; owner-only files.
const files = []
const walk = (d) => readdirSync(d, { withFileTypes: true }).forEach((e) => (e.isDirectory() ? walk(join(d, e.name)) : files.push(join(d, e.name))))
walk(home)
for (const f of files) assert.ok(!readFileSync(f, 'utf8').includes('zebra-marker'), `prompt text in ${f}`)
// ---- The version check stayed off (MODELMANCER_VERSION_CHECK=off): no memory file, nothing sent.
assert.equal(existsSync(join(home, 'version-check.json')), false, 'the version check ran in a self-test')
{
  const r = cli(['version'])
  assert.equal(r.status, 0, r.stderr)
  assert.match(r.stdout, /Daily version check for the command-line tools \(OpenCode, Gemini CLI, the proxy, modelmancer route\): off \(MODELMANCER_VERSION_CHECK is off\)/)
  // modelmancer route with the check and sharing off starts nothing and counts no pick (no file at all);
  // the background script itself loads, and both of its jobs stay off.
  assert.equal(cli(['route', '--no-repo', '--tool', 'agy', '--format', 'args', 'add a retry to the http client']).status, 0)
  assert.equal(existsSync(join(home, 'route-picks.json')), false, 'modelmancer route counted a pick with sharing off')
  const bg = spawnSync(process.execPath, [join(here, '..', 'cli', 'background.mjs')], { encoding: 'utf8', env: { ...process.env, MODELMANCER_HOME: home, MODELMANCER_VERSION_CHECK: 'off' }, timeout: 30_000 })
  assert.equal(bg.status, 0, bg.stderr)
  assert.equal(bg.stdout.trim(), 'version: off\nshare: off')
  assert.equal(existsSync(join(here, '..', 'cli', 'versioncheck.mjs')), false, 'the old background script name is back')
  assert.equal(existsSync(join(home, 'version-check.json')), false, 'modelmancer route ran the version check in a self-test')
  assert.equal(cli(['--version']).stdout.trim(), JSON.parse(readFileSync(join(here, '..', '.claude-plugin', 'plugin.json'), 'utf8')).version)
}

// ---- modelmancer verdict: the first look only takes note (models.json, model ids only); a model new since
// then gets the plugin's verdict from the results recorded here, as /mancer verdict gives it.
{
  const { writeFileSync } = await import('node:fs')
  const first = cli(['verdict'])
  assert.equal(first.status, 0, first.stderr)
  assert.match(first.stdout, /^No new models since ModelMancer last checked/)
  const seen = JSON.parse(readFileSync(join(home, 'models.json'), 'utf8'))
  assert.ok(seen.seen.includes('openai/gpt-6.3-astra'))
  assert.equal(statSync(join(home, 'models.json')).mode & 0o777, 0o600)
  writeFileSync(join(home, 'models.json'), JSON.stringify({ seen: seen.seen.filter((k) => k !== 'openai/gpt-6.3-astra'), fresh: [] }))
  assert.match(cli(['verdict']).stdout, /^GPT-6\.3 Astra \(/)
  assert.match(cli(['verdict', 'gpt-6.1-terra']).stdout, /^GPT-6\.1 Terra \(/)
  assert.equal(cli(['verdict', 'a', 'b']).status, 2)
  // An add-on's verdict follows ModelMancer's own, asked with the model and the one named after vs.
  const addon = join(home, 'verdict-addon.mjs')
  writeFileSync(addon, "export default (api) => { api.setVerdict({ verdict: async (q) => `ADDON says ${q.model} vs ${q.vs}\\u0007` }) }\n")
  const withAddon = cli(['verdict', 'gpt-6.1-terra', 'vs', 'gpt-6'], { MODELMANCER_ADDON: addon })
  assert.equal(withAddon.status, 0, withAddon.stderr)
  assert.match(withAddon.stdout, /^GPT-6\.1 Terra \([\s\S]*\n\nADDON says gpt-6\.1-terra vs gpt-6\n$/)
  // An add-on that throws, or hands no verdict: ModelMancer's own alone.
  writeFileSync(addon, "export default () => { throw new Error('no') }\n")
  const failing = cli(['verdict', 'gpt-6.1-terra'], { MODELMANCER_ADDON: addon })
  assert.equal(failing.status, 0, failing.stderr)
  assert.doesNotMatch(failing.stdout, /ADDON/)
}

// ---- modelmancer week and receipt: the receipts the Gemini CLI hook wrote above, read back as /mancer
// week and /mancer receipt show them (costs estimated from the text: its hooks see no token counts); never any prompt text.
{
  const rc = cli(['receipt', '--tool', 'gemini-cli'])
  assert.equal(rc.status, 0, rc.stderr)
  assert.match(rc.stdout, /^Gemini CLI \(costs estimated from the text, about four characters a token\) · Task \d+ · /)
  assert.match(rc.stdout, /at API prices/)
  const wk = cli(['week'])
  assert.equal(wk.status, 0, wk.stderr)
  assert.match(wk.stdout, /ModelMancer · Gemini CLI on this machine \(costs estimated from the text, about four characters a token\) · week since/)
  assert.doesNotMatch(wk.stdout + rc.stdout, /zebra-marker/)
  assert.equal(cli(['week', '--tool', 'claude']).status, 2)
  // The week the Gemini CLI hook gave its weekly note (kept even when last week had nothing to say).
  assert.equal(statSync(join(home, 'weeks.json')).mode & 0o777, 0o600)
}

// ---- modelmancer route: the plugin's risk reminders in its text, and an add-on's team rules (a module in
// a throwaway folder, named by MODELMANCER_ADDON, as Pro's is) given to the planner.
{
  const { writeFileSync } = await import('node:fs')
  const r = cli(['route', '--no-repo', 'write a database migration that adds a status column to the orders table'])
  assert.equal(r.status, 0, r.stderr)
  assert.match(r.stdout, /\n  reminder: for this migration: /)
  const dir = mkdtempSync(join(tmpdir(), 'mm-addon-'))
  const addon = join(dir, 'addon.mjs')
  writeFileSync(addon, "export default async function (api) { if (api.tool !== 'route') throw new Error(api.tool); api.setTeamRules({ rules: { version: 1, rules: [], effortFloor: { coding: 'max' } } }) }\n")
  const run = (env) => spawnSync(process.execPath, [join(here, '..', 'cli', 'modelmancer.mjs'), 'route', '--no-repo', '--format', 'json', 'add a dark mode toggle to the settings page'], { encoding: 'utf8', env: { ...process.env, MODELMANCER_HOME: home, MODELMANCER_VERSION_CHECK: 'off', ...env } })
  const plain = run({})
  const ruled = run({ MODELMANCER_ADDON: addon })
  assert.equal(ruled.status, 0, ruled.stderr)
  assert.equal(JSON.parse(ruled.stdout).effort, 'max')
  assert.notEqual(JSON.parse(plain.stdout).effort, 'max')
  // A broken add-on leaves the pick as it is.
  assert.equal(JSON.parse(run({ MODELMANCER_ADDON: join(dir, 'missing.mjs') }).stdout).effort, JSON.parse(plain.stdout).effort)
}

// ---- An add-on's learning (as Pro gives Claude Code its own): fresher community defaults move the pick
// of `modelmancer route`; the Gemini CLI hook takes peers, advice and defaults, checked, in its own run.
{
  const { writeFileSync, readFileSync: rf } = await import('node:fs')
  const dir = mkdtempSync(join(tmpdir(), 'mm-addon-learning-'))
  const addon = join(dir, 'addon.mjs')
  const out = join(dir, 'accepted.json')
  const defaults = { schema: 1, generated: '2026-12-01', installs: 200, cats: { coding: { shift: 1, tasks: 500, installs: 60 } } }
  const advice = { version: 1, starts: {}, helpers: {}, escalation: {}, split: {}, predict: {}, risky: {}, cats: {}, explain: [] }
  const peer = { version: 1, starts: {}, vocab: {}, vocabUpdates: 0 }
  writeFileSync(addon, `import { writeFileSync } from 'node:fs'
export default async function (api) {
  const r = { tool: api.tool, peers: api.setPeers({ learned: [${JSON.stringify(peer)}, { bad: 1 }] }), advice: api.setAdvice({ advice: ${JSON.stringify(advice)} }), badAdvice: api.setAdvice({ advice: { version: 7 } }), defaults: api.setDefaults({ defaults: ${JSON.stringify(defaults)} }) }
  writeFileSync(${JSON.stringify(out)}, JSON.stringify(r))
}
`)
  const run = (env) => spawnSync(process.execPath, [join(here, '..', 'cli', 'modelmancer.mjs'), 'route', '--no-repo', '--format', 'json', 'add a dark mode toggle to the settings page'], { encoding: 'utf8', env: { ...process.env, MODELMANCER_HOME: home, MODELMANCER_VERSION_CHECK: 'off', ...env } })
  const plain = JSON.parse(run({}).stdout)
  const taught = run({ MODELMANCER_ADDON: addon })
  assert.equal(taught.status, 0, taught.stderr)
  const t = JSON.parse(taught.stdout)
  assert.notEqual(`${t.tier} ${t.effort}`, `${plain.tier} ${plain.effort}`)
  const accepted = JSON.parse(rf(out, 'utf8'))
  assert.equal(accepted.tool, 'route')
  assert.equal(accepted.peers.accepted, 1)
  assert.equal(accepted.defaults.accepted, true)
  assert.equal(accepted.advice.accepted, true)
  assert.equal(accepted.badAdvice.accepted, false)
  hook({ ...base, session_id: 'sess-addon', hook_event_name: 'BeforeAgent', prompt: PROMPT }, { MODELMANCER_ADDON: addon })
  const g = JSON.parse(rf(out, 'utf8'))
  assert.equal(g.tool, 'gemini-cli')
  assert.equal(g.defaults.accepted, true)
}

// ---- modelmancer route with sharing on counts its picks: labels and counts only, owner-only file. The
// week is marked as already sent by the plugin, so no share is due and nothing can be sent from here.
{
  const { isoWeek } = await import(join(here, '..', 'core', 'community.ts'))
  const { writeFileSync } = await import('node:fs')
  const on = mkdtempSync(join(tmpdir(), 'mm-picks-'))
  writeFileSync(join(on, 'community.json'), JSON.stringify({ v: 1, install: '00000000-0000-4000-8000-000000000001', cli: { consent: 'yes', version: 2 }, sent: { [isoWeek(Date.now())]: 'claude-code' }, cliTried: isoWeek(Date.now()) }), { mode: 0o600 })
  const run = (tool) => spawnSync(process.execPath, [join(here, '..', 'cli', 'modelmancer.mjs'), 'route', '--no-repo', '--tool', tool, '--format', 'args', `fix the flaky login test in zebra-repo ${tool}`], { encoding: 'utf8', env: { ...process.env, MODELMANCER_HOME: on } })
  for (const tool of ['agy', 'kiro', 'kiro']) assert.equal(run(tool).status, 0)
  const file = join(on, 'route-picks.json')
  assert.equal(statSync(file).mode & 0o777, 0o600)
  const text = readFileSync(file, 'utf8')
  assert.ok(!text.includes('zebra') && !text.includes('login'), 'task text in the picks file')
  const day = JSON.parse(text).days[new Date().toISOString().slice(0, 10)]
  assert.deepEqual(Object.keys(day).sort(), ['agy', 'kiro'])
  assert.equal(Object.values(day.kiro).flatMap((c) => Object.values(c)).reduce((a, b) => a + b, 0), 2)
  assert.equal(existsSync(join(on, 'version-check.json')), false)
}

// ---- Learned Claude starts (learned.json): owner-only, read fresh, a null update writes nothing; the
// route command reads them for Claude picks only.
{
  const { emptyLearned, recordOutcome } = await import(join(here, '..', 'core', 'learn.ts'))
  const dir = mkdtempSync(join(tmpdir(), 'mm-learned-'))
  assert.equal(store.readLearned(dir), null)
  store.updateLearned(() => null, dir)
  assert.equal(existsSync(join(dir, 'learned.json')), false)
  // Without a repository the command names the working folder: run it from a folder of known name.
  const cwd = join(dir, 'zebra-app')
  ;(await import('node:fs')).mkdirSync(cwd)
  const route = (args) => spawnSync(process.execPath, [join(here, '..', 'cli', 'modelmancer.mjs'), 'route', '--no-repo', '--format', 'json', ...args, 'add a dark mode toggle to the settings page'], { cwd, encoding: 'utf8', env: { ...process.env, MODELMANCER_HOME: dir } })
  const before = JSON.parse(route([]).stdout)
  const openaiBefore = JSON.parse(route(['--provider', 'openai']).stdout)
  for (let i = 0; i < 12; i++) store.updateLearned((l) => recordOutcome(l, 'zebra-app', 'coding', 0, 'bad', 0, false, Date.now() + i), dir)
  assert.equal(statSync(join(dir, 'learned.json')).mode & 0o777, 0o600)
  assert.equal(store.readLearned(dir).starts['zebra-app|coding'].shift, 1)
  const after = JSON.parse(route([]).stdout)
  assert.notEqual(`${after.tier} ${after.effort}`, `${before.tier} ${before.effort}`, 'route ignored the learned start')
  assert.deepEqual(JSON.parse(route(['--provider', 'openai']).stdout).model, openaiBefore.model)
  assert.deepEqual(Object.keys(emptyLearned()).sort(), Object.keys(store.readLearned(dir)).sort())
}

// ---- Cost range calibration (ranges.json): one table per tool and provider, owner-only, checked on
// read; a null update writes nothing; a key that is not a tool and provider is refused.
{
  const { learnRange } = await import(join(here, '..', 'core', 'estimate.ts'))
  const { writeFileSync } = await import('node:fs')
  const dir = mkdtempSync(join(tmpdir(), 'mm-ranges-'))
  assert.equal(store.readRanges('opencode|openai', dir), null)
  store.updateRanges('opencode|openai', () => null, dir)
  assert.equal(existsSync(join(dir, 'ranges.json')), false)
  store.updateRanges('opencode|openai', (r) => learnRange(r, 'usd', 'coding', 'small', [1, 2], 5), dir)
  store.updateRanges('proxy|google', (r) => learnRange(r, 'usd', 'coding', 'small', [1, 2], 0.5), dir)
  assert.equal(statSync(join(dir, 'ranges.json')).mode & 0o777, 0o600)
  assert.equal(store.readRanges('opencode|openai', dir)['usd|coding|small'].n, 1)
  assert.ok(store.readRanges('opencode|openai', dir)['usd|coding|small'].high > 1)
  assert.ok(store.readRanges('proxy|google', dir)['usd|coding|small'].typ < 1)
  store.updateRanges('../x', (r) => learnRange(r, 'usd', 'coding', 'small', [1, 2], 5), dir)
  assert.deepEqual(Object.keys(JSON.parse(readFileSync(join(dir, 'ranges.json'), 'utf8'))).sort(), ['opencode|openai', 'proxy|google'])
  writeFileSync(join(dir, 'ranges.json'), JSON.stringify({ 'opencode|openai': { 'usd|coding|small': { typ: 99, high: 1, n: 3 } } }))
  assert.equal(store.readRanges('opencode|openai', dir), null)
}

// ---- Lessons for an outside learner (lessons.jsonl): owner-only, the last LESSONS_KEPT kept, read back
// after a time; lines that are not lessons skipped.
{
  const { writeFileSync } = await import('node:fs')
  const dir = mkdtempSync(join(tmpdir(), 'mm-lessons-'))
  const one = (endedAt) => ({ id: endedAt, repo: 'app', endedAt, category: 'coding', size: 'small', startShift: 0, outcome: 'good', usd: 0.1, helperUsd: 0, requests: 9, quotaUsed: null, risky: false, confidence: 1, corrected: false, wrongCategory: null, escalations: 0, escalationsBy: [], helpers: [], helpersUsed: 0, folders: [], predicted: { usd: null, requests: null, percent: null }, features: ['12'], generation: 'g', tool: 'opencode' })
  for (let i = 1; i <= store.LESSONS_KEPT + 3; i++) store.writeLesson(one(i), dir)
  const all = store.readLessons(0, dir)
  assert.equal(all.length, store.LESSONS_KEPT)
  assert.equal(all[0].endedAt, 4)
  assert.deepEqual(store.readLessons(store.LESSONS_KEPT, dir).map((l) => l.endedAt), [store.LESSONS_KEPT + 1, store.LESSONS_KEPT + 2, store.LESSONS_KEPT + 3])
  assert.equal(statSync(join(dir, 'lessons.jsonl')).mode & 0o777, 0o600)
  writeFileSync(join(dir, 'lessons.jsonl'), `not json\n${JSON.stringify({ x: 1 })}\n${JSON.stringify(one(9e12))}\n`)
  assert.deepEqual(store.readLessons(0, dir).map((l) => l.endedAt), [9e12])
  assert.deepEqual(store.readLessons(0, join(dir, 'none')), [])
}

// ---- Tasks finished lately (recent.json) and the fresh-session advice's memory (nudges.json): owner-only,
// 3 days and 50 per repository kept, a reworked task dropped; times and counts only.
{
  const { writeFileSync } = await import('node:fs')
  const dir = mkdtempSync(join(tmpdir(), 'mm-recent-'))
  const now = Date.parse('2026-12-14T12:00:00Z')
  const ref = (id, endedAt, repo = 'app') => ({ id, category: 'coding', shift: 0, size: 'small', files: ['src/a.ts'], endedAt, risky: false, repo, tool: 'opencode', provider: 'anthropic', model: 'claude-sonnet-5-5', effort: 'medium' })
  for (let i = 1; i <= store.RECENT_PER_REPO + 5; i++) store.addRecent(ref(i, now - i * 60_000), now, dir)
  store.addRecent(ref(900, now - 4 * 86400_000), now, dir)
  store.addRecent(ref(901, now - 60_000, 'shop'), now, dir)
  const app = store.readRecent('app', now, dir)
  assert.equal(app.length, store.RECENT_PER_REPO)
  assert.equal(app.at(-1).id, 1)
  assert.ok(!app.some((r) => r.id === 900))
  assert.equal(store.readRecent('shop', now, dir).length, 1)
  store.dropRecent(app.at(-1), now, dir)
  assert.ok(!store.readRecent('app', now, dir).some((r) => r.id === 1))
  assert.equal(statSync(join(dir, 'recent.json')).mode & 0o777, 0o600)
  writeFileSync(join(dir, 'recent.json'), JSON.stringify({ v: 1, refs: [{ id: 'x' }, ref(5, now - 1000)] }))
  assert.deepEqual(store.readRecent('app', now, dir).map((r) => r.id), [5])
  assert.equal(store.readFreshNudge('opencode', dir), null)
  store.writeFreshNudge('opencode', { lastAt: now, ignored: 2, snoozeUntil: 0, pending: true }, dir)
  store.writeFreshNudge('proxy', { lastAt: 1, ignored: 0, snoozeUntil: now, pending: false }, dir)
  assert.deepEqual(store.readFreshNudge('opencode', dir), { lastAt: now, ignored: 2, snoozeUntil: 0, pending: false })
  assert.deepEqual(store.readFreshNudge('proxy', dir), { lastAt: 1, ignored: 0, snoozeUntil: now, pending: false })
  assert.equal(statSync(join(dir, 'nudges.json')).mode & 0o777, 0o600)
}

// ---- modelmancer route: its receipt (route-receipts.jsonl, owner-only, never the task's words), the
// receipt command, and the models new in the tables at a pick (in the answer; on standard error for args).
{
  const { writeFileSync } = await import('node:fs')
  const dir = mkdtempSync(join(tmpdir(), 'mm-route-'))
  const run = (args) => spawnSync(process.execPath, [join(here, '..', 'cli', 'modelmancer.mjs'), ...args], { encoding: 'utf8', env: { ...process.env, MODELMANCER_HOME: dir, MODELMANCER_VERSION_CHECK: 'off' } })
  const verdict = await import(join(here, '..', 'core', 'verdict.ts'))
  const all = verdict.tableModels()
  writeFileSync(join(dir, 'models.json'), JSON.stringify({ seen: all.slice(1), fresh: [] }))
  const first = run(['route', '--no-repo', 'add retries with backoff to the zebra worker'])
  assert.equal(first.status, 0, first.stderr)
  assert.match(first.stdout, /new models it now knows/)
  const again = run(['route', '--no-repo', '--format', 'json', 'add retries with backoff to the zebra worker'])
  assert.equal(again.status, 0, again.stderr)
  assert.equal(JSON.parse(again.stdout).note, undefined)
  const lines = readFileSync(join(dir, 'route-receipts.jsonl'), 'utf8').trim().split('\n')
  assert.equal(lines.length, 2)
  assert.ok(!lines.join('').includes('zebra') && !lines.join('').includes('retries'))
  assert.equal(statSync(join(dir, 'route-receipts.jsonl')).mode & 0o777, 0o600)
  const shown = run(['receipt', '--tool', 'route'])
  assert.equal(shown.status, 0, shown.stderr)
  assert.match(shown.stdout, /^Picks from modelmancer route\. Not measured: the work ran in Claude Code/)
  assert.match(shown.stdout, /\n\d{4}-\d\d-\d\d \d\d:\d\d · for Claude Code: /)
  // A shell reads --format args: the note goes to standard error.
  writeFileSync(join(dir, 'models.json'), JSON.stringify({ seen: all.slice(1), fresh: [] }))
  const args = run(['route', '--no-repo', '--format', 'args', 'add retries with backoff to the zebra worker'])
  assert.equal(args.status, 0, args.stderr)
  assert.doesNotMatch(args.stdout, /new models it now knows/)
  assert.match(args.stderr, /new models it now knows/)
}

// ---- modelmancer export, fit and forget: the tools' learning as JSON, their estimate accuracy, and forgetting it.
{
  const dir = mkdtempSync(join(tmpdir(), 'mm-forget-'))
  const run = (args, extra = {}) => cli(args, { MODELMANCER_HOME: dir, MODELMANCER_VERSION_CHECK: 'off', ...extra })
  writeFileSync(join(dir, 'learned.json'), JSON.stringify({ v: 1 }))
  writeFileSync(join(dir, 'recent.json'), JSON.stringify({ v: 1, refs: [] }))
  writeFileSync(join(dir, 'proxy-receipts.jsonl'), '')
  const ex = run(['export'])
  assert.equal(ex.status, 0, ex.stderr)
  assert.doesNotThrow(() => JSON.parse(ex.stdout))
  const fit = run(['fit'])
  assert.equal(fit.status, 0, fit.stderr)
  assert.match(fit.stdout, /^Estimate accuracy \(.*\):\n  OpenCode: \(needs 5 finished tasks\)\n/)
  assert.equal(fit.stdout.match(/Estimate accuracy/g).length, 1)
  const f = run(['forget'])
  assert.equal(f.status, 0, f.stderr)
  assert.match(f.stdout, /removed learned\.json, recent\.json/)
  assert.ok(!existsSync(join(dir, 'learned.json')) && !existsSync(join(dir, 'recent.json')))
  // Receipts stay.
  assert.ok(existsSync(join(dir, 'proxy-receipts.jsonl')))
  assert.match(run(['forget']).stdout, /^Nothing to forget: /)
}

// ---- modelmancer route --second-opinion: asked only with a key; without one it says so and picks as before.
{
  const unsure = 'the thing with the export page from yesterday needs another look please, our partner mentioned it twice already'
  const r = cli(['route', '--no-repo', '--format', 'json', '--second-opinion', unsure], { MODELMANCER_VERSION_CHECK: 'off' })
  assert.equal(r.status, 0, r.stderr)
  assert.equal(JSON.parse(r.stdout).secondOpinion, 'not asked: ANTHROPIC_API_KEY is not set')
  // A task whose words are clear is read too; too few words, or a model the person named, are not.
  const sure = cli(['route', '--no-repo', '--format', 'json', '--second-opinion', 'add a dark mode toggle to the settings page'], { MODELMANCER_VERSION_CHECK: 'off' })
  assert.equal(JSON.parse(sure.stdout).secondOpinion, 'not asked: ANTHROPIC_API_KEY is not set')
  const named = cli(['route', '--no-repo', '--format', 'json', '--second-opinion', 'm:opus add a dark mode toggle to the settings page'], { MODELMANCER_VERSION_CHECK: 'off' })
  assert.equal(JSON.parse(named.stdout).secondOpinion, 'not needed (too few words, only pasted text, or you named the model)')
  // Not asked for: nothing said.
  const quiet = cli(['route', '--no-repo', '--format', 'json', 'add a dark mode toggle to the settings page'], { MODELMANCER_VERSION_CHECK: 'off' })
  assert.equal(JSON.parse(quiet.stdout).secondOpinion, undefined)
  // The environment variable turns it on too.
  const env = cli(['route', '--no-repo', '--format', 'json', unsure], { MODELMANCER_VERSION_CHECK: 'off', MODELMANCER_SECOND_OPINION: 'on' })
  assert.match(JSON.parse(env.stdout).secondOpinion, /^not asked/)
}

// ---- One version everywhere: the command, its shared counts and its version check name the plugin's release.
{
  const root = join(here, '..')
  const manifest = JSON.parse(readFileSync(join(root, '.claude-plugin', 'plugin.json'), 'utf8')).version
  const release = /export const RELEASE = '([^']+)'/.exec(readFileSync(join(root, 'core', 'release.ts'), 'utf8'))?.[1]
  assert.equal(release, manifest, 'core/release.ts RELEASE must match .claude-plugin/plugin.json')
  // The proxy names the same release, with --version and -v.
  for (const flag of ['--version', '-v']) {
    const v = spawnSync(process.execPath, [join(root, 'proxy', 'modelmancer-proxy.mjs'), flag], { encoding: 'utf8' })
    assert.equal(v.status, 0, v.stderr)
    assert.equal(v.stdout.trim(), manifest)
  }
  assert.equal(cli(['-v']).stdout.trim(), manifest)
}

// ---- Shared files: parallel commands lose nothing, and a damaged file is kept beside the new one
{
  const dir = mkdtempSync(join(tmpdir(), 'mm-shared-'))
  const env = { ...process.env, MODELMANCER_HOME: dir }
  const cli = join(here, '..', 'cli', 'modelmancer.mjs')
  const record = () => new Promise((ok) => spawn(process.execPath, [cli, 'record', '--provider', 'openai', '--model', 'gpt-6.2-sol', '--effort', 'high', '--category', 'coding', 'success'], { env, stdio: 'ignore' }).on('close', ok))
  assert.deepEqual(await Promise.all(Array.from({ length: 12 }, record)), Array(12).fill(0))
  const held = () => JSON.parse(readFileSync(join(dir, 'outcomes.json'), 'utf8')).cells['openai/gpt-6.2-sol/high'].coding.success
  // Older outcomes count a little less (0.97 each): twelve of them, none lost.
  assert.ok(Math.abs(held() - (1 - 0.97 ** 12) / 0.03) < 0.001)
  writeFileSync(join(dir, 'outcomes.json'), '{"version":1,"cells":{')
  await record()
  assert.equal(held(), 1)
  assert.equal(readFileSync(join(dir, 'outcomes.json.bad'), 'utf8'), '{"version":1,"cells":{')
  // Damaged again: the first copy stays. And a lock whose process is gone holds nobody up, nor lets anybody write over another.
  writeFileSync(join(dir, 'outcomes.json'), '{"second')
  const ended = spawnSync(process.execPath, ['-e', '']).pid
  writeFileSync(join(dir, 'outcomes.lock'), String(ended))
  await Promise.all(Array.from({ length: 8 }, record))
  assert.ok(Math.abs(held() - (1 - 0.97 ** 8) / 0.03) < 0.001)
  assert.equal(readFileSync(join(dir, 'outcomes.json.bad'), 'utf8'), '{"version":1,"cells":{')
  assert.equal(readFileSync(join(dir, 'outcomes.json.bad.2'), 'utf8'), '{"second')
  // A last line cut short by a crash costs that line only.
  writeFileSync(join(dir, 'opencode-receipts.jsonl'), '{"id":1}\n{"id":2,"cut')
  store.writeReceipt({ tool: 'opencode', id: 3 }, dir)
  store.writeReceipt({ tool: 'opencode', id: 4 }, dir)
  assert.deepEqual(readFileSync(join(dir, 'opencode-receipts.jsonl'), 'utf8').split('\n').map((l) => l.slice(0, 7)), ['{"id":1', '{"id":2', '{"tool"', '{"tool"', ''])
  assert.ok(!readdirSync(dir).some((f) => /\.(lock|tmp)$/.test(f)))
  // A lock held by a process that is still there: after a second the write goes ahead anyway, and that
  // is said once per process, in the tool's own log.
  const said = []
  store.storeNotes((line) => said.push(line))
  writeFileSync(join(dir, 'held.lock'), String(process.pid))
  assert.equal(store.locked(dir, 'held', () => 7), 7)
  assert.equal(store.locked(dir, 'held', () => 8), 8)
  assert.equal(said.length, 1)
  assert.match(said[0], /^ModelMancer: wrote held without its lock \(another process held it for a second\)/)
  rmSync(join(dir, 'held.lock'))
  // The reader closes first (| head): no error text.
  const piped = spawnSync('/bin/sh', ['-c', `"${process.execPath}" "${cli}" help | head -1`], { encoding: 'utf8', env })
  assert.equal(piped.stderr, '')
  rmSync(dir, { recursive: true, force: true })
}

// ---- Gemini CLI: an extension copied without its engine says so, once a session
{
  const dir = mkdtempSync(join(tmpdir(), 'mm-copied-'))
  copyFileSync(join(here, 'gemini-cli', 'hook.mjs'), join(dir, 'hook.mjs'))
  const run = (event, id = 'c') => {
    const r = spawnSync(process.execPath, [join(dir, 'hook.mjs')], { input: JSON.stringify({ session_id: id, hook_event_name: event }), encoding: 'utf8', env: { ...process.env, MODELMANCER_HOME: dir } })
    assert.equal(r.status, 0)
    return JSON.parse(r.stdout)
  }
  assert.deepEqual(run('BeforeModel'), {})
  assert.match(run('BeforeAgent').systemMessage, /^ModelMancer is not working here: its engine is not in .*gemini extensions link/)
  assert.deepEqual(run('BeforeAgent'), {})
  // Two sessions at once: each hears it once.
  assert.ok(run('BeforeAgent', 'd').systemMessage)
  assert.deepEqual([run('BeforeAgent'), run('BeforeAgent', 'd'), run('BeforeAgent')], [{}, {}, {}])
  rmSync(dir, { recursive: true, force: true })
}

process.stdout.write(`modelmancer adapters self-test: ok (${files.length} files checked)\n`)
