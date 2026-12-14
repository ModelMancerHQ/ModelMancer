// The daily version check for OpenCode, Gemini CLI and the proxy (adapters/versioncheck.ts): the same
// request as the Claude Code plugin's, its memory in ~/.modelmancer/version-check.json, every way to
// turn it off. Files are in memory and the network is a fake; nothing is sent anywhere.

import { expect, test } from 'claude-code/testing'
import { CHECK_FILE, type CheckFetch, type CheckFiles, maybeCheckVersion, readCheckMemory, startBackground, toolCheckOff, toolUpdateNotice, toolVersionText } from '../adapters/versioncheck'
import { emptyCheckMemory, VERSION_URL } from '../core/versioncheck'
import { RELEASE } from '../core/release'
import { parseArgs } from '../cli/route'

const DAY = Date.parse('2026-12-14T09:00:00Z') // a Monday
const HOUR = 3600_000

function memFiles(start: Record<string, string> = {}): CheckFiles & { files: Record<string, string> } {
  const files = { ...start }
  return { files, read: (n) => files[n] ?? null, write: (n, t) => void (files[n] = t) }
}

function fakeFetch(answer: { ok?: boolean; status?: number; body?: string } | 'throw' = {}) {
  const calls: { url: string; init: { method: string; headers: Record<string, string>; body: string } }[] = []
  const send: CheckFetch = async (url, init) => {
    calls.push({ url, init })
    if (answer === 'throw') throw new Error('offline')
    return { ok: answer.ok ?? true, status: answer.status ?? 200, text: async () => answer.body ?? JSON.stringify({ latest: '0.5.0' }) }
  }
  return { send, calls }
}

const notes = () => {
  const lines: string[] = []
  return { lines, notify: (t: string) => void lines.push(t) }
}

test('tools version check: off by MODELMANCER_VERSION_CHECK, DO_NOT_TRACK, no non-essential traffic, ModelMancer off, or CI; then nothing is sent or written', async () => {
  const offs: [Record<string, string>, RegExp][] = [
    [{ MODELMANCER_VERSION_CHECK: 'off' }, /MODELMANCER_VERSION_CHECK/],
    [{ MODELMANCER_VERSION_CHECK: '0' }, /MODELMANCER_VERSION_CHECK/],
    [{ MODELMANCER_VERSION_CHECK: 'FALSE' }, /MODELMANCER_VERSION_CHECK/],
    [{ DO_NOT_TRACK: '1' }, /DO_NOT_TRACK/],
    [{ CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' }, /NONESSENTIAL/],
    [{ MODELMANCER_MODE: 'off' }, /MODELMANCER_MODE=off/],
    [{ CI: 'true' }, /CI/],
  ]
  for (const [env, why] of offs) {
    expect(toolCheckOff(env)).toMatch(why)
    const f = memFiles()
    const net = fakeFetch()
    expect(await maybeCheckVersion(f, net.send, DAY, env, () => {}, '0.5.0')).toBe('off')
    expect(net.calls.length).toBe(0)
    expect(f.files[CHECK_FILE]).toBeUndefined()
  }
  // Values that do not turn it off.
  for (const env of [{}, { MODELMANCER_VERSION_CHECK: 'on' }, { DO_NOT_TRACK: '0' }, { CI: 'false' }, { MODELMANCER_MODE: 'observe' }]) expect(toolCheckOff(env)).toBeNull()
})

test('tools version check: sends exactly the version and the week and month flags, once a UTC day', async () => {
  const f = memFiles()
  const net = fakeFetch()
  expect(await maybeCheckVersion(f, net.send, DAY, {}, () => {}, '0.5.0')).toBe('current')
  expect(net.calls.length).toBe(1)
  expect(net.calls[0]!.url).toBe(VERSION_URL)
  expect(net.calls[0]!.init.method).toBe('POST')
  expect(net.calls[0]!.init.headers).toEqual({ 'content-type': 'application/json' })
  expect(JSON.parse(net.calls[0]!.init.body)).toEqual({ version: '0.5.0', week: true, month: true })
  expect(Object.keys(JSON.parse(f.files[CHECK_FILE]!)).sort()).toEqual(['day', 'latest', 'month', 'told', 'week'])
  expect(readCheckMemory(f)).toMatchObject({ day: '2026-12-14', week: '2026-W51', month: '2026-12', latest: '0.5.0' })
  // The same day, from any of the tools sharing the file: nothing more.
  expect(await maybeCheckVersion(f, net.send, DAY + 10 * HOUR, {}, () => {}, '0.5.0')).toBe('not-due')
  expect(net.calls.length).toBe(1)
  // The next day, the same week and month.
  expect(await maybeCheckVersion(f, net.send, DAY + 24 * HOUR, {}, () => {}, '0.5.0')).toBe('current')
  expect(JSON.parse(net.calls[1]!.init.body)).toEqual({ version: '0.5.0', week: false, month: false })
  // A version that is not a plain a.b.c is never sent.
  const g = memFiles()
  expect(await maybeCheckVersion(g, net.send, DAY, {}, () => {}, 'dev')).toBe('not-due')
  expect(net.calls.length).toBe(2)
  // Without a version given, it sends the release.
  const h = memFiles()
  await maybeCheckVersion(h, net.send, DAY, {}, () => {})
  expect(JSON.parse(net.calls[2]!.init.body).version).toBe(RELEASE)
})

test('tools version check: no answer or a busy server gives the day back; any other refusal keeps it; nothing throws', async () => {
  for (const answer of ['throw', { ok: false, status: 429 }, { ok: false, status: 503 }] as const) {
    const f = memFiles()
    expect(await maybeCheckVersion(f, fakeFetch(answer).send, DAY, {}, () => {}, '0.5.0')).toBe('failed')
    expect(readCheckMemory(f).day).toBe('')
    const again = fakeFetch()
    expect(await maybeCheckVersion(f, again.send, DAY + HOUR, {}, () => {}, '0.5.0')).toBe('current')
    expect(again.calls.length).toBe(1)
  }
  const f = memFiles()
  expect(await maybeCheckVersion(f, fakeFetch({ ok: false, status: 400 }).send, DAY, {}, () => {}, '0.5.0')).toBe('failed')
  expect(readCheckMemory(f).day).toBe('2026-12-14')
  // Broken file access: still no throw.
  const broken: CheckFiles = { read: () => { throw new Error('no disk') }, write: () => { throw new Error('no disk') } }
  expect(await maybeCheckVersion(broken, fakeFetch().send, DAY, {}, () => {}, '0.5.0')).toBe('failed')
})

test('tools version check: a newer version is noted once, in the tools\' words; a broken memory file counts as never checked', async () => {
  const f = memFiles()
  const n = notes()
  expect(await maybeCheckVersion(f, fakeFetch({ body: JSON.stringify({ latest: '0.6.0' }) }).send, DAY, {}, n.notify, '0.5.0')).toBe('newer')
  expect(n.lines).toEqual([toolUpdateNotice('0.6.0', '0.5.0')])
  expect(n.lines[0]).toMatch(/0\.6\.0 is out \(you have 0\.5\.0\)/)
  expect(n.lines[0]).toMatch(/MODELMANCER_VERSION_CHECK=off/)
  expect(n.lines[0]).not.toMatch(/versionCheck setting/)
  expect(readCheckMemory(f).told).toBe('0.6.0')
  expect(await maybeCheckVersion(f, fakeFetch({ body: JSON.stringify({ latest: '0.6.0' }) }).send, DAY + 24 * HOUR, {}, n.notify, '0.5.0')).toBe('told-before')
  expect(n.lines.length).toBe(1)
  // A notifier that throws does not break the check.
  const g = memFiles()
  expect(await maybeCheckVersion(g, fakeFetch({ body: JSON.stringify({ latest: '0.6.0' }) }).send, DAY, {}, () => { throw new Error('x') }, '0.5.0')).toBe('newer')
  // Broken or foreign memory files.
  for (const text of ['{not json', '[]', 'null', JSON.stringify({ day: 'yesterday', latest: 'soon' })]) {
    expect(readCheckMemory(memFiles({ [CHECK_FILE]: text }))).toEqual(emptyCheckMemory())
  }
})

test('modelmancer version: the number with --version; with version, the check\'s state, and it sends nothing', () => {
  expect(parseArgs(['--version'])).toEqual({ command: 'version' })
  expect(parseArgs(['version'])).toEqual({ command: 'version', full: true })
  const on = toolVersionText('0.5.0', { ...emptyCheckMemory(), day: '2026-12-14', latest: '0.6.0' }, null)
  expect(on).toMatch(/^ModelMancer 0\.5\.0 · model data as of \d{4}-\d{2}-\d{2}\./)
  expect(on).toMatch(/A newer version is out: 0\.6\.0/)
  expect(on).toMatch(/: on, last checked 2026-12-14\. It sends only the version number/)
  expect(on).toMatch(/Off: MODELMANCER_VERSION_CHECK=off/)
  expect(toolVersionText('0.5.0', { ...emptyCheckMemory(), latest: '0.5.0' }, null)).toMatch(/Up to date \(latest: 0\.5\.0\)/)
  const off = toolVersionText('0.5.0', emptyCheckMemory(), 'a CI run')
  expect(off).toMatch(/: off \(a CI run\)\. Nothing is sent\./)
  expect(off).not.toMatch(/newer|Up to date/)
})

test('modelmancer route (Antigravity, Kiro): starts the check in its own process only when due; never when off or already checked today', async () => {
  const started: string[] = []
  const start = (script: string) => void started.push(script)
  const f = memFiles()
  // Due: started once, with the script it was given; nothing is sent from the command itself.
  expect(startBackground(f, {}, DAY, start, '/x/cli/background.mjs')).toBe(true)
  expect(started).toEqual(['/x/cli/background.mjs'])
  // Off: nothing started.
  for (const env of [{ MODELMANCER_VERSION_CHECK: 'off' }, { DO_NOT_TRACK: '1' }, { CI: 'true' }, { MODELMANCER_MODE: 'off' }]) expect(startBackground(memFiles(), env, DAY, start, 's')).toBe(false)
  expect(started.length).toBe(1)
  // Already checked today by any of the tools (the shared file): nothing started; the next day it is.
  await maybeCheckVersion(f, fakeFetch().send, DAY, {}, () => {}, '0.5.0')
  expect(startBackground(f, {}, DAY + 3 * HOUR, start, 's')).toBe(false)
  expect(startBackground(f, {}, DAY + 24 * HOUR, start, 's')).toBe(true)
  // A start that throws is not the command's problem.
  expect(startBackground(memFiles(), {}, DAY, () => { throw new Error('EAGAIN') }, 's')).toBe(false)
})

