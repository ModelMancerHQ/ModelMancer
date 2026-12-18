// The questions in the row above the prompt: switch ModelMancer on, how the last task went, share
// counts, read new tasks with a small model.

import { countNudge, CONSENT_TEXT, CONSENT_VERSION, SHARE_LEAD, SHARE_LEAD_SHORT, SHARE_TEAM_LEAD } from '../core/community'
import type { FeedbackReason } from '../core/learn'
import { feedbackThanks, giveFeedback, type Mode, observeNudge, onCompact, SHORTEN_KEEP, type Task, watchedSummary } from '../core/session'
import { cap, change, consentCurrent, type Ctx, MAX_ERRORS, now, wantsToShare } from './context'
import { readingTier } from './reading'

/** The person chose a mode: the observe nudge stops for the session, and for good after observe or off. */
export function modeChosen(c: Ctx, kinds: readonly string[]) {
  if (!kinds.some((k) => k === 'on' || k === 'off' || k === 'observe')) return
  c.modeTouched = true
  if (kinds.some((k) => k === 'off' || k === 'observe') && !c.persisted.observeNudge.optedOut) {
    change(c, (p) => ({ ...p, observeNudge: { ...p.observeNudge, optedOut: true } }))
    c.dirty = true
  }
}

/**
 * Observing because of the setting (not a choice this session, not a step-back), with enough watched
 * tasks that would have gone differently: the turn-on question is armed for the row above the prompt.
 * It counts as asked once shown, within the nudge's limits (three times at most, a day apart).
 */
export function maybeObserveNudge(c: Ctx) {
  if (c.opt.mode !== 'observe' || c.s.mode !== 'observe' || c.modeTouched || !c.interactive) return
  if (c.turnOnRow.armed || c.turnOnRow.done) return
  if (observeNudge(c.persisted.watched, c.persisted.observeNudge, now())) c.turnOnRow = { ...c.turnOnRow, armed: true }
}

export const TURN_ON_NO = 'ModelMancer keeps watching and will not ask again. /mancer on lets it pick any time.'




/** The conversation was shortened, whoever asked for it. */
export function compacted(c: Ctx) {
  c.s = onCompact(c.s)
  c.shortenRow = { ...c.shortenRow, armed: false }
  c.contextAdvisedAt = 0
  if (c.policy === 'context') c.policy = 'unchecked' // a policy sent as context may be summarized away
}


export type Kept = 'kept' | 'locked' | 'not kept'


const MODE_NOW: Record<'on' | 'observe' | 'off', string> = {
  on: 'ModelMancer is on: it picks the model and effort for each task. Start a message with m:opus, m:sonnet or m:high to choose yourself; that stays until m:auto.',
  observe: 'ModelMancer is watching: the status line shows what it would pick, and nothing is changed. /mancer on lets it pick.',
  off: 'ModelMancer is off: your own model and effort run, and nothing is shown. /mancer on or /mancer observe brings it back.',
}

export function modeReply(mode: 'on' | 'observe' | 'off', kept: Kept): string {
  const tail = kept === 'kept' ? 'New sessions keep this.' : kept === 'locked' ? "This lasts for this session: your organization's settings choose the mode for new sessions." : `This lasts for this session; to keep it, set mode to ${mode} in /config under ModelMancer.`
  return `${MODE_NOW[mode]} ${tail}`
}



// The 👍/👎 row above the prompt: one row, only for tasks of real size, gone at the next message,
// and asked less often when it keeps being passed over.

/** A task worth asking about: it changed files or took a fair number of requests. */
const BAND_REQUESTS = 8

export function bandWanted(c: Ctx): Task | null {
  const t = c.s.task
  if (!t || !c.opt.feedback || !c.interactive || c.s.mode === 'off') return null
  if (c.band?.task === t.id && c.band.done) return null
  if (t.signals.feedback && !(c.band?.task === t.id && c.band.asking)) return null
  if (!t.filesChanged.length && t.usage.requests < BAND_REQUESTS) return null
  // Passed over three times in a row: from then on, every fifth task only.
  if (c.persisted.bandIgnored >= 3 && t.id % 5 !== 0) return null
  return t
}

/**
 * At each message: the row for the task it showed was either answered or passed over. Either way it
 * is not shown again for that task (once per task); a new task may get its own row.
 */
export function bandAfterPrompt(c: Ctx) {
  const b = c.band
  if (b) {
    const answered = b.done || b.asking !== null
    change(c, (p) => ({ ...p, bandIgnored: answered ? 0 : p.bandIgnored + 1 }))
    c.band = { task: b.task, asking: null, done: true }
    c.dirty = true
  }
  // The sharing row too is gone at the next message once it was seen: passed over, asked again in a week at most.
  if (c.shareRow.shown) c.shareRow = { ...c.shareRow, moment: false, done: true }
  if (c.turnOnRow.shown) c.turnOnRow = { ...c.turnOnRow, done: true }
  if (c.readRow.shown) c.readRow = { ...c.readRow, done: true }
  if (c.shortenRow.shown) c.shortenRow = { ...c.shortenRow, done: true }
}


// The sharing question: a row above the prompt with three buttons, never a prompt that blocks work.
// Not in the first week or before 15 real tasks; at a good moment (after a 👍 or the weekly note);
// shown at most twice, a week apart, and never again after a no. A team that asks its members
// (through ModelMancer Pro) may have it asked sooner, with the team's ask named; each person still
// answers for themselves. Nothing is sent before a yes to the current wording (CONSENT_TEXT, shown
// in full one press away).

const SHARE_MIN_TASKS = 15

const SHARE_MIN_DAYS = 7

const SHARE_MAX_SHOWN = 2

const DAY = 86400_000

export const SHARE_THANKS =
  'Thank you. ModelMancer shares its anonymous weekly counts from now on (exactly what: /mancer share preview). Your past weeks can be shared once too: /mancer replay share preview shows them, /mancer replay share send sends them. Turn off any time: /mancer share off.'

export const SHARE_NO = 'Sharing stays off, and nothing is sent. ModelMancer will not ask again; /mancer share on changes your mind any time.'

/** Why the question is due now, or null: the wording changed since a yes, or a first ask. */
export function shareDue(c: Ctx): { again: boolean; team: boolean } | null {
  const cm = c.persisted.community
  if (c.opt.community === 'off' || !c.interactive) return null
  // A yes to an older wording (or the setting "share" with no yes yet): asked once, the same way;
  // nothing is sent meanwhile. "Again" only for a person who agreed to an older wording.
  // Once drawn in this session, it stays until answered or the next message (shown is counted once).
  const here = c.shareRow.shown
  if (wantsToShare(c) && !consentCurrent(c) && (here || cm.askedVersion < CONSENT_VERSION)) return { again: cm.version > 0, team: false }
  if (c.opt.community !== 'ask' || cm.consent !== 'unasked') return null
  if (!here && (cm.shown >= SHARE_MAX_SHOWN || (cm.shown && now() - cm.shownAt < SHARE_MIN_DAYS * DAY))) return null
  if (c.teamAsks?.sharing) return { again: false, team: true }
  const real = c.persisted.receipts.filter((r) => !r.short)
  if (real.length < SHARE_MIN_TASKS) return null
  const first = Math.min(...c.persisted.receipts.map((r) => r.startedAt))
  if (now() - first < SHARE_MIN_DAYS * DAY) return null
  return { again: false, team: false }
}


/** A good moment to ask (a 👍, the weekly note, a team's ask): the row may show when the person is idle. */
export function shareMoment(c: Ctx) {
  if (!c.shareRow.done && !c.shareRow.shown) c.shareRow = { ...c.shareRow, moment: true }
}

