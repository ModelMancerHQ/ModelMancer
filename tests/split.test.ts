// Splitting work before it starts, nudges during a task, the status line's wording, and advice
// from an outside learner applied within the safety rules.

import { expect, test } from 'claude-code/testing'
import {
  type Advice,
  adviceEscalation,
  adviceHelper,
  adviceRisk,
  adviceSplit,
  adviceStart,
  applyCorrection,
  categoryHint,
  categoryInNote,
  correctedForecast,
  folderOf,
  FORECAST_KEY,
  lessonOf,
  predictKey,
  reworkLesson,
  validAdvice,
} from '../core/advice'
import { features } from '../core/learn'
import { MODEL_GENERATION } from '../core/models'
import { hugeLogNudge, MIN_SAVING, partsOf, proposeSplit, readStreakNudge, READ_STREAK, splitSaving, streakDue } from '../core/split'
import {
  applied,
  defaultEnv,
  emptyFitHistory,
  fitCheck,
  initialState,
  onAgentSpawn,
  onClear,
  onCommand,
  onFileChange,
  onHelperDone,
  onHelperStart,
  onHelperUsage,
  onMainTool,
  onPrompt,
  pickLine,
  type State,
} from '../core/session'

const env = (over: Partial<ReturnType<typeof defaultEnv>> = {}) => ({ ...defaultEnv(1_000_000), repo: 'demo', ...over })
const all = ['haiku', 'sonnet', 'opus', 'fable'] as const

const advice = (over: Partial<Advice> = {}): Advice => ({ version: 1, starts: {}, helpers: {}, escalation: {}, split: {}, predict: {}, risky: {}, cats: {}, explain: [], cheaper: true, ...over })

const SEARCH_THEN_BUILD = 'Find every place that reads the RETRY_LIMIT setting across the whole repo, then refactor the retry logic across the services to use the new config module and update the tests'

// ---------------------------------------------------------------------------------------------
// Splitting

test('partsOf splits on "then", semicolons, sentences and list items', () => {
  expect(partsOf('Find the callers of parseDate; then rewrite them to use the new helper')).toEqual(['Find the callers of parseDate', 'rewrite them to use the new helper'])
  expect(partsOf('- list the failing tests in CI\n- fix the flaky timer test')).toEqual(['list the failing tests in CI', 'fix the flaky timer test'])
  expect(partsOf('Run the tests. Then fix what fails in the parser.')).toEqual(['Run the tests.', 'fix what fails in the parser.'])
  expect(partsOf('ok go')).toEqual([])
})

test('splitSaving: reading moved off Opus saves more the longer the task runs; Opus to Opus saves nothing', () => {
  const medium = splitSaving('read', 'opus', 'medium', 'sonnet')
  const large = splitSaving('read', 'opus', 'large', 'sonnet')
  expect(medium).toBeGreaterThan(MIN_SAVING)
  expect(large).toBeGreaterThan(medium)
  expect(splitSaving('review', 'opus', 'large', 'opus')).toBeLessThan(MIN_SAVING) // same model: only the context is saved
  expect(splitSaving('terminal', 'opus', 'medium', 'sonnet')).toBeLessThan(MIN_SAVING)
})

test('proposeSplit suggests the independent search for a helper and keeps the build here', () => {
  const plan = proposeSplit({ text: SEARCH_THEN_BUILD, category: 'coding', size: 'large', main: 'opus', available: all })
  expect(plan).not.toBeNull()
  expect(plan!.helpers.map((p) => p.job)).toEqual(['read'])
  expect(plan!.parts.some((p) => p.job === 'build')).toBe(true)
  expect(plan!.saving).toBeGreaterThanOrEqual(MIN_SAVING)
  expect(plan!.note).toContain('helper agent')
  expect(plan!.line).toMatch(/^split: search\/read to helpers/)
})

test('proposeSplit stays quiet for small work, small edits, chained edits, history-bound parts and cheap main models', () => {
  const base = { text: SEARCH_THEN_BUILD, category: 'coding' as const, size: 'large' as const, main: 'opus' as const, available: all }
  expect(proposeSplit({ ...base, size: 'small' })).toBeNull()
  expect(proposeSplit({ ...base, category: 'small-edit' })).toBeNull()
  expect(proposeSplit({ ...base, main: 'sonnet' })).toBeNull()
  expect(proposeSplit({ ...base, available: ['opus'] })).toBeNull() // no cheaper helper model here
  expect(proposeSplit({ ...base, text: 'Find the error you just showed above, then fix the parser and add a test' })).toBeNull()
  expect(proposeSplit({ ...base, text: 'Add the field to the model; then update the serializer for it; then change the API handler to return it' })).toBeNull()
})

test('nudges name the step count and the output size', () => {
  expect(readStreakNudge(12)).toContain('12 read-only steps')
  expect(hugeLogNudge(80_000)).toContain('about 20k tokens')
})

// ---------------------------------------------------------------------------------------------
// The session: split note, helpers, nudges, rework, status line

function started(text: string, mode: State['mode'] = 'on', e = env()) {
  const r = onPrompt({ ...initialState(mode), baseTier: 'opus', baseEffort: 'medium' }, text, e)
  return r
}

test('a new task carries its split plan; small tasks have none', () => {
  const r = started(SEARCH_THEN_BUILD)
  expect(r.split?.helpers.length).toBe(1)
  expect(r.state.task!.split).toBe(r.split!)
  expect(r.context.some((c) => c.includes('split'))).toBe(false) // the note travels separately, so the adapter decides
  expect(started('rename foo to bar in utils').split).toBeUndefined()
})

test('advice can switch the split suggestion off for a kind and size of task', () => {
  const t = started(SEARCH_THEN_BUILD).state.task!
  const r = started(SEARCH_THEN_BUILD, 'on', env({ advice: advice({ split: { [`${t.category}|${t.size.size}`]: false } }) }))
  expect(r.split).toBeUndefined()
  expect(started(SEARCH_THEN_BUILD, 'on', env({ advice: advice({ split: { 'writing|small': false } }) })).split).toBeDefined()
})

test('helpers: started, reported, objected to; their cost counts towards the task', () => {
  let s = started(SEARCH_THEN_BUILD).state
  s = onHelperStart(s, 'tu1', { job: 'read', category: 'read', shift: 0 })
  s = onHelperStart(s, 'tu2', null) // a helper whose model someone else chose: counted, not judged
  expect(s.task!.helpers.length).toBe(1)
  expect(s.task!.helpersUsed).toBe(2)
  s = onHelperUsage(s, 'sonnet', { input_tokens: 1000, output_tokens: 1000, cache_read_input_tokens: 10_000 })
  expect(s.task!.helperUsd).toBeGreaterThan(0)
  s = onHelperDone(s, 'tu1', false, 1_000_100)
  expect(s.task!.helpers[0]!.doneAt).toBe(1_000_100)
  // The person objects right after the helper reported: its work counts as bad.
  const r = onPrompt(s, "no, that's wrong, you missed half of them", env({ now: 1_000_200 }))
  expect(r.state.task!.helpers[0]!.verdict).toBe('bad')
  // A helper that failed is bad at once.
  const failed = onHelperDone(onHelperStart(started(SEARCH_THEN_BUILD).state, 'x', { job: 'read', category: 'read', shift: 0 }), 'x', true, 5)
  expect(failed.task!.helpers[0]!.verdict).toBe('bad')
})

test('onMainTool: one nudge after a long read-only streak, one after a huge log; a redone search counts against the helper', () => {
  let s = started(SEARCH_THEN_BUILD).state
  s = onHelperDone(onHelperStart(s, 'h', { job: 'read', category: 'read', shift: 0 }), 'h', false, 1)
  const nudges: string[] = []
  for (let i = 0; i < READ_STREAK + 3; i++) {
    const r = onMainTool(s, { readOnly: true, chars: 2000 })
    s = r.state
    if (r.nudge) nudges.push(r.nudge)
  }
  expect(nudges.length).toBe(1)
  expect(s.task!.helpers[0]!.verdict).toBe('bad')
  // An edit right after the report means it was used: searching later does not count against it.
  let used = onHelperDone(onHelperStart(started(SEARCH_THEN_BUILD).state, 'h2', { job: 'read', category: 'read', shift: 0 }), 'h2', false, 1)
  used = onMainTool(used, { readOnly: false, chars: 100 }).state
  for (let i = 0; i < READ_STREAK; i++) used = onMainTool(used, { readOnly: true, chars: 100 }).state
  expect(used.task!.helpers[0]!.verdict).toBeNull()
  const log = onMainTool(s, { readOnly: false, chars: 90_000, command: 'npm test' })
  expect(log.nudge).toContain('k tokens')
  // Again only for one at least twice the first limit.
  expect(onMainTool(log.state, { readOnly: false, chars: 60_000, command: 'npm test' }).nudge).toBeNull()
  // On Sonnet a helper runs on the same model: it saves only where much is read again and again.
  const on = (tier: 'sonnet' | 'haiku', size: 'medium' | 'large') => {
    const p = onPrompt({ ...initialState('on'), baseTier: tier, baseEffort: 'medium' }, 'rename foo to bar in utils', env()).state
    return { ...p, task: { ...p.task!, size: { ...p.task!.size, size }, choice: { ...p.task!.choice!, tier } } } as State
  }
  const streak = (s: State, chars: number) => {
    let n = 0
    for (let i = 0; i < READ_STREAK; i++) {
      const r = onMainTool(s, { readOnly: true, chars })
      s = r.state
      if (r.nudge) n++
    }
    return n
  }
  expect(streak(on('sonnet', 'medium'), 500)).toBe(0)
  expect(streak(on('sonnet', 'large'), 500)).toBe(1)
  expect(streak(on('sonnet', 'medium'), 100_000)).toBeGreaterThan(0)
  expect(streak(on('haiku', 'large'), 500)).toBe(0)
  // A few steps that brought in much text are enough.
  expect([1, 2, 3].map((n) => streakDue(n, 20_000 * n, 0))).toEqual([false, false, true])
  expect(streakDue(100, 1e6, 3)).toBe(false)
  expect(onMainTool(initialState('on'), { readOnly: true, chars: 1 }).nudge).toBeNull()
})

test('rework: the same files fixed again soon after mark the last task as gone wrong', () => {
  let s = started('Add the export button to the invoices page').state
  s = onFileChange(s, 'src/invoices/export.ts', env()).state
  s = onClear(s, env({ now: 1_000_500 })).state
  expect(s.lastFinished?.files).toContain('src/invoices/export.ts')
  // "still works" is no fix: the same file in a new task that does not sound like a fix changes nothing.
  const test = onFileChange(onPrompt(s, 'add a test that the export still works with empty invoices', env({ now: 1_050_000 })).state, 'src/invoices/export.ts', env({ now: 1_050_100 })).state
  expect(test.rework).toBeNull()
  s = onPrompt(s, 'the export button is broken, fix it', env({ now: 1_100_000 })).state
  s = onFileChange(s, 'src/invoices/export.ts', env({ now: 1_100_100 })).state
  expect(s.rework?.files).toContain('src/invoices/export.ts')
  expect(s.lastFinished).toBeNull()
})

test('status line: speaks of this request only; the app\'s picker shows the setting beside it', () => {
  const s: State = { ...initialState('on'), baseTier: 'opus', baseEffort: 'medium' }
  expect(pickLine(s, 'opus', 'high')).toBe('this request: Opus high')
  expect(pickLine(s, 'fable', 'high')).toBe('this request: Fable high')
  expect(pickLine(s, 'opus', 'medium')).toBe('this request: Opus medium, your setting')
  expect(pickLine({ ...s, mode: 'observe' }, 'opus', 'high')).toBe('would use Opus high')
  expect(pickLine({ ...s, mode: 'observe' }, 'opus', 'medium')).toBe('would keep Opus medium (your setting)')
  // The setting's effort is unknown (the model's default): never claimed to be the same.
  expect(pickLine({ ...s, baseEffort: null }, 'opus', 'xhigh')).toBe('this request: Opus xhigh')
  expect(pickLine({ ...s, baseEffort: null }, 'opus', 'medium')).toBe('this request: Opus medium')
  for (const line of [pickLine(s, 'opus', 'high'), pickLine(s, 'opus', 'medium')]) expect(line).not.toMatch(/sending|setting:/)
  const migration = onPrompt(s, 'Write the data migration that splits the orders.address column', env()).state
  expect(applied(migration, env())!.line).toMatch(/^this request: Opus (high|xhigh) · /)
})

// ---------------------------------------------------------------------------------------------
// Advice, within the safety rules

test('adviceStart: sized advice first, clamped to the floors and two levels up', () => {
  const a = advice({ starts: { 'demo|coding|large': 2, 'demo|coding': -1, 'demo|security': -1, 'demo|writing': 7 } })
  expect(adviceStart(a, 'demo', 'coding', 'large')).toBe(2)
  expect(adviceStart(a, 'demo', 'coding', 'small')).toBe(-1)
  expect(adviceStart(a, 'demo', 'security', 'small')).toBe(0) // never below a safety floor
  expect(adviceStart(a, 'demo', 'writing', 'small')).toBe(2)
  expect(adviceStart(null, 'demo', 'coding', 'small')).toBeNull()
  // A new task starts where the advice says.
  const s = onPrompt(initialState('on'), 'implement the export button on the invoices page across the whole app', env({ advice: a }))
  expect(s.state.task!.learnedShift).toBe(adviceStart(a, 'demo', s.state.task!.category, s.state.task!.size.size) ?? 0)
})

test('adviceHelper: reviews and decisions never go below their default; helper picks follow the advice', () => {
  const a = advice({ helpers: { 'review|review': -1, 'read|read': -1, 'build|coding': 1 } })
  expect(adviceHelper(a, 'review', 'review')).toBe(0)
  expect(adviceHelper(a, 'read', 'read')).toBe(-1)
  expect(adviceHelper(a, 'build', 'coding')).toBe(1)
  expect(adviceHelper(undefined, 'build', 'coding')).toBe(0)
  const plain = onAgentSpawn(initialState('on'), 'Implement the CSV export in src/export.ts and add tests', env(), { parentTier: 'opus' })!
  const more = onAgentSpawn(initialState('on'), 'Implement the CSV export in src/export.ts and add tests', env({ advice: a }), { parentTier: 'opus' })!
  expect(more.shift).toBe(1)
  expect(more.reasons).toContain('learned: these helpers need more')
  expect([plain.tier, plain.effort]).not.toEqual([more.tier, more.effort])
})

test('adviceEscalation: one to three steps; "stronger model first" turns an effort step into a model step', () => {
  expect(adviceEscalation(advice({ escalation: { 'demo|coding': { maxAuto: 9, modelFirst: true } } }), 'demo', 'coding')).toEqual({ maxAuto: 3, modelFirst: true })
  expect(adviceEscalation(advice({ escalation: { 'demo|coding': { maxAuto: 0, modelFirst: false } } }), 'demo', 'coding').maxAuto).toBe(1)
  expect(adviceEscalation(null, 'demo', 'coding')).toEqual({ maxAuto: 2, modelFirst: false })
  const e = env({ advice: advice({ escalation: { 'demo|coding': { maxAuto: 2, modelFirst: true } } }) })
  let s = onPrompt({ ...initialState('on'), baseTier: 'sonnet', baseEffort: 'medium' }, 'add a dark mode toggle to the settings page', e).state
  expect(s.task!.category).toBe('coding')
  const fail = 'FAIL src/export.test.ts\n  expected 3 received 2'
  s = onCommand(s, 'npm test', true, fail, e).state
  const r = onCommand(s, 'npm test', true, fail, e)
  expect(r.notes.join(' ')).toContain('more effort rarely fixed failures here')
  expect(r.state.task!.escalationsBy).toEqual([{ kind: 'model', check: expect.any(String) }])
})

test('adviceRisk: a folder learned as often reworked gets more care, only ever upwards', () => {
  const a = advice({ risky: { 'demo|src/reports': 'changes here often needed rework' } })
  expect(adviceRisk(a, 'demo', 'src/reports/summary.ts')).toContain('rework')
  expect(adviceRisk(a, 'demo', 'src/ui/button.ts')).toBeNull()
  const e = env({ advice: a })
  const s = onPrompt(initialState('on'), 'add a dark mode toggle to the settings page', e).state
  const after = onFileChange(s, 'src/reports/summary.ts', e).state
  expect(after.task!.pathRisk).toBe('risky')
  expect(after.task!.pathLabels).toContain('a folder often reworked here') // no folder name: labels reach the m:wrong report
  expect(onFileChange(s, 'src/reports/summary.ts', env()).state.task!.pathRisk).toBe('normal')
  // A path already critical by the built-in rules stays critical.
  expect(onFileChange(s, 'src/billing/charge.ts', env({ advice: advice({ risky: { 'demo|src/billing': 'x' } }) })).state.task!.pathRisk).toBe('critical')
  expect(folderOf('README.md')).toBeNull()
  expect(folderOf('./a/b/c/d.ts')).toBe('a/b')
})

const near = (a: number, b: number) => expect(Math.abs(a - b)).toBeLessThan(1e-6)

test('applyCorrection and correctedForecast move and widen ranges; estimates use them at the start', () => {
  const [lo, hi] = applyCorrection({ bias: Math.log(2), widen: 1 }, [1, 4])
  near(Math.sqrt(lo * hi), 4)
  near(hi / lo, 4)
  expect(applyCorrection(undefined, [1, 4])).toEqual([1, 4])
  const f = { window: 'weekly' as const, used: 50, perHour: 2, runsOutAt: null, resetsAt: null }
  near(correctedForecast(f, { bias: Math.log(2), widen: 1 }, 0)!.perHour, 4)
  expect(correctedForecast(f, undefined, 0)).toBe(f)
  const s = onPrompt({ ...initialState('on'), baseTier: 'opus', baseEffort: 'medium' }, 'implement the export button on the invoices page', env()).state
  const t = s.task!
  const plain = fitCheck(s, emptyFitHistory(), env())
  const doubled = fitCheck(s, emptyFitHistory(), env({ advice: advice({ predict: { [predictKey('usd', t.category, t.size.size)]: { bias: Math.log(2), widen: 1 } } }) }))
  near(Math.sqrt(doubled.usd![0] * doubled.usd![1]) / Math.sqrt(plain.usd![0] * plain.usd![1]), 2)
  expect(FORECAST_KEY).toBe('forecast|all|weekly')
})

test('categoryHint follows learned words only when clearly sure, and never moves an unsure floor reading', () => {
  const words = 'the flaky timer in the scheduler'
  const table = Object.fromEntries(features(words).map((f) => [f, 3]))
  const a = advice({ cats: { debugging: table } })
  expect(categoryHint(a, words)).toBe('debugging')
  expect(categoryHint(advice(), words)).toBeNull()
  // An unsure reading in a safety-floor category keeps its category, whatever the words say.
  const unsure = 'investigate the crash on the settings page'
  const read = onPrompt(initialState('on'), unsure, env()).state.task!
  expect(read.read.confidence).toBeLessThan(0.4)
  expect(read.category).toBe('debugging')
  const pushed = advice({ cats: { writing: Object.fromEntries(features(unsure).map((f) => [f, 3])) } })
  expect(categoryHint(pushed, unsure)).toBe('writing')
  expect(onPrompt(initialState('on'), unsure, env({ advice: pushed })).state.task!.category).toBe('debugging')
  expect(categoryInNote('this was debugging, not coding')).toBe('debugging')
  expect(categoryInNote('this was marketing')).toBe('business')
  expect(categoryInNote('too weak')).toBeNull()
  expect(categoryInNote('should be a small edit')).toBe('small-edit')
})

test('validAdvice refuses malformed, oversized or unbounded advice whole', () => {
  expect(validAdvice(advice())).toBe(true)
  expect(validAdvice({ ...advice(), version: 2 })).toBe(false)
  expect(validAdvice(advice({ starts: { 'demo|coding': 5 } }))).toBe(false)
  expect(validAdvice(advice({ escalation: { 'demo|coding': { maxAuto: 4, modelFirst: false } } }))).toBe(false)
  expect(validAdvice(advice({ predict: { x: { bias: 9, widen: 1 } } }))).toBe(false)
  expect(validAdvice(advice({ cats: { nonsense: {} } }))).toBe(false)
  expect(validAdvice(advice({ explain: ['x'.repeat(201)] }))).toBe(false)
  expect(validAdvice(advice({ risky: Object.fromEntries(Array.from({ length: 2001 }, (_, i) => [`r|d${i}`, 'x'])) }))).toBe(false)
  expect(validAdvice(null)).toBe(false)
})

test('lessons carry numbers, labels, folders and hashed words, never the request', () => {
  const secret = 'Refactor the payment-gateway retry logic for ACME Corp across the services'
  let s = onPrompt({ ...initialState('on'), baseTier: 'opus', baseEffort: 'medium' }, secret, env()).state
  s = onFileChange(s, 'src/payments/retry.ts', env()).state
  const done = onClear(s, env({ now: 1_000_900 }))
  const lesson = lessonOf(done.finished!.task, done.finished!.receipt, MODEL_GENERATION)
  expect(lesson.folders).toEqual(['src/payments'])
  expect(lesson.generation).toBe(MODEL_GENERATION)
  expect(lesson.features.length).toBeGreaterThan(0)
  expect(JSON.stringify(lesson)).not.toMatch(/ACME|payment-gateway|Refactor/)
  const late = reworkLesson(done.state.lastFinished!, 'demo', 2_000_000, MODEL_GENERATION)
  expect(late).toMatchObject({ rework: true, outcome: 'bad', folders: ['src/payments'] })
  expect(adviceSplit(null, 'coding', 'large')).toBe(true)
})

test('the next helper note needs twice as much, also with long texts, and promises only what is so', () => {
  expect([3, 4, 5, 6].map((n) => streakDue(n, 40_000 * n, 1))).toEqual([false, false, false, true])
  expect(readStreakNudge(6)).toContain('on a cheaper model')
  expect(readStreakNudge(6, false)).not.toContain('cheaper model')
})
