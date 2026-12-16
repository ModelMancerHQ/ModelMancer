import { expect, test } from 'claude-code/testing'
import { pause } from '../adapters/timers'
import { effortIn, familyOf, lastUserText, logLine, modelFromJson, rewriteBody, shapeOf, tokensOf, UsageTap, usageFromJson } from '../proxy/rewrite'
import { costAt } from '../adapters/engine'
import type { Receipt } from '../core/session'
import { PROVIDER_TABLES } from '../core/providers'
import { createProxy, DEFAULT_PROXY, isLoopback, parseProxyArgs, type ProxyOptions, type ProxyRequest, type Sink, type Upstream, upstreamUrl } from '../proxy/handler'

// Invented prompts only. The secret and the prompt marker must never reach a log line or a receipt.
const SECRET = 'sk-test-DO-NOT-LOG-1234567890'
const PROMPT = 'find the root cause of the race condition in the job queue zebra-marker'
const NOW = Date.parse('2026-12-12T12:00:00Z')

test('shapes: the three APIs by path, with any prefix; everything else passes through', () => {
  expect(shapeOf('POST', '/v1/messages')).toBe('anthropic-messages')
  expect(shapeOf('POST', '/v1/chat/completions')).toBe('openai-chat')
  expect(shapeOf('POST', '/v1/responses')).toBe('openai-responses')
  expect(shapeOf('POST', '/backend/v1/responses?x=1')).toBe('openai-responses')
  expect(shapeOf('POST', '/v1/messages/count_tokens')).toBeNull()
  expect(shapeOf('GET', '/v1/models')).toBeNull()
})

test('only models ModelMancer routes are rewritten (Claude, GPT-6, or the sentinel)', () => {
  expect(familyOf('anthropic-messages', 'claude-sonnet-5-5')).toBe('claude')
  expect(familyOf('openai-chat', 'gpt-6.2-sol')).toBe('openai')
  expect(familyOf('openai-responses', 'modelmancer')).toBe('openai')
  expect(familyOf('anthropic-messages', 'modelmancer')).toBe('claude')
  expect(familyOf('openai-chat', 'text-embedding-4')).toBeNull()
  expect(familyOf('openai-chat', 'llama-5-70b')).toBeNull()
})

test('rewriting: model and effort in the field each API uses; other fields kept', () => {
  const a = rewriteBody('anthropic-messages', { model: 'claude-sonnet-5-5', max_tokens: 10, output_config: { format: 'x' } }, 'claude-opus-5-5', 'high')
  expect(a).toMatchObject({ model: 'claude-opus-5-5', max_tokens: 10, output_config: { format: 'x', effort: 'high' } })
  const c = rewriteBody('openai-chat', { model: 'gpt-6.2-sol', stream: true }, 'gpt-6-luna', 'low')
  expect(c).toMatchObject({ model: 'gpt-6-luna', reasoning_effort: 'low', stream: true })
  const r = rewriteBody('openai-responses', { model: 'gpt-6.2-sol', reasoning: { summary: 'auto' } }, 'gpt-6.3-astra', 'xhigh')
  expect(r).toMatchObject({ model: 'gpt-6.3-astra', reasoning: { summary: 'auto', effort: 'xhigh' } })
})

test('the newest words: only a person\'s message counts; tool results continue the turn', () => {
  expect(lastUserText('anthropic-messages', { messages: [{ role: 'user', content: [{ type: 'text', text: 'fix the bug' }] }] })).toBe('fix the bug')
  expect(lastUserText('anthropic-messages', { messages: [{ role: 'user', content: [{ type: 'tool_result', tool_use_id: 't', content: 'ok' }] }] })).toBeNull()
  expect(lastUserText('openai-chat', { messages: [{ role: 'user', content: 'a' }, { role: 'tool', content: 'out' }] })).toBeNull()
  expect(lastUserText('openai-responses', { input: 'add a retry' })).toBe('add a retry')
  expect(lastUserText('openai-responses', { input: [{ type: 'message', role: 'user', content: [{ type: 'input_text', text: 'add a retry' }] }] })).toBe('add a retry')
  expect(lastUserText('openai-responses', { input: [{ type: 'function_call_output', call_id: 'c', output: 'ok' }] })).toBeNull()
})

test('usage: from each API, whole or streamed; priced at the serving model\'s list price', () => {
  expect(tokensOf({ prompt_tokens: 100, completion_tokens: 20, prompt_tokens_details: { cached_tokens: 60 } })).toEqual({ input: 40, output: 20, cacheRead: 60, cacheWrite: 0 })
  expect(tokensOf({ input_tokens: 100, output_tokens: 5, input_tokens_details: { cached_tokens: 90 } })).toEqual({ input: 10, output: 5, cacheRead: 90, cacheWrite: 0 })
  expect(tokensOf({ input_tokens: 7, output_tokens: 3, cache_read_input_tokens: 50, cache_creation_input_tokens: 9 })).toEqual({ input: 7, output: 3, cacheRead: 50, cacheWrite: 9 })
  expect(usageFromJson('{"usage":{"prompt_tokens":3,"completion_tokens":1}}')).toEqual({ input: 3, output: 1, cacheRead: 0, cacheWrite: 0 })
  expect(usageFromJson('not json')).toBeNull()
  const tap = new UsageTap()
  const stream = 'event: message_start\ndata: {"type":"message_start","message":{"usage":{"input_tokens":12,"output_tokens":1}}}\n\ndata: {"type":"content_block_delta"}\n\ndata: {"type":"message_delta","usage":{"output_tokens":40}}\n\n'
  // Split mid-line, as networks do.
  tap.push(stream.slice(0, 37))
  tap.push(stream.slice(37))
  expect(tap.result()).toEqual({ input: 12, output: 40, cacheRead: 0, cacheWrite: 0 })
  // The proxy prices each request as the other tools do (adapters/engine.ts costAt): Sonnet 5.5 and GPT-6.2 Sol at $2 input.
  const t = { input: 1_000_000, output: 0, cacheRead: 0, cacheWrite: 0 }
  expect(costAt('anthropic', 'claude-sonnet-5-5', t)).toBe(2)
  expect(costAt('openai', 'gpt-6.2-sol', t)).toBe(2)
})

test('the log line has labels and numbers only', () => {
  const line = logLine({ shape: 'openai-chat', requested: `gpt-6.2-sol ${SECRET}`, pick: null, observe: false, newTask: false, status: 200, ms: 5, tokens: null })
  expect(line).not.toContain(' sk-')
  expect(line).not.toContain('DO-NOT-LOG 1234')
})

test('arguments: loopback only, upstreams, floor names, observe', () => {
  const wide = parseProxyArgs(['--host', '0.0.0.0'])
  expect('error' in wide && wide.error).toContain('127.0.0.1')
  expect('error' in parseProxyArgs(['--host', '192.168.1.5'])).toBe(true)
  const p = parseProxyArgs(['--port', '0', '--floor', 'sol', '--observe', '--openai-upstream', 'https://gw.example/openai/', '--no-receipts'])
  expect(p).toMatchObject({ options: { port: 0, floor: 'sonnet', mode: 'observe', receipts: null, upstream: { openai: 'https://gw.example/openai' } } })
  expect('error' in parseProxyArgs(['--openai-upstream', 'ftp://x'])).toBe(true)
  expect('error' in parseProxyArgs(['--nope'])).toBe(true)
  expect(parseProxyArgs(['--stretch', 'on'])).toMatchObject({ options: { stretch: 'on' } })
  expect('error' in parseProxyArgs(['--stretch', 'maybe'])).toBe(true)
})

// ---------------------------------------------------------------------------------------------
// The request flow, with a fake upstream and a recording sink (the test kit has no sockets; the
// same flow over real sockets is checked by `node proxy/selftest.mjs`).

const enc = new TextEncoder()
const dec = new TextDecoder()
const REPO = { name: 'app', files: null, teamRules: null }

interface Seen {
  url: string
  headers: Record<string, string>
  body: Record<string, unknown>
}

const SSE = ['data: {"type":"message_start","message":{"usage":{"input_tokens":11,"output_tokens":1}}}\n\n', 'data: {"type":"content_block_delta","delta":{"text":"zebra-marker"}}\n\ndata: {"type":"message_de', 'lta","usage":{"output_tokens":21}}\n\ndata: [DONE]\n\n']

function fakeUpstream(fail = false): { send: Upstream; seen: Seen[] } {
  const seen: Seen[] = []
  const send: Upstream = async (url, init) => {
    if (fail) throw new Error('connect ECONNREFUSED')
    const body = init.body?.length ? JSON.parse(dec.decode(init.body)) : {}
    seen.push({ url, headers: init.headers, body })
    async function* chunks(parts: string[]) {
      for (const p of parts) yield enc.encode(p)
    }
    if (body.stream) return { status: 200, headers: [['content-type', 'text/event-stream'], ['content-length', '999']], body: chunks(SSE) }
    return { status: 200, headers: [['content-type', 'application/json'], ['x-upstream', 'yes'], ['content-encoding', 'gzip']], body: chunks(['{"id":"r1","usage":', '{"prompt_tokens":100,"completion_tokens":20}}']) }
  }
  return { send, seen }
}

function sink(): Sink & { status: number; headers: Record<string, string>; chunks: string[]; ended: boolean } {
  const s = {
    status: 0,
    headers: {} as Record<string, string>,
    chunks: [] as string[],
    ended: false,
    started: false,
    head(status: number, headers: Record<string, string>) {
      s.status = status
      s.headers = headers
      s.started = true
    },
    write(c: Uint8Array) {
      s.chunks.push(dec.decode(c))
    },
    end() {
      s.ended = true
    },
    fail() {
      s.ended = true
    },
  }
  return s
}

const LOCAL = { host: '127.0.0.1:4141', 'content-type': 'application/json' }
const req = (path: string, body: unknown, headers: Record<string, string> = {}): ProxyRequest => ({ method: 'POST', path, headers: { ...LOCAL, ...headers }, body: enc.encode(JSON.stringify(body)) })

function proxyWith(opts: Partial<ProxyOptions> = {}) {
  const logs: string[] = []
  const receipts: Receipt[] = []
  const p = createProxy({ ...DEFAULT_PROXY, mode: 'on', ...opts }, REPO, { log: (l) => logs.push(l), onReceipt: (r) => receipts.push(r), now: () => NOW })
  return { p, logs, receipts }
}

test('per task: a new task gets a new pick, follow-ups and tool turns keep it, overrides pin', async () => {
  const { p, logs, receipts } = proxyWith()
  const up = fakeUpstream()
  // One conversation (the tool's session id), Chat Completions.
  const chat = async (...messages: unknown[]) => {
    const out = sink()
    await p.handle(req('/v1/chat/completions', { model: 'gpt-6.2-sol', messages }, { session_id: 'c1' }), up.send, out)
    const b = up.seen[up.seen.length - 1]!.body
    return { model: b.model, effort: b.reasoning_effort, header: out.headers['x-modelmancer'], newTask: logs[logs.length - 1]!.includes('(new task') }
  }
  const u1 = { role: 'user', content: 'fix the typo in the README heading' }
  const s1 = await chat(u1)
  expect(s1.newTask).toBe(true)
  expect(String(s1.model)).toMatch(/^gpt-6/)
  // A follow-up keeps the task and its model; a tool turn keeps the pick of the request before it.
  const said = [u1, { role: 'assistant', content: 'Done.' }, { role: 'user', content: 'yes, go ahead' }]
  const s2 = await chat(...said)
  expect(s2.newTask).toBe(false)
  expect(s2.model).toBe(s1.model)
  const tools = [...said, { role: 'assistant', tool_calls: [{ id: 't1', type: 'function', function: { name: 'read_file', arguments: '{"path":"README.md"}' } }] }, { role: 'tool', tool_call_id: 't1', content: '# Titel' }]
  const s3 = await chat(...tools)
  expect(s3.newTask).toBe(false)
  expect([s3.model, s3.effort]).toEqual([s2.model, s2.effort])
  // New work: a new task; the one before it ends with its three requests.
  const s4 = await chat(...tools, { role: 'assistant', content: 'Fixed.' }, { role: 'user', content: PROMPT })
  expect(s4.newTask).toBe(true)
  expect(receipts.length).toBe(1)
  expect(receipts[0]!.usage.requests).toBe(3)
  // Pins: OpenAI's model with Haiku's role, at the effort asked for; m:off leaves the request as the tool sent it.
  const pin = await chat({ role: 'user', content: PROMPT }, { role: 'assistant', content: 'Looking.' }, { role: 'user', content: 'm:haiku m:low' })
  expect([pin.model, pin.effort]).toEqual(['gpt-6-luna', 'low'])
  const off = await chat({ role: 'user', content: PROMPT }, { role: 'assistant', content: 'Looking.' }, { role: 'user', content: 'm:off' })
  expect([off.model, off.effort, off.header]).toEqual(['gpt-6.2-sol', undefined, undefined])
  // A Claude conversation gets a Claude model.
  await p.handle(req('/v1/messages', { model: 'claude-sonnet-5-5', max_tokens: 10, messages: [{ role: 'user', content: PROMPT }] }, { 'x-api-key': SECRET, 'anthropic-version': '2023-06-01' }), up.send, sink())
  expect(String(up.seen[up.seen.length - 1]!.body.model)).toMatch(/^claude-/)
})

test('Responses (Codex): model and reasoning.effort rewritten; the key passed on, never logged', async () => {
  const { p, logs, receipts } = proxyWith()
  const up = fakeUpstream()
  const out = sink()
  await p.handle(req('/v1/responses', { model: 'gpt-6.2-sol', input: PROMPT, reasoning: { summary: 'auto' } }, { authorization: `Bearer ${SECRET}` }), up.send, out)
  const s = up.seen[0]!
  expect(s.url).toBe('https://api.openai.com/v1/responses')
  expect(s.headers.authorization).toBe(`Bearer ${SECRET}`)
  expect(s.headers.host).toBeUndefined()
  expect(String(s.body.model)).toMatch(/^gpt-6/)
  expect(s.body.reasoning).toMatchObject({ summary: 'auto' })
  expect(typeof (s.body.reasoning as { effort?: string }).effort).toBe('string')
  expect(s.body.input).toBe(PROMPT)
  expect(out.status).toBe(200)
  expect(out.headers['x-upstream']).toBe('yes')
  expect(out.headers['content-encoding']).toBeUndefined()
  expect(out.headers['x-modelmancer']).toContain(String(s.body.model))
  // The task's estimate, as the plugin works it out; plain ASCII for a header.
  expect(out.headers['x-modelmancer']).toMatch(/; about \$[\d.]+-\$[\d.]+ at API prices$/)
  expect(/^[\x20-\x7e]*$/.test(out.headers['x-modelmancer']!)).toBe(true)
  expect(out.chunks.join('')).toBe('{"id":"r1","usage":{"prompt_tokens":100,"completion_tokens":20}}')
  expect(logs.join('\n')).not.toContain(SECRET)
  expect(logs.join('\n')).not.toContain('zebra-marker')
  expect(logs[0]).toContain('100 in, 20 out')
  // The receipt names the OpenAI model that ran, and API billing (the tool's own key).
  p.flush()
  expect(receipts[0]).toMatchObject({ provider: 'openai', billing: 'api', chosen: `${s.body.model} ${(s.body.reasoning as { effort: string }).effort}` })
})

test('Chat Completions (Aider, Cline, Copilot BYOK): reasoning_effort', async () => {
  const { p } = proxyWith()
  const up = fakeUpstream()
  await p.handle(req('/v1/chat/completions', { model: 'modelmancer', messages: [{ role: 'system', content: 's' }, { role: 'user', content: 'rename the variable count to total' }] }), up.send, sink())
  expect(String(up.seen[0]!.body.model)).toMatch(/^gpt-6/)
  expect(typeof up.seen[0]!.body.reasoning_effort).toBe('string')
})

test('Anthropic Messages, streamed: output_config.effort; events arrive chunk for chunk, unchanged', async () => {
  const { p, logs, receipts } = proxyWith()
  const up = fakeUpstream()
  const out = sink()
  await p.handle(req('/v1/messages', { model: 'claude-sonnet-5-5', stream: true, max_tokens: 100, messages: [{ role: 'user', content: PROMPT }] }, { 'x-api-key': SECRET, 'anthropic-version': '2023-06-01' }), up.send, out)
  const s = up.seen[0]!
  expect(s.url).toBe('https://api.anthropic.com/v1/messages')
  expect(s.headers['x-api-key']).toBe(SECRET)
  expect(String(s.body.model)).toMatch(/^claude-/)
  expect(typeof (s.body.output_config as { effort?: string }).effort).toBe('string')
  expect(s.body.max_tokens).toBe(100)
  expect(out.chunks).toEqual(SSE)
  expect(out.headers['content-length']).toBeUndefined()
  expect(out.ended).toBe(true)
  expect(logs[0]).toContain('11 in, 21 out')
  // A tool-result turn keeps the pick (same conversation, no new words).
  await p.handle(req('/v1/messages', { model: 'claude-sonnet-5-5', messages: [{ role: 'user', content: PROMPT }, { role: 'assistant', content: [{ type: 'tool_use', id: 't', name: 'x', input: {} }] }, { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't', content: 'ok' }] }] }), up.send, sink())
  expect(up.seen[1]!.body.model).toBe(s.body.model)
  // At shutdown, open tasks become receipts in the plugin's shape, with no prompt text or key.
  p.flush()
  expect(receipts.length).toBe(1)
  expect(receipts[0]).toMatchObject({ outcome: 'unknown', repo: 'app', provider: 'anthropic', billing: 'api', usage: { input: 111, output: 41, requests: 2 } })
  expect(receipts[0]!.usage.usd).toBeGreaterThan(0)
  const text = JSON.stringify(receipts)
  expect(text).not.toContain('zebra-marker')
  expect(text).not.toContain('race condition')
  expect(text).not.toContain(SECRET)
})

test('pass-through: unknown models, other paths, broken JSON are forwarded untouched', async () => {
  const { p } = proxyWith()
  const up = fakeUpstream()
  const body = { model: 'llama-5-70b', messages: [{ role: 'user', content: PROMPT }] }
  const out = sink()
  await p.handle(req('/v1/chat/completions', body), up.send, out)
  expect(up.seen[0]!.body).toEqual(body)
  expect(out.headers['x-modelmancer']).toBeUndefined()
  await p.handle({ method: 'GET', path: '/v1/models', headers: { ...LOCAL, 'x-api-key': 'k' }, body: new Uint8Array() }, async (url, init) => {
    expect(url).toBe('https://api.anthropic.com/v1/models')
    expect(init.body).toBeUndefined()
    return { status: 200, headers: [], body: null }
  }, sink())
  let forwarded = ''
  await p.handle({ method: 'POST', path: '/v1/responses', headers: LOCAL, body: enc.encode('{not json') }, async (_u, init) => {
    forwarded = dec.decode(init.body)
    return { status: 400, headers: [], body: null }
  }, sink())
  expect(forwarded).toBe('{not json')
})

test('observe mode reports the pick and changes nothing', async () => {
  const { p } = proxyWith({ mode: 'observe' })
  const up = fakeUpstream()
  const out = sink()
  const body = { model: 'gpt-6.2-sol', input: PROMPT }
  await p.handle(req('/v1/responses', body), up.send, out)
  expect(up.seen[0]!.body).toEqual(body)
  expect(out.headers['x-modelmancer']).toContain('would use')
})

test('a request target that is not a path is refused before anything is sent', async () => {
  const { p } = proxyWith()
  const up = fakeUpstream()
  const out = sink()
  await p.handle(req('http://evil.example/v1/responses', { model: 'gpt-6.2-sol', input: 'x' }), up.send, out)
  expect(out.status).toBe(400)
  expect(up.seen.length).toBe(0)
})

test('local tools only: browser pages and other host names are refused before anything is sent', async () => {
  const { p } = proxyWith()
  const up = fakeUpstream()
  const a = sink()
  await p.handle(req('/v1/responses', { model: 'gpt-6.2-sol', input: 'x' }, { origin: 'https://site.example' }), up.send, a)
  const b = sink()
  await p.handle(req('/v1/responses', { model: 'gpt-6.2-sol', input: 'x' }, { host: 'attacker.example:4141' }), up.send, b)
  expect(a.status).toBe(403)
  expect(b.status).toBe(403)
  expect(up.seen.length).toBe(0)
  const ok = sink()
  await p.handle(req('/v1/responses', { model: 'gpt-6.2-sol', input: 'x' }, { host: '[::1]:4141' }), up.send, ok)
  expect(ok.status).toBe(200)
})

test('an unreachable upstream gives a clear 502 without the key', async () => {
  const { p, logs } = proxyWith()
  const out = sink()
  await p.handle(req('/v1/chat/completions', { model: 'gpt-6.2-sol', messages: [{ role: 'user', content: PROMPT }] }, { authorization: `Bearer ${SECRET}` }), fakeUpstream(true).send, out)
  expect(out.status).toBe(502)
  expect(out.chunks.join('')).toContain('could not reach')
  expect(out.chunks.join('')).not.toContain(SECRET)
  expect(logs.join('\n')).not.toContain(SECRET)
})

test('loopback only, and upstream URLs are checked', () => {
  expect(isLoopback('127.0.0.1')).toBe(true)
  expect(isLoopback('0.0.0.0')).toBe(false)
  expect(isLoopback('192.168.1.5')).toBe(false)
  expect(DEFAULT_PROXY.host).toBe('127.0.0.1')
  expect(upstreamUrl('https://api.openai.com/')).toBe('https://api.openai.com')
  expect(upstreamUrl('http://localhost:4000/v1/')).toBe('http://localhost:4000/v1')
  expect(upstreamUrl('file:///etc/passwd')).toBeNull()
  expect(upstreamUrl('https://x.example/?q=1')).toBeNull()
})

// ---------------------------------------------------------------------------------------------
// Gemini generateContent (Gemini CLI or agy with an API key, GOOGLE_GEMINI_BASE_URL at the proxy)

test('Gemini: the model in the path and thinkingConfig.thinkingLevel are rewritten from Google\'s own table', async () => {
  const { p, logs, receipts } = proxyWith()
  const seen: { url: string; headers: Record<string, string>; body: Record<string, any> }[] = []
  const send: Upstream = async (url, init) => {
    seen.push({ url, headers: init.headers, body: JSON.parse(dec.decode(init.body)) })
    async function* chunks() {
      yield enc.encode('data: {"candidates":[{"content":{"parts":[{"text":"zebra-marker"}]}}],"usageMetadata":{"promptTokenCount":120,"cachedContentTokenCount":20,"candidatesTokenCount":5}}\r\n\r\n')
      yield enc.encode('data: {"candidates":[],"usageMetadata":{"promptTokenCount":120,"cachedContentTokenCount":20,"candidatesTokenCount":30,"thoughtsTokenCount":10}}\r\n\r\n')
    }
    return { status: 200, headers: [['content-type', 'text/event-stream']], body: chunks() }
  }
  const body = { contents: [{ role: 'user', parts: [{ text: PROMPT }] }], generationConfig: { temperature: 1, thinkingConfig: { includeThoughts: true, thinkingBudget: 8192 } } }
  await p.handle(req(`/v1beta/models/gemini-3.8-flash:streamGenerateContent?alt=sse&key=${SECRET}`, body, { 'x-goog-api-key': SECRET }), send, sink())
  const s = seen[0]!
  expect(s.url).toMatch(/^https:\/\/generativelanguage\.googleapis\.com\/v1beta\/models\/gemini-[\w.-]+:streamGenerateContent\?alt=sse&key=/)
  const model = /models\/([\w.-]+):/.exec(s.url)![1]!
  const m = PROVIDER_TABLES.google.models.find((x) => x.id === model)!
  expect(m).toBeDefined()
  expect(s.body.generationConfig.temperature).toBe(1)
  expect(s.body.generationConfig.thinkingConfig.includeThoughts).toBe(true)
  expect(s.body.generationConfig.thinkingConfig.thinkingBudget).toBeUndefined()
  expect(m.efforts.map((e) => e.toUpperCase())).toContain(s.body.generationConfig.thinkingConfig.thinkingLevel)
  expect(s.headers['x-goog-api-key']).toBe(SECRET)
  // A function-response turn keeps the pick.
  await p.handle(req('/v1beta/models/gemini-3.8-flash:streamGenerateContent?alt=sse', { contents: [...body.contents, { role: 'model', parts: [{ functionCall: { name: 'x', args: {} } }] }, { role: 'user', parts: [{ functionResponse: { name: 'x', response: {} } }] }] }), send, sink())
  expect(seen[1]!.url).toContain(`/models/${model}:`)
  p.flush()
  expect(receipts[0]).toMatchObject({ provider: 'google', billing: 'api', chosen: `${model} ${s.body.generationConfig.thinkingConfig.thinkingLevel.toLowerCase()}`, usage: { input: 200, cacheRead: 40, output: 80, requests: 2 } })
  expect((receipts[0] as any).tool).toBe('proxy')
  const all = logs.join('\n') + JSON.stringify(receipts)
  expect(all).not.toContain(SECRET)
  expect(all).not.toContain('zebra-marker')
  expect(all).not.toContain('race condition')
})

test('Gemini: other models and paths pass through; observe changes nothing; outcomes are recorded per provider', async () => {
  const { p } = proxyWith()
  const up = fakeUpstream()
  const other = { contents: [{ role: 'user', parts: [{ text: PROMPT }] }] }
  await p.handle(req('/v1beta/models/gemma-4-31b-it:generateContent', other), up.send, sink())
  expect(up.seen[0]!.url).toBe('https://generativelanguage.googleapis.com/v1beta/models/gemma-4-31b-it:generateContent')
  expect(up.seen[0]!.body).toEqual(other)
  await p.handle({ method: 'GET', path: '/v1beta/models', headers: { ...LOCAL, 'x-goog-api-key': 'k' }, body: new Uint8Array() }, async (url) => {
    expect(url).toBe('https://generativelanguage.googleapis.com/v1beta/models')
    return { status: 200, headers: [], body: null }
  }, sink())
  const obs = proxyWith({ mode: 'observe' })
  const up2 = fakeUpstream()
  const out = sink()
  await obs.p.handle(req('/v1beta/models/gemini-4-neon:generateContent', other), up2.send, out)
  expect(up2.seen[0]!.url).toContain('/models/gemini-4-neon:generateContent')
  expect(up2.seen[0]!.body).toEqual(other)
  expect(out.headers['x-modelmancer']).toContain('would use gemini-')
  // m:bad after enough requests: an outcome record for Google's model, tagged with the proxy.
  const records: any[] = []
  const rp = createProxy({ ...DEFAULT_PROXY, mode: 'on' }, REPO, { log: () => {}, onReceipt: () => {}, onRecord: (r) => records.push(r), now: () => NOW })
  const up3 = fakeUpstream()
  for (let i = 0; i < 9; i++) await rp.handle(req('/v1beta/models/gemini-4-neon:generateContent', other), up3.send, sink())
  await rp.handle(req('/v1beta/models/gemini-4-neon:generateContent', { contents: [...other.contents, { role: 'model', parts: [{ text: 'done' }] }, { role: 'user', parts: [{ text: 'm:bad too weak' }] }] }), up3.send, sink())
  rp.flush()
  expect(records[0]).toMatchObject({ tool: 'proxy', provider: 'google', category: 'debugging', outcome: 'failure' })
})

test('team rules from an add-on: the proxy applies effort floors per kind of work (it sees no file paths)', async () => {
  const { p } = proxyWith()
  expect(p.policy.api('proxy').setTeamRules({ rules: { version: 1, rules: [], effortFloor: { debugging: 'xhigh' } } })).toEqual({ accepted: true })
  const up = fakeUpstream()
  await p.handle(req('/v1/responses', { model: 'gpt-6.2-sol', input: PROMPT }), up.send, sink())
  expect(['xhigh', 'max']).toContain((up.seen[0]!.body.reasoning as { effort: string }).effort)
})

test('team rules from an add-on: the team\'s model per kind of work is sent upstream and named in the receipt', async () => {
  const { p, receipts } = proxyWith()
  expect(p.policy.api('proxy').setTeamRules({ rules: { version: 1, rules: [], modelFor: { coding: { openai: 'gpt-6.1-terra', anthropic: 'claude-haiku-5-5' } } } })).toEqual({ accepted: true })
  const up = fakeUpstream()
  await p.handle(req('/v1/responses', { model: 'gpt-6.2-sol', input: 'add a dark mode toggle to the settings page' }), up.send, sink())
  expect(up.seen[0]!.body.model).toBe('gpt-6.1-terra')
  // Claude through the proxy: the exact id on the Anthropic API.
  await p.handle(req('/v1/messages', { model: 'claude-sonnet-5-5', max_tokens: 10, messages: [{ role: 'user', content: 'add a dark mode toggle to the settings page' }] }, { 'x-api-key': SECRET, 'anthropic-version': '2023-06-01' }), up.send, sink())
  expect(up.seen[1]!.body.model).toBe('claude-haiku-5-5')
  // Debugging is a safety-floor kind of work: never the team's model.
  await p.handle(req('/v1/responses', { model: 'gpt-6.2-sol', input: PROMPT }), up.send, sink())
  expect(up.seen[2]!.body.model).not.toBe('gpt-6.1-terra')
  p.flush()
  const openai = receipts.find((r) => (r as any).provider === 'openai' && r.category === 'coding') as any
  expect(openai.model).toBe('gpt-6.1-terra')
  expect(openai.chosen).toMatch(/^gpt-6\.1-terra /)
  expect((receipts.find((r) => r.category === 'debugging') as any).model).not.toBe('gpt-6.1-terra')
})

test('fallback: a different model answered the pick: noted, not picked again here; after two the conversation only observes', async () => {
  const { p, logs, receipts } = proxyWith()
  const answers: string[] = []
  const seen: string[] = []
  // An upstream that answers with another model of the table (a gateway, an account without the pick).
  const send: Upstream = async (_url, init) => {
    const body = JSON.parse(dec.decode(init.body!))
    seen.push(String(body.model))
    const other = PROVIDER_TABLES.openai.models.find((m) => m.id !== body.model && !answers.includes(m.id))!.id
    answers.push(other)
    async function* chunks() {
      yield enc.encode(JSON.stringify({ id: 'r', model: `${other}-2026-11-01`, usage: { prompt_tokens: 10, completion_tokens: 2 } }))
    }
    return { status: 200, headers: [['content-type', 'application/json']], body: chunks() }
  }
  const ask = (input: unknown) => p.handle(req('/v1/responses', { model: 'gpt-6.2-sol', input }, { session_id: 'fb1' }), send, sink())
  await ask(PROMPT)
  expect(logs.some((l) => l.includes(`ModelMancer: `) && l.includes('was answered by'))).toBe(true)
  // The next request of the same conversation does not ask for that model again.
  await ask([{ role: 'user', content: PROMPT }, { role: 'assistant', content: 'checking' }, { type: 'function_call_output', output: 'ok' }])
  expect(seen[1]).not.toBe(seen[0])
  expect(logs.some((l) => l.includes('only observes this conversation'))).toBe(true)
  // Now it only observes: the request goes as the tool sent it, the header says what it would use.
  const out = sink()
  await p.handle(req('/v1/responses', { model: 'gpt-6.2-sol', input: [{ role: 'user', content: PROMPT }, { type: 'function_call_output', output: 'ok' }] }, { session_id: 'fb1' }), send, out)
  expect(seen[2]).toBe('gpt-6.2-sol')
  expect(out.headers['x-modelmancer']).toMatch(/^would use /)
  // The task's receipt says it observed: nothing taught about the pick.
  p.flush()
  expect((receipts[0] as any).observe).toBe(true)
  expect(logs.join('\n')).not.toContain('zebra-marker')
})

test('fallback: the model is read from a stream as it passes (Anthropic, OpenAI and Gemini events)', () => {
  const tap = new UsageTap()
  tap.push('data: {"type":"message_start","message":{"model":"claude-sonnet-5-5","usage":{"input_tokens":3,"output_tokens":1}}}\n\n')
  tap.push('data: {"type":"content_block_delta","delta":{"text":"the \\"model\\" field"}}\n\n')
  expect(tap.model).toBe('claude-sonnet-5-5')
  const g = new UsageTap()
  g.push('data: {"candidates":[],"modelVersion":"gemini-4-neon-001"}\n')
  expect(g.model).toBe('gemini-4-neon-001')
  const r = new UsageTap()
  r.push('data: {"type":"response.output_text.delta","delta":"x \\"model"}\n')
  r.push('data: {"type":"response.completed","response":{"model":"gpt-6.2-sol","usage":{"input_tokens":5,"output_tokens":2}}}\n')
  expect(r.model).toBe('gpt-6.2-sol')
  expect(modelFromJson('{"model":"gpt-6.2-sol","usage":{}}')).toBe('gpt-6.2-sol')
  expect(modelFromJson('nope')).toBeNull()
})

test('receipts: the model and effort the tool asked for are the person\'s own setting', async () => {
  const { p, receipts } = proxyWith()
  const up = fakeUpstream()
  await p.handle(req('/v1/chat/completions', { model: 'gpt-6.3-astra', reasoning_effort: 'xhigh', messages: [{ role: 'user', content: PROMPT }] }), up.send, sink())
  p.flush()
  expect(receipts[0]!.baseline).toBe('gpt-6.3-astra xhigh')
  expect(effortIn('anthropic-messages', { output_config: { effort: 'max' } })).toBe('max')
  expect(effortIn('openai-responses', { reasoning: { effort: 'LOW' } })).toBe('low')
  expect(effortIn('gemini-generate', { generationConfig: { thinkingConfig: { thinkingLevel: 'HIGH' } } })).toBe('high')
  expect(effortIn('openai-chat', { reasoning_effort: 'turbo' })).toBeNull()
})

// ---------------------------------------------------------------------------------------------
// The second opinion through the proxy: off by default; with --second-opinion, one request where the
// tool's own goes, with its headers, before the pick; any failure leaves the rules' answer.

const UNSURE = 'the thing with the export page from yesterday needs another look please, our partner mentioned it twice already'

function opinionUpstream(answer: string | null, delayMs = 0): { send: Upstream; seen: Seen[] } {
  const seen: Seen[] = []
  const send: Upstream = async (url, init) => {
    const body = init.body?.length ? JSON.parse(dec.decode(init.body)) : {}
    seen.push({ url, headers: init.headers, body })
    async function* chunks(parts: string[]) {
      for (const p of parts) yield enc.encode(p)
    }
    if (body.max_tokens === 60) {
      if (delayMs) await pause(delayMs)
      if (answer === null) return { status: 500, headers: [], body: chunks(['{}']) }
      return { status: 200, headers: [['content-type', 'application/json']], body: chunks([JSON.stringify({ stop_reason: 'end_turn', content: [{ type: 'text', text: answer }] })]) }
    }
    return { status: 200, headers: [['content-type', 'application/json']], body: chunks(['{"id":"r1","usage":{"input_tokens":100,"output_tokens":20}}']) }
  }
  return { send, seen }
}

test('proxy second opinion: off by default; on, one Haiku request with the tool\'s own headers, and care only goes up', async () => {
  const ask = (opts: Partial<ProxyOptions>, answer: string | null, delayMs = 0) => {
    const { p } = proxyWith(opts)
    const up = opinionUpstream(answer, delayMs)
    return p.handle(req('/v1/messages', { model: 'claude-sonnet-5-5', max_tokens: 4096, messages: [{ role: 'user', content: UNSURE }] }, { 'x-api-key': SECRET, 'anthropic-version': '2023-06-01' }), up.send, sink()).then(() => up.seen)
  }
  const off = await ask({}, '{"kind":"security","sensitive":false}')
  expect(off.length).toBe(1)
  const on = await ask({ secondOpinion: true }, '{"kind":"security","sensitive":false}')
  expect(on.length).toBe(2)
  const [question, main] = on as [Seen, Seen]
  expect(question.url).toBe('https://api.anthropic.com/v1/messages')
  expect(question.headers['x-api-key']).toBe(SECRET)
  expect(question.body).toMatchObject({ model: 'claude-haiku-5-5', max_tokens: 60, thinking: { type: 'disabled' }, output_config: { effort: 'low' } })
  expect(JSON.stringify(question.body.messages)).toContain('export page')
  expect(question.body.temperature).toBeUndefined()
  // The pick with the opinion is at least as strong as without it.
  const plain = (off[0]!.body as { model: string }).model
  const ROLE = (m: string) => ['claude-haiku-5-5', 'claude-sonnet-5-5', 'claude-opus-5-5', 'claude-fable-5-2'].indexOf(m)
  expect(ROLE((main.body as { model: string }).model)).toBeGreaterThanOrEqual(ROLE(plain))
  // Failures: an error, an answer that does not parse, a late answer: the rules stand, the request goes on.
  for (const [answer, delay] of [[null, 0], ['no idea', 0], ['{"kind":"security","sensitive":false}', 2700]] as const) {
    const seen = await ask({ secondOpinion: true }, answer, delay)
    expect(seen.length).toBe(2)
    expect((seen[1]!.body as { model: string }).model).toBe(plain)
  }
  // Every new task is asked about; what the tool sends on within it is not.
  const { p } = proxyWith({ secondOpinion: true })
  const up = opinionUpstream('{"kind":"coding","sensitive":false}')
  await p.handle(req('/v1/messages', { model: 'claude-sonnet-5-5', max_tokens: 4096, messages: [{ role: 'user', content: 'add a dark mode toggle to the settings page' }] }, { 'x-api-key': SECRET }), up.send, sink())
  expect(up.seen.length).toBe(2)
  expect(parseProxyArgs(['--second-opinion'])).toMatchObject({ options: { secondOpinion: true } })
})

test('proxy helper requests: marked with x-modelmancer-parent, a helper\'s pick, counted to the parent\'s task, the marker not passed on', async () => {
  const { p, receipts } = proxyWith()
  const up = fakeUpstream()
  const msg = (content: string, headers: Record<string, string>) => req('/v1/messages', { model: 'claude-sonnet-5-5', max_tokens: 4096, messages: [{ role: 'user', content }] }, { 'x-api-key': SECRET, ...headers })
  await p.handle(msg('refactor the payment module to split the invoice builder from the tax rules', { 'x-session-id': 'S1' }), up.send, sink())
  const parentModel = (up.seen[0]!.body as { model: string }).model
  const brief = 'Search the codebase for every place that reads the invoice total and list the files with line numbers.'
  await p.handle(msg(brief, { 'x-modelmancer-parent': 'S1' }), up.send, sink())
  await p.handle(msg(brief, { 'x-modelmancer-parent': 'S1' }), up.send, sink())
  const helper = up.seen[1]!
  expect(helper.headers['x-modelmancer-parent']).toBeUndefined()
  const rank = (m: string) => ['claude-haiku-5-5', 'claude-sonnet-5-5', 'claude-opus-5-5', 'claude-fable-5-2'].indexOf(m)
  expect(rank((helper.body as { model: string }).model)).toBeLessThanOrEqual(rank(parentModel))
  expect((up.seen[2]!.body as { model: string }).model).toBe((helper.body as { model: string }).model)
  // No task of its own: the parent's task holds its requests and one helper.
  p.flush()
  expect(receipts.length).toBe(1)
  expect(receipts[0]!.usage.requests).toBe(3)
})

test('while watching, a tool that leaves the model to ModelMancer still gets one; a big upload is passed on', async () => {
  const { p, receipts } = proxyWith({ mode: 'observe' })
  const up = fakeUpstream()
  await p.handle(req('/v1/chat/completions', { model: 'modelmancer', messages: [{ role: 'user', content: 'rename the variable count to total' }] }, { expect: '100-continue' }), up.send, sink())
  expect(String(up.seen[0]!.body.model)).toMatch(/^gpt-6/)
  expect(up.seen[0]!.headers.expect).toBeUndefined()
  await p.handle(req('/v1/chat/completions', { model: 'gpt-6.2-sol', messages: [{ role: 'user', content: 'add a retry to the http client' }] }), up.send, sink())
  expect(up.seen[1]!.body.model).toBe('gpt-6.2-sol')
  expect(up.seen[1]!.body.reasoning_effort).toBeUndefined()
  p.flush()
  expect(receipts.map((r) => !!(r as any).observe)).toEqual([false, true])
})

test('a request that leaves the model to ModelMancer decides for itself only', async () => {
  const { p, receipts } = proxyWith({ mode: 'observe' })
  const up = fakeUpstream()
  const ask = (model: string, text: string, headers: Record<string, string> = {}) => p.handle(req('/v1/chat/completions', { model, messages: [{ role: 'user', content: text }] }, { session_id: 's1', ...headers }), up.send, sink())
  await ask('gpt-6.1-terra', 'debug why the login test fails with a 500 in src/auth/session.ts')
  // A helper of it, and then a message of its own, leave the choice to ModelMancer; the next request does not.
  await ask('modelmancer', 'list every file that imports the session store', { session_id: 'h1', 'x-modelmancer-parent': 's1' })
  await ask('gpt-6.1-terra', 'debug why the login test fails with a 500 in src/auth/session.ts')
  await ask('modelmancer', 'write unit tests for the date parser in src/date.ts')
  await ask('gpt-6.1-terra', 'find the race condition that drops jobs in src/queue.ts')
  const sent = up.seen.map((x) => String(x.body.model))
  expect([sent[0], sent[2], sent[4]]).toEqual(['gpt-6.1-terra', 'gpt-6.1-terra', 'gpt-6.1-terra'])
  expect(sent[1]).not.toBe('modelmancer')
  expect(sent[3]).not.toBe('modelmancer')
  p.flush()
  // Only the task that ran on the picks from its first request to its last counts as one.
  expect(receipts.map((r: any) => !!r.observe)).toEqual([true, false, true])
})
