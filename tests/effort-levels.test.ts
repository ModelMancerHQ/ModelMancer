// The effort a task runs at: the lowest that reaches its quality target on the model it runs on, in a
// long conversation too; higher effort priced with the extra reading it causes; a cheaper start
// (stretch mode, or learned) that really runs cheaper and is only called so when it did; and a
// message's length that never raises effort. All prompts and numbers are invented.

import { expect, test } from 'claude-code/testing'
import { type Advice, adviceHelper, adviceStart, lessonOf, validAdvice } from '../core/advice'
import { emptyLearned, type Learned, mergePeers, recordOutcome, startKey, validLearned, withoutUntested } from '../core/learn'
import { type Category, type Effort, effortReadFactor, LADDERS, quality } from '../core/models'
import { costOf, DEFAULT_LIMITS, effortRank, emptyCalibration, learnOutput, plan, type Situation, tierRank } from '../core/planner'
import { requestUsd, PROVIDER_TABLES } from '../core/providers'
import { pickCost } from '../core/replay'
import { applied, defaultEnv, type Env, initialState, levelOf, onAgentSpawn, onClear, onCommand, onFileChange, onPrompt, ranStretched, type State } from '../core/session'

const NOW = Date.UTC(2026, 11, 10, 12)
const MIN = 60_000
const CODING = 'Add a dark mode toggle to the settings page'
const env = (over: Partial<Env> = {}): Env => ({ ...defaultEnv(NOW), repo: 'demo', ...over })
const on = (over: Partial<State> = {}): State => ({ ...initialState('on'), baseTier: 'opus', baseEffort: 'medium', currentTier: 'opus', lastMainRequestAt: NOW - MIN, ...over })
const runs = (s: State, e: Env) => {
  const a = applied(s, e)!
  return `${a.tier} ${a.effort}`
}
/** A person whose answers hardly grow with effort, so in a long conversation every effort costs about the same per request. */
const flat = () => {
  let cal = emptyCalibration()
  for (const [effort, tokens] of [['low', 600], ['medium', 700], ['high', 850], ['xhigh', 900]] as [Effort, number][]) for (let i = 0; i < 25; i++) cal = learnOutput(cal, 'opus', effort, tokens)
  return cal
}
const learnedAt = (shift: number, category: Category = 'coding'): Learned => ({ ...emptyLearned(), starts: { [startKey('demo', category)]: { shift, byShift: { [String(shift)]: { n: 20, good: 20, bad: 0, usd: 5 } }, changedAt: 0, why: '' } } })
const advice = (over: Partial<Advice>): Advice => ({ version: 1, starts: {}, helpers: {}, escalation: {}, split: {}, predict: {}, risky: {}, cats: {}, explain: [], cheaper: true, ...over })

// --- The lowest effort that reaches the target ----------------------------------------------------

test('a long conversation never raises the effort: the same task runs at the same effort at any length', () => {
  for (const cal of [undefined, flat()]) {
    for (const contextTokens of [20_000, 60_000, 120_000, 200_000, 400_000, 900_000]) {
      const e = env(cal ? { cal } : {})
      expect(runs(onPrompt(on({ contextTokens }), CODING, e).state, e)).toBe('opus medium')
    }
  }
})

test('for every kind of work, no lower effort on the picked model reaches the target', () => {
  for (const category of Object.keys(LADDERS) as Category[]) {
    for (const target of LADDERS[category]) {
      for (const contextTokens of [15_000, 200_000, 600_000]) {
        for (const floor of ['haiku', 'sonnet', 'opus'] as const) {
          const s: Situation = { category, current: floor, contextTokens, floor, limits: { ...DEFAULT_LIMITS, fable: 'included' }, cal: flat() }
          const goal = quality(category, target.tier, target.effort)
          const o = plan(target, s)!
          if (o.quality < goal) continue // nothing allowed reaches it: the strongest is taken
          const lower = (['low', 'medium', 'high', 'xhigh'] as Effort[]).filter((x) => effortRank(x) < effortRank(o.effort) && !(o.tier === 'haiku' && x === 'low'))
          expect(lower.filter((x) => quality(category, o.tier, x) >= goal)).toEqual([])
        }
      }
    }
  }
})

test('between models a near tie in cost still goes to the stronger one', () => {
  const s: Situation = { category: 'research', current: null, contextTokens: 10_000, floor: 'sonnet', limits: DEFAULT_LIMITS }
  const target = LADDERS.research[0]!
  const sonnet = costOf('sonnet', 'high', s)
  const opus = costOf('opus', 'medium', s)
  // Both reach the target; Sonnet is a little cheaper, within a tenth.
  expect(sonnet.quality).toBeGreaterThanOrEqual(quality('research', target.tier, target.effort))
  expect(sonnet.cost).toBeLessThan(opus.cost)
  expect(opus.cost).toBeLessThan(sonnet.cost * 1.1)
  expect(plan(target, s)).toMatchObject({ tier: 'opus', effort: 'medium' })
})

// --- What higher effort costs -------------------------------------------------------------------

test('higher effort is priced with what it reads again: every level costs clearly more in a long conversation', () => {
  expect(effortReadFactor('medium')).toBe(1)
  const s: Situation = { category: 'coding', current: 'opus', contextTokens: 400_000, floor: 'opus', limits: DEFAULT_LIMITS, cal: flat() }
  const cost = (e: Effort) => costOf('opus', e, s).cost
  expect(cost('low')).toBeLessThan(cost('medium') * 0.8)
  expect(cost('high')).toBeGreaterThan(cost('medium') * 1.1)
  expect(cost('xhigh')).toBeGreaterThan(cost('high') * 1.1)
})

test('the same price of effort for other providers and for a replay of past conversations', () => {
  for (const provider of ['anthropic', 'openai', 'google'] as const) {
    const m = PROVIDER_TABLES[provider]!.models.find((x) => x.efforts.includes('medium') && x.efforts.includes('high'))
    if (!m) continue
    // More than the longer answer alone: the reading grows too.
    const reads = (e: Effort) => requestUsd(m, e, NOW)
    expect(reads('high')).toBeGreaterThan(reads('medium'))
  }
  const u = { input: 0, cacheRead: 400_000, cacheWrite: 0, output: 1 }
  const medium = pickCost({ tier: 'opus', effort: 'medium' }, { tier: 'opus', effort: 'medium' }, u)
  expect(pickCost({ tier: 'opus', effort: 'xhigh' }, { tier: 'opus', effort: 'medium' }, u) / medium).toBeGreaterThan(1.2)
  expect(pickCost({ tier: 'opus', effort: 'low' }, { tier: 'opus', effort: 'medium' }, u) / medium).toBeLessThan(0.8)
})

// --- A cheaper start really runs cheaper --------------------------------------------------------

test('stretch mode: routine work really runs one step cheaper, and is marked so', () => {
  const e = env({ stretch: 'on' })
  const r = onPrompt(on({ contextTokens: 60_000 }), CODING, e)
  expect(runs(r.state, e)).toBe('opus low')
  const t = r.state.task!
  expect(ranStretched(t)).toBe(true)
  expect(levelOf(t)).toBe(-1)
  expect(r.notes.join(' ')).toContain('one step cheaper')
  const done = onClear(r.state, e).finished!
  expect(done.receipt.stretched).toBe(true)
  expect(done.receipt.shift).toBe(-1)
  expect(lessonOf(done.task, done.receipt, 'x')).toMatchObject({ startShift: -1, stretched: true, cheaper: true })
})

test('a learned cheaper start really runs one step cheaper', () => {
  const e = env({ learned: learnedAt(-1) })
  const s = onPrompt(on({ contextTokens: 60_000 }), CODING, e).state
  expect(runs(s, e)).toBe('opus low')
  expect(levelOf(s.task!)).toBe(-1)
  expect(ranStretched(s.task!)).toBe(false)
})

test('a cheaper start that changed nothing is not called cheaper', () => {
  const text = (over: Partial<State>, e: Env) => {
    const r = onPrompt(on(over), CODING, e)
    return { r, t: r.state.task! }
  }
  // The person's own higher effort holds: nothing ran cheaper, so nothing is marked, said or learned as cheaper.
  for (const over of [{ baseEffort: 'high' as Effort }, { baseEffort: 'xhigh' as Effort }, { pinEffort: 'high' as Effort }]) {
    const e = env({ stretch: 'on' })
    const { r, t } = text(over, e)
    expect(effortRank(applied(r.state, e)!.effort)).toBeGreaterThanOrEqual(effortRank('high'))
    expect(ranStretched(t)).toBe(false)
    expect(levelOf(t)).toBe(0)
    expect(r.notes.join(' ')).not.toContain('stretch mode')
    const done = onClear(r.state, e).finished!
    expect(done.receipt.stretched).toBeUndefined()
    expect(lessonOf(done.task, done.receipt, 'x').cheaper).toBeUndefined()
  }
  // A team's effort floor.
  const floor = env({ stretch: 'on', team: { effortFloor: { coding: 'high' } } })
  expect(levelOf(text({}, floor).t)).toBe(0)
  // A small edit already runs at the lowest effort on Opus: there is nothing below it.
  const e = env({ stretch: 'on' })
  const small = onPrompt(on(), 'Fix the typo in the README heading', e).state
  expect(runs(small, e)).toBe('opus low')
  expect(levelOf(small.task!)).toBe(0)
})

test('the cheaper step is for routine work only: risky work, floor kinds and escalations keep their level', () => {
  const e = env({ stretch: 'on', learned: learnedAt(-1) })
  for (const text of ['The checkout crashes on submit, find the root cause and fix it', 'Write the migration that drops the legacy payments table in production', 'Review the login flow for security holes']) {
    const plain = onPrompt(on(), text, env()).state
    const s = onPrompt(on(), text, e).state
    expect(runs(s, e)).toBe(runs(plain, env()))
    expect(levelOf(s.task!)).toBe(0)
  }
  // A risky file ends it at once; the task still counts as started cheaper.
  const started = onPrompt(on(), CODING, env({ stretch: 'on' })).state
  const risky = onFileChange(started, 'db/migrations/007_theme.sql', env({ stretch: 'on' })).state
  expect(effortRank(applied(risky, env())!.effort)).toBeGreaterThanOrEqual(effortRank('high'))
  expect(levelOf(risky.task!)).toBe(-1)
  // Failing twice the same way goes above the normal start, as without stretch.
  let s = started
  const fail = 'FAIL src/theme.test.ts\n  expected dark, received light'
  for (const at of [1, 2]) s = onCommand(s, 'npm test', true, fail, { ...env({ stretch: 'on' }), now: NOW + at * MIN }).state
  expect(s.task!.escalations).toBeGreaterThan(0)
  expect(runs(s, env())).toBe('opus high')
  expect(levelOf(s.task!)).toBe(-1)
})

test('the cheaper step never goes below low, never to a weaker model than the person\'s own, and is never also a trial', () => {
  for (const base of ['haiku', 'sonnet', 'opus', 'fable'] as const) {
    for (const text of [CODING, 'Summarize what the payments module does', 'Write the onboarding guide for new contributors', 'Fix the typo in the README heading', 'Run the test suite and tell me what fails']) {
      const e = env({ stretch: 'on', learned: learnedAt(0), rand: () => 0, limits: { ...DEFAULT_LIMITS, fable: 'included' } })
      const s = onPrompt(on({ baseTier: base, currentTier: base, contextTokens: 60_000 }), text, e).state
      const a = applied(s, e)!
      expect(tierRank(a.tier)).toBeGreaterThanOrEqual(tierRank(base))
      expect(a.tier === 'haiku' && a.effort === 'low').toBe(false)
      if (levelOf(s.task!) < 0) expect(s.task!.trial).not.toBe(true)
    }
  }
})

test('a helper that does well on less really gets less, and says so only then', () => {
  const s = onPrompt(on(), CODING, env()).state
  const brief = 'Find every place in src/ where the theme store is read and list the files. Do not edit anything.'
  const plain = onAgentSpawn(s, brief, env(), { parentTier: 'opus' })!
  const e = env({ advice: advice({ helpers: { [`${plain.job}|${plain.category}`]: -1 } }) })
  const less = onAgentSpawn(s, brief, e, { parentTier: 'opus' })!
  expect(less.shift).toBe(-1)
  expect(`${less.tier} ${less.effort}`).not.toBe(`${plain.tier} ${plain.effort}`)
  expect(less.reasons.join(' ')).toContain('do well on less')
})

// --- Evidence from before cheaper starts ran cheaper ------------------------------------------------

test('cheaper starts learned before they really ran cheaper are dropped, and learned again', () => {
  const old: Learned = {
    version: 1,
    vocab: { '12': 0.4 },
    vocabUpdates: 6,
    starts: {
      'demo|coding': { shift: -1, byShift: { '-1': { n: 20, good: 20, bad: 0, usd: 5 }, '0': { n: 16, good: 16, bad: 0, usd: 5 } }, changedAt: 5, why: 'trying one level lower' },
      'demo|writing': { shift: 0, byShift: { '0': { n: 10, good: 7, bad: 3, usd: 5 } }, changedAt: 0, why: '' },
      'demo|review': { shift: 1, byShift: { '0': { n: 10, good: 5, bad: 5, usd: 5 }, '1': { n: 4, good: 4, bad: 0, usd: 5 } }, changedAt: 5, why: 'went wrong' },
    },
  }
  const now = withoutUntested(old)
  // The cheaper start and the good results behind it go: those tasks ran at a higher effort than the level says.
  expect(now.starts['demo|coding']).toMatchObject({ shift: 0, byShift: {} })
  // What argued for more care stays, and so do the words.
  expect(now.starts['demo|writing']).toEqual(old.starts['demo|writing'])
  expect(now.starts['demo|review']).toEqual(old.starts['demo|review'])
  expect(now.vocab).toEqual(old.vocab)
  expect(validLearned(now)).toBe(true)
  // Once only: what is learned from now on is kept.
  let l = now
  for (let i = 0; i < 30; i++) l = recordOutcome(l, 'demo', 'coding', 0, 'good', 1, false, NOW, 1, 0, 'medium')
  for (let i = 0; i < 6; i++) l = recordOutcome(l, 'demo', 'coding', -1, 'good', 0.7, false, NOW, 1, 0, 'medium')
  expect(l.starts['demo|coding']!.shift).toBe(-1)
  expect(withoutUntested(l)).toBe(l)
  expect(withoutUntested(emptyLearned())).toEqual(emptyLearned())
  // Another machine that still runs an older version cannot bring it back.
  expect(mergePeers(now, [old]).starts['demo|coding']!.shift).toBe(0)
})

// --- A long message ----------------------------------------------------------------------------------

test('a long message after a pause runs at the task\'s own effort', () => {
  const LONG = `${CODING}. ${'Keep the existing layout, use the theme store for the colours, and add a test for each case. '.repeat(6)}`
  expect(LONG.length).toBeGreaterThan(400)
  const e = env()
  const short = onPrompt(on({ lastPromptAt: NOW - 30 * MIN }), CODING, e).state
  const long = onPrompt(on({ lastPromptAt: NOW - 30 * MIN }), LONG, e).state
  expect(long.messageEffortDelta).toBe(0)
  expect(runs(long, e)).toBe(runs(short, e))
  // A quick reply still lowers it for that message.
  const quick = onPrompt({ ...long, lastPromptAt: NOW }, 'also the footer', { ...e, now: NOW + 5000 }).state
  expect(quick.messageEffortDelta).toBe(-1)
})

test('advice from a learner that never saw a cheaper start run cheaper lowers nothing; more care still applies', () => {
  const given = { starts: { 'demo|coding': -1, 'demo|writing': 1 }, helpers: { 'read|read': -1, 'build|coding': 1 } }
  const { cheaper: _, ...old } = advice(given)
  expect(validAdvice(old)).toBe(true)
  expect(adviceStart(old, 'demo', 'coding', 'small')).toBe(0)
  expect(adviceStart(old, 'demo', 'writing', 'small')).toBe(1)
  expect(adviceHelper(old, 'read', 'read')).toBe(0)
  expect(adviceHelper(old, 'build', 'coding')).toBe(1)
  const now = advice(given)
  expect(validAdvice(now)).toBe(true)
  expect(adviceStart(now, 'demo', 'coding', 'small')).toBe(-1)
  expect(adviceHelper(now, 'read', 'read')).toBe(-1)
  expect(validAdvice({ ...now, cheaper: 'yes' })).toBe(false)
})

test("a team's effort floor holds for helpers too, and the person's cap stays above it", () => {
  const s = onPrompt(initialState('on'), 'add a dark mode toggle to the settings page', env()).state
  const brief = 'Security review of src/login.ts: check for vulnerabilities. Do not edit anything.'
  const plain = onAgentSpawn(s, brief, env(), { parentTier: 'opus' })!
  expect(plain.effort).toBe('high')
  const e = { ...env(), policy: { version: 1 as const, rules: [], effortFloor: { security: 'xhigh' as const } } }
  expect(onAgentSpawn(s, brief, e, { parentTier: 'opus' })!.effort).toBe('xhigh')
  expect(onAgentSpawn(s, brief, { ...e, limits: { ...e.limits, maxEffort: 'high' } }, { parentTier: 'opus' })!.effort).toBe('high')
})
