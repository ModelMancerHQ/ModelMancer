// Daily version check: tells the person when a newer ModelMancer is out.
//
// What is sent, at most once a UTC day, when an interactive session starts: the plugin's version
// and whether this is the install's first check of the week and of the month. That is the whole
// request body, for example {"version":"0.2.0","week":true,"month":false}. No install id, account,
// repository, prompt, setting or anything else. The server answers with the latest version and adds
// one to a counter for the day and version, so active installs can be counted without any id; it
// stores nothing about the sender.
//
// Off with the plugin setting `versionCheck`, with DO_NOT_TRACK=1 or with
// CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1. Never in headless runs (CI, scripts) or with
// ModelMancer set to off. Failures are silent.

import { DATA_AS_OF } from './models'
import { isoWeek } from './community'

export const VERSION_URL = 'https://api.modelmancer.dev/v1/version'
/** The plugin store key for what the check remembers (dates and versions only). */
export const VERSION_CHECK_KEY = 'versionCheck'
export const VERSION_TIMEOUT_MS = 5000

/** What the check remembers on the device: when it last ran, and which newer version it told about. */
export interface CheckMemory {
  /** UTC day of the last check, e.g. 2026-12-13. */
  day: string
  /** ISO week of the last check, e.g. 2026-W50. */
  week: string
  /** UTC month of the last check, e.g. 2026-12. */
  month: string
  /** The latest version the server named at the last check. */
  latest: string
  /** The newer version the person was told about (each is told once). */
  told: string
}

/** Exactly what is sent. */
export interface VersionBody {
  version: string
  week: boolean
  month: boolean
}

export const emptyCheckMemory = (): CheckMemory => ({ day: '', week: '', month: '', latest: '', told: '' })

/** A plain a.b.c version, at most four digits each. */
export const plainVersion = (v: unknown): v is string => typeof v === 'string' && /^\d{1,4}\.\d{1,4}\.\d{1,4}$/.test(v)

/** What the store holds, read safely: anything unexpected counts as never checked. */
export function storedCheckMemory(x: unknown): CheckMemory {
  const o = x && typeof x === 'object' && !Array.isArray(x) ? (x as Record<string, unknown>) : {}
  const field = (k: keyof CheckMemory, ok: (v: string) => boolean) => (typeof o[k] === 'string' && ok(o[k] as string) ? (o[k] as string) : '')
  return {
    day: field('day', (v) => /^\d{4}-\d{2}-\d{2}$/.test(v)),
    week: field('week', (v) => /^\d{4}-W\d{2}$/.test(v)),
    month: field('month', (v) => /^\d{4}-\d{2}$/.test(v)),
    latest: field('latest', plainVersion),
    told: field('told', plainVersion),
  }
}

export const utcDay = (t: number) => new Date(t).toISOString().slice(0, 10)
export const utcMonth = (t: number) => new Date(t).toISOString().slice(0, 7)

/** The check due now, and what to remember once it is claimed; null when today's check was made. */
export function planCheck(mem: CheckMemory, t: number, version: string): { body: VersionBody; next: CheckMemory } | null {
  const day = utcDay(t)
  if (mem.day === day || !plainVersion(version)) return null
  const week = isoWeek(t)
  const month = utcMonth(t)
  return { body: { version, week: mem.week !== week, month: mem.month !== month }, next: { ...mem, day, week, month } }
}

/** Whether version a is newer than b (both plain a.b.c). */
export function isNewerVersion(a: string, b: string): boolean {
  if (!plainVersion(a) || !plainVersion(b)) return false
  const x = a.split('.').map(Number)
  const y = b.split('.').map(Number)
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i]! > y[i]!
  return false
}

/** The latest version in the server's answer, or null. */
export function readLatest(text: string): string | null {
  try {
    const d = JSON.parse(text) as { latest?: unknown } | null
    return plainVersion(d?.latest) ? d!.latest as string : null
  } catch {
    return null
  }
}

export const UPDATE_COMMAND = '/plugin update modelmancer@modelmancer'

/**
 * How this copy of ModelMancer gets new versions: from the modelmancer marketplace, or by itself
 * from claude.ai, for a copy added from Anthropic's directory (Claude Code loads it as modelmancer@synced).
 */
export type UpdatePath = 'marketplace' | 'synced'

/** For a copy from claude.ai: Claude Code fetches new versions at its start, once the directory lists them. */
export const SYNCED_UPDATE = 'Your copy comes from claude.ai and updates by itself: Claude Code fetches the new version at its next start once the directory lists it (run /reload-plugins when it says plugins changed).'

/**
 * Whether the ModelMancer that runs is the copy synced from claude.ai, from Claude Code's list of
 * loaded plugins (engine state `plugins`: name, where it comes from, whether it is on). A copy
 * installed from a marketplace or given with --plugin-dir wins over a synced one of the same name,
 * so a synced copy counts only when no other copy is on.
 */
export function syncedCopy(plugins: unknown): boolean {
  if (!Array.isArray(plugins)) return false
  const mine = plugins.filter((p): p is { name: string; scope: unknown; state: unknown } => typeof p?.name === 'string' && (p.name === 'modelmancer' || p.name.startsWith('modelmancer@')))
  const on = mine.filter((p) => p.state === 'enabled')
  return on.some((p) => p.scope === 'synced' || p.name === 'modelmancer@synced') && !on.some((p) => p.scope !== 'synced' && p.name !== 'modelmancer@synced')
}

export function updateNotice(latest: string, version: string, path: UpdatePath = 'marketplace'): string {
  const how = path === 'synced' ? SYNCED_UPDATE : `Update: ${UPDATE_COMMAND}, or turn on auto-update for the modelmancer marketplace in /plugin.`
  return `ModelMancer ${latest} is out (you have ${version}). ${how} Turn these checks off with the versionCheck setting.`
}

const truthy = (v: string | undefined) => !!v && !/^(0|false|no|off)$/i.test(v.trim())

/** The person asked for no non-essential traffic. */
export function trafficOff(env: { doNotTrack?: string; noNonessential?: string }): boolean {
  return truthy(env.doNotTrack) || truthy(env.noNonessential)
}

/** The store and network, as the check needs them (supplied by the adapter, mocked in tests). */
export interface CheckIO {
  /** The stored memory and its version (null where the store has no versions). */
  read(): Promise<{ value: unknown; version: number | null }>
  /** Writes when the stored version is still `ifVersion` (always, where the store has no versions). */
  write(value: CheckMemory, ifVersion: number | null): Promise<{ isSet: boolean; version: number | null }>
  /** POSTs the body to VERSION_URL; null when the request failed. */
  post(body: string): Promise<{ ok: boolean; status: number; text: string } | null>
  notify(text: string): void
}

export type CheckResult = 'not-due' | 'failed' | 'current' | 'newer' | 'told-before'

/**
 * Runs the day's check. The day is claimed in the store before anything is sent, so two sessions
 * starting together send one check. When the request fails or the server is busy, the claim is
 * released and the next session tries again.
 */
export async function runVersionCheck(io: CheckIO, t: number, version: string, notice: (latest: string, version: string) => string = updateNotice): Promise<CheckResult> {
  const held = await io.read()
  const mem = storedCheckMemory(held.value)
  const plan = planCheck(mem, t, version)
  if (!plan) return 'not-due'
  const claim = await io.write(plan.next, held.version)
  if (!claim.isSet) return 'not-due'
  const res = await io.post(JSON.stringify({ version: plan.body.version, week: plan.body.week, month: plan.body.month })).catch(() => null)
  if (!res || !res.ok) {
    // Not counted (no answer, rate-limited or a server error): try again next session. Any other
    // refusal would repeat, so the day stays claimed.
    if (!res || res.status === 429 || res.status >= 500) await io.write(mem, claim.version).catch(() => null)
    return 'failed'
  }
  const latest = readLatest(res.text)
  if (!latest) return 'current'
  const next: CheckMemory = { ...plan.next, latest }
  if (!isNewerVersion(latest, version)) {
    if (latest !== mem.latest) await io.write(next, claim.version).catch(() => null)
    return 'current'
  }
  if (mem.told === latest) {
    if (latest !== mem.latest) await io.write(next, claim.version).catch(() => null)
    return 'told-before'
  }
  io.notify(notice(latest, version))
  await io.write({ ...next, told: latest }, claim.version).catch(() => null)
  return 'newer'
}

/** What /mancer version shows. */
export function versionText(version: string, mem: CheckMemory, on: boolean, why: string | null, path: UpdatePath = 'marketplace'): string {
  const lines = [`ModelMancer ${version} · model data as of ${DATA_AS_OF}.`]
  if (mem.latest && isNewerVersion(mem.latest, version)) lines.push(`A newer version is out: ${mem.latest}. ${path === 'synced' ? SYNCED_UPDATE : `Update: ${UPDATE_COMMAND}`}`)
  else if (mem.latest) lines.push(`Up to date (latest: ${mem.latest}).`)
  lines.push(
    on
      ? `Daily version check: on${mem.day ? `, last checked ${mem.day}` : ''}. It sends only the version number and whether this is the first check of the week and month; nothing else. Off: set versionCheck to false in /config under ModelMancer.`
      : `Daily version check: off${why ? ` (${why})` : ''}. Nothing is sent.`,
  )
  return lines.join('\n')
}
