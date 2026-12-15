// How long the prompt cache lives: an hour in the main conversation on a subscription, five minutes on
// an API key, usage credits or a cloud provider, and whatever a response or Claude Code itself says.
// While it holds, switching models writes the whole conversation again, so a switch is only taken when
// it pays for that. And the status line's note on when it runs out. Invented conversations only.

import { expect, test } from 'claude-code/testing'
import { type Conversation, newConversation, onUsage } from '../adapters/engine'
import { PRICES } from '../core/models'
import { CACHE_WRITE_1H_FACTOR, costOf, DEFAULT_LIMITS, type Situation } from '../core/planner'
import { applied, CACHE_1H_MS, CACHE_5M_MS, cacheCold, cacheEnds, cacheNote, cacheTtl, defaultEnv, type Env, initialState, onClear, onCompact, onMainResponse, onPrompt, type State, withCacheInfo, writtenTtl } from '../core/session'
import { clockTime } from '../core/words'
import { tokensOf } from '../proxy/rewrite'
import { DEFAULT_OPTIONS, route } from '../cli/route'

const NOW = Date.UTC(2026, 11, 10, 12)
const MIN = 60_000
const SUB = { ...DEFAULT_LIMITS, billing: 'subscription' as const, limitReached: false }
const API = { ...DEFAULT_LIMITS, billing: 'pay-per-use' as const }
const env = (over: Partial<Env> = {}): Env => ({ ...defaultEnv(NOW), repo: 'demo', limits: SUB, ...over })
const chat = (over: Partial<State> = {}): State => ({ ...initialState('on'), baseTier: 'haiku', baseEffort: null, currentTier: 'opus', contextTokens: 300_000, lastMainRequestAt: NOW - 15 * MIN, ...over })
const usage = (hour: number, write = 1000) => ({ input_tokens: 10, output_tokens: 10, cache_read_input_tokens: 200_000, cache_creation_input_tokens: write, ephemeral_5m_input_tokens: write - hour, ephemeral_1h_input_tokens: hour, model: 'claude-opus-5-5' })

test('the cache lives an hour on a subscription, five minutes otherwise', () => {
  const s = chat()
  expect(cacheTtl(s, SUB)).toBe(CACHE_1H_MS)
  expect(cacheTtl(s, { ...SUB, limitReached: true })).toBe(CACHE_5M_MS)
  expect(cacheTtl(s, API)).toBe(CACHE_5M_MS)
  expect(cacheTtl(s)).toBe(CACHE_5M_MS)
  expect(cacheCold(s, NOW, SUB)).toBe(false)
  expect(cacheCold(s, NOW, API)).toBe(true)
  expect(cacheCold(s, NOW + 44 * MIN, SUB)).toBe(false)
  expect(cacheCold(s, NOW + 46 * MIN, SUB)).toBe(true)
  expect(cacheCold(onCompact(s), NOW, SUB)).toBe(true)
  expect(cacheEnds(initialState('on'), SUB)).toBeNull()
})

test('what a response wrote decides, whatever the way of paying suggests', () => {
  expect(writtenTtl(usage(1000))).toBe(CACHE_1H_MS)
  expect(writtenTtl(usage(0))).toBe(CACHE_5M_MS)
  // Nothing written, or not said for how long: nothing learned.
  expect(writtenTtl(usage(0, 0))).toBeNull()
  expect(writtenTtl({ cache_creation_input_tokens: 500 })).toBeNull()
  const five = onMainResponse(chat(), 'opus', usage(0), env(), 'opus')
  expect(cacheTtl(five, SUB)).toBe(CACHE_5M_MS)
  const hour = onMainResponse(chat(), 'opus', usage(1000), env({ limits: API }), 'opus')
  expect(cacheTtl(hour, API)).toBe(CACHE_1H_MS)
  // A response that wrote nothing keeps what is known; /clear starts over.
  expect(cacheTtl(onMainResponse(hour, 'opus', usage(0, 0), env(), 'opus'), API)).toBe(CACHE_1H_MS)
  expect(onClear(hour, env()).state.cacheTtlMs ?? null).toBeNull()
})

test("Claude Code's own figure wins until the next request", () => {
  const s = withCacheInfo(chat(), { ttl: '5m', expiresAt: NOW + 3 * MIN })
  expect(cacheEnds(s, SUB)).toBe(NOW + 3 * MIN)
  expect(cacheTtl(s, SUB)).toBe(CACHE_5M_MS)
  const next = onMainResponse(s, 'opus', undefined as any, env(), 'opus')
  expect(cacheEnds(next, SUB)).toBe(NOW + CACHE_5M_MS)
  for (const odd of [null, undefined, {}, { ttl: 'soon', expiresAt: 'x' }, { expiresAt: NaN }] as any[]) expect(cacheEnds(withCacheInfo(chat(), odd), SUB)).toBe(NOW - 15 * MIN + CACHE_1H_MS)
})

test('a switch after a quarter of an hour is priced: at the one-hour write price, and not taken for small work', () => {
  const sit: Situation = { category: 'coding', current: 'opus', contextTokens: 300_000, floor: 'haiku', limits: SUB }
  const five = costOf('sonnet', 'medium', sit)
  const hour = costOf('sonnet', 'medium', { ...sit, cacheHour: true })
  expect(five.switchCost).toBeGreaterThan(0)
  expect(Math.abs(hour.switchCost / five.switchCost - (PRICES.sonnet.input * CACHE_WRITE_1H_FACTOR) / PRICES.sonnet.cacheWrite5m)).toBeLessThan(1e-9)
  expect(costOf('opus', 'medium', { ...sit, cacheHour: true }).switchCost).toBe(0)
  // The same task, 15 minutes later: with the cache still warm the conversation stays where it is.
  let kept = 0
  for (const text of ['Rename the export button', 'Write a short release note for the new filter', 'Add a dark mode toggle to the settings page', 'Summarize what changed in the config folder']) {
    const warm = applied(onPrompt(chat(), text, env()).state, env())!
    const cold = applied(onPrompt(chat(), text, env({ limits: API })).state, env({ limits: API }))!
    if (warm.tier === 'opus' && cold.tier !== 'opus') kept++
  }
  expect(kept).toBeGreaterThan(0)
})

test('the status line says until when, in long conversations only, and then that it ran out', () => {
  const s = chat({ lastMainRequestAt: NOW })
  expect(cacheNote(s, NOW + MIN, SUB)).toBe(`cache until ${clockTime(NOW + CACHE_1H_MS)}`)
  expect(cacheNote(s, NOW + 61 * MIN, SUB)).toBe('cache expired, next message re-reads 300k tokens')
  expect(cacheNote({ ...s, contextTokens: 99_000 }, NOW, SUB)).toBeNull()
  expect(cacheNote({ ...s, mode: 'off' }, NOW, SUB)).toBeNull()
  expect(cacheNote(onCompact(s), NOW, SUB)).toBeNull()
  expect(cacheNote({ ...s, lastMainRequestAt: 0 }, NOW, SUB)).toBeNull()
})

test('other tools: a Claude conversation keeps its size, model, time and cache life; a helper changes none of them', () => {
  let c: Conversation = newConversation('anthropic')
  const t = { input: 10, output: 10, cacheRead: 300_000, cacheWrite: 1000, cacheWrite1h: 1000 }
  c = onUsage(c, 'claude-opus-5-5', t, true, 1, NOW)
  expect(c).toMatchObject({ lastRequestAt: NOW, served: 'claude-opus-5-5', cacheTtlMs: CACHE_1H_MS, contextTokens: 301_010 })
  const h = onUsage(c, 'claude-haiku-5-5', { ...t, cacheWrite1h: 0, cacheRead: 10 }, false, 1, NOW + MIN)
  expect(h).toMatchObject({ lastRequestAt: NOW, served: 'claude-opus-5-5', cacheTtlMs: CACHE_1H_MS })
})

test('through the proxy: a response that keeps nothing for an hour says so, and the cache then lives five minutes', () => {
  const write = (hour: number) => tokensOf({ input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 200_000, cache_creation_input_tokens: 100, cache_creation: { ephemeral_5m_input_tokens: 100 - hour, ephemeral_1h_input_tokens: hour } })!
  let c = onUsage(newConversation('anthropic'), 'claude-opus-5-5', write(100), true, 1, NOW)
  expect(c.cacheTtlMs).toBe(CACHE_1H_MS)
  c = onUsage(c, 'claude-opus-5-5', write(0), true, 1, NOW + MIN)
  expect(c.cacheTtlMs).toBe(CACHE_5M_MS)
  // Not said at all: what is known stays.
  expect(tokensOf({ input_tokens: 10, output_tokens: 5, cache_creation_input_tokens: 100 })!.cacheWrite1h).toBeUndefined()
})

test('other tools: the running conversation counts for Claude picks, as in Claude Code', () => {
  const repo = { name: 'demo', files: [], teamRules: null } as any
  const o = { ...DEFAULT_OPTIONS, vendor: 'claude', floor: 'haiku' } as any
  const warm = { contextTokens: 300_000, currentTier: 'opus' as const, lastMainRequestAt: NOW - 15 * MIN, cacheTtlMs: CACHE_1H_MS }
  const at = (text: string, chat: any) => route(text, o, repo, null, NOW, null, { chat }).tier
  const texts = ['Rename the export button', 'Write a short release note for the new filter', 'Summarize what changed in the config folder', 'Add a dark mode toggle to the settings page']
  expect(texts.filter((t) => at(t, warm) === 'opus' && at(t, { ...warm, cacheTtlMs: CACHE_5M_MS }) !== 'opus').length).toBeGreaterThan(0)
})

test('through the plugin: after a turn in a long conversation the status line says until when, and the next message takes it away', { options: { mode: 'on' } }, async ($, on) => {
  const lines: string[] = []
  const expiresAt = Date.now() + 42 * MIN
  on('session.start', (_: any, e: any) => ({ cwd: e.cwd }))
  on('prompt.submit', (_: any, e: any) => ({ text: e.text }))
  on('turn.step', async function* (_: any, e: any) {
    return { turnId: e.turnId, index: e.index, answer: '', toolUses: [], stopReason: 'end_turn', usage: usage(1000) }
  })
  on('turn.complete', (_: any, e: any) => ({ text: e.answer ?? '' }))
  on('session.usage', (): any => ({ value: { startedAt: 0, context: {}, rateLimits: [], cost: { usd: 1 }, promptCache: { isWarm: true, expiresAt, ttl: '1h' } } }))
  on('store.get', (_: any, e: any) => (e.isVersioned ? { value: undefined, version: 0 } : { value: undefined }))
  on('store.set', (): any => ({ value: { isSet: true, version: 0 } }))
  // The timer for the moment it runs out must not fire while the test runs.
  on('clock.after' as any, (): any => new Promise(() => {}))
  on('ui.toast', () => ({ value: undefined }))
  on('ui.status', (_: any, e: any) => {
    lines.push(String(e.text ?? e.value ?? ''))
    return { value: undefined }
  })
  await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true } as any)
  await $.prompt.submit({ text: 'Add a late fee to the billing module' } as any)
  for await (const _ of $.turn.step({ turnId: 't1', index: 0, model: 'claude-opus-5-5', effort: 'medium', messageCount: 1 } as any)) {
    // drain
  }
  expect(lines.at(-1)).not.toContain('cache until')
  await $.turn.complete({ turnId: 't1', reason: 'answer', answer: 'done', toolUses: [] } as any)
  expect(lines.at(-1)).toContain(`cache until ${clockTime(expiresAt)}`)
  // A slash command is no request: the line and its timer stay.
  await $.prompt.submit({ text: '/mancer status', command: { name: 'mancer', args: 'status' } } as any)
  expect(lines.at(-1)).toContain(`cache until ${clockTime(expiresAt)}`)
  await $.prompt.submit({ text: 'Also cover the empty invoice' } as any)
  expect(lines.at(-1)).not.toContain('cache until')
})

test('through the plugin: after a slash command the line still changes once the cache has run out', { options: { mode: 'on' } }, async ($, on) => {
  const lines: string[] = []
  // Runs out a moment after the turn ended.
  let expiresAt = 0
  let ring = () => {}
  on('session.start', (_: any, e: any) => ({ cwd: e.cwd }))
  on('prompt.submit', (_: any, e: any) => ({ text: e.text }))
  on('turn.step', async function* (_: any, e: any) {
    return { turnId: e.turnId, index: e.index, answer: '', toolUses: [], stopReason: 'end_turn', usage: usage(1000) }
  })
  on('turn.complete', (_: any, e: any) => ({ text: e.answer ?? '' }))
  on('session.usage', (): any => ({ value: { startedAt: 0, context: {}, rateLimits: [], cost: { usd: 1 }, promptCache: { isWarm: true, expiresAt: expiresAt || Date.now() + 3600_000, ttl: '1h' } } }))
  on('store.get', (_: any, e: any) => (e.isVersioned ? { value: undefined, version: 0 } : { value: undefined }))
  on('store.set', (): any => ({ value: { isSet: true, version: 0 } }))
  on('clock.after' as any, (): any => new Promise((r) => (ring = () => r({ value: undefined }))))
  on('ui.toast', () => ({ value: undefined }))
  on('ui.status', (_: any, e: any) => {
    lines.push(String(e.text ?? e.value ?? ''))
    return { value: undefined }
  })
  await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true } as any)
  await $.prompt.submit({ text: 'Add a late fee to the billing module' } as any)
  for await (const _ of $.turn.step({ turnId: 't1', index: 0, model: 'claude-opus-5-5', effort: 'medium', messageCount: 1 } as any)) {
    // drain
  }
  expiresAt = Date.now() + 250
  await $.turn.complete({ turnId: 't1', reason: 'answer', answer: 'done', toolUses: [] } as any)
  expect(lines.at(-1)).toContain('cache until')
  await $.prompt.submit({ text: '/mancer status', command: { name: 'mancer', args: 'status' } } as any)
  await new Promise((r) => (globalThis as any).setTimeout(r, 300))
  ring()
  await new Promise((r) => (globalThis as any).setTimeout(r, 20))
  expect(lines.at(-1)).toContain('cache expired')
})
