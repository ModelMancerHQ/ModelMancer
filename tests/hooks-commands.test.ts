// /mancer as people use it: no word, a typo, a capital, help, wrong arguments, and the first-run
// welcome. Through the adapter; the test's own hooks stand for the engine.

import { expect, test } from 'claude-code/testing'
import { changeNote } from '../core/session'

function engine(on: any) {
  const w = { toasts: [] as string[] }
  on('session.start', (_: any, e: any) => ({ cwd: e.cwd }))
  on('prompt.submit', (_: any, e: any) => ({ text: e.text }))
  on('session.end', () => ({ sessionId: 's1' }))
  on('ui.toast', (_: any, e: any) => {
    w.toasts.push(typeof e === 'string' ? e : String(e?.text ?? e?.message ?? JSON.stringify(e)))
    return { value: undefined }
  })
  return w
}

const start = ($: any) => $.session.start({ cwd: '/repo', surface: null, isInteractive: true })
const mancer = async ($: any, args: string): Promise<string> => ((await $.command.run({ command: 'mancer', args } as any)) as any).text

test('/mancer with no word is status; a capital is read as the word', async ($, on) => {
  engine(on)
  await start($)
  expect(await mancer($, '')).toContain('mode: watching')
  expect(await mancer($, '   ')).toContain('mode: watching')
  expect(await mancer($, 'Status')).toContain('mode: watching')
})

test('a typo gets the likely command; a wild word gets the way to the list', async ($, on) => {
  engine(on)
  await start($)
  expect(await mancer($, 'staus')).toBe('"staus" is not a /mancer command. Did you mean status? /mancer help lists them all.')
  expect(await mancer($, 'wek')).toContain('Did you mean week?')
  expect(await mancer($, 'banana')).toBe('"banana" is not a /mancer command. /mancer help lists them all.')
})

test('/mancer help: one line per command, grouped, plan and the m: words included', async ($, on) => {
  engine(on)
  await start($)
  const help = await mancer($, 'help')
  for (const line of ['What it does now', 'Your usage', 'Learning', 'Sharing (off until you say yes)', '  plan [name|unset]', '  forget                       clear what it learned (asks first)', 'the model, until m:auto', 'm:fable', 'm:xhigh', 'm:wrong']) expect(help).toContain(line)
  expect(await mancer($, '--help')).toBe(help)
})

test('wrong arguments are named, never silently ignored', async ($, on) => {
  engine(on)
  await start($)
  expect(await mancer($, 'receipt abc')).toBe('"abc" is not a number of tasks. /mancer receipt 5 shows the last five (at most 20).')
  expect(await mancer($, 'receipt 0')).toContain('is not a number of tasks')
  expect(await mancer($, 'stretch maybe')).toBe('"maybe" is not a stretch setting. Use /mancer stretch on, off or auto.')
  expect(await mancer($, 'share onn')).toContain('"onn" is not a /mancer share option. Did you mean on?')
  expect(await mancer($, 'receipt')).toBe('No finished tasks yet. A task finishes when you start the next one or the session ends.')
  // Neither limit read yet: one line, not two.
  expect((await mancer($, 'forecast')).split('\n')).toHaveLength(1)
})

test('/mancer wrong says where a report goes; on, off and observe say what changes', async ($, on) => {
  engine(on)
  await start($)
  expect(await mancer($, 'wrong')).toContain('m:wrong opus was needed')
  expect(await mancer($, 'off')).toContain('/mancer on or /mancer observe brings it back')
  expect(await mancer($, 'observe')).toContain('/mancer on lets it pick')
  expect(await mancer($, 'on')).toContain('that stays until m:auto')
})

test('/mancer wrong too weak is the verdict on the task, as m:wrong is; a note with no direction is asked for one', async ($, on) => {
  const w = engine(on)
  await start($)
  expect(await mancer($, 'wrong too weak')).toBe('ModelMancer: there is no task yet whose pick could be wrong.')
  await $.prompt.submit({ text: 'add a retry to the http client in src/http.ts', origin: { kind: 'human' } } as any)
  // Watching: its pick did not run.
  expect(await mancer($, 'wrong too weak')).toContain('It only watches here')
  await mancer($, 'on')
  expect(await mancer($, 'wrong too weak')).toContain('It will start this kind of work at a stronger level sooner. /mancer wrong shows')
  expect(await mancer($, 'wrong')).toContain('what would have been right / note: too weak')
  expect(await mancer($, 'wrong hmm')).toContain('m:wrong too weak, or m:wrong too strong')
  // The task ends with the verdict in its receipt: the latest word counts.
  const page = 'write a new page that lists all invoices of a customer'
  await $.prompt.submit({ text: page, origin: { kind: 'human' } } as any)
  expect(await mancer($, 'receipt')).toContain('Task 1 · coding')
  expect(await mancer($, 'receipt')).toContain('went badly')
  const r: any = await $.prompt.submit({ text: 'm:wrong overkill', origin: { kind: 'human' } } as any)
  expect(r.drop).toContain('It will try a cheaper start for this kind of work sooner.')
  expect(w.toasts.join()).not.toContain('cheaper start')
  // What stands below the note is a message of its own: it is sent, and the verdict is about the task before.
  const next: any = await $.prompt.submit({ text: 'm:wrong too weak\n\nwrite the data migration that splits the address column', origin: { kind: 'human' } } as any)
  expect(next.text).toBe('write the data migration that splits the address column')
  expect(w.toasts.join()).toContain('stronger level sooner')
  expect(await mancer($, 'receipt')).toContain('Task 2')
  expect(await mancer($, 'receipt')).toContain('went badly')
})

test('a message of m: words alone is not sent to Claude: what they did is its answer', async ($, on) => {
  engine(on)
  await start($)
  const say = async (text: string, more: object = {}): Promise<any> => $.prompt.submit({ text, origin: { kind: 'human' }, ...more } as any)
  // Watching (the default) or off: it sets nothing, and says so.
  expect((await say('m:opus')).drop).toContain('ModelMancer only watches')
  await mancer($, 'off')
  expect((await say('m:opus')).drop).toContain('ModelMancer is off')
  await mancer($, 'on')
  expect((await say('m:opus')).drop).toBe('ModelMancer: Opus from your next message on, until m:auto.')
  expect((await say('m:sonnet m:high')).drop).toBe('ModelMancer: Sonnet, high effort from your next message on, until m:auto.')
  expect((await say('m:auto')).drop).toBe('ModelMancer: it chooses the model and effort again.')
  expect((await say('m:observe')).drop).toContain('ModelMancer is watching for this session')
  expect((await say('m:good')).drop).toBe('ModelMancer: there is no task yet to rate.')
  // With words after it, and an empty message (an image alone): sent on.
  expect((await say('m:opus add a retry to the http client')).text).toBe('add a retry to the http client')
  expect((await say('')).drop).toBeUndefined()
})

test('/mancer week last is last week; another word is named', async ($, on) => {
  engine(on)
  await start($)
  expect(await mancer($, 'week last')).toContain('No finished tasks last week.')
  expect(await mancer($, 'week lsat')).toBe('"lsat" is not a week. Did you mean last? Use /mancer week, or /mancer week last for all of last week.')
})

test('the first session on a computer gets the welcome once; later sessions do not', async ($, on) => {
  const w = engine(on)
  let stored: any
  on('store.get', (_: any, e: any) => (e.isVersioned ? { value: e.key === 'persisted' ? stored : undefined, version: 1 } : { value: e.key === 'persisted' ? stored : undefined }))
  on('store.set', (_: any, e: any): any => {
    if (e.key === 'persisted') stored = JSON.parse(JSON.stringify(e.value))
    return { value: e.ifVersion === undefined ? undefined : { isSet: true, version: 1 } }
  })
  await start($)
  const welcome = w.toasts.filter((t) => t.startsWith('ModelMancer is watching:'))
  expect(welcome).toHaveLength(1)
  expect(welcome[0]).toContain('changes nothing yet. /mancer on lets it pick.')
  await $.session.end({ reason: 'prompt_input_exit' } as any)
  expect(stored.welcomed).toBe(true)
  await start($)
  expect(w.toasts.filter((t) => t.startsWith('ModelMancer is watching:'))).toHaveLength(1)
})

test('observe-mode notes say what ModelMancer would do; on-mode notes what it did', () => {
  expect(changeNote({ mode: 'observe' }, 'npm test failed again', 'more effort (Opus high)', 'add effort (Opus high)')).toBe('ModelMancer (watching): npm test failed again; it would add effort (Opus high). /mancer on lets it.')
  expect(changeNote({ mode: 'on' }, 'npm test failed again', 'more effort (Opus high)', 'add effort (Opus high)')).toBe('ModelMancer: npm test failed again → more effort (Opus high)')
})

test('a model ModelMancer does not know: nothing is changed, and the status line says so', { options: { mode: 'on' } }, async ($, on) => {
  const lines: string[] = []
  const sent: string[] = []
  on('session.start', (_: any, e: any) => ({ cwd: e.cwd }))
  on('prompt.submit', (_: any, e: any) => ({ text: e.text }))
  on('ui.status', (_: any, e: any) => (lines.push(String(e.text ?? e)), { value: undefined }) as any)
  on('turn.step', async function* (_: any, e: any) {
    sent.push(`${e.model} ${e.effort}`)
    return { turnId: e.turnId, index: e.index, answer: '', toolUses: [], stopReason: 'end_turn', usage: { input_tokens: 20, output_tokens: 8, cache_read_input_tokens: 0, cache_creation_input_tokens: 0, model: e.model } }
  })
  await start($)
  await $.prompt.submit({ text: 'add a database migration for the orders table' } as any)
  for (const model of ['gpt-5', 'claude-opus-5-5']) {
    const s = $.turn.step({ turnId: model, index: 0, model, effort: 'medium', messageCount: 1 } as any)
    for await (const _ of s) {
      // drain
    }
    await $.prompt.submit({ text: 'continue' } as any)
    if (model === 'gpt-5') expect(lines.at(-1)).toContain("not changing gpt-5 · ModelMancer doesn't know this model")
    else expect(lines.at(-1)).toContain('Opus')
  }
  expect(sent[0]).toBe('gpt-5 medium')
})
