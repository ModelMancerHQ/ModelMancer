// Sharing anonymous counts (after a yes), and what this computer's other tools recorded.

import { readToolReceipts, RECEIPT_TOOLS } from '../adapters/share'
import { buildContribution, COMMUNITY_URL, CONSENT_VERSION, emptyFeatureCounts, hasCounts, isoWeek, mergeTallies, type PickCells, sharedOutcomes, tallyEstimates, tallyReceipts, tallyToolReceipts, type ToolReceipt, withEstimates, withEvidence, withFeatureCells, withinBudget, withLimitBands, withPicks, withProviderCells, withSliceCells } from '../core/community'
import { claimWeek, ASK_FILE, cliSharing, heldNo, readSharedText, releaseWeek, SHARED_FILE, type SharedCommunity, weekFree, withInstall } from '../core/install'
import { ratesOf } from '../core/ledger'
import { DATA_AS_OF } from '../core/models'
import { parsePicks, PICKS_FILE, weekPicks } from '../core/picks'
import { RELEASE as VERSION } from '../core/release'
import { change, type Ctx, log, now, sharing } from './context'

export function contribution(c: Ctx) {
  const base = buildContribution(c.persisted.learned, { install: c.persisted.community.install, week: isoWeek(now()), version: VERSION, data: DATA_AS_OF })
  const outcomes = sharedOutcomes(c.persisted.receipts, c.recorded)
  // The consent version on it is the one agreed to; a preview before the new yes shows the version it would carry.
  const consent = Math.max(c.persisted.community.version, CONSENT_VERSION)
  // One weekly contribution per machine (a week is sent by one sender): with the command line's yes too,
  // it carries the other tools' evidence, estimate accuracy and route picks, as theirs would.
  const tools = c.tools ?? null
  const own = tallyReceipts(c.persisted.receipts, now())
  const evidence = tools ? mergeTallies(own, tallyToolReceipts(tools.receipts, now())) : own
  const counts = withFeatureCells(withPicks(withEvidence(withSliceCells(withProviderCells(base, outcomes), outcomes), evidence, consent), tools?.picks ?? null), c.persisted.features)
  const estimated: ToolReceipt[] = tools ? [...c.persisted.receipts, ...tools.receipts.filter((r) => r.tool !== 'claude-code')] : c.persisted.receipts
  // Estimate accuracy and request bands; the measured limit rate as bands, never a pooled starting rate.
  return withinBudget(withLimitBands(withEstimates(counts, tallyEstimates(estimated, now())), ratesOf(c.persisted.ledger, now()), c.persisted.plan ?? 'unknown'))
}

/**
 * The other tools' receipts (<tool>-receipts.jsonl) and route picks (route-picks.json) of the last 7
 * days, read only when the command line shares too (its own yes, in community.json); null otherwise.
 */
export async function readToolData($: any, shared: SharedCommunity | null): Promise<Ctx['tools']> {
  if (!shared || !cliSharing(shared)) return null
  const dir = await modelmancerDir($)
  if (!dir) return null
  const texts: Record<string, string> = {}
  for (const name of [...RECEIPT_TOOLS.map((t) => `${t}-receipts.jsonl`), PICKS_FILE]) {
    const raw = await $.fs.read(`${dir}/${name}`).catch(() => null)
    if (typeof raw === 'string') texts[name] = raw
  }
  const at = now()
  const receipts = readToolReceipts({ read: (n) => texts[n] ?? null, write: () => {}, newId: () => '' }, at)
  let picks: PickCells | null = null
  try {
    picks = texts[PICKS_FILE] ? weekPicks(parsePicks(JSON.parse(texts[PICKS_FILE]!)), at) : null
  } catch {
    picks = null
  }
  return { receipts, picks }
}

/** ~/.modelmancer (or $MODELMANCER_HOME), or null without a home directory (a relative path would resolve against the repository). */
async function modelmancerDir($: any): Promise<string | null> {
  const unset = () => undefined
  const home = (await $.env.get('HOME').catch(unset)) || (await $.env.get('USERPROFILE').catch(unset))
  const dir = (await $.env.get('MODELMANCER_HOME').catch(unset)) || (home ? `${home}/.modelmancer` : null)
  return typeof dir === 'string' && dir ? dir : null
}

/** The command's recorded outcomes, read before a contribution is built; anything missing or unreadable is none. */
export async function readRecorded($: any): Promise<unknown> {
  const dir = await modelmancerDir($)
  if (!dir) return null
  const raw = await $.fs.read(`${dir}/outcomes.json`).catch(() => null)
  try {
    return typeof raw === 'string' ? JSON.parse(raw) : null
  } catch {
    return null
  }
}

// One install per machine (core/install.ts): the install id and who sent each week are shared with
// the command line's sender (adapters/share.ts) in ~/.modelmancer/community.json.

/** The shared file, or null where there is no home directory; `exists` is false when there is no file yet. */
export async function readShared($: any): Promise<{ dir: string; shared: SharedCommunity; exists: boolean; damaged: string | null } | null> {
  const dir = await modelmancerDir($)
  if (!dir) return null
  const raw = await $.fs.read(`${dir}/${SHARED_FILE}`).catch(() => null)
  const text = typeof raw === 'string' ? raw : null
  const { shared, damaged } = readSharedText(text)
  const asked = shared.cli.consent === 'yes' ? await $.fs.read(`${dir}/${ASK_FILE}`).catch(() => null) : null
  return { dir, shared: heldNo(shared, typeof asked === 'string' ? asked : null), exists: text !== null, damaged: damaged ? text : null }
}

/**
 * Changes the shared file as it is at that moment, read right before it is written (null: leaves it
 * alone), so the command line's answer given meanwhile is not written over with an older one. True when
 * written. A damaged file is kept as community.json.bad. (The plugin cannot set file modes: the command
 * line makes it owner only.)
 */
export async function changeShared($: any, f: (s: SharedCommunity, exists: boolean) => SharedCommunity | null): Promise<boolean> {
  const now = await readShared($)
  const next = now && f(now.shared, now.exists)
  if (!now || !next) return false
  const file = `${now.dir}/${SHARED_FILE}`
  if (now.damaged !== null) await $.fs.write(`${file}.bad`, now.damaged).catch(() => null)
  return $.fs.write(file, `${JSON.stringify(next)}\n`).then(() => true, () => false)
}

/**
 * At session start: the install id the command line created is adopted; where the file has none, this
 * install's id is written to it, so the command line uses it too (only once there is a reason: the file
 * exists, or this install shares or has shared; an install that never shares creates no file).
 */
export async function syncInstall($: any, c: Ctx) {
  const f = await readShared($)
  if (!f) return
  const own = c.persisted.community.install
  if (f.shared.install) {
    if (f.shared.install !== own) {
      const id = f.shared.install
      change(c, (p) => ({ ...p, community: { ...p.community, install: id } }))
      c.dirty = true
      log(c, 'community', 'install id taken from ~/.modelmancer/community.json (one install per machine)')
    }
    return
  }
  if (!f.exists && !sharing(c) && !c.persisted.community.lastUpload) return
  await changeShared($, (s) => {
    const r = withInstall(s, own)
    return r.changed ? r.shared : null
  })
}

/**
 * Weekly, only with consent, only once a community service exists. Failures are silent and retried next
 * session. A week the command line already sent is skipped; the week is claimed in the shared file
 * just before sending, so the command line skips it too.
 */
export async function communityUpload($: any, c: Ctx) {
  if (!sharing(c) || !COMMUNITY_URL || now() - c.persisted.community.lastUpload < 7 * 86400_000) return
  const week = isoWeek(now())
  const f = await readShared($)
  if (f && !weekFree(f.shared, week)) return
  // Read only when about to send: an install that does not share never opens the file.
  c.recorded ??= await readRecorded($)
  c.tools = await readToolData($, f?.shared ?? null)
  const body = contribution(c)
  c.tools = null
  if (!hasCounts(body)) return
  let taken = false
  if (f)
    await changeShared($, (s) => {
      // The last look before sending: the week, this plugin's answer, and the command line's, whose counts are in it.
      taken = !weekFree(s, week) || !sharing(c) || cliSharing(s) !== cliSharing(f.shared)
      return taken ? null : claimWeek(withInstall(s, c.persisted.community.install).shared, week, 'claude-code')
    })
  if (taken) return
  const res = await $.http.fetch(COMMUNITY_URL, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).catch(() => null)
  if (!res?.ok && f) {
    // Give the week back (only this sender's claim): the command line, or the next session, may send it.
    await changeShared($, (s, exists) => (exists ? releaseWeek(s, week, 'claude-code') : null))
  }
  if (res?.ok) {
    const at = now()
    // The feature counts were sent: the next week is counted afresh.
    change(c, (p) => ({ ...p, community: { ...p.community, lastUpload: at }, features: emptyFeatureCounts() }))
    log(c, 'community', 'weekly counts shared')
  }
}
