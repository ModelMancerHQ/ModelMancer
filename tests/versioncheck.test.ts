// The daily version check: what it sends (the version and two first-of-week/month flags, nothing
// else), when (once a UTC day, interactive sessions only, never when turned off) and what it
// remembers (dates and versions only).

import { expect, test } from 'claude-code/testing'
import {
  type CheckIO,
  type CheckMemory,
  emptyCheckMemory,
  isNewerVersion,
  planCheck,
  plainVersion,
  readLatest,
  runVersionCheck,
  storedCheckMemory,
  trafficOff,
  syncedCopy,
  updateNotice,
  utcDay,
  utcMonth,
  VERSION_URL,
  versionText,
} from '../core/versioncheck'

const T = Date.parse('2026-12-13T09:00:00Z') // a Sunday, ISO week 2026-W50

test('dates: UTC day and month', () => {
  expect(utcDay(T)).toBe('2026-12-13')
  expect(utcMonth(T)).toBe('2026-12')
  expect(utcDay(Date.parse('2026-12-31T23:59:59Z'))).toBe('2026-12-31')
})

test('plan: the first check of a day, week and month says so; a second check the same day is not due', () => {
  const first = planCheck(emptyCheckMemory(), T, '0.2.0')!
  expect(first.body).toEqual({ version: '0.2.0', week: true, month: true })
  expect(first.next).toEqual({ day: '2026-12-13', week: '2026-W50', month: '2026-12', latest: '', told: '' })
  expect(planCheck(first.next, T + 3600_000, '0.2.0')).toBeNull()
  // Next day: Monday, a new ISO week, same month.
  const monday = planCheck(first.next, T + 86400_000, '0.2.0')!
  expect(monday.body).toEqual({ version: '0.2.0', week: true, month: false })
  // Tuesday: same week and month.
  expect(planCheck(monday.next, T + 2 * 86400_000, '0.2.0')!.body).toEqual({ version: '0.2.0', week: false, month: false })
  // A new month inside the same ISO week (2026-W53 spans New Year).
  const dec31 = planCheck(emptyCheckMemory(), Date.parse('2026-12-31T12:00:00Z'), '0.2.0')!
  expect(planCheck(dec31.next, Date.parse('2027-01-01T12:00:00Z'), '0.2.0')!.body).toEqual({ version: '0.2.0', week: false, month: true })
  // Never anything but a plain version.
  expect(planCheck(emptyCheckMemory(), T, '0.2.0-beta')).toBeNull()
  expect(planCheck(emptyCheckMemory(), T, 'me@example.com')).toBeNull()
})

test('stored memory: anything unexpected is dropped, so nothing else can ride along', () => {
  expect(storedCheckMemory(undefined)).toEqual(emptyCheckMemory())
  expect(storedCheckMemory('x')).toEqual(emptyCheckMemory())
  expect(storedCheckMemory([1])).toEqual(emptyCheckMemory())
  const m = storedCheckMemory({ day: '2026-12-13', week: '2026-W50', month: '2026-12', latest: '0.2.1', told: '0.2.1', install: 'abc', extra: 1 })
  expect(m).toEqual({ day: '2026-12-13', week: '2026-W50', month: '2026-12', latest: '0.2.1', told: '0.2.1' })
  expect(storedCheckMemory({ day: 'yesterday', week: 50, month: '2026-12-01', latest: '1.0', told: '<b>' })).toEqual(emptyCheckMemory())
})

test('versions: plain a.b.c only, compared as numbers', () => {
  expect(plainVersion('0.2.0')).toBe(true)
  expect(plainVersion('10.0.12345')).toBe(false)
  expect(plainVersion(' 0.2.0')).toBe(false)
  expect(isNewerVersion('0.2.1', '0.2.0')).toBe(true)
  expect(isNewerVersion('0.10.0', '0.9.9')).toBe(true)
  expect(isNewerVersion('1.0.0', '0.99.99')).toBe(true)
  expect(isNewerVersion('0.2.0', '0.2.0')).toBe(false)
  expect(isNewerVersion('0.1.9', '0.2.0')).toBe(false)
  expect(isNewerVersion('x', '0.2.0')).toBe(false)
})

test('the answer: only a plain latest version is read', () => {
  expect(readLatest('{"latest":"0.2.1"}')).toBe('0.2.1')
  expect(readLatest('{"latest":null}')).toBeNull()
  expect(readLatest('{"latest":"0.2.1; rm -rf /"}')).toBeNull()
  expect(readLatest('not json')).toBeNull()
  expect(readLatest('null')).toBeNull()
})

test('DO_NOT_TRACK and CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC turn it off', () => {
  expect(trafficOff({})).toBe(false)
  expect(trafficOff({ doNotTrack: '1' })).toBe(true)
  expect(trafficOff({ doNotTrack: 'true' })).toBe(true)
  expect(trafficOff({ doNotTrack: '0' })).toBe(false)
  expect(trafficOff({ doNotTrack: '' })).toBe(false)
  expect(trafficOff({ noNonessential: '1' })).toBe(true)
  expect(trafficOff({ noNonessential: 'false' })).toBe(false)
})

test('the notice names the version and how to update or turn it off', () => {
  const n = updateNotice('0.2.1', '0.2.0')
  expect(n).toContain('0.2.1')
  expect(n).toContain('/plugin update modelmancer@modelmancer')
  expect(n).toContain('versionCheck')
})

/** A fake store and server for runVersionCheck. */
function fakeIO(answer: (body: string) => { ok: boolean; status: number; text: string } | null, initial?: unknown) {
  const s = { value: initial as unknown, version: initial === undefined ? 0 : 1, posts: [] as string[], notes: [] as string[], order: [] as string[], loseClaim: false }
  const io: CheckIO = {
    read: async () => ({ value: s.value, version: s.version }),
    write: async (value: CheckMemory, ifVersion: number | null) => {
      if (s.loseClaim || (ifVersion !== null && ifVersion !== s.version)) return { isSet: false, version: s.version }
      s.order.push('write')
      s.value = JSON.parse(JSON.stringify(value))
      s.version++
      return { isSet: true, version: s.version }
    },
    post: async (body: string) => {
      s.order.push('post')
      s.posts.push(body)
      return answer(body)
    },
    notify: (text: string) => void s.notes.push(text),
  }
  return { s, io }
}

const ok = (latest: string | null) => () => ({ ok: true, status: 200, text: JSON.stringify({ latest }) })

test('run: claims the day before sending, sends exactly three fields, and tells about a newer version once', async () => {
  const { s, io } = fakeIO(ok('0.2.1'))
  expect(await runVersionCheck(io, T, '0.2.0')).toBe('newer')
  expect(s.order.slice(0, 2)).toEqual(['write', 'post'])
  expect(s.posts).toEqual(['{"version":"0.2.0","week":true,"month":true}'])
  expect(s.notes.length).toBe(1)
  expect(s.notes[0]).toContain('0.2.1')
  expect(s.value).toEqual({ day: '2026-12-13', week: '2026-W50', month: '2026-12', latest: '0.2.1', told: '0.2.1' })
  // Same day: nothing sent.
  expect(await runVersionCheck(io, T + 3600_000, '0.2.0')).toBe('not-due')
  expect(s.posts.length).toBe(1)
  // Next day, same newer version: checked, but not told again.
  expect(await runVersionCheck(io, T + 86400_000, '0.2.0')).toBe('told-before')
  expect(s.posts.length).toBe(2)
  expect(s.notes.length).toBe(1)
})

test('run: up to date, or no latest known: nothing shown', async () => {
  const a = fakeIO(ok('0.2.0'))
  expect(await runVersionCheck(a.io, T, '0.2.0')).toBe('current')
  expect(a.s.notes).toEqual([])
  expect((a.s.value as CheckMemory).latest).toBe('0.2.0')
  const b = fakeIO(ok(null))
  expect(await runVersionCheck(b.io, T, '0.2.0')).toBe('current')
  expect(b.s.notes).toEqual([])
})

test('run: no answer, rate-limited or a server error releases the day; any other refusal keeps it', async () => {
  for (const answer of [() => null, () => ({ ok: false, status: 429, text: '' }), () => ({ ok: false, status: 503, text: '' })]) {
    const { s, io } = fakeIO(answer, { day: '2026-12-12', week: '2026-W50', month: '2026-12', latest: '0.2.0', told: '' })
    expect(await runVersionCheck(io, T, '0.2.0')).toBe('failed')
    expect((s.value as CheckMemory).day).toBe('2026-12-12')
    expect(await runVersionCheck(io, T + 60_000, '0.2.0')).toBe('failed')
    expect(s.posts.length).toBe(2)
  }
  const { s, io } = fakeIO(() => ({ ok: false, status: 400, text: '' }))
  expect(await runVersionCheck(io, T, '0.2.0')).toBe('failed')
  expect(await runVersionCheck(io, T + 60_000, '0.2.0')).toBe('not-due')
  expect(s.posts.length).toBe(1)
  // A network error thrown instead of answered counts as no answer.
  const thrown = fakeIO(() => {
    throw new Error('offline')
  })
  expect(await runVersionCheck(thrown.io, T, '0.2.0')).toBe('failed')
  expect((thrown.s.value as CheckMemory).day).toBe('')
})

test('run: when another session claimed the day first, nothing is sent', async () => {
  const { s, io } = fakeIO(ok('0.2.1'))
  s.loseClaim = true
  expect(await runVersionCheck(io, T, '0.2.0')).toBe('not-due')
  expect(s.posts).toEqual([])
})

test('/mancer version text', () => {
  const mem = { day: '2026-12-13', week: '2026-W50', month: '2026-12', latest: '0.2.1', told: '0.2.1' }
  const on = versionText('0.2.0', mem, true, null)
  expect(on).toContain('A newer version is out: 0.2.1')
  expect(on).toContain('last checked 2026-12-13')
  expect(versionText('0.2.1', mem, true, null)).toContain('Up to date')
  const off = versionText('0.2.0', emptyCheckMemory(), false, 'setting versionCheck is false')
  expect(off).toContain('off (setting versionCheck is false)')
  expect(off).toContain('Nothing is sent')
})

// ---------------------------------------------------------------------------------------------
// Through the plugin

const wait = (ms: number) => new Promise((r) => (globalThis as any).setTimeout(r, ms))

/** A keyed store with versions, as Claude Code's, plus a server; records every request. */
function world(on: any, opts: { latest?: string; env?: Record<string, string>; hold?: boolean } = {}) {
  const w = { store: new Map<string, { value: unknown; version: number }>(), fetches: [] as { url: string; init: any }[], toasts: [] as string[], sets: [] as any[], versioned: false, release: () => {} }
  on('session.start', (_: any, e: any) => ({ cwd: e.cwd }))
  on('store.get', (_: any, e: any) => {
    if (e.isVersioned) w.versioned = true
    const held = w.store.get(e.key)
    const value = held ? JSON.parse(JSON.stringify(held.value)) : undefined
    // Versioned reads (where Claude Code has them) answer the version beside the value.
    return e.isVersioned ? { value, version: held?.version ?? 0 } : { value }
  })
  on('store.set', (_: any, e: any) => {
    w.sets.push({ key: e.key, ifVersion: e.ifVersion })
    const held = w.store.get(e.key)
    const version = held?.version ?? 0
    if (e.ifVersion !== undefined && e.ifVersion !== version) return { value: { isSet: false, version } }
    w.store.set(e.key, { value: JSON.parse(JSON.stringify(e.value)), version: version + 1 })
    return { value: e.ifVersion === undefined ? undefined : { isSet: true, version: version + 1 } }
  })
  on('http.fetch', async (_: any, e: any) => {
    w.fetches.push({ url: e.url, init: e.init })
    if (opts.hold) await new Promise<void>((r) => (w.release = r))
    return { value: { status: 200, ok: true, headers: {}, text: JSON.stringify({ latest: opts.latest ?? '0.2.0' }) } }
  })
  on('env.get', (_: any, e: any) => ({ value: opts.env?.[e.name] }))
  on('ui.toast', (_: any, e: any) => {
    w.toasts.push(String(e.text ?? e))
    return { value: undefined }
  })
  on('ui.status', () => ({ value: undefined }))
  return w
}

const versionFetches = (w: ReturnType<typeof world>) => w.fetches.filter((f) => f.url === VERSION_URL)

test('plugin: an interactive session sends one check a day, with nothing but the version and two flags', async ($, on) => {
  const w = world(on, { latest: '9.9.9' })
  await $.session.start({ cwd: '/repo', surface: null, isInteractive: true })
  await wait(20)
  const sent = versionFetches(w)
  expect(sent.length).toBe(1)
  expect(sent[0]!.init.method).toBe('POST')
  expect(sent[0]!.init.headers).toEqual({ 'content-type': 'application/json' })
  const body = JSON.parse(sent[0]!.init.body)
  expect(Object.keys(body).sort()).toEqual(['month', 'version', 'week'])
  expect(body.version).toMatch(/^\d+\.\d+\.\d+$/)
  // Where Claude Code has versioned stores, the day is claimed with a versioned write, so two
  // sessions starting together send one check; older versions write plainly.
  expect(w.sets.find((s) => s.key === 'versionCheck')!.ifVersion).toBe(w.versioned ? 0 : undefined)
  // Stored: dates and versions only.
  const kept = w.store.get('versionCheck')!.value as Record<string, unknown>
  expect(Object.keys(kept).sort()).toEqual(['day', 'latest', 'month', 'told', 'week'])
  expect(kept.told).toBe('9.9.9')
  expect(w.toasts.some((t) => t.includes('ModelMancer 9.9.9 is out'))).toBe(true)
  // Another session the same day: no request.
  await $.session.start({ cwd: '/repo', surface: null, isInteractive: true })
  await wait(20)
  expect(versionFetches(w).length).toBe(1)
  const r: any = await $.command.run({ command: 'mancer', args: 'version' } as any)
  expect(r.text).toContain('A newer version is out: 9.9.9')
  expect(r.text).toContain('Daily version check: on')
})

test('plugin: headless runs never check', async ($, on) => {
  const w = world(on)
  await $.session.start({ cwd: '/repo', surface: null, isInteractive: false })
  await wait(20)
  expect(versionFetches(w)).toEqual([])
})

test('plugin: the versionCheck setting turns it off', { options: { versionCheck: false } }, async ($, on) => {
  const w = world(on)
  await $.session.start({ cwd: '/repo', surface: null, isInteractive: true })
  await wait(20)
  expect(versionFetches(w)).toEqual([])
  expect(w.store.has('versionCheck')).toBe(false)
  const r: any = await $.command.run({ command: 'mancer', args: 'version' } as any)
  expect(r.text).toContain('Daily version check: off (setting versionCheck is false)')
})

test('plugin: DO_NOT_TRACK turns it off', async ($, on) => {
  const w = world(on, { env: { DO_NOT_TRACK: '1' } })
  await $.session.start({ cwd: '/repo', surface: null, isInteractive: true })
  await wait(20)
  expect(versionFetches(w)).toEqual([])
})

test('plugin: CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC turns it off', async ($, on) => {
  const w = world(on, { env: { CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' } })
  await $.session.start({ cwd: '/repo', surface: null, isInteractive: true })
  await wait(20)
  expect(versionFetches(w)).toEqual([])
})

test('plugin: ModelMancer set to off makes no request', { options: { mode: 'off' } }, async ($, on) => {
  const w = world(on)
  await $.session.start({ cwd: '/repo', surface: null, isInteractive: true })
  await wait(20)
  expect(versionFetches(w)).toEqual([])
})

test('plugin: a session never waits on the check', async ($, on) => {
  const w = world(on, { hold: true })
  await $.session.start({ cwd: '/repo', surface: null, isInteractive: true })
  // The start finished, and the request is still open.
  await wait(20)
  expect(versionFetches(w).length).toBe(1)
  expect(w.store.get('versionCheck')!.value).toMatchObject({ latest: '' })
  w.release()
  await wait(20)
  expect(w.store.get('versionCheck')!.value).toMatchObject({ latest: '0.2.0' })
})

test('a copy added on claude.ai is told it updates by itself; any other copy gets the update command', () => {
  // Claude Code's list of loaded plugins: a synced copy counts only when no other copy of the name is on.
  expect(syncedCopy([{ name: 'modelmancer', scope: 'synced', state: 'enabled' }])).toBe(true)
  expect(syncedCopy([{ name: 'modelmancer@synced', scope: 'user', state: 'enabled' }])).toBe(true)
  expect(syncedCopy([{ name: 'modelmancer', scope: 'synced', state: 'disabled' }, { name: 'modelmancer', scope: 'user', state: 'enabled' }])).toBe(false)
  expect(syncedCopy([{ name: 'modelmancer@modelmancer', scope: 'user', state: 'enabled' }])).toBe(false)
  expect(syncedCopy([{ name: 'modelmancer-pro', scope: 'synced', state: 'enabled' }])).toBe(false)
  expect(syncedCopy([{ name: 'modelmancer', scope: 'session', state: 'enabled' }, { name: 'modelmancer', scope: 'synced', state: 'enabled' }])).toBe(false)
  for (const odd of [undefined, null, 'x', [null, 1, {}]]) expect(syncedCopy(odd)).toBe(false)
  const synced = updateNotice('0.6.0', '0.5.10', 'synced')
  expect(synced).toContain('Your copy comes from claude.ai and updates by itself')
  expect(synced).not.toContain('/plugin update')
  expect(updateNotice('0.6.0', '0.5.10')).toContain('/plugin update modelmancer@modelmancer')
  const mem = { ...storedCheckMemory(undefined), latest: '0.6.0' }
  expect(versionText('0.5.10', mem, true, null, 'synced')).toContain('A newer version is out: 0.6.0. Your copy comes from claude.ai')
  expect(versionText('0.5.10', mem, true, null)).toContain('A newer version is out: 0.6.0. Update: /plugin update modelmancer@modelmancer')
})
