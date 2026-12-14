// The daily version check for the command-line tools (OpenCode, Gemini CLI, the proxy, and
// `modelmancer route`, which is how Antigravity and Kiro use ModelMancer), so free installs that never
// open Claude Code are counted too. It is the Claude Code plugin's check
// (core/versioncheck.ts) with the same request: at most once a UTC day, the version number and whether
// this is the first check of the week and of the month, for example
// {"version":"0.5.0","week":true,"month":false}. No install id, account, repository, prompt, setting or
// anything else. The server counts it per day and version and stores nothing about the sender.
//
// These tools share one memory, ~/.modelmancer/version-check.json (dates and version numbers only), so
// they check once a day between them. Claude Code keeps its own: a computer using both counts twice.
//
// Off with MODELMANCER_VERSION_CHECK=off, DO_NOT_TRACK=1, CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1 or
// MODELMANCER_MODE=off; never in CI. Failures are silent. A newer version goes to the tool's log (the
// proxy's is the terminal) and to `modelmancer version`; nothing interrupts the tool.

import { DATA_AS_OF } from '../core/models'
import { type CheckIO, type CheckMemory, type CheckResult, isNewerVersion, runVersionCheck, storedCheckMemory, trafficOff, utcDay, VERSION_URL } from '../core/versioncheck'
import { RELEASE } from '../core/release'
import { isoWeek } from '../core/community'
import { parseShared, SHARED_FILE, shareDue } from '../core/install'

/** The memory file, in ~/.modelmancer (or $MODELMANCER_HOME). */
export const CHECK_FILE = 'version-check.json'

/** File access in that folder (adapters/store.ts shareIO; in memory in tests). */
export interface CheckFiles {
  read(name: string): string | null
  write(name: string, text: string): void
}

/** POST, as fetch does it (with its timeout set by the caller). */
export type CheckFetch = (url: string, init: { method: 'POST'; headers: Record<string, string>; body: string }) => Promise<{ ok: boolean; status: number; text(): Promise<string> }>

type Env = Record<string, string | undefined>

const said = (v: string | undefined) => (v ?? '').trim()
const no = (v: string | undefined) => /^(0|false|no|off)$/i.test(said(v))
const yes = (v: string | undefined) => !!said(v) && !no(v)

/** Why the check is off for these tools, or null when it is on. */
export function toolCheckOff(env: Env): string | null {
  if (no(env.MODELMANCER_VERSION_CHECK)) return 'MODELMANCER_VERSION_CHECK is off'
  if (trafficOff({ doNotTrack: env.DO_NOT_TRACK, noNonessential: env.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC })) return 'DO_NOT_TRACK or CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC is set'
  if (said(env.MODELMANCER_MODE).toLowerCase() === 'off') return 'ModelMancer is off (MODELMANCER_MODE=off)'
  if (yes(env.CI)) return 'a CI run'
  return null
}

/** What the file holds, read safely: anything unexpected counts as never checked. */
export function readCheckMemory(files: CheckFiles): CheckMemory {
  try {
    return storedCheckMemory(JSON.parse(files.read(CHECK_FILE) ?? 'null'))
  } catch {
    return storedCheckMemory(null)
  }
}

/** The line these tools log when a newer version is out (once per version). */
export function toolUpdateNotice(latest: string, version: string): string {
  return `ModelMancer ${latest} is out (you have ${version}). Update the ModelMancer folder your tools use (git pull there, or /plugin update modelmancer@modelmancer in Claude Code). Turn these checks off with MODELMANCER_VERSION_CHECK=off.`
}

/**
 * Runs the day's check for these tools. Never throws; 'off' when switched off. The day is written to
 * the file before anything is sent; when the request fails or the server is busy, it is given back
 * and the next start tries again.
 */
export async function maybeCheckVersion(files: CheckFiles, send: CheckFetch, now: number, env: Env, notify: (text: string) => void, version: string = RELEASE): Promise<CheckResult | 'off'> {
  try {
    if (toolCheckOff(env)) return 'off'
    const io: CheckIO = {
      read: async () => ({ value: readCheckMemory(files), version: null }),
      write: async (value) => {
        files.write(CHECK_FILE, `${JSON.stringify(storedCheckMemory(value))}\n`)
        return { isSet: true, version: null }
      },
      post: async (body) => {
        const res = await send(VERSION_URL, { method: 'POST', headers: { 'content-type': 'application/json' }, body }).catch(() => null)
        return res ? { ok: res.ok, status: res.status, text: await res.text().catch(() => '') } : null
      },
      notify: (text) => {
        try {
          notify(text)
        } catch {
          // no notice then
        }
      },
    }
    return await runVersionCheck(io, now, version, toolUpdateNotice)
  } catch {
    return 'failed'
  }
}

/**
 * For `modelmancer route` (Antigravity, Kiro): starts its background process (cli/background.mjs), so
 * the command returns at once and the prompt never waits. The process runs the day's version check
 * and, after `modelmancer share on`, the weekly community share (adapters/share.ts maybeShare). It is
 * started only when one of them is due: the check is on and was not made today by any of these tools,
 * or a share is due this week (core/install.ts shareDue). Never throws; true when it started one.
 */
export function startBackground(files: CheckFiles, env: Env, now: number, start: (script: string) => void, script: string): boolean {
  try {
    const checkDue = !toolCheckOff(env) && readCheckMemory(files).day !== utcDay(now)
    if (!checkDue && !shareDueIn(files, now)) return false
    start(script)
    return true
  } catch {
    return false
  }
}

/** Whether the shared community file (core/install.ts) has a weekly share due; a missing or broken file has none. */
function shareDueIn(files: CheckFiles, now: number): boolean {
  try {
    return shareDue(parseShared(JSON.parse(files.read(SHARED_FILE) ?? 'null')), isoWeek(now))
  } catch {
    return false
  }
}

/** What `modelmancer version` shows. It sends nothing. */
export function toolVersionText(version: string, mem: CheckMemory, off: string | null): string {
  const lines = [`ModelMancer ${version} · model data as of ${DATA_AS_OF}.`]
  if (mem.latest && isNewerVersion(mem.latest, version)) lines.push(`A newer version is out: ${mem.latest}. Update the ModelMancer folder your tools use (git pull there).`)
  else if (mem.latest) lines.push(`Up to date (latest: ${mem.latest}).`)
  lines.push(
    off
      ? `Daily version check for the command-line tools (OpenCode, Gemini CLI, the proxy, modelmancer route): off (${off}). Nothing is sent.`
      : `Daily version check for the command-line tools (OpenCode, Gemini CLI, the proxy, modelmancer route): on${mem.day ? `, last checked ${mem.day}` : ''}. It sends only the version number and whether this is the first check of the week and month; nothing else. Off: MODELMANCER_VERSION_CHECK=off.`,
  )
  return lines.join('\n')
}
