// The desktop app runs Claude Code without a prompt of its own (isInteractive false) and says it is
// there by attaching. From then on someone can read a notice and answer a question.

import { expect, test } from 'claude-code/testing'

type Set = { key: string; value: any }

function engine(on: any, sets: Set[], toasts: string[], asked: string[]) {
  on('session.start', (_: any, e: any) => ({ cwd: e.cwd }))
  on('session.attach', (_: any, e: any) => ({ clientId: e.clientId }))
  on('prompt.submit', (_: any, e: any) => ({ text: e.text }))
  on('store.get', (_: any, e: any) => (e.isVersioned ? { value: undefined, version: 0 } : { value: undefined }))
  on('env.get', () => ({ value: undefined }))
  on('ui.status', () => ({ value: undefined }))
  on('store.set', (_: any, e: any): any => {
    sets.push({ key: e.key, value: e.value })
    return { value: e.ifVersion === undefined ? undefined : { isSet: true, version: 1 } }
  })
  on('ui.toast', (_: any, e: any) => {
    toasts.push(e.text)
    return { value: undefined }
  })
  on('http.fetch', (_: any, e: any): any => {
    asked.push(e.url)
    return { value: { ok: true, status: 200, text: '{"latest":"0.0.1"}', headers: {} } }
  })
}

const tick = () => new Promise((r) => setTimeout(r, 20))
const attach = ($: any, clientId = 'app') => $.session.attach({ surface: 'desktop', clientId })
const welcome = (toasts: string[]) => toasts.filter((t) => t.includes('/mancer status')).length

test('no app and no prompt: nobody is told anything', { options: { mode: 'on' } }, async ($, on) => {
  const toasts: string[] = []
  const asked: string[] = []
  engine(on, [], toasts, asked)
  await $.session.start({ cwd: '/repo', surface: null, isInteractive: false })
  await tick()
  expect(toasts).toEqual([])
  expect(asked).toEqual([])
})

test('the desktop app attaches after the start: welcome and version check come then, once', { options: { mode: 'on' } }, async ($, on) => {
  const sets: Set[] = []
  const toasts: string[] = []
  const asked: string[] = []
  engine(on, sets, toasts, asked)
  await $.session.start({ cwd: '/repo', surface: null, isInteractive: false })
  await attach($)
  await attach($, 'phone')
  await tick()
  expect(welcome(toasts)).toBe(1)
  expect(asked.filter((u) => u.includes('/v1/version')).length).toBe(1)
  // Stored at once, so the next session does not welcome again.
  expect(sets.some((s) => s.key === 'persisted' && s.value.welcomed === true)).toBe(true)
})

test('the app attaches before the start: the start does it, once', { options: { mode: 'on' } }, async ($, on) => {
  const toasts: string[] = []
  engine(on, [], toasts, [])
  await attach($)
  expect(toasts).toEqual([])
  await $.session.start({ cwd: '/repo', surface: null, isInteractive: false })
  await tick()
  expect(welcome(toasts)).toBe(1)
})

const HARD = 'Prove why this scheduling algorithm can starve a waiting task, derive the tight bound mathematically and reason through every edge case'

test('Fable included in the plan: weighed in the desktop app, never in a run with nobody there', { options: { mode: 'on', fable: 'included' } }, async ($, on) => {
  engine(on, [], [], [])
  const pick = async () => ((await $.command.run({ command: 'mancer', args: 'status' } as any)) as any).text as string
  await $.session.start({ cwd: '/repo', surface: null, isInteractive: false })
  await $.prompt.submit({ text: HARD } as any)
  expect(await pick()).not.toContain('Fable')
  await attach($)
  await $.prompt.submit({ text: `New task. ${HARD} for the new cache as well` } as any)
  expect(await pick()).toContain('Fable')
})

test('what is said once waits until someone is there: what is wrong in the team rules', { options: { mode: 'on' } }, async ($, on) => {
  const toasts: string[] = []
  engine(on, [], toasts, [])
  on('fs.read', (): any => ({ value: '{ not json' }))
  await $.session.start({ cwd: '/repo', surface: null, isInteractive: false })
  expect(toasts).toEqual([])
  await attach($)
  await tick()
  expect(toasts.some((t) => t.includes('.modelmancer.json'))).toBe(true)
})
