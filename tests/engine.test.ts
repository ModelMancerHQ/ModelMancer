// Engine tests: the pure core, no Claude Code events.

import { expect, test } from 'claude-code/testing'
import { agentJob, kindOf, ownWords, parseOverrides, readTask } from '../core/classify'
import { checkBrief } from '../core/delegation'
import { merge, parseOpinion, SECOND_OPINION_DEFAULTS, shouldAsk } from '../core/second'
import { checkKey, failureKind, nextStep } from '../core/failures'
import { emptyLearned, features, learnVocab, recordOutcome, vocabBump } from '../core/learn'
import { globMatcher, parseTeamRules, riskOf } from '../core/paths'
import { DEFAULT_LIMITS, plan, rungAt } from '../core/planner'
import { needsReview } from '../core/review'
import { applied, defaultEnv, emptyFitHistory, fitCheck, initialState, onCommand, onFileChange, onPrompt, recordFit, recordQuota, onClear, onMainResponse } from '../core/session'

const env = (over: Partial<ReturnType<typeof defaultEnv>> = {}) => ({ ...defaultEnv(1_000_000), repo: 'demo', ...over })
const included = { ...DEFAULT_LIMITS, fable: 'included' as const }

test('pasted logs and code do not decide the category', () => {
  const text = 'please rename this variable\n```\nERROR security vulnerability in auth migration\n```'
  expect(ownWords(text)).not.toContain('security')
  expect(readTask(text).category).toBe('small-edit')
})

test('categories from the person\'s words', () => {
  expect(readTask('Write the data migration for the orders table').category).toBe('security')
  expect(readTask('Find the root cause of this race condition in the worker').category).toBe('debugging')
  expect(readTask('Which approach should we use for the event bus, trade-offs please').category).toBe('architecture')
  expect(readTask('where is the config loaded?').category).toBe('read')
  expect(readTask('fix the typo in the header').category).toBe('small-edit')
  expect(readTask('implement the export button on the invoices page').risky).toBe(true)
})

test('message kinds', () => {
  expect(kindOf('yes go ahead')).toBe('approval')
  expect(kindOf('whats the status?')).toBe('progress')
  expect(kindOf('no that is wrong')).toBe('negative')
  expect(kindOf('perfect, thanks')).toBe('positive')
  expect(kindOf('Add a CSV export to the reports page with date filters and tests')).toBe('new-task')
})

test('overrides at the start of a prompt', () => {
  const r = parseOverrides('m:fable m:xhigh design the sync engine')
  expect(r.overrides).toEqual([{ kind: 'tier', tier: 'fable' }, { kind: 'effort', effort: 'xhigh' }])
  expect(r.rest).toBe('design the sync engine')
  expect(parseOverrides('m:wrong too weak').overrides[0]).toEqual({ kind: 'wrong', note: 'too weak' })
  expect(parseOverrides('use m:fable later').overrides).toEqual([])
})

test('helper agent jobs', () => {
  expect(agentJob('Find every place the retry policy is configured. Read-only, do not edit.')).toBe('read')
  expect(agentJob('Review the staged diff for security issues; do not edit files')).toBe('review')
  expect(agentJob('Implement the retry policy in src/net/retry.ts and add tests')).toBe('build')
})

test('ladders: Opus medium for everyday coding, more for security', () => {
  const coding = plan(rungAt('coding', 0), { category: 'coding', current: 'opus', contextTokens: 100_000, floor: 'opus', limits: included })
  expect(coding?.tier).toBe('opus')
  expect(coding?.effort).toBe('medium')
  const sec = plan(rungAt('security', 0), { category: 'security', current: 'opus', contextTokens: 100_000, floor: 'opus', limits: included })
  expect(sec?.tier).toBe('opus')
  expect(sec?.effort).toBe('high')
})

test('never auto-Fable when Fable costs credits', () => {
  const r = plan(rungAt('reasoning', 1), { category: 'reasoning', current: 'opus', contextTokens: 50_000, floor: 'opus', limits: DEFAULT_LIMITS })
  expect(r?.tier).not.toBe('fable')
})

test('quality first: never below the person\'s own model in the main conversation', () => {
  let s = initialState('on')
  s = { ...s, baseTier: 'opus' }
  const r = onPrompt(s, 'where is the config loaded?', env())
  const a = applied(r.state, env())
  expect(a?.tier).toBe('opus')
})

test('risky files raise effort', () => {
  let s = onPrompt(initialState('on'), 'add a column for the customer note', env()).state
  const before = applied(s, env())!.effort
  s = onFileChange(s, 'db/migrations/20261211_add_note.sql', env()).state
  const after = applied(s, env())!
  expect(['high', 'xhigh']).toContain(after.effort)
  expect(after.effort).not.toBe(before)
  expect(s.task!.pathLabels).toContain('database migration')
})

test('globs and team rules', () => {
  expect(globMatcher('**/migrations/**')('db/migrations/001.sql')).toBe(true)
  expect(riskOf('src/payments/charge.ts').risk).toBe('critical')
  expect(riskOf('docs/intro.md').risk).toBe('cheap')
  const t = parseTeamRules('{"paths":{"legacy/**":"critical"},"effortFloor":{"review":"high"},"bogus":1}')
  expect(riskOf('legacy/x.ts', t.pathRules).risk).toBe('critical')
  expect(t.rules.effortFloor?.review).toBe('high')
  expect(parseTeamRules('not json').warnings.length).toBe(1)
})

test('failures: environment is not the model\'s fault, logic escalates', () => {
  expect(failureKind('bash: pytest: command not found')).toBe('environment')
  expect(failureKind('AssertionError: expected 3, got 4')).toBe('logic')
  expect(failureKind('error TS2304: Cannot find name foo')).toBe('mechanical')
  expect(checkKey('cd app && npm run test -- --watch=false')).toBe('npm run test')
  const fail = { passed: false, fingerprint: 'x', kind: 'logic' as const, changedSince: true }
  expect(nextStep({ runs: [fail] }, 0)).toBe('retry')
  expect(nextStep({ runs: [fail, fail] }, 0)).toBe('effort')
  expect(nextStep({ runs: [fail, fail, fail] }, 1)).toBe('model')
  expect(nextStep({ runs: [fail, fail, fail] }, 2)).toBe('ask')
})

test('repeated test failures escalate, at most twice', () => {
  let s = onPrompt(initialState('on'), 'implement the discount rules in the cart service', env()).state
  const out = 'FAILED tests/test_cart.py::test_discount - AssertionError: expected 90 got 100'
  const start = applied(s, env())!
  for (let i = 0; i < 6; i++) s = onCommand(s, 'pytest tests/test_cart.py', true, out, env()).state
  expect(s.task!.escalations).toBe(2)
  const end = applied(s, env())!
  expect(end.effort === start.effort && end.tier === start.tier).toBe(false)
  expect(s.task!.signals.askedForHelp).toBe(true)
})

test('self-learning: starts move up after failures, never down on risky work', () => {
  let l = emptyLearned()
  for (let i = 0; i < 10; i++) l = recordOutcome(l, 'demo', 'coding', 0, i % 2 ? 'bad' : 'good', 0.5, false, i)
  expect(l.starts['demo|coding']!.shift).toBe(1)
  let r = emptyLearned()
  for (let i = 0; i < 20; i++) r = recordOutcome(r, 'demo', 'review', 0, 'good', 0.5, true, i)
  expect(r.starts['demo|review']!.shift).toBe(0)
  let ok = emptyLearned()
  for (let i = 0; i < 30; i++) ok = recordOutcome(ok, 'demo', 'review', 0, 'good', 0.5, false, i, 1, 0, 'medium')
  // Only once some tasks tried it: trials of a cheaper start (tests/trials.test.ts).
  expect(ok.starts['demo|review']!.shift).toBe(0)
  for (let i = 0; i < 6; i++) ok = recordOutcome(ok, 'demo', 'review', -1, 'good', 0.3, false, 30 + i, 1, 0, 'medium')
  expect(ok.starts['demo|review']!.shift).toBe(-1)
})

test('vocabulary learns from corrections', () => {
  let l = emptyLearned()
  for (let i = 0; i < 8; i++) l = learnVocab(l, 'reconcile the LAT ledger export', 1)
  expect(features('reconcile the LAT ledger export').length).toBeGreaterThan(0)
  expect(vocabBump(l, 'reconcile the LAT ledger export for March')).toBe(1)
  expect(vocabBump(l, 'change the button color')).toBe(0)
})

test('commit review only for risky files', () => {
  expect(needsReview(['README.md', 'src/ui/button.tsx'], 'risky').review).toBe(false)
  expect(needsReview(['db/migrations/002.sql'], 'risky').review).toBe(true)
  expect(needsReview(['db/migrations/002.sql'], 'off').review).toBe(false)
})

test('agent briefs that build need files and a done criterion', () => {
  expect(checkBrief('fix it', 'build').ok).toBe(false)
  expect(checkBrief('Read-only: list the routes', 'read').ok).toBe(true)
})

test('fit check warns when a task will not fit', () => {
  let s = onPrompt(initialState('on'), 'debug why the sync job double-counts orders', env()).state
  let h = emptyFitHistory()
  for (const p of [6, 7, 8, 9]) h = recordFit(h, 'demo', s.task!.category, p)
  s = recordQuota(s, 0, [{ kind: 'seven_day', percentUsed: 90 }, { kind: 'five_hour', percentUsed: 40 }])
  s = recordQuota(s, 3_600_000, [{ kind: 'seven_day', percentUsed: 95 }, { kind: 'five_hour', percentUsed: 60 }])
  const f = fitCheck(s, h, env({ now: 3_600_000 }))
  expect(f.verdict).toBe('wont-fit')
  const roomy = recordQuota(initialState(), 0, [{ kind: 'seven_day', percentUsed: 10 }])
  const g = fitCheck({ ...roomy, task: s.task }, h, env())
  expect(g.verdict).toBe('fits')
})

test('observe mode shows but never sets', () => {
  const s = onPrompt(initialState('observe'), 'write the data migration for orders', env()).state
  expect(applied(s, env())!.line).toContain('would use')
})

test('replay regressions: resumed sessions, weak hints, topic false alarms', () => {
  expect(kindOf('This session is being continued from a previous conversation that ran out of context. Security migration...')).toBe('follow-up')
  expect(readTask('can you merge the new changes into main so i can deploy and test it?').category).toBe('coding')
  expect(readTask('add these pandas pictures instead of the ones we have, be a UX designer').category).not.toBe('reasoning')
  expect(readTask('should we drop Postgres and keep everything in the bucket?').category).not.toBe('reasoning')
  expect(readTask('optimize this slow query on the orders table').category).toBe('reasoning')
  expect(readTask('add the publication list export to her academic profile page').category).not.toBe('debugging')
})

test('a bare paste keeps the person\'s own model and effort', () => {
  const paste = '<pasted_content id="ab12">security incident: auth migration failed in production</pasted_content id="ab12">'
  expect(readTask(paste)).toMatchObject({ category: 'coding', bump: 0, risky: false })
  expect(readTask('whats next to do in parallel?').category).not.toBe('orchestration')
})

test('receipts carry numbers and labels, never prompt text, plus a baseline cost', () => {
  const e = env()
  let s = onPrompt({ ...initialState('on'), baseTier: 'opus', baseEffort: 'medium' }, 'Write the data migration for the secret-sauce pricing table', e).state
  s = { ...s, contextTokens: 120_000, task: { ...s.task!, usage: { input: 1000, output: 5000, cacheRead: 900_000, cacheWrite: 0, usd: 0.4, requests: 6 } } }
  const r = onPrompt(s, 'Now write the release notes for version 2 of the quote service', e)
  const receipt = r.finished!.receipt
  expect(JSON.stringify(receipt)).not.toContain('secret-sauce')
  expect(receipt.repo).toBe('demo')
  expect(receipt.baseline).toBe('opus medium')
  // Raised effort on a migration costs more than the person's own setting would have.
  expect(receipt.baselineUsd).toBeLessThan(receipt.usage.usd)
  expect(receipt.observed).toBeUndefined()
})

test('a watched task cost what the person\'s own setting costs; the pick is the counterfactual', () => {
  const e = env()
  let s = onPrompt({ ...initialState('observe'), baseTier: 'opus', baseEffort: 'medium' }, 'Write the data migration for the pricing table', e).state
  s = { ...s, task: { ...s.task!, usage: { input: 1000, output: 5000, cacheRead: 900_000, cacheWrite: 0, usd: 0.4, requests: 6 } } }
  const receipt = onPrompt(s, 'Now write the release notes for version 2 of the quote service', e).finished!.receipt
  expect(receipt.observed).toBe(true)
  // What ran was the person's setting: that is the baseline, not a scaled guess.
  expect(receipt.baselineUsd).toBe(0.4)
  // A migration would have been raised, so the pick would have cost more.
  expect(receipt.pickUsd!).toBeGreaterThan(0.4)
})

test('confidence: clear reads are sure, empty or tied reads are not', () => {
  expect(readTask('Write the data migration that splits the orders table and backfills it').confidence).toBeGreaterThan(0.6)
  expect(readTask('Please take a look at the thing we talked about yesterday and sort out what makes sense for the next steps').confidence).toBeLessThan(0.4)
})

test('second opinion: off by default, then every new task up to a limit; risk and care stay', () => {
  const unsure = readTask('Please take a look at the thing we talked about yesterday and sort out what makes sense for the next steps')
  const own = ownWords('Please take a look at the thing we talked about yesterday and sort out what makes sense for the next steps')
  expect(shouldAsk(unsure, own, 0, SECOND_OPINION_DEFAULTS)).toBe(false)
  expect(shouldAsk(unsure, own, 0, { ...SECOND_OPINION_DEFAULTS, enabled: true })).toBe(true)
  expect(shouldAsk(unsure, own, 99, { ...SECOND_OPINION_DEFAULTS, enabled: true })).toBe(false)
  expect(parseOpinion('{"kind": "architecture", "sensitive": false}')).toEqual({ category: 'architecture', sensitive: false })
  expect(parseOpinion('Sure! {"kind":"nonsense","sensitive":true}')).toBeNull()
  expect(parseOpinion('no json here')).toBeNull()
  const risky = { ...readTask('write the data migration for orders'), bump: 2 }
  expect(merge(risky, { category: 'coding', sensitive: false }, 'write the data migration for orders')).toMatchObject({ category: 'coding', bump: 2, risky: true })
})

test('/clear ends the task with a receipt and starts the conversation over', () => {
  const e = { ...defaultEnv(1000), repo: 'r' }
  let s = onPrompt(initialState('on'), 'Fix the failing login test in auth.ts', e).state
  const out = onClear(s, { ...e, now: 5000 })
  expect(out.finished?.receipt.category).toBe(s.task!.category)
  expect(out.state.task).toBeNull()
  expect(out.state.mode).toBe('on')
  expect(out.state.nextTaskId).toBe(s.nextTaskId)
})

test('another router overriding two models makes ModelMancer step back to observing', () => {
  const e = { ...defaultEnv(1000), repo: 'r' }
  let s = onPrompt(initialState('on'), 'Fix the failing login test in auth.ts', e).state
  const u = { input_tokens: 10, output_tokens: 10 }
  s = onMainResponse(s, 'opus', u, e, 'sonnet')
  expect(s.mode).toBe('on')
  s = onMainResponse(s, 'fable', u, e, 'sonnet')
  expect(s.mode).toBe('observe')
})

// MM-22: small documentation edits are small edits, not writing.
const routed = (text: string) => {
  const s = onPrompt({ ...initialState('on'), baseTier: 'opus' as const }, text, env()).state
  return { category: s.task!.category, ...applied(s, env())! }
}

test('MM-22: a typo in the README heading is a small edit, not the writing ladder', () => {
  const r = routed('fix the typo in the README heading')
  expect(r.category).toBe('small-edit')
  // Before: writing, Opus medium. Never below the person's own model (Opus) in the main conversation.
  expect(r.tier).toBe('opus')
  expect(r.effort).toBe('low')
})

test('MM-22: a one-line wording fix in docs is a small edit', () => {
  expect(routed('reword the first sentence of the README intro').category).toBe('small-edit')
  expect(routed('change the wording of the docstring for parseOverrides').category).toBe('small-edit')
  expect(routed('rename the "Install" heading in the README to "Getting started"').category).toBe('small-edit')
  expect(routed('reword the first sentence of the README intro').effort).toBe('low')
})

test('MM-22: real writing routes as before, and safety floors still win', () => {
  const bc = routed('write a business case for moving to usage-based pricing')
  expect([bc.category, bc.tier, bc.effort]).toEqual(['writing', 'opus', 'medium'])
  const readme = routed('write the README for the new CLI')
  expect([readme.category, readme.tier, readme.effort]).toEqual(['writing', 'opus', 'medium'])
  const notes = routed('draft the release notes for 0.2')
  expect([notes.category, notes.tier, notes.effort]).toEqual(['writing', 'opus', 'medium'])
  expect(routed('fix the typo in the security docs').category).toBe('security')
})

test('rewriting a document is writing; rewriting the system stays long multi-agent work', () => {
  expect(readTask('rewrite the README for the new CLI').category).toBe('writing')
  expect(readTask('rewrite our documentation for the v2 API').category).toBe('writing')
  expect(readTask('rewrite the search service in Rust').category).toBe('orchestration')
  expect(readTask('rewrite our reporting layer in Go').category).toBe('orchestration')
})
