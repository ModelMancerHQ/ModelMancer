// Reading each new task with a small model (core/second.ts), only after a yes.

import { ownWords } from '../core/classify'
import { MODEL_IDS, type Tier } from '../core/models'
import { merge, parseOpinion, promptFor, SECOND_OPINION_DEFAULTS, shouldAsk, SYSTEM } from '../core/second'
import { applyRead } from '../core/session'
import { cap, change, type Ctx, env, log } from './context'
import { fromStored } from './stored'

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


