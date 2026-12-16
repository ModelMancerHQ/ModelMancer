#!/usr/bin/env node
// Checks the proxy over real sockets, which the plugin test kit cannot open: it listens on
// 127.0.0.1 only, rewrites the model and effort for each API, streams an event stream back byte
// for byte, and logs neither the key nor the prompt. No network beyond 127.0.0.1.
//
//   node proxy/selftest.mjs

import { registerHooks } from 'node:module'
import { createServer, request } from 'node:http'
import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import assert from 'node:assert/strict'
import { load, resolve } from '../cli/resolve.mjs'

// Outcomes go to a throwaway folder, never to ~/.modelmancer.
process.env.MODELMANCER_HOME = mkdtempSync(join(tmpdir(), 'mm-home-'))
registerHooks({ resolve, load })
const { startProxy } = await import('./server.ts')

const SECRET = 'sk-selftest-not-a-real-key'
const PROMPT = 'find the root cause of the race condition in the job queue zebra-marker'
const SSE = 'data: {"type":"message_start","message":{"usage":{"input_tokens":11,"output_tokens":1}}}\n\ndata: {"type":"message_delta","usage":{"output_tokens":21}}\n\n'

const seen = []
let hungClosed = null
const upstream = createServer((req, res) => {
  let b = ''
  req.on('data', (c) => (b += c))
  req.on('end', () => {
    const body = JSON.parse(b || '{}')
    seen.push({ path: req.url, headers: req.headers, body })
    if (req.headers['x-selftest-hang']) {
      // Streams one event, then never ends: the client gives up halfway.
      hungClosed = new Promise((ok) => res.on('close', ok))
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      res.write(SSE.slice(0, 50))
    } else if (body.stream) {
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      res.write(SSE.slice(0, 50))
      setTimeout(() => res.end(SSE.slice(50)), 30)
    } else res.writeHead(200, { 'content-type': 'application/json' }).end('{"usage":{"prompt_tokens":100,"completion_tokens":20}}')
  })
})
await new Promise((ok) => upstream.listen(0, '127.0.0.1', ok))
const up = `http://127.0.0.1:${upstream.address().port}`
const logs = []
const receipts = join(mkdtempSync(join(tmpdir(), 'mm-proxy-')), 'receipts.jsonl')
const proxy = await startProxy({ share: false, versionCheck: false, mode: 'on', port: 0, upstream: { openai: up, anthropic: up, google: up }, receipts, log: (l) => logs.push(l) })
try {
  assert.equal(proxy.server.address().address, '127.0.0.1')
  await assert.rejects(startProxy({ share: false, versionCheck: false, port: 0, host: '0.0.0.0', receipts: null, log: () => {} }))

  const post = (path, body, headers = {}) => fetch(proxy.url + path, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) })
  const r1 = await post('/v1/responses', { model: 'gpt-6.2-sol', input: PROMPT }, { authorization: `Bearer ${SECRET}` })
  await r1.text()
  assert.match(seen[0].body.model, /^gpt-6/)
  assert.equal(typeof seen[0].body.reasoning.effort, 'string')
  assert.equal(seen[0].headers.authorization, `Bearer ${SECRET}`)
  assert.match(r1.headers.get('x-modelmancer'), /gpt-6/)

  await (await post('/v1/chat/completions', { model: 'gpt-6.2-sol', messages: [{ role: 'user', content: 'rename the variable count to total' }] })).text()
  assert.equal(typeof seen[1].body.reasoning_effort, 'string')

  const r3 = await post('/v1/messages', { model: 'claude-sonnet-5-5', stream: true, max_tokens: 50, messages: [{ role: 'user', content: PROMPT }] }, { 'x-api-key': SECRET })
  assert.equal(await r3.text(), SSE)
  assert.equal(typeof seen[2].body.output_config.effort, 'string')

  // Gemini generateContent (Gemini CLI / agy with an API key): model in the path, thinking level in the body.
  const r4 = await post(`/v1beta/models/gemini-3.8-flash:generateContent?key=${SECRET}`, { contents: [{ role: 'user', parts: [{ text: PROMPT }] }] }, { 'x-goog-api-key': SECRET })
  await r4.text()
  assert.match(seen[3].path, /^\/v1beta\/models\/gemini-[\w.-]+:generateContent\?key=/)
  assert.match(seen[3].body.generationConfig.thinkingConfig.thinkingLevel, /^(LOW|MEDIUM|HIGH|XHIGH)$/)

  const blocked = await post('/v1/responses', { model: 'gpt-6.2-sol', input: 'x' }, { origin: 'https://site.example' })
  assert.equal(blocked.status, 403)
  assert.equal(seen.length, 4)

  // Over the limit: an answer that says so, not a broken connection.
  const big = await fetch(`${proxy.url}/v1/responses`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: Buffer.alloc(65 * 1024 * 1024, 32) })
  assert.equal(big.status, 413)
  assert.match(await big.text(), /over 64 MB/)
  const huge = await fetch(`${proxy.url}/v1/responses`, { method: 'POST', body: Buffer.alloc(130 * 1024 * 1024, 32) })
  assert.equal(huge.status, 413)
  await huge.text()
  // A tool that hangs up while sending is not one that sent too much.
  const told = logs.length
  await new Promise((ok) => {
    const q = request(`${proxy.url}/v1/responses`, { method: 'POST', headers: { 'content-length': 1000 } })
    q.on('error', ok)
    q.write('{"model":')
    setTimeout(() => q.destroy(new Error('gone')), 50)
  })
  await new Promise((ok) => setTimeout(ok, 100))
  assert.deepEqual(logs.slice(told), [])

  // A busy port: one line with what to do, exit 1, and what is said once is not used up.
  const home2 = mkdtempSync(join(tmpdir(), 'mm-busy-'))
  const busy = await new Promise((ok) => {
    const c = spawn(process.execPath, [join(dirname(fileURLToPath(import.meta.url)), 'modelmancer-proxy.mjs'), '--port', String(proxy.port)], { env: { ...process.env, MODELMANCER_HOME: home2, MODELMANCER_VERSION_CHECK: 'off' } })
    let err = ''
    c.stderr.on('data', (d) => (err += d))
    c.on('close', (code) => ok({ code, err }))
  })
  assert.equal(busy.code, 1)
  assert.match(busy.err, /^modelmancer-proxy: port \d+ is in use.*--port \d+.*\n$/)
  assert.ok(!existsSync(join(home2, 'welcomed.json')))

  // The client drops a stream halfway (Esc in the tool): the upstream request is cancelled and the
  // handler finishes (its log line).
  const logged = logs.length
  await new Promise((ok, fail) => {
    const c = request(proxy.url + '/v1/messages', { method: 'POST', headers: { 'content-type': 'application/json', 'x-api-key': SECRET, 'x-selftest-hang': '1' } }, (res) => res.once('data', () => (c.destroy(), ok())))
    c.on('error', () => {})
    c.end(JSON.stringify({ model: 'claude-sonnet-5-5', stream: true, max_tokens: 50, messages: [{ role: 'user', content: 'explain the build cache' }] }))
    setTimeout(() => fail(new Error('no first event')), 2000)
  })
  const within = (p, what) => Promise.race([p, new Promise((_, fail) => setTimeout(() => fail(new Error(what)), 2000))])
  await within(hungClosed, 'the upstream request was not cancelled')
  await within(new Promise((ok) => { const t = setInterval(() => logs.length > logged && (clearInterval(t), ok()), 10) }), 'the handler did not finish')
} finally {
  await proxy.close()
  upstream.close()
}
const all = logs.join('\n') + readFileSync(receipts, 'utf8')
assert.ok(!all.includes(SECRET), 'the key reached a log or receipt')
assert.ok(!all.includes('zebra-marker'), 'the prompt reached a log or receipt')
assert.equal(readFileSync(receipts, 'utf8').trim().split('\n').length, 5)
process.stdout.write('modelmancer proxy self-test: ok\n')
