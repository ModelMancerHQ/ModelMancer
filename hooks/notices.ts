// What the person sees without asking: notices, the status line, the welcome, the weekly note and the
// version check.

import { isoWeek } from '../core/community'
import { DATA_AS_OF } from '../core/models'
import { showNote } from '../core/notices'
import { RELEASE as VERSION } from '../core/release'
import { weekNote, weekStart } from '../core/report'
import { applied, CACHE_SHOW_TOKENS, cacheEnds, cacheNote, costSuffix, withCacheInfo } from '../core/session'
import { fitCheck } from '../core/session-fit'
import { noticeModels } from '../core/verdict'
import { runVersionCheck, syncedCopy, trafficOff, updateNotice, type UpdatePath, VERSION_CHECK_KEY, VERSION_TIMEOUT_MS, VERSION_URL } from '../core/versioncheck'
import { welcomeNote } from '../core/words'
import { change, consentCurrent, type Ctx, env, now, wantsToShare } from './context'
import { shareMoment } from './rows'
import { readStore } from './stored'

/** Models new in the tables since the last session: one note, then /mancer verdict. The first run only takes note of them. */
export function noticeNewModels($: any, c: Ctx, quiet = false): boolean {
  const { next, note } = noticeModels(c.persisted.models, '/mancer verdict')
  if (!next || (quiet && note)) return false
  change(c, (p) => ({ ...p, models: next }))
  c.dirty = true
  if (note) toast($, c, note)
  return !!note
}

/** Why the daily version check is off, or null when it is on. */
export async function versionCheckOff($: any, c: Ctx): Promise<string | null> {
  if (!c.opt.versionCheck) return 'setting versionCheck is false'
  if (c.opt.mode === 'off') return 'ModelMancer is set to off'
  const unset = () => undefined
  if (trafficOff({ doNotTrack: await $.env.get('DO_NOT_TRACK').catch(unset), noNonessential: await $.env.get('CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC').catch(unset) })) return 'DO_NOT_TRACK or CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC is set'
  return null
}

/** At most once a day, interactive sessions only: the version number goes out, the latest comes back (core/versioncheck.ts). */
async function versionCheck($: any, c: Ctx) {
  if (!c.interactive || (await versionCheckOff($, c))) return
  await runVersionCheck(
    {
      read: () => readStore($, VERSION_CHECK_KEY),
      write: async (value, ifVersion) => (ifVersion === null ? (await $.store.set(VERSION_CHECK_KEY, value), { isSet: true, version: null }) : ((await $.store.set(VERSION_CHECK_KEY, value, { ifVersion })) as { isSet: boolean; version: number })),
      post: (body) => $.http.fetch(VERSION_URL, { method: 'POST', headers: { 'content-type': 'application/json' }, body, timeoutMs: VERSION_TIMEOUT_MS }),
      notify: (text) => toast($, c, text),
    },
    now(),
    VERSION,
    (latest, version) => updateNotice(latest, version, c.updatePath),
  )
}

/** Where this copy of ModelMancer came from, as Claude Code lists its loaded plugins: 'synced' for one added on claude.ai. */
export async function updatePathNow($: any): Promise<UpdatePath> {
  try {
    const { value } = await $.state.get({ plugin: 'engine', key: 'plugins' })
    return syncedCopy(value) ? 'synced' : 'marketplace'
  } catch {
    return 'marketplace'
  }
}

/** Old model data: said once a week at most, not at every session. */
function dataAgeNote($: any, c: Ctx): boolean {
  const ageDays = (now() - Date.parse(DATA_AS_OF)) / 86400_000
  const thisWeek = isoWeek(now())
  if (ageDays > 90 && c.persisted.dataAgeWeek !== thisWeek) {
    change(c, (p) => ({ ...p, dataAgeWeek: thisWeek }))
    c.dirty = true
    toast($, c, `ModelMancer: its model data is ${Math.round(ageDays)} days old, so newer models may be missing. ${c.updatePath === 'synced' ? 'Your copy from claude.ai updates by itself.' : '/plugin update modelmancer@modelmancer brings current data.'}`)
    return true
  }
  return false
}

/** Once a session, as soon as someone is there: the welcome, last week's note, the sharing question, the version check. */
export function greet($: any, c: Ctx) {
  if (!c.interactive || c.greeted) return
  c.greeted = true
  // The first session on this computer: one note on what it does and how to steer it.
  if (!c.persisted.welcomed) {
    change(c, (p) => ({ ...p, welcomed: true }))
    c.dirty = true
    toast($, c, welcomeNote(c.s.mode === 'on' ? 'on' : 'observe', '/mancer on', '/mancer status', c.opt.versionCheck ? '/config' : null), true)
  }
  if (c.settingsNote) toast($, c, c.settingsNote, true)
  // One notice for a file with several mistakes.
  if (c.teamWarnings.length) toast($, c, `ModelMancer: ${c.teamWarnings.slice(0, 2).join('; ')}${c.teamWarnings.length > 2 ? `; and ${c.teamWarnings.length - 2} more in .modelmancer.json` : ''}`)
  // One piece of news a session: what waits is said at the next start.
  let told = weeklyNote($, c)
  told = noticeNewModels($, c, told) || told
  if (!told) dataAgeNote($, c)
  // Sharing is wanted but waits for a yes to the current wording: ask at the first idle moment.
  if (wantsToShare(c) && !consentCurrent(c)) shareMoment(c)
  // Not awaited: the session never waits on the network.
  void versionCheck($, c).catch(() => {})
}

/** Once a week, at the first session: a line about last week (never in headless runs). */
function weeklyNote($: any, c: Ctx): boolean {
  // The person's own week, named by the day in its middle.
  const week = isoWeek(weekStart(now()) + 3.5 * 86400_000)
  if (!c.interactive || c.persisted.reportedWeek === week) return false
  const note = weekNote(c.persisted.receipts, now())
  change(c, (p) => ({ ...p, reportedWeek: week }))
  c.dirty = true
  if (note) {
    toast($, c, note)
    // A look back at the week is a good moment to ask about sharing.
    shareMoment(c)
  }
  return !!note
}

/**
 * Every notice goes through here: none in headless runs (nobody reads them), repeats dropped,
 * and only so many in ten minutes (core/notices.ts), a few more for what the person must know.
 */
export function toast($: any, c: Ctx, text: string, important = false) {
  if (!c.interactive || !text) return
  const next = showNote(c.shown, text, now(), { important })
  if (!next) return
  c.shown = next
  void Promise.resolve($.ui.toast(text)).catch(() => {})
}

export function show($: any, c: Ctx) {
  if (!c.opt.statusLine) return
  const a = applied(c.s, env(c))
  const cache = c.idle && c.opt.statusCache && c.interactive ? cacheNote(c.s, now(), c) : null
  // The desktop app cuts the line after about twenty characters: there it begins with the model.
  const line = a && (c.attached ? a.line.replace(/^this request: /, '') : a.line)
  $.ui.status(a ? line + (c.opt.statusCost ? costSuffix(fitCheck(c.s, c.persisted.fit, env(c)).usd) : '') + (cache ? ` · ${cache}` : '') : 'off')
}

/**
 * The turn ended: in a long conversation the status line says until when its cache holds, and once
 * it has run out, that. One timer, only while the person is away; the next message stops it.
 */
export async function atRest($: any, c: Ctx, last: number | null = null) {
  c.cacheTimer?.cancel()
  c.cacheTimer = null
  c.idle = true
  // Requests between turns move it too, so Claude Code's own figure is read again.
  c.s = withCacheInfo(c.s, (await $.session.usage().catch(() => null))?.promptCache)
  if (!c.idle) return
  show($, c)
  const end = cacheEnds(c.s, c)
  // `last`: the timer for this very moment fired already.
  if (!c.opt.statusLine || !c.opt.statusCache || !c.interactive || end === null || end === last || end <= now() || c.s.contextTokens < CACHE_SHOW_TOKENS) return
  c.cacheTimer = $.clock.after(end - now() + 1000, () => {
    c.cacheTimer = null
    if (c.idle) void atRest($, c, end).catch(() => {})
  })
}

/** The person wrote, or a turn runs: the cache is in use, so nothing is said about it. */
export function working(c: Ctx) {
  c.idle = false
  c.cacheTimer?.cancel()
  c.cacheTimer = null
}

function toastAll($: any, c: Ctx, notes: string[]) {
  for (const n of notes) toast($, c, n)
}
