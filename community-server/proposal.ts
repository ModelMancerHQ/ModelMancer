// Suggested changes to the shipped community defaults, and the owner's email about them.
//
// Weekly (wrangler.toml [triggers]), the service pools the contributions exactly as GET
// /v1/defaults does and compares the result with the defaults this build ships
// (core/community-defaults.ts). If a category's starting level would move, the owner gets one
// plain-text email per distinct proposal; a maintainer still reviews and releases by hand.
// Dedupe: a SHA-256 of the changes (category, from, to) is claimed in the proposals table before
// sending, so a weekly rerun with the same proposal sends nothing. Counts are left out of the hash:
// noise moves them every week without changing the proposal.

import { aggregate, type CommunityDefaults, type Contribution, type DefaultChange, defaultChanges, shippedDefaults, validContribution } from '../core/community'
import { COMMUNITY_DEFAULTS } from '../core/community-defaults'

export interface DB {
  prepare(sql: string): { bind(...v: unknown[]): { all<T>(): Promise<{ results: T[] }>; run(): Promise<{ meta?: { changes?: number } } | unknown> } }
}

/** The slice of Cloudflare's SendEmail binding used here (wrangler.toml [[send_email]]). */
export interface Mailer {
  send(message: { from: { name: string; email: string }; to: string; replyTo?: string; subject: string; text: string }): Promise<unknown>
}

/** Workers provide console; read from globalThis so the plugin's type check needs no ambient declaration. */
const out = () => (globalThis as unknown as { console: { log(...a: unknown[]): void; error(...a: unknown[]): void } }).console
const logger = { log: (...a: unknown[]) => out().log(...a), error: (...a: unknown[]) => out().error(...a) }

export const SENDER = 'hello@modelmancer.dev'
const WEEK = 7 * 86400_000
/** At most this many rows are pooled (the newest), so the pooling stays within Worker memory. */
export const POOL_LIMIT = 10_000

/** Pools the last 8 weeks of live contributions (history ones never count); deletes those past the 26-week retention first. */
export async function pooled(db: DB, now: number): Promise<CommunityDefaults> {
  await db.prepare('DELETE FROM contributions WHERE received < ?').bind(now - 26 * WEEK).run()
  const rows = await db.prepare(`SELECT body FROM contributions WHERE source = 'live' AND received >= ? ORDER BY received DESC LIMIT ?`).bind(now - 8 * WEEK, POOL_LIMIT).all<{ body: string }>()
  const list = rows.results.map((r) => JSON.parse(r.body) as Contribution).filter(validContribution)
  return aggregate(list, new Date(now).toISOString().slice(0, 10))
}

/** `defaults`: what approval stores for ModelMancer Pro (all published cells); `free`: what the free plugin ships (no cells cut by codebase type). */
export type Proposal = { hash: string | null; changes: DefaultChange[]; defaults: CommunityDefaults; free: CommunityDefaults; shipped: string | null }

/** The pooled defaults and how they differ from what ships; hash is null when nothing would change. */
export async function proposal(db: DB, now: number, shipped: CommunityDefaults | null = COMMUNITY_DEFAULTS): Promise<Proposal> {
  const defaults = await pooled(db, now)
  const changes = defaultChanges(defaults, shipped)
  return { hash: changes.length ? await proposalHash(changes) : null, changes, defaults, free: shippedDefaults(defaults), shipped: shipped?.generated ?? null }
}

/**
 * Approves the current proposal: stores its defaults as what the read secret serves. Only when the
 * hash still matches the pool now, so the owner approves exactly what they were sent.
 */
export async function approve(db: DB, hash: string, now: number): Promise<boolean> {
  const p = await proposal(db, now)
  if (!p.hash || p.hash !== hash) return false
  await db.prepare('INSERT INTO approved (id, hash, defaults, at) VALUES (1, ?, ?, ?) ON CONFLICT (id) DO UPDATE SET hash = excluded.hash, defaults = excluded.defaults, at = excluded.at').bind(hash, JSON.stringify(p.defaults), now).run()
  return true
}

/** The defaults the owner last approved, or null. */
export async function approved(db: DB): Promise<CommunityDefaults | null> {
  const row = (await db.prepare('SELECT defaults FROM approved WHERE id = 1').bind().all<{ defaults: string }>()).results[0]
  return row ? (JSON.parse(row.defaults) as CommunityDefaults) : null
}

export async function proposalHash(changes: DefaultChange[]): Promise<string> {
  const key = JSON.stringify(changes.map((c) => [c.category, c.from, c.to]))
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(key))
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

const level = (shift: number) => (shift === 0 ? 'the default level' : `${Math.abs(shift)} level${Math.abs(shift) > 1 ? 's' : ''} ${shift > 0 ? 'higher' : 'lower'}`)

/** The owner's notice: what would change, the evidence behind it and how to release it. */
/** How the newer features fare across installs, for the maintainer (from the pooled insights). */
export function insightLines(d: CommunityDefaults): string[] {
  const i = d.insights
  const pct = (a: number, b: number) => (b > 0 ? `${Math.round((a / b) * 100)}%` : 'n/a')
  const out = ['', 'How the newer features fare (pooled, noise added on each device):']
  if (i) {
    for (const [cat, s] of Object.entries(i.stretch)) out.push(`- stretch, ${cat}: ${s!.n} tasks, ${pct(s!.bad, s!.n)} went wrong (${s!.installs} installs)`)
    for (const [reason, r] of Object.entries(i.review)) out.push(`- commit review (${reason}): ${r!.n} reviews, ${pct(r!.issues, r!.n)} found blocking issues (${r!.installs} installs)`)
    const f = i.feedback
    const agree = (f['good|up'] ?? 0) + (f['bad|down'] ?? 0)
    const disagree = (f['good|down'] ?? 0) + (f['bad|up'] ?? 0)
    const unsure = (f['unknown|up'] ?? 0) + (f['unknown|down'] ?? 0)
    if (agree + disagree + unsure) out.push(`- 👍/👎: the guessed outcome agreed ${pct(agree, agree + disagree)} of the time; ${unsure} verdicts on tasks it could not judge`)
    for (const [cat, reasons] of Object.entries(i.why ?? {})) {
      const parts = Object.entries(reasons ?? {}).filter(([, v]) => (v as number) > 0).map(([r, v]) => `${r} ${v}`)
      if (parts.length) out.push(`- why people gave 👍/👎, ${cat}: ${parts.join(', ')}`)
    }
    if (i.nudge.shown) out.push(`- fresh-session nudge: shown ${i.nudge.shown} times, followed ${pct(i.nudge.followed, i.nudge.shown)} (${i.nudge.installs} installs)`)
    // Estimates: the share above the high figure should be about 20%, above typical about 50%.
    for (const [key, a] of Object.entries(i.accuracy ?? {})) {
      const part = (x: readonly number[] | undefined, what: string) => (x ? `${what} over typical ${pct(x[1]! + x[2]!, x[0]! + x[1]! + x[2]!)}, over high ${pct(x[2]!, x[0]! + x[1]! + x[2]!)}` : null)
      const parts = [part(a.usd, 'cost'), part(a.req, 'requests')].filter(Boolean)
      if (parts.length) out.push(`- estimates, ${key}: ${parts.join('; ')} (targets about 50% and 20%; ${a.installs} installs)`)
    }
  }
  const priors = Object.entries(d.priors ?? {})
  if (priors.length) out.push(`- request starting guesses: ${priors.length} cells, ${priors.slice(0, 6).map(([k, p]) => `${k} ${p.typ}-${p.high}`).join(', ')}${priors.length > 6 ? ', ...' : ''}`)
  for (const [key, r] of Object.entries(d.rates ?? {})) out.push(`- limit rate, ${key}: ${r.w}% of the weekly limit per dollar${r.f ? `, ${r.f}% of the five-hour` : ''} (${r.installs} installs)`)
  const slices = Object.entries(d.slices ?? {})
  if (slices.length) {
    const cells = slices.reduce((n, [, byKey]) => n + Object.values(byKey).reduce((m, byCat) => m + Object.keys(byCat).length, 0), 0)
    out.push(`- outcome map: ${cells} cells published by tool and codebase type (${slices.map(([k]) => k).join(', ')}), each from 30 or more installs`)
  }
  return out.length > 2 ? out : []
}

export function proposalMail(p: Proposal): { subject: string; text: string } {
  const n = p.changes.length
  const lines = [
    `The community service suggests a change to the defaults ModelMancer ships.`,
    ``,
    `Based on ${p.defaults.installs} installs that shared in the 8 weeks to ${p.defaults.generated}, compared with the defaults in this build (${p.shipped ? `generated ${p.shipped}` : 'none shipped yet'}):`,
    ``,
    ...p.changes.map((c) =>
      c.stretchUnsafe === undefined
        ? `- ${c.category}: start at ${level(c.to)} instead of ${level(c.from)} (shift ${c.from} to ${c.to}); ${c.tasks} tasks from ${c.installs} installs`
        : `- ${c.category}: stretch mode ${c.stretchUnsafe ? 'skips this kind of work (stretched tasks went wrong too often)' : 'may run this kind of work one step cheaper again'}; ${c.tasks} stretched tasks from ${c.installs} installs`,
    ),
    ...insightLines(p.defaults),
    ``,
    `Each change already meets the service's rules: at least 30 installs and 200 tasks, outliers trimmed, and never a cheaper start for security, debugging, architecture, reasoning or orchestration work.`,
    ``,
    `Next steps:`,
    ``,
    `1. Fetch the full proposal:`,
    ``,
    `    curl -s -H "Authorization: Bearer YOUR_ADMIN_SECRET" https://<community service>/v1/proposal`,
    ``,
    `2. If it looks right, approve it, so ModelMancer Pro's license server may use it (it gets nothing unapproved):`,
    ``,
    `    curl -s -X POST -H "Authorization: Bearer YOUR_ADMIN_SECRET" -d '{"hash":"${p.hash}"}' https://<community service>/v1/approve`,
    ``,
    `   A 409 means the pool moved on since this email: fetch the proposal again and approve its hash.`,
    `3. For the free plugin, paste its "free" object (without the cells cut by codebase type, which only ModelMancer Pro gets) into core/community-defaults.ts as COMMUNITY_DEFAULTS, run claude plugin test . and release.`,
    `4. Redeploy the community service (npx wrangler deploy in community-server/) so it compares with the new release.`,
    ``,
    `Proposal ${p.hash?.slice(0, 12)}. You get one email per distinct proposal.`,
  ]
  return { subject: `ModelMancer: ${n} community default${n > 1 ? 's' : ''} could change`, text: lines.join('\n') + `\n\nModelMancer community service\nhttps://modelmancer.dev` }
}

export type CheckEnv = { DB: DB; EMAIL?: Mailer; OWNER_EMAIL?: string }

/**
 * The weekly job. Returns what it did, for logs and tests. Never throws: a missing secret or
 * binding, or a failed send, is logged and retried next week.
 */
export async function checkProposal(env: CheckEnv, now: number, shipped: CommunityDefaults | null = COMMUNITY_DEFAULTS): Promise<'unchanged' | 'not-configured' | 'already-sent' | 'sent' | 'failed'> {
  try {
    const p = await proposal(env.DB, now, shipped)
    if (!p.hash) return 'unchanged'
    const to = env.OWNER_EMAIL?.trim()
    if (!env.EMAIL || !to || !to.includes('@')) {
      logger.log('modelmancer: community defaults could change; OWNER_EMAIL or the EMAIL binding is not set, so no email was sent')
      return 'not-configured'
    }
    // Claim before sending, so two overlapping runs send one email.
    const claim = (await env.DB.prepare('INSERT INTO proposals (hash, created) VALUES (?, ?) ON CONFLICT (hash) DO NOTHING').bind(p.hash, now).run()) as { meta?: { changes?: number } }
    if (claim?.meta?.changes === 0) return 'already-sent'
    const mail = proposalMail(p)
    try {
      await env.EMAIL.send({ from: { name: 'ModelMancer', email: SENDER }, to, replyTo: SENDER, subject: mail.subject, text: mail.text })
      return 'sent'
    } catch (err) {
      await env.DB.prepare('DELETE FROM proposals WHERE hash = ?').bind(p.hash).run()
      logger.error('modelmancer: proposal email failed', err instanceof Error ? err.message : String(err))
      return 'failed'
    }
  } catch (err) {
    logger.error('modelmancer: proposal check failed', err instanceof Error ? err.message : String(err))
    return 'failed'
  }
}
