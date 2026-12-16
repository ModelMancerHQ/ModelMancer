// Damaged or missing things are said and survived: stored receipts of the wrong shape, files that
// hold no JSON, a tool that hangs up, a proxy that cannot start, OpenCode without usable models.

import { expect, test } from 'claude-code/testing'
import { createAdapter } from '../adapters/opencode/adapter'
import { readShared } from '../adapters/share'
import { accuracyText, receiptText, weekReport } from '../core/report'
import { type Receipt, soundReceipt } from '../core/session'
import { emptyLearned } from '../core/learn'
import { createProxy, DEFAULT_PROXY } from '../proxy/handler'

const NOW = Date.parse('2026-12-15T12:00:00Z')
const USAGE = { input: 1, output: 2, cacheRead: 3, cacheWrite: 4, usd: 0.5, requests: 6 }

test('a damaged receipt is repaired: every report can show it, and a sound one is left as it is', () => {
  const good = { id: 1, category: 'coding', reasons: ['x'], chosen: 'opus high', rival: null, usage: USAGE, escalations: 0, outcome: 'good', quotaUsed: null, startedAt: NOW - 9, endedAt: NOW, repo: 'app', baselineUsd: 1, baseline: 'opus high', size: 'small', files: 1, planSteps: null, predictedUsd: [1, 2], short: false, helperUsd: 0, predictedRequests: null, predictedPercent: null }
  expect(soundReceipt(good)).toBe(good as any)
  for (const bad of [null, 5, 'x', [], {}, { usage: null }, { usage: 3 }]) expect(soundReceipt(bad)).toBeNull()
  const keys = Object.keys(good)
  for (const k of keys) {
    if (k === 'usage') continue
    for (const v of [undefined, null, 'x', 5, {}, [null], NaN]) {
      const r = soundReceipt({ ...good, [k]: v, percentUsed: v, redoes: v, pickUsd: v })!
      expect([k, String(v), typeof receiptText(r)]).toEqual([k, String(v), 'string'])
      weekReport([r], emptyLearned(), NOW)
      accuracyText([r] as Receipt[])
    }
  }
  expect(receiptText(soundReceipt({ usage: {} })!)).toContain('0 requests')
})

test('a damaged sharing file keeps its install id and asks again', () => {
  const id = '11111111-2222-4333-8444-555555555555'
  const io = (text: string | null) => ({ read: () => text, write: () => {}, newId: () => 'new' })
  expect(readShared(io(`{"install":"${id}","cli":{"consent":"yes"`))).toMatchObject({ install: id, cli: { consent: 'unasked' } })
  expect(readShared(io('garbage')).install).toBe(readShared(io(null)).install)
})

test('the proxy: a tool that hung up is no network failure; a real one names its cause', async () => {
  const logs: string[] = []
  const p = createProxy({ ...DEFAULT_PROXY, mode: 'on' }, { name: 'app', files: null, teamRules: null }, { log: (l) => logs.push(l), now: () => NOW })
  const body = new TextEncoder().encode(JSON.stringify({ model: 'gpt-6.2-sol', input: 'fix the login bug' }))
  const ask = async (gone: boolean) => {
    const got: string[] = []
    let failed = false
    await p.handle({ method: 'POST', path: '/v1/responses', headers: { host: '127.0.0.1:4141' }, body }, async () => Promise.reject(Object.assign(new TypeError('fetch failed'), { cause: { code: 'ENOTFOUND' } })), { head: (s) => void got.push(String(s)), write: (c) => void got.push(new TextDecoder().decode(c)), end: () => {}, fail: () => void (failed = true), started: false, gone })
    return { got, failed }
  }
  expect(await ask(true)).toEqual({ got: [], failed: true })
  expect(logs.at(-1)).toContain('499')
  const r = await ask(false)
  expect(r.got[0]).toBe('502')
  expect(r.got[1]).toContain('could not reach https://api.openai.com (ENOTFOUND)')
})

test('OpenCode: says once why a pick is not applied, and leaves a model it does not know alone', async () => {
  const run = async (catalog: any[] | null, model: string) => {
    const hooks: Record<string, (e: any) => any> = {}
    const logs: string[] = []
    const ctx: any = { options: {}, session: { hook: async (n: string, f: any) => ((hooks[n] = f), { dispose: async () => {} }), get: async ({ sessionID }: any) => ({ id: sessionID }) }, model: { list: async () => (catalog ? { data: catalog } : Promise.reject(new Error('x'))) }, tool: { hook: async (n: string, f: any) => ((hooks[`tool.${n}`] = f), { dispose: async () => {} }) }, event: { subscribe: () => ({ async *[Symbol.asyncIterator]() {} }) } }
    const a = createAdapter(ctx, { repo: { name: 'app', files: null, teamRules: null }, readOutcomes: () => null, writeRecord: () => {}, writeReceipt: () => {}, log: (l: string) => void logs.push(l), now: () => NOW, env: { MODELMANCER_MODE: 'on' } } as any)
    await a.setup()
    const out = []
    for (const text of ['find the root cause of the race condition in the job queue', 'design the architecture for a payment system']) {
      await hooks.prompt?.({ sessionID: 's', prompt: { text } })
      const ev = { kind: 'primary', sessionID: 's', agent: 'build', model: { providerID: 'openai', id: model } }
      for (const [n, f] of Object.entries(hooks)) if (/model|resolve/i.test(n)) await f(ev)
      out.push(ev.model.id)
    }
    return { out, said: logs.filter((l) => /your own model runs|not changing|effort setting|could not be read/.test(l)) }
  }
  expect(await run([{ id: 'llama-9', providerID: 'openai', enabled: true, variants: [] }], 'gpt-6.2-sol')).toEqual({ out: ['gpt-6.2-sol', 'gpt-6.2-sol'], said: ['ModelMancer: none of the models it picks from is switched on for openai in OpenCode, so your own model runs.'] })
  expect((await run(null, 'gpt-6.2-sol')).said[0]).toContain('could not be read')
  expect(await run([{ id: 'gpt-6.2-sol', providerID: 'openai', enabled: true, variants: [] }], 'gpt-5-codex')).toEqual({ out: ['gpt-5-codex', 'gpt-5-codex'], said: ["ModelMancer: not changing gpt-5-codex: ModelMancer doesn't know this model."] })
  expect((await run([{ id: 'gpt-6.2-sol', providerID: 'openai', enabled: true, variants: [] }], 'gpt-6.2-sol')).said).toEqual(['ModelMancer: OpenCode offers no effort setting for GPT-6.2 Sol, so only the model is set.'])
})
