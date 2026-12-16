// The Claude Code plugin and the command line share one install id and one sender per week
// (~/.modelmancer/community.json, core/install.ts). Every ordering, through the adapter; the files
// are in memory and the test's own hooks stand for the engine.

import { expect, test } from 'claude-code/testing'
import { COMMUNITY_URL, CONSENT_VERSION, isoWeek } from '../core/community'
import { parseShared } from '../core/install'
import { maybeShare, shareCommand, type ShareIO } from '../adapters/share'
import { emptyOutcomes, recordProviderOutcome } from '../core/providers'

const NOW = Date.now()
const WEEK = isoWeek(NOW)
const DIR = '/home/me/.modelmancer'
const PLUGIN_ID = '11111111-2222-4333-8444-555555555555'
const CLI_ID = '99999999-2222-4333-8444-555555555555'
const USAGE = { input: 1000, output: 500, cacheRead: 20_000, cacheWrite: 0, usd: 0.3, requests: 40 }
const receipt = (i: number) => ({ id: i, repo: 'repo', category: 'coding', reasons: [], chosen: 'opus high', rival: null, usage: USAGE, escalations: 0, outcome: 'good', quotaUsed: null, startedAt: NOW - 600_000, endedAt: NOW - 60_000, baselineUsd: 0.3, baseline: 'opus high', size: 'medium', files: 2, planSteps: null, predictedUsd: null, short: false, model: 'claude-opus-5-5', shift: 0 })
const sharingCommunity = { consent: 'yes', install: PLUGIN_ID, lastUpload: 0, asked: true, version: CONSENT_VERSION, askedVersion: CONSENT_VERSION }
const notSharing = { consent: 'no', install: PLUGIN_ID, lastUpload: 0, asked: true, version: 1, askedVersion: CONSENT_VERSION }

function world(on: any, opts: { files?: Record<string, string>; community: unknown; ok?: boolean; sending?: (files: Record<string, string>) => void }) {
  const files: Record<string, string> = { ...opts.files }
  const w = { files, fetches: [] as any[], writes: [] as string[], stored: { receipts: [receipt(1), receipt(2)], community: opts.community } as any }
  on('session.start', (_: any, e: any) => ({ cwd: e.cwd }))
  on('session.end', () => ({ sessionId: 's1' }))
  on('env.get', (_: any, e: any) => ({ value: e.name === 'MODELMANCER_HOME' ? DIR : undefined }))
  on('fs.read', (_: any, e: any) => {
    if (e.path in files) return { value: files[e.path] }
    throw new Error('ENOENT')
  })
  on('fs.write', (_: any, e: any) => {
    w.writes.push(e.path)
    files[e.path] = e.text
    return { value: undefined }
  })
  on('process.run', (): any => ({ value: { exitCode: 1, stdout: '', stderr: '' } }))
  on('http.fetch', (_: any, e: any) => {
    if (String(e.url) === COMMUNITY_URL) w.fetches.push(JSON.parse(e.init?.body ?? 'null')), opts.sending?.(files)
    return { value: { status: opts.ok === false ? 500 : 204, ok: opts.ok !== false, headers: {}, text: '' } }
  })
  on('store.get', (_: any, e: any) => (e.isVersioned ? { value: e.key === 'persisted' ? w.stored : undefined, version: 1 } : { value: e.key === 'persisted' ? w.stored : undefined }))
  on('store.set', (_: any, e: any): any => {
    if (e.key === 'persisted') w.stored = JSON.parse(JSON.stringify(e.value))
    return { value: e.ifVersion === undefined ? undefined : { isSet: true, version: 1 } }
  })
  return w
}

const shared = (files: Record<string, string>) => parseShared(JSON.parse(files[`${DIR}/community.json`] ?? 'null'))
/** The command line's view of the same files. */
const cliIO = (files: Record<string, string>): ShareIO => ({ read: (n) => files[`${DIR}/${n}`] ?? null, write: (n, t) => void (files[`${DIR}/${n}`] = t), newId: () => CLI_ID })
const outcomesFile = () => JSON.stringify(recordProviderOutcome(emptyOutcomes(), 'openai', 'gpt-6.2-sol', 'high', 'coding', 'success', { tool: 'opencode' }))
const start = ($: any) => $.session.start({ cwd: '/repo', surface: null, isInteractive: true })

test('plugin first: it writes its own id and claims the week it sent; the command line adopts the id and skips that week', async ($, on) => {
  const w = world(on, { community: sharingCommunity, files: { [`${DIR}/outcomes.json`]: outcomesFile() } })
  await start($)
  expect(w.fetches).toHaveLength(1)
  expect(w.fetches[0].install).toBe(PLUGIN_ID)
  expect(shared(w.files)).toMatchObject({ install: PLUGIN_ID, sent: { [WEEK]: 'claude-code' } })
  // The command line, after `modelmancer share on`: same id, and this week is taken.
  const io = cliIO(w.files)
  io.write('community.json', JSON.stringify({ ...shared(w.files), cli: { consent: 'yes', version: CONSENT_VERSION } }))
  let sent = 0
  expect(await maybeShare(io, async () => (sent++, { ok: true }), NOW)).toBe('taken')
  expect(sent).toBe(0)
  expect(shared(w.files).install).toBe(PLUGIN_ID)
})

test('command line first: the plugin adopts its id and skips a week the command line sent', async ($, on) => {
  const files: Record<string, string> = { [`${DIR}/outcomes.json`]: outcomesFile() }
  const io = cliIO(files)
  io.write('community.json', JSON.stringify({ v: 1, cli: { consent: 'yes', version: CONSENT_VERSION }, sent: {} }))
  expect(await maybeShare(io, async () => ({ ok: true }), NOW)).toBe('sent')
  expect(shared(files)).toMatchObject({ install: CLI_ID, sent: { [WEEK]: 'cli' } })
  const w = world(on, { community: sharingCommunity, files })
  await start($)
  expect(w.fetches).toHaveLength(0)
  await $.session.end({ reason: 'prompt_input_exit' } as any)
  expect(w.stored.community.install).toBe(CLI_ID)
  // Status and preview carry the adopted id.
  const preview: any = await $.command.run({ command: 'mancer', args: 'share preview' } as any)
  expect(preview.text).toContain(CLI_ID)
})

test('the command line\'s claim stands while it sends: the plugin skips that week', async ($, on) => {
  const w = world(on, { community: sharingCommunity, files: { [`${DIR}/community.json`]: JSON.stringify({ v: 1, install: PLUGIN_ID, sent: { [WEEK]: 'cli' } }) } })
  await start($)
  expect(w.fetches).toHaveLength(0)
  expect(shared(w.files).sent[WEEK]).toBe('cli')
})

test('the plugin\'s failed send gives the week back; the command line may then send it', async ($, on) => {
  const w = world(on, { community: sharingCommunity, ok: false, files: { [`${DIR}/outcomes.json`]: outcomesFile() } })
  await start($)
  expect(w.fetches).toHaveLength(1)
  expect(shared(w.files).sent[WEEK]).toBeUndefined()
  expect(shared(w.files).install).toBe(PLUGIN_ID)
  const io = cliIO(w.files)
  io.write('community.json', JSON.stringify({ ...shared(w.files), cli: { consent: 'yes', version: CONSENT_VERSION } }))
  expect(await maybeShare(io, async () => ({ ok: true }), NOW)).toBe('sent')
  expect(shared(w.files).sent[WEEK]).toBe('cli')
})

test('an install that does not share creates no file', async ($, on) => {
  const w = world(on, { community: notSharing })
  await start($)
  expect(w.writes).toEqual([])
  expect(w.fetches).toHaveLength(0)
})

test('an existing file without an id gets the plugin\'s id, also when it does not share', async ($, on) => {
  const w = world(on, { community: notSharing, files: { [`${DIR}/community.json`]: JSON.stringify({ v: 1, cli: { consent: 'no', version: 0 }, sent: {} }) } })
  await start($)
  expect(shared(w.files).install).toBe(PLUGIN_ID)
  expect(w.fetches).toHaveLength(0)
})

test('/mancer share reset: the new id goes to the shared file too', async ($, on) => {
  const w = world(on, { community: notSharing, files: { [`${DIR}/community.json`]: JSON.stringify({ v: 1, install: PLUGIN_ID, sent: {} }) } })
  await start($)
  await $.command.run({ command: 'mancer', args: 'share reset' } as any)
  const id = shared(w.files).install
  expect(id).not.toBe(PLUGIN_ID)
  expect(w.stored.community.install).toBe(id)
})

test('one send per machine carries both: with the command line\'s yes, the plugin\'s send has the other tools\' evidence and estimates', async ($, on) => {
  // Twenty tasks, so the noised counts stay above zero.
  const opencode = (i: number) => ({ ...receipt(i), tool: 'opencode', provider: 'openai', model: 'gpt-6.2-sol', chosen: 'gpt-6.2-sol high', predictedUsd: [0.1, 0.5], predictedRequests: [10, 60] })
  const files = { [`${DIR}/outcomes.json`]: outcomesFile(), [`${DIR}/opencode-receipts.jsonl`]: Array.from({ length: 20 }, (_, i) => `${JSON.stringify(opencode(i + 10))}\n`).join(''), [`${DIR}/community.json`]: JSON.stringify({ v: 1, install: PLUGIN_ID, cli: { consent: 'yes', version: CONSENT_VERSION }, sent: {} }) }
  const w = world(on, { community: sharingCommunity, files })
  await start($)
  expect(w.fetches).toHaveLength(1)
  // OpenCode's task is in the evidence of its cell and its slice, and in the estimate cells.
  expect(w.fetches[0].providers['openai/gpt-6.2-sol/high'].coding.wk).toBeDefined()
  expect(w.fetches[0].slices.opencode).toBeDefined()
  expect(Object.keys(w.fetches[0].est ?? {}).some((k: string) => k.startsWith('openai|'))).toBe(true)
})

test('without the command line\'s yes, the plugin\'s send leaves the other tools\' receipts out', async ($, on) => {
  const opencode = { ...receipt(7), tool: 'opencode', provider: 'openai', model: 'gpt-6.2-sol', chosen: 'gpt-6.2-sol high' }
  const files = { [`${DIR}/outcomes.json`]: outcomesFile(), [`${DIR}/opencode-receipts.jsonl`]: `${JSON.stringify(opencode)}\n`, [`${DIR}/community.json`]: JSON.stringify({ v: 1, install: PLUGIN_ID, sent: {} }) }
  const w = world(on, { community: sharingCommunity, files })
  await start($)
  expect(w.fetches).toHaveLength(1)
  // Its cells come from outcomes.json as before; no evidence or estimate from the receipt.
  expect(w.fetches[0].providers['openai/gpt-6.2-sol/high'].coding.wk).toBeUndefined()
  expect(Object.keys(w.fetches[0].est ?? {}).some((k: string) => k.startsWith('openai|'))).toBe(false)
})

test('a damaged shared file keeps its install id in the plugin too, and the old file beside it', async ($, on) => {
  const cut = `{"v":1,"install":"${CLI_ID}","cli":{"consent":"no","version":2,"asked":2},"sent":{"2026-W50":"cli"`
  const w = world(on, { community: sharingCommunity, files: { [`${DIR}/outcomes.json`]: outcomesFile(), [`${DIR}/community.json`]: cut } })
  await start($)
  expect(shared(w.files).install).toBe(CLI_ID)
  expect(w.fetches[0].install).toBe(CLI_ID)
  expect(w.files[`${DIR}/community.json.bad`]).toBe(cut)
})

test('the command line says no while the plugin sends: the no stays', async ($, on) => {
  const files: Record<string, string> = { [`${DIR}/outcomes.json`]: outcomesFile() }
  const io = cliIO(files)
  io.write('community.json', JSON.stringify({ v: 1, install: PLUGIN_ID, cli: { consent: 'yes', version: CONSENT_VERSION }, sent: {} }))
  const w = world(on, { community: sharingCommunity, files, ok: false, sending: (f) => void shareCommand(cliIO(f), 'off', NOW) })
  await start($)
  expect(w.fetches).toHaveLength(1)
  expect(shared(w.files).cli.consent).toBe('no')
})
