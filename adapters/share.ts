// Community sharing from the command line: for people who use the other coding tools (OpenCode,
// Gemini CLI, the proxy) and maybe never Claude Code. Opt-in only, with the Claude Code plugin's rules
// (core/community.ts): nothing is sent before `modelmancer share on` to the current consent wording;
// at most once per ISO week; format 3, capped and noised on this machine; labels and numbers only,
// never text, paths, names or hashes.
//
// One install per machine (core/install.ts): the install id, the command line's answer and who sent
// each week live in ~/.modelmancer/community.json, which the Claude Code plugin reads and writes too.
// A week the plugin has sent is skipped here, and the plugin skips a week sent from here.
//
// What is read: ~/.modelmancer/outcomes.json (what every tool recorded), the adapters' receipts
// (<tool>-receipts.jsonl: opencode, gemini-cli, proxy) and the picks `modelmancer route` counted
// (route-picks.json, core/picks.ts; kept only while sharing is on), only their last 7 days.
//
// Without I/O: the files come through ShareIO (adapters/store.ts shareIO on Node), so tests drive it in memory.

import { type Contribution, COMMUNITY_URL, CONSENT_TEXT, CONSENT_VERSION, hasCounts, isoWeek, previewText, SHARE_LEAD, SHARE_TEAM_LEAD, toolContribution, type ToolReceipt } from '../core/community'
import { localDate } from '../core/words'
import { DATA_AS_OF } from '../core/models'
import { validOutcomes } from '../core/providers'
import { RELEASE } from '../core/release'
import { parsePicks, PICKS_FILE, recordPick, type RoutePick, type RoutePicks, weekPicks } from '../core/picks'
import { claimWeek, ASK_FILE, cliSharing, heldNo, readSharedText, releaseWeek, SHARED_FILE, type SharedCommunity, setCliConsent, weekFree, withInstall } from '../core/install'

/** The release these counts come from (core/release.ts, as .claude-plugin/plugin.json). */
export const SHARE_VERSION = RELEASE
/** The adapters whose receipts are read. */
export const RECEIPT_TOOLS = ['opencode', 'gemini-cli', 'proxy'] as const
const WEEK_MS = 7 * 86400_000

/** The files sharing reads and writes, by name, under ~/.modelmancer. */
export interface ShareIO {
  /** A file's text (the end of it for receipts), or null when missing or unreadable. */
  read(name: string): string | null
  /** Writes a file whole, owner only. */
  write(name: string, text: string): void
  /** A new random install id. */
  newId(): string
  /** Runs a read-change-write with no other tool or command in between (adapters/store.ts locked). */
  locked?<T>(name: string, f: () => T): T
}

const alone = <T>(io: ShareIO, name: string, f: () => T): T => (io.locked ? io.locked(name, f) : f())

export type Fetch = (url: string, init: { method: string; headers: Record<string, string>; body: string }) => Promise<{ ok: boolean }>

/** The shared file, parsed; a missing or broken file is an empty one. */
export function readShared(io: ShareIO): SharedCommunity {
  return heldNo(readSharedText(io.read(SHARED_FILE)).shared, io.read(ASK_FILE))
}

/**
 * Changes the shared file as it is at that moment (null: leaves it alone), so an answer given meanwhile,
 * `modelmancer share off` above all, is never written over with an older one. The state after it.
 */
function changeShared(io: ShareIO, f: (s: SharedCommunity) => SharedCommunity | null): SharedCommunity {
  return alone(io, 'community', () => {
    const s = readShared(io)
    const next = f(s)
    if (next) io.write(SHARED_FILE, `${JSON.stringify(next)}\n`)
    return next ?? s
  })
}

/** The shared state with an install id: the one already there (another sender's, adopted), or a new random one, written now. */
export function ensureInstall(io: ShareIO): SharedCommunity {
  return changeShared(io, (s) => {
    const r = withInstall(s, s.install ?? io.newId())
    return r.changed ? r.shared : null
  })
}

/** The adapters' receipts that ended in the last 7 days. Lines that are not receipts are skipped. */
export function readToolReceipts(io: ShareIO, now: number): ToolReceipt[] {
  const out: ToolReceipt[] = []
  for (const tool of RECEIPT_TOOLS) {
    const text = io.read(`${tool}-receipts.jsonl`)
    if (!text) continue
    for (const line of text.split('\n')) {
      if (!line.trim()) continue
      try {
        const r = JSON.parse(line) as ToolReceipt
        if (r && typeof r === 'object' && typeof r.endedAt === 'number' && r.endedAt > now - WEEK_MS && r.endedAt <= now) out.push({ ...r, tool: typeof r.tool === 'string' ? r.tool : tool })
      } catch {
        // a cut line: skipped
      }
    }
  }
  return out
}

function readOutcomesFrom(io: ShareIO) {
  try {
    const x = JSON.parse(io.read('outcomes.json') ?? 'null')
    return validOutcomes(x) ? x : null
  } catch {
    return null
  }
}

/** The route picks counted on this machine; a missing or broken file has none. */
export function readPicks(io: ShareIO): RoutePicks {
  try {
    return parsePicks(JSON.parse(io.read(PICKS_FILE) ?? 'null'))
  } catch {
    return parsePicks(null)
  }
}

/**
 * Counts one `modelmancer route` pick, only while the command line shares (`modelmancer share on`):
 * an install that never shares writes no file. Small and synchronous; never throws. True when counted.
 */
export function recordRoutePick(io: ShareIO, pick: RoutePick | null, now: number): boolean {
  try {
    if (!pick || !cliSharing(readShared(io))) return false
    alone(io, 'route-picks', () => io.write(PICKS_FILE, `${JSON.stringify(recordPick(readPicks(io), pick, now))}\n`))
    return true
  } catch {
    return false
  }
}

/** What a preview shows for the install id before there is one: it is made only when sharing is turned on. */
export const INSTALL_PLACEHOLDER = '<created when you turn sharing on>'

/**
 * The exact body the command line would send this week, with the install id it would carry; before
 * there is one, `placeholder` stands in (a preview), else a new random one (a send).
 */
export function shareBody(io: ShareIO, s: SharedCommunity, now: number, rand: () => number = Math.random, placeholder: string | null = null): Contribution {
  // A preview before the yes shows the consent version it would carry, as in the plugin.
  const consent = Math.max(s.cli.version, CONSENT_VERSION)
  return toolContribution({ install: s.install ?? placeholder ?? io.newId(), week: isoWeek(now), version: SHARE_VERSION, data: DATA_AS_OF, consent, outcomes: readOutcomesFrom(io), receipts: readToolReceipts(io, now), picks: weekPicks(readPicks(io), now), now }, rand)
}

export type ShareResult = 'off' | 'tried' | 'taken' | 'empty' | 'sent' | 'failed'

/**
 * Where the Claude Code plugin sent last week, it sends this week too, with these tools' counts in it
 * (the command line's yes given): the command line leaves it Monday to Wednesday (UTC), so one send
 * carries both. Later in the week, or after a week without the plugin, it sends itself.
 */
export function pluginFirst(s: SharedCommunity, now: number): boolean {
  const day = (new Date(now).getUTCDay() + 6) % 7
  return day < 3 && s.sent[isoWeek(now - WEEK_MS)] === 'claude-code'
}

/**
 * Sends this week's counts when the command line shares and nobody sent this week yet. Never throws;
 * a network failure is silent, gives the week back and is tried again the next week. The week is
 * claimed in the shared file just before sending, so the Claude Code plugin skips it meanwhile.
 */
export async function maybeShare(io: ShareIO, send: Fetch, now: number, rand: () => number = Math.random): Promise<ShareResult> {
  try {
    const week = isoWeek(now)
    let s = readShared(io)
    if (!cliSharing(s) || !COMMUNITY_URL) return 'off'
    if (s.cliTried === week) return 'tried'
    if (!weekFree(s, week) || pluginFirst(s, now)) return 'taken'
    s = ensureInstall(io)
    const body = shareBody(io, s, now, rand)
    if (!hasCounts(body)) {
      changeShared(io, (x) => ({ ...x, cliTried: week }))
      return 'empty'
    }
    // The last look before sending: the answer, the week and the install id as they are now.
    let mine = false
    const at = changeShared(io, (x) => {
      mine = cliSharing(x) && weekFree(x, week) && x.cliTried !== week && x.install === body.install
      return mine ? claimWeek({ ...x, cliTried: week }, week, 'cli') : null
    })
    if (!mine) return cliSharing(at) ? 'taken' : 'off'
    const res = await send(COMMUNITY_URL, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).catch(() => null)
    if (res?.ok) return 'sent'
    // Give back only this sender's claim.
    changeShared(io, (x) => ({ ...releaseWeek(x, week, 'cli'), cliTried: week }))
    return 'failed'
  } catch {
    return 'failed'
  }
}

// ---------------------------------------------------------------------------------------------
// The sharing question inside OpenCode, Gemini CLI, the proxy and modelmancer route, with the Claude
// Code plugin's timing: never in a tool's first session, only after ASK_AFTER real (not short) finished
// tasks and ASK_DAYS days since the first, asked again at most once a week later if not answered,
// never after a no. A team that asks its members (an add-on's setTeamAsks) may have it asked from the
// first session; a no stays a no. Asked is remembered only once it was really shown (markAsked).

/** Real finished tasks before the tools ask about sharing, as Claude Code asks after 15. */
export const ASK_AFTER = 15
/** Days since the first real task before the tools ask. */
export const ASK_DAYS = 7
/** How many times the question is asked at most, a week apart, when it is not answered. */
export const ASK_TIMES = 2
export { ASK_FILE }

export interface AskMemory {
  times: number
  lastAt: number
  /** When `modelmancer share on` was last said (for the status line). */
  onAt?: number
  /** `modelmancer share off` was said last (core/install.ts heldNo). */
  off?: true
}

export function readAsk(io: ShareIO): AskMemory {
  try {
    const x = JSON.parse(io.read(ASK_FILE) ?? 'null')
    const n = (v: unknown, max: number) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.min(Math.floor(v), max) : 0)
    const onAt = n(x?.onAt, 1e15)
    return { times: n(x?.times, 99), lastAt: n(x?.lastAt, 1e15), ...(onAt ? { onAt } : {}), ...(x?.off === true ? { off: true as const } : {}) }
  } catch {
    return { times: 0, lastAt: 0 }
  }
}

function writeAsk(io: ShareIO, m: AskMemory): void {
  io.write(ASK_FILE, `${JSON.stringify(m)}\n`)
}

/** The tools' real finished tasks (short turns left out): how many, and when the first one ended. */
export interface RealTasks {
  count: number
  firstAt: number | null
}

/** What the question needs: the real tasks, when this tool's session began, and whether a team asks its members. */
export interface AskInput extends RealTasks {
  sessionStart: number
  teamAsks?: boolean
}

export const SHARE_ANSWERS = 'Yes: modelmancer share on · No: modelmancer share off · See what\'s sent: modelmancer share preview'

/**
 * The sharing question, or null when it is not time: the text and `shown()`, to call once it was
 * really put on the person's screen (only then is it remembered as asked). Also asked once more when
 * the wording changed after a yes (nothing is sent under an older yes).
 */
export function shareQuestion(io: ShareIO, x: AskInput, now: number): { text: string; shown(): void } | null {
  const s = readShared(io)
  const m = readAsk(io)
  const unasked = s.cli.consent === 'unasked'
  const team = !!x.teamAsks && unasked && m.times === 0
  const ready = x.count >= ASK_AFTER && x.firstAt !== null && now - x.firstAt >= ASK_DAYS * 86400_000 && x.firstAt < x.sessionStart
  const first = unasked && m.times === 0 && ready
  const later = unasked && m.times > 0 && m.times < ASK_TIMES && now - m.lastAt >= 7 * 86400_000 && ready
  const again = s.cli.consent === 'yes' && s.cli.version < CONSENT_VERSION && s.cli.asked < CONSENT_VERSION
  if (!team && !first && !later && !again) return null
  const text = `ModelMancer: ${again ? 'the wording of sharing has changed, so nothing is sent until you say yes again. ' : ''}${team || (x.teamAsks && unasked) ? SHARE_TEAM_LEAD : ''}${SHARE_LEAD} ${SHARE_ANSWERS}`
  return { text, shown: () => markAsked(io, now) }
}

/** The sharing question was put on the person's screen: remembered (an unanswered one counts toward ASK_TIMES). */
export function markAsked(io: ShareIO, now: number): void {
  try {
    const s = changeShared(io, (x) => ({ ...x, cli: { ...x.cli, asked: CONSENT_VERSION } }))
    if (s.cli.consent === 'unasked') {
      const m = readAsk(io)
      writeAsk(io, { ...m, times: m.times + 1, lastAt: now })
    }
  } catch {
    // asked again next time then
  }
}

/** The command line's own answer, as an add-on reads it (shareAnswer). */
export function shareAnswer(io: ShareIO): 'yes' | 'no' | 'unasked' {
  try {
    return readShared(io).cli.consent
  } catch {
    return 'unasked'
  }
}

/** The preview as a terminal shows it: no markdown fences, the command line's own commands. */
function terminalPreview(text: string): string {
  return text.replace('```json\n', '').replace(/\n```(\n|$)/, '$1').replace('/mancer share preview', 'modelmancer share preview').replace('the plan you stated with /mancer plan', 'the plan you stated with modelmancer plan, or /mancer plan in Claude Code')
}

/** `modelmancer share [on|off|preview]`: the answer to print. Nothing is sent from here. */
export function shareCommand(io: ShareIO, what: 'status' | 'on' | 'off' | 'preview', now: number, rand: () => number = Math.random): string {
  if (what === 'on' || what === 'off') {
    if (what === 'on') ensureInstall(io)
    try {
      const { times, lastAt } = readAsk(io)
      writeAsk(io, what === 'on' ? { times, lastAt, onAt: now } : { times, lastAt, off: true })
    } catch {
      // the status then shows no date
    }
    changeShared(io, (s) => setCliConsent(s, what === 'on'))
    return what === 'on'
      ? 'Thank you. ModelMancer will share its weekly counts from OpenCode, Gemini CLI, the proxy and modelmancer route (the picks it gives for any tool, such as Antigravity or Kiro), at most once a week. See exactly what is sent: modelmancer share preview. Turn it off any time: modelmancer share off.'
      : 'Sharing from the command line is off. Nothing is sent.'
  }
  const s = readShared(io)
  const preview = terminalPreview(previewText(shareBody(io, s, now, rand, INSTALL_PLACEHOLDER)))
  if (what === 'preview') return preview
  const on = cliSharing(s)
  const onAt = readAsk(io).onAt
  const state = on
    ? `on${onAt ? ` (since ${localDate(onAt)})` : ''}.`
    : s.cli.consent === 'yes'
      ? 'off: the wording changed since your yes, so nothing is sent until you say yes again.'
      : s.cli.consent === 'no'
        ? 'off (you said no).'
        : "off (you haven't answered yet)."
  const sentBy = s.sent[isoWeek(now)]
  return [
    `Community sharing from the command line: ${state}`,
    `Install id (for deletion requests): ${s.install ?? 'none yet (one is created when you turn sharing on)'}`,
    ...(sentBy ? [`This week's counts were sent by ${sentBy === 'cli' ? 'the command line' : 'the Claude Code plugin'}.`] : []),
    '',
    CONSENT_TEXT.replace('/mancer share preview', 'modelmancer share preview'),
    '',
    preview,
    '',
    on ? 'Turn off: modelmancer share off' : SHARE_ANSWERS,
  ].join('\n')
}
