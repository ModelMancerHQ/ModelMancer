// ModelMancer community service: receives opt-in weekly contributions and pools them.
// A Cloudflare Worker with a D1 database. It stores exactly the validated contribution, nothing
// else: no IP addresses, no headers, no cookies. Pooled defaults are reviewed by a maintainer
// and shipped in a release (core/community-defaults.ts); the free plugin never downloads them at
// runtime. ModelMancer Pro's license server may read them weekly with READ_SECRET, and then gets
// only the defaults of a proposal the owner approved, never the live pool.
//
//   POST /v1/contribute   a Contribution (see core/community.ts)          → 204 (rate-limited per IP
//                         when the RL_CONTRIBUTE binding exists; the IP is never stored)
//   GET  /v1/defaults     Authorization: Bearer <ADMIN_SECRET> → the live pooled CommunityDefaults
//                         Authorization: Bearer <READ_SECRET>  → the approved defaults, 404 if none
//   GET  /v1/proposal     Authorization: Bearer <ADMIN_SECRET> → what would change against the
//                         shipped defaults (proposal.ts)
//   POST /v1/approve      Authorization: Bearer <ADMIN_SECRET>, {"hash": "<proposal hash>"} →
//                         204; 409 if the pool has moved on since that proposal
//   GET  /v1/weekly[?from=YYYY-Www]  Authorization: Bearer <ADMIN_SECRET> → the weekly totals kept
//                         for research, oldest first (weekly.ts)
//   GET  /v1/stats        Authorization: Bearer <READ_SECRET or ADMIN_SECRET> → counts of how much
//                         data comes in (weekly.ts `stats`)
//   POST /v1/admin/forget Authorization: Bearer <ADMIN_SECRET>, {"install": "<install id>"} →
//                         {"deleted": n}: deletes every raw contribution of that install (live and
//                         history), for a deletion request. The weekly totals stay: they are
//                         anonymous sums of 10+ installs and cannot be split. Logs only the count.
//   scheduled (weekly)    pools each week with raw contributions into weekly_totals (weekly.ts), then
//                         emails OWNER_EMAIL once per distinct proposal (proposal.ts)
//
// Retention: raw contributions older than 26 weeks are deleted on each aggregation. The weekly
// totals (cells of 10 or more installs, `pub` from 30) are never deleted.
//
// Contribution formats: absent or 1 (plugins up to 0.2), 2 (0.3: adds `slices`, outcomes per coding
// tool and coarse codebase type), 3 (adds the consent version, per cell size bands and quality
// evidence, and `source`: 'history' for one past week sent once). All are accepted; a slice for a
// tool or model this build does not know is dropped, never the contribution. Slices are published
// only under the thresholds in core/community.ts (`publishable`). History contributions are kept
// apart (their own row per install and week) and never move the live defaults. Format 3 live
// contributions may carry `picks` (how often `modelmancer route` picked each model and effort, per tool
// and kind of work): strictly checked, kept in the raw row and pooled only into the weekly totals,
// never into the defaults. Services before picks accepted such a contribution and stored it without them.
// Format 3 contributions may also carry `est` (estimate accuracy and request bands per model, kind of
// work and size; history: request bands only) and, live only, `lim` (the measured limit rate as a band,
// with the stated plan). Both are strictly checked, pooled into the weekly totals, and into the defaults
// as starting request guesses and per-plan rates where 30 or more installs sent them. Services before
// them accepted such a contribution and stored it without them (canonical).

import { canonical, isoWeek, shippedDefaults, validContribution, withoutUnknownModels } from '../core/community'
import { approve, approved, checkProposal, type DB, type Mailer, pooled, proposal } from './proposal'
import { stats, storedWeekly, updateWeekly } from './weekly'

interface Env {
  DB: DB
  ADMIN_SECRET: string
  /** Optional: a second secret that may read the pooled defaults (and nothing else). */
  READ_SECRET?: string
  /** Optional: Cloudflare email sending and the owner's address, for the weekly proposal email. */
  EMAIL?: Mailer
  OWNER_EMAIL?: string
  /** Optional: a Workers Rate Limiting binding for contributions (wrangler.toml [[ratelimits]]). */
  RL_CONTRIBUTE?: { limit(o: { key: string }): Promise<{ success: boolean }> }
}

/** Within the per-IP limit? Fails open (no binding, or the limiter errors), like the license server. */
async function withinLimit(env: Env, ip: string): Promise<boolean> {
  if (!env.RL_CONTRIBUTE) return true
  try {
    return (await env.RL_CONTRIBUTE.limit({ key: ip })).success
  } catch {
    return true
  }
}

/** The slices of the Fetch API used here. Workers provide them; the plugin's type check does not. */
interface WorkerRequest {
  method: string
  url: string
  headers: { get(name: string): string | null }
  text(): Promise<string>
}
interface WorkerResponse {
  status: number
}
/** Workers provide Response and console; read from globalThis so the plugin's type check needs no ambient declaration. */
const Reply = () => (globalThis as unknown as { Response: { new (body: string | null, init?: { status?: number }): WorkerResponse; json(body: unknown): WorkerResponse } }).Response
const out = () => (globalThis as unknown as { console: { log(...a: unknown[]): void; error(...a: unknown[]): void } }).console
const logger = { log: (...a: unknown[]) => out().log(...a), error: (...a: unknown[]) => out().error(...a) }

const WEEK = 7 * 86400_000
/** History contributions are accepted for this many full ISO weeks before the current one. */
const HISTORY_WEEKS = 12
const MAX_BODY = 32_768 // room for the optional provider and slice cells; plugins keep under core/community.ts BODY_BUDGET

/** An install id as the plugin and the command line generate it (crypto.randomUUID): a lowercase UUID, nothing else. */
export const validForgetId = (x: unknown): x is string => typeof x === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(x)

function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false
  let d = 0
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i)
  return d === 0
}

export default {
  async fetch(req: WorkerRequest, env: Env): Promise<WorkerResponse> {
    const { pathname } = new URL(req.url)
    if (req.method === 'POST' && pathname === '/v1/contribute') {
      if (!(await withinLimit(env, req.headers.get('cf-connecting-ip') ?? 'unknown'))) return new (Reply())(null, { status: 429 })
      if (Number(req.headers.get('content-length') ?? MAX_BODY + 1) > MAX_BODY) return new (Reply())(null, { status: 413 })
      const raw = await req.text()
      if (raw.length > MAX_BODY) return new (Reply())(null, { status: 413 })
      let body: unknown
      try {
        body = withoutUnknownModels(JSON.parse(raw))
      } catch {
        return new (Reply())(null, { status: 400 })
      }
      if (!validContribution(body)) return new (Reply())(null, { status: 422 })
      const now = Date.now()
      const source = body.source === 'history' ? 'history' : 'live'
      // Live: only this week or the last (by server time): any other week would add a row per install.
      // History: only the last 12 full weeks (not this one): a past week is sent once.
      const weeks = source === 'live' ? [isoWeek(now), isoWeek(now - WEEK)] : Array.from({ length: HISTORY_WEEKS }, (_, i) => isoWeek(now - (i + 1) * WEEK))
      if (!weeks.includes(body.week)) return new (Reply())(null, { status: 422 })
      // One row per install, week and source: a repeat replaces, so resending cannot add weight.
      await env.DB.prepare('INSERT INTO contributions (install, week, source, body, received) VALUES (?, ?, ?, ?, ?) ON CONFLICT (install, week, source) DO UPDATE SET body = excluded.body, received = excluded.received')
        .bind(body.install, body.week, source, JSON.stringify(canonical(body)), now)
        .run()
      return new (Reply())(null, { status: 204 })
    }
    const auth = req.headers.get('authorization') ?? ''
    const ok = (secret: string | undefined) => !!secret && secret.length >= 32 && constantTimeEqual(auth, `Bearer ${secret}`)
    if (req.method === 'GET' && pathname === '/v1/defaults') {
      // The admin gets what the free plugin ships (to paste into core/community-defaults.ts).
      if (ok(env.ADMIN_SECRET)) return Reply().json(shippedDefaults(await pooled(env.DB, Date.now())))
      if (!ok(env.READ_SECRET)) return new (Reply())(null, { status: 403 })
      // The read secret gets what the owner approved, never the live pool: a flood of made-up
      // contributions can't reach anyone without the owner's review.
      const defaults = await approved(env.DB)
      return defaults ? Reply().json(defaults) : new (Reply())(null, { status: 404 })
    }
    if (req.method === 'POST' && pathname === '/v1/approve') {
      if (!ok(env.ADMIN_SECRET)) return new (Reply())(null, { status: 403 })
      let hash: unknown
      try {
        hash = (JSON.parse((await req.text()).slice(0, 1000)) as { hash?: unknown }).hash
      } catch {
        return new (Reply())(null, { status: 400 })
      }
      if (typeof hash !== 'string' || !/^[0-9a-f]{64}$/.test(hash)) return new (Reply())(null, { status: 400 })
      return new (Reply())(null, { status: (await approve(env.DB, hash, Date.now())) ? 204 : 409 })
    }
    if (req.method === 'GET' && pathname === '/v1/stats') {
      if (!ok(env.ADMIN_SECRET) && !ok(env.READ_SECRET)) return new (Reply())(null, { status: 403 })
      return Reply().json(await stats(env.DB, Date.now()))
    }
    // Admin only: the read secret is for the defaults and the counts, nothing else.
    if (req.method === 'GET' && pathname === '/v1/weekly') {
      if (!ok(env.ADMIN_SECRET)) return new (Reply())(null, { status: 403 })
      const from = new URL(req.url).searchParams.get('from')
      if (from !== null && !/^\d{4}-W\d{2}$/.test(from)) return new (Reply())(null, { status: 400 })
      return Reply().json({ schema: 1, weeks: await storedWeekly(env.DB, from) })
    }
    // A deletion request: every raw row of one install goes, live and history. Only the count is logged.
    if (req.method === 'POST' && pathname === '/v1/admin/forget') {
      if (!ok(env.ADMIN_SECRET)) return new (Reply())(null, { status: 403 })
      let install: unknown
      try {
        install = (JSON.parse((await req.text()).slice(0, 1000)) as { install?: unknown }).install
      } catch {
        return new (Reply())(null, { status: 400 })
      }
      if (!validForgetId(install)) return new (Reply())(null, { status: 400 })
      const res = (await env.DB.prepare('DELETE FROM contributions WHERE install = ?').bind(install).run()) as { meta?: { changes?: number } } | undefined
      const deleted = Number(res?.meta?.changes ?? 0)
      logger.log(`modelmancer: forget: ${deleted} raw contributions deleted`)
      return Reply().json({ deleted })
    }
    if (req.method === 'GET' && pathname === '/v1/proposal') {
      if (!ok(env.ADMIN_SECRET)) return new (Reply())(null, { status: 403 })
      return Reply().json(await proposal(env.DB, Date.now()))
    }
    return new (Reply())(null, { status: 404 })
  },

  async scheduled(_event: unknown, env: Env, ctx: { waitUntil(p: Promise<unknown>): void }): Promise<void> {
    // Weekly totals first: they pool the weeks the proposal check's retention is about to delete.
    ctx.waitUntil(
      updateWeekly(env.DB, Date.now())
        .then((w) => logger.log(`modelmancer: weekly totals: ${w.length} weeks`))
        .catch((err) => logger.error('modelmancer: weekly totals failed', err instanceof Error ? err.message : String(err)))
        .then(() => checkProposal(env, Date.now()))
        .then((r) => logger.log(`modelmancer: proposal check: ${r}`)),
    )
  },
}
