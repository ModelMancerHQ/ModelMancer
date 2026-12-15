// Unit tests for the engine's smaller building blocks. Every exported function in core/ has a
// direct test here or in engine.test.ts / community.test.ts (enforced by scripts/api_coverage.py).
// All prompts are invented.

import { expect, test } from 'claude-code/testing'
import { agentCategory, difficultyOf, kindOf, signalsIn } from '../core/classify'
import { previewText, buildContribution, validDefaults } from '../core/community'
import { failureFingerprint, isFlaky } from '../core/failures'
import { describeLearned, emptyLearned, judgeOutcome, learnVocab, mergePeers, recordOutcome, shiftFor, startKey, validLearned, vocabScore } from '../core/learn'
import { effortOutputFactor, providerFrom, tierOf } from '../core/models'
import { globMatcher, higherRisk, parseTeamRules, relativePath, riskOf, rungBumpFor } from '../core/paths'
import {
  allOptions,
  autoEffortCap,
  autoTiers,
  costOf,
  DEFAULT_LIMITS,
  describe,
  effortRank,
  emptyCalibration,
  expectedOutput,
  expectedSteps,
  learnOutput,
  learnSteps,
  maxEffort,
  maxTier,
  minEffort,
  requestCost,
  rival,
  type Situation,
  tierRank,
} from '../core/planner'
import { exportLearned, fitText, forecastText, learnedText, receiptText, statusText, wrongIssue } from '../core/report'
import { diffId, needsReview, reviewRequest } from '../core/review'
import { merge, promptFor } from '../core/second'
import {
  applied,
  applyRead,
  billingOf,
  cacheCold,
  costSuffix,
  contextAdvice,
  defaultEnv,
  type Fit,
  forecast,
  initialState,
  judge,
  onAgentSpawn,
  onClear,
  onCommand,
  onCompact,
  onFileChange,
  onPrompt,
  planTask,
  recordQuota,
  reminderFor,
  rungIndex,
} from '../core/session'
import { readTask } from '../core/classify'

const ENV = { ...defaultEnv(1_000_000), repo: 'demo' }
const H = 3600_000

function taskState(text: string, mode: 'on' | 'observe' = 'on') {
  return onPrompt(initialState(mode), text, ENV).state
}

// --- classify -------------------------------------------------------------------------------

test('signalsIn finds the signals behind a read', () => {
  const ids = signalsIn('Write the data migration that splits the orders table').map((s) => s.id)
  expect(ids.length).toBeGreaterThan(0)
  expect(signalsIn('')).toEqual([])
})

test('difficultyOf flags irreversible and ambiguous work', () => {
  expect(difficultyOf('drop the production users table and delete the backups').irreversible).toBe(true)
  expect(difficultyOf('drop table sessions').irreversible).toBe(true)
  expect(difficultyOf('rename this variable').irreversible).toBe(false)
  expect(difficultyOf('make the table drop-down wider').irreversible).toBe(false)
  expect(difficultyOf('fix it').ambiguous).toBe(true)
})

test('agentCategory: search briefs are read jobs, review briefs are review jobs', () => {
  expect(agentCategory('Search the codebase for every call to parseConfig and list the files').job).toBe('read')
  expect(agentCategory('Review this diff for security problems in the auth middleware').job).toBe('review')
})

// --- failures -------------------------------------------------------------------------------

test('failureFingerprint ignores numbers so repeats of one failure match', () => {
  const a = failureFingerprint('FAIL test/a.test.ts\nExpected 3 but received 4 at line 12')
  const b = failureFingerprint('FAIL test/a.test.ts\nExpected 5 but received 9 at line 80')
  const c = failureFingerprint('TypeError: cannot read property name of undefined')
  expect(a).toBe(b)
  expect(a).not.toBe(c)
})

test('isFlaky: pass and fail with nothing changed in between', () => {
  // changedSince on a run = files changed after that run.
  expect(isFlaky({ runs: [{ passed: false, changedSince: false }, { passed: true, changedSince: false }] })).toBe(true)
  expect(isFlaky({ runs: [{ passed: false, changedSince: true }, { passed: true, changedSince: false }] })).toBe(false)
  expect(isFlaky({ runs: [] })).toBe(false)
})

// --- learn ----------------------------------------------------------------------------------

test('startKey and shiftFor address learning per repository and category', () => {
  expect(startKey('r', 'coding')).toBe('r|coding')
  const l = recordOutcome(emptyLearned(), 'r', 'coding', 0, 'good', 0.1, false, 1)
  expect(shiftFor(l, 'r', 'coding')).not.toBeNull()
  expect(shiftFor(l, 'other', 'coding')).toBeNull()
})

test('vocabScore: silent during warm-up, then rises for words learned as needing more care', () => {
  const text = 'tighten the reconciliation ledger flow'
  let l = learnVocab(emptyLearned(), text, 1)
  expect(vocabScore(l, text)).toBe(0) // fewer than 5 corrections: not trusted yet
  for (let i = 0; i < 5; i++) l = learnVocab(l, text, 1)
  expect(vocabScore(l, text)).toBeGreaterThan(0)
  expect(vocabScore(l, 'completely unrelated words here')).toBeLessThan(vocabScore(l, text))
})

test('judgeOutcome reads the end of a task', () => {
  const base = { negative: 0, positive: 0, checksPassedAtEnd: null, committed: false, askedForHelp: false, reverted: false }
  expect(judgeOutcome({ ...base, reverted: true })).toBe('bad')
  expect(judgeOutcome({ ...base, checksPassedAtEnd: true })).toBe('good')
  expect(judgeOutcome(base)).toBe('unknown')
})

test('describeLearned and learnedText summarise without prompt text', () => {
  let l = emptyLearned()
  for (let i = 0; i < 10; i++) l = recordOutcome(l, 'r', 'coding', 0, 'good', 0.1, false, i)
  expect(describeLearned(l, 'r').length).toBeGreaterThan(0)
  expect(learnedText(l, 'r')).toContain('/mancer forget')
})

// --- models and paths -----------------------------------------------------------------------

test('tierOf maps model ids to tiers', () => {
  expect(tierOf('claude-opus-5-5')).toBe('opus')
  expect(tierOf('us.anthropic.claude-sonnet-5-5-v1:0')).toBe('sonnet')
  expect(tierOf('gpt-4')).toBeNull()
  expect(tierOf(undefined)).toBeNull()
})

test('effortOutputFactor grows with effort, relative to medium', () => {
  expect(effortOutputFactor('opus', 'medium')).toBe(1)
  expect(effortOutputFactor('opus', 'low')).toBeLessThan(1)
  expect(effortOutputFactor('opus', 'high')).toBeGreaterThan(1)
})

test('relativePath, higherRisk and rungBumpFor', () => {
  expect(relativePath('/repo/src/a.ts', '/repo')).toBe('src/a.ts')
  expect(relativePath('src/a.ts', '/repo')).toBe('src/a.ts')
  expect(higherRisk('normal', 'critical')).toBe('critical')
  expect(higherRisk('risky', 'normal')).toBe('risky')
  expect([rungBumpFor('critical'), rungBumpFor('risky'), rungBumpFor('normal')]).toEqual([2, 1, 0])
})

// --- planner --------------------------------------------------------------------------------

test('rank helpers order tiers and efforts', () => {
  expect(tierRank('opus')).toBeGreaterThan(tierRank('haiku'))
  expect(effortRank('high')).toBeGreaterThan(effortRank('low'))
  expect(maxTier('sonnet', 'opus')).toBe('opus')
  expect(maxEffort('low', 'high')).toBe('high')
  expect(minEffort('low', 'high')).toBe('low')
})

test('calibration learns output and steps, and estimates move toward observations', () => {
  let cal = emptyCalibration()
  const prior = expectedOutput('sonnet', 'medium', cal)
  for (let i = 0; i < 30; i++) cal = learnOutput(cal, 'sonnet', 'medium', prior * 3)
  expect(expectedOutput('sonnet', 'medium', cal)).toBeGreaterThan(prior)
  const steps = expectedSteps(cal)
  for (let i = 0; i < 30; i++) cal = learnSteps(cal, steps * 4)
  expect(expectedSteps(cal)).toBeGreaterThan(steps)
})

test('autoTiers and autoEffortCap respect cost guards', () => {
  const headless = { ...DEFAULT_LIMITS, interactive: false }
  expect(autoTiers('coding', headless)).not.toContain('fable')
  expect(autoEffortCap('opus', 'coding', headless)).not.toBe('max')
  expect(effortRank(autoEffortCap('opus', 'coding', { ...DEFAULT_LIMITS, maxEffort: 'medium' }))).toBeLessThanOrEqual(effortRank('medium'))
})

const SIT: Situation = { category: 'coding', current: 'opus', contextTokens: 100_000, floor: 'haiku', limits: DEFAULT_LIMITS }

test('costOf includes the cache cost of switching models', () => {
  const stay = costOf('opus', 'medium', SIT)
  const move = costOf('sonnet', 'medium', SIT)
  expect(stay.switchCost).toBe(0)
  expect(move.switchCost).toBeGreaterThan(0)
  expect(describe(move)).toContain('switch')
})

test('allOptions lists every allowed model and effort; rival offers an alternative', () => {
  const all = allOptions(SIT)
  expect(all.length).toBeGreaterThan(4)
  expect(all.every((o) => o.cost >= 0)).toBe(true)
  const chosen = costOf('opus', 'medium', SIT)
  const alt = rival(chosen, { tier: 'opus', effort: 'medium' } as never, SIT)
  if (alt) expect(alt.tier !== chosen.tier || alt.effort !== chosen.effort).toBe(true)
})

// --- review ---------------------------------------------------------------------------------

test('diffId is stable and distinguishes diffs', () => {
  expect(diffId('a.ts | 3 +-')).toBe(diffId('a.ts | 3 +-'))
  expect(diffId('a.ts | 3 +-')).not.toBe(diffId('b.ts | 3 +-'))
})

test('reviewRequest names the risky files and caps the list', () => {
  const files = Array.from({ length: 20 }, (_, i) => `db/migrations/00${i}_x.sql`)
  const d = needsReview(files, 'risky')
  const text = reviewRequest(d, 'claude-opus-5-5')
  expect(text).toContain('and 5 more')
})

// --- second opinion -------------------------------------------------------------------------

test('promptFor quotes the request and caps its length', () => {
  const p = promptFor('x'.repeat(5000))
  expect(p.length).toBeLessThan(1600)
  expect(p.startsWith('Request:')).toBe(true)
})

// --- session --------------------------------------------------------------------------------

test('cacheCold after compaction, long pauses or at the start', () => {
  const s = taskState('Fix the failing login test in auth.ts')
  expect(cacheCold(s, ENV.now)).toBe(true)
  const warm = { ...s, lastMainRequestAt: ENV.now }
  expect(cacheCold(warm, ENV.now + 60_000)).toBe(false)
  expect(cacheCold(warm, ENV.now + 2 * H)).toBe(true)
  expect(cacheCold(onCompact(warm), ENV.now + 60_000)).toBe(true)
})

test('rungIndex rises with escalations and risky paths, within the ladder', () => {
  const s = taskState('Fix the failing login test in auth.ts')
  const t = s.task!
  const base = rungIndex(t, ENV)
  expect(rungIndex({ ...t, escalations: 1 }, ENV)).toBeGreaterThan(base)
  // A learned cheaper start does not swallow the escalation.
  expect(rungIndex({ ...t, learnedShift: -1, escalations: 1 }, ENV)).toBeGreaterThan(rungIndex({ ...t, learnedShift: -1 }, ENV))
  expect(rungIndex({ ...t, escalations: 99 }, ENV)).toBeLessThan(99)
})

test('planTask re-plans; applyRead swaps the reading and plans again', () => {
  const s = taskState('Please take a look at the thing we talked about yesterday and sort out the next steps')
  const replanned = planTask(s, ENV)
  expect(replanned.task!.choice).not.toBeNull()
  const hard = applyRead(s, { ...readTask('design the new event-sourcing architecture'), bump: 2 }, ENV)
  expect(hard.task!.category).toBe('architecture')
})

test('judge mirrors the outcome rules on a task', () => {
  const t = taskState('Fix the failing login test in auth.ts').task!
  expect(judge({ ...t, signals: { ...t.signals, reverted: true } })).toBe('bad')
  expect(judge({ ...t, signals: { ...t.signals, checksPassedAtEnd: true } })).toBe('good')
})

test('status line: the pick in words, no meter or name (the app labels the line); observe and off keep their meaning', () => {
  const s = taskState('Write the data migration that splits the orders.address column')
  const a = applied(s, ENV)!
  expect(a.line).toMatch(new RegExp(`^this request: \\S+ ${a.effort}(, your setting)? · `))
  expect(a.line).not.toMatch(/[▁▂▄▆█]/)
  expect(a.line).not.toContain('ModelMancer')
  expect(a.line.split(' · ').length).toBe(2)
  const watch = applied(taskState('Write the data migration that splits the orders.address column', 'observe'), ENV)!
  expect(watch.line.startsWith('would use ')).toBe(true)
  expect(applied({ ...s, mode: 'off' }, ENV)).toBeNull()
})

test('costSuffix: the task estimate with two decimals, nothing without one', () => {
  const s = taskState('Fix the failing login test in auth.ts')
  expect(costSuffix(s)).toBe('')
  expect(costSuffix(initialState('on'))).toBe('')
  expect(costSuffix({ ...s, task: { ...s.task!, fitAtStart: { verdict: 'unknown', usd: null } } })).toBe('')
  expect(costSuffix({ ...s, task: { ...s.task!, fitAtStart: { verdict: 'fits', usd: [0.4, 1.1] } } })).toBe(' · ~$0.40')
  expect(costSuffix({ ...s, task: { ...s.task!, fitAtStart: { verdict: 'fits', usd: [2.346, 5] } } })).toBe(' · ~$2.35')
  expect(costSuffix({ ...s, task: { ...s.task!, fitAtStart: { verdict: 'fits', usd: [Number.NaN, 1] } } })).toBe('')
})

test('onAgentSpawn: cheap for reading, nothing when off', () => {
  const s = taskState('Fix the failing login test in auth.ts')
  const read = onAgentSpawn(s, 'Search the codebase for every call to parseConfig and list the files', ENV, { parentTier: 'opus' })
  expect(read?.job).toBe('read')
  expect(tierRank(read!.tier)).toBeLessThanOrEqual(tierRank('sonnet'))
  expect(onAgentSpawn({ ...s, mode: 'off' }, 'anything', ENV, { parentTier: 'opus' })).toBeNull()
})

test('onAgentSpawn: the line does not repeat the job as its reason', () => {
  const s = taskState('Fix the failing login test in auth.ts')
  const r = onAgentSpawn(s, 'Find every caller of getUser', ENV, { parentTier: 'opus' })!
  expect(r.line).not.toContain('read-only job, read-only')
  expect(r.line).toContain('read-only job')
})

test('reminderFor adds a checklist for migrations and team checks', () => {
  const s = taskState('Write the database migration that adds an index to orders')
  const t = { ...s.task!, pathLabels: ['database migration'] }
  const r = reminderFor(t, { ...ENV, team: { reminders: ['run make check-migrations'] } })
  expect(r).toContain('rollback')
  expect(r).toContain('make check-migrations')
  expect(reminderFor({ ...t, pathLabels: [], read: { ...t.read, reasons: ['everyday coding'] } }, ENV)).toBeNull()
})

test('forecast projects when the weekly limit runs out', () => {
  let s = initialState('on')
  s = recordQuota(s, 0, [{ kind: 'seven_day', percentUsed: 50 }])
  s = recordQuota(s, 2 * H, [{ kind: 'seven_day', percentUsed: 60 }])
  const f = forecast(s, 2 * H)
  expect(f!.perHour).toBe(5)
  expect(f!.runsOutAt).toBe(2 * H + 8 * H)
  expect(forecast(initialState('on'), 0)).toBeNull()
  expect(forecastText(f, 2 * H)).toContain('runs out')
  expect(forecastText(null, 0)).toContain('not enough')
})

test('contextAdvice only for big conversations', () => {
  const s = initialState('on')
  expect(contextAdvice({ ...s, contextTokens: 50_000 })).toBeNull()
  expect(contextAdvice({ ...s, contextTokens: 250_000 })).toContain('250k')
})

// --- report ---------------------------------------------------------------------------------

test('receipts, status and issue drafts carry no prompt text', () => {
  const secret = 'Fix the failing login test in secret_client_portal.ts'
  const s = taskState(secret)
  const { finished } = onClear(s, { ...ENV, now: ENV.now + 60_000 })
  const texts = [receiptText(finished!.receipt), statusText(s, 'line'), wrongIssue(s, 'needed opus', '0.1.0')]
  for (const t of texts) expect(t).not.toContain('secret_client_portal')
  expect(texts[0]).toContain('Task')
})

test('exportLearned replaces repository names', () => {
  const l = recordOutcome(emptyLearned(), 'acme-internal', 'coding', 0, 'good', 0.1, false, 1)
  const out = exportLearned(l, '0.1.0')
  expect(out).not.toContain('acme-internal')
  expect(JSON.parse(out).starts['repo1|coding']).toBeDefined()
})

test('fitText: silent when it fits, warns when it will not', () => {
  const base: Fit = { verdict: 'fits', need: [2, 4], weeklyLeft: 50, fiveHourLeft: null, fiveHourNeed: null, resetsAt: {}, basis: '12 earlier coding tasks here' } as Fit
  expect(fitText(base, 0)).toBeNull()
  expect(fitText({ ...base, verdict: 'wont-fit', weeklyLeft: 1 }, 0)).toContain("won't fit")
  expect(fitText({ ...base, verdict: 'unknown' }, 0, true)).toContain('Fit check')
})

test('previewText shows the exact contribution', () => {
  const c = buildContribution(emptyLearned(), { install: '11111111-2222-4333-8444-555555555555', week: '2026-W50', version: '0.1.0', data: '2026-12-11' })
  expect(previewText(c)).toContain('"schema": 1')
})

// --- path rules (security review M4, code review 17) ------------------------------------------

test('globMatcher: globstars, classes, alternatives', () => {
  const m = globMatcher('**/{auth,Auth}{,_*,[A-Z]*}.*')
  expect(m('src/auth.ts')).toBe(true)
  expect(m('src/AuthController.java')).toBe(true)
  expect(m('auth_service.py')).toBe(true)
  expect(m('src/author.ts')).toBe(false)
  expect(globMatcher('**/migrations/**')('migrations/001.sql')).toBe(true)
  expect(globMatcher('src/*.ts')('src/a/b.ts')).toBe(false)
  expect(globMatcher('src/**/*.ts')('src/a/b.ts')).toBe(true)
})

test('globMatcher runs in linear time on hostile patterns', () => {
  const hostile = '*a'.repeat(40) + '*b'
  const t0 = Date.now()
  expect(globMatcher(hostile)('a'.repeat(5000))).toBe(false)
  expect(Date.now() - t0).toBeLessThan(500)
  // Brace bombs match nothing instead of expanding without bound.
  expect(globMatcher('{a,b}{a,b}{a,b}{a,b}{a,b}{a,b}{a,b}{a,b}')('aaaaaaaa')).toBe(false)
})

test('default path rules: real security files yes, look-alikes no, docs stay docs', () => {
  expect(riskOf('src/auth/login.ts').risk).toBe('critical')
  expect(riskOf('src/jwt-utils.ts').risk).toBe('risky')
  for (const f of ['core/session.ts', 'src/tokenizer.ts', 'src/author.ts', 'lib/sessionStorage.ts']) expect(riskOf(f).risk).toBe('normal')
  expect(riskOf('docs/auth/README.md').risk).toBe('cheap')
  expect(riskOf('config/secrets.txt').risk).toBe('critical')
})

test('team rules are size- and count-limited', () => {
  expect(parseTeamRules('{"paths":{}}' + ' '.repeat(70 * 1024)).warnings[0]).toContain('larger than')
  const many = JSON.stringify({ paths: Object.fromEntries(Array.from({ length: 150 }, (_, i) => [`p${i}/**`, 'risky'])) })
  expect(parseTeamRules(many).pathRules.length).toBe(100)
  expect(parseTeamRules(JSON.stringify({ paths: { ['x'.repeat(300)]: 'risky' } })).pathRules.length).toBe(0)
})

// --- regressions from the code review -----------------------------------------------------------

test('pass, edit, fail is a real failure, not a flaky test', () => {
  let s = taskState('Fix the failing login test in auth.ts')
  s = onCommand(s, 'npm test', false, '', ENV).state
  s = onFileChange(s, 'src/login.ts', ENV).state
  const r = onCommand(s, 'npm test', true, 'FAIL login.test.ts\nExpected 200 received 500', ENV)
  expect(r.notes.join(' ')).not.toContain('flaky')
})

test('short approvals approve; "ok, now do X" starts a new task', () => {
  expect(kindOf('ok go ahead')).toBe('approval')
  expect(kindOf('yes')).toBe('approval')
  for (const t of ['ok now write the migration for the users table', 'start a new payments refund endpoint', 'sure, now rotate the production secrets']) expect(kindOf(t)).toBe('new-task')
})

test('handlers never mutate the state they are given', () => {
  const s0 = taskState('Fix the failing login test in auth.ts')
  const before = JSON.stringify(s0)
  onPrompt(s0, 'no, that is wrong, revert it', ENV)
  onCommand(s0, 'git commit -m x', false, '', ENV)
  expect(JSON.stringify(s0)).toBe(before)
})

test('the one-switch hold re-plans on the held model', () => {
  let s = taskState('Fix the failing login test in auth.ts')
  const held = s.task!.choice!.tier
  s = { ...s, task: { ...s.task!, switches: 1, escalations: 2 } }
  const r = planTask(s, ENV).task!.choice!
  expect(r.tier).toBe(held)
  expect(effortRank(r.effort)).toBeLessThanOrEqual(effortRank(autoEffortCap(held, s.task!.category, ENV.limits)))
})

test('an escalation floor nothing satisfies keeps the last choice', () => {
  const s = taskState('Fix the failing login test in auth.ts')
  const stuck = { ...s, task: { ...s.task!, minTier: 'fable' as const } }
  const r = planTask(stuck, { ...ENV, limits: { ...ENV.limits, available: ['haiku', 'sonnet', 'opus'] as never } })
  expect(r.task!.choice).toEqual(s.task!.choice)
})

test('learning starts from the shift a task actually started at, but one task never makes a cheaper start the usual one', () => {
  const up = recordOutcome(emptyLearned(), 'r', 'coding', 1, 'good', 0.1, false, 1)
  expect(shiftFor(up, 'r', 'coding')!.shift).toBe(1)
  const l = recordOutcome(emptyLearned(), 'r', 'coding', -1, 'good', 0.1, false, 1)
  expect(shiftFor(l, 'r', 'coding')!.shift).toBe(0)
  expect(shiftFor(l, 'r', 'coding')!.byShift['-1']!.good).toBe(1)
})

test('Haiku receipts include the long-prompt price jump', () => {
  const short = requestCost('haiku', { input: 1000, cacheRead: 0, cacheWrite: 0, output: 100 })
  const long = requestCost('haiku', { input: 150_000, cacheRead: 0, cacheWrite: 0, output: 100 })
  // Without the jump the ratio would be about 100 (150x the input, same output); with it, about 500.
  expect(long / short).toBeGreaterThan(400)
})

test('a second opinion may name another kind of work, but what the words found risky stays risky', () => {
  const sec = { ...readTask('review the session token handling in the login flow for vulnerabilities'), category: 'security' as const }
  expect(merge({ ...sec, risky: true, bump: 1 }, { category: 'small-edit', sensitive: false }, 'review the session token handling')).toMatchObject({ category: 'small-edit', risky: true, bump: 1 })
  const coding = readTask('add a dark mode toggle to the settings page')
  expect(merge(coding, { category: 'architecture', sensitive: false }, 'add a dark mode toggle').category).toBe('architecture')
})

test('provider: the desktop app points the base URL at Anthropic, which is not a gateway', () => {
  expect(providerFrom({ baseUrl: 'https://api.anthropic.com' })).toBe('anthropic')
  expect(providerFrom({ baseUrl: 'https://llm-proxy.example.com/v1' })).toBe('gateway')
  expect(providerFrom({ baseUrl: 'https://anthropic.com.evil.example' })).toBe('gateway')
  expect(providerFrom({ baseUrl: 'not a url' })).toBe('gateway')
  expect(providerFrom({ bedrock: '1', baseUrl: 'https://api.anthropic.com' })).toBe('bedrock')
  expect(providerFrom({ bedrock: '0', vertex: 'true' })).toBe('vertex')
  expect(providerFrom({})).toBe('anthropic')
})

test('learning from other machines is merged for decisions, bounded, and keeps the floors', () => {
  const mine = recordOutcome(emptyLearned(), 'app', 'coding', 0, 'good', 1, false, 0)
  let other = emptyLearned()
  for (let i = 0; i < 20; i++) other = recordOutcome(other, 'app', 'coding', 0, 'good', 1, false, i)
  const merged = mergePeers(mine, [other])
  expect(merged.starts['app|coding']!.byShift['0']!.n).toBeGreaterThan(other.starts['app|coding']!.byShift['0']!.n)
  expect(merged.starts['app|coding']!.shift).toBe(other.starts['app|coding']!.shift) // the machine with more evidence leads
  // A tampered snapshot that pushes security below its floor is clamped; junk is dropped.
  const evil = { version: 1, starts: { 'app|security': { shift: -1, byShift: { '-1': { n: 99, good: 99, bad: 0, usd: 1 } }, changedAt: 0, why: '' } }, vocab: {}, vocabUpdates: 0 }
  expect(mergePeers(emptyLearned(), [evil as any]).starts['app|security']!.shift).toBe(0)
  expect(mergePeers(mine, [{ version: 2 } as any, 'x' as any])).toBe(mine)
  expect(validLearned({ ...emptyLearned(), vocab: { a: 99 } })).toBe(false)
})

test('community defaults from the service are validated', () => {
  const ok = { schema: 1, generated: '2026-12-11', installs: 40, cats: { coding: { shift: 1, tasks: 300, installs: 40 } } }
  expect(validDefaults(ok)).toBe(true)
  expect(validDefaults({ ...ok, cats: { coding: { shift: -5, tasks: 1, installs: 1 } } })).toBe(false)
  expect(validDefaults({ ...ok, cats: { nonsense: { shift: 0, tasks: 1, installs: 1 } } })).toBe(false)
  expect(validDefaults({ ...ok, generated: 'soon' })).toBe(false)
})

test('each task says how it was paid for: plan, usage credits or per-token API', () => {
  const sub = { ...DEFAULT_LIMITS, billing: 'subscription' as const }
  expect(billingOf(sub, 'opus')).toBe('plan')
  // Fable sold as credits on the plan, or any work past a full window, is paid from usage credits.
  expect(billingOf({ ...sub, fable: 'credits' }, 'fable')).toBe('credits')
  expect(billingOf({ ...sub, fable: 'included' }, 'fable')).toBe('plan')
  expect(billingOf({ ...sub, limitReached: true }, 'sonnet')).toBe('credits')
  expect(billingOf({ ...DEFAULT_LIMITS, billing: 'pay-per-use' }, 'opus')).toBe('api')
  // A session that never said how it pays gets no label rather than a guess.
  expect(billingOf(DEFAULT_LIMITS, 'opus')).toBe(undefined)
})
