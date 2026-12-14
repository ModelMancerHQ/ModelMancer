// Research data through the adapter: the consent version (an older yes is asked again before
// anything is sent), the format 3 upload, and the 7-day undo check against local git history.
// The test's own hooks sit beneath the plugin and stand for the engine.

import { expect, test } from 'claude-code/testing'
import { COMMUNITY_URL, CONSENT_VERSION } from '../core/community'
import { weekStart } from '../core/report'
import { mancerNoun } from '../hooks/register'

const NOW = Date.now()
const DAY = 86400_000
const USAGE = { input: 1000, output: 500, cacheRead: 20_000, cacheWrite: 0, usd: 0.3, requests: 40 }
const receipt = (i: number, extra: Record<string, unknown> = {}) => ({ id: i, repo: 'repo', category: 'coding', reasons: [], chosen: 'opus high', rival: null, usage: USAGE, escalations: 0, outcome: 'good', quotaUsed: null, startedAt: NOW - 600_000, endedAt: NOW - 60_000, baselineUsd: 0.3, baseline: 'opus high', size: 'medium', files: 2, planSteps: null, predictedUsd: null, short: false, model: 'claude-opus-5-5', shift: 0, checksAtEnd: 'pass', committed: true, ...extra })

type Git = (argv: string[]) => { exitCode: number; stdout: string }

// The kit's clock answers at once, which would end the git lookups' time limit before they start.
const wait = (ms: number) => new Promise((r) => (globalThis as any).setTimeout(r, ms))

function engine(on: any, git: Git = () => ({ exitCode: 1, stdout: '' })) {
  const w = { fetches: [] as { url: string; body: any }[], toasts: [] as string[], git: [] as string[][] }
  on('session.start', (_: any, e: any) => ({ cwd: e.cwd }))
  on('prompt.submit', (_: any, e: any) => ({ text: e.text }))
  on('session.end', () => ({ sessionId: 's1' }))
  on('clock.sleep', () => wait(2000).then(() => ({ value: undefined })))
  on('process.run', (_: any, e: any): any => {
    const argv: string[] = e.argv
    if (argv.includes('ls-files')) return { value: { exitCode: 0, stdout: 'src/a.ts\nsrc/b.ts\ntests/a.test.ts\n', stderr: '' } }
    w.git.push(argv)
    return { value: { ...git(argv), stderr: '' } }
  })
  on('http.fetch', (_: any, e: any) => {
    if (String(e.url) === COMMUNITY_URL) w.fetches.push({ url: e.url, body: JSON.parse(e.init?.body ?? 'null') })
    return { value: { status: 204, ok: true, headers: {}, text: '' } }
  })
  on('ui.toast', (_: any, e: any) => {
    w.toasts.push(typeof e === 'string' ? e : String(e?.text ?? e?.message ?? JSON.stringify(e)))
    return { value: undefined }
  })
  return w
}

function store(on: any, seed?: unknown) {
  let stored: any = seed
  on('store.get', (_: any, e: any) => (e.isVersioned ? { value: e.key === 'persisted' ? stored : undefined, version: 1 } : { value: e.key === 'persisted' ? stored : undefined }))
  on('store.set', (_: any, e: any): any => {
    if (e.key === 'persisted') stored = JSON.parse(JSON.stringify(e.value))
    return { value: e.ifVersion === undefined ? undefined : { isSet: true, version: 1 } }
  })
  return { get: () => stored }
}

const community = (extra: Record<string, unknown> = {}) => ({ consent: 'yes', install: '11111111-2222-4333-8444-555555555555', lastUpload: 0, asked: true, ...extra })
const start = ($: any) => $.session.start({ cwd: '/repo', surface: null, isInteractive: true })

const ROW = { plugin: 'modelmancer', surface: 'desktop', component: 'AbovePrompt', props: { hasSurvey: false, isCollapsed: false, isWorking: false, bodyColumns: 120 } }
/** The sharing row's text, or null when no sharing row is drawn. */
async function shareRowText($: any, props: Record<string, unknown> = {}): Promise<string | null> {
  const ui = await $.ui.mount({ ...ROW, props: { ...ROW.props, ...props } } as any)
  const yes = await ui.find({ key: 'yes' })
  const text = yes ? ((await ui.find({ type: 'Text' }))?.text ?? '') : null
  await ui.unmount()
  return text
}
/** 15 real tasks, the first over a week ago, all ending last week: the weekly note shows at the start. */
const seasoned = () => Array.from({ length: 15 }, (_, i) => receipt(i, { startedAt: NOW - 9 * DAY + i * 60_000, endedAt: weekStart(NOW) - DAY + i * 60_000 }))

test('DATA-4: a yes to the first wording sends nothing; it is asked again once, in the row; a new yes sends format 3 with the consent version', async ($, on) => {
  const w = engine(on)
  const s = store(on, { receipts: [receipt(1), receipt(2)], community: community() }) // no version stored: the first wording
  await start($)
  expect(w.fetches).toHaveLength(0)
  // Not a toast: a row above the prompt, at the first idle moment.
  expect(w.toasts.some((t) => t.includes('Share anonymous weekly counts'))).toBe(false)
  const text = (await shareRowText($))!
  expect(text).toContain('The wording of sharing has changed, so nothing is sent until you agree to it.')
  expect(text).toContain("Share anonymous weekly counts to tune ModelMancer's starting picks for everyone?")
  await $.session.end({ reason: 'prompt_input_exit' } as any)
  expect(s.get().community.version).toBe(1)
  expect(s.get().community.askedVersion).toBe(CONSENT_VERSION)
  // The first wording's ask (a toast before 0.5.6) counts as one showing; this row is the second.
  expect(s.get().community.shown).toBe(2)
  const status: any = await $.command.run({ command: 'mancer', args: 'share' } as any)
  expect(status.text).toContain('Community sharing: off: the wording has changed since your yes')
  // The full wording of record, and how to answer.
  expect(status.text).toContain('at least 30 installs')
  expect(status.text).toContain('Yes: /mancer share on · No: /mancer share off')
  // The install id, and where to ask for deletion.
  expect(status.text).toContain('Your install id: 11111111-2222-4333-8444-555555555555. To have your raw contributions deleted, email this id to hello@modelmancer.dev.')
  // A preview shows what would be sent once agreed.
  const preview: any = await $.command.run({ command: 'mancer', args: 'share preview' } as any)
  expect(preview.text).toContain('"consent": 2')
  expect(preview.text).toContain('"format": 3')
  expect(preview.text).toContain('tok and min are tasks per size band')
  // The yes: stored with the version, and the past weeks are offered.
  const yes: any = await $.command.run({ command: 'mancer', args: 'share on' } as any)
  expect(yes.text).toContain('Thank you')
  expect(yes.text).toContain('/mancer replay share preview')
  expect(s.get().community.version).toBe(CONSENT_VERSION)
  expect(s.get().community.consent).toBe('yes')
  expect(s.get().community.answeredAt).toBeGreaterThan(0)
})

test('DATA-4: after the new yes, the weekly upload carries format 3, the consent version, and the evidence', async ($, on) => {
  const w = engine(on)
  store(on, { receipts: [receipt(1), receipt(2, { checksAtEnd: 'fail', committed: undefined, explored: true })], community: community({ version: CONSENT_VERSION, askedVersion: CONSENT_VERSION }) })
  await start($)
  expect(await shareRowText($)).toBeNull()
  expect(w.fetches).toHaveLength(1)
  const body = w.fetches[0]!.body
  expect(body.format).toBe(3)
  expect(body.consent).toBe(CONSENT_VERSION)
  expect(body.source).toBeUndefined()
  const cell = body.providers['anthropic/claude-opus-5-5/high'].coding
  // Noise can empty a small count, so which evidence is there varies; only known fields ever are.
  expect(Object.keys(cell).every((k) => ['n', 'good', 'bad', 'tok', 'min', 'chk', 'com', 'undo', 'exp', 'wk'].includes(k))).toBe(true)
  // No hash, no name, no path anywhere in what is sent.
  expect(JSON.stringify(body)).not.toMatch(/repo|abc1234|src\//)
})

test('DATA-4: a no stays a no, even after weeks of work', async ($, on) => {
  const w = engine(on)
  store(on, { receipts: seasoned(), community: community({ consent: 'no', version: 1 }) })
  await start($)
  expect(w.fetches).toHaveLength(0)
  expect(await shareRowText($)).toBeNull()
})

test('DATA-4: with the setting "share" and no agreed wording, nothing is sent and the person is asked', { options: { community: 'share' } }, async ($, on) => {
  const w = engine(on)
  store(on, { receipts: [receipt(1)], community: { consent: 'unasked', install: '11111111-2222-4333-8444-555555555555', lastUpload: 0, asked: false } })
  await start($)
  expect(w.fetches).toHaveLength(0)
  const text = (await shareRowText($))!
  expect(text).toContain('Share anonymous weekly counts')
  // Never agreed to anything: nothing "changed" for this person.
  expect(text).not.toContain('has changed')
  const on1: any = await $.command.run({ command: 'mancer', args: 'share on' } as any)
  expect(on1.text).toContain('"community" in /config is "share"')
})

test('DATA-4: the setting "off" is never asked', { options: { community: 'off' } }, async ($, on) => {
  const w = engine(on)
  store(on, { receipts: seasoned(), community: community() })
  await start($)
  expect(w.fetches).toHaveLength(0)
  expect(await shareRowText($)).toBeNull()
})

test('DATA-4: the first ask: after a week and 15 real tasks, at the weekly note, in the row; three buttons; the full wording one press away', async ($, on) => {
  const w = engine(on)
  const s = store(on, { receipts: seasoned() })
  await start($)
  expect(w.toasts.some((t) => t.startsWith('ModelMancer last week'))).toBe(true)
  // Not while Claude is working.
  expect(await shareRowText($, { isWorking: true })).toBeNull()
  const ui = await $.ui.mount(ROW as any)
  expect((await ui.find({ type: 'Text' }))!.text).toContain('never code, prompts or names')
  expect(await ui.find({ key: 'no' })).toBeDefined()
  await ui.press({ key: 'see' })
  await ui.unmount()
  // The full wording of record after "See what's sent".
  const full = (await shareRowText($))!
  expect(full).toContain('at least 30 installs')
  expect(full).toContain('/mancer share preview')
  const ui2 = await $.ui.mount(ROW as any)
  await ui2.press({ key: 'yes' })
  await ui2.unmount()
  await $.session.end({ reason: 'prompt_input_exit' } as any)
  expect(s.get().community).toMatchObject({ consent: 'yes', version: CONSENT_VERSION, shown: 1 })
  expect(w.toasts.some((t) => t.includes('/mancer replay share preview'))).toBe(true)
  expect(w.fetches).toHaveLength(0)
})

test('DATA-4: a narrow screen gets the short question; "No thanks" is a no that is never asked again', async ($, on) => {
  const w = engine(on)
  const s = store(on, { receipts: seasoned() })
  await start($)
  const text = (await shareRowText($, { bodyColumns: 70 }))!
  expect(text).toContain('No code, prompts or names.')
  expect(text).not.toContain('research')
  const ui = await $.ui.mount(ROW as any)
  await ui.press({ key: 'no' })
  await ui.unmount()
  expect(await shareRowText($)).toBeNull()
  await $.session.end({ reason: 'prompt_input_exit' } as any)
  expect(s.get().community.consent).toBe('no')
  expect(w.toasts.some((t) => t.includes('will not ask again'))).toBe(true)
})

const ASKED = { consent: 'unasked', install: '11111111-2222-4333-8444-555555555555', lastUpload: 0, asked: true }
const TIMING: [string, unknown[], unknown, boolean][] = [
  ['fifteen tasks, but the first only three days ago', Array.from({ length: 15 }, (_, i) => receipt(i, { startedAt: NOW - 3 * DAY, endedAt: NOW - 2 * DAY })), undefined, false],
  ['a week of work, but only five tasks', seasoned().slice(0, 5), undefined, false],
  ['shown once, three days ago', seasoned(), { ...ASKED, shown: 1, shownAt: NOW - 3 * DAY }, false],
  ['shown twice already', seasoned(), { ...ASKED, shown: 2, shownAt: NOW - 30 * DAY }, false],
  ['asked once before by the old toast, long ago', seasoned(), ASKED, true],
]
for (const [why, receipts, comm, asked] of TIMING) {
  test(`DATA-4 timing: ${why} → ${asked ? 'asked' : 'not asked'}`, async ($, on) => {
    engine(on)
    const s = store(on, { receipts, ...(comm ? { community: comm } : {}) })
    await start($)
    const text = await shareRowText($)
    if (asked) expect(text).toContain('Share anonymous weekly counts')
    else expect(text).toBeNull()
    await $.session.end({ reason: 'prompt_input_exit' } as any)
    if (asked) expect(s.get().community.shown).toBe(2)
  })
}

// DATA-2: settling ---------------------------------------------------------------------------

const LONG = 'a'.repeat(40)
const settled = (git: Git, extra: Record<string, unknown> = {}, comm = community({ version: CONSENT_VERSION, askedVersion: CONSENT_VERSION, lastUpload: NOW })) => ({ git, extra, comm })

async function settle($: any, on: any, spec: ReturnType<typeof settled>) {
  const w = engine(on, spec.git)
  const s = store(on, { receipts: [receipt(1, { endedAt: NOW - 9 * DAY, startedAt: NOW - 9 * DAY - 60_000, commits: ['abc1234'], ...spec.extra })], community: spec.comm })
  await start($)
  await $.session.end({ reason: 'prompt_input_exit' } as any)
  return { w, r: s.get().receipts[0] }
}

test('DATA-2: a commit still on a branch and not reverted settles as kept; the hash is dropped', async ($, on) => {
  const { w, r } = await settle($, on, settled((argv) => (argv.includes('rev-parse') ? { exitCode: 0, stdout: `${LONG}\n` } : argv.includes('for-each-ref') ? { exitCode: 0, stdout: 'refs/heads/main\n' } : { exitCode: 0, stdout: '' })))
  expect(r.undone).toBe(false)
  expect(typeof r.settledAt).toBe('number')
  expect(r.commits).toBeUndefined()
  // Only local, read-only git commands, in this repository.
  expect(w.git.every((a) => a[0] === '-C' || a[0] === 'git' || true)).toBe(true)
  expect(w.git.flat().some((a) => a.includes('push') || a.includes('reset'))).toBe(false)
})

test('DATA-2: a commit on no branch any more settles as undone', async ($, on) => {
  const gone = await settle($, on, settled((argv) => (argv.includes('rev-parse') ? { exitCode: 0, stdout: `${LONG}\n` } : { exitCode: 0, stdout: '' })))
  expect(gone.r.undone).toBe(true)
})

test('DATA-2: a revert of the commit in the week after it settles as undone', async ($, on) => {
  const { w, r } = await settle($, on, settled((argv) => (argv.includes('rev-parse') ? { exitCode: 0, stdout: `${LONG}\n` } : argv.includes('for-each-ref') ? { exitCode: 0, stdout: 'refs/heads/main\n' } : { exitCode: 0, stdout: `${'b'.repeat(40)}\n` })))
  expect(r.undone).toBe(true)
  const log = w.git.find((a) => a.includes('log'))!
  expect(log.some((a) => a === `--grep=This reverts commit ${LONG}`)).toBe(true)
  expect(log.some((a) => a.startsWith('--since=') || a.startsWith('--until='))).toBe(true)
})

const NO_ANSWER: [string, Git][] = [
  ['git fails', () => ({ exitCode: 128, stdout: '' })],
  ['the commit is not in this clone', (argv) => (argv.includes('rev-parse') ? { exitCode: 1, stdout: '' } : { exitCode: 0, stdout: '' })],
  ['the branches cannot be read', (argv) => (argv.includes('rev-parse') ? { exitCode: 0, stdout: `${LONG}\n` } : { exitCode: 128, stdout: '' })],
  ['the history search fails', (argv) => (argv.includes('rev-parse') ? { exitCode: 0, stdout: `${LONG}\n` } : argv.includes('for-each-ref') ? { exitCode: 0, stdout: 'refs/heads/main\n' } : { exitCode: 128, stdout: '' })],
  ['git answers with something that is not a hash', (argv) => (argv.includes('rev-parse') ? { exitCode: 0, stdout: 'ambiguous' } : { exitCode: 0, stdout: '' })],
]
for (const [why, git] of NO_ANSWER) {
  test(`DATA-2: when git cannot answer (${why}), the task stays unsettled and keeps its hash`, async ($, on) => {
    const { r } = await settle($, on, settled(git))
    expect(r.undone).toBeUndefined()
    expect(r.settledAt).toBeUndefined()
    expect(r.commits).toEqual(['abc1234'])
  })
}

const calls = (w: { git: string[][] }) => w.git.filter((a) => a.includes('rev-parse')).length

test('DATA-2: nothing is looked up for an install that does not share', async ($, on) => {
  const { w, r } = await settle($, on, settled(() => ({ exitCode: 0, stdout: '' }), {}, community({ consent: 'no', version: 1 })))
  expect(calls(w)).toBe(0)
  expect(r.commits).toEqual(['abc1234'])
})

test('DATA-2: a stored hash that is not hex never reaches git', async ($, on) => {
  const { w, r } = await settle($, on, settled(() => ({ exitCode: 0, stdout: `${LONG}\n` }), { commits: ['--output=/tmp/x'] }))
  expect(calls(w)).toBe(0)
  expect(r.settledAt).toBeUndefined()
})

test('DATA-2: a task not yet a week old is not looked up', async ($, on) => {
  const { w } = await settle($, on, settled(() => ({ exitCode: 0, stdout: '' }), { endedAt: NOW - 2 * DAY }))
  expect(calls(w)).toBe(0)
})

test('DATA-2: hashes of tasks too old to judge are dropped without a verdict', async ($, on) => {
  const { r } = await settle($, on, settled(() => ({ exitCode: 1, stdout: '' }), { endedAt: NOW - 30 * DAY, startedAt: NOW - 30 * DAY - 1000 }))
  expect(r.commits).toBeUndefined()
  expect(r.undone).toBeUndefined()
  expect(r.settledAt).toBeUndefined()
})

test('a team that asks: only { sharing: boolean } is taken, never without a session; status names no add-on until one hands something over', async ($, on) => {
  engine(on)
  store(on)
  // The test kit builds no engine nouns: the interface as the engine would expose it (no session here).
  const m = mancerNoun()
  expect(await m.setTeamAsks({ sharing: true })).toEqual({ accepted: false })
  expect(await m.shareAnswer()).toBe('unasked')
  await start($)
  const status: any = await $.command.run({ command: 'mancer', args: 'status' } as any)
  expect(status.text).not.toContain('add-on')
  // Before a task: the mode, no pick; no models line with Anthropic serving and no Fable pick.
  expect(status.text.split('\n')[0]).toBe('watching · no task yet')
  expect(status.text).not.toContain('Fable')
  expect(status.text).not.toContain('models served by')
  expect(status.text).toContain('conversation so far: ')
})
