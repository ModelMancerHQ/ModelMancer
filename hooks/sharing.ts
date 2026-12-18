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




// One install per machine (core/install.ts): the install id and who sent each week are shared with
// the command line's sender (adapters/share.ts) in ~/.modelmancer/community.json.




