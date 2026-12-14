// Release review fixes: learned, advised and per-message changes never lower the safety steps and
// floors, and risky words are never mistaken for a reply or a read-only job. All prompts are invented.

import { expect, test } from 'claude-code/testing'
import type { Advice } from '../core/advice'
import { agentCategory, agentJob, kindOf } from '../core/classify'
import { emptyLearned, mergePeers, recordOutcome, validLearned } from '../core/learn'
import { applied, defaultEnv, initialState, onAgentSpawn, onPrompt, planTask, rungIndex } from '../core/session'

const ENV = { ...defaultEnv(1_000_000), repo: 'demo' }

function taskState(text: string) {
  return onPrompt(initialState('on'), text, ENV).state
}

const advice = (helpers: Record<string, number>): Advice => ({ version: 1, starts: {}, helpers, escalation: {}, split: {}, predict: {}, risky: {}, cats: {}, explain: [] })

// --- F1-1 -----------------------------------------------------------------------------------

test('a learned cheaper start never cancels a critical path or an escalation', () => {
  const s = taskState('Add a created_at column to the users list page')
  const t = { ...s.task!, learnedShift: -1 }
  expect(t.category).toBe('coding')
  // A migration path keeps both of its rungs: Opus xhigh on the coding ladder.
  expect(rungIndex({ ...t, pathRisk: 'critical' }, ENV)).toBe(2)
  expect(rungIndex({ ...t, pathRisk: 'risky' }, ENV)).toBe(1)
  // The first escalation after a failure really raises the pick.
  const before = planTask({ ...s, task: t }, ENV).task!.choice!
  const after = planTask({ ...s, task: { ...t, escalations: 1 } }, ENV).task!.choice!
  expect(rungIndex({ ...t, escalations: 1 }, ENV)).toBeGreaterThan(rungIndex(t, ENV))
  expect(`${after.tier} ${after.effort}`).not.toBe(`${before.tier} ${before.effort}`)
})

test('a cheaper start is not kept once the task moves to a floor category', () => {
  const s = taskState('Add a created_at column to the users list page')
  const t = { ...s.task!, learnedShift: -1, category: 'debugging' as const, read: { ...s.task!.read, bump: 1 } }
  expect(rungIndex(t, ENV)).toBe(1)
})

test('a cheaper start never lowers the bump of a risky reading', () => {
  const s = taskState('Add a created_at column to the production users page')
  const t = s.task!
  expect(t.read.risky).toBe(true)
  expect(t.read.bump).toBeGreaterThan(0)
  expect(rungIndex({ ...t, learnedShift: -1 }, ENV)).toBe(rungIndex({ ...t, learnedShift: 0 }, ENV))
})

test('advice for cheaper helpers never cancels the parent task\'s path risk', () => {
  const s = taskState('Add a created_at column to the users list page')
  const parent = { ...s, task: { ...s.task!, pathRisk: 'critical' as const } }
  const brief = 'Implement the new list endpoint in src/api/users.ts and its handler'
  const plain = onAgentSpawn(parent, brief, ENV, { parentTier: 'opus' })!
  const advised = onAgentSpawn(parent, brief, { ...ENV, advice: advice({ 'build|coding': -1 }) }, { parentTier: 'opus' })!
  expect(plain.job).toBe('build')
  expect(`${advised.tier} ${advised.effort}`).toBe(`${plain.tier} ${plain.effort}`)
})

// --- F1-2 -----------------------------------------------------------------------------------

test('a helper told not to commit or not to edit tests still writes code', () => {
  const noCommit = 'Implement the fix in src/auth/session.ts so the login test passes. Do not commit.'
  const noTests = 'In src/auth/session.ts, fix the expiry bug. Do not edit tests.'
  for (const brief of [noCommit, noTests]) {
    expect(agentJob(brief)).toBe('build')
    expect(agentCategory(brief).read.category).not.toBe('read')
  }
  // Only the negated phrase, nothing else that writes: still read-only.
  expect(agentJob('Find where the session expiry is computed. Do not edit anything.')).toBe('read')
  expect(agentJob('Look at the retry policy and list its callers; do not change any files.')).toBe('read')
})

test('a risky helper that writes keeps the risky effort floor, whatever it may not do', () => {
  const s = taskState('Add a created_at column to the users list page')
  const spawn = onAgentSpawn(s, 'Implement the refund fix in the billing service. Do not commit.', ENV, { parentTier: 'opus' })!
  expect(spawn.job).toBe('build')
  expect(['high', 'xhigh', 'max']).toContain(spawn.effort)
})

// --- F1-3 -----------------------------------------------------------------------------------

test('short risky requests start a task, not a reply', () => {
  for (const t of ['add refunds', 'fix the payment bug', 'drop the users table', 'ok, delete all the user records', 'thanks, now add refunds to billing']) expect(kindOf(t)).toBe('new-task')
  // Plain short replies keep their meaning.
  expect(kindOf('ok go ahead')).toBe('approval')
  expect(kindOf('thanks, works now')).toBe('positive')
  expect(kindOf('and the tests?')).toBe('follow-up')
  expect(kindOf('status of the refund work?')).toBe('progress')
})

test('praise that names risky work stays praise; a request inside it still starts a task', () => {
  for (const t of ['thanks, the async fix works', 'great, payments look right now', 'perfect, the refund flow works']) expect(kindOf(t)).toBe('positive')
  expect(kindOf('thanks, the async fix works')).toBe('positive')
  for (const t of ['thanks, now fix the async bug', 'great, also add refunds', 'ok, then migrate the payments table', 'perfect. Next: change the billing cron']) expect(kindOf(t)).toBe('new-task')
})

test('a short risky request gets its own risk reading and does not mark the last task good', () => {
  const s = taskState('Add a created_at column to the users list page')
  const r = onPrompt(s, 'thanks, now add refunds to billing', { ...ENV, now: ENV.now + 600_000 })
  expect(r.kind).toBe('new-task')
  expect(r.finished!.task.signals.positive).toBe(0)
  expect(r.state.task!.read.risky).toBe(true)
  expect(r.state.task!.id).not.toBe(s.task!.id)
})

// --- F1-4 -----------------------------------------------------------------------------------

test('a status question or a quick reply never goes below the risky or the team floor', () => {
  const team = { ...ENV, team: { effortFloor: { security: 'xhigh' as const } } }
  const s = onPrompt(initialState('on'), 'Harden the session token encryption in the auth service', team).state
  expect(s.task!.category).toBe('security')
  expect(applied(s, team)!.effort).toBe('xhigh')
  const status = onPrompt(s, 'status?', { ...team, now: team.now + 600_000 })
  expect(status.kind).toBe('progress')
  expect(applied(status.state, team)!.effort).toBe('xhigh')
  const quick = onPrompt(s, 'and the tests?', { ...team, now: team.now + 5_000 })
  expect(quick.state.messageEffortDelta).toBe(-1)
  expect(applied(quick.state, team)!.effort).toBe('xhigh')
  // Without a team floor, the risky floor holds.
  const plain = onPrompt(onPrompt(initialState('on'), 'Harden the session token encryption in the auth service', ENV).state, 'status?', { ...ENV, now: ENV.now + 600_000 })
  expect(applied(plain.state, ENV)!.effort).toBe('high')
})

// --- F1-5 -----------------------------------------------------------------------------------

test('malformed learning snapshots are refused without throwing, and never reach the merge', () => {
  const good = recordOutcome(emptyLearned(), 'app', 'coding', 0, 'good', 1, false, 5)
  expect(validLearned(good)).toBe(true)
  const stats = good.starts['app|coding']!
  const bad: unknown[] = [
    null,
    [],
    { ...good, starts: null },
    { ...good, starts: [] },
    { ...good, vocab: null },
    { ...good, starts: { 'app|coding': null } },
    { ...good, starts: { 'app|coding': { ...stats, byShift: null } } },
    { ...good, starts: { 'app|coding': { ...stats, byShift: [] } } },
    { ...good, starts: { 'app|coding': { ...stats, byShift: { '0': null } } } },
    { ...good, starts: { 'app|coding': { ...stats, why: 7 } } },
    { ...good, starts: { 'app|coding': { ...stats, why: 'x'.repeat(501) } } },
    { ...good, starts: { 'app|coding': { ...stats, changedAt: null } } },
  ]
  for (const x of bad) {
    expect(() => validLearned(x)).not.toThrow()
    expect(validLearned(x)).toBe(false)
  }
  expect(() => mergePeers(good, bad as any)).not.toThrow()
  expect(mergePeers(good, bad as any)).toBe(good)
})
