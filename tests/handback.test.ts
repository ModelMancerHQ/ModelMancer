// Effort held while a request runs, and helpers: their reports, and copies of the conversation.

import { expect, test } from 'claude-code/testing'

import { checkReport, helperNotice, reportNote } from '../core/handback'
import { effortPerMessage } from '../core/models'
import { ADDON } from './addon'

type Seen = { model: string; effort: unknown }[]

function engine(on: any, seen: Seen, reply: (e: any) => any = () => ({}), down: any[] = []) {
  on('session.start', (_: any, e: any) => ({ cwd: e.cwd }))
  on('prompt.submit', (_: any, e: any) => (down.push(e), { text: e.text, context: e.context }))
  on('turn.step', async function* (_: any, e: any) {
    seen.push({ model: e.model, effort: e.effort })
    return { turnId: e.turnId, index: e.index, answer: '', toolUses: [], stopReason: 'end_turn', usage: { input_tokens: 2000, output_tokens: 800, cache_read_input_tokens: 50_000, cache_creation_input_tokens: 0, model: e.model } }
  })
  on('turn.complete', (_: any, e: any) => ({ text: e.answer }) as any)
  on('tool.call', (_: any, e: any): any => ({ ref: 1, result: {}, text: 'ok', isError: false, ...reply(e) }))
  on('agent.spawn', (_: any, e: any) => ({ model: e.model ?? 'inherit', agentId: 'a1', prompt: e.prompt }))
}

async function step($: any, turnId: string, index: number, model = 'claude-sonnet-5-5') {
  const s = $.turn.step({ turnId, index, model, effort: 'medium', messageCount: 1 })
  for await (const _ of s) {
    // drain
  }
}

const FAIL = { isError: true, text: 'Tests: 1 failed\nAssertionError: expected 3 to be 4' }

test('which models hold their effort while a request runs', () => {
  for (const m of ['claude-opus-5-5', 'claude-opus-5-5[1m]', 'claude-opus-5', 'claude-fable-5-2', 'claude-sonnet-5-5', 'claude-haiku-5-5']) expect(`${m} ${effortPerMessage(m)}`).toBe(`${m} true`)
  for (const m of ['claude-opus-4-8', 'claude-sonnet-5', 'claude-haiku-4-5', 'claude-fable-5', 'sonnet']) expect(`${m} ${effortPerMessage(m)}`).toBe(`${m} false`)
})

test('a check failing twice in one turn: more effort is said for the next message, and the think-now note is kept for an add-on', { options: { mode: 'on' }, plugins: [ADDON] }, async ($, on) => {
  const seen: Seen = []
  const toasts: string[] = []
  engine(on, seen, (e) => (e.tool === 'Bash' ? FAIL : {}))
  on('ui.toast', (_: any, e: any) => (toasts.push(String(e.text ?? e)), { value: undefined }) as any)
  await $.session.start({ cwd: '/repo', surface: null, isInteractive: true })
  await $.prompt.submit({ text: 'add a dark mode toggle to the settings page' } as any)
  await step($, 't1', 0)
  const first = seen[0]!.effort
  const said: string[] = []
  for (let i = 0; i < 2; i++) {
    // ModelMancer adds nothing to the result itself: the add-on above gives its notes to Claude.
    const edit: any = await $.tool.call({ tool: 'Edit', file_path: '/repo/src/settings.ts', old_string: 'a', new_string: 'b', tool_use_id: `e${i}` } as any)
    said.push(...(edit.context ?? []))
    const r: any = await $.tool.call({ tool: 'Bash', command: 'npm test', tool_use_id: `b${i}` } as any)
    said.push(...(r.context ?? []))
    await step($, 't1', i + 1)
  }
  expect(said.filter((x) => x.includes('npm test failed again')).length).toBe(1)
  expect(said.join(' ')).toContain('think it through step by step')
  // The next turn takes the higher effort.
  await $.turn.complete({ turnId: 't1', answer: 'ok' } as any)
  await $.prompt.submit({ text: 'continue' } as any)
  await step($, 't2', 0)
  const rank = (e: unknown) => ['low', 'medium', 'high', 'xhigh', 'max'].indexOf(e as string)
  expect(rank(seen.at(-1)!.effort)).toBeGreaterThan(rank(first))
})

test('a model that takes its effort with every request is not told to wait', { options: { mode: 'on' } }, async ($, on) => {
  engine(on, [], (e) => (e.tool === 'Bash' ? FAIL : {}))
  await $.session.start({ cwd: '/repo', surface: null, isInteractive: true })
  await $.prompt.submit({ text: 'm:sonnet add a dark mode toggle to the settings page' } as any)
  await step($, 't1', 0, 'claude-sonnet-5')
  const said: string[] = []
  for (let i = 0; i < 2; i++) {
    await $.tool.call({ tool: 'Edit', file_path: '/repo/src/settings.ts', old_string: 'a', new_string: 'b', tool_use_id: `e${i}` } as any)
    const r: any = await $.tool.call({ tool: 'Bash', command: 'npm test', tool_use_id: `b${i}` } as any)
    said.push(...(r.context ?? []))
  }
  expect(said.join(' ')).not.toContain('think it through')
})

const notice = (report: string, status = 'completed') => `<task-notification>\n<task-id>a1</task-id>\n<tool-use-id>tu1</tool-use-id>\n<output-file>/tmp/x</output-file>\n<status>${status}</status>\n<summary>Agent done</summary>\n<result>${report}</result>\n</task-notification>`

test('the notice of a helper that ran in the background', () => {
  expect(helperNotice(notice('All done in src/a.ts'))).toEqual({ call: 'tu1', agent: 'a1', failed: false, report: 'All done in src/a.ts' })
  expect(helperNotice(notice('x', 'failed'))!.failed).toBe(true)
  // What a report says is not taken for the notice's own fields, and it may name the tag.
  expect(helperNotice('<task-notification><task-id>a2</task-id><status>completed</status><result>see <tool-use-id>tu9</tool-use-id> and </result> in x.ts</result></task-notification>')).toEqual({ call: null, agent: 'a2', failed: false, report: 'see <tool-use-id>tu9</tool-use-id> and </result> in x.ts' })
  expect(helperNotice('<task-notification><task-id>b1</task-id><event>line</event></task-notification>')).toBeNull()
  expect(helperNotice('fix the notice')).toBeNull()
})

test('what a report lacks', () => {
  expect(checkReport('read', 'Find every caller', '  ').bad).toBe(true)
  expect(checkReport('build', 'Add it', 'I was unable to complete the change because the folder is read-only.').bad).toBe(true)
  expect(checkReport('build', 'Add it', 'Added the toggle and everything looks good now.').missing.length).toBe(2)
  expect(checkReport('build', 'Add it', 'Changed src/settings.ts; npm test passes.')).toEqual({ bad: false, missing: [] })
  expect(checkReport('read', 'Find every caller of enqueue', 'There are four callers across the code base in total.').missing.length).toBe(1)
  expect(checkReport('read', 'Find every caller of enqueue', 'There are no callers of it in this repository.').missing).toEqual([])
  expect(checkReport('read', 'Find every caller of enqueue', 'src/queue.ts:12 and src/worker.ts:40').missing).toEqual([])
  // What it read is not what it did.
  expect(checkReport('read', 'Summarise the log', `The log, in short. ${'x '.repeat(400)} The job did not finish the upload. ${'y '.repeat(400)}`).bad).toBe(false)
  expect(reportNote({ bad: false, missing: [] }, 'read')).toBeNull()
})

test('a helper in the background is done when its notice comes, not when it starts; a poor report is a note for an add-on', { options: { mode: 'on' }, plugins: [ADDON] }, async ($, on) => {
  const down: any[] = []
  engine(on, [], (e) => (e.tool === 'Agent' ? { text: 'Async agent launched successfully. agentId: a1' } : e.tool === 'Read' ? { isReadOnly: true } : {}), down)
  await $.session.start({ cwd: '/repo', surface: null, isInteractive: true })
  await $.prompt.submit({ text: 'add a dark mode toggle to the settings page' } as any)
  await step($, 't1', 0)
  const brief = 'Find every file that imports the settings store. Read only.'
  await $.agent.spawn({ prompt: brief, description: 'x', subagentType: 'Explore', tool_use_id: 'tu1' } as any)
  const started: any = await $.tool.call({ tool: 'Agent', prompt: brief, description: 'x', subagent_type: 'Explore', tool_use_id: 'tu1' } as any)
  expect(started.context ?? []).toEqual([])
  const r: any = await $.prompt.submit({ text: notice(''), origin: { kind: 'task-notification' } } as any)
  const beside = [...(r?.context ?? []), ...(down.at(-1)?.context ?? [])].join(' ')
  expect(beside).toContain("delegation: ModelMancer: check this helper's report first")
})

test('a copy of the conversation sent to search: said once', { options: { mode: 'on' }, plugins: [ADDON] }, async ($, on) => {
  engine(on, [], () => ({ text: 'src/a.ts and src/b.ts import it' }))
  await $.session.start({ cwd: '/repo', surface: null, isInteractive: true })
  await $.prompt.submit({ text: 'add a dark mode toggle to the settings page' } as any)
  await step($, 't1', 0)
  const call = async (id: string, type: string, prompt = 'Find every file that imports the settings store. Read only.') => ((await $.tool.call({ tool: 'Agent', prompt, description: 'x', subagent_type: type, tool_use_id: id } as any)) as any).context ?? []
  expect(await call('c0', 'Explore')).toEqual([])
  expect(await call('c1', 'fork', 'Write the toggle component in src/toggle.tsx and its test')).toEqual([])
  expect((await call('c2', 'fork')).join(' ')).toContain('copy of this conversation')
  expect(await call('c3', 'fork')).toEqual([])
})

test('a short or frank report is no bad one', () => {
  const bad = (r: string, brief = 'Find every caller of parsePrice') => checkReport('read', brief, r).bad
  for (const r of ['The run fails in cart.test.js:\nError: expected 3 to equal 4 at cart.test.js:12\nThe cause is the rounding in total().', 'I was unable to find any other callers, so the list is complete: src/a.ts:12 and src/b.ts:40.', '42 tests.', 'Yes, port 5432.']) expect(`${r}: ${bad(r)}`).toBe(`${r}: false`)
  for (const r of ['', '  \n', '---', 'API Error: 529 overloaded', 'Error: the request was aborted']) expect(`${r}: ${bad(r)}`).toBe(`${r}: true`)
})

test('a good report is not flagged for words about something else', () => {
  for (const [job, brief, report] of [
    ['read', 'find why the job fails', 'Root cause: the worker ran out of memory. The job ran out of time at src/worker.ts:30 because the timeout is 5s.'],
    ['read', 'explain the queue', 'The task is not complete until flush() runs, see src/q.ts'],
    ['read', 'find bugs', 'Error: the handler in src/a.ts swallows it'],
    ['read', 'find the old message', 'The old code says "we cannot finish the sync". Found in src/a.ts'],
    ['read', 'find all uses', 'Keine Treffer.'],
    ['build', 'fix it', 'Erledigt. Datei src/a.ts angepasst, alle Pr\u00fcfungen gr\u00fcn.'],
    ['build', 'update the docs', 'Updated the README and confirmed the links.'],
    ['build', 'fix it', 'The bug is already fixed upstream: no changes were needed.'],
  ] as const) expect(`${report}: ${checkReport(job, brief, report).missing.join()}`).toBe(`${report}: `)
})

test('a report that stops short is still flagged, and one done but for a part is not thrown away', () => {
  for (const report of ['Changed src/a.ts. I ran out of context before testing.', 'Ran out of time.', 'I was blocked by permissions and gave up.', 'Error: ECONNRESET', 'Error: Request was aborted.', 'The task is not complete.', 'Ich konnte die Suche nicht abschlie\u00dfen.']) expect(`${report}: ${checkReport('read', 'find it', report).bad}`).toBe(`${report}: true`)
  const partly = checkReport('read', 'find every use', 'I could not complete the search of vendor/ but found all 12 uses in src/a.ts:3')
  expect(partly.bad).toBe(false)
  expect(partly.missing.length).toBe(1)
})

test('reports that did nothing, stopped short or were not checked', () => {
  const state = (job: 'build' | 'read', report: string) => { const c = checkReport(job, 'find it and fix it', report); return c.bad ? 'bad' : c.missing.length ? 'flag' : 'ok' }
  for (const [job, want, report] of [
    ['build', 'flag', 'No changes were made because I lacked permission to edit files.'],
    ['build', 'flag', 'No code changes made. The edit tool was denied.'],
    ['build', 'bad', 'Die Aufgabe ist nicht fertig. core/a.ts gepr\u00fcft.'],
    ['build', 'bad', 'Ich bin nicht fertig geworden. core/a.ts gepr\u00fcft.'],
    ['build', 'bad', 'Konnte die Aufgabe nicht beenden. core/a.ts getestet'],
    ['read', 'bad', 'I could not complete the task. I looked at core/a.ts but have no answer.'],
    ['read', 'bad', 'I ran out of context. I read core/a.ts but did not get to the rest.'],
    ['read', 'bad', 'Unable to complete the task: no access to core/a.ts'],
    ['read', 'bad', "I wasn't able to finish core/a.ts"],
    ['read', 'bad', "I haven't finished core/a.ts"],
    ['read', 'bad', 'I couldn\u2019t finish the task in core/a.ts'],
    ['build', 'flag', 'Changed core/a.ts. Tests still fail: 3 failed, 10 passed.'],
    ['build', 'flag', 'Changed core/a.ts. Not tested.'],
    ['build', 'flag', 'Changed core/a.ts. I did not run the tests.'],
    ['build', 'flag', 'Changed core/a.ts. The tests fail.'],
    ['build', 'flag', 'Partially done: core/a.ts changed, core/b.ts still needs the same. Tests pass.'],
    ['build', 'ok', 'Nothing needed changing: the flag is already set.'],
    ['build', 'ok', 'Changed core/a.ts so the tests fail fast now. All pass.'],
    ['build', 'ok', 'Fixed core/a.ts: we gave up after 3 tries, now 5. Tests pass.'],
    ['build', 'ok', 'Root cause: the job was not complete at shutdown. Fixed in core/a.ts; tests pass.'],
    ['build', 'ok', 'Changed core/a.ts. At first I was unable to run the tests, then installed deps; all 12 pass.'],
    ['read', 'ok', 'Error: TIMEOUT is thrown in core/net.ts:12'],
    ['read', 'ok', 'I was able to finish: it is in core/a.ts'],
  ] as const) expect(`${report}: ${state(job, report)}`).toBe(`${report}: ${want}`)
})

test('a report that says the change is unfinished or failing is never taken as done', () => {
  const build = (r: string) => checkReport('build', 'Add the check to core/a.ts and run the tests', r)
  for (const r of [
    'The implementation is incomplete: core/a.ts checked.', 'The fix is incomplete, core/a.ts tests pass.', 'The change is not finished: core/a.ts, tests pass.', 'The refactor is only half-finished. core/a.ts tests pass',
    'I was not able to get the tests to pass in core/a.ts.', "I'm unable to make core/a.ts compile.", "Couldn't finish: core/a.ts has test failures.", 'This task could not be completed because core/a.ts is read-only; checked.',
    'Ich konnte core/a.ts nicht fertigstellen. Tests laufen.',
  ]) expect(`${r}: ${build(r).bad}`).toBe(`${r}: true`)
  for (const r of ['Tests are failing in core/a.ts after my change.', 'Edited core/a.ts but the build is broken.', 'Edited core/a.ts, tests do not pass.', "Edited core/a.ts. The tests didn't pass.", "I'm unable to run the tests; edited core/a.ts"]) expect(`${r}: ${build(r).missing.length}`).toBe(`${r}: 1`)
  for (const r of [
    'Edited core/a.ts. The tests did not pass at first; now all 12 pass.', 'The build was broken by core/a.ts; fixed, tests pass.', 'Edited core/a.ts. The change is not complete until you restart the server; tests pass.',
    'Edited core/a.ts, 12/12 ok.', 'core/a.ts angepasst, Testlauf ohne Fehler.',
  ]) expect(`${r}: ${build(r).missing.join()}`).toBe(`${r}: `)
})

test('what a search found about errors or an open task is no failure of the search', () => {
  const read = (r: string) => checkReport('read', 'Find where errors are handled', r)
  for (const r of ['Error: handling is done in core/errors.ts; connection errors are refused there.', 'Error: sessions are validated in core/session.ts, rate limit applies.', 'validateToken() in class AuthGuard']) expect(`${r}: ${read(r).missing.join()}`).toBe(`${r}: `)
  expect(read('Status of the plan: the task is not done; core/a.ts lacks the check.').bad).toBe(false)
  for (const r of ['Error: spawn ENOENT', "Error: Cannot find module './x.json'", "Error: Cannot read properties of undefined in core/a.ts, connection aborted", 'Error: request timed out; retry later', 'Error: prompt is too long: limit exceeded', 'Error: 529 overloaded', 'Now let me check core/auth.ts:', 'I have not finished; core/a.ts is next.']) expect(`${r}: ${read(r).bad}`).toBe(`${r}: true`)
})

test('a helper that says tests fail or were not run is not cleared by a good word about something else', () => {
  const says = (r: string) => checkReport('build', 'Fix the parser and run the tests', `Changed src/parser.ts. ${r}`).missing.join()
  for (const r of [
    'Two tests are still failing. All the others pass.', '2 tests still fail. The rest all pass.', '2 failed, 10 passed. Before my change all 12 passed.', 'The build is still broken, but all unit tests pass.',
    'The tests still fail: the fixed path should pass but does not.', 'Three tests are now failing. The build passes.', '3 of 12 tests fail with a timeout.', 'The suite is red.', 'The tests fail. The linter now passes.', 'Tests are still failing. The build passes now.',
    '12 tests pass, 2 fail.', '10 passed, 2 failed.', 'npm test fails.', 'Tests currently fail.', 'The tests still fail with a timeout.', 'All tests pass except two.', 'npm test: 2 failing.', 'The build is now broken.', 'Typecheck fails with 3 errors.', 'Lint reports 3 errors.', '3 tests fail on Windows.', '2 tests fail unless the server runs.', 'Zwei Tests sind rot.', 'Die Tests laufen nicht durch.', 'Es schlagen noch 3 Tests fehl.', 'The build is still broken. The unit tests now pass.', 'One test still fails.', 'Der Build schl\u00e4gt fehl.', 'Die Tests schlagen noch fehl, die \u00fcbrigen Tests sind gr\u00fcn.',
  ]) expect(`${r}: ${says(r)}`).toBe(`${r}: it says tests still fail`)
  for (const r of [
    'I could not run the tests, so I do not know whether they all pass.', 'I have not tested it. It should now pass.', 'I did not run the tests; CI will then pass or fail.', 'Not tested. Everything now compiles.',
    'At first I was unable to run the tests. They should pass.', 'Die Tests wurden nicht ausgef\u00fchrt.', 'Ich konnte die Tests nicht ausf\u00fchren.',
  ]) expect(`${r}: ${says(r)}`).toBe(`${r}: it says the change was not checked`)
  for (const r of ['The tests did not pass at first; now all 12 pass.', 'Tests were failing because of the import. Fixed; all tests pass.', 'Initially I could not run the tests, then installed the deps; all 12 pass.', 'The tests do not pass without the fix; they now pass.', '2 tests fail without the fix; with it all 12 pass.', '2 tests fail without the fix and pass with it.', 'The code does not compile without the flag. npm test: all 12 tests pass.', 'I added a test that makes sure 2 tests fail on bad input. All 12 tests pass.', 'Without the fix 2 tests fail. With it all 12 pass.', 'Tests are failing in main because of the same bug. With this change they all pass.', 'The tests are broken into three files. All 12 tests pass.', 'If the cache is stale the tests fail. I clear it first; all 12 tests pass.', 'The build is broken in main; now it compiles and all tests pass.', 'Die Tests schlagen ohne den Fix fehl. Jetzt sind alle Tests gr\u00fcn.']) expect(`${r}: ${says(r)}`).toBe(`${r}: `)
  expect(says('\n\nNow let me run the tests:')).toContain('it stops before the end')
})

test('a helper cut off by an error is a bad report though it names a file', () => {
  const bad = (r: string) => checkReport('read', 'Find where the database connects', r).bad
  for (const r of ['Error: The operation was aborted while reading src/db.ts', 'Error: Connection lost while reading src/db.ts', 'Error: stream timed out after src/db.ts', 'Error: overloaded while reading src/db.ts', 'Error: the response was interrupted at src/db.ts']) expect(`${r}: ${bad(r)}`).toBe(`${r}: true`)
  for (const r of ['Error: the connection handler in src/db.ts swallows aborted requests.', 'Error: handling of lost connections is in src/db.ts', 'Error: Response is closed early in src/a.ts; I fixed it and all tests pass.']) expect(`${r}: ${bad(r)}`).toBe(`${r}: false`)
})
