// One install per machine for community sharing, shared by the Claude Code plugin and the command
// line (the OpenCode plugin, the Gemini CLI hook and the proxy). The community service counts installs
// for its thresholds, so one machine must never count twice, and one week must never be sent twice.
//
// The file is ~/.modelmancer/community.json (or $MODELMANCER_HOME/community.json), owner only where
// the writer can set it (adapters/share.ts; the Claude Code plugin cannot set file modes):
//
//   { "v": 1,
//     "install": "<random UUID>",                     the install id both senders use
//     "cli": { "consent": "yes", "version": 2 },      the command line's own answer (modelmancer share on|off)
//     "sent": { "2026-W50": "claude-code" },          who sent each ISO week's weekly counts
//     "cliTried": "2026-W50" }                        the week the command line last tried
//
// Whichever runs first creates the id; the other adopts it. A week one sender has sent (or claimed,
// just before sending) the other skips, so no install, week and source is ever sent twice. Only
// labels, a random id and the consent version: nothing about the person or their work.

import { type Consent, CONSENT_VERSION } from './community'

export type Sender = 'claude-code' | 'cli'
export const SENDERS: readonly Sender[] = ['claude-code', 'cli']
export const SHARED_FILE = 'community.json'
/** How many sent weeks are kept (a little over the 26 weeks the service keeps raw contributions). */
export const SENT_WEEKS_KEPT = 30

export interface SharedCommunity {
  v: 1
  install: string | null
  /**
   * The command line's answer and the consent version it agreed to (0: none); `asked`: the newest
   * wording OpenCode, Gemini CLI or the proxy asked about (0: never). The Claude Code plugin keeps its own.
   */
  cli: { consent: Consent; version: number; asked: number }
  sent: Record<string, Sender>
  /** The ISO week the command line last tried to send: a failed send is tried again the next week. */
  cliTried: string | null
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const WEEK = /^\d{4}-W\d{2}$/
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

/** Whether a value can be an install id: a UUID, nothing else. */
export const validInstall = (x: unknown): x is string => typeof x === 'string' && UUID.test(x)

export const emptyShared = (): SharedCommunity => ({ v: 1, install: null, cli: { consent: 'unasked', version: 0, asked: 0 }, sent: {}, cliTried: null })

/** The shared file as read (parsed JSON, or anything); every part that is not well formed is left out. */
export function parseShared(x: unknown): SharedCommunity {
  const out = emptyShared()
  if (!isObject(x)) return out
  if (validInstall(x.install)) out.install = x.install
  if (isObject(x.cli)) {
    const consent = x.cli.consent
    if (consent === 'yes' || consent === 'no' || consent === 'unasked') out.cli.consent = consent
    const v = x.cli.version
    if (typeof v === 'number' && Number.isFinite(v)) out.cli.version = Math.max(0, Math.min(99, Math.floor(v)))
    const a = x.cli.asked
    if (typeof a === 'number' && Number.isFinite(a)) out.cli.asked = Math.max(0, Math.min(99, Math.floor(a)))
  }
  if (isObject(x.sent)) {
    const weeks = Object.entries(x.sent).filter(([w, s]) => WEEK.test(w) && (SENDERS as readonly string[]).includes(s as string)) as [string, Sender][]
    out.sent = Object.fromEntries(weeks.sort((a, b) => a[0].localeCompare(b[0])).slice(-SENT_WEEKS_KEPT))
  }
  if (typeof x.cliTried === 'string' && WEEK.test(x.cliTried)) out.cliTried = x.cliTried
  return out
}

/**
 * The tools' own memory of asking (adapters/share.ts). The plugin never writes it, so a "share off" is
 * kept here too (`off`): should the plugin write community.json at that very moment, the no still holds.
 */
export const ASK_FILE = 'share-asked.json'
export function heldNo(s: SharedCommunity, asked: string | null): SharedCommunity {
  try {
    return s.cli.consent === 'yes' && JSON.parse(asked ?? 'null')?.off === true ? setCliConsent(s, false) : s
  } catch {
    return s
  }
}

/**
 * The shared file's text, as both senders read it. `damaged`: there is a file and it holds no JSON;
 * the install id is kept where it can still be read, so this computer is not counted as a new one,
 * and the weeks already sent, so none is sent twice.
 * An answer to the sharing question is not: it is asked again.
 */
export function readSharedText(text: string | null): { shared: SharedCommunity; damaged: boolean } {
  try {
    return { shared: parseShared(JSON.parse(text ?? 'null')), damaged: false }
  } catch {
    const sent = Object.fromEntries([...(text ?? '').matchAll(/"(\d{4}-W\d{2})"\s*:\s*"(claude-code|cli)"/g)].map((m) => [m[1], m[2]]))
    return { shared: parseShared({ install: text?.match(/"install"\s*:\s*"([^"]{1,80})"/)?.[1], sent }), damaged: true }
  }
}

/**
 * The install id to use: the shared file's where it has one (adopted), else this sender's own, which is
 * then written to the file (`changed`). An own id that is not well formed is never written.
 */
export function withInstall(s: SharedCommunity, own: string | null): { shared: SharedCommunity; install: string | null; changed: boolean } {
  if (s.install) return { shared: s, install: s.install, changed: false }
  if (!validInstall(own)) return { shared: s, install: null, changed: false }
  return { shared: { ...s, install: own }, install: own, changed: true }
}

/** Whether the command line shares: an explicit `modelmancer share on` to the current wording. An older yes does not count. */
export const cliSharing = (s: SharedCommunity): boolean => s.cli.consent === 'yes' && s.cli.version >= CONSENT_VERSION

/** `modelmancer share on` (a yes to the wording shown now) or `off` (the version agreed to stays as it was). */
export function setCliConsent(s: SharedCommunity, yes: boolean): SharedCommunity {
  return { ...s, cli: yes ? { ...s.cli, consent: 'yes', version: CONSENT_VERSION } : { ...s.cli, consent: 'no' } }
}

/** Whether a week is still free to send: nobody sent or claimed it. */
export const weekFree = (s: SharedCommunity, week: string): boolean => !s.sent[week]

/** Marks a week as this sender's, just before it sends; kept when the service took it. */
export function claimWeek(s: SharedCommunity, week: string, sender: Sender): SharedCommunity {
  return parseShared({ ...s, sent: { ...s.sent, [week]: sender } })
}

/** Gives a week back after a send that failed (only this sender's own claim), so it is tried again. */
export function releaseWeek(s: SharedCommunity, week: string, sender: Sender): SharedCommunity {
  if (s.sent[week] !== sender) return s
  const { [week]: _, ...sent } = s.sent
  return { ...s, sent }
}

/**
 * Whether the command line has a weekly share to try this week: it shares (an explicit yes to the
 * current wording), nobody sent or claimed the week, and it has not tried the week yet. `modelmancer
 * route` starts its background process when this or the daily version check is due.
 */
export const shareDue = (s: SharedCommunity, week: string): boolean => cliSharing(s) && weekFree(s, week) && s.cliTried !== week
