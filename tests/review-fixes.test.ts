// Fixes from the review of 0.8.3: each the same in Claude Code and the other tools. Invented requests only.

import { expect, test } from 'claude-code/testing'
import { finishedRecords, finishOpen, newConversation, onUsage, onUserText, type Settings } from '../adapters/engine'
import { parseOverrides } from '../core/classify'
import type { Effort, Tier } from '../core/models'
import type { ProviderId } from '../core/providers'
import { applied, defaultEnv, type Env, type FinishedRef, initialState, onFileChange, onMainResponse, onPrompt, type State, withOwn } from '../core/session'

const NOW = Date.UTC(2026, 11, 16, 12)
const env = (over: Partial<Env> = {}): Env => ({ ...defaultEnv(NOW), repo: 'demo', trials: 'off', ...over })
const own = (tier: Tier, effort: Effort | null): State => ({ ...initialState('on'), baseTier: tier, baseEffort: effort })

test('Claude Code knows a German request to fix something, as the other tools do', () => {
  const earlier: FinishedRef = { id: 7, category: 'coding', shift: 0, size: 'medium', files: ['src/invoices/export.ts'], endedAt: NOW - 20 * 3600_000, risky: false, repo: 'demo' }
  const e = env({ recent: [earlier] })
  const s = onPrompt(initialState('on'), 'behebe den Fehler im Rechnungsexport', e).state
  expect(onFileChange(s, 'src/invoices/export.ts', e).state.rework?.id).toBe(7)
})

test('after /model, the task that ran is compared with the setting it ran under', () => {
  let s = onPrompt(own('sonnet', 'high'), 'add a retry with backoff to the http client', env()).state
  s = onMainResponse(s, 'sonnet', { input_tokens: 1000, output_tokens: 100 } as any, env(), 'sonnet')
  s = withOwn(s, 'opus', null, env())
  const r = onPrompt(s, 'now write the README section for the new option', env())
  expect(r.finished!.receipt.baseline).toBe('sonnet high')
})

test('m: words on the line below an m:wrong line are read too', () => {
  const p = parseOverrides('m:wrong too weak\nm:opus')
  expect(p.overrides.map((o) => o.kind)).toEqual(['wrong', 'tier'])
  expect(p.rest).toBe('')
  expect(parseOverrides('m:wrong too weak\nm:opus and now the tests').rest).toBe('and now the tests')
})

test('a pinned model keeps the effort the work was planned at: quality first', () => {
  const a = applied(onPrompt(own('sonnet', 'high'), 'm:opus fix the typo in the README heading', env()).state, env())!
  expect(`${a.tier} ${a.effort}`).toBe('opus high')
})

const settings = (provider: ProviderId, over: Partial<Settings> = {}): Settings => ({ tool: 'opencode', provider, mode: 'on', floor: 'haiku', effort: null, fable: 'credits', repo: { name: 'app', files: null, teamRules: null }, rand: () => 0.5, outcomes: null, only: null, ...over })

test('the other tools say, as Claude Code does, when there is nothing to rate or correct', () => {
  const st = settings('anthropic')
  const notes = (text: string, s = st) => onUserText(newConversation('anthropic'), text, s, NOW).conversation.notes ?? []
  expect(notes('m:good').join(' ')).toContain('no task yet to rate')
  expect(notes('m:wrong too weak').join(' ')).toContain('no task yet whose pick could be wrong')
  const watching = settings('anthropic', { mode: 'observe' })
  const c = onUserText(newConversation('anthropic'), 'add a dark mode toggle to the settings page', watching, NOW).conversation
  expect((onUserText(c, 'm:wrong too weak', watching, NOW + 1).conversation.notes ?? []).join(' ')).toContain('only watches')
})

test("'too strong' on another provider's model is learned, also after a short task", () => {
  const st = settings('openai')
  let c = onUserText(newConversation('openai'), 'add a dark mode toggle to the settings page', st, NOW).conversation
  c = onUsage(c, null, { input: 1000, output: 100, cacheRead: 0, cacheWrite: 0 })
  c = onUserText(c, 'm:bad too costly', st, NOW + 1).conversation
  const { record } = finishedRecords(finishOpen(c).finished!, st, NOW + 2)
  expect(record?.outcome).toBe('success')
})
