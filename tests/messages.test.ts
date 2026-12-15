// The permanent test set: every example in messages.ts read by the real rules. Work at too little
// effort is the worst mistake this plugin can make, so those lists allow no exception.

import { expect, test } from 'claude-code/testing'

import { accepts, kindOf, readTask, satisfied } from '../core/classify'
import { applied, defaultEnv, initialState, onPrompt } from '../core/session'
import { AFTER_PRAISE, ORDERS, PAIRS, PRAISE, ROUTINE, THANKS, WORK } from './messages'

const TASK = 'add a settings page with profile and theme'
const PLAN = 'make a plan for a workout tracking app with login and charts'

/** The messages of one conversation, `gap` apart: how the last was read, its effort, and how the first task ended. */
function say(messages: string[], gap = 600_000) {
  let s = initialState('on')
  let now = 1_000_000_000_000
  let effort = ''
  let kind = ''
  let outcome: string | null = null
  for (const m of messages) {
    now += gap
    const env = { ...defaultEnv(now), rand: () => 0.5 }
    const r = onPrompt(s, m, env)
    s = r.state
    kind = r.kind
    outcome ??= r.finished?.receipt.outcome ?? null
    effort = applied(s, env)?.effort ?? ''
  }
  return { effort, kind, outcome }
}
const lowOnes = (list: string[], before: string[] = [], gap?: number) => list.filter((m) => say([...before, m], gap).effort === 'low')

test('work never runs at low effort, whatever came before it', () => {
  expect(lowOnes(WORK)).toEqual([])
  expect(WORK.filter((m) => readTask(m).quick)).toEqual([])
  for (const before of [TASK, 'run the tests']) expect(lowOnes(WORK, [before])).toEqual([])
})

test('a complaint or a wish behind a thank-you never runs at low effort', () => {
  for (const before of [TASK, 'run the tests', PLAN]) expect(lowOnes(AFTER_PRAISE, [before])).toEqual([])
  expect(lowOnes(AFTER_PRAISE, [TASK], 30_000)).toEqual([])
})

test('a short order never runs at low effort', () => {
  for (const before of [TASK, PLAN]) expect(lowOnes(ORDERS, [before])).toEqual([])
  expect(lowOnes(ORDERS, [TASK], 30_000)).toEqual([])
  // "continue" goes on with what was there, so after a routine step it is one too.
  expect(lowOnes(ORDERS, ['run the tests'])).toEqual(['continue', 'weiter'])
})

test('routine steps and plain thanks run at low effort', () => {
  expect(ROUTINE.filter((m) => say([m]).effort !== 'low')).toEqual([])
  expect(THANKS.filter((m) => say([TASK, m]).effort !== 'low')).toEqual([])
})

test('only praise that is sure counts as a success; a complaint or a wish never does', () => {
  const counted = (m: string) => kindOf(m) === 'positive' && satisfied(m)
  expect([...AFTER_PRAISE, ...WORK, ...ORDERS].filter(counted)).toEqual([])
  expect(THANKS.filter((m) => !counted(m))).toEqual([])
  // The rest of the praise teaches nothing. This number may only grow.
  expect(PRAISE.filter(counted).length).toBeGreaterThanOrEqual(54)
  // And so it is learned: the task a message like this follows is no success.
  const ended = (m: string) => say([TASK, m, 'write a blog post about our pricing']).outcome
  // Going on to the next piece takes the last one as done.
  expect(AFTER_PRAISE.filter((m) => ended(m) === 'good')).toEqual(['great, next: permissions for teams'])
  for (const m of ['thanks, it works now', 'super, der Fehler ist weg', 'yes', 'ok', 'lgtm', 'go ahead', 'yes please', 'ok, do it', 'sounds good, go ahead', 'yes, 1 to 4', 'yes, the second one', 'ok, ship it', 'ja, mach weiter', 'great, go ahead']) expect(`${m}: ${ended(m)}`).toBe(`${m}: good`)
})

test('a go-ahead that goes on to complain is not taken as one by learning', () => {
  for (const m of ['ok thanks, search is down', 'yep works, flickers though', 'ok, the page is blank', 'yes, but the total is wrong']) expect(`${m}: ${accepts(m)}`).toBe(`${m}: false`)
  for (const m of ['ok', 'yes, run the migration', 'ok go', 'looks good, merge it', 'yes, option B']) expect(`${m}: ${accepts(m)}`).toBe(`${m}: true`)
})

test('praise and go-aheads with a catch teach nothing', () => {
  for (const m of ['thanks, the failing test is back', 'great, the broken page is back', 'great, the wrong total is back now', 'danke, fast', 'super, fast', 'oh great', 'great, again']) expect(`${m}: ${satisfied(m)}`).toBe(`${m}: false`)
  for (const m of ['ok, deploy does not work', 'ok, push rejected', 'ok, start page is blank', 'ok, next page is blank', 'ok, run hangs', 'great, build hangs', 'ok, Build ist rot', 'ok, Deploy h\u00e4ngt', 'yes, the first one is wrong', 'yes, the last one broke login', 'ok, do it again', 'do it right', 'ok, go back to the old version', 'ok, change it back', 'ok, do not do that', 'ja, mach es r\u00fcckg\u00e4ngig', 'ja, mach das nicht', 'fix it', 'ok, fix this mess']) expect(`${m}: ${accepts(m)}`).toBe(`${m}: false`)
  for (const m of ['yes', 'ok', 'ja', 'mach das', 'ja bitte', 'yes please', 'ok, push it', 'yes, add the filter', 'do all four', 'yes, the second one', 'go ahead and merge it', 'ok, deploy', 'ja, mach weiter', 'yes, do that']) expect(`${m}: ${accepts(m)}`).toBe(`${m}: true`)
})

test('German is read as its English', () => {
  const read = (m: string) => {
    const kind = kindOf(m)
    return kind === 'new-task' ? `${kind} ${readTask(m).category}` : kind
  }
  const same = PAIRS.filter(([de, en]) => read(de) === read(en)).length
  expect(same).toBeGreaterThanOrEqual(96)
})
