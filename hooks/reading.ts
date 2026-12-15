// Reading each new task with a small model (core/second.ts), only after a yes.

import { ownWords } from '../core/classify'
import { MODEL_IDS, type Tier } from '../core/models'
import { merge, parseOpinion, promptFor, SECOND_OPINION_DEFAULTS, shouldAsk, SYSTEM } from '../core/second'
import { applyRead } from '../core/session'
import { cap, change, type Ctx, env, log } from './context'
import { fromStored, readStore, save } from './stored'

// Reading each new task with a small model (core/second.ts): only after a yes. The question comes once,
// in the row above the prompt, after the words alone left the kind of work open in a few tasks.

/** Where a prompt of the person's own comes from: the prompt box, a phone or web client, or the app that runs the session. */
export const FROM_PERSON: readonly string[] = ['composer', 'bridge', 'sdk']

/** Messages the session sends itself: background work that finished, a helper's or an observer's report. The task goes on. */
export const AUTOMATIC: readonly string[] = ['task-notification', 'peer-send-message', 'observer', 'observer-activity']

/** New tasks the words did not settle before the question is worth asking. */
const UNSURE_TASKS = 3

export const readingOn = (c: Ctx): boolean => c.persisted.reading === 'yes' || (c.opt.secondOpinion && c.persisted.reading !== 'no')

export const readingTier = (c: Ctx): Tier | null => (MODEL_IDS[c.provider].haiku ? 'haiku' : MODEL_IDS[c.provider].sonnet ? 'sonnet' : null)

/** A new task: counts it when its words left the kind of work open. */
export function noteUnsure(c: Ctx) {
  const r = c.s.task?.read
  if (r && (r.confidence < SECOND_OPINION_DEFAULTS.threshold || r.reasons[0] === 'everyday work')) c.readRow = { ...c.readRow, unsure: c.readRow.unsure + 1 }
}

export const readRowDue = (c: Ctx): boolean =>
  !c.readRow.done && c.s.mode === 'on' && c.interactive && !readingOn(c) && (c.readRow.shown || (c.persisted.reading === 'unasked' && c.readRow.unsure >= UNSURE_TASKS)) && !!readingTier(c)

export const READING_COMMAND = '/mancer reading on|off changes it any time.'

export async function chooseReading($: any, c: Ctx, yes: boolean): Promise<string> {
  change(c, (p) => ({ ...p, reading: yes ? 'yes' : 'no' }))
  c.readRow = { ...c.readRow, done: true }
  await save($, c)
  return yes ? `ModelMancer: ${cap(readingTier(c) ?? 'haiku')} reads each new task from now on. ${READING_COMMAND}` : `ModelMancer: it keeps reading tasks by their words alone. ${READING_COMMAND}`
}

/** After a yes: asks a small model what kind of work a new task is. */
export async function secondOpinion($: any, c: Ctx, text: string) {
  const t = c.s.task
  const own = ownWords(text)
  if (!t || !shouldAsk(t.read, own, c.secondCalls, { ...SECOND_OPINION_DEFAULTS, enabled: readingOn(c) && c.s.mode === 'on' })) return
  const tier = readingTier(c)
  const model = tier && MODEL_IDS[c.provider][tier]
  if (!model) return
  // Another session may have said no since this one started.
  const held = fromStored((await readStore($).catch(() => null))?.value)
  if (held?.reading === 'no' && !c.changes.length) {
    c.persisted = { ...c.persisted, reading: 'no' }
    return
  }
  c.secondCalls++
  c.secondStats.asked++
  // Time limit: abort the call after the timeout; the timer itself is cancelled once the call ends.
  const stop = new AbortController()
  const timer = new AbortController()
  void $.clock.sleep(SECOND_OPINION_DEFAULTS.timeoutMs, { signal: timer.signal }).then(() => stop.abort()).catch(() => {})
  let why = ''
  const r = await $.model.complete({ model, system: SYSTEM, prompt: promptFor(own), maxTokens: 300, effort: 'low' }, { signal: stop.signal }).catch((err: unknown) => {
    why = String((err as Error)?.message ?? err).slice(0, 120)
    return null
  })
  timer.abort()
  const o = r?.isAnswered ? parseOpinion(r.text) : null
  if (!o) {
    c.secondStats.failed++
    log(c, 'second', `no usable answer: ${why || r?.reason || 'unparseable reply'}`)
    return
  }
  // Another task began while the answer was on its way: it says nothing about that one.
  if (c.s.task?.id !== t.id) return
  if (o.category !== t.category) c.secondStats.changed++
  c.s = applyRead(c.s, merge(t.read, o, own), env(c))
  log(c, 'second', `${t.category} (${t.read.confidence}) → ${o.category}${o.sensitive ? ', sensitive' : ''}`)
}
