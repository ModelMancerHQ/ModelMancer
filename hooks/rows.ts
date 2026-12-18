// The questions in the row above the prompt: switch ModelMancer on, how the last task went, share
// counts, read new tasks with a small model.

import { countNudge, CONSENT_TEXT, CONSENT_VERSION, SHARE_LEAD, SHARE_LEAD_SHORT, SHARE_TEAM_LEAD } from '../core/community'
import type { FeedbackReason } from '../core/learn'
import { feedbackThanks, giveFeedback, type Mode, observeNudge, onCompact, SHORTEN_KEEP, type Task, watchedSummary } from '../core/session'
import { cap, change, consentCurrent, type Ctx, MAX_ERRORS, now, wantsToShare } from './context'
import { show, toast } from './notices'
import { chooseReading, readingTier } from './reading'
import { save } from './stored'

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

const TURN_ON_NO = 'ModelMancer keeps watching and will not ask again. /mancer on lets it pick any time.'

/** The row: what watching found, Turn on (kept for new sessions, chooseMode) and Keep watching (never asked again). */
export function turnOnRow($: any, c: Ctx, e: any, narrow: boolean) {
  const { Box, Button, Text } = $.ui.resolve(e)
  if (!c.turnOnRow.shown) {
    const at = now()
    c.turnOnRow = { ...c.turnOnRow, shown: true }
    change(c, (p) => ({ ...p, observeNudge: { ...p.observeNudge, shown: p.observeNudge.shown + 1, lastAt: at } }))
    c.dirty = true
  }
  const w = c.persisted.watched
  const text = narrow ? `would have picked differently in ${w.lighter + w.more} of ${w.tasks} tasks. Let it pick?` : `has ${watchedSummary(w)}. Let it pick, now and in new sessions?`
  const press = (yes: boolean) => () => {
    c.turnOnRow = { ...c.turnOnRow, done: true }
    const said = yes ? chooseMode($, c, 'on') : keepWatching($, c)
    void said.then((t) => toast($, c, t, true)).catch(() => {})
    $.ui.invalidate('ui.render')
  }
  return (h as any)(Box, { flexDirection: 'column' },
    h(Text, { dimColor: true }, `ModelMancer ${text}`),
    (h as any)(Box, null,
      h(Button, { key: 'on', label: 'Turn on', onPress: press(true) }),
      h(Button, { key: 'watch', label: 'Keep watching', onPress: press(false) }),
    ),
  )
}

async function keepWatching($: any, c: Ctx): Promise<string> {
  modeChosen(c, ['observe'])
  await save($, c)
  return TURN_ON_NO
}

/**
 * A long conversation, asked about between two tasks: one press shortens it to a summary (the engine's
 * own compaction, told what to keep). Passed over three times in a row, it stays away for a week
 * (core/session.ts nudgeAfterTask, freshNudge).
 */
export function shortenRow($: any, c: Ctx, e: any, narrow: boolean) {
  const { Box, Button, Text } = $.ui.resolve(e)
  if (!c.shortenRow.shown) {
    const at = now()
    c.shortenRow = { ...c.shortenRow, shown: true }
    c.contextAdvisedAt = c.s.contextTokens
    change(c, (p) => ({ ...p, nudge: { ...p.nudge, lastAt: at, pending: true }, features: countNudge(p.features, 'shown') }))
    c.dirty = true
  }
  const k = `${Math.round(c.s.contextTokens / 1000)}k tokens`
  const text = narrow ? `this conversation is ${k}, reread at every request. Shorten it to a summary?` : `this conversation is ${k}, and every request rereads it. Shorten it to a summary of the goal, what is done, decisions and next steps? Best before something new.`
  const press = (yes: boolean) => () => {
    c.shortenRow = { ...c.shortenRow, done: true }
    if (yes) void shorten($, c).then((t) => toast($, c, t, true)).catch(() => {})
    $.ui.invalidate('ui.render')
  }
  return (h as any)(Box, { flexDirection: 'column' },
    h(Text, { dimColor: true }, `ModelMancer · ${text}`),
    (h as any)(Box, null,
      h(Button, { key: 'shorten', label: 'Shorten it', onPress: press(true) }),
      h(Button, { key: 'later', label: 'Not now', onPress: press(false) }),
    ),
  )
}

/** The conversation was shortened, whoever asked for it. */
export function compacted(c: Ctx) {
  c.s = onCompact(c.s)
  c.shortenRow = { ...c.shortenRow, armed: false }
  c.contextAdvisedAt = 0
  if (c.policy === 'context') c.policy = 'unchecked' // a policy sent as context may be summarized away
}

async function shorten($: any, c: Ctx): Promise<string> {
  const could = 'ModelMancer: the conversation could not be shortened just now; /compact does the same.'
  let r: any
  try {
    r = await $.session.compact({ instructions: SHORTEN_KEEP })
  } catch {
    // The desktop app and other programs that run Claude Code take it as the command only.
    try {
      r = (await $.command.run({ command: 'compact', args: SHORTEN_KEEP })) ?? {}
    } catch {
      return could
    }
  }
  if (!r || r.skip) return could
  // Claude Code does not tell a plugin of what the plugin itself started.
  compacted(c)
  // The command answers with words only when it has something to say, such as why it did nothing.
  if (typeof r.text === 'string' && r.text.trim()) return `ModelMancer: /compact answered: ${r.text.trim().slice(0, 200)}`
  change(c, (p) => ({ ...p, nudge: { ...p.nudge, pending: false, ignored: 0 }, features: countNudge(p.features, 'followed') }))
  c.dirty = true
  const size = typeof r.tokensBefore === 'number' && typeof r.tokensAfter === 'number' ? ` from ${Math.round(r.tokensBefore / 1000)}k to ${Math.round(r.tokensAfter / 1000)}k tokens` : ''
  return `ModelMancer: the conversation is shorter now${size}.`
}

type Kept = 'kept' | 'locked' | 'not kept'

/**
 * Keeps a mode for new sessions in the plugin's own mode setting (its /config row), as if the person
 * set it there. 'locked': a trusted source (managed settings) owns the row; 'not kept': no row here or
 * the change was refused. The engine may reload the module with the new options afterwards.
 */
export async function keepMode($: any, mode: Mode): Promise<Kept> {
  try {
    const rows: any[] = await $.config.list()
    // The row's key is fixed text (<plugin>.<field>), so the directory can read which setting this writes.
    const row = rows.find((r) => r?.key === 'modelmancer.mode' && String(r?.provider?.plugin ?? '').split('@')[0] === 'modelmancer')
    if (!row) return 'not kept'
    if (row.isLocked) return 'locked'
    if (row.value === mode) return 'kept'
    const r = await $.config.set({ key: 'modelmancer.mode', value: mode })
    return r?.deny ? 'not kept' : 'kept'
  } catch {
    return 'not kept'
  }
}

const MODE_NOW: Record<'on' | 'observe' | 'off', string> = {
  on: 'ModelMancer is on: it picks the model and effort for each task. Start a message with m:opus, m:sonnet or m:high to choose yourself; that stays until m:auto.',
  observe: 'ModelMancer is watching: the status line shows what it would pick, and nothing is changed. /mancer on lets it pick.',
  off: 'ModelMancer is off: your own model and effort run, and nothing is shown. /mancer on or /mancer observe brings it back.',
}

export function modeReply(mode: 'on' | 'observe' | 'off', kept: Kept): string {
  const tail = kept === 'kept' ? 'New sessions keep this.' : kept === 'locked' ? "This lasts for this session: your organization's settings choose the mode for new sessions." : `This lasts for this session; to keep it, set mode to ${mode} in /config under ModelMancer.`
  return `${MODE_NOW[mode]} ${tail}`
}

/** /mancer on|observe|off and the row's Turn on: this session at once, and new sessions where the setting allows. */
export async function chooseMode($: any, c: Ctx, mode: 'on' | 'observe' | 'off'): Promise<string> {
  modeChosen(c, [mode])
  c.s = { ...c.s, mode }
  if (mode !== 'off' && c.errors >= MAX_ERRORS) c.errors = 0 // an explicit choice re-arms after the error breaker
  show($, c)
  // Saved first: keeping the mode may reload the module, and what this choice changed must not be lost.
  if (c.dirty) await save($, c)
  const kept = await keepMode($, mode)
  if (kept === 'kept') c.opt = { ...c.opt, mode }
  return modeReply(mode, kept)
}

/**
 * The sharing question as a row: the summary (or, after "See what's sent", the full wording of
 * record), then three buttons. Counted as shown the first time it is drawn in a session.
 */
export function shareRow($: any, c: Ctx, e: any, due: { again: boolean; team: boolean }, narrow: boolean) {
  const { Box, Button, Text } = $.ui.resolve(e)
  if (!c.shareRow.shown) {
    const at = now()
    c.shareRow = { ...c.shareRow, shown: true }
    change(c, (p) => ({ ...p, community: { ...p.community, asked: true, askedVersion: CONSENT_VERSION, shown: p.community.shown + 1, shownAt: at } }))
    c.dirty = true
  }
  const lead = `${due.team ? SHARE_TEAM_LEAD : ''}${due.again ? 'The wording of sharing has changed, so nothing is sent until you agree to it. ' : ''}`
  const text = c.shareRow.full ? `${lead}${CONSENT_TEXT.replace(' See exactly what would be sent with /mancer share preview.', '')} The exact counts: /mancer share preview.` : `${lead}${narrow ? SHARE_LEAD_SHORT : SHARE_LEAD}`
  const answer = (yes: boolean) => () => {
    void answerShare($, c, yes).then(() => toast($, c, yes ? SHARE_THANKS : SHARE_NO, true))
    $.ui.invalidate('ui.render')
  }
  return (h as any)(Box, { flexDirection: 'column' },
    h(Text, { dimColor: true }, `ModelMancer · ${text}`),
    (h as any)(Box, null,
      h(Button, { key: 'yes', label: 'Share counts', onPress: answer(true) }),
      h(Button, { key: 'no', label: 'No thanks', onPress: answer(false) }),
      ...(c.shareRow.full ? [] : [h(Button, { key: 'see', label: "See what's sent", onPress: () => {
        c.shareRow = { ...c.shareRow, full: true }
        $.ui.invalidate('ui.render')
      } })]),
    ),
  )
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

/** A press on the row: a verdict (then, optionally, why), or a reason for it. */
export function bandPress(c: Ctx, task: number, value: 'up' | 'down', why: FeedbackReason | null, $: any) {
  if (c.s.task?.id !== task) return
  c.s = giveFeedback(c.s, value, why)
  c.band = { task, asking: why ? null : value, done: !!why }
  if (why) toast($, c, feedbackThanks(value, why))
  // A 👍 is a good moment to ask about sharing (once the row is done).
  if (value === 'up') shareMoment(c)
  c.dirty = true
  $.ui.invalidate("ui.render")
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

/** The person answered (row, /mancer share on|off): a yes is to the wording shown now; a no leaves its version. */
export async function answerShare($: any, c: Ctx, yes: boolean) {
  const at = now()
  change(c, (p) => ({ ...p, community: { ...p.community, consent: yes ? 'yes' : 'no', asked: true, answeredAt: at, ...(yes ? { version: CONSENT_VERSION, askedVersion: CONSENT_VERSION } : {}) } }))
  c.shareRow = { ...c.shareRow, done: true }
  c.dirty = true
  await save($, c)
}

/** A good moment to ask (a 👍, the weekly note, a team's ask): the row may show when the person is idle. */
export function shareMoment(c: Ctx) {
  if (!c.shareRow.done && !c.shareRow.shown) c.shareRow = { ...c.shareRow, moment: true }
}

/** The row: what it is, what is sent, what it takes. Shown in one session only; unanswered, it is not asked again. */
export function readRow($: any, c: Ctx, e: any, narrow: boolean) {
  const { Box, Button, Text } = $.ui.resolve(e)
  if (!c.readRow.shown) {
    c.readRow = { ...c.readRow, shown: true }
    change(c, (p) => ({ ...p, reading: p.reading === 'unasked' ? 'asked' : p.reading }))
    c.dirty = true
  }
  const model = cap(readingTier(c)!)
  const text = narrow
    ? `could not tell the kind of work in ${c.readRow.unsure} tasks. Let ${model} read each new task first?`
    : `could not tell the kind of work in ${c.readRow.unsure} tasks. Let ${model}, a small model, read each new task first? It gets your message (up to 1,500 characters, without code blocks, quotes and marked pastes), through your own Claude connection; usually under a second and a tiny part of your usage.`
  const press = (yes: boolean) => () => {
    void chooseReading($, c, yes).then((t) => toast($, c, t, true)).catch(() => {})
    $.ui.invalidate('ui.render')
  }
  return (h as any)(Box, { flexDirection: 'column' },
    h(Text, { dimColor: true }, `ModelMancer ${text}`),
    (h as any)(Box, null,
      h(Button, { key: 'yes', label: 'Use it', onPress: press(true) }),
      h(Button, { key: 'no', label: 'No thanks', onPress: press(false) }),
    ),
  )
}
