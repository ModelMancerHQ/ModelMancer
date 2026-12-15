import { expect, test } from 'claude-code/testing'
import { type Contribution, isoWeek } from '../core/community'
import { buildHistory, historyWeeks } from '../core/history'
import type { ReplayTask } from '../core/replay'
import type { DB } from '../community-server/proposal'
import worker, { validForgetId } from '../community-server/worker'
import { mergeTotals, weeklyTotals } from '../community-server/weekly'

// The test runtime has no Fetch API: a minimal stand-in with the parts the worker uses (as in the
// Pro worker tests). Requests are passed in directly; the worker builds Response objects.
class H {
  private m = new Map<string, string>()
  constructor(init: Record<string, string> = {}) {
    for (const [k, v] of Object.entries(init)) this.m.set(k.toLowerCase(), v)
  }
  get(k: string) {
    return this.m.get(k.toLowerCase()) ?? null
  }
}
class Req {
  method: string
  headers: H
  private body: string
  constructor(public url: string, init: { method?: string; headers?: Record<string, string>; body?: string } = {}) {
    this.method = init.method ?? 'GET'
    this.headers = new H(init.headers)
    this.body = init.body ?? ''
  }
  async text() {
    return this.body
  }
}
class Res {
  status: number
  constructor(public body: string | null, init: { status?: number } = {}) {
    this.status = init.status ?? 200
  }
  static json(x: unknown) {
    return new Res(JSON.stringify(x))
  }
  async json() {
    return JSON.parse(this.body ?? 'null')
  }
}
const g = globalThis as any
g.Response ??= Res

const ADMIN = 'admin-secret-0123456789abcdef0123456789'
const READ = 'read-secret-0123456789abcdef01234567890'
const BASE = 'https://community.example'

/**
 * Just enough of D1 for the worker's statements: rows keyed by install, week and source, as the
 * schema, and the weekly totals table. Statements are told apart by their start.
 */
function fakeDB() {
  type Row = { install: string; week: string; source: string; body: string; received: number }
  const rows = new Map<string, Row>()
  const weekly = new Map<string, { body: string; updated: number }>()
  let approvedRow: { hash: string; defaults: string; at: number } | null = null
  const db: DB = {
    prepare(sql: string) {
      return {
        bind(...v: unknown[]) {
          return {
            async all<T>() {
              if (sql.startsWith('SELECT defaults FROM approved')) return { results: (approvedRow ? [{ defaults: approvedRow.defaults }] : []) as T[] }
              if (sql.startsWith("SELECT body FROM contributions WHERE source = 'live'")) {
                const since = Number(v[0])
                return { results: [...rows.values()].filter((r) => r.source === 'live' && r.received >= since).map((r) => ({ body: r.body })) as T[] }
              }
              if (sql.startsWith('SELECT DISTINCT week FROM contributions')) return { results: [...new Set([...rows.values()].map((r) => r.week))].map((week) => ({ week })) as T[] }
              if (sql.startsWith('SELECT body, source FROM contributions WHERE week')) return { results: [...rows.values()].filter((r) => r.week === v[0]).map((r) => ({ body: r.body, source: r.source })) as T[] }
              if (sql.startsWith('SELECT body FROM weekly_totals WHERE week = ?')) return { results: (weekly.has(String(v[0])) ? [{ body: weekly.get(String(v[0]))!.body }] : []) as T[] }
              if (sql.startsWith('SELECT body FROM weekly_totals WHERE week >=')) return { results: [...weekly.entries()].filter(([w]) => w >= String(v[0])).sort(([a], [b]) => a.localeCompare(b)).map(([, r]) => ({ body: r.body })) as T[] }
              if (sql.startsWith('SELECT COUNT(*) AS n FROM weekly_totals')) return { results: [{ n: weekly.size }] as T[] }
              if (sql.startsWith('SELECT week, COUNT(DISTINCT install)')) {
                const since = String(v[2])
                const by = new Map<string, { installs: Set<string>; live: number; history: number }>()
                for (const r of rows.values()) {
                  if (r.week < since) continue
                  const e = by.get(r.week) ?? { installs: new Set(), live: 0, history: 0 }
                  e.installs.add(r.install)
                  if (r.source === 'live') e.live++
                  else e.history++
                  by.set(r.week, e)
                }
                return { results: [...by.entries()].map(([week, e]) => ({ week, installs: e.installs.size, live: e.live, history: e.history })) as T[] }
              }
              if (sql.startsWith('SELECT body FROM contributions WHERE week >=')) return { results: [...rows.values()].filter((r) => r.week >= String(v[0])).sort((a, b) => b.week.localeCompare(a.week)).map((r) => ({ body: r.body })) as T[] }
              throw new Error(`unexpected: ${sql}`)
            },
            async run() {
              if (sql.startsWith('INSERT INTO contributions')) {
                const [install, week, source, body, received] = v as [string, string, string, string, number]
                rows.set(`${install}|${week}|${source}`, { install, week, source, body, received })
                return { meta: { changes: 1 } }
              }
              if (sql.startsWith('DELETE FROM contributions WHERE install = ?')) {
                let changes = 0
                for (const [k, r] of rows) if (r.install === v[0]) rows.delete(k), changes++
                return { meta: { changes } }
              }
              if (sql.startsWith('DELETE FROM contributions')) return { meta: { changes: 0 } }
              if (sql.startsWith('INSERT INTO weekly_totals')) {
                const [week, body, updated] = v as [string, string, number]
                weekly.set(week, { body, updated })
                return { meta: { changes: 1 } }
              }
              if (sql.startsWith('INSERT INTO approved')) {
                const [hash, defaults, at] = v as [string, string, number]
                approvedRow = { hash, defaults, at }
                return { meta: { changes: 1 } }
              }
              throw new Error(`unexpected: ${sql}`)
            },
          }
        },
      }
    },
  }
  return { db, rows, weekly, approved: () => approvedRow }
}

const env = (db: DB, extra: Record<string, unknown> = {}) => ({ DB: db, ADMIN_SECRET: ADMIN, READ_SECRET: READ, ...extra })

function contribution(i: number, bad = 1, week = isoWeek(Date.now())): Contribution {
  return {
    schema: 1,
    install: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
    week,
    version: '0.1.0',
    data: '2026-12-11',
    cats: { coding: { '0': { n: 10, good: 10 - bad, bad } } },
  }
}

function post(body: string, length: number | null = new TextEncoder().encode(body).length): Req {
  const headers: Record<string, string> = { 'content-type': 'application/json' }
  if (length !== null) headers['content-length'] = String(length)
  return new Req(`${BASE}/v1/contribute`, { method: 'POST', headers, body })
}

const get = (path: string, secret?: string) => new Req(`${BASE}${path}`, { headers: secret ? { authorization: `Bearer ${secret}` } : {} })

test('contribute: 204 stores the canonical contribution; a resend in the same week replaces it', async () => {
  const { db, rows } = fakeDB()
  const res = await worker.fetch(post(JSON.stringify({ ...contribution(1), note: 'dropped' })), env(db))
  expect(res.status).toBe(204)
  expect(rows.size).toBe(1)
  const stored = [...rows.values()][0]!
  expect(stored.body).not.toContain('note')
  expect(JSON.parse(stored.body).cats.coding['0'].bad).toBe(1)
  expect((await worker.fetch(post(JSON.stringify(contribution(1, 4))), env(db))).status).toBe(204)
  expect(rows.size).toBe(1)
  expect(JSON.parse([...rows.values()][0]!.body).cats.coding['0'].bad).toBe(4)
})

test('contribute: 413 too large or unsized, 400 bad JSON, 422 invalid', async () => {
  const { db, rows } = fakeDB()
  const ok = JSON.stringify(contribution(1))
  expect((await worker.fetch(post(ok, 40_000), env(db))).status).toBe(413)
  expect((await worker.fetch(post(ok, null), env(db))).status).toBe(413)
  expect((await worker.fetch(post(`${ok}${' '.repeat(33_000)}`, 100), env(db))).status).toBe(413)
  expect((await worker.fetch(post('{not json'), env(db))).status).toBe(400)
  expect((await worker.fetch(post(JSON.stringify({ ...contribution(1), install: 'me@example.com' })), env(db))).status).toBe(422)
  expect((await worker.fetch(post(JSON.stringify({ ...contribution(1), cats: { coding: { '0': { n: 1e9, good: 0, bad: 0 } } } })), env(db))).status).toBe(422)
  expect(rows.size).toBe(0)
})

test('defaults: the admin secret reads the live pool; none, a wrong one or a short one is refused', async () => {
  const { db } = fakeDB()
  for (let i = 0; i < 40; i++) await worker.fetch(post(JSON.stringify(contribution(i, 4))), env(db))
  expect((await worker.fetch(get('/v1/defaults'), env(db))).status).toBe(403)
  expect((await worker.fetch(get('/v1/defaults', 'x'.repeat(40)), env(db))).status).toBe(403)
  expect((await worker.fetch(get('/v1/defaults', `${ADMIN}x`), env(db))).status).toBe(403)
  const res = await worker.fetch(get('/v1/defaults', ADMIN), env(db))
  expect(res.status).toBe(200)
  expect(await (res as unknown as Res).json()).toMatchObject({ schema: 1, installs: 40, cats: { coding: { shift: 1, installs: 40 } } })
  // Secrets under 32 characters, or unset, open nothing.
  const short = 'short-secret'
  expect((await worker.fetch(get('/v1/defaults', short), env(db, { ADMIN_SECRET: short, READ_SECRET: undefined }))).status).toBe(403)
  expect((await worker.fetch(get('/v1/defaults', 'Bearer '), env(db, { ADMIN_SECRET: '', READ_SECRET: undefined }))).status).toBe(403)
})

test('F3-2: the read secret gets only owner-approved defaults, never the live pool', async () => {
  const { db, approved } = fakeDB()
  for (let i = 0; i < 40; i++) await worker.fetch(post(JSON.stringify(contribution(i, 4))), env(db))
  // Nothing approved yet: Pro keeps what it has.
  expect((await worker.fetch(get('/v1/defaults', READ), env(db))).status).toBe(404)
  const p = (await ((await worker.fetch(get('/v1/proposal', ADMIN), env(db))) as unknown as Res).json()) as { hash: string | null }
  expect(p.hash).toMatch(/^[0-9a-f]{64}$/)
  const approve = (secret: string, body: string) => worker.fetch(new Req(`${BASE}/v1/approve`, { method: 'POST', headers: { authorization: `Bearer ${secret}` }, body }), env(db))
  // Only the admin approves, only a well-formed hash, only the proposal as it stands now.
  expect((await approve(READ, JSON.stringify({ hash: p.hash }))).status).toBe(403)
  expect((await approve(ADMIN, 'not json')).status).toBe(400)
  expect((await approve(ADMIN, JSON.stringify({ hash: 'abc' }))).status).toBe(400)
  expect((await approve(ADMIN, JSON.stringify({ hash: '0'.repeat(64) }))).status).toBe(409)
  expect(approved()).toBeNull()
  expect((await approve(ADMIN, JSON.stringify({ hash: p.hash }))).status).toBe(204)
  const res = await worker.fetch(get('/v1/defaults', READ), env(db))
  expect(res.status).toBe(200)
  expect(await (res as unknown as Res).json()).toMatchObject({ schema: 1, installs: 40, cats: { coding: { shift: 1, installs: 40 } } })
  // A later flood moves the live pool; the read secret still gets what was approved.
  for (let i = 40; i < 400; i++) await worker.fetch(post(JSON.stringify(contribution(i, 0))), env(db))
  const live = (await ((await worker.fetch(get('/v1/defaults', ADMIN), env(db))) as unknown as Res).json()) as { installs: number }
  expect(live.installs).toBe(400)
  expect(await ((await worker.fetch(get('/v1/defaults', READ), env(db))) as unknown as Res).json()).toMatchObject({ installs: 40, cats: { coding: { shift: 1 } } })
})

test('F3-2: contributions are rate-limited per IP when the binding is set; a limiter error lets them through', async () => {
  const { db, rows } = fakeDB()
  const keys: string[] = []
  const limiter = (ok: boolean | 'throw') => ({
    async limit(o: { key: string }) {
      keys.push(o.key)
      if (ok === 'throw') throw new Error('limiter down')
      return { success: ok }
    },
  })
  const withIp = (i: number) => {
    const r = post(JSON.stringify(contribution(i)))
    ;(r.headers as any).m.set('cf-connecting-ip', '203.0.113.7')
    return r
  }
  expect((await worker.fetch(withIp(1), env(db, { RL_CONTRIBUTE: limiter(false) }))).status).toBe(429)
  expect(rows.size).toBe(0)
  expect((await worker.fetch(withIp(2), env(db, { RL_CONTRIBUTE: limiter(true) }))).status).toBe(204)
  expect((await worker.fetch(withIp(3), env(db, { RL_CONTRIBUTE: limiter('throw') }))).status).toBe(204)
  expect(keys).toEqual(['203.0.113.7', '203.0.113.7', '203.0.113.7'])
  // The IP is the limiter's key only: nothing stored carries it.
  expect([...rows.values()].some((r) => JSON.stringify(r).includes('203.0.113.7'))).toBe(false)
})

test('proposal: admin only; the read secret is refused', async () => {
  const { db } = fakeDB()
  expect((await worker.fetch(get('/v1/proposal'), env(db))).status).toBe(403)
  expect((await worker.fetch(get('/v1/proposal', READ), env(db))).status).toBe(403)
  expect((await worker.fetch(get('/v1/proposal', 'y'.repeat(40)), env(db))).status).toBe(403)
  const res = await worker.fetch(get('/v1/proposal', ADMIN), env(db))
  expect(res.status).toBe(200)
  expect(await (res as unknown as Res).json()).toMatchObject({ hash: null, changes: [] })
})

test('other routes and methods: 404', async () => {
  const { db } = fakeDB()
  expect((await worker.fetch(get('/v1/contribute'), env(db))).status).toBe(404)
  expect((await worker.fetch(new Req(`${BASE}/v1/defaults`, { method: 'POST', headers: { authorization: `Bearer ${ADMIN}` } }), env(db))).status).toBe(404)
  expect((await worker.fetch(get('/', ADMIN), env(db))).status).toBe(404)
})

test('contribute: only the current or previous week is accepted', async () => {
  const { db, rows } = fakeDB()
  const week = 7 * 86400_000
  for (const bad of ['9999-W99', '2000-W01', isoWeek(Date.now() - 2 * week), isoWeek(Date.now() + week)]) {
    expect((await worker.fetch(post(JSON.stringify(contribution(1, 1, bad))), env(db))).status).toBe(422)
  }
  expect(rows.size).toBe(0)
  expect((await worker.fetch(post(JSON.stringify(contribution(1, 1, isoWeek(Date.now() - week)))), env(db))).status).toBe(204)
  expect((await worker.fetch(post(JSON.stringify(contribution(1, 1))), env(db))).status).toBe(204)
  expect(rows.size).toBe(2)
})

// ---------------------------------------------------------------------------------------------
// Format 3: consent, evidence, history, weekly totals, stats

const WEEK_MS = 7 * 86400_000
const KEY = 'anthropic/claude-opus-5-5/high'
const iid = (i: number) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`

/** A format 3 contribution with a provider cell and a slice cell carrying evidence. */
function v3(i: number, over: Record<string, unknown> = {}, week = isoWeek(Date.now())): Contribution {
  const cell = { n: 10, good: 8, bad: 2, tok: { t1: 6, t2: 4 }, min: { m1: 10 }, chk: { pass: 5, fail: 1 }, com: 4, undo: 1, exp: 0, wk: { n: 6, good: 5, bad: 1 } }
  return { ...contribution(i, 1, week), format: 3, consent: 2, providers: { [KEY]: { coding: cell } }, slices: { 'claude-code': { [KEY]: { coding: cell } }, 'claude-code|typescript/small/tests': { [KEY]: { coding: cell } } }, ...over } as Contribution
}

const json = async (res: unknown) => (res as Res).json()

test('format 3: stored canonically with its evidence and consent; formats 1 and 2 are still accepted', async () => {
  const { db, rows } = fakeDB()
  expect((await worker.fetch(post(JSON.stringify({ ...v3(1), note: 'dropped' })), env(db))).status).toBe(204)
  const stored = JSON.parse([...rows.values()][0]!.body)
  expect(stored.consent).toBe(2)
  expect(stored.format).toBe(3)
  expect(stored.providers[KEY].coding).toEqual({ n: 10, good: 8, bad: 2, tok: { t1: 6, t2: 4 }, min: { m1: 10 }, chk: { pass: 5, fail: 1 }, com: 4, undo: 1, exp: 0, wk: { n: 6, good: 5, bad: 1 } })
  expect(JSON.stringify(stored)).not.toContain('note')
  expect([...rows.values()][0]!.source).toBe('live')
  expect((await worker.fetch(post(JSON.stringify({ ...contribution(2), format: 2 })), env(db))).status).toBe(204)
  expect((await worker.fetch(post(JSON.stringify(contribution(3))), env(db))).status).toBe(204)
  expect(rows.size).toBe(3)
})

test('format 3: every failure path is a 422, and nothing is stored', async () => {
  const { db, rows } = fakeDB()
  const withCell = (extra: Record<string, unknown>) => v3(1, { providers: { [KEY]: { coding: { n: 10, good: 8, bad: 2, ...extra } } }, slices: undefined })
  const { consent: _c, ...missingConsent } = v3(1)
  for (const bad of [
    withCell({ tok: { t7: 1 } }), // bad band key
    withCell({ min: { t0: 1 } }), // a token band in the minute field
    withCell({ tok: { t0: -1 } }), // negative count
    withCell({ exp: 1e9 }), // over the cap
    withCell({ chk: { pass: 1 } }),
    withCell({ wk: { n: 1, good: 1 } }), // a weekly count missing
    withCell({ wk: { n: 1, good: 1, bad: 0, extra: 1 } }), // an unknown key
    withCell({ wk: { n: 'x', good: 1, bad: 0 } }),
    withCell({ wk: { n: -1, good: 1, bad: 0 } }),
    withCell({ wk: { n: 31, good: 1, bad: 0 } }), // over the cap
    withCell({ wk: { n: Number.NaN, good: 1, bad: 0 } }),
    withCell({ wk: [1, 1, 0] }),
    withCell({ wk: 6 }),
    withCell({ wk: null }),
    { ...contribution(1), format: 2, providers: { [KEY]: { coding: { n: 1, good: 1, bad: 0, wk: { n: 1, good: 1, bad: 0 } } } } }, // weekly counts need format 3
    v3(1, { cats: { coding: { '0': { n: 1, good: 1, bad: 0, wk: { n: 1, good: 'a', bad: 0 } } } } }),
    missingConsent, // consent missing in format 3
    v3(1, { consent: 'yes' }),
    v3(1, { source: 'elsewhere' }),
    { ...contribution(1), format: 2, source: 'history' }, // history needs format 3
    { ...contribution(1), format: 2, providers: { [KEY]: { coding: { n: 1, good: 1, bad: 0, tok: { t0: 1 } } } } }, // evidence needs format 3
  ]) expect((await worker.fetch(post(JSON.stringify(bad)), env(db))).status).toBe(422)
  expect(rows.size).toBe(0)
  // Too large: 413, as before, for a format 3 body too.
  const ok = JSON.stringify(v3(1))
  expect((await worker.fetch(post(`${ok}${' '.repeat(33_000)}`, 100), env(db))).status).toBe(413)
  expect((await worker.fetch(post(ok, 40_000), env(db))).status).toBe(413)
  // An unknown model is dropped, not refused, as before.
  const res = await worker.fetch(post(JSON.stringify(v3(1, { providers: { 'nobody/nothing/high': { coding: { n: 1, good: 1, bad: 0 } }, [KEY]: { coding: { n: 1, good: 1, bad: 0 } } } }))), env(db))
  expect(res.status).toBe(204)
  expect(Object.keys(JSON.parse([...rows.values()][0]!.body).providers)).toEqual([KEY])
})

test('history: only the last 12 full weeks, kept apart from live, never moving the live defaults', async () => {
  const { db, rows } = fakeDB()
  const hist = (i: number, weeksAgo: number) => v3(i, { source: 'history' }, isoWeek(Date.now() - weeksAgo * WEEK_MS))
  for (const tooOld of [13, 20, 60]) expect((await worker.fetch(post(JSON.stringify(hist(1, tooOld))), env(db))).status).toBe(422)
  expect((await worker.fetch(post(JSON.stringify(hist(1, 0))), env(db))).status).toBe(422) // this week is live, not history
  expect((await worker.fetch(post(JSON.stringify({ ...hist(1, 1), week: '9999-W99' })), env(db))).status).toBe(422)
  expect(rows.size).toBe(0)
  for (const ok of [1, 2, 12]) expect((await worker.fetch(post(JSON.stringify(hist(1, ok))), env(db))).status).toBe(204)
  expect(rows.size).toBe(3)
  expect([...rows.values()].every((r) => r.source === 'history')).toBe(true)
  // A live contribution for the same week is its own row; a resend replaces its own source only.
  expect((await worker.fetch(post(JSON.stringify(v3(1, {}, isoWeek(Date.now() - WEEK_MS)))), env(db))).status).toBe(204)
  expect((await worker.fetch(post(JSON.stringify(hist(1, 1))), env(db))).status).toBe(204)
  expect(rows.size).toBe(4)
  // 40 history contributions that would push a default up leave the live pool untouched.
  const live = fakeDB()
  for (let i = 0; i < 40; i++) await worker.fetch(post(JSON.stringify({ ...v3(i, { source: 'history' }, isoWeek(Date.now() - WEEK_MS)), cats: { coding: { '0': { n: 10, good: 5, bad: 5 } } } })), env(live.db))
  expect(live.rows.size).toBe(40)
  const d = await json(await worker.fetch(get('/v1/defaults', ADMIN), env(live.db)))
  expect(d).toMatchObject({ installs: 0, cats: {} })
})

/** Puts contributions straight into a week (the worker only accepts the current and the last). */
function seed(rows: Map<string, any>, week: string, installs: number[], over: (i: number) => Record<string, unknown> = () => ({}), source = 'live') {
  for (const i of installs) {
    const c = canonicalOf(v3(i, { week, ...(source === 'history' ? { source: 'history' } : {}), ...over(i) }, week))
    rows.set(`${iid(i)}|${week}|${source}`, { install: iid(i), week, source, body: JSON.stringify(c), received: Date.now() })
  }
}
const canonicalOf = (c: Contribution) => JSON.parse(JSON.stringify(c))
const range = (from: number, n: number) => Array.from({ length: n }, (_, i) => from + i)

test('weekly totals: the scheduled job keeps cells of 10+ installs, marks 30+ as publishable, never keeps smaller ones', async () => {
  const { db, rows, weekly } = fakeDB()
  const w = isoWeek(Date.now() - WEEK_MS)
  seed(rows, w, range(1, 35)) // 35 installs, all in the same cells
  seed(rows, w, range(100, 9), () => ({ providers: { 'anthropic/claude-sonnet-5-5/high': { coding: { n: 5, good: 5, bad: 0, wk: { n: 5, good: 5, bad: 0 } } } }, slices: undefined })) // 9 installs: left out
  seed(rows, w, range(200, 12), () => ({ providers: { 'anthropic/claude-haiku-5-5/high': { coding: { n: 5, good: 4, bad: 1, wk: { n: 5, good: 4, bad: 1 } } } }, slices: undefined })) // 12: kept, not publishable
  const promises: Promise<unknown>[] = []
  await worker.scheduled(undefined, env(db), { waitUntil: (p) => void promises.push(p) })
  await Promise.all(promises)
  expect([...weekly.keys()]).toEqual([w])
  const total = JSON.parse(weekly.get(w)!.body)
  expect(total.schema).toBe(1)
  expect(total.week).toBe(w)
  expect(total.installs).toBe(56)
  const opus = total.cells.filter((c: any) => c.model === KEY)
  expect(opus).toHaveLength(3) // all (null, null), the tool, the tool and bucket
  const all = opus.find((c: any) => c.tool === null)
  expect(all).toMatchObject({ tool: null, bucket: null, category: 'coding', source: 'live', installs: 35, pub: true, n: 210, good: 175, bad: 35, tok: { t1: 210, t2: 140 }, min: { m1: 350 }, chk: { pass: 175, fail: 35 }, com: 140, undo: 35 })
  expect(all.exp).toBe(0) // a sum of zeros is kept as 0
  expect(opus.map((c: any) => [c.tool, c.bucket]).sort()).toEqual([['claude-code', 'typescript/small/tests'], ['claude-code', null], [null, null]].sort())
  expect(total.cells.some((c: any) => c.model === 'anthropic/claude-sonnet-5-5/high')).toBe(false)
  const haiku = total.cells.find((c: any) => c.model === 'anthropic/claude-haiku-5-5/high')
  expect(haiku).toMatchObject({ installs: 12, pub: false })
  // Every kept cell has at least 10 installs.
  expect(total.cells.every((c: any) => c.installs >= 10)).toBe(true)
})

test('weekly totals: n, good and bad are the weekly counts (wk); formats 1 and 2 and cells without wk are left out', async () => {
  const { db, rows, weekly } = fakeDB()
  const w = isoWeek(Date.now() - WEEK_MS)
  // 12 installs with wk (cumulative n is 10, the weekly count 4), plus 30 format 2 installs and 5 format 3 cells without wk: all left out.
  const cell = (wk?: { n: number; good: number; bad: number }) => ({ n: 10, good: 8, bad: 2, tok: { t1: 4 }, ...(wk ? { wk } : {}) })
  seed(rows, w, range(1, 12), () => ({ providers: { [KEY]: { coding: cell({ n: 4, good: 3, bad: 1 }) } }, slices: undefined }))
  seed(rows, w, range(100, 30), () => ({ format: 2, consent: undefined, providers: { [KEY]: { coding: { n: 10, good: 8, bad: 2 } } }, slices: undefined }))
  seed(rows, w, range(200, 5), () => ({ providers: { [KEY]: { coding: cell() } }, slices: undefined }))
  const promises: Promise<unknown>[] = []
  await worker.scheduled(undefined, env(db), { waitUntil: (p) => void promises.push(p) })
  await Promise.all(promises)
  const total = JSON.parse(weekly.get(w)!.body)
  expect(total.installs).toBe(12)
  expect(total.cells).toHaveLength(1)
  expect(total.cells[0]).toMatchObject({ installs: 12, n: 48, good: 36, bad: 12, tok: { t1: 48 } })
})

test('weekly totals: contributions shared under the earlier consent (version 1) never enter the research archive', async () => {
  const { db, rows, weekly } = fakeDB()
  const w = isoWeek(Date.now() - WEEK_MS)
  const cell = { n: 4, good: 3, bad: 1, wk: { n: 4, good: 3, bad: 1 } }
  seed(rows, w, range(1, 12), () => ({ providers: { [KEY]: { coding: cell } }, slices: undefined }))
  seed(rows, w, range(100, 40), () => ({ consent: 1, providers: { [KEY]: { coding: cell } }, slices: undefined }))
  const promises: Promise<unknown>[] = []
  await worker.scheduled(undefined, env(db), { waitUntil: (p) => void promises.push(p) })
  await Promise.all(promises)
  const total = JSON.parse(weekly.get(w)!.body)
  expect(total.installs).toBe(12)
  expect(total.cells).toHaveLength(1)
  expect(total.cells[0]).toMatchObject({ installs: 12, pub: false, n: 48 })
})

test('weekly totals: history is its own cell; a rerun is the same; cells survive their raw rows; archived weeks are not deleted', async () => {
  const { db, rows, weekly } = fakeDB()
  const w = isoWeek(Date.now() - 5 * WEEK_MS)
  seed(rows, w, range(1, 11))
  seed(rows, w, range(1, 11), () => ({}), 'history')
  const run = async () => {
    const promises: Promise<unknown>[] = []
    await worker.scheduled(undefined, env(db), { waitUntil: (p) => void promises.push(p) })
    await Promise.all(promises)
  }
  await run()
  const first = weekly.get(w)!.body
  const total = JSON.parse(first)
  expect(total.cells.filter((c: any) => c.source === 'history')).toHaveLength(3)
  expect(total.cells.filter((c: any) => c.source === 'live')).toHaveLength(3)
  expect(total.installs).toBe(11) // live installs only
  await run()
  expect(weekly.get(w)!.body).toBe(first)
  // The live rows are deleted by retention later; the history rows stay: the live cells are kept.
  for (const [k, r] of [...rows]) if (r.source === 'live') rows.delete(k)
  await run()
  const after = JSON.parse(weekly.get(w)!.body)
  expect(after.cells.filter((c: any) => c.source === 'live')).toHaveLength(3)
  expect(after.installs).toBe(11)
  // All raw rows gone: the archived week stays.
  rows.clear()
  await run()
  expect(JSON.parse(weekly.get(w)!.body).cells).toHaveLength(6)
})

test('GET /v1/weekly: admin only, oldest first, from a week on; a bad from is 400', async () => {
  const { db, rows } = fakeDB()
  for (const n of [3, 1, 2]) seed(rows, isoWeek(Date.now() - n * WEEK_MS), range(1, 10))
  const promises: Promise<unknown>[] = []
  await worker.scheduled(undefined, env(db), { waitUntil: (p) => void promises.push(p) })
  await Promise.all(promises)
  expect((await worker.fetch(get('/v1/weekly'), env(db))).status).toBe(403)
  expect((await worker.fetch(get('/v1/weekly', READ), env(db))).status).toBe(403) // the read secret is for defaults and stats only
  expect((await worker.fetch(get('/v1/weekly', 'z'.repeat(40)), env(db))).status).toBe(403)
  expect((await worker.fetch(get('/v1/weekly', `${ADMIN}x`), env(db))).status).toBe(403)
  const res = (await json(await worker.fetch(get('/v1/weekly', ADMIN), env(db)))) as { schema: number; weeks: { week: string; cells: { installs: number; pub: boolean }[] }[] }
  expect(res.schema).toBe(1)
  expect(res.weeks.map((x) => x.week)).toEqual([3, 2, 1].map((n) => isoWeek(Date.now() - n * WEEK_MS)))
  expect(res.weeks[0]!.cells.every((c) => c.installs >= 10 && c.pub === false)).toBe(true)
  const from = (await json(await worker.fetch(get(`/v1/weekly?from=${isoWeek(Date.now() - 2 * WEEK_MS)}`, ADMIN), env(db)))) as { weeks: unknown[] }
  expect(from.weeks).toHaveLength(2)
  expect((await worker.fetch(get('/v1/weekly?from=last-week', ADMIN), env(db))).status).toBe(400)
  expect(((await json(await worker.fetch(get('/v1/weekly?from=2099-W01', ADMIN), env(db)))) as { weeks: unknown[] }).weeks).toEqual([])
})

test('GET /v1/stats: read or admin secret; weeks, models, tools and consent versions from the raw data', async () => {
  const { db, rows, weekly } = fakeDB()
  const w1 = isoWeek(Date.now() - WEEK_MS)
  const w0 = isoWeek(Date.now())
  seed(rows, w0, range(1, 5))
  seed(rows, w1, range(1, 8))
  seed(rows, w1, range(1, 3), () => ({}), 'history')
  seed(rows, isoWeek(Date.now() - 6 * WEEK_MS), range(50, 4), () => ({ consent: 1, slices: undefined })) // older than 4 weeks: not in consent, models or tools
  weekly.set('2026-W01', { body: '{}', updated: 1 })
  expect((await worker.fetch(get('/v1/stats'), env(db))).status).toBe(403)
  expect((await worker.fetch(get('/v1/stats', 'q'.repeat(40)), env(db))).status).toBe(403)
  expect((await worker.fetch(get('/v1/stats', `${READ}x`), env(db))).status).toBe(403)
  expect((await worker.fetch(get('/v1/stats', READ), env(db))).status).toBe(200)
  const s = (await json(await worker.fetch(get('/v1/stats', ADMIN), env(db)))) as any
  expect(s.schema).toBe(1)
  expect(new Date(s.generated).toString()).not.toBe('Invalid Date')
  expect(s.weeks).toHaveLength(12)
  expect(s.weeks[11]).toEqual({ week: w0, installs: 5, contributions: 5, history: 0 })
  expect(s.weeks[10]).toEqual({ week: w1, installs: 8, contributions: 8, history: 3 })
  expect(s.weeks[0]).toEqual({ week: isoWeek(Date.now() - 11 * WEEK_MS), installs: 0, contributions: 0, history: 0 })
  expect(s.weeks[5]).toEqual({ week: isoWeek(Date.now() - 6 * WEEK_MS), installs: 4, contributions: 4, history: 0 })
  expect(s.weeksArchived).toBe(1)
  expect(s.models).toBe(1)
  expect(s.tools).toBe(1)
  // Each install once, under its latest week's consent version, in the last 4 weeks.
  expect(s.consent).toEqual({ '2': 8 })
  // Stats do not change what the pool holds, and the live defaults are unaffected by history.
  expect(rows.size).toBe(5 + 8 + 3 + 4)
})

test('end to end: a history body from the real client builder is accepted, stored as history, kept out of the live defaults, and pooled with source history from 10 installs', async () => {
  const { db, rows, weekly } = fakeDB()
  const now = Date.now()
  const week = historyWeeks(now)[2]!.week // three weeks ago
  const task = (over: Partial<ReplayTask> = {}): ReplayTask => ({ week, startedAt: now - 21 * 86400_000, endedAt: now - 21 * 86400_000 + 600_000, minutes: 12, category: 'coding', size: 'medium', short: false, requests: 12, tokens: { input: 1000, output: 2000, cacheRead: 30_000, cacheWrite: 0 }, ran: { tier: 'opus', effort: 'high' }, model: 'claude-opus-5-5', ranMix: { 'opus high': 12 }, pick: { tier: 'opus', effort: 'high' }, direction: 0, usdRan: 1, usdPick: 1, unpriced: 0, outcome: 'good', signals: { negative: 0, positive: 1, committed: true, reverted: false, checksPassedAtEnd: true, approved: false, escalations: 0 }, ...over })
  const tasks = [task(), task(), task({ outcome: 'bad' })].map((t) => ({ task: t, here: true }))
  const bodyFor = (i: number) => {
    const d = buildHistory(tasks, { install: iid(i), version: '0.3.1', data: '2026-12-11', consent: 2, now, codebase: 'typescript/small/tests', rand: () => 0.5 })
    expect(d.bodies).toHaveLength(1)
    return d.bodies[0]!
  }
  // One install first: accepted, stored as a history row, its week and install as sent.
  expect((await worker.fetch(post(JSON.stringify(bodyFor(1))), env(db))).status).toBe(204)
  expect(rows.size).toBe(1)
  const row = [...rows.values()][0]!
  expect(row.source).toBe('history')
  expect(row.week).toBe(week)
  const stored = JSON.parse(row.body)
  expect(stored).toMatchObject({ format: 3, source: 'history', consent: 2 })
  expect(stored.providers[KEY].coding.wk).toEqual({ n: 3, good: 2, bad: 1 })
  // A resend of the same week replaces it (one row per install, week and source).
  expect((await worker.fetch(post(JSON.stringify(bodyFor(1))), env(db))).status).toBe(204)
  expect(rows.size).toBe(1)
  // Nine more installs: ten in all.
  for (let i = 2; i <= 10; i++) expect((await worker.fetch(post(JSON.stringify(bodyFor(i))), env(db))).status).toBe(204)
  expect(rows.size).toBe(10)
  // Kept out of the live defaults.
  const d = await json(await worker.fetch(get('/v1/defaults', ADMIN), env(db)))
  expect(d).toMatchObject({ installs: 0, cats: {} })
  // The weekly job pools it as its own history cells, with the weekly counts as n, good and bad.
  const promises: Promise<unknown>[] = []
  await worker.scheduled(undefined, env(db), { waitUntil: (p) => void promises.push(p) })
  await Promise.all(promises)
  const total = JSON.parse(weekly.get(week)!.body)
  expect(total.installs).toBe(0) // live installs only
  const cells = total.cells.filter((c: any) => c.model === KEY)
  expect(cells.every((c: any) => c.source === 'history')).toBe(true)
  expect(cells).toHaveLength(3) // all, claude-code, claude-code in this codebase bucket
  const all = cells.find((c: any) => c.tool === null)
  expect(all).toMatchObject({ source: 'history', installs: 10, pub: false, category: 'coding', n: 30, good: 20, bad: 10, chk: { pass: 30, fail: 0 }, com: 30 })
  // Nine installs would not have been kept.
  const small = fakeDB()
  for (let i = 1; i <= 9; i++) await worker.fetch(post(JSON.stringify(bodyFor(i))), env(small.db))
  const p2: Promise<unknown>[] = []
  await worker.scheduled(undefined, env(small.db), { waitUntil: (p) => void p2.push(p) })
  await Promise.all(p2)
  expect(JSON.parse(small.weekly.get(week)!.body).cells).toEqual([])
})

// Route picks (format 3 `picks`): accepted only strictly, pooled into the weekly totals with the same
// installs rule, never into the defaults.

const PICKS = { agy: { 'openai/gpt-6.2-sol/high': { coding: 4 } }, kiro: { [KEY]: { review: 2 } } }

test('picks: a good body is stored with its picks; a bad one is refused and nothing is stored', async () => {
  const { db, rows } = fakeDB()
  expect((await worker.fetch(post(JSON.stringify(v3(1, { picks: PICKS }))), env(db))).status).toBe(204)
  expect(JSON.parse([...rows.values()][0]!.body).picks).toEqual(PICKS)
  // A newer plugin's tool, model or kind of work in picks is dropped, the rest kept.
  expect((await worker.fetch(post(JSON.stringify(v3(2, { picks: { ...PICKS, zed: { [KEY]: { coding: 1 } }, agy: { ...PICKS.agy, [KEY]: { ...PICKS.agy?.[KEY], gardening: 1 } } } }))), env(db))).status).toBe(204)
  expect(rows.size).toBe(2)
  expect(JSON.parse(rows.get(`${iid(2)}|${isoWeek(Date.now())}|live`)!.body).picks).toEqual(PICKS)
  for (const picks of [{ agy: { [KEY]: { coding: 31 } } }, { agy: { [KEY]: { coding: 0 } } }, { agy: { [KEY]: { coding: 'many' } } }, ['agy'], 'agy']) {
    expect((await worker.fetch(post(JSON.stringify(v3(3, { picks }))), env(db))).status).toBe(422)
  }
  expect((await worker.fetch(post(JSON.stringify({ ...contribution(4), format: 2, picks: PICKS })), env(db))).status).toBe(422)
  expect(rows.size).toBe(2)
})

test('picks: pooled into the weekly totals from 10 installs, publishable from 30; never into the defaults', async () => {
  const { db, rows, weekly } = fakeDB()
  const w = isoWeek(Date.now() - WEEK_MS)
  seed(rows, w, range(1, 31), () => ({ picks: PICKS }))
  seed(rows, w, range(100, 9), () => ({ picks: { opencode: { [KEY]: { coding: 5 } } } })) // 9 installs: left out
  seed(rows, w, range(200, 3), () => ({ consent: 1, picks: { agy: { 'openai/gpt-6.2-sol/high': { coding: 30 } } } })) // an older consent: not research
  seed(rows, w, range(300, 10), () => ({ picks: { cline: { [KEY]: { debugging: 1.5 } } } }))
  const promises: Promise<unknown>[] = []
  await worker.scheduled(undefined, env(db), { waitUntil: (p) => void promises.push(p) })
  await Promise.all(promises)
  const total = JSON.parse(weekly.get(w)!.body)
  expect(total.picks).toEqual([
    { tool: 'agy', model: 'openai/gpt-6.2-sol/high', category: 'coding', n: 124, installs: 31, pub: true },
    { tool: 'cline', model: KEY, category: 'debugging', n: 15, installs: 10, pub: false },
    { tool: 'kiro', model: KEY, category: 'review', n: 62, installs: 31, pub: true },
  ])
  // The pooled defaults do not know picks exist.
  const defaults = await json(await worker.fetch(get('/v1/defaults', ADMIN), env(db)))
  expect(defaults.installs).toBeGreaterThan(0)
  expect(JSON.stringify(defaults)).not.toContain('picks')
})

test('picks: a later pooling keeps stored pick totals the fresh pool no longer has', () => {
  const old = { schema: 1 as const, week: '2026-W40', installs: 40, cells: [], picks: [{ tool: 'kiro', model: KEY, category: 'coding', installs: 30, pub: true, n: 90 }] }
  const fresh = weeklyTotals('2026-W40', [])
  expect(fresh.picks).toBe(undefined)
  expect(mergeTotals(old, fresh).picks).toEqual(old.picks)
  const both = mergeTotals(old, { ...fresh, picks: [{ tool: 'agy', model: KEY, category: 'coding', installs: 12, pub: false, n: 20 }, { tool: 'kiro', model: KEY, category: 'coding', installs: 31, pub: true, n: 95 }] })
  expect(both.picks!.map((p) => [p.tool, p.n])).toEqual([['agy', 20], ['kiro', 95]])
})

// Deletion requests: POST /v1/admin/forget deletes one install's raw rows; the weekly totals stay.

const forget = (body: string, secret?: string) => new Req(`${BASE}/v1/admin/forget`, { method: 'POST', headers: { 'content-type': 'application/json', ...(secret ? { authorization: `Bearer ${secret}` } : {}) }, body })

test('forget: admin only; a bad id is 400; an unknown id deletes nothing', async () => {
  const { db, rows } = fakeDB()
  seed(rows, isoWeek(Date.now()), [1, 2])
  const body = JSON.stringify({ install: iid(1) })
  for (const secret of [undefined, READ, 'x'.repeat(40), `${ADMIN}x`]) expect((await worker.fetch(forget(body, secret), env(db))).status).toBe(403)
  // A short admin secret never authorises anything.
  const short = 'short-secret'
  expect((await worker.fetch(forget(body, short), env(db, { ADMIN_SECRET: short }))).status).toBe(403)
  for (const bad of ['{nope', JSON.stringify({}), JSON.stringify({ install: 42 }), JSON.stringify({ install: iid(1).toUpperCase().replace(/0/g, 'A') }), JSON.stringify({ install: `${iid(1)} OR 1=1` }), JSON.stringify({ install: '%' }), JSON.stringify({ install: '0'.repeat(36) }), JSON.stringify([iid(1)])]) {
    expect((await worker.fetch(forget(bad, ADMIN), env(db))).status).toBe(400)
  }
  expect(rows.size).toBe(2)
  const none = await worker.fetch(forget(JSON.stringify({ install: iid(999) }), ADMIN), env(db))
  expect(none.status).toBe(200)
  expect(await json(none)).toEqual({ deleted: 0 })
  expect(rows.size).toBe(2)
  // GET is not the forget route.
  expect((await worker.fetch(get('/v1/admin/forget', ADMIN), env(db))).status).toBe(404)
})

test('forget: deletes only that install\'s raw rows, live and history; the weekly totals stay', async () => {
  const { db, rows, weekly } = fakeDB()
  const w = isoWeek(Date.now() - WEEK_MS)
  seed(rows, w, range(1, 12))
  seed(rows, isoWeek(Date.now() - 3 * WEEK_MS), [1, 2], () => ({}), 'history')
  const promises: Promise<unknown>[] = []
  await worker.scheduled(undefined, env(db), { waitUntil: (p) => void promises.push(p) })
  await Promise.all(promises)
  const before = weekly.get(w)!.body
  expect(rows.size).toBe(14)
  const res = await worker.fetch(forget(JSON.stringify({ install: iid(1) }), ADMIN), env(db))
  expect(await json(res)).toEqual({ deleted: 2 })
  expect(rows.size).toBe(12)
  expect([...rows.values()].some((r) => r.install === iid(1))).toBe(false)
  expect([...rows.values()].filter((r) => r.install === iid(2)).length).toBe(2)
  expect(weekly.get(w)!.body).toBe(before)
  // Asked again: nothing left.
  expect(await json(await worker.fetch(forget(JSON.stringify({ install: iid(1) }), ADMIN), env(db)))).toEqual({ deleted: 0 })
  expect(validForgetId(iid(1))).toBe(true)
  expect(validForgetId('not-an-id')).toBe(false)
})
