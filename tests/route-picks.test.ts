// The picks `modelmancer route` makes (Antigravity CLI and Kiro CLI use ModelMancer only through it):
// counted on this machine only while the command line shares (core/picks.ts, adapters/share.ts), sent
// as the optional format 3 field `picks` (core/community.ts), and the route's background process that
// runs the weekly share (core/install.ts shareDue, adapters/versioncheck.ts startBackground). Files are
// in memory and the network is a fake; nothing is sent anywhere.

import { expect, test } from 'claude-code/testing'
import { BODY_BUDGET, canonical, CELL_CAP, type Contribution, hasCounts, isoWeek, PICK_CELL_LIMIT, PICK_TOOLS, type PickCells, previewText, toolContribution, validContribution, withinBudget, withoutUnknownModels, withPicks } from '../core/community'
import { emptyPicks, parsePicks, PICK_DAY_CELLS, PICK_DAYS_KEPT, PICKS_FILE, recordPick, type RoutePick, validPick, weekPicks } from '../core/picks'
import { claimWeek, emptyShared, parseShared, setCliConsent, shareDue } from '../core/install'
import { maybeShare, readPicks, recordRoutePick, shareBody, shareCommand, type ShareIO } from '../adapters/share'
import { startBackground } from '../adapters/versioncheck'
import { DEFAULT_OPTIONS, parseArgs, route, routePick } from '../cli/route'
import { TOOL_IDS } from '../cli/tools'

const NOW = Date.parse('2026-12-13T12:00:00Z') // a Sunday
const DAY = 86400_000
const ID = 'aaaaaaaa-1111-4222-8333-444444444444'
const fixed = () => 0.5 // no noise: Laplace(0.5) is 0
const NO_REPO = { name: 'app', files: null, teamRules: null }
const OPUS = 'anthropic/claude-opus-5-5/high'
const SOL = 'openai/gpt-6.2-sol/high'

function memory(files: Record<string, string> = {}) {
  const f: Record<string, string> = { ...files }
  const io: ShareIO = { read: (name) => f[name] ?? null, write: (name, text) => void (f[name] = text), newId: () => ID }
  return { io, f }
}
const sharing = (s = emptyShared()) => JSON.stringify(setCliConsent({ ...s, install: ID }, true))
const pick = (tool: string, key: string, category: string) => ({ tool, key, category })

test('picks file: only known labels are counted, per UTC day, kept 8 days; the week sums the last 7', () => {
  expect(PICKS_FILE).toBe('route-picks.json')
  expect(PICK_DAYS_KEPT).toBe(8)
  expect(emptyPicks()).toEqual({ v: 1, days: {} })
  expect(validPick(pick('agy', OPUS, 'coding'))).toBe(true)
  for (const bad of [pick('vim', OPUS, 'coding'), pick('agy', 'anthropic/claude-opus-5-5/turbo', 'coding'), pick('agy', 'my-repo/secret', 'coding'), pick('agy', OPUS, 'gardening')]) {
    expect(validPick(bad)).toBe(false)
    expect(recordPick(emptyPicks(), bad, NOW)).toEqual(emptyPicks())
  }
  let p = emptyPicks()
  // Ten days, one pick a day, and three on the last day.
  for (let d = 9; d >= 0; d--) p = recordPick(p, pick('kiro', OPUS, 'coding'), NOW - d * DAY)
  p = recordPick(p, pick('kiro', OPUS, 'coding'), NOW)
  p = recordPick(p, pick('agy', SOL, 'debugging'), NOW)
  expect(Object.keys(p.days).sort()).toEqual(['2026-12-06', '2026-12-07', '2026-12-08', '2026-12-09', '2026-12-10', '2026-12-11', '2026-12-12', '2026-12-13'])
  expect(p.days['2026-12-13']).toEqual({ kiro: { [OPUS]: { coding: 2 } }, agy: { [SOL]: { debugging: 1 } } })
  // The week: today and the 6 days before (12-07 to 12-13): 6 single days plus today's 2.
  expect(weekPicks(p, NOW)).toEqual({ kiro: { [OPUS]: { coding: 8 } }, agy: { [SOL]: { debugging: 1 } } })
  // A week later nothing of it is left in the week; the day itself is dropped at the next record.
  expect(weekPicks(p, NOW + 7 * DAY)).toEqual({})
  expect(Object.keys(recordPick(p, pick('agy', SOL, 'debugging'), NOW + 8 * DAY).days)).toEqual(['2026-12-21'])
})

test('picks file: parsed defensively; text, unknown labels, bad counts and old days are left out; a day is bounded', () => {
  const raw = {
    v: 1,
    days: {
      'not-a-day': { agy: { [OPUS]: { coding: 3 } } },
      '2026-12-13': { agy: { [OPUS]: { coding: 3.7, gardening: 2, review: -1, read: 'x' }, 'repo/secret/high': { coding: 1 } }, vim: { [OPUS]: { coding: 1 } }, kiro: 'nope' },
      ...Object.fromEntries(Array.from({ length: 10 }, (_, i) => [`2026-11-${String(10 + i)}`, { kiro: { [OPUS]: { coding: 1 } } }])),
    },
    task: 'fix the login bug in secret-repo',
  }
  const p = parsePicks(raw)
  expect(p.days['2026-12-13']).toEqual({ agy: { [OPUS]: { coding: 3 } } })
  expect(Object.keys(p.days).length).toBe(PICK_DAYS_KEPT)
  expect(JSON.stringify(p)).not.toContain('secret')
  for (const junk of [null, 'x', [], { days: [] }, { days: null }]) expect(parsePicks(junk)).toEqual(emptyPicks())
  // A day stops taking new cells at PICK_DAY_CELLS; a cell it has keeps counting.
  const keys = ['anthropic/claude-opus-5-5/high', 'anthropic/claude-opus-5-5/medium', 'anthropic/claude-opus-5-5/low', 'anthropic/claude-opus-5-5/xhigh', 'anthropic/claude-sonnet-5-5/high', 'anthropic/claude-haiku-5-5/high']
  let full = emptyPicks()
  outer: for (const tool of PICK_TOOLS) for (const key of keys) for (const category of ['coding', 'debugging', 'review', 'security', 'architecture', 'reasoning', 'research', 'writing', 'read', 'orchestration', 'terminal', 'long-context', 'small-edit']) {
    full = recordPick(full, pick(tool, key, category), NOW)
    const n = Object.values(full.days['2026-12-13']!).reduce((s, byKey) => s + Object.values(byKey!).reduce((t, c) => t + Object.keys(c).length, 0), 0)
    if (n >= PICK_DAY_CELLS) break outer
  }
  const before = JSON.stringify(full)
  expect(JSON.stringify(recordPick(full, pick('opencode', 'openai/gpt-6.2-sol/medium', 'coding'), NOW))).toBe(before)
  expect(JSON.stringify(full)).not.toContain('gpt-6.2-sol')
  expect(recordPick(full, pick('claude', keys[0]!, 'coding'), NOW).days['2026-12-13']!.claude![keys[0]!]!.coding).toBe(2)
})

test('route picks: the tool label, the key from the provider table, the kind of work; nothing of the task', () => {
  expect([...PICK_TOOLS]).toEqual([...TOOL_IDS])
  const task = 'add a retry to the http client in secret-repo'
  const agy = route(task, { ...DEFAULT_OPTIONS, tool: 'agy', vendor: 'google' }, NO_REPO, null, NOW)
  const p = routePick(agy)!
  expect(p.tool).toBe('agy')
  expect(p.key.startsWith('google/')).toBe(true)
  expect(p.category).toBe(agy.category)
  expect(validPick(p)).toBe(true)
  // Kiro runs Claude: an anthropic key whatever the cloud; Claude Code is the default tool.
  const kiro = routePick(route(task, { ...DEFAULT_OPTIONS, tool: 'kiro' }, NO_REPO, null, NOW))!
  expect(kiro.tool).toBe('kiro')
  expect(kiro.key).toMatch(/^anthropic\/claude-/)
  expect(routePick(route(task, DEFAULT_OPTIONS, NO_REPO, null, NOW))!.tool).toBe('claude')
  expect(routePick(route(task, { ...DEFAULT_OPTIONS, provider: 'bedrock' }, NO_REPO, null, NOW))!.key).toMatch(/^anthropic\/claude-/)
  expect(JSON.stringify([p, kiro])).not.toContain('secret')
  // No model picked: nothing to count.
  expect(routePick({ ...agy, model: null })).toBe(null)
  // The same parse the command makes.
  const parsed = parseArgs(['route', '--no-repo', '--tool', 'kiro', task])
  expect(parsed.command).toBe('route')
})

test('route picks are counted only while the command line shares: no file at all otherwise', () => {
  const p: RoutePick = { tool: 'agy', key: OPUS, category: 'coding' }
  const off = memory()
  expect(recordRoutePick(off.io, p, NOW)).toBe(false)
  expect(off.f[PICKS_FILE]).toBe(undefined)
  // An earlier yes to an older wording does not count either.
  const old = memory({ 'community.json': JSON.stringify({ v: 1, install: ID, cli: { consent: 'yes', version: 1 }, sent: {} }) })
  expect(recordRoutePick(old.io, p, NOW)).toBe(false)
  expect(old.f[PICKS_FILE]).toBe(undefined)
  const on = memory({ 'community.json': sharing() })
  expect(recordRoutePick(on.io, p, NOW)).toBe(true)
  expect(recordRoutePick(on.io, p, NOW)).toBe(true)
  expect(recordRoutePick(on.io, null, NOW)).toBe(false)
  expect(readPicks(on.io).days['2026-12-13']).toEqual({ agy: { [OPUS]: { coding: 2 } } })
  // A write that fails is silent.
  const broken: ShareIO = { ...on.io, write: () => { throw new Error('EACCES') } }
  expect(recordRoutePick(broken, p, NOW)).toBe(false)
  // After share off, nothing more is counted.
  shareCommand(on.io, 'off', NOW)
  expect(recordRoutePick(on.io, p, NOW)).toBe(false)
  expect(readPicks(on.io).days['2026-12-13']).toEqual({ agy: { [OPUS]: { coding: 2 } } })
})

test('picks in the contribution: capped, noised, zero dropped, most-used first, bounded; never task text', () => {
  const base = toolContribution({ install: ID, week: isoWeek(NOW), version: '0.5.1', data: '2026-12-11', consent: 2, outcomes: null, receipts: [], now: NOW }, fixed)
  expect(hasCounts(base)).toBe(false)
  const cells: PickCells = { kiro: { [OPUS]: { coding: 500, review: 3 } }, agy: { [SOL]: { debugging: 0 }, 'repo/secret/high': { coding: 9 } } }
  const c = withPicks(base, cells, fixed)
  expect(c.picks).toEqual({ kiro: { [OPUS]: { coding: CELL_CAP, review: 3 } } })
  expect(hasCounts(c)).toBe(true)
  expect(validContribution(c)).toBe(true)
  // Noise: a count that ends at zero or below is left out (rand near 0 gives a large negative noise).
  expect(withPicks(base, { kiro: { [OPUS]: { review: 1 } } }, () => 0.01).picks).toBe(undefined)
  expect(withPicks(base, {}, fixed)).toEqual(base)
  expect(withPicks(base, null, fixed)).toEqual(base)
  // At most PICK_CELL_LIMIT cells, the most-used first.
  const many: PickCells = {}
  const efforts = ['low', 'medium', 'high', 'xhigh']
  let i = 0
  for (const tool of PICK_TOOLS) for (const e of efforts) for (const cat of ['coding', 'review', 'debugging', 'security']) (((many[tool] ??= {})[`anthropic/claude-opus-5-5/${e}`] ??= {}) as Record<string, number>)[cat] = ++i
  const capped = withPicks(base, many, fixed).picks!
  const counts = Object.values(capped).flatMap((byKey) => Object.values(byKey!).flatMap((byCat) => Object.values(byCat) as number[]))
  expect(counts.length).toBe(PICK_CELL_LIMIT)
  // The command line's body carries the week's picks.
  const { io } = memory({ 'community.json': sharing(), [PICKS_FILE]: JSON.stringify({ v: 1, days: { '2026-12-13': { agy: { [SOL]: { coding: 4 } } }, '2026-12-01': { agy: { [SOL]: { coding: 40 } } } } }) })
  const body = shareBody(io, parseShared(JSON.parse(io.read('community.json')!)), NOW, fixed)
  expect(body.picks).toEqual({ agy: { [SOL]: { coding: 4 } } })
  expect(body.format).toBe(3)
  expect(validContribution(body)).toBe(true)
  // share preview shows them and says what they are.
  const preview = shareCommand(io, 'preview', NOW, fixed)
  expect(preview).toContain('"picks"')
  expect(preview).toMatch(/picks \(from modelmancer route\)/)
  expect(previewText(body)).toMatch(/never change the community defaults/)
})

test('picks on the service: strictly checked; unknown tools and models dropped, anything else refused; stored canonically', () => {
  const c: Contribution = { schema: 1, install: ID, week: isoWeek(NOW), version: '0.5.1', data: '2026-12-11', cats: {}, format: 3, consent: 2, picks: { kiro: { [OPUS]: { coding: 4 } } } }
  expect(validContribution(c)).toBe(true)
  const bad: unknown[] = [
    { ...c, picks: { vim: { [OPUS]: { coding: 1 } } } }, // a tool not on the list
    { ...c, picks: { kiro: { 'repo/secret/high': { coding: 1 } } } }, // not a known model key
    { ...c, picks: { kiro: { [OPUS]: { gardening: 1 } } } }, // not a category
    { ...c, picks: { kiro: { [OPUS]: { coding: 0 } } } }, // zero is never sent
    { ...c, picks: { kiro: { [OPUS]: { coding: -1 } } } },
    { ...c, picks: { kiro: { [OPUS]: { coding: CELL_CAP + 1 } } } }, // over the cap
    { ...c, picks: { kiro: { [OPUS]: { coding: '4' } } } },
    { ...c, picks: { kiro: { [OPUS]: { coding: Number.NaN } } } },
    { ...c, picks: { kiro: { [OPUS]: { coding: { n: 1 } } } } },
    { ...c, picks: { kiro: { [OPUS]: [1] } } },
    { ...c, picks: { kiro: [] } },
    { ...c, picks: [] },
    { ...c, picks: 'agy' },
    { ...c, format: 2, consent: undefined }, // picks need format 3
    { ...c, source: 'history' }, // a history replay has none
  ]
  for (const b of bad) expect(validContribution(b)).toBe(false)
  // Bounded size: one cell over PICK_CELL_LIMIT is refused.
  const big: PickCells = {}
  let n = 0
  outer: for (const tool of PICK_TOOLS) for (const e of ['low', 'medium', 'high', 'xhigh']) for (const cat of ['coding', 'review', 'debugging', 'security']) {
    ;(((big[tool] ??= {})[`anthropic/claude-opus-5-5/${e}`] ??= {}) as Record<string, number>)[cat] = 1
    if (++n > PICK_CELL_LIMIT) break outer
  }
  expect(validContribution({ ...c, picks: big })).toBe(false)
  // A newer plugin's tool or model is dropped, not the contribution; a bad category still refuses it.
  const newer = withoutUnknownModels({ ...c, picks: { kiro: { [OPUS]: { coding: 4 }, 'openai/gpt-9/high': { coding: 1 } }, zed: { [OPUS]: { coding: 2 } } } })
  expect(validContribution(newer)).toBe(true)
  expect((newer as Contribution).picks).toEqual({ kiro: { [OPUS]: { coding: 4 } } })
  // Canonical: fixed order, known parts only.
  const stored = canonical({ ...c, picks: { opencode: { [SOL]: { review: 2, coding: 1 } }, agy: { [OPUS]: { coding: 3 } } } })
  expect(JSON.stringify(stored.picks)).toBe(JSON.stringify({ agy: { [OPUS]: { coding: 3 } }, opencode: { [SOL]: { coding: 1, review: 2 } } }))
  expect(canonical({ ...c, format: 2, picks: c.picks }).picks).toBe(undefined)
})

test('body budget: route picks go after the slice cells and before any provider evidence, smallest first', () => {
  const cell = { n: 10, good: 8, bad: 2, tok: { t1: 2 }, wk: { n: 1, good: 1, bad: 0 } }
  const c: Contribution = { schema: 1, install: ID, week: isoWeek(NOW), version: '0.5.1', data: '', cats: {}, format: 3, consent: 2, providers: { [SOL]: { coding: cell } }, picks: { kiro: { [OPUS]: { coding: 1, review: 20 } } } }
  expect(withinBudget(c)).toEqual(c)
  // Padded (through a field withinBudget does not trim) to a few bytes over the budget.
  const over = (x: Contribution, by: number) => ({ ...x, data: 'x'.repeat(BODY_BUDGET - JSON.stringify(x).length + by) })
  // Just over: the smaller pick cell goes; the larger one and the provider evidence stay.
  const a = withinBudget(over(c, 3))
  expect(a.picks).toEqual({ kiro: { [OPUS]: { review: 20 } } })
  expect(a.providers).toEqual(c.providers)
  // Further over: every pick goes, the field with them, then the provider evidence (wk stays).
  const b = withinBudget(over(c, 100))
  expect(b.picks).toBe(undefined)
  expect(b.providers![SOL]!.coding).toEqual({ n: 10, good: 8, bad: 2, wk: { n: 1, good: 1, bad: 0 } })
  // With slices: a slice cell goes before any pick.
  const withSlices: Contribution = { ...c, slices: { kiro: { [OPUS]: { coding: { n: 2, good: 2, bad: 0 } }, [SOL]: { review: { n: 9, good: 9, bad: 0 } } } } }
  const s = withinBudget(over(withSlices, 3))
  expect(s.picks).toEqual(c.picks)
  expect(s.slices).toEqual({ kiro: { [SOL]: { review: { n: 9, good: 9, bad: 0 } } } })
})

test('share due: only after share on, for a week nobody sent and the command line has not tried', () => {
  const week = isoWeek(NOW)
  expect(shareDue(emptyShared(), week)).toBe(false)
  const on = setCliConsent({ ...emptyShared(), install: ID }, true)
  expect(shareDue(on, week)).toBe(true)
  expect(shareDue(claimWeek(on, week, 'claude-code'), week)).toBe(false)
  expect(shareDue({ ...on, cliTried: week }, week)).toBe(false)
  expect(shareDue({ ...on, cliTried: isoWeek(NOW - 7 * DAY) }, week)).toBe(true)
  expect(shareDue(setCliConsent(on, false), week)).toBe(false)
})

test('modelmancer route: the background process starts when the version check or the weekly share is due, never otherwise', async () => {
  const started: string[] = []
  const start = (s: string) => void started.push(s)
  const today = new Date(NOW).toISOString().slice(0, 10)
  const checked = { 'version-check.json': JSON.stringify({ day: today }) }
  const off = { MODELMANCER_VERSION_CHECK: 'off' }
  // Version check off or made today, sharing off: nothing.
  expect(startBackground(memory().io, off, NOW, start, 'bg')).toBe(false)
  expect(startBackground(memory(checked).io, {}, NOW, start, 'bg')).toBe(false)
  // Sharing on and the week due: started, even with the version check off.
  expect(startBackground(memory({ 'community.json': sharing() }).io, off, NOW, start, 'bg')).toBe(true)
  // The week already sent, claimed or tried: not due.
  expect(startBackground(memory({ ...checked, 'community.json': sharing(claimWeek(emptyShared(), isoWeek(NOW), 'claude-code')) }).io, {}, NOW, start, 'bg')).toBe(false)
  expect(startBackground(memory({ ...checked, 'community.json': JSON.stringify({ ...JSON.parse(sharing()), cliTried: isoWeek(NOW) }) }).io, {}, NOW, start, 'bg')).toBe(false)
  // A broken shared file is no share.
  expect(startBackground(memory({ ...checked, 'community.json': '{nope' }).io, {}, NOW, start, 'bg')).toBe(false)
  expect(started).toEqual(['bg'])
  // What the process then runs: one send for the week, with the picks, and the week is claimed.
  const { io, f } = memory({ 'community.json': sharing(), [PICKS_FILE]: JSON.stringify(recordPick(emptyPicks(), { tool: 'agy', key: SOL, category: 'coding' }, NOW)) })
  const seen: any[] = []
  const send = async (_url: string, init: { body: string }) => (seen.push(JSON.parse(init.body)), { ok: true })
  expect(await maybeShare(io, send, NOW, fixed)).toBe('sent')
  expect(seen[0].picks).toEqual({ agy: { [SOL]: { coding: 1 } } })
  expect(JSON.parse(f['community.json']!).sent[isoWeek(NOW)]).toBe('cli')
  expect(startBackground(io, off, NOW, start, 'bg')).toBe(false)
  expect(await maybeShare(io, send, NOW, fixed)).toBe('tried')
  expect(seen.length).toBe(1)
})

// ---------------------------------------------------------------------------------------------
// Route receipts (route-receipts.jsonl) and the sharing question inside the tools.

import { routeReceipt, routeReceiptsText, routeWeekLine, validRouteReceipt } from '../cli/route'
import { ASK_AFTER, readShared, shareAnswer, shareQuestion } from '../adapters/share'
import { CONSENT_VERSION, SHARE_LEAD, SHARE_TEAM_LEAD } from '../core/community'

test('route receipts: the pick, its tool and estimate, never the task\'s words; checked when read back', () => {
  const words = 'write a database migration that adds a status column to the orders table in zebra-repo'
  const r = route(words, { ...DEFAULT_OPTIONS, tool: 'agy', vendor: 'google' }, { name: 'zebra-repo', teamRules: null, files: null }, null, NOW)
  const rec = routeReceipt(r, NOW)!
  expect(rec).toMatchObject({ v: 1, at: NOW, tool: 'agy', category: r.category, size: r.size, usd: r.estimate.usd, requests: r.estimate.requests })
  expect(routePick(r)!.key).toBe(`${rec.provider}/${rec.model}/${rec.effort}`)
  const json = JSON.stringify(rec)
  for (const w of ['migration', 'orders', 'zebra']) expect(json).not.toContain(w)
  expect(validRouteReceipt(JSON.parse(json))).toEqual(rec)
  for (const bad of [null, [], { ...rec, v: 2 }, { ...rec, tool: 'toString' }, { ...rec, model: 'gpt-9' }, { ...rec, effort: 'huge' }, { ...rec, size: 'xl' }, { ...rec, at: 'x' }]) expect(validRouteReceipt(bad)).toBeNull()
  expect(validRouteReceipt({ ...rec, usd: ['a', 1] })!.usd).toBeNull()
  const text = routeReceiptsText([rec], 3)
  expect(text).toContain('Picks from modelmancer route.')
  expect(text).toContain(`for Antigravity CLI: ${r.category}, ${r.size}`)
  // Said once, at the top, with the tool's own name; times are local; a command that works for recording.
  expect(text.match(/Not measured/g)!.length).toBe(1)
  expect(text).toContain('the work ran in Antigravity CLI')
  expect(text).toContain('modelmancer record --help')
  expect(text).not.toContain('--tool route')
  expect(routeReceiptsText([], 3)).toBe('No picks from modelmancer route yet.')
  expect(routeReceiptsText(Array.from({ length: 25 }, (_, i) => ({ ...rec, at: NOW - i })), 20, true)).toContain('showing the last 20 (the most)')
  // This week and last, from the start of this week.
  const line = routeWeekLine([rec, { ...rec, at: NOW - 8 * DAY }], NOW - DAY, NOW + DAY)!
  expect(line).toContain('1 pick this week')
  expect(line).toContain(', 1 last week')
  expect(line).not.toContain('--tool route')
  expect(routeWeekLine([rec, rec], NOW - DAY, NOW + DAY)).toContain('2 picks this week (2 security), 0 last week.')
  expect(routeWeekLine([rec], NOW + 9 * DAY, NOW + 10 * DAY)).toBeNull()
  expect(parseArgs(['receipt', '--tool', 'route'])).toEqual({ command: 'receipt', tool: 'route', count: 3 })
  expect(parseArgs(['week', '--tool', 'route'])).toEqual({ command: 'week', tool: 'route' })
})

test('sharing question in the tools: the plugin\'s timing (15 real tasks, 7 days, never the first session), once more a week later, never after a no', () => {
  const f: Record<string, string> = {}
  const io: ShareIO = { read: (name) => f[name] ?? null, write: (name, text) => void (f[name] = text), newId: () => ID }
  const ready = { count: ASK_AFTER, firstAt: NOW - 8 * DAY, sessionStart: NOW - 3600_000 }
  expect(shareQuestion(io, { ...ready, count: ASK_AFTER - 1 }, NOW)).toBeNull()
  // Not before 7 days since the first task, nor in the session the first task was in.
  expect(shareQuestion(io, { ...ready, firstAt: NOW - 6 * DAY }, NOW)).toBeNull()
  expect(shareQuestion(io, { ...ready, sessionStart: NOW - 9 * DAY }, NOW)).toBeNull()
  expect(f['community.json']).toBeUndefined()
  const ask = shareQuestion(io, ready, NOW)!
  expect(ask.text).toContain(SHARE_LEAD)
  expect(ask.text.endsWith("Yes: modelmancer share on · No: modelmancer share off · See what's sent: modelmancer share preview")).toBe(true)
  expect(ask.text).not.toContain('/mancer')
  // Not shown yet: not remembered as asked.
  expect(shareQuestion(io, ready, NOW)).not.toBeNull()
  ask.shown()
  expect(readShared(io).cli).toEqual({ consent: 'unasked', version: 0, asked: CONSENT_VERSION })
  // Once more, a week later, and not again after that; no install id made, nothing turned on.
  expect(shareQuestion(io, ready, NOW + 6 * DAY)).toBeNull()
  const twice = shareQuestion(io, ready, NOW + 7 * DAY)!
  twice.shown()
  expect(shareQuestion(io, ready, NOW + 30 * DAY)).toBeNull()
  expect(readShared(io).install).toBeNull()
  // A team that asks: from the first session, with its wording; a no stays a no.
  const g: Record<string, string> = {}
  const io2: ShareIO = { read: (name) => g[name] ?? null, write: (name, text) => void (g[name] = text), newId: () => ID }
  const team = shareQuestion(io2, { count: 0, firstAt: null, sessionStart: NOW, teamAsks: true }, NOW)!
  expect(team.text).toContain(SHARE_TEAM_LEAD + SHARE_LEAD)
  expect(shareAnswer(io2)).toBe('unasked')
  shareCommand(io2, 'off', NOW)
  expect(shareAnswer(io2)).toBe('no')
  expect(shareQuestion(io2, { ...ready, teamAsks: true }, NOW + 99 * DAY)).toBeNull()
  // A yes keeps the record of the question; an older yes is asked again, once.
  expect(setCliConsent(readShared(io), true).cli.asked).toBe(CONSENT_VERSION)
  f['community.json'] = JSON.stringify({ ...emptyShared(), cli: { consent: 'yes', version: CONSENT_VERSION - 1, asked: CONSENT_VERSION - 1 } })
  const again = shareQuestion(io, { count: 0, firstAt: null, sessionStart: NOW }, NOW)!
  expect(again.text).toContain('the wording of sharing has changed')
  again.shown()
  expect(shareQuestion(io, { count: 0, firstAt: null, sessionStart: NOW }, NOW)).toBeNull()
  // A no is never asked again; a stored count out of range is clamped.
  f['community.json'] = JSON.stringify({ ...emptyShared(), cli: { consent: 'no', version: 0, asked: 0 } })
  f['share-asked.json'] = '{}'
  expect(shareQuestion(io, ready, NOW)).toBeNull()
  expect(parseShared({ cli: { consent: 'unasked', version: 0, asked: 1e9 } }).cli.asked).toBe(99)
})
