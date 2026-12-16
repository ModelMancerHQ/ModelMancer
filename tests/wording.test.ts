// What people read: one name per cost, weeks and times in their own time zone, nothing silently
// ignored, and lines short enough for where they stand.

import { expect, test } from 'claude-code/testing'
import { parseProxyArgs } from '../proxy/handler'
import { configNote } from '../adapters/opencode/adapter'
import { commandHelp, parseArgs, USAGE } from '../cli/route'
import { unknownOverride } from '../core/classify'
import { emptyLearned } from '../core/learn'
import { emptyCalibration } from '../core/planner'
import { parseTeamRules } from '../core/paths'
import { parsePlan, PLAN_NAMES, PLANS } from '../core/plan'
import { fitText, forecastText, logText, statusText, weekReport, weekStart } from '../core/report'
import { applied, costSuffix, emptyFitHistory, fitCheck, initialState, onPrompt, soundReceipt } from '../core/session'
import { aboutUsd, kindName, pctText, settingsNote, splitFlags, weekdayTime } from '../core/words'

const NOW = Date.parse('2026-12-15T12:00:00Z')
const env: any = { now: NOW, repo: 'demo', limits: { available: ['haiku', 'sonnet', 'opus'], fable: 'off' }, cal: emptyCalibration(), learned: emptyLearned(), team: {}, teamPaths: [] }

test('amounts and shares: never "≈ <$0.01" or "0.00%"', () => {
  expect([aboutUsd(0), aboutUsd(0.004), aboutUsd(0.42)]).toEqual(['under $0.01', 'under $0.01', '≈ $0.42'])
  expect([pctText(0), pctText(0.001), pctText(0.42), pctText(3.44), pctText(12.4)]).toEqual(['0%', 'under 0.01%', '0.42%', '3.4%', '12%'])
})

test('kinds of work read as words, stored names stay', () => {
  expect([kindName('small-edit'), kindName('long-context'), kindName('coding'), kindName('toString')]).toEqual(['small edit', 'long material', 'coding', 'toString'])
  const r = soundReceipt({ id: 1, category: 'small-edit', reasons: ['x'], endedAt: NOW, usage: { input: 1, output: 1, cacheRead: 1, cacheWrite: 1, usd: 2, requests: 5 }, baselineUsd: 1, chosen: 'opus high', baseline: 'opus low', outcome: 'good' })!
  expect(weekReport([r], emptyLearned(), NOW)).toContain('small edit 1')
})

test('a week starts on Monday at midnight where the person is, also across a clock change', () => {
  for (const iso of ['2026-12-15T12:00:00Z', '2026-03-29T01:30:00Z', '2026-10-25T00:30:00Z', '2026-12-14T00:10:00Z', '2026-12-13T23:50:00Z']) {
    const t = Date.parse(iso)
    for (const back of [0, 1, 2]) {
      const d = new Date(weekStart(t, back))
      expect([d.getDay(), d.getHours(), d.getMinutes()]).toEqual([1, 0, 0])
    }
    expect(weekStart(t)).toBeLessThanOrEqual(t)
    expect(weekStart(weekStart(t) - 1)).toBe(weekStart(t, 1))
  }
})

test('times are on the 24-hour clock; a limit that is used up says so', () => {
  expect(weekdayTime(NOW)).toMatch(/ \d\d:\d\d$/)
  const full = forecastText({ window: 'weekly', used: 100, perHour: 2, runsOutAt: null, resetsAt: NOW + 3600_000 } as any, NOW, 0.9)
  expect(full).toContain('weekly limit used up; it resets')
  expect(full).not.toContain('lasts')
})

test('status gives the task one cost, by name, and says why a message runs lower', () => {
  let s = onPrompt({ ...initialState('on'), baseTier: 'opus', baseEffort: 'medium' } as any, 'debug why the login test fails with a 500 in src/auth/session.ts', env).state
  s = { ...s, task: { ...s.task!, fitAtStart: { verdict: 'fits', usd: [0.4, 1.2] } } } as any
  const text = statusText(s, 'x')
  expect(text).toContain('expected cost of the whole task: ≈ $0.40, seldom over $1.20, at API prices')
  expect(text.match(/\$/g)!.length).toBe(2)
  expect(statusText({ ...s, messageEffort: 'low' } as any, 'x')).toContain('this message only: less effort')
  expect(fitText({ verdict: 'unknown', basis: 'b', usd: [0.4, 1.2], similar: 0, resetsAt: {}, need: null, weeklyLeft: null, fiveHourLeft: null } as any, NOW, true)).toContain('the whole task should cost ≈ $0.40, seldom over $1.20')
})

test('the status line stays short whatever the reasons', () => {
  const s = onPrompt({ ...initialState('on'), baseTier: 'opus', baseEffort: 'medium' } as any, 'debug why the login test fails in src/auth/session.ts', env).state
  const long = { ...s, task: { ...s.task!, read: { ...s.task!.read, reasons: ['a very long reason that goes on and on about the same thing for ever', 'another'] } } } as any
  expect(applied(long, env)!.line.length).toBeLessThanOrEqual(90)
})

test('an m: word it does not have is named, and the message goes on unchanged', () => {
  expect(unknownOverride('m:opsu fix the login')).toContain('Did you mean m:opus?')
  for (const ok of ['m:opus x', 'fix m:foo', 'M:HIGH', 'm: cost', 'm::x', 'm:ss is the format', 'm:mm', 'M:Drive is not mounted', 'm:data is empty', 'm:gpt fix', 'm:map the list', 'm:log in fails', 'm:mac app']) expect(unknownOverride(ok)).toBeNull()
  const r = onPrompt(initialState('on'), 'm:opsu fix the failing login test', env)
  expect(r.notes.join()).toContain('"m:opsu" is not something it knows')
  expect(r.text).toBe('m:opsu fix the failing login test')
  expect(r.kind).toBe('new-task')
  for (const typo of ['m:opus4.5 fix', 'm:hig fix', 'm:lwo fix']) expect(unknownOverride(typo)).toContain('Did you mean')
  expect(unknownOverride('m:opsu, fix it')).toContain('Nothing was changed.')
  // Others before it were taken: not "nothing".
  const both = onPrompt(initialState('on'), 'm:opus m:hihg fix the failing login test', env)
  expect(both.notes.join()).toContain('Did you mean m:high? What came before it was taken.')
  expect(both.notes.join()).not.toContain('Nothing was changed')
  expect(both.state.pinTier).toBe('opus')
})

test('a plan is taken as ModelMancer writes it', () => {
  for (const p of PLANS) expect(parsePlan(PLAN_NAMES[p])).toBe(p)
})

test('--option=value is --option value, before a -- only', () => {
  expect(splitFlags(['--a=1', '--b=2', '--', '--a=3'], ['--a'])).toEqual(['--a', '1', '--b=2', '--', '--a=3'])
  expect(parseArgs(['route', '--floor=opus', '--effort=high', 'fix it'])).toMatchObject({ command: 'route', options: { floor: 'opus', effort: 'high' }, task: 'fix it' })
  expect(parseArgs(['week', '--tool=proxy'])).toEqual({ command: 'week', tool: 'proxy' })
  expect(parseProxyArgs(['--port=5000', '--openai-upstream=https://x.test/v1?a=b'])).toEqual({ error: expect.any(String) } as any)
  expect((parseProxyArgs(['--port=5000']) as any).options.port).toBe(5000)
})

test('help: every line fits, route shows only route, every way to run Claude is listed', () => {
  const route = commandHelp('route')
  expect(route).not.toContain('modelmancer mode')
  expect(route).toContain('aws-platform')
  expect(USAGE.slice(USAGE.indexOf('Options for route')).split('\n').filter((l) => l.length > 120)).toEqual([])
})

test('settings and team rules that hold nonsense are said, with what applies instead', () => {
  expect(settingsNote([{ name: 'mode', value: 'auto', takes: ['on', 'off'], used: 'observe' }])).toBe('ModelMancer: the setting mode cannot be "auto" (it takes on, off), so observe applies.')
  expect(settingsNote([{ name: 'mode', value: undefined, takes: ['on'], used: 'x' }, { name: 'm', value: 'on', takes: ['on'], used: 'x' }])).toBeNull()
  expect(configNote({ mode: 'yes' }, {})).toContain('mode cannot be "yes"')
  expect(configNote({ mode: 'on' }, {})).toBeNull()
  expect(parseTeamRules('{"neverAuto":["fabel","haiku"]}')).toMatchObject({ rules: { neverAuto: ['haiku'] }, warnings: [expect.stringContaining('"fabel" was ignored')] })
  expect(parseTeamRules('{"neverAuto":"fable"}').warnings).toHaveLength(1)
  expect(parseTeamRules('{"commitReview":"never"}').warnings).toHaveLength(1)
})

test('the log speaks in words', () => {
  const text = logText([{ at: NOW, repo: 'r', event: 'step', detail: 'opus medium → opus high · debugging' }, { at: NOW, repo: 'r', event: 'task', detail: 'small-edit · opus high · good · $0.10', n: 2 }])
  expect(text).toContain('request: Opus medium → Opus high · debugging')
  expect(text).toContain('task: small edit · Opus high · went well · $0.10 (×2)')
})

test('the next best pick is compared in plain words, and a log line keeps file names', () => {
  const s = onPrompt({ ...initialState('on'), baseTier: 'opus', baseEffort: 'medium' } as any, 'debug why the login test fails with a 500 in src/auth/session.ts', env).state
  const at = (cost: number) => statusText({ ...s, task: { ...s.task!, choice: { ...s.task!.choice!, cost: 1 }, rival: { ...s.task!.choice!, cost } } } as any, 'x')
  expect(at(1.25)).toContain(', costs 25% more')
  expect(at(0.8)).toContain(', costs 20% less')
  expect(at(1)).toContain(', costs about the same')
  const log = (detail: string) => logText([{ at: NOW, repo: 'r', event: 'step', detail }])
  expect(log('touches src/small-edit/index.ts and long-context.md')).toContain('src/small-edit/index.ts and long-context.md')
  expect(log('small-edit · opus high')).toContain('small edit · Opus high')
})

test('the status line, /mancer status and the fit check give one cost', () => {
  const s = onPrompt({ ...initialState('on'), baseTier: 'opus', baseEffort: 'medium' } as any, 'debug why the login test fails with a 500 in src/auth/session.ts', env).state
  const now = { ...s, task: { ...s.task!, fitAtStart: { verdict: 'fits', usd: [0.1, 0.2] }, usage: { ...s.task!.usage, requests: 6, usd: 3 } } } as any
  const f = fitCheck(now, emptyFitHistory(), env)
  const usd = `$${f.usd![0].toFixed(2)}`
  expect(f.usd![0]).toBeGreaterThan(3)
  expect(costSuffix(f.usd)).toContain(usd)
  expect(statusText(now, 'x', [], f.usd)).toContain(usd)
  expect(fitText(f, NOW, true)).toContain(usd)
})
