// Trials of a cheaper start (the `trials` setting): once a kind of work keeps going well in a
// repository, one task in five starts one effort step lower, and the start moves down only when those
// went well too. Never for the safety kinds of work, risky or large tasks, or outside on mode.
// Invented prompts only; the random source is injected.

import { expect, test } from 'claude-code/testing'
import { type Advice, lessonOf } from '../core/advice'
import { readTask } from '../core/classify'
import { DECAY, emptyLearned, heldBack, HOLD_BACK, type Learned, mergePeers, MIN_TASKS_UP, NO_DOWNSHIFT, recordOutcome, startKey, startOutcome, TRIAL_MIN, TRIAL_RATE, TRIAL_RUNS, trialDue, trialsHeld, validLearned } from '../core/learn'
import { applied, comparedAs, defaultEnv, type Env, initialState, learnWeight, levelOf, onClear, onCommand, onFileChange, noteLift, onPrompt, planTask, type State, trialWanted, usualStart } from '../core/session'
import { weekReport } from '../core/report'

const NOW = Date.UTC(2026, 11, 10, 12)
const CODING = 'Add a dark mode toggle to the settings page'
/** Evidence of so many tasks at a typical cost of $1 (or `cost`) each. */
const ev = (good: number, bad = 0, cost = 1) => ({ n: good + bad, good, bad, usd: 1, runs: good + bad, costs: { medium: [good + bad, (good + bad) * Math.log(cost)] as [number, number] } })
const learned = (by: Record<string, ReturnType<typeof ev>>, shift = 0, category = 'coding'): Learned => ({ ...emptyLearned(), starts: { [startKey('demo', category as 'coding')]: { shift, byShift: by, changedAt: 0, why: '' } } })
const WELL = learned({ '0': ev(12) })
const on = (over: Partial<State> = {}): State => ({ ...initialState('on'), baseTier: 'opus', baseEffort: 'medium', ...over })
const env = (over: Partial<Env> = {}): Env => ({ ...defaultEnv(NOW), repo: 'demo', learned: WELL, rand: () => 0, ...over })
const runs = (s: State, e: Env) => `${applied(s, e)!.tier} ${applied(s, e)!.effort}`

test('trials: after enough good tasks, a drawn one starts one effort lower and says so', () => {
  const e = env()
  const r = onPrompt(on(), CODING, e)
  expect(runs(r.state, e)).toBe('opus low')
  expect(r.state.task).toMatchObject({ trial: true, cheaper: true })
  expect(levelOf(r.state.task!)).toBe(-1)
  expect(usualStart(r.state.task!)).toBe(0)
  expect(applied(r.state, e)!.line).toContain('trying a cheaper start')
  const done = onClear(r.state, e).finished!
  expect(done.receipt).toMatchObject({ trial: true, cheaper: true, shift: -1 })
  expect(lessonOf(done.task, done.receipt, 'g')).toMatchObject({ trial: true, cheaper: true, startShift: -1 })
  // Not drawn: as usual, with no mark.
  const usual = env({ rand: () => TRIAL_RATE })
  const p = onPrompt(on(), CODING, usual)
  expect(runs(p.state, usual)).toBe('opus medium')
  expect(p.state.task!.trial).toBeUndefined()
  expect(onClear(p.state, usual).finished!.receipt.trial).toBeUndefined()
})

test('trials: only where the usual start went well, and not soon after one that went badly', () => {
  expect(trialDue(emptyLearned(), 'demo', 'coding')).toBe(false)
  expect(trialDue(learned({ '0': ev(MIN_TASKS_UP - 1) }), 'demo', 'coding')).toBe(false)
  expect(trialDue(learned({ '0': ev(MIN_TASKS_UP) }), 'demo', 'coding')).toBe(true)
  expect(trialDue(learned({ '0': ev(9, 2) }), 'demo', 'coding')).toBe(false)
  expect(trialDue(WELL, 'other', 'coding')).toBe(false)
  // Moved up: no trial. Moved down: none is needed, unless an add-on holds this size at the usual start.
  expect(trialDue(learned({ '0': ev(12), '1': ev(9) }, 1), 'demo', 'coding')).toBe(false)
  const low = learned({ '0': ev(12), '-1': ev(9, 0, 0.7) }, -1)
  expect(onPrompt(on(), CODING, env({ learned: low })).state.task).toMatchObject({ learnedShift: -1 })
  expect(onPrompt(on(), CODING, env({ learned: low })).state.task!.trial).toBeUndefined()
  expect(trialDue(low, 'demo', 'coding')).toBe(true)
  const size = onPrompt(on(), CODING, env()).state.task!.size.size
  const held: Advice = { version: 1, starts: { [`demo|coding|${size}`]: 0 }, helpers: {}, escalation: {}, split: {}, predict: {}, risky: {}, cats: {}, explain: [], cheaper: true }
  expect(onPrompt(on(), CODING, env({ learned: low, advice: held })).state.task).toMatchObject({ trial: true, learnedShift: -1 })
  expect(trialDue(learned({ '0': ev(12), '-1': ev(5, 2) }, -1), 'demo', 'coding')).toBe(false)
  // One bad trial pauses them for about a dozen tasks.
  let l = recordOutcome(WELL, 'demo', 'coding', -1, 'bad', 1, false, NOW, 1, 0, 'medium')
  expect(trialDue(l, 'demo', 'coding')).toBe(false)
  let tasks = 0
  while (!trialDue(l, 'demo', 'coding') && tasks < 100) {
    l = recordOutcome(l, 'demo', 'coding', 0, 'good', 1, false, NOW, 1, 0, 'medium')
    tasks++
  }
  expect(tasks).toBeGreaterThan(9)
  expect(tasks).toBeLessThan(16)
  for (const category of NO_DOWNSHIFT) expect(trialDue(learned({ '0': ev(30) }, 0, category), 'demo', category)).toBe(false)
})

test('trials: never outside on mode, pinned, risky, unsure, at full effort, large, or without a random source', () => {
  const read = readTask(CODING)
  let draws = 0
  const e = { learned: WELL, repo: 'demo', rand: () => (draws++, 0) }
  for (const mode of ['observe', 'off'] as const) expect(trialWanted(initialState(mode), e, read)).toBe(false)
  expect(trialWanted(on({ pinTier: 'opus' }), e, read)).toBe(false)
  expect(trialWanted(on({ pinEffort: 'high' }), e, read)).toBe(false)
  expect(trialWanted(on(), { ...e, trials: 'off' }, read)).toBe(false)
  expect(trialWanted(on(), { learned: WELL, repo: 'demo' }, read)).toBe(false)
  expect(trialWanted(on(), e, { ...read, risky: true })).toBe(false)
  expect(trialWanted(on(), e, { ...read, thinkMax: true })).toBe(false)
  expect(trialWanted(on(), e, { ...read, bump: 1 })).toBe(false)
  expect(trialWanted(on(), e, { ...read, confidence: 0.1 })).toBe(false)
  expect(draws).toBe(0) // the random source is not even asked
  expect(trialWanted(on(), e, read)).toBe(true)
  // Asked to think hard about it: as much effort as without trials.
  const hard = `${CODING}, think hard about it`
  expect(onPrompt(on(), hard, env()).state.task!.trial).toBeUndefined()
  expect(runs(onPrompt(on(), hard, env()).state, env())).toBe(runs(onPrompt(on(), hard, env({ trials: 'off' })).state, env({ trials: 'off' })))
  // A large task is no trial, and stretch mode needs none.
  const big = env()
  const large = onPrompt(on(), `${CODING}, rewrite every component across the whole codebase to use it, migrate all pages, update the docs and add end-to-end tests for each of them`, big).state.task!
  if (large.size.size === 'large') expect(large.trial).toBeUndefined()
  const s = onPrompt(on(), CODING, env({ stretch: 'on' })).state.task!
  expect(s.trial).toBeUndefined()
  expect(s.stretch).toBe(-1)
})

test('trials: the start moves down only when they held up', () => {
  // However many tasks go well at the usual start, it stays without a trial.
  let l = emptyLearned()
  for (let i = 0; i < 60; i++) l = recordOutcome(l, 'demo', 'coding', 0, 'good', 1, false, NOW, 1, 0, 'medium')
  expect(l.starts[startKey('demo', 'coding')]!.shift).toBe(0)
  // With good ones it moves, and says why.
  for (let i = 0; i < TRIAL_RUNS - 1; i++) l = recordOutcome(l, 'demo', 'coding', -1, 'good', 0.7, false, NOW, 1, 0, 'medium')
  expect(l.starts[startKey('demo', 'coding')]!.shift).toBe(0)
  l = recordOutcome(l, 'demo', 'coding', -1, 'good', 0.7, false, NOW, 1, 0, 'medium')
  const st = l.starts[startKey('demo', 'coding')]!
  expect(st.shift).toBe(-1)
  expect(st.why).toContain('so did 6 cheaper ones at 30% less cost')
  // With a bad one among them it does not.
  let m = emptyLearned()
  for (let i = 0; i < 40; i++) m = recordOutcome(m, 'demo', 'coding', 0, 'good', 1, false, NOW, 1, 0, 'medium')
  for (const o of ['good', 'good', 'good', 'bad', 'good', 'good', 'good'] as const) m = recordOutcome(m, 'demo', 'coding', -1, o, 0.5, false, NOW, 1, 0, 'medium')
  expect(m.starts[startKey('demo', 'coding')]!.shift).toBe(0)
  expect(trialsHeld(undefined, ev(20))).toBe(false)
  expect(trialsHeld(ev(TRIAL_RUNS - 1, 0, 0.5), ev(20))).toBe(false)
  expect(trialsHeld(ev(TRIAL_RUNS, 0, 0.5), ev(20))).toBe(true)
  // As good, but no cheaper; or nothing to compare it with; or results from before tries were counted.
  expect(trialsHeld(ev(12, 0, 1), ev(20))).toBe(false)
  expect(trialsHeld(ev(12, 0, 0.5), undefined)).toBe(false)
  expect(trialsHeld({ n: 9, good: 9, bad: 0, usd: 1 }, ev(20))).toBe(false)
  // Enough trials can be gathered at this rate although older results fade.
  expect((TRIAL_RATE / (1 - DECAY)) * 0.9).toBeGreaterThan(TRIAL_MIN)
})

test('trials: a failed check raises one as usual, and it counts as not enough', () => {
  const e = env()
  let s = onPrompt(on(), CODING, e).state
  for (let i = 0; i < 3; i++) s = onCommand(s, 'npm test', true, 'FAIL src/theme.test.ts\n  expected dark, received light', { ...e, now: NOW + i * 60_000 }).state
  expect(s.task!.escalations).toBeGreaterThan(0)
  expect(runs(s, e)).not.toBe('opus low')
  expect(applied(s, e)!.line).not.toContain('trying')
  expect(startOutcome(s.task!, 'good')).toBe('bad')
  expect(startOutcome(s.task!, 'unknown')).toBe('bad')
  // A risky file raises it too; then it says nothing good about the cheaper start.
  const risky = onFileChange(onPrompt(on(), CODING, e).state, 'db/migrations/007_theme.sql', e).state
  expect(runs(risky, e)).not.toBe('opus low')
  expect(startOutcome(risky.task!, 'good')).toBe('unknown')
  expect(startOutcome(risky.task!, 'bad')).toBe('bad')
  // Stretch mode and a learned cheaper start are judged the same way.
  for (const over of [{ stretch: 'on' as const }, { learned: learned({ '0': ev(12), '-1': ev(9, 0, 0.7) }, -1), rand: () => 0.5 }]) {
    const t = onPrompt(on(), CODING, env(over)).state.task!
    expect(t.cheaper).toBe(true)
    expect(startOutcome(t, 'good')).toBe('good')
    expect(startOutcome({ ...t, escalations: 2 }, 'good')).toBe('bad')
  }
  // An ordinary task keeps its outcome, raised or not.
  const p = onPrompt(on(), CODING, env({ rand: () => 0.5 })).state.task!
  expect(startOutcome({ ...p, escalations: 2 }, 'good')).toBe('good')
})

test('trials: one the person raised says nothing about the cheaper start', () => {
  const e = env()
  const s = onPrompt(on(), CODING, e).state
  const sent = (x: State) => noteLift(x, e, applied(x, e)!)
  expect(sent(s).task!.lifted).toBeUndefined()
  expect(startOutcome(sent(s).task!, 'good')).toBe('good')
  for (const raised of [{ ...s, baseEffort: 'high' as const }, { ...s, pinEffort: 'high' as const }, { ...s, pinTier: 'fable' as const }, { ...s, baseTier: 'fable' as const }]) {
    const r = sent(raised)
    expect(r.task!.lifted).toBe(true)
    expect(applied(raised, e)!.line).not.toContain('trying')
    expect(startOutcome(r.task!, 'good')).toBe('unknown')
    expect(startOutcome(r.task!, 'bad')).toBe('bad')
    // Back to their own setting, it still did not run cheaper throughout.
    expect(sent({ ...s, task: r.task }).task!.lifted).toBe(true)
  }
  // Planning first, at one effort more, is part of the start; a lower pin is no raise.
  expect(sent({ ...s, task: { ...s.task!, phase: 'plan' } }).task!.lifted).toBeUndefined()
  expect(sent({ ...s, pinEffort: 'low' }).task!.lifted).toBeUndefined()
})

test('trials: one that started at the person\'s own higher effort is none, also when they lower it on the way', () => {
  const e = env()
  const s = onPrompt(on({ baseEffort: 'high' }), CODING, e).state
  expect(s.task!.cheaper).toBe(false)
  const lowered = planTask({ ...s, baseEffort: 'medium' }, e)
  expect(runs(lowered, e)).toBe('opus medium')
  expect(levelOf(lowered.task!)).toBe(0)
})

test('below the usual start, work goes back up sooner', () => {
  const low = learned({ '0': ev(12), '-1': ev(10, 2) }, -1)
  const back = recordOutcome(low, 'demo', 'coding', -1, 'bad', 1, false, NOW, 1, 0, 'medium')
  expect(back.starts[startKey('demo', 'coding')]!.shift).toBe(0)
  // The same share at the usual start is no reason to spend more.
  const same = recordOutcome(learned({ '0': ev(10, 2) }), 'demo', 'coding', 0, 'bad', 1, false, NOW, 1, 0, 'medium')
  expect(same.starts[startKey('demo', 'coding')]!.shift).toBe(0)
})

test('a team\'s budget that asked for a cheaper start does not make it the usual one', () => {
  const steer: Advice = { version: 1, starts: { 'demo|coding': -1 }, helpers: {}, escalation: {}, split: {}, predict: {}, risky: {}, cats: {}, explain: [], cheaper: true }
  const e = env({ learned: emptyLearned(), advice: steer, rand: () => 0.5 })
  const s = onPrompt(on(), CODING, e).state
  expect(s.task!.cheaper).toBe(true)
  const t = s.task!
  const l = recordOutcome(emptyLearned(), 'demo', 'coding', levelOf(t), startOutcome(t, 'good'), 1, false, NOW, 1, usualStart(t))
  expect(runs(onPrompt(on(), CODING, env({ learned: l, rand: () => 0.5 })).state, env())).toBe('opus medium')
})

test('trials off: nothing learned starts work cheaper, and more care stays', () => {
  const off = (l: Learned) => env({ learned: l, trials: 'off' })
  const low = learned({ '0': ev(12), '-1': ev(9, 0, 0.7) }, -1)
  expect(runs(onPrompt(on(), CODING, env({ learned: low, rand: () => 0.5 })).state, env())).toBe('opus low')
  expect(runs(onPrompt(on(), CODING, off(low)).state, off(low))).toBe('opus medium')
  expect(onPrompt(on(), CODING, off(learned({ '1': ev(9) }, 1))).state.task!.learnedShift).toBe(1)
})

test('results from before trials, with the explore setting, still teach at half weight', () => {
  expect(learnWeight({})).toBe(1)
  expect(learnWeight({ weak: true })).toBe(0.5)
  expect(learnWeight({ explored: true })).toBe(0.5)
})

// --- Work done again -------------------------------------------------------------------------------

test('the week: fixing a task that ran cheaper counts against the saving, fixing another does not', () => {
  const e = env()
  const first = onPrompt(on(), CODING, e).state
  const changed = onFileChange({ ...first, task: { ...first.task!, usage: { input: 1, output: 1, cacheRead: 1, cacheWrite: 1, usd: 1, requests: 9 } } }, 'src/theme.ts', e).state
  const later = env({ now: NOW + 10 * 60_000, rand: () => 0.5 })
  const fix = onPrompt(changed, 'Fix the theme toggle, it is broken on reload', later)
  const a = fix.finished!.receipt
  expect(a.trial).toBe(true)
  const fixing = onFileChange(fix.state, 'src/theme.ts', later).state
  expect(fixing.task!.redoes).toEqual({ id: a.id, endedAt: a.endedAt })
  const b = onClear({ ...fixing, task: { ...fixing.task!, usage: { input: 1, output: 1, cacheRead: 1, cacheWrite: 1, usd: 1, requests: 9 } } }, env({ now: NOW + 20 * 60_000 })).finished!.receipt
  expect(b.redoes).toEqual({ id: a.id, endedAt: a.endedAt })
  // The first cost $1 in place of $2; fixing it cost $1: nothing was saved.
  const one = { ...a, baselineUsd: 2 }
  const text = weekReport([one, { ...b, baselineUsd: 1 }], emptyLearned(), NOW + 3600_000)
  expect(text).toContain('$2.00')
  expect(text).toContain('about the same as your own setting (≈ $2.00), with $1.00 for fixing earlier cheaper work counted against it')
  expect(text).toContain('Done again: 1 task ($1.00)')
  expect(text).toContain('Tried a cheaper start: 1 task')
  // The first ran at the person's own setting or above: fixing it is ordinary work.
  expect(weekReport([{ ...a, baselineUsd: 1 }, { ...b, baselineUsd: 1 }], emptyLearned(), NOW + 3600_000)).not.toContain('Done again')
  // The first is not known any more: nothing is claimed about it.
  expect(weekReport([{ ...b, baselineUsd: 1 }], emptyLearned(), NOW + 3600_000)).not.toContain('Done again')
})

test('the week: with nothing but such fixes, the line says so in place of a share', () => {
  const e = env()
  const r = onClear(onPrompt(on(), CODING, e).state, e).finished!.receipt
  const day = 24 * 3600_000
  const u = { input: 1, output: 1, cacheRead: 1, cacheWrite: 1, usd: 1, requests: 9 }
  const first = { ...r, usage: u, baselineUsd: 2, endedAt: NOW - 8 * day }
  const fix = { ...r, id: r.id + 1, usage: u, baselineUsd: 1, endedAt: NOW, trial: undefined, cheaper: undefined, redoes: { id: first.id, endedAt: first.endedAt } }
  const text = weekReport([first, fix], emptyLearned(), NOW + 3600_000)
  expect(text).toContain('$1.00')
  expect(text).toContain('all for fixing earlier cheaper work, so it comes off what that saved')
  expect(text).not.toContain('<$0.01')
})

// --- Through the Claude Code plugin ----------------------------------------------------------------

/** One coding task in stretch mode (a cheaper start without a draw), then the end of the session; what it left in the store. */
async function played($: any, on: any, efforts: string[], checks: boolean[]) {
  on('session.start', (_: any, e: any) => ({ cwd: e.cwd }))
  on('prompt.submit', (_: any, e: any) => ({ text: e.text }))
  on('turn.step', async function* (_: any, e: any) {
    return { turnId: e.turnId, index: e.index, answer: '', toolUses: [], stopReason: 'end_turn', usage: { input_tokens: 2000, output_tokens: 800, cache_read_input_tokens: 9000, cache_creation_input_tokens: 0, model: e.model } }
  })
  let check = 0
  on('tool.call', (): any => (checks[check++] ? { ref: 1, result: {}, text: '12 pass', isError: false } : { ref: 1, result: {}, text: 'FAIL src/theme.test.ts expected dark, received light', isError: true }))
  on('session.end', () => ({ sessionId: 's1' }))
  let saved: any
  on('store.get', (_: any, e: any) => ({ value: e.key === 'persisted' ? saved : undefined, ...(e.isVersioned ? { version: 0 } : {}) }))
  on('store.set', (_: any, e: any) => {
    if (e.key === 'persisted') saved = JSON.parse(JSON.stringify(e.value))
    return { value: e.ifVersion === undefined ? undefined : { isSet: true, version: 0 } }
  })
  await $.session.start({ cwd: '/repo', surface: null, isInteractive: false })
  await $.prompt.submit({ text: CODING } as any)
  for (const [i, effort] of efforts.entries()) {
    for await (const _ of $.turn.step({ turnId: `t${i}`, index: 0, model: 'claude-opus-5-5', effort, messageCount: i + 1 } as any)) {
      // drain
    }
  }
  for (const [i] of checks.entries()) await $.tool.call({ tool: 'Bash', command: 'npm test', tool_use_id: `b${i}` } as any)
  await $.session.end({ reason: 'prompt_input_exit' } as any)
  const starts = Object.values(saved?.learned?.starts ?? {}) as any[]
  return { receipt: saved.receipts.at(-1), low: starts[0]?.byShift['-1'] ?? null }
}
const times = (n: number, effort: string) => Array.from({ length: n }, () => effort)

test('through the plugin: a cheaper start that ran to the end counts as enough', { options: { mode: 'on', stretch: 'on' } }, async ($, on) => {
  const r = await played($, on, times(9, 'medium'), [true])
  expect(r.receipt).toMatchObject({ cheaper: true, outcome: 'good' })
  expect(r.low).toMatchObject({ good: 1, bad: 0 })
})

test('through the plugin: one the person gave more effort on the way teaches nothing', { options: { mode: 'on', stretch: 'on' } }, async ($, on) => {
  const r = await played($, on, [...times(3, 'medium'), ...times(6, 'high')], [true])
  expect(r.receipt).toMatchObject({ cheaper: true, outcome: 'good' })
  expect(r.low).toBeNull()
})

test('through the plugin: a short one that a failed check had to raise counts as not enough', { options: { mode: 'on', stretch: 'on' } }, async ($, on) => {
  const r = await played($, on, times(3, 'medium'), [false, false, false, true])
  expect(r.receipt.escalations).toBeGreaterThan(0)
  expect(r.receipt).toMatchObject({ cheaper: true, short: true, outcome: 'good' })
  expect(r.low).toMatchObject({ good: 0, bad: 1 })
})

test('trials: a cheaper start that costs no less is given up, and not tried again at once', () => {
  let l = learned({ '0': ev(12), '-1': ev(8, 0, 1.3) }, -1)
  l = recordOutcome(l, 'demo', 'coding', -1, 'good', 1.3, false, NOW, 1, 0, 'medium')
  const st = l.starts[startKey('demo', 'coding')]!
  expect(st.shift).toBe(0)
  expect(st.why).toContain('cost no less')
  expect(trialDue(l, 'demo', 'coding')).toBe(false)
  // Once that evidence has faded it may be tried again.
  for (let i = 0; i < 80; i++) l = recordOutcome(l, 'demo', 'coding', 0, 'good', 1, false, NOW, 1, 0, 'medium')
  expect(trialDue(l, 'demo', 'coding')).toBe(true)
})

test('trials: after the start moved down, one task in ten still starts as usual', () => {
  const low = learned({ '0': ev(12), '-1': ev(9, 0, 0.7) }, -1)
  const at = (r: number, over: Partial<Env> = {}) => onPrompt(on(), CODING, env({ learned: low, rand: () => r, ...over })).state.task!
  expect(at(0.5).learnedShift).toBe(-1)
  const back = at(1 - HOLD_BACK / 2)
  expect(back.learnedShift).toBe(0)
  expect(back.trial).toBeUndefined()
  // Nor is it then drawn as a trial.
  let n = 0
  expect(at(0, { rand: () => (n++ ? 0 : 1) }).trial).toBeUndefined()
  expect(at(1, { trials: 'off' }).learnedShift).toBe(0)
  expect(heldBack(0, () => 1)).toBe(false)
  expect(heldBack(-1, undefined)).toBe(false)
})

// Made-up work whose right answer is known: what the learner settles on, over many tasks.
test('trials: the learner finds a real saving and drops one that is none', () => {
  let seed = 7
  const rnd = () => (seed = (seed * 48271) % 2147483647) / 2147483647
  const normal = () => Math.sqrt(-2 * Math.log(rnd())) * Math.cos(2 * Math.PI * rnd())
  /** The share of people whose start is lower at the end, when lower costs `ratio` and goes wrong `bad` of the time. */
  const settled = (ratio: number, bad: number) => {
    let lower = 0
    for (let person = 0; person < 60; person++) {
      let l = emptyLearned()
      for (let i = 0; i < 250; i++) {
        const st = l.starts[startKey('demo', 'coding')]
        const usual = st?.shift ?? 0
        const down = usual < 0 ? !heldBack(usual, rnd) : trialDue(l, 'demo', 'coding') && rnd() < TRIAL_RATE
        const cost = Math.exp(0.6 * normal()) * (down ? ratio : 1)
        l = recordOutcome(l, 'demo', 'coding', down ? -1 : Math.max(0, usual), rnd() < (down ? bad : 0.01) ? 'bad' : 'good', cost, false, NOW, 1, 0, 'medium')
      }
      if (l.starts[startKey('demo', 'coding')]!.shift < 0) lower++
    }
    return lower / 60
  }
  expect(settled(0.6, 0.01)).toBeGreaterThan(0.6)
  expect(settled(1.3, 0.01)).toBeLessThan(0.25)
  expect(settled(0.6, 0.35)).toBeLessThan(0.15)
})

test('trials: costs are compared size by size, and only among tasks a trial could have been', () => {
  const usual = (size: string | null, usd: number, n = 40, from = emptyLearned()) => Array.from({ length: n }).reduce<Learned>((l) => recordOutcome(l, 'demo', 'coding', 0, 'good', usd, false, NOW, 1, 0, size), from)
  const tried = (l: Learned, size: string, usd: number, n = 12) => Array.from({ length: n }).reduce<Learned>((x) => recordOutcome(x, 'demo', 'coding', -1, 'good', usd, false, NOW, 1, 0, size), l)
  const shift = (l: Learned) => l.starts[startKey('demo', 'coding')]!.shift
  // Small trials against medium tasks are cheap for their size alone.
  expect(shift(tried(usual('medium', 2), 'small', 0.5))).toBe(0)
  // Dear tasks no trial could have been do not raise the price of the usual start.
  expect(shift(tried(usual(null, 9, 20, usual('small', 1)), 'small', 1))).toBe(0)
  expect(shift(tried(usual('small', 1, 20, usual('medium', 2)), 'small', 0.6))).toBe(-1)
  const t = onPrompt(on(), CODING, env({ rand: () => 1 })).state.task!
  expect(comparedAs(t)).toBe(t.size.size === 'large' ? null : t.size.size)
  expect(comparedAs({ ...t, pathRisk: 'high' as never })).toBe(null)
  expect(comparedAs({ ...t, size: { ...t.size, size: 'large' } })).toBe(null)
  for (const over of [{ risky: true }, { thinkMax: true }, { bump: 1 }, { confidence: 0.1 }]) expect(comparedAs({ ...t, read: { ...t.read, ...over } })).toBe(null)
  expect(validLearned(usual('small', 1))).toBe(true)
  expect(mergePeers(emptyLearned(), [usual('small', 1)]).starts[startKey('demo', 'coding')]!.byShift['0']!.costs!.small![0]).toBeGreaterThan(5)
})
