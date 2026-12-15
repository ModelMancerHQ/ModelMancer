// Better outcome detection: problems found later still count (in a later session, or by a failing
// check), approving an answer counts as a good sign, and a commit without tests is weaker evidence.
// All prompts and paths are invented.

import { expect, test } from 'claude-code/testing'
import { emptyLearned, judgeOutcome, outcomeWeight, recordOutcome, startKey } from '../core/learn'
import { defaultEnv, type FinishedRef, finishedRef, initialState, judge, LATER_REWORK_MS, mentions, onCommand, onFileChange, onPrompt } from '../core/session'

const NOW = 10_000_000_000
const HOUR = 3600_000
const env = (over: Partial<ReturnType<typeof defaultEnv>> = {}) => ({ ...defaultEnv(NOW), repo: 'demo', ...over })

/** A task finished in an earlier session, as the plugin keeps it. */
const earlier = (over: Partial<FinishedRef> = {}): FinishedRef => ({ id: 7, category: 'coding', shift: 0, size: 'medium', files: ['src/invoices/export.ts', 'src/invoices/pdf.ts'], endedAt: NOW - 20 * HOUR, risky: false, repo: 'demo', ...over })

const fixTask = (text = 'the invoice export is broken since yesterday, fix it', e = env()) => onPrompt(initialState('on'), text, e).state

// --- 1. Problems found later ---------------------------------------------------------------

test('finishedRef keeps the repository, the files changed and the end time', () => {
  const e = env()
  const s = onFileChange(onPrompt(initialState('on'), 'add a CSV option to the invoice export', e).state, 'src/invoices/export.ts', e).state
  const ref = finishedRef(s.task!, env({ now: NOW + 5 }))
  expect(ref.repo).toBe('demo')
  expect(ref.files).toEqual(['src/invoices/export.ts'])
  expect(ref.endedAt).toBe(NOW + 5)
  expect(ref.id).toBe(s.task!.id)
})

test('a fix in a later session that touches an earlier task\'s files marks that task as gone wrong', () => {
  const e = env({ recent: [earlier()] })
  const s = onFileChange(fixTask(undefined, e), 'src/invoices/export.ts', e).state
  expect(s.rework?.id).toBe(7)
  expect(s.rework?.files).toContain('src/invoices/export.ts')
})

test('a later fix counts only within three days, in the same repository, on the same files, when it sounds like a fix', () => {
  const late = env({ recent: [earlier({ endedAt: NOW - LATER_REWORK_MS - HOUR })] })
  expect(onFileChange(fixTask(undefined, late), 'src/invoices/export.ts', late).state.rework).toBeNull()
  const other = env({ recent: [earlier({ repo: 'another-repo' })] })
  expect(onFileChange(fixTask(undefined, other), 'src/invoices/export.ts', other).state.rework).toBeNull()
  const e = env({ recent: [earlier()] })
  expect(onFileChange(fixTask(undefined, e), 'src/billing/tax.ts', e).state.rework).toBeNull()
  const notFix = onPrompt(initialState('on'), 'add a CSV option to the invoice export', e).state
  expect(onFileChange(notFix, 'src/invoices/export.ts', e).state.rework).toBeNull()
})

test('only the most recent earlier task on that file is marked', () => {
  const e = env({ recent: [earlier({ id: 3, endedAt: NOW - 40 * HOUR }), earlier({ id: 9, endedAt: NOW - 2 * HOUR }), earlier({ id: 5, endedAt: NOW - 10 * HOUR })] })
  expect(onFileChange(fixTask(undefined, e), 'src/invoices/export.ts', e).state.rework?.id).toBe(9)
})

test('a check failing on a file an earlier task changed marks that task, unless this task changed the file', () => {
  const e = env({ recent: [earlier()] })
  const s = onPrompt(initialState('on'), 'add a discount field to the order form', e).state
  const out = 'FAIL tests/invoices.test.ts\n  at render (src/invoices/pdf.ts:42:7)\n1 failed'
  const failed = onCommand(s, 'npm test', true, out, e).state
  expect(failed.rework?.id).toBe(7)
  // This task changed pdf.ts itself: the failure is its own, not the earlier task's.
  const touched = onFileChange(s, 'src/invoices/pdf.ts', e).state
  expect(onCommand(touched, 'npm test', true, out, e).state.rework).toBeNull()
  // A passing run, or a command that is not a check, says nothing about earlier work.
  expect(onCommand(s, 'npm test', false, 'all passed (src/invoices/pdf.ts)', e).state.rework).toBeNull()
  expect(onCommand(s, 'cat src/invoices/pdf.ts', true, 'src/invoices/pdf.ts: no such file', e).state.rework).toBeNull()
  // A longer name that only starts like an earlier file is not that file.
  expect(onCommand(s, 'npm test', true, 'FAIL at src/invoices/pdf.tsx:3', e).state.rework).toBeNull()
  // A failure that names none of the earlier files marks nothing.
  expect(onCommand(s, 'npm test', true, 'FAIL src/orders/form.test.ts', e).state.rework).toBeNull()
})

test('mentions: a whole path, in any usual place in a test log', () => {
  expect(mentions('at render (src/a.ts:42:7)', 'src/a.ts')).toBe(true)
  expect(mentions('/Users/me/repo/src/a.ts failed', 'src/a.ts')).toBe(true)
  expect(mentions('src/a.ts', 'src/a.ts')).toBe(true)
  expect(mentions('FAIL "src/a.ts".', 'src/a.ts')).toBe(true)
  expect(mentions('src/a.tsx', 'src/a.ts')).toBe(false)
  expect(mentions('src/a.ts-old', 'src/a.ts')).toBe(false)
  expect(mentions('lib-src/a.ts', 'src/a.ts')).toBe(false)
  expect(mentions('anything', '')).toBe(false)
  // Paths with regex characters are matched literally.
  expect(mentions('fail in app/(shop)/page.tsx:1', 'app/(shop)/page.tsx')).toBe(true)
  expect(mentions('fail in app/xshopx/page.tsx', 'app/(shop)/page.tsx')).toBe(false)
})

// --- 2. Approving an answer ----------------------------------------------------------------

test('approving an answer counts as good when nothing was objected to', () => {
  let s = onPrompt(initialState('on'), 'how is the billing export structured? explain the flow', env()).state
  s = onPrompt(s, 'ok do it', env({ now: NOW + 60_000 })).state
  expect(s.task!.signals.approved).toBe(true)
  expect(judge(s.task!)).toBe('good')
  // An objection in the same task outweighs the approval.
  const objected = onPrompt(s, 'no, that is wrong, the export runs nightly', env({ now: NOW + 120_000 })).state
  expect(judge(objected.task!)).not.toBe('good')
})

test('judgeOutcome: approval is good only without objections; the bad rules still come first', () => {
  const base = { negative: 0, positive: 0, checksPassedAtEnd: null, committed: false, askedForHelp: false, reverted: false, approved: false }
  expect(judgeOutcome(base)).toBe('unknown')
  expect(judgeOutcome({ ...base, approved: true })).toBe('good')
  expect(judgeOutcome({ ...base, approved: true, negative: 1 })).toBe('bad')
  expect(judgeOutcome({ ...base, approved: true, reverted: true })).toBe('bad')
  expect(judgeOutcome({ ...base, approved: true, checksPassedAtEnd: false, negative: 2 })).toBe('bad')
  // Approved before the build, but the checks ended failing: not a good result.
  expect(judgeOutcome({ ...base, approved: true, checksPassedAtEnd: false })).toBe('unknown')
  // Signals saved by an older version have no approval field.
  const { approved: _, ...old } = base
  expect(judgeOutcome(old)).toBe('unknown')
})

// --- 3. A commit without tests is weaker evidence ------------------------------------------

test('a good result backed only by a commit weighs half; tests, praise or approval weigh fully', () => {
  const base = { negative: 0, positive: 0, checksPassedAtEnd: null, committed: false, askedForHelp: false, reverted: false, approved: false }
  expect(outcomeWeight({ ...base, committed: true })).toBe(0.5)
  expect(outcomeWeight({ ...base, committed: true, checksPassedAtEnd: true })).toBe(1)
  expect(outcomeWeight({ ...base, committed: true, positive: 1 })).toBe(1)
  expect(outcomeWeight({ ...base, committed: true, approved: true })).toBe(1)
  expect(outcomeWeight({ ...base, checksPassedAtEnd: true })).toBe(1)
  // Bad results always count fully.
  expect(outcomeWeight({ ...base, committed: true, negative: 2 })).toBe(1)
})

test('weak good results move a cheaper start half as fast', () => {
  const k = startKey('demo', 'coding')
  let full = emptyLearned()
  let half = emptyLearned()
  for (let i = 0; i < 28; i++) {
    full = recordOutcome(full, 'demo', 'coding', 0, 'good', 1, false, NOW + i, 1, 0, 'medium')
    half = recordOutcome(half, 'demo', 'coding', 0, 'good', 1, false, NOW + i, 0.5, 0, 'medium')
  }
  expect(half.starts[k]!.byShift['0']!.n).toBeLessThan(full.starts[k]!.byShift['0']!.n)
  expect(Math.abs(half.starts[k]!.byShift['0']!.good - full.starts[k]!.byShift['0']!.good / 2)).toBeLessThan(1e-9)
  // Cheaper tasks went well too: full evidence moves the start, half the evidence does not yet.
  for (let i = 0; i < 6; i++) {
    full = recordOutcome(full, 'demo', 'coding', -1, 'good', 0.7, false, NOW + 30 + i, 1, 0, 'medium')
    half = recordOutcome(half, 'demo', 'coding', -1, 'good', 0.7, false, NOW + 30 + i, 0.5, 0, 'medium')
  }
  expect(full.starts[k]!.shift).toBeLessThan(0)
  expect(half.starts[k]!.shift).toBe(0)
})
