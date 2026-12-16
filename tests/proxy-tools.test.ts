import { expect, test } from 'claude-code/testing'
import type { Receipt } from '../core/session'
import { createProxy, DEFAULT_PROXY, type ProxyRequest, type Sink, type Upstream } from '../proxy/handler'
import { patchFiles, toolEventsOf } from '../proxy/tools'

const CODING = 'add a dark mode toggle to the settings page'
const FAIL = 'FAIL src/list.test.ts\n  AssertionError: expected 3 to equal 4'
const NOW = Date.parse('2026-12-12T12:00:00Z')
const PATCH = '*** Begin Patch\n*** Update File: src/settings.ts\n@@\n-a\n+b\n*** Add File: src/theme.ts\n+x\n*** End Patch'

test('tool calls are read from each API\'s history: since the person last wrote, with their results', () => {
  // Anthropic: tool_use and tool_result blocks; is_error marks a failure; calls before the person's last message are not this turn's.
  const a = toolEventsOf('anthropic-messages', {
    messages: [
      { role: 'user', content: 'earlier' },
      { role: 'assistant', content: [{ type: 'tool_use', id: 'old', name: 'Bash', input: { command: 'ls' } }] },
      { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'old', content: 'a' }] },
      { role: 'user', content: CODING },
      { role: 'assistant', content: [{ type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'npm test' } }, { type: 'tool_use', id: 't2', name: 'Edit', input: { file_path: '/w/app/src/a.ts' } }] },
      { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', is_error: true, content: [{ type: 'text', text: FAIL }] }, { type: 'tool_result', tool_use_id: 't2', content: 'ok' }, { type: 'text', text: '<system-reminder>' }] },
      { role: 'assistant', content: [{ type: 'tool_use', id: 't3', name: 'TodoWrite', input: { todos: [1, 2, 3] } }, { type: 'tool_use', id: 't4', name: 'Read', input: { file_path: 'x' } }] },
    ],
  })
  // t3 and t4 have no result yet: they are the next request's.
  expect(a.map((e) => [e.id, e.kind, e.failed])).toEqual([['t1', 'shell', true], ['t2', 'file', false]])
  expect(a[0]!.command).toBe('npm test')
  expect(a[1]!.files).toEqual(['/w/app/src/a.ts'])
  // OpenAI Chat Completions: tool_calls with JSON arguments, role "tool" results.
  const o = toolEventsOf('openai-chat', {
    messages: [
      { role: 'user', content: CODING },
      { role: 'assistant', tool_calls: [{ id: 'c1', type: 'function', function: { name: 'write_file', arguments: '{"path":"src/b.ts"}' } }, { id: 'c2', type: 'function', function: { name: 'read_file', arguments: '{"path":"src/b.ts"}' } }] },
      { role: 'tool', tool_call_id: 'c1', content: 'written' },
      { role: 'tool', tool_call_id: 'c2', content: 'x'.repeat(50) },
    ],
  })
  expect(o.map((e) => [e.kind, e.readOnly, e.chars])).toEqual([['file', false, 7], ['other', true, 50]])
  // Responses (Codex): a shell call whose exit code is in its output, apply_patch as a custom tool, update_plan, local_shell.
  const r = toolEventsOf('openai-responses', {
    input: [
      { type: 'message', role: 'user', content: [{ type: 'input_text', text: CODING }] },
      { type: 'function_call', call_id: 'f1', name: 'shell', arguments: JSON.stringify({ command: ['bash', '-lc', 'npm test'] }) },
      { type: 'function_call_output', call_id: 'f1', output: JSON.stringify({ output: FAIL, metadata: { exit_code: 1, duration_seconds: 2 } }) },
      { type: 'custom_tool_call', call_id: 'f2', name: 'apply_patch', input: PATCH },
      { type: 'custom_tool_call_output', call_id: 'f2', output: 'Done' },
      { type: 'function_call', call_id: 'f3', name: 'update_plan', arguments: JSON.stringify({ plan: [{ step: 'a', status: 'pending' }, { step: 'b', status: 'pending' }] }) },
      { type: 'function_call_output', call_id: 'f3', output: 'Plan updated' },
      { type: 'local_shell_call', call_id: 'f4', action: { type: 'exec', command: ['git', 'status'] } },
      { type: 'local_shell_call_output', call_id: 'f4', output: 'Exit code: 0\nclean' },
    ],
  })
  expect(r.map((e) => [e.kind, e.failed])).toEqual([['shell', true], ['file', false], ['plan', false], ['shell', false]])
  expect(r[0]!.command).toBe('npm test')
  expect(r[1]!.files).toEqual(['src/settings.ts', 'src/theme.ts'])
  expect(r[2]!.plan!.todos).toHaveLength(2)
  expect(r[3]!.command).toBe('git status')
  // Gemini: functionCall and functionResponse parts, paired by name without ids; "Exit Code: 1" is a failure.
  const g = toolEventsOf('gemini-generate', {
    contents: [
      { role: 'user', parts: [{ text: CODING }] },
      { role: 'model', parts: [{ functionCall: { name: 'run_shell_command', args: { command: 'npm test' } } }, { functionCall: { name: 'write_todos', args: { todos: [{ description: 'a' }] } } }] },
      { role: 'user', parts: [{ functionResponse: { name: 'run_shell_command', response: { output: `Command: npm test\nOutput: ${FAIL}\nExit Code: 1` } } }, { functionResponse: { name: 'write_todos', response: { output: 'ok' } } }] },
      { role: 'model', parts: [{ functionCall: { name: 'replace', args: { file_path: '/w/app/src/c.ts' } } }] },
      { role: 'user', parts: [{ functionResponse: { name: 'replace', response: { error: 'no match' } } }] },
    ],
  })
  expect(g.map((e) => [e.kind, e.failed])).toEqual([['shell', true], ['plan', false], ['file', true]])
  // The same call in a later request keeps its id (a hash where the API has none).
  const g2 = toolEventsOf('gemini-generate', { contents: [{ role: 'user', parts: [{ text: CODING }] }, { role: 'model', parts: [{ functionCall: { name: 'run_shell_command', args: { command: 'npm test' } } }] }, { role: 'user', parts: [{ functionResponse: { name: 'run_shell_command', response: { output: 'ok' } } }] }] })
  expect(g2[0]!.id).toBe(g[0]!.id)
  expect(patchFiles('*** Delete File: a\n*** Update File: b\n*** Move to: c\n')).toEqual(['a', 'b', 'c'])
  expect(toolEventsOf('anthropic-messages', null)).toEqual([])
})

const enc = new TextEncoder()
const send: Upstream = async (_url, init) => {
  const body = JSON.parse(new TextDecoder().decode(init.body!))
  seen.push(body)
  async function* one() {
    yield enc.encode('{"id":"r","usage":{"input_tokens":1000,"output_tokens":100}}')
  }
  return { status: 200, headers: [['content-type', 'application/json']], body: one() }
}
let seen: Record<string, unknown>[] = []
const out = (): Sink => ({ head() {}, async write() {}, end() {}, started: false, fail() {} })
const req = (body: unknown): ProxyRequest => ({ method: 'POST', path: '/v1/responses', headers: { host: '127.0.0.1:4141', 'content-type': 'application/json', session_id: 'sess-1' }, body: enc.encode(JSON.stringify(body)) })
const user = { type: 'message', role: 'user', content: [{ type: 'input_text', text: CODING }] }
const failing = (id: string) => [
  { type: 'function_call', call_id: id, name: 'shell', arguments: JSON.stringify({ command: ['bash', '-lc', 'npm test'] }) },
  { type: 'function_call_output', call_id: id, output: JSON.stringify({ output: FAIL, metadata: { exit_code: 1 } }) },
]

test('the proxy handles the tool\'s calls as Claude Code does: failing checks escalate once each, changed files count, rework is noticed', async () => {
  seen = []
  const receipts: Receipt[] = []
  const logs: string[] = []
  const added: unknown[] = []
  const p = createProxy({ ...DEFAULT_PROXY, mode: 'on', cwd: '/w/app' }, { name: 'app', files: null, teamRules: null }, { log: (l) => logs.push(l), onReceipt: (r) => receipts.push(r), addRecent: (r) => added.push(r), now: () => NOW })
  await p.handle(req({ model: 'gpt-6.2-sol', input: [user] }), send, out())
  // The same failure twice: a retry, then more effort (core/failures.ts nextStep), each counted once
  // though every request repeats the history.
  await p.handle(req({ model: 'gpt-6.2-sol', input: [user, ...failing('f1')] }), send, out())
  await p.handle(req({ model: 'gpt-6.2-sol', input: [user, ...failing('f1'), ...failing('f2')] }), send, out())
  await p.handle(req({ model: 'gpt-6.2-sol', input: [user, ...failing('f1'), ...failing('f2'), { type: 'custom_tool_call', call_id: 'f3', name: 'apply_patch', input: PATCH }, { type: 'custom_tool_call_output', call_id: 'f3', output: 'Done' }] }), send, out())
  await p.handle(req({ model: 'gpt-6.2-sol', input: [user, ...failing('f1'), ...failing('f2'), { type: 'custom_tool_call', call_id: 'f3', name: 'apply_patch', input: PATCH }, { type: 'custom_tool_call_output', call_id: 'f3', output: 'Done' }] }), send, out())
  p.flush()
  expect(receipts).toHaveLength(1)
  expect(receipts[0]!.escalations).toBe(1)
  expect(receipts[0]!.files).toBe(2)
  // More effort after the second failure: the later requests ask for more than the first.
  const efforts = seen.map((b) => (b.reasoning as { effort: string }).effort)
  const rank = ['minimal', 'none', 'low', 'medium', 'high', 'xhigh', 'max']
  expect(rank.indexOf(efforts[2]!)).toBeGreaterThan(rank.indexOf(efforts[0]!))
  // Its files are kept to notice rework later, as Claude Code keeps recent tasks.
  expect(added).toHaveLength(1)
  expect(added[0]).toMatchObject({ files: ['src/settings.ts', 'src/theme.ts'] })
  // Never the command's output in the log.
  expect(logs.join('\n')).not.toContain('AssertionError')
})
