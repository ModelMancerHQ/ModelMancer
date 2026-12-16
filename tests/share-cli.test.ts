// Community sharing from the command line (adapters/share.ts, core/install.ts): the same consent,
// format, caps and noise as the Claude Code plugin; one install id per machine; one sender per week.
// The files are in memory; nothing is sent anywhere.

import { expect, test } from 'claude-code/testing'
import { CELL_CAP, COMMUNITY_URL, CONSENT_TEXT, CONSENT_VERSION, isoWeek, mergeTallies, tallyToolReceipts, toolContribution, toolReceiptTarget, type ToolReceipt, validContribution } from '../core/community'
import { claimWeek, cliSharing, emptyShared, parseShared, releaseWeek, SENT_WEEKS_KEPT, setCliConsent, validInstall, weekFree, withInstall } from '../core/install'
import { ensureInstall, maybeShare, pluginFirst, readShared, readToolReceipts, shareBody, shareCommand, type ShareIO } from '../adapters/share'
import { parseArgs } from '../cli/route'
import { emptyOutcomes, recordProviderOutcome } from '../core/providers'

const NOW = Date.parse('2026-12-13T12:00:00Z')
const WEEK = 7 * 86400_000
const ID_A = 'aaaaaaaa-1111-4222-8333-444444444444'
const ID_B = 'bbbbbbbb-1111-4222-8333-444444444444'
const fixed = () => 0.5 // no noise: Laplace(0.5) is 0

function memory(files: Record<string, string> = {}) {
  const f: Record<string, string> = { ...files }
  let n = 0
  const io: ShareIO = { read: (name) => f[name] ?? null, write: (name, text) => void (f[name] = text), newId: () => (n++ ? ID_B : ID_A) }
  return { io, f, shared: () => parseShared(JSON.parse(f['community.json'] ?? 'null')) }
}

function outcomes(n = 12) {
  let o = emptyOutcomes()
  for (let i = 0; i < n; i++) o = recordProviderOutcome(o, 'openai', 'gpt-6.2-sol', 'high', 'coding', i % 4 === 0 ? 'failure' : 'success', { tool: 'opencode' })
  return JSON.stringify(o)
}

const receipt = (extra: Partial<ToolReceipt> = {}): ToolReceipt =>
  ({ id: 1, category: 'coding', reasons: ['everyday coding'], chosen: 'gpt-6.2-sol high', rival: null, usage: { input: 20_000, output: 2000, cacheRead: 0, cacheWrite: 0, usd: 0.1, requests: 12 }, escalations: 0, outcome: 'good', quotaUsed: null, startedAt: NOW - 3_600_000, endedAt: NOW - 3_000_000, repo: 'secret-repo', baselineUsd: 0.1, baseline: 'haiku medium', size: 'medium', files: 0, planSteps: null, predictedUsd: null, helperUsd: 0, provider: 'openai', tool: 'opencode', model: 'gpt-6.2-sol', ...extra }) as ToolReceipt

const sends = () => {
  const seen: { url: string; body: any }[] = []
  const send = async (url: string, init: { body: string }) => (seen.push({ url, body: JSON.parse(init.body) }), { ok: true })
  return { seen, send }
}

test('shared file: parsed defensively; one install id, adopted or filled; week claims and releases', () => {
  expect(parseShared('nope')).toEqual(emptyShared())
  const p = parseShared({ v: 1, install: 'not-a-uuid', cli: { consent: 'maybe', version: 7.9 }, sent: { '2026-W50': 'cli', 'bad': 'cli', '2026-W49': 'someone' }, cliTried: 'x' })
  expect(p).toEqual({ v: 1, install: null, cli: { consent: 'unasked', version: 7, asked: 0 }, sent: { '2026-W50': 'cli' }, cliTried: null })
  const many = Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`2026-W${String(i + 1).padStart(2, '0')}`, 'cli']))
  expect(Object.keys(parseShared({ sent: many }).sent)).toHaveLength(SENT_WEEKS_KEPT)
  expect(validInstall(ID_A)).toBe(true)
  // Adopt the file's id; fill an empty file with ours; never write a malformed id.
  expect(withInstall({ ...emptyShared(), install: ID_A }, ID_B)).toMatchObject({ install: ID_A, changed: false })
  expect(withInstall(emptyShared(), ID_B)).toMatchObject({ install: ID_B, changed: true })
  expect(withInstall(emptyShared(), 'x')).toMatchObject({ install: null, changed: false })
  // Consent: only a yes to the current wording counts.
  expect(cliSharing(emptyShared())).toBe(false)
  expect(cliSharing({ ...emptyShared(), cli: { consent: 'yes', version: CONSENT_VERSION - 1, asked: 0 } })).toBe(false)
  const yes = setCliConsent(emptyShared(), true)
  expect(cliSharing(yes)).toBe(true)
  expect(setCliConsent(yes, false).cli).toEqual({ consent: 'no', version: CONSENT_VERSION, asked: 0 })
  // Weeks: one sender each; a release gives back only the sender's own claim.
  const c = claimWeek(emptyShared(), '2026-W50', 'claude-code')
  expect(weekFree(c, '2026-W50')).toBe(false)
  expect(releaseWeek(c, '2026-W50', 'cli')).toBe(c)
  expect(weekFree(releaseWeek(c, '2026-W50', 'claude-code'), '2026-W50')).toBe(true)
})

test('tool receipts: counted where finishedRecords would teach; per provider cell and per tool slice', () => {
  expect(toolReceiptTarget(receipt())).toEqual({ provider: 'openai', model: 'gpt-6.2-sol', effort: 'high', kind: 'success', tool: 'opencode' })
  expect(toolReceiptTarget(receipt({ outcome: 'bad' }))!.kind).toBe('failure')
  expect(toolReceiptTarget(receipt({ escalations: 1 }))!.kind).toBe('escalation')
  for (const x of [{ outcome: 'unknown' }, { observe: true }, { tool: 'claude-code' }, { tool: undefined }, { short: true }, { provider: 'bedrock' }, { model: 'gpt-9' }, { chosen: 'gpt-6.2-sol huge' }] as Partial<ToolReceipt>[]) expect(toolReceiptTarget(receipt(x))).toBeNull()
  expect(toolReceiptTarget(receipt({ short: true, outcome: 'bad' }))).not.toBeNull()
  const t = tallyToolReceipts([receipt(), receipt({ outcome: 'bad', checksAtEnd: 'fail', committed: true }), receipt({ endedAt: NOW - 2 * WEEK })], NOW)
  expect(t.providers['openai/gpt-6.2-sol/high']!.coding).toMatchObject({ tasks: 2, good: 1, bad: 1, fail: 1, com: 1 })
  expect(t.slices.opencode!['openai/gpt-6.2-sol/high']!.coding!.tasks).toBe(2)
  expect(Object.keys(t.cats)).toEqual([])
})

test('the contribution: format 3 with the consent version, provider and per-tool cells, capped and noised, labels only', () => {
  const big = recordProviderOutcome(JSON.parse(outcomes(80)), 'google', 'gemini-4-neon', 'high', 'writing', 'success', { tool: 'gemini-cli' })
  const receipts = Array.from({ length: 50 }, () => receipt())
  const c = toolContribution({ install: ID_A, week: isoWeek(NOW), version: '0.4.0', data: '2026-12-11', consent: CONSENT_VERSION, outcomes: big, receipts, now: NOW }, fixed)
  expect(validContribution(c)).toBe(true)
  expect(c.format).toBe(3)
  expect(c.consent).toBe(CONSENT_VERSION)
  expect(c.cats).toEqual({})
  const cell = c.providers!['openai/gpt-6.2-sol/high']!.coding!
  expect(cell.n).toBe(CELL_CAP) // 80 tasks, capped
  expect(cell.wk!.n).toBe(CELL_CAP) // 50 receipts, capped
  expect(c.slices!.opencode!['openai/gpt-6.2-sol/high']!.coding!.n).toBe(CELL_CAP)
  expect(c.slices!['gemini-cli']!['google/gemini-4-neon/high']!.writing!.n).toBe(1)
  expect(JSON.stringify(c)).not.toMatch(/secret-repo|everyday coding/)
  // Noise: another draw moves the counts, within the cap.
  const noisy = toolContribution({ install: ID_A, week: isoWeek(NOW), version: '0.4.0', data: '2026-12-11', consent: CONSENT_VERSION, outcomes: big, receipts, now: NOW }, () => 0.9)
  const n = noisy.providers!['openai/gpt-6.2-sol/high']!.coding!.n
  expect(n).toBeLessThanOrEqual(CELL_CAP)
  expect(noisy.providers!['google/gemini-4-neon/high']!.writing!.n).not.toBe(1)
})

test('consent: nothing is sent without `modelmancer share on`, nor under an older wording', async () => {
  const m = memory({ 'outcomes.json': outcomes() })
  const s = sends()
  expect(await maybeShare(m.io, s.send, NOW, fixed)).toBe('off')
  m.f['community.json'] = JSON.stringify({ v: 1, install: ID_A, cli: { consent: 'yes', version: CONSENT_VERSION - 1 }, sent: {} })
  expect(await maybeShare(m.io, s.send, NOW, fixed)).toBe('off')
  m.f['community.json'] = JSON.stringify({ v: 1, install: ID_A, cli: { consent: 'no', version: CONSENT_VERSION }, sent: {} })
  expect(await maybeShare(m.io, s.send, NOW, fixed)).toBe('off')
  expect(s.seen).toHaveLength(0)
  // The status shows the consent text and the preview; it changes nothing and sends nothing.
  const status = shareCommand(m.io, 'status', NOW, fixed)
  expect(status).toContain(CONSENT_TEXT.slice(0, 60))
  expect(status).toContain('modelmancer share preview')
  expect(status).toContain('"format": 3')
  expect(status).toContain('Yes: modelmancer share on')
  expect(status).toContain(`Install id (for deletion requests): ${ID_A}`)
  expect(shareCommand(memory().io, 'status', NOW, fixed)).toContain('Install id (for deletion requests): none yet')
  // Shown, not created: the status writes nothing.
  const fresh = memory()
  shareCommand(fresh.io, 'status', NOW, fixed)
  expect(fresh.f['community.json']).toBe(undefined)
  expect(shareCommand(m.io, 'on', NOW)).toContain('Thank you')
  expect(m.shared().cli).toEqual({ consent: 'yes', version: CONSENT_VERSION, asked: 0 })
  expect(m.shared().install).toBe(ID_A) // the id already there is kept
  expect(await maybeShare(m.io, s.send, NOW, fixed)).toBe('sent')
  expect(shareCommand(m.io, 'off', NOW)).toContain('off')
  expect(await maybeShare(m.io, s.send, NOW + WEEK, fixed)).toBe('off')
  expect(s.seen).toHaveLength(1)
})

test('the preview is exactly the body sent; once per week; a week with nothing to say is not sent', async () => {
  const m = memory({ 'outcomes.json': outcomes(), 'opencode-receipts.jsonl': `${JSON.stringify(receipt())}\n{cut line\n`, 'proxy-receipts.jsonl': `${JSON.stringify(receipt({ tool: 'proxy', outcome: 'bad' }))}\n` })
  shareCommand(m.io, 'on', NOW)
  expect(readToolReceipts(m.io, NOW)).toHaveLength(2)
  const preview = shareCommand(m.io, 'preview', NOW, fixed)
  // No markdown fences in a terminal: the body is the JSON between the first line and the key to it.
  expect(preview).not.toContain('```')
  const shown = JSON.parse(preview.slice(preview.indexOf('\n{') + 1, preview.indexOf('\nPer cell:')))
  const s = sends()
  expect(await maybeShare(m.io, s.send, NOW, fixed)).toBe('sent')
  expect(s.seen[0]!.url).toBe(COMMUNITY_URL)
  expect(s.seen[0]!.body).toEqual(shown)
  expect(s.seen[0]!.body.install).toBe(ID_A)
  // Evidence from the receipts goes on the cells outcomes.json has (never a cell of its own).
  expect(s.seen[0]!.body.providers['openai/gpt-6.2-sol/high'].coding.wk).toEqual({ n: 2, good: 1, bad: 1 })
  expect(s.seen[0]!.body.slices.opencode['openai/gpt-6.2-sol/high'].coding.wk).toEqual({ n: 1, good: 1, bad: 0 })
  expect(s.seen[0]!.body.slices.proxy).toBeUndefined()
  expect(m.shared().sent[isoWeek(NOW)]).toBe('cli')
  // Again the same week: nothing. The next week: sent again.
  expect(await maybeShare(m.io, s.send, NOW + 3600_000, fixed)).toBe('tried')
  expect(await maybeShare(m.io, s.send, NOW + WEEK, fixed)).toBe('sent')
  expect(s.seen).toHaveLength(2)
  // Nothing recorded at all: nothing sent, and the week counts as tried.
  const e = memory()
  shareCommand(e.io, 'on', NOW)
  expect(await maybeShare(e.io, s.send, NOW, fixed)).toBe('empty')
  expect(await maybeShare(e.io, s.send, NOW, fixed)).toBe('tried')
  expect(s.seen).toHaveLength(2)
})

test('network failure: silent, the week is given back and tried again the next week', async () => {
  const m = memory({ 'outcomes.json': outcomes() })
  shareCommand(m.io, 'on', NOW)
  let calls = 0
  expect(await maybeShare(m.io, async () => (calls++, { ok: false }), NOW, fixed)).toBe('failed')
  expect(await maybeShare(m.io, async () => { calls++; throw new Error('offline') }, NOW + WEEK, fixed)).toBe('failed')
  expect(calls).toBe(2)
  expect(m.shared().sent).toEqual({})
  // Not again the same week; the week after, it goes.
  const s = sends()
  expect(await maybeShare(m.io, s.send, NOW + WEEK + 3600_000, fixed)).toBe('tried')
  expect(await maybeShare(m.io, s.send, NOW + 2 * WEEK, fixed)).toBe('sent')
  // A broken file system never throws.
  const broken: ShareIO = { read: () => { throw new Error('EIO') }, write: () => { throw new Error('EIO') }, newId: () => ID_A }
  expect(['off', 'failed']).toContain(await maybeShare(broken, s.send, NOW, fixed))
})

test('one install per machine, every ordering: the command line adopts the plugin\'s id, or creates one the plugin adopts', async () => {
  // The plugin wrote its id first: the command line uses it.
  const a = memory({ 'community.json': JSON.stringify({ v: 1, install: ID_B, sent: {} }), 'outcomes.json': outcomes() })
  shareCommand(a.io, 'on', NOW)
  expect(a.shared().install).toBe(ID_B)
  const s = sends()
  await maybeShare(a.io, s.send, NOW, fixed)
  expect(s.seen[0]!.body.install).toBe(ID_B)
  // Nothing there yet: the command line creates one and keeps it.
  const b = memory()
  expect(ensureInstall(b.io).install).toBe(ID_A)
  expect(ensureInstall(b.io).install).toBe(ID_A)
  expect(readShared(b.io).install).toBe(ID_A)
  // A preview before any id exists writes nothing.
  const c = memory({ 'outcomes.json': outcomes() })
  shareBody(c.io, readShared(c.io), NOW, fixed)
  expect(c.f['community.json']).toBeUndefined()
})

test('no double counting, every ordering: a week the plugin sent (or claimed) is skipped, and the command line\'s claim makes the plugin skip', async () => {
  const week = isoWeek(NOW)
  const m = memory({ 'community.json': JSON.stringify({ v: 1, install: ID_A, cli: { consent: 'yes', version: CONSENT_VERSION }, sent: { [week]: 'claude-code' } }), 'outcomes.json': outcomes() })
  const s = sends()
  expect(await maybeShare(m.io, s.send, NOW, fixed)).toBe('taken')
  expect(s.seen).toHaveLength(0)
  expect(m.shared().sent[week]).toBe('claude-code')
  // The command line sends next week; the claim is in the file before the request goes out.
  let claimed: string | undefined
  expect(await maybeShare(m.io, async () => ((claimed = m.shared().sent[isoWeek(NOW + WEEK)]), { ok: true }), NOW + WEEK, fixed)).toBe('sent')
  expect(claimed).toBe('cli')
  // A plugin that wrote meanwhile keeps its weeks when the command line gives a failed week back.
  const f = memory({ 'community.json': JSON.stringify({ v: 1, install: ID_A, cli: { consent: 'yes', version: CONSENT_VERSION }, sent: {} }), 'outcomes.json': outcomes() })
  await maybeShare(f.io, async () => {
    f.f['community.json'] = JSON.stringify({ ...JSON.parse(f.f['community.json']!), sent: { [week]: 'cli', '2026-W40': 'claude-code' } })
    return { ok: false }
  }, NOW, fixed)
  expect(f.shared().sent).toEqual({ '2026-W40': 'claude-code' })
})

test('the command: modelmancer share [on|off|preview]', () => {
  expect(parseArgs(['share'])).toEqual({ command: 'share', what: 'status' })
  expect(parseArgs(['share', 'on'])).toEqual({ command: 'share', what: 'on' })
  expect(parseArgs(['share', 'preview'])).toEqual({ command: 'share', what: 'preview' })
  expect(parseArgs(['share', 'now']).command).toBe('error')
  expect(parseArgs(['share', 'on', 'off']).command).toBe('error')
})

test('the command line leaves Monday to Wednesday to a plugin that sent last week, whose send carries its counts', async () => {
  const MON = NOW + 86400_000 // Monday 14 December 2026
  const m = memory({ 'outcomes.json': outcomes(), 'opencode-receipts.jsonl': `${JSON.stringify(receipt({ endedAt: MON - 60_000, startedAt: MON - 600_000 }))}\n` })
  shareCommand(m.io, 'on', NOW)
  m.f['community.json'] = JSON.stringify({ ...m.shared(), sent: { [isoWeek(MON - WEEK)]: 'claude-code' } })
  const s = sends()
  expect(pluginFirst(m.shared(), MON)).toBe(true)
  expect(await maybeShare(m.io, s.send, MON, fixed)).toBe('taken')
  // Not counted as tried: on Thursday it sends, the plugin not having sent.
  expect(await maybeShare(m.io, s.send, MON + 3 * 86400_000, fixed)).toBe('sent')
  expect(s.seen).toHaveLength(1)
  // A plugin that did not send last week: nothing to wait for.
  expect(pluginFirst({ ...m.shared(), sent: {} }, MON)).toBe(false)
  // The tallies of both add up cell by cell.
  const t = tallyToolReceipts([receipt()], NOW)
  expect(mergeTallies(t, t).providers['openai/gpt-6.2-sol/high']!.coding!.tasks).toBe(2)
  expect(mergeTallies(t, { cats: {}, providers: {}, slices: {} })).toEqual(t)
})

test('"share off" during the weekly send stays a no, and nothing is sent', async () => {
  const yes = JSON.stringify({ v: 1, install: ID_A, cli: { consent: 'yes', version: CONSENT_VERSION, asked: 0 }, sent: {} })
  // The answer changes while the counts are put together (the outcomes are read in between).
  const m = memory({ 'community.json': yes, 'outcomes.json': outcomes() })
  const off: ShareIO = { ...m.io, read: (n) => { if (n === 'outcomes.json') shareCommand(m.io, 'off', NOW); return m.io.read(n) } }
  const a = sends()
  expect(await maybeShare(off, a.send, NOW, fixed)).toBe('off')
  expect(a.seen).toHaveLength(0)
  expect(m.shared().cli.consent).toBe('no')
  // While it is being sent, and the send fails: the week is given back, the no stays.
  const n = memory({ 'community.json': yes, 'outcomes.json': outcomes() })
  expect(await maybeShare(n.io, async () => (shareCommand(n.io, 'off', NOW), { ok: false }), NOW, fixed)).toBe('failed')
  expect(n.shared().cli.consent).toBe('no')
  expect(weekFree(n.shared(), isoWeek(NOW))).toBe(true)
  // The plugin took the week meanwhile.
  const p = memory({ 'community.json': yes, 'outcomes.json': outcomes() })
  const taken: ShareIO = { ...p.io, read: (x) => { if (x === 'outcomes.json') p.io.write('community.json', JSON.stringify(claimWeek(p.shared(), isoWeek(NOW), 'claude-code'))); return p.io.read(x) } }
  expect(await maybeShare(taken, sends().send, NOW, fixed)).toBe('taken')
  expect(p.shared().sent[isoWeek(NOW)]).toBe('claude-code')
})

test('"share off" holds even where the plugin writes the shared file at that very moment', async () => {
  const m = memory({ 'outcomes.json': outcomes() })
  shareCommand(m.io, 'on', NOW)
  const before = m.f['community.json']!
  shareCommand(m.io, 'off', NOW)
  // The plugin had read the file before, and writes it after.
  m.f['community.json'] = before
  expect(readShared(m.io).cli.consent).toBe('no')
  const a = sends()
  expect(await maybeShare(m.io, a.send, NOW, fixed)).toBe('off')
  expect(a.seen).toHaveLength(0)
  shareCommand(m.io, 'on', NOW)
  expect(cliSharing(readShared(m.io))).toBe(true)
  // A damaged file keeps the weeks already sent.
  expect(await maybeShare(m.io, a.send, NOW, fixed)).toBe('sent')
  m.f['community.json'] = m.f['community.json']!.trim().slice(0, -1)
  shareCommand(m.io, 'on', NOW)
  expect(await maybeShare(m.io, a.send, NOW, fixed)).toBe('taken')
  expect(a.seen).toHaveLength(1)
})
