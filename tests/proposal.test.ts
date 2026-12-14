import { expect, test } from 'claude-code/testing'
import { type CommunityDefaults, type Contribution, defaultChanges } from '../core/community'
import { checkProposal, type DB, type Mailer, POOL_LIMIT, pooled, proposal, proposalHash, proposalMail } from '../community-server/proposal'

const NOW = Date.parse('2026-12-14T08:00:00Z')

/** Just enough of D1 for the service's statements. */
function fakeDB(contribs: Contribution[]) {
  const proposals = new Map<string, number>()
  const db: DB = {
    prepare(sql: string) {
      return {
        bind(...v: unknown[]) {
          return {
            async all<T>() {
              if (sql.startsWith('SELECT body FROM contributions')) return { results: contribs.map((c) => ({ body: JSON.stringify(c) })) as T[] }
              throw new Error(`unexpected: ${sql}`)
            },
            async run() {
              if (sql.startsWith('DELETE FROM contributions')) return { meta: { changes: 0 } }
              if (sql.startsWith('INSERT INTO proposals')) {
                if (proposals.has(String(v[0]))) return { meta: { changes: 0 } }
                proposals.set(String(v[0]), Number(v[1]))
                return { meta: { changes: 1 } }
              }
              if (sql.startsWith('DELETE FROM proposals')) return { meta: { changes: Number(proposals.delete(String(v[0]))) } }
              throw new Error(`unexpected: ${sql}`)
            },
          }
        },
      }
    },
  }
  return { db, proposals }
}

function fakeMailer(fail = false) {
  const sent: { to: string; subject: string; text: string; from: string }[] = []
  const mailer: Mailer = {
    async send(m) {
      if (fail) throw new Error('mail down')
      sent.push({ to: m.to, subject: m.subject, text: m.text, from: m.from.email })
    },
  }
  return { mailer, sent }
}

/** `installs` contributions whose default start goes wrong at `badRate` for coding. */
function installs(count: number, tasksEach: number, badRate: number): Contribution[] {
  return Array.from({ length: count }, (_, i) => ({
    schema: 1,
    install: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
    week: '2026-W50',
    version: '0.1.0',
    data: '2026-12-11',
    cats: { coding: { '0': { n: tasksEach, good: tasksEach * (1 - badRate), bad: tasksEach * badRate } } },
  }))
}

const OWNER = 'hello@modelmancer.dev' // the only address the repo may name

test('proposal: nothing below the minimum installs or tasks, so no email', async () => {
  const { db, proposals } = fakeDB(installs(29, 20, 0.5)) // 29 installs: one short of the minimum
  const { mailer, sent } = fakeMailer()
  expect(await checkProposal({ DB: db, EMAIL: mailer, OWNER_EMAIL: OWNER }, NOW, null)).toBe('unchanged')
  const few = fakeDB(installs(40, 4, 0.5)) // 40 installs but 160 tasks, under 200 (after trimming)
  expect(await checkProposal({ DB: few.db, EMAIL: mailer, OWNER_EMAIL: OWNER }, NOW, null)).toBe('unchanged')
  expect(sent.length).toBe(0)
  expect(proposals.size).toBe(0)
})

test('proposal: a change the pooled data supports sends one plain email', async () => {
  const { db, proposals } = fakeDB(installs(40, 20, 0.5))
  const { mailer, sent } = fakeMailer()
  expect(await checkProposal({ DB: db, EMAIL: mailer, OWNER_EMAIL: OWNER }, NOW, null)).toBe('sent')
  expect(sent.length).toBe(1)
  expect(sent[0]!.to).toBe(OWNER)
  expect(sent[0]!.from).toBe('hello@modelmancer.dev')
  expect(sent[0]!.subject).toBe('ModelMancer: 1 community default could change')
  expect(sent[0]!.text).toContain('- coding: start at 1 level higher instead of the default level (shift 0 to 1)')
  expect(sent[0]!.text).toContain('from 40 installs')
  expect(sent[0]!.text).toContain('/v1/proposal')
  expect(sent[0]!.text).not.toContain('00000000-') // no install ids
  expect(proposals.size).toBe(1)
})

test('proposal: the same proposal is emailed once, even with new counts', async () => {
  const { db } = fakeDB(installs(40, 20, 0.5))
  const { mailer, sent } = fakeMailer()
  const env = { DB: db, EMAIL: mailer, OWNER_EMAIL: OWNER }
  expect(await checkProposal(env, NOW, null)).toBe('sent')
  expect(await checkProposal(env, NOW + 7 * 86400_000, null)).toBe('already-sent')
  expect(sent.length).toBe(1)
  // Already shipped: no proposal at all.
  const shipped: CommunityDefaults = { schema: 1, generated: '2026-12-01', installs: 40, cats: { coding: { shift: 1, tasks: 800, installs: 40 } } }
  expect(await checkProposal(env, NOW, shipped)).toBe('unchanged')
})

test('proposal: a missing secret or binding skips without claiming; a failed send retries', async () => {
  const { db, proposals } = fakeDB(installs(40, 20, 0.5))
  const { mailer, sent } = fakeMailer()
  expect(await checkProposal({ DB: db, EMAIL: mailer }, NOW, null)).toBe('not-configured')
  expect(await checkProposal({ DB: db, OWNER_EMAIL: OWNER }, NOW, null)).toBe('not-configured')
  expect(proposals.size).toBe(0)
  expect(await checkProposal({ DB: db, EMAIL: fakeMailer(true).mailer, OWNER_EMAIL: OWNER }, NOW, null)).toBe('failed')
  expect(proposals.size).toBe(0)
  expect(await checkProposal({ DB: db, EMAIL: mailer, OWNER_EMAIL: OWNER }, NOW, null)).toBe('sent')
  expect(sent.length).toBe(1)
})

test('proposal: changes, hash and mail text', async () => {
  const shipped: CommunityDefaults = { schema: 1, generated: '2026-12-01', installs: 50, cats: { coding: { shift: 1, tasks: 900, installs: 50 }, writing: { shift: -1, tasks: 300, installs: 31 } } }
  const pooled: CommunityDefaults = { schema: 1, generated: '2026-12-14', installs: 60, cats: { coding: { shift: 1, tasks: 950, installs: 55 }, review: { shift: 0, tasks: 400, installs: 40 }, research: { shift: -1, tasks: 410, installs: 41 } } }
  // writing dropped below the thresholds: not a change; review at 0 equals the implicit 0.
  const changes = defaultChanges(pooled, shipped)
  expect(changes).toEqual([{ category: 'research', from: 0, to: -1, tasks: 410, installs: 41 }])
  const h = await proposalHash(changes)
  expect(h).toMatch(/^[0-9a-f]{64}$/)
  expect(await proposalHash([{ ...changes[0]!, tasks: 999 }])).toBe(h)
  const mail = proposalMail({ hash: h, changes, defaults: pooled, free: pooled, shipped: '2026-12-01' })
  expect(mail.text).toContain('research: start at 1 level lower instead of the default level')
  expect(mail.text).toContain('paste its "free" object')
  expect(mail.text).toContain('generated 2026-12-01')
  const { db } = fakeDB(installs(40, 20, 0.5))
  const p = await proposal(db, NOW, null)
  expect(p.changes.map((c) => c.category)).toEqual(['coding'])
  expect(p.free).toEqual(p.defaults) // nothing cut by codebase type here: the same
})

test('pooling reads a bounded number of rows, newest first', async () => {
  const many = installs(POOL_LIMIT + 5, 10, 0.1)
  const reads: unknown[][] = []
  const db: DB = {
    prepare(sql: string) {
      return {
        bind(...v: unknown[]) {
          return {
            async all<T>() {
              reads.push(v)
              // As SQLite would: a LIMIT bound last caps the rows.
              const limit = /LIMIT \?\s*$/.test(sql) ? Number(v.at(-1)) : Infinity
              return { results: many.slice(0, limit).map((c) => ({ body: JSON.stringify(c) })) as T[] }
            },
            async run() {
              return { meta: { changes: 0 } }
            },
          }
        },
      }
    },
  }
  const d = await pooled(db, NOW)
  expect(d.installs).toBe(POOL_LIMIT)
  expect(reads).toEqual([[NOW - 8 * 7 * 86400_000, POOL_LIMIT]])
  // Under the bound, the result is the same as before.
  const few = fakeDB(installs(40, 20, 0.5))
  expect((await pooled(few.db, NOW)).cats.coding).toMatchObject({ shift: 1, installs: 40, tasks: 640 })
})
