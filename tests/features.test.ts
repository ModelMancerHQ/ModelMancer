// Version 0.2.0 features: stretch mode, the fresh-session nudge, the commit review's verdict, the
// person's 👍/👎 with a reason, the weekly report, and how each feeds community learning.
// All prompts, paths and numbers are invented.

import { expect, test } from 'claude-code/testing'
import { type Advice, adviceReview, lessonOf } from '../core/advice'
import { parseOverrides } from '../core/classify'
import {
  aggregate,
  buildContribution,
  canonical,
  type CommunityDefaults,
  countFeedback,
  countNudge,
  countReview,
  countStretch,
  countWhy,
  defaultChanges,
  emptyFeatureCounts,
  hasCounts,
  ranCheaper,
  tallyReceipts,
  validContribution,
  validDefaults,
  validFeatureCounts,
  withFeatureCells,
} from '../core/community'
import { emptyLearned, judgeOutcome, outcomeWeight, reasonDirection, recordOutcome, startKey, wrongReason } from '../core/learn'
import { DEFAULT_LIMITS } from '../core/planner'
import { weekNote, weekReport, weekStart, weekSums } from '../core/report'
import { needsReview, REVIEW_MANY, reviewRequest } from '../core/review'
import {
  defaultEnv,
  feedbackThanks,
  FRESH_AT,
  freshNudge,
  freshNudgeMemory,
  giveFeedback,
  initialState,
  judge,
  markWrong,
  levelOf,
  nudgeAfterTask,
  emptyWatched,
  OBSERVE_NUDGE_AFTER,
  OBSERVE_NUDGE_MAX,
  observeNudge,
  observeNudgeMemory,
  pickDirection,
  watchTask,
  onFileChange,
  onHelperDone,
  onPrompt,
  onReviewHeld,
  type Receipt,
  reviewVerdict,
  rungIndex,
  type State,
  stretchWanted,
} from '../core/session'
import { insightLines } from '../community-server/proposal'

const NOW = Date.UTC(2026, 11, 10, 12) // a Thursday
const HOUR = 3600_000
const env = (over: Partial<ReturnType<typeof defaultEnv>> = {}) => ({ ...defaultEnv(NOW), repo: 'demo', ...over })
const subscription = { ...DEFAULT_LIMITS, billing: 'subscription' as const }

/** A state whose weekly limit is `used`% and rising 4%/hour, resetting in three days. */
function nearLimit(used = 88): State {
  const reset = new Date(NOW + 3 * 24 * HOUR).toISOString()
  return {
    ...initialState('on'),
    quotaSamples: [
      { at: NOW - 2 * HOUR, weekly: used - 8, fiveHour: 10, weeklyResetsAt: reset },
      { at: NOW, weekly: used, fiveHour: 12, weeklyResetsAt: reset },
    ],
  }
}

const base = { negative: 0, positive: 0, checksPassedAtEnd: null, committed: false, askedForHelp: false, reverted: false, approved: false }

// --- 1. Stretch mode ------------------------------------------------------------------------

test('stretch: on near a subscription limit that would run out before it resets; off, on and pay-per-use as set', () => {
  const e = env({ limits: subscription })
  expect(stretchWanted(nearLimit(88), e)).toContain('weekly limit is 88% used')
  expect(stretchWanted(nearLimit(70), e)).toBeNull() // not near the limit yet
  expect(stretchWanted(nearLimit(88), env({ limits: { ...DEFAULT_LIMITS, billing: 'pay-per-use' } }))).toBeNull()
  expect(stretchWanted(nearLimit(88), env({ limits: subscription, stretch: 'off' }))).toBeNull()
  expect(stretchWanted(initialState('on'), env({ stretch: 'on' }))).toBe('turned on')
  expect(stretchWanted(initialState('on'), env({ limits: { ...subscription, limitReached: true } }))).toContain('credits')
  // A slow pace that lasts until the reset is no reason to stretch.
  const slow = nearLimit(88)
  slow.quotaSamples[0] = { ...slow.quotaSamples[0]!, weekly: 87.9 }
  expect(stretchWanted(slow, e)).toBeNull()
})

test('stretch: routine work starts one step cheaper, announced once; floors, risky work and the lowest start stay', () => {
  const e = env({ limits: subscription })
  const r = onPrompt(nearLimit(), 'Add a dark mode toggle to the settings page', e)
  const t = r.state.task!
  expect(t.stretch).toBe(-1)
  expect(levelOf(t)).toBe(t.learnedShift - 1)
  expect(rungIndex(t, e)).toBeLessThanOrEqual(rungIndex({ ...t, stretch: 0 }, e))
  expect(r.notes.join(' ')).toContain('stretch mode')
  // The next task in the same session is not announced again.
  const again = onPrompt(r.state, 'Now add a font size option to the settings page', env({ limits: subscription, now: NOW + 60_000 }))
  expect(again.notes.join(' ')).not.toContain('stretch mode')
  // Debugging keeps its floor; a risky reading and an already cheaper start are not stretched further.
  expect(onPrompt(nearLimit(), 'The checkout crashes on submit, find the root cause and fix it', e).state.task!.stretch).toBe(0)
  expect(onPrompt(nearLimit(), 'Write the migration that drops the legacy payments table in production', e).state.task!.stretch).toBe(0)
  // Money work reads as risky: never stretched.
  expect(onPrompt(nearLimit(), 'Add a CSV export button to the invoices page', e).state.task!.stretch).toBe(0)
  const cheaper = { ...e, learned: { ...emptyLearned(), starts: { [startKey('demo', 'coding')]: { shift: -1, byShift: { '-1': { n: 20, good: 20, bad: 0, usd: 5 } }, changedAt: 0, why: '' } } } }
  const low = onPrompt(nearLimit(), 'Add a dark mode toggle to the settings page', cheaper).state.task!
  if (low.category === 'coding') expect(low.stretch).toBe(0)
})

test('stretch: skipped where the person\'s learner or the community found it unsafe', () => {
  const advice: Advice = { version: 1, starts: {}, helpers: {}, escalation: {}, split: {}, predict: {}, risky: {}, cats: {}, explain: [], stretch: { coding: false } }
  const text = 'Add a dark mode toggle to the settings page'
  const cat = onPrompt(nearLimit(), text, env({ limits: subscription })).state.task!.category
  expect(onPrompt(nearLimit(), text, env({ limits: subscription, advice: { ...advice, stretch: { [cat]: false } } })).state.task!.stretch).toBe(0)
  const community: CommunityDefaults = { schema: 1, generated: '2026-12-01', installs: 40, cats: {}, stretchUnsafe: [cat] }
  expect(onPrompt(nearLimit(), text, env({ limits: subscription, community })).state.task!.stretch).toBe(0)
})

test('stretch: evidence goes to the level the task ran at, but never seeds the start', () => {
  const l = recordOutcome(emptyLearned(), 'demo', 'coding', -1, 'good', 1, false, NOW, 1, 0)
  const s = l.starts[startKey('demo', 'coding')]!
  expect(s.shift).toBe(0)
  expect(s.byShift['-1']!.n).toBe(1)
  expect(s.byShift['0']).toBeUndefined()
})

test('stretch: receipts and lessons say so, and the lesson names the level it ran at', () => {
  let s = onPrompt(nearLimit(), 'Add a dark mode toggle to the settings page', env({ limits: subscription })).state
  s = onFileChange(s, 'src/settings/theme.ts', env()).state
  const next = onPrompt(s, 'Write the release notes for version 3', env({ now: NOW + HOUR }))
  const f = next.finished!
  expect(f.receipt.stretched).toBe(true)
  const lesson = lessonOf(f.task, f.receipt, 'claude-5')
  expect(lesson.stretched).toBe(true)
  expect(lesson.startShift).toBe(levelOf(f.task))
})

// --- 2. Fresh-session nudge -----------------------------------------------------------------

function longSession(lastFiles: string[], category: 'coding' | 'writing' = 'coding'): State {
  return {
    ...initialState('on'),
    contextTokens: 400_000,
    baseTier: 'opus',
    lastFinished: { id: 1, category, shift: 0, size: 'medium', files: lastFiles, endedAt: NOW - HOUR, risky: false, repo: 'demo' },
  }
}

test('fresh nudge: an unrelated task in a long conversation, with what a fresh session saves', () => {
  const s = onPrompt(longSession(['src/billing/invoice.ts']), 'Write the onboarding guide for new contributors', env()).state
  const note = freshNudge({ ...s, contextTokens: 400_000, lastFinished: longSession(['src/billing/invoice.ts']).lastFinished }, env(), freshNudgeMemory(), { freshSaving: 0.6, usd: [1, 3], requests: [10, 20] })
  expect(note).toContain('400k tokens')
  expect(note).toContain('60% less')
  expect(note).toContain('$1.20')
  expect(note).toContain('/mancer handoff')
})

test('fresh nudge: not for a related task, a short conversation, within the hour, or while snoozed', () => {
  const prev = longSession(['src/billing/invoice.ts'])
  const related = onPrompt(prev, 'Also add tax lines to the invoice PDF', env()).state
  expect(freshNudge({ ...related, contextTokens: 400_000, lastFinished: prev.lastFinished }, env(), freshNudgeMemory())).toBeNull()
  const other = onPrompt(prev, 'Write the onboarding guide for new contributors', env()).state
  const s = { ...other, contextTokens: 400_000, lastFinished: prev.lastFinished }
  expect(freshNudge(s, env(), freshNudgeMemory())).not.toBeNull()
  expect(freshNudge({ ...s, contextTokens: FRESH_AT - 1 }, env(), freshNudgeMemory())).toBeNull()
  expect(freshNudge(s, env(), { ...freshNudgeMemory(), lastAt: NOW - 10 * 60_000 })).toBeNull()
  expect(freshNudge(s, env(), { ...freshNudgeMemory(), snoozeUntil: NOW + HOUR })).toBeNull()
})

test('fresh nudge: three passed over in a row make it quiet for a week', () => {
  let m = freshNudgeMemory()
  m = nudgeAfterTask(m, NOW, true)
  expect(m.pending).toBe(true)
  m = nudgeAfterTask(m, NOW + HOUR, true) // passed over once, shown again
  m = nudgeAfterTask(m, NOW + 2 * HOUR, true) // twice
  expect(m.ignored).toBe(2)
  m = nudgeAfterTask(m, NOW + 3 * HOUR, false) // three times
  expect(m.ignored).toBe(0)
  expect(m.snoozeUntil).toBe(NOW + 3 * HOUR + 7 * 24 * HOUR)
  expect(m.pending).toBe(false)
})

// --- 3. Review before commit ----------------------------------------------------------------

test('commit review: also for work done cheaper than usual and for many files; a learner may say always or skip', () => {
  const plain = ['src/ui/button.tsx']
  expect(needsReview(plain, 'risky').review).toBe(false)
  const cheaper = needsReview(plain, 'risky', [], { cheaper: true })
  expect(cheaper.review).toBe(true)
  expect(cheaper.reasons).toEqual(['cheaper'])
  expect(cheaper.labels.join(' ')).toContain('cheaper setting')
  const many = Array.from({ length: REVIEW_MANY }, (_, i) => `src/ui/c${i}.tsx`)
  expect(needsReview(many, 'risky').reasons).toEqual(['many'])
  expect(needsReview(plain, 'risky', [], { cheaper: true, advised: 'skip' }).review).toBe(false)
  expect(needsReview(plain, 'risky', [], { advised: 'always' }).review).toBe(true)
  // Risky files are always reviewed, whatever a learner says.
  expect(needsReview(['db/migrations/002.sql'], 'risky', [], { advised: 'skip' }).review).toBe(true)
  expect(needsReview(plain, 'always').reasons).toEqual(['always'])
  expect(needsReview(plain, 'off', [], { cheaper: true }).review).toBe(false)
  expect(reviewRequest(cheaper, 'Opus xhigh')).toContain('REVIEW: CLEAN')
})

test('adviceReview: always if any folder needs it, skip only if every folder never does', () => {
  const a: Advice = { version: 1, starts: {}, helpers: {}, escalation: {}, split: {}, predict: {}, risky: {}, cats: {}, explain: [], review: { 'demo|src/ui': 'skip', 'demo|src/pay': 'always' } }
  expect(adviceReview(a, 'demo', ['src/ui/a.tsx'])).toBe('skip')
  expect(adviceReview(a, 'demo', ['src/ui/a.tsx', 'src/pay/b.ts'])).toBe('always')
  expect(adviceReview(a, 'demo', ['src/ui/a.tsx', 'lib/x/c.ts'])).toBeNull()
  expect(adviceReview(null, 'demo', ['src/ui/a.tsx'])).toBeNull()
})

test('commit review: the reviewer\'s last REVIEW line is its verdict, and it feeds the outcome', () => {
  expect(reviewVerdict('looked at it\nREVIEW: CLEAN')).toBe('clean')
  expect(reviewVerdict('REVIEW: CLEAN would be nice, but\nREVIEW: ISSUES')).toBe('issues')
  expect(reviewVerdict('no verdict line')).toBeNull()
  let s = onPrompt(initialState('on'), 'Add a dark mode toggle to the settings page', env()).state
  // Without a held commit, a helper's report is no verdict.
  expect(onHelperDone(s, 'h1', false, NOW, 'REVIEW: ISSUES').task!.signals.review).toBeNull()
  s = onReviewHeld(s, ['cheaper'])
  expect(s.task!.reviewReasons).toEqual(['cheaper'])
  const issues = onHelperDone(s, 'h1', false, NOW, 'REVIEW: ISSUES').task!
  expect(issues.signals.review).toBe('issues')
  expect(issues.reviewPending).toBe(false)
  expect(judge({ ...issues, signals: { ...issues.signals, committed: true } })).toBe('bad')
  // A clean review backs a commit: it counts fully.
  expect(outcomeWeight({ ...base, committed: true, review: 'clean' })).toBe(1)
  expect(outcomeWeight({ ...base, committed: true })).toBe(0.5)
})

// --- 4. 👍/👎 with a reason -----------------------------------------------------------------

test('m:good and m:bad, with an optional fixed reason that fits the verdict', () => {
  expect(parseOverrides('m:good').overrides).toEqual([{ kind: 'feedback', value: 'up', why: null }])
  expect(parseOverrides('m:bad too weak, the tests still fail').overrides).toEqual([{ kind: 'feedback', value: 'down', why: 'too-weak' }])
  expect(parseOverrides('m:bad cost too much').overrides[0]).toEqual({ kind: 'feedback', value: 'down', why: 'too-costly' })
  expect(parseOverrides('m:bad broke something').overrides[0]).toEqual({ kind: 'feedback', value: 'down', why: 'broke' })
  expect(parseOverrides('m:good value').overrides[0]).toEqual({ kind: 'feedback', value: 'up', why: 'value' })
  // A reason that does not fit the verdict is not taken; the words stay in the message.
  const odd = parseOverrides('m:good broke something')
  expect(odd.overrides[0]).toEqual({ kind: 'feedback', value: 'up', why: null })
  expect(odd.rest).toBe('broke something')
})

test('the person\'s verdict decides the outcome; "cost more than needed" is no quality problem', () => {
  expect(judgeOutcome({ ...base, committed: true, checksPassedAtEnd: true, feedback: 'down' })).toBe('bad')
  expect(judgeOutcome({ ...base, negative: 2, feedback: 'up' })).toBe('good')
  expect(judgeOutcome({ ...base, feedback: 'down', feedbackWhy: 'too-costly' })).toBe('good')
  expect(reasonDirection('too-weak')).toBe(1)
  expect(reasonDirection('too-costly')).toBe(-1)
  expect(reasonDirection('broke')).toBe(0)
  expect(feedbackThanks('down', 'too-costly')).toContain('cheaper')
})

test('m:bad rates the task in progress; the receipt keeps the verdict, the reason and what was guessed', () => {
  let s = onPrompt(initialState('on'), 'Add a dark mode toggle to the settings page', env()).state
  s = onFileChange(s, 'src/settings/theme.ts', env()).state
  const rated = onPrompt(s, 'm:bad misunderstood', env({ now: NOW + 60_000 }))
  expect(rated.notes.join(' ')).toContain('noted 👎')
  expect(rated.state.task!.signals.feedback).toBe('down')
  expect(rated.state.task!.signals.feedbackWhy).toBe('wrong')
  const f = onPrompt(rated.state, 'Write the release notes for version 3', env({ now: NOW + HOUR })).finished!
  expect(f.receipt.outcome).toBe('bad')
  expect(f.receipt.feedback).toBe('down')
  expect(f.receipt.feedbackWhy).toBe('wrong')
  expect(f.receipt.guessed).toBe('unknown')
  expect(lessonOf(f.task, f.receipt, 'claude-5').feedbackWhy).toBe('wrong')
  // A reason given later for the same verdict is kept with it; one that does not fit is dropped.
  const up = giveFeedback(giveFeedback(s, 'up'), 'up', 'quality')
  expect(up.task!.signals.feedbackWhy).toBe('quality')
  expect(giveFeedback(s, 'up', 'broke').task!.signals.feedbackWhy).toBeNull()
})

// --- 5. Weekly report -----------------------------------------------------------------------

const receipt = (over: Partial<Receipt>): Receipt =>
  ({
    id: 1, category: 'coding', reasons: [], chosen: 'opus high', rival: null, escalations: 0, outcome: 'good', quotaUsed: null, startedAt: NOW - HOUR, endedAt: NOW - HOUR / 2, repo: 'demo',
    usage: { input: 1000, output: 1000, cacheRead: 98_000, cacheWrite: 0, usd: 2, requests: 10 }, baselineUsd: 1.5, baseline: 'opus medium', size: 'medium', files: 2, planSteps: null, predictedUsd: null, helperUsd: 0,
    ...over,
  }) as Receipt

test('a week ModelMancer only watched: it ran on your own setting; the picks are what would have been', () => {
  const watched = (over: Partial<Receipt>) => receipt({ observed: true, baselineUsd: 9, pickUsd: 1.5, ...over })
  const rs = [watched({ id: 1 }), watched({ id: 2, outcome: 'bad' }), watched({ id: 3, endedAt: weekStart(NOW) - HOUR })]
  const sums = weekSums(rs, weekStart(NOW), NOW + 1)
  // A stored baseline is ignored for watched tasks (before 0.5.6 it was scaled the wrong way).
  expect(sums.baselineUsd).toBe(4)
  expect(sums.observed).toEqual({ n: 2, usd: 4, pickUsd: 3 })
  expect(sums.raised.n + sums.lowered.n).toBe(0)
  const text = weekReport(rs, emptyLearned(), NOW)
  expect(text).toContain('2 tasks · $4.00 at API prices')
  expect(text).toContain('ModelMancer only watched these: they ran on your own setting; its picks would have cost ≈ $3.00, 25% less than what ran')
  expect(text).not.toContain('Raised for quality')
  expect(text).toContain('Last week: 1 task · $2.00 on your own setting, its picks ≈ $1.50')
  // Mixed: the applied tasks against the setting, the watched ones apart.
  const mixed = weekReport([...rs, receipt({ id: 4 })], emptyLearned(), NOW)
  expect(mixed).toContain('1 task with its picks · $2.00 at API prices · 33% more than your own setting (≈ $1.50)')
  expect(mixed).toContain('ModelMancer only watched 2 tasks: they ran on your own setting ($4.00); its picks would have cost ≈ $3.00')
  const next = NOW + 7 * 86400_000
  expect(weekNote(rs.slice(0, 2), next)).toBe('ModelMancer last week (watching only): 2 tasks on your own setting, $4.00 at API prices; its picks would have cost ≈ $3.00. 1 went well, 1 went badly. /mancer week last for details.')
})

test('weekly report: cost against your own setting, raised and lowered, outcomes, where tokens went, last week', () => {
  const rs = [
    receipt({ category: 'debugging' }),
    receipt({ id: 2, usage: { input: 1000, output: 1000, cacheRead: 98_000, cacheWrite: 0, usd: 1, requests: 10 }, baselineUsd: 1.5, stretched: true }),
    receipt({ id: 3, outcome: 'bad', feedback: 'down' }),
    receipt({ id: 4, endedAt: weekStart(NOW) - HOUR }),
  ]
  const sums = weekSums(rs, weekStart(NOW), NOW + 1)
  expect(sums.tasks).toBe(3)
  expect(sums.raised.n).toBe(2)
  expect(sums.lowered.n).toBe(1)
  expect(sums.bad).toBe(1)
  const text = weekReport(rs, emptyLearned(), NOW, { rework: 1 })
  expect(text).toContain('3 tasks · $5.00 at API prices · 11% more than your own setting (≈ $4.50)')
  expect(text).toContain('Raised for quality: 2 tasks')
  expect(text).toContain('1 in stretch mode')
  expect(text).toContain('(1 found later)')
  expect(text).toContain('1 rated by you')
  expect(text).toContain('98% of tokens were the conversation being re-read')
  // The tip is for long conversations only: here each request read about 10k tokens again.
  expect(text).not.toContain('Tip:')
  const long = rs.map((r) => ({ ...r, usage: { ...r.usage, cacheRead: 150_000 * r.usage.requests } }))
  expect(weekReport(long, emptyLearned(), NOW)).toContain('Tip: start unrelated tasks in a fresh session')
  expect(text).toContain('Last week: 1 task ·')
  expect(text).toContain('Outcomes: 2 went well · 1 went badly (1 found later) · 0 no clear outcome · 1 rated by you')
  expect(weekNote(rs, NOW)).toContain('last week: 1 task,')
  expect(weekNote([], NOW)).toBeNull()
})

test('weekly report: which work needed more, what was more than needed, where the money went; and all of last week', () => {
  const rs = [
    receipt({ category: 'debugging', escalations: 2 }),
    receipt({ id: 2, category: 'debugging', feedback: 'down', feedbackWhy: 'too-weak' }),
    receipt({ id: 3, category: 'coding', feedback: 'down', feedbackWhy: 'too-costly' }),
    receipt({ id: 4, category: 'coding', escalations: 1, observed: true }), // only watched: its pick did not run
  ]
  const text = weekReport(rs, emptyLearned(), NOW)
  expect(text).toContain('Needed more than it started with: 2 tasks (debugging 2)')
  expect(text).toContain('Stronger than needed, you said: 1 task')
  expect(text).toContain('Most was spent on: debugging $4.00, coding $4.00')
  // Seen from a week later: the note names it, and /mancer week last is this very week, complete.
  const next = NOW + 7 * 86400_000
  expect(weekNote(rs, next)).toContain('; needed more than it started with: debugging 2. /mancer week last for details.')
  const learned = { ...emptyLearned(), starts: { 'app|coding': { shift: 1, changedAt: NOW, why: 'x' }, 'app|debugging': { shift: 1, changedAt: next, why: 'y' } } } as any
  const last = weekReport([...rs, receipt({ id: 5, endedAt: next })], learned, next, { last: true })
  expect(last).toContain('· last week, ')
  expect(last).toContain('Needed more than it started with: 2 tasks (debugging 2)')
  expect(last).toContain('Learned last week:\n  coding in app')
  expect(last).not.toContain('debugging in app')
  expect(last).not.toContain('The week before')
  expect(weekReport(rs, emptyLearned(), next + 7 * 86400_000, { last: true })).toContain('No finished tasks last week.\nThe week before: 4 tasks')
  // Nothing of it in a quiet week.
  for (const w of ['Needed more', 'Stronger than', 'Most was spent']) expect(weekReport([receipt()], emptyLearned(), NOW)).not.toContain(w)
})

// --- Community: the new features are counted, shared with noise, pooled and proposed ---------

const INSTALL = (i: number) => `00000000-0000-0000-0000-${String(i).padStart(12, '0')}`
const meta = (i = 1) => ({ install: INSTALL(i), week: '2026-W50', version: '0.2.0', data: '2026-12-01' })
const noNoise = () => 0.5

test('feature counts: stretch outcomes, review verdicts per reason, verdict against guess, why, nudges', () => {
  let f = emptyFeatureCounts()
  f = countStretch(f, 'coding', 'good')
  f = countStretch(f, 'coding', 'bad')
  f = countStretch(f, 'coding', 'unknown')
  f = countReview(f, ['cheaper', 'many', 'cheaper'], 'issues')
  f = countFeedback(f, 'good', 'down')
  f = countWhy(f, 'coding', 'too-weak')
  f = countNudge(countNudge(f, 'shown'), 'followed')
  expect(f.stretch.coding).toEqual({ n: 2, good: 1, bad: 1 })
  expect(f.review).toEqual({ cheaper: { n: 1, issues: 1 }, many: { n: 1, issues: 1 } })
  expect(f.feedback).toEqual({ 'good|down': 1 })
  expect(f.why).toEqual({ coding: { 'too-weak': 1 } })
  expect(f.nudge).toEqual({ shown: 1, followed: 1 })
  expect(validFeatureCounts(f)).toBe(true)
  expect(validFeatureCounts({ ...f, why: { coding: { 'my own words': 1 } } })).toBe(false)
  expect(validFeatureCounts({ ...f, review: { whatever: { n: 1, issues: 0 } } })).toBe(false)
})

test('community: feature cells are added with noise, validated strictly, and stored in canonical form', () => {
  let f = emptyFeatureCounts()
  f = countStretch(f, 'coding', 'bad')
  f = countReview(f, ['risky'], 'clean')
  f = countWhy(f, 'writing', 'value')
  const c = withFeatureCells(buildContribution(emptyLearned(), meta(), noNoise), f, noNoise)
  expect(hasCounts(c)).toBe(true)
  expect(c.features?.stretch?.coding).toEqual({ n: 1, good: 0, bad: 1 })
  expect(c.features?.review?.risky).toEqual({ n: 1, issues: 0 })
  expect(c.features?.why?.writing?.value).toBe(1)
  expect(validContribution(c)).toBe(true)
  expect(validContribution({ ...c, features: { why: { writing: { 'free text': 1 } } } })).toBe(false)
  expect(validContribution({ ...c, features: { stretch: { coding: { n: 500, good: 0, bad: 0 } } } })).toBe(false)
  expect(validContribution({ ...c, features: { nudge: { shown: -1, followed: 0 } } })).toBe(false)
  // The server keeps exactly the known fields.
  const stored = canonical({ ...c, features: { ...c.features, extra: 1 } as never })
  expect(Object.keys(stored.features!).sort()).toEqual(['review', 'stretch', 'why'])
  // Nothing counted: no features field at all.
  expect(withFeatureCells(buildContribution(emptyLearned(), meta(), noNoise), emptyFeatureCounts(), noNoise).features).toBeUndefined()
})

test('community: pooled stretch outcomes mark a kind of work unsafe for stretch, and that is a proposal', () => {
  const list = Array.from({ length: 30 }, (_, i) => ({ ...buildContribution(emptyLearned(), { ...meta(i), version: '0.5.11' }, noNoise), features: { stretch: { coding: { n: 10, good: 6, bad: 4 }, writing: { n: 10, good: 10, bad: 0 } }, review: { cheaper: { n: 2, issues: 1 } }, feedback: { 'good|up': 3, 'good|down': 1 }, why: { coding: { 'too-weak': 1 } }, nudge: { shown: 2, followed: 1 } } }))
  const d = aggregate(list, '2026-12-10')
  expect(d.stretchUnsafe).toEqual(['coding'])
  expect(d.insights?.stretch.writing?.bad).toBe(0)
  expect(d.insights?.review.cheaper).toEqual({ n: 60, issues: 30, installs: 30 })
  expect(d.insights?.nudge).toEqual({ shown: 60, followed: 30, installs: 30 })
  expect(d.insights?.why?.coding?.['too-weak']).toBe(30)
  expect(validDefaults(d)).toBe(true)
  expect(validDefaults({ ...d, stretchUnsafe: ['made-up'] })).toBe(false)
  const changes = defaultChanges(d, null)
  expect(changes.find((c) => c.stretchUnsafe)).toEqual({ category: 'coding', from: 0, to: 0, tasks: 240, installs: 30, stretchUnsafe: true })
  // Already shipped: no change.
  expect(defaultChanges(d, { ...d }).some((c) => c.stretchUnsafe !== undefined)).toBe(false)
  const lines = insightLines(d).join('\n')
  expect(lines).toContain('stretch, coding: 240 tasks, 40% went wrong')
  expect(lines).toContain('commit review (cheaper): 60 reviews, 50% found blocking issues')
  expect(lines).toContain('the guessed outcome agreed 75% of the time')
  expect(lines).toContain('why people gave 👍/👎, coding: too-weak 30')
  expect(lines).toContain('fresh-session nudge: shown 60 times, followed 50%')
  // Too few installs: nothing unsafe yet.
  expect(aggregate(list.slice(0, 10), '2026-12-10').stretchUnsafe).toBeUndefined()
  // Versions before 0.5.11 ran stretched tasks at the usual model and effort: theirs says nothing.
  expect(aggregate(list.map((c) => ({ ...c, version: '0.5.10' })), '2026-12-10').stretchUnsafe).toBeUndefined()
})

test('community: what older versions send about the cheaper level is left out, and the rest counts', () => {
  const from = (version: string) => (i: number) => ({ ...buildContribution(emptyLearned(), { ...meta(i), version }, noNoise), cats: { coding: { '0': { n: 20, good: 20, bad: 0 }, '-1': { n: 20, good: 8, bad: 12 } } } })
  // From 0.5.11 on the cheaper level really ran cheaper, and went wrong: the start stays.
  expect(aggregate(Array.from({ length: 30 }, (_, i) => from('0.5.11')(i)), '2026-12-10').cats.coding).toMatchObject({ shift: 0, tasks: 480 })
  // Before, the same cells came from tasks at the usual level.
  expect(aggregate(Array.from({ length: 30 }, (_, i) => from('0.5.10')(i)), '2026-12-10').cats.coding).toMatchObject({ shift: -1, tasks: 480 })
  for (const [v, yes] of [['0.5.10', false], ['0.5.11', true], ['0.5.12', true], ['0.6.0', true], ['1.0.0', true], ['0.4.99', false]] as const) expect(ranCheaper(v)).toBe(yes)
  const old = { id: 1, category: 'coding', outcome: 'good', startedAt: NOW - HOUR, endedAt: NOW - 1000, repo: 'demo', chosen: 'opus medium', shift: -1, usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, usd: 1, requests: 5 } } as unknown as Receipt
  expect(tallyReceipts([old], NOW).cats.coding?.['-1']).toBeUndefined()
  expect(tallyReceipts([{ ...old, cheaper: true }], NOW).cats.coding?.['-1']?.tasks).toBe(1)
})

// --- 6. The observe-mode nudge ----------------------------------------------------------------

test('observe nudge: after enough watched tasks where the pick would have differed, within its limits', () => {
  expect(pickDirection('sonnet medium', 'opus high')).toBe(-1)
  expect(pickDirection('opus low', 'opus high')).toBe(-1)
  expect(pickDirection('opus xhigh', 'opus high')).toBe(1)
  expect(pickDirection('opus high', 'opus high')).toBe(0)
  expect(pickDirection('unchanged', 'opus high')).toBe(0)
  let w = emptyWatched()
  for (let i = 0; i < 7; i++) w = watchTask(w, { chosen: 'sonnet medium', baseline: 'opus high' })
  for (let i = 0; i < 2; i++) w = watchTask(w, { chosen: 'opus xhigh', baseline: 'opus high' })
  w = watchTask(w, { chosen: 'opus high', baseline: 'opus high', short: true }) // a short turn is not counted
  expect(w).toEqual({ tasks: 9, lighter: 7, more: 2 })
  expect(observeNudge(w, observeNudgeMemory(), NOW)).toBeNull() // fewer than 10
  w = watchTask(w, { chosen: 'opus high', baseline: 'opus high' })
  const note = observeNudge(w, observeNudgeMemory(), NOW)!
  expect(note).toBe('ModelMancer has watched 10 tasks: it would have picked a lighter setting for 7 and more care for 2. /mancer on lets it pick, now and in new sessions.')
  expect(note).not.toMatch(/\$|%/)
  // Nothing would have changed: nothing to say.
  expect(observeNudge({ tasks: 20, lighter: 0, more: 0 }, observeNudgeMemory(), NOW)).toBeNull()
  expect(observeNudge(w, { shown: 1, lastAt: NOW - 3600_000, optedOut: false }, NOW)).toBeNull() // once a day
  expect(observeNudge(w, { shown: 1, lastAt: NOW - 25 * 3600_000, optedOut: false }, NOW)).not.toBeNull()
  expect(observeNudge(w, { shown: OBSERVE_NUDGE_MAX, lastAt: 0, optedOut: false }, NOW)).toBeNull()
  expect(observeNudge(w, { shown: 0, lastAt: 0, optedOut: true }, NOW)).toBeNull()
  expect(OBSERVE_NUDGE_AFTER).toBe(10)
})

test('the pick was wrong: a verdict with a direction while it picks, a note otherwise', () => {
  expect(wrongReason('too weak')).toBe('too-weak')
  expect(wrongReason('overkill')).toBe('too-costly')
  expect(wrongReason('not what I meant')).toBeNull()
  const s = onPrompt(initialState('on'), 'add a retry to the http client in src/http.ts', defaultEnv(NOW)).state
  const r = markWrong(s, 'too weak')
  expect(r.wrong).toEqual({ note: 'too weak', why: 'too-weak' })
  expect(r.state.task!.signals).toMatchObject({ feedback: 'down', feedbackWhy: 'too-weak' })
  // No direction, only watching, or no task: nothing is judged.
  const unsaid = markWrong(s, 'hmm')
  expect(unsaid.wrong).toEqual({ note: 'hmm', why: null })
  expect(unsaid.state.task!.signals.feedback).toBeNull()
  expect(markWrong({ ...s, mode: 'observe' }, 'too weak').wrong.why).toBeNull()
  expect(markWrong(initialState('on'), 'too weak').wrong.why).toBeNull()
})
