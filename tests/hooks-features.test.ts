// Version 0.2.0 features through the adapter: the 👍/👎 row and its reasons, /mancer week and
// stretch, the Monday note, the commit reviewer's verdict, the fresh-session nudge, and what the
// community preview now carries. The test's own hooks sit beneath the plugin and stand for the engine.

import { expect, test } from 'claude-code/testing'
import { weekStart } from '../core/report'
import { keepMode, modeReply } from '../hooks/register'
import { ADDON } from './addon'

function engine(on: any, cacheRead = 20_000, refuses = false) {
  on('session.start', (_: any, e: any) => ({ cwd: e.cwd }))
  on('prompt.submit', (_: any, e: any) => (refuses ? { drop: true } : { text: e.text }))
  on('turn.step', async function* (_: any, e: any) {
    return { turnId: e.turnId, index: e.index, answer: '', toolUses: [], stopReason: 'end_turn', usage: { input_tokens: 2000, output_tokens: 800, cache_read_input_tokens: cacheRead, cache_creation_input_tokens: 0, model: e.model } }
  })
  on('session.end', () => ({ sessionId: 's1' }))
}

async function step($: any, n: number) {
  const s = $.turn.step({ turnId: `t${n}`, index: 0, model: 'claude-opus-5-5', effort: 'medium', messageCount: n })
  for await (const _ of s) {
    // drain
  }
  return s.result
}

/** A store as Claude Code keeps it, seeded with `seed`; `get()` reads what the plugin saved. */
function store(on: any, seed?: unknown) {
  let stored: any = seed
  on('store.get', (_: any, e: any) => (e.isVersioned ? { value: e.key === 'persisted' ? stored : undefined, version: 1 } : { value: e.key === 'persisted' ? stored : undefined }))
  on('store.set', (_: any, e: any): any => {
    if (e.key === 'persisted') stored = JSON.parse(JSON.stringify(e.value))
    return { value: e.ifVersion === undefined ? undefined : { isSet: true, version: 1 } }
  })
  return { get: () => stored }
}

/** Every notice the plugin shows. */
function toasts(on: any): string[] {
  const seen: string[] = []
  on('ui.toast', (_: any, e: any) => {
    seen.push(typeof e === 'string' ? e : String(e?.text ?? e?.message ?? JSON.stringify(e)))
    return { value: undefined }
  })
  return seen
}

const ROW = { plugin: 'modelmancer', surface: 'desktop', component: 'AbovePrompt', props: { hasSurvey: false, isCollapsed: false, isWorking: false, bodyColumns: 120 } } as const

test('👍/👎 row: shown after real work, a reason after the verdict, and both kept on the receipt and in the counts', { options: { mode: 'on' } }, async ($, on) => {
  engine(on)
  on('tool.call', (): any => ({ ref: 1, result: {}, text: 'ok', isError: false }))
  const s = store(on)
  toasts(on)
  await $.session.start({ cwd: '/repo', surface: 'desktop', isInteractive: true } as any)
  await $.prompt.submit({ text: 'Add a dark mode toggle to the settings page' } as any)
  await step($, 1)
  // Nothing changed yet: no row.
  let ui = await $.ui.mount(ROW as any)
  expect(await ui.find({ type: 'Button' })).toBeUndefined()
  await ui.unmount()
  await $.tool.call({ tool: 'Edit', file_path: '/repo/src/settings/theme.ts', old_string: 'a', new_string: 'b' } as any)
  // Not while Claude is still working, nor in a collapsed band.
  ui = await $.ui.mount({ ...ROW, props: { ...ROW.props, isWorking: true } } as any)
  expect(await ui.find({ type: 'Button' })).toBeUndefined()
  await ui.unmount()
  ui = await $.ui.mount({ ...ROW, props: { ...ROW.props, isCollapsed: true } } as any)
  expect(await ui.find({ type: 'Button' })).toBeUndefined()
  await ui.unmount()
  ui = await $.ui.mount(ROW as any)
  expect(await ui.find({ type: 'Button' })).toBeDefined()
  await ui.press({ key: 'down' })
  await ui.unmount()
  ui = await $.ui.mount(ROW as any)
  await ui.press({ key: 'too-weak' })
  await ui.unmount()
  // Answered: the row is gone for this task.
  ui = await $.ui.mount(ROW as any)
  expect(await ui.find({ type: 'Button' })).toBeUndefined()
  await ui.unmount()
  await $.prompt.submit({ text: 'Write the release notes for version 3 of the app' } as any)
  await $.session.end({ reason: 'prompt_input_exit' } as any)
  const r = s.get().receipts[0]
  expect(r.feedback).toBe('down')
  expect(r.feedbackWhy).toBe('too-weak')
  expect(r.outcome).toBe('bad')
  expect(s.get().features.why).toEqual({ [r.category]: { 'too-weak': 1 } })
  expect(s.get().features.feedback).toEqual({ [`${r.guessed}|down`]: 1 })
  expect(s.get().bandIgnored).toBe(0)
})

test('👍/👎 row: passed over three times, it asks only every fifth task; off in the settings, never', { options: { mode: 'on' } }, async ($, on) => {
  engine(on)
  on('tool.call', (): any => ({ ref: 1, result: {}, text: 'ok', isError: false }))
  const s = store(on, { bandIgnored: 3 })
  await $.session.start({ cwd: '/repo', surface: 'desktop', isInteractive: true } as any)
  await $.prompt.submit({ text: 'Add a dark mode toggle to the settings page' } as any)
  await step($, 1)
  await $.tool.call({ tool: 'Edit', file_path: '/repo/src/settings/theme.ts', old_string: 'a', new_string: 'b' } as any)
  const ui = await $.ui.mount(ROW as any)
  // Task 1 is not a fifth task.
  expect(await ui.find({ type: 'Button' })).toBeUndefined()
  await ui.unmount()
  expect(s.get()?.bandIgnored ?? 3).toBe(3)
})

test('👍/👎 row: off when the feedback setting is off', { options: { mode: 'on', feedback: false } }, async ($, on) => {
  engine(on)
  on('tool.call', (): any => ({ ref: 1, result: {}, text: 'ok', isError: false }))
  store(on)
  await $.session.start({ cwd: '/repo', surface: 'desktop', isInteractive: true } as any)
  await $.prompt.submit({ text: 'Add a dark mode toggle to the settings page' } as any)
  await step($, 1)
  await $.tool.call({ tool: 'Edit', file_path: '/repo/src/settings/theme.ts', old_string: 'a', new_string: 'b' } as any)
  const ui = await $.ui.mount(ROW as any)
  expect(await ui.find({ type: 'Button' })).toBeUndefined()
  await ui.unmount()
})

test('/mancer week and /mancer stretch answer; stretch can be set for the session', { options: { mode: 'on' } }, async ($, on) => {
  engine(on)
  store(on)
  await $.session.start({ cwd: '/repo', surface: null, isInteractive: true })
  const week: any = await $.command.run({ command: 'mancer', args: 'week' } as any)
  expect(week.text).toContain('this machine · week since')
  const status: any = await $.command.run({ command: 'mancer', args: 'stretch' } as any)
  expect(status.text).toContain('Stretch mode: auto · not active now')
  const set: any = await $.command.run({ command: 'mancer', args: 'stretch off' } as any)
  expect(set.text).toContain('Stretch mode for this session: off')
  const after: any = await $.command.run({ command: 'mancer', args: 'stretch' } as any)
  expect(after.text).toContain('Stretch mode: off')
})

test('the Monday note: once a week, about last week', async ($, on) => {
  engine(on)
  const seen = toasts(on)
  const endedAt = weekStart(Date.now()) - 86400_000
  const usage = { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, usd: 0.5, requests: 12 }
  const receipt = { id: 7, category: 'coding', reasons: [], chosen: 'opus high', rival: null, usage, escalations: 0, outcome: 'good', quotaUsed: null, startedAt: endedAt - 600_000, endedAt, repo: 'repo', baselineUsd: 0.4, baseline: 'opus medium', size: 'medium', files: 1, planSteps: null, predictedUsd: null }
  const s = store(on, { receipts: [receipt] })
  await $.session.start({ cwd: '/repo', surface: null, isInteractive: true })
  expect(seen.some((t) => t.includes('ModelMancer last week: 1 task,'))).toBe(true)
  await $.session.end({ reason: 'prompt_input_exit' } as any)
  expect(s.get().reportedWeek).toMatch(/^\d{4}-W\d{2}$/)
})

test('commit review: a note for the person once per diff, and the commit goes ahead', { options: { mode: 'on' } }, async ($, on) => {
  engine(on)
  store(on)
  const seen = toasts(on)
  const staged = Array.from({ length: 9 }, (_, i) => `src/ui/c${i}.tsx`).join('\n')
  on('process.run', (_: any, e: any): any => {
    if (e.argv.includes('--cached')) return { value: { exitCode: 0, stdout: staged + '\n', stderr: '' } }
    return { value: { exitCode: 1, stdout: '', stderr: '' } }
  })
  on('tool.call', (): any => ({ ref: 1, result: {}, text: 'ok', isError: false }))
  await $.session.start({ cwd: '/repo', surface: null, isInteractive: true })
  await $.prompt.submit({ text: 'Add a dark mode toggle to the settings page' } as any)
  await step($, 1)
  const first: any = await $.tool.call({ tool: 'Bash', command: 'git commit -m "dark mode"' } as any)
  expect(first?.deny).toBeUndefined()
  expect(first?.text).toBe('ok')
  expect(seen.filter((t) => t.includes('A review before it goes in may be worth it')).length).toBe(1)
  await $.tool.call({ tool: 'Bash', command: 'git commit -m "dark mode"' } as any)
  expect(seen.filter((t) => t.includes('A review before it goes in may be worth it')).length).toBe(1)
})

test('commit review through an add-on: $.mancer.review holds once per diff, and the reviewer\'s verdict reaches the receipt and the counts', { options: { mode: 'on' }, plugins: [ADDON] }, async ($, on) => {
  engine(on)
  const s = store(on)
  const staged = Array.from({ length: 9 }, (_, i) => `src/ui/c${i}.tsx`).join('\n')
  on('process.run', (_: any, e: any): any => {
    if (e.argv.includes('--cached')) return { value: { exitCode: 0, stdout: staged + '\n', stderr: '' } }
    return { value: { exitCode: 1, stdout: '', stderr: '' } }
  })
  on('tool.call', (_: any, e: any): any => ({ ref: 1, result: {}, text: e.tool === 'Agent' ? 'Two problems in c3.tsx.\nREVIEW: ISSUES' : 'ok', isError: false }))
  await $.session.start({ cwd: '/repo', surface: null, isInteractive: true })
  await $.prompt.submit({ text: 'Add a dark mode toggle to the settings page' } as any)
  await step($, 1)
  const held: any = await $.tool.call({ tool: 'Bash', command: 'git commit -m "dark mode"' } as any)
  expect(String(held?.deny ?? held?.text ?? '')).toContain('9 files')
  expect(String(held?.deny ?? held?.text ?? '')).toContain('REVIEW: CLEAN')
  await $.tool.call({ tool: 'Agent', prompt: 'review the staged diff', tool_use_id: 'tu1' } as any)
  // Held once: the same diff goes through the second time, with no note on screen either.
  const again: any = await $.tool.call({ tool: 'Bash', command: 'git commit -m "dark mode"' } as any)
  expect(again?.deny).toBeUndefined()
  await $.prompt.submit({ text: 'Write the release notes for version 3 of the app' } as any)
  await $.session.end({ reason: 'prompt_input_exit' } as any)
  expect(s.get().receipts[0].review).toBe('issues')
  expect(s.get().features.review).toEqual({ many: { n: 1, issues: 1 } })
})

test('fresh nudge: an unrelated task in a long conversation; following it is counted', { options: { mode: 'on' } }, async ($, on) => {
  engine(on, 300_000)
  const asked: string[] = []
  on('session.compact', (_: any, e: any): any => {
    asked.push(e.instructions)
    return { messages: [{ role: 'user', text: 'summary', toolUses: [] }], tokensBefore: 300_000, tokensAfter: 12_000 }
  })
  on('tool.call', (): any => ({ ref: 1, result: {}, text: 'ok', isError: false }))
  const seen = toasts(on)
  const s = store(on)
  await $.session.start({ cwd: '/repo', surface: null, isInteractive: true })
  await $.prompt.submit({ text: 'Add a dark mode toggle to the settings page' } as any)
  await step($, 1)
  await $.tool.call({ tool: 'Edit', file_path: '/repo/src/settings/theme.ts', old_string: 'a', new_string: 'b' } as any)
  await $.prompt.submit({ text: 'Write the onboarding guide for new contributors' } as any)
  // Nothing at the prompt, where it could not be acted on: a row once Claude is done.
  expect(seen.some((t) => t.includes('tokens'))).toBe(false)
  let ui = await $.ui.mount({ ...ROW, props: { ...ROW.props, isWorking: true } } as any)
  expect(await ui.find({ type: 'Button' })).toBeUndefined()
  await ui.unmount()
  ui = await $.ui.mount(ROW as any)
  expect(await ui.find({ key: 'later' })).toBeDefined()
  await ui.press({ key: 'shorten' })
  await ui.unmount()
  await new Promise((r) => setTimeout(r, 10))
  expect(asked[0]).toContain('decisions made and why')
  expect(seen.filter((t) => t.includes('shorte')).join('|')).toContain('from 300k to 12k tokens')
  ui = await $.ui.mount(ROW as any)
  expect(await ui.find({ key: 'shorten' })).toBeUndefined()
  await ui.unmount()
  await $.session.end({ reason: 'prompt_input_exit' } as any)
  expect(s.get().features.nudge).toEqual({ shown: 1, followed: 1 })
  expect(s.get().nudge.ignored).toBe(0)
})

test('Shorten it in the desktop app: the call is refused there, so the command runs', { options: { mode: 'on' } }, async ($, on) => {
  engine(on, 300_000)
  const ran: string[] = []
  on('tool.call', (): any => ({ ref: 1, result: {}, text: 'ok', isError: false }))
  on('session.compact', (): any => {
    throw new Error('not available in a headless session')
  })
  on('command.run', { command: 'compact' }, (_: any, e: any): any => {
    ran.push(e.args)
    return {}
  })
  const seen = toasts(on)
  const s = store(on)
  await $.session.start({ cwd: '/repo', surface: null, isInteractive: true })
  await $.prompt.submit({ text: 'Add a dark mode toggle to the settings page' } as any)
  await step($, 1)
  await $.prompt.submit({ text: 'Write the onboarding guide for new contributors' } as any)
  const ui = await $.ui.mount(ROW as any)
  await ui.press({ key: 'shorten' })
  await ui.unmount()
  await new Promise((r) => setTimeout(r, 10))
  expect(ran[0]).toContain('decisions made and why')
  expect(seen.some((t) => t.includes('the conversation is shorter now'))).toBe(true)
  await $.session.end({ reason: 'prompt_input_exit' } as any)
  expect(s.get().features.nudge).toEqual({ shown: 1, followed: 1 })
})

test('Shorten it: gone after /clear, at most once an hour, and before the rating', { options: { mode: 'on' } }, async ($, on) => {
  engine(on, 300_000)
  on('tool.call', (): any => ({ ref: 1, result: {}, text: 'ok', isError: false }))
  store(on)
  await $.session.start({ cwd: '/repo', surface: null, isInteractive: true })
  await $.prompt.submit({ text: 'Add a dark mode toggle to the settings page' } as any)
  await step($, 1)
  await $.prompt.submit({ text: 'Write the onboarding guide for new contributors' } as any)
  await $.tool.call({ tool: 'Edit', file_path: '/repo/docs/guide.md', old_string: 'a', new_string: 'b' } as any)
  const offered = async () => {
    const ui = await $.ui.mount(ROW as any)
    const there = (await ui.find({ key: 'shorten' })) !== undefined
    await ui.unmount()
    return there
  }
  expect(await offered()).toBe(true)
  // Passed over; another unrelated task in the same hour does not ask again.
  await $.prompt.submit({ text: 'Find the root cause of the flaky login test' } as any)
  expect(await offered()).toBe(false)
  await $.session.end({ reason: 'clear' } as any)
  expect(await offered()).toBe(false)
})

test('/mancer handoff: where the prompt is refused, the person gets the instruction to send', { options: { mode: 'on' } }, async ($, on) => {
  engine(on, undefined, true)
  const seen = toasts(on)
  store(on)
  await $.session.start({ cwd: '/repo', surface: null, isInteractive: true })
  await $.command.run({ command: 'mancer', args: 'handoff' } as any)
  await new Promise((r) => setTimeout(r, 10))
  expect(seen.some((x) => x.includes('Send this to Claude'))).toBe(true)
})

test('community preview carries the feature counts: fixed labels and numbers only', { options: { mode: 'on' } }, async ($, on) => {
  engine(on)
  on('tool.call', (): any => ({ ref: 1, result: {}, text: 'ok', isError: false }))
  store(on)
  await $.session.start({ cwd: '/repo', surface: null, isInteractive: true })
  await $.prompt.submit({ text: 'Add a dark mode toggle to the settings page' } as any)
  await step($, 1)
  await $.prompt.submit({ text: 'm:good value' } as any)
  await $.prompt.submit({ text: 'Write the release notes for version 3 of the app' } as any)
  const preview: any = await $.command.run({ command: 'mancer', args: 'share preview' } as any)
  expect(preview.text).toContain('"features"')
  expect(preview.text).toContain('"value"')
  expect(preview.text).not.toContain('dark mode')
  expect(preview.text).not.toContain('settings')
})

const WATCHED = { watched: { tasks: 12, lighter: 7, more: 2 } }

test('turn-on row: after enough watched tasks, while not mid-work, once; Turn on lets it pick; counted as asked', async ($, on) => {
  engine(on)
  const seen = toasts(on)
  const s = store(on, WATCHED)
  await $.session.start({ cwd: '/repo', surface: 'desktop', isInteractive: true } as any)
  await $.prompt.submit({ text: 'Add a dark mode toggle to the settings page' } as any)
  // A question with buttons now, not a note.
  expect(seen.some((t) => t.includes('ModelMancer has watched'))).toBe(false)
  let ui = await $.ui.mount({ ...ROW, props: { ...ROW.props, isWorking: true } } as any)
  expect(await ui.find({ key: 'on' })).toBeUndefined()
  await ui.unmount()
  ui = await $.ui.mount(ROW as any)
  expect(await ui.find({ text: /has watched 12 tasks: it would have picked a lighter setting for 7 and more care for 2\. Let it pick, now and in new sessions\?/ })).toBeDefined()
  expect(await ui.find({ key: 'watch' })).toBeDefined()
  await ui.press({ key: 'on' })
  await ui.unmount()
  // Answered: gone, and on mode for this session (the test kit has no /config to keep it in).
  ui = await $.ui.mount(ROW as any)
  expect(await ui.find({ key: 'on' })).toBeUndefined()
  await ui.unmount()
  expect(seen.some((t) => t.startsWith('ModelMancer is on: it picks the model and effort for each task.'))).toBe(true)
  // A real task, not a short turn: 8 requests; then nothing more is asked this session.
  for (let i = 1; i <= 8; i++) await step($, i)
  await $.prompt.submit({ text: 'Write the release notes for version 3 of the app' } as any)
  ui = await $.ui.mount(ROW as any)
  expect(await ui.find({ key: 'on' })).toBeUndefined()
  await ui.unmount()
  await $.session.end({ reason: 'prompt_input_exit' } as any)
  expect(s.get().observeNudge.shown).toBe(1)
})

test('turn-on row: Keep watching means never again; passed over, it is gone at the next message', async ($, on) => {
  engine(on)
  const seen = toasts(on)
  const s = store(on, WATCHED)
  await $.session.start({ cwd: '/repo', surface: 'desktop', isInteractive: true } as any)
  await $.prompt.submit({ text: 'Add a dark mode toggle to the settings page' } as any)
  let ui = await $.ui.mount({ ...ROW, props: { ...ROW.props, bodyColumns: 60 } } as any)
  expect(await ui.find({ text: /would have picked differently in 9 of 12 tasks\. Let it pick\?/ })).toBeDefined()
  await ui.unmount()
  // Passed over: the next message ends it for this session.
  await $.prompt.submit({ text: 'Write the release notes for version 3 of the app' } as any)
  ui = await $.ui.mount(ROW as any)
  expect(await ui.find({ key: 'on' })).toBeUndefined()
  await ui.unmount()
  await $.session.end({ reason: 'prompt_input_exit' } as any)
  expect(s.get().observeNudge).toMatchObject({ shown: 1, optedOut: false })
  expect(seen.some((t) => t.includes('keeps watching'))).toBe(false)
})

test('turn-on row: asked again another day; Keep watching ends it for good', async ($, on) => {
  engine(on)
  const seen = toasts(on)
  const s = store(on, { ...WATCHED, observeNudge: { shown: 1, lastAt: 0, optedOut: false } })
  await $.session.start({ cwd: '/repo', surface: 'desktop', isInteractive: true } as any)
  await $.prompt.submit({ text: 'Add a dark mode toggle to the settings page' } as any)
  let ui = await $.ui.mount(ROW as any)
  await ui.press({ key: 'watch' })
  await ui.unmount()
  expect(seen).toContain('ModelMancer keeps watching and will not ask again. /mancer on lets it pick any time.')
  ui = await $.ui.mount(ROW as any)
  expect(await ui.find({ key: 'on' })).toBeUndefined()
  await ui.unmount()
  await $.session.end({ reason: 'prompt_input_exit' } as any)
  expect(s.get().observeNudge).toMatchObject({ shown: 2, optedOut: true })
})

test('observe nudge: never after the person chose observe; /mancer on says how to keep it on', async ($, on) => {
  engine(on)
  const seen = toasts(on)
  const s = store(on, WATCHED)
  await $.session.start({ cwd: '/repo', surface: null, isInteractive: true })
  await $.command.run({ command: 'mancer', args: 'observe' } as any)
  await $.prompt.submit({ text: 'Add a dark mode toggle to the settings page' } as any)
  expect(seen.some((t) => t.includes('ModelMancer has watched'))).toBe(false)
  const ui = await $.ui.mount(ROW as any)
  expect(await ui.find({ key: 'on' })).toBeUndefined()
  await ui.unmount()
  const onReply: any = await $.command.run({ command: 'mancer', args: 'on' } as any)
  // The test kit has no /config list: the choice lasts for the session, and the reply says how to keep it.
  expect(onReply.text).toContain('This lasts for this session; to keep it, set mode to on in /config under ModelMancer.')
  await $.session.end({ reason: 'prompt_input_exit' } as any)
  expect(s.get().observeNudge.optedOut).toBe(true)
})

test('observe nudge: not when the setting is on', { options: { mode: 'on' } }, async ($, on) => {
  engine(on)
  const seen = toasts(on)
  store(on, WATCHED)
  await $.session.start({ cwd: '/repo', surface: null, isInteractive: true })
  await $.prompt.submit({ text: 'Add a dark mode toggle to the settings page' } as any)
  const ui = await $.ui.mount(ROW as any)
  expect(await ui.find({ key: 'on' })).toBeUndefined()
  await ui.unmount()
  const onReply: any = await $.command.run({ command: 'mancer', args: 'on' } as any)
  expect(onReply.text).toMatch(/^ModelMancer is on: /)
})

test('keepMode: the choice goes to the plugin\'s mode row in /config, unless a trusted source owns it', async () => {
  const fake = (rows: any[], deny?: string) => {
    const set: any[] = []
    return { set, $: { config: { list: async () => rows, set: async (a: any) => (set.push(a), deny ? { deny } : { value: a.value }) } } }
  }
  const row = (o: any = {}) => ({ key: 'modelmancer.mode', provider: { plugin: 'modelmancer' }, isLocked: false, value: 'observe', ...o })
  let f = fake([{ key: 'theme', provider: { plugin: 'engine' }, isLocked: false, value: 'dark' }, row()])
  expect(await keepMode(f.$, 'on')).toBe('kept')
  expect(f.set).toEqual([{ key: 'modelmancer.mode', value: 'on' }])
  f = fake([row({ value: 'on' })])
  expect(await keepMode(f.$, 'on')).toBe('kept')
  expect(f.set).toEqual([])
  f = fake([row({ isLocked: true })])
  expect(await keepMode(f.$, 'on')).toBe('locked')
  expect(f.set).toEqual([])
  expect(await keepMode(fake([row()], 'another plugin refused').$, 'on')).toBe('not kept')
  expect(await keepMode(fake([row({ provider: { plugin: 'modelmancer-pro' } })]).$, 'on')).toBe('not kept')
  expect(await keepMode({}, 'on')).toBe('not kept')
  expect(modeReply('on', 'kept')).toBe('ModelMancer is on: it picks the model and effort for each task. Start a message with m:opus, m:sonnet or m:high to choose yourself; that stays until m:auto. New sessions keep this.')
  expect(modeReply('observe', 'locked')).toContain("This lasts for this session: your organization's settings choose the mode for new sessions.")
  expect(modeReply('off', 'not kept')).toContain('to keep it, set mode to off in /config under ModelMancer.')
})

// Reading each new task with a small model: asked about once, in the row.
const UNSURE = ['sort out what we said about the thing from yesterday please', 'have another look at the second one, our partner mentioned it', 'and what about the other topic from last week, take care of it']

function reader(on: any) {
  const asked: any[] = []
  on('model.complete', (_: any, e: any) => {
    asked.push(e)
    return { value: { isAnswered: true, text: '{"kind": "legal", "sensitive": false}', usage: { input_tokens: 50, output_tokens: 10, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }, model: 'claude-haiku-5-5' } }
  })
  return asked
}

async function unsureTasks($: any) {
  for (const [i, text] of UNSURE.entries()) {
    await $.command.run({ command: 'clear', args: '' } as any).catch(() => {})
    await $.prompt.submit({ text } as any)
    await step($, i + 1)
  }
}

test('reading row: nothing is sent before a yes; after it every new task is read', { options: { mode: 'on' } }, async ($, on) => {
  engine(on)
  toasts(on)
  const asked = reader(on)
  const s = store(on, { watched: { tasks: 0, lighter: 0, more: 0 } })
  await $.session.start({ cwd: '/repo', surface: 'desktop', isInteractive: true } as any)
  await $.prompt.submit({ text: 'New task: ' + UNSURE[0], origin: { kind: 'composer' } } as any)
  await $.prompt.submit({ text: 'New task: ' + UNSURE[1], origin: { kind: 'composer' } } as any)
  await $.prompt.submit({ text: 'New task: ' + UNSURE[2], origin: { kind: 'composer' } } as any)
  let ui = await $.ui.mount(ROW as any)
  expect(await ui.find({ text: /Let Haiku, a small model, read each new task first\? It gets your message \(up to 1,500 characters/ })).toBeDefined()
  expect(asked.length).toBe(0)
  await ui.press({ key: 'yes' })
  await ui.unmount()
  ui = await $.ui.mount(ROW as any)
  expect(await ui.find({ key: 'yes' })).toBeUndefined()
  await ui.unmount()
  await $.prompt.submit({ text: 'New task: check what we agreed on with the landlord about the garden', origin: { kind: 'composer' } } as any)
  expect(asked.length).toBe(1)
  expect(JSON.stringify(asked[0])).toContain('landlord')
  const status: any = await $.command.run({ command: 'mancer', args: 'status' } as any)
  expect(status.text).toContain('reading tasks with a small model: on (asked 1 time')
  await $.session.end({ reason: 'prompt_input_exit' } as any)
  expect(s.get().reading).toBe('yes')
})

test('reading: the command turns it on and off; asked once, it is not asked again', { options: { mode: 'on' } }, async ($, on) => {
  engine(on)
  toasts(on)
  const asked = reader(on)
  const s = store(on, { reading: 'asked' })
  await $.session.start({ cwd: '/repo', surface: 'desktop', isInteractive: true } as any)
  for (const t of UNSURE) await $.prompt.submit({ text: 'New task: ' + t, origin: { kind: 'composer' } } as any)
  const ui = await $.ui.mount(ROW as any)
  expect(await ui.find({ key: 'yes' })).toBeUndefined()
  await ui.unmount()
  const run = async (args: string) => ((await $.command.run({ command: 'mancer', args } as any)) as any).text as string
  expect(await run('reading')).toContain('Reading tasks with a small model: off.')
  expect(await run('reading maybe')).toContain('/mancer reading on or off')
  expect(await run('reading on')).toContain('Haiku reads each new task from now on')
  await $.prompt.submit({ text: 'New task: check what we agreed on with the landlord about the garden', origin: { kind: 'composer' } } as any)
  expect(asked.length).toBe(1)
  expect(await run('reading off')).toContain('by their words alone')
  await $.prompt.submit({ text: 'New task: check what we agreed on with the neighbours about the fence', origin: { kind: 'composer' } } as any)
  expect(asked.length).toBe(1)
  await $.session.end({ reason: 'prompt_input_exit' } as any)
  expect(s.get().reading).toBe('no')
})

test('reading: only the person\'s own messages are sent, and a stored no wins over the setting', { options: { mode: 'on', secondOpinion: true } }, async ($, on) => {
  engine(on)
  toasts(on)
  const asked = reader(on)
  store(on, { reading: 'asked' })
  await $.session.start({ cwd: '/repo', surface: 'desktop', isInteractive: true } as any)
  for (const kind of ['task-notification', 'peer', 'channel', 'scheduled-trigger', 'plugin', 'unclassified']) {
    await $.prompt.submit({ text: `New task: check what we agreed on with the landlord about the garden, ${kind}`, origin: { kind, name: 'x', server: 'x' } } as any)
    expect(`${kind}: ${asked.length}`).toBe(`${kind}: 0`)
  }
  for (const [i, kind] of ['composer', 'bridge', 'sdk'].entries()) {
    await $.prompt.submit({ text: `New task: check what we agreed on with the landlord about the garden, ${kind}`, origin: { kind } } as any)
    expect(`${kind}: ${asked.length}`).toBe(`${kind}: ${i + 1}`)
  }
  await $.command.run({ command: 'mancer', args: 'reading off' } as any)
  await $.prompt.submit({ text: 'New task: check what we agreed on with the neighbours about the fence', origin: { kind: 'composer' } } as any)
  expect(asked.length).toBe(3)
})

test('reading: an answer that comes after another task began changes nothing', { options: { mode: 'on', secondOpinion: true } }, async ($, on) => {
  engine(on)
  toasts(on)
  let release: () => void = () => {}
  const gate = new Promise<void>((r) => { release = r })
  let calls = 0
  on('model.complete', async () => {
    const n = ++calls
    if (n === 1) await gate
    return { value: { isAnswered: n === 1, text: '{"kind": "apps", "sensitive": false}', usage: { input_tokens: 50, output_tokens: 10, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }, model: 'claude-haiku-5-5' } } as any
  })
  store(on, { reading: 'yes' })
  await $.session.start({ cwd: '/repo', surface: 'desktop', isInteractive: true } as any)
  const first = $.prompt.submit({ text: 'New task: write a blog post about our garden project and the spring planting', origin: { kind: 'composer' } } as any)
  for (let i = 0; i < 5000 && calls < 1; i++) await Promise.resolve()
  expect(calls).toBe(1)
  const second = $.prompt.submit({ text: 'New task: design the architecture for the new reporting service', origin: { kind: 'composer' } } as any)
  for (let i = 0; i < 5000 && calls < 2; i++) await Promise.resolve()
  expect(calls).toBe(2)
  release()
  await Promise.all([first, second])
  const why = ((await $.command.run({ command: 'mancer', args: 'why' } as any)) as any).text as string
  expect(why).toContain('architecture')
  expect(why).not.toContain('a step in an app')
})
