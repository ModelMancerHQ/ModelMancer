// What happens while a task runs: effort that waits for the next message, helpers that report later,
// copies of the conversation, and files a command writes. Invented work only.

import { expect, test } from 'claude-code/testing'
import { checkOf, shellCommands } from '../core/shell'
import { copyNudge, worthHelper } from '../core/split'
import { onClear, commandFiles, defaultEnv, type Env, initialState, noteRan, onCopy, onFileChange, onHelperId, onHelperOwnEffort, onHelperReport, onHelperStart, onPrompt, type State, thinkAboutFailure, thinkAboutRisk } from '../core/session'

const NOW = Date.UTC(2026, 11, 10, 12)
const env = (over: Partial<Env> = {}): Env => ({ ...defaultEnv(NOW), repo: 'demo', ...over })
const task = (text = 'Add a dark mode toggle to the settings page'): State => onPrompt({ ...initialState('on'), baseTier: 'opus', baseEffort: 'medium' }, text, env()).state
const helper = (s: State, id: string, job: 'read' | 'build' = 'read') => onHelperStart(s, id, { job, category: 'read', shift: 0, brief: 'Find every caller of parsePrice and list the files' })

test('a risky file asks for care at once where more effort has to wait', () => {
  const waits = onFileChange(task(), 'db/migrations/007_theme.sql', env({ effortWaits: true }))
  expect(waits.context.join(' ')).toContain('think through step by step what could break')
  expect(waits.notes.join(' ')).toContain('from your next message')
  const atOnce = onFileChange(task(), 'db/migrations/007_theme.sql', env())
  expect(atOnce.context.join(' ')).not.toContain('think through step by step')
  expect(atOnce.notes.join(' ')).not.toContain('from your next message')
  expect(thinkAboutFailure('npm test')).toContain('npm test failed again')
  expect(thinkAboutRisk('payments')).toContain('touches payments')
})

test('a helper in the background is done when its report comes, found by its own id', () => {
  let s = onHelperId(helper(task(), 'call-1'), 'call-1', 'agent-1')
  expect(s.task!.helpers[0]!.doneAt).toBe(null)
  const r = onHelperReport(s, { agent: 'agent-1' }, false, 'parsePrice is called in src/cart.ts and src/invoice.ts.', NOW + 5)
  expect(r.note).toBe(null)
  expect(r.state.task!.helpers[0]!.doneAt).toBe(NOW + 5)
  // An empty report is flagged, and counts against the pick; one nobody knows changes nothing.
  const empty = onHelperReport(s, { agent: 'agent-1' }, false, '', NOW)
  expect(empty.note).toContain('empty')
  expect(empty.state.task!.helpers[0]!.verdict).toBe('bad')
  expect(onHelperReport(s, { agent: 'other' }, false, '', NOW)).toEqual({ state: s, note: null })
  expect(onHelperOwnEffort(s, 'call-1').task!.helpers).toEqual([])
})

test('a copy of the conversation sent to search is said once a task', () => {
  const a = onCopy(task(), 'Search the codebase for every use of parsePrice and list the files')
  expect(a.nudge).toBe(copyNudge())
  expect(onCopy(a.state, 'Search the codebase for every use of lock and list the files').nudge).toBe(null)
  expect(onCopy(task(), 'Implement the settings page with the new toggle and its tests').nudge).toBe(null)
})

test('a helper is worth it only where its model is cheaper for that much reading', () => {
  expect(worthHelper('read', 'opus', 'medium', 'sonnet', 80_000)).toBe(true)
  expect(worthHelper('read', 'sonnet', 'medium', 'sonnet', 8_000)).toBe(false)
})

test('commands: what they write, and which check they run', () => {
  expect(commandFiles('echo "a" > src/a.txt', false)).toEqual(['src/a.txt'])
  expect(commandFiles('echo "a" > src/a.txt', true)).toEqual([])
  const check = (line: string) => shellCommands(line).map(checkOf).find(Boolean) ?? null
  expect(check('npm test')).not.toBe(null)
  expect(check('pip install pytest')).toBe(null)
})

test('the model and effort a request really ran at are kept with the task', () => {
  const s = noteRan(task(), { tier: 'opus', effort: 'medium' })
  expect(s.task!.ran).toEqual({ 'opus medium': 1 })
  expect(noteRan(noteRan(s, { tier: 'opus', effort: 'medium' }), { tier: 'opus', effort: 'low' }).task!.ran).toEqual({ 'opus medium': 2, 'opus low': 1 })
  expect(noteRan(initialState('on'), { tier: 'opus', effort: 'low' }).task).toBe(null)
})

test('a thank-you at low effort at the end invents no saving', () => {
  const usage = { input: 1, output: 1, cacheRead: 1, cacheWrite: 1, usd: 1, requests: 21 }
  let s = task()
  for (let i = 0; i < 20; i++) s = noteRan(s, { tier: 'opus', effort: 'medium' })
  const priced = (x: State) => onClear({ ...x, task: { ...x.task!, usage } }, env()).finished!.receipt
  const before = priced(s)
  expect(Math.abs(before.baselineUsd - 1)).toBeLessThan(1e-6)
  const after = priced(noteRan(onPrompt(s, 'thanks', env()).state, { tier: 'opus', effort: 'low' }))
  expect(after.chosen).toBe('opus medium')
  expect(after.baselineUsd).toBeGreaterThan(1)
  expect(after.baselineUsd).toBeLessThan(1.06)
  // All of it at low effort is another matter.
  expect(priced(noteRan(task(), { tier: 'opus', effort: 'low' })).baselineUsd).toBeGreaterThan(1.2)
})
