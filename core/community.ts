// Community learning. Opt-in only.
//
// What a sharing install sends, once a week: for each task category and starting level, how many
// tasks went well or badly, from its local learning evidence; and the same counts per provider,
// model and effort, from its finished tasks and `modelmancer record`; and, since format 2, those
// counts split by coding tool and coarse codebase type (main language, size bucket, tests yes/no:
// core/codebase.ts). Summed across repositories (no repo names), capped per cell, with random noise
// added on the device. Nothing else: no prompts, code, file paths, repository names, model outputs
// or identifiers beyond a random install id that the install can rotate. From the command line
// (format 3, `picks`): how often `modelmancer route` picked each model and effort, per coding tool and
// kind of work, in the last 7 days. Picks say nothing about how a task went, so they never feed the
// community defaults or calibration; the service only pools them into its weekly research totals.
//
// What comes back: nothing at runtime. The pooled defaults are reviewed by a maintainer and shipped
// inside the next release (community-defaults.ts), so installs that do not share never contact the
// community service, and installs that do share only ever send. (The daily version check,
// core/versioncheck.ts, is separate and sends only the plugin's version.)
//
// Aggregation (community-server/) is robust to bad or malicious contributions: one contribution per
// install per week, per-cell caps, trimmed sums across installs, minimum installs and tasks before
// any default changes, and never a cheaper start for categories where the default is a safety floor.
//
// Thresholds per published cell, so no one install's data can be singled out (docs/PRIVACY.md):
// a category default needs 30 installs and 200 tasks; a provider cell (model, effort, kind of work)
// 30 installs; a slice cell (the same, in one tool, or in one tool and one codebase type) 30
// installs, and only under a published parent. Where a parent is split into slices, the installs
// left out of the published slices must be none or at least 30, otherwise more slices are withheld
// (`publishable`): subtracting published numbers from each other never isolates fewer than 30
// installs.
//
// Who gets what: the starting levels, the provider cells and the per-tool cells ship in the free
// plugin's reviewed defaults (`shippedDefaults`). Cells cut by codebase type go only into the
// approved defaults that ModelMancer Pro's license server reads (community insights by codebase
// type are a Pro feature); contributing stays free, and so do the starting points people
// contributed to.

import { FLOOR_CATEGORIES } from './community-aggregate'
import type { CommunityDefaults, Contribution, Prior } from './community-validate'
import type { Category, Tier } from './models'
import type { Size } from './scope'

// The parts, offered here as one module: the format and its checks, what an install builds, and the
// service's pooling.
export { BODY_BUDGET, canonical, type Cell, CELL_CAP, COMMUNITY_SCHEMA, type CommunityDefaults, type Contribution, CONTRIBUTION_FORMAT, EST_CELL_LIMIT, EST_GROUPS, type EstCell, type EstGroup, estKey, type FeatureCells, type FeatureCounts, FEEDBACK_KEYS, type FeedbackKey, type Insights, type LimitBands, MINUTE_BANDS, type MinuteBand, minuteBand, PICK_CELL_LIMIT, PICK_TOOLS, type PickCells, type PickTool, type Prior, PROVIDER_CELL_LIMIT, REQUEST_BAND_VALUE, REQUEST_BANDS, type RequestBand, requestBand, REVIEW_REASONS, type ReviewReason, SHIFTS, SLICE_CELL_LIMIT, type Spread3, type TaskEvidence, TOKEN_BANDS, type TokenBand, tokenBand, validContribution, validDefaults, validEstKey, validFeatureCounts, withinBudget, withKinds, withoutUnknownModels } from './community-validate'
export { buildContribution, countFeedback, countNudge, countReview, countStretch, countWhy, emptyFeatureCounts, emptyTally, estCells, estGroupOf, type EstTally, evidenceOf, type EvidenceTallies, hasCounts, laplace, mergeTallies, NOISE_SCALE, sharedOutcomes, type Tally, tallyEstimates, tallyReceipts, tallyToolReceipts, taskTokens, toolContribution, type ToolReceipt, toolReceiptTarget, withEstimates, withEvidence, withFeatureCells, withLimitBands, withPicks, withProviderCells, withSliceCells } from './community-build'
export { aggregate, type DefaultChange, defaultChanges, publishable, ranCheaper, shippedDefaults, STRETCH_UNSAFE_RATE } from './community-aggregate'

/** Where contributions go (only with consent, weekly). Empty would mean nothing is sent. */
export const COMMUNITY_URL = 'https://community.modelmancer.dev/v1/contribute'

/**
 * The consent text's version. 1: the first wording (a pooled, noised weekly count to tune the
 * defaults). 2: also research, published reports and datasets, and ModelMancer's paid insights,
 * all from pooled totals. A new version asks again before anything more is sent.
 */
export const CONSENT_VERSION = 2

/** What the person is asked, in the toast, in `/mancer share` and in the README. Keep the three the same. */
export const CONSENT_TEXT =
  "Share anonymous weekly counts? They improve ModelMancer's starting picks for everyone. Pooled totals, where at least 30 installs contributed, are also used for research, published reports and datasets, and ModelMancer's paid insights. Only counts and fixed labels are sent, never your code, prompts, file or project names. Raw contributions are deleted after 26 weeks and never sold, and the community starting points stay free. See exactly what would be sent with /mancer share preview."

/**
 * The sharing question as it is asked (the row above the prompt in Claude Code; a note in the other
 * tools): a faithful summary of CONSENT_TEXT, which stays the consent of record and is shown in full
 * one step away ("See what's sent", /mancer share, modelmancer share). Changing what this says
 * means changing CONSENT_TEXT and its version too.
 */
export const SHARE_LEAD =
  "Share anonymous weekly counts to tune ModelMancer's starting picks for everyone? Counts and fixed labels only, never code, prompts or names. Pooled totals also feed research, published reports and ModelMancer's paid insights; raw data is deleted after 26 weeks and never sold."

/** The same question for a narrow screen; the full wording is one step away. */
export const SHARE_LEAD_SHORT = 'Share anonymous weekly counts to tune ModelMancer for everyone? No code, prompts or names.'

/** The asking teams' wording (an admin asked members to share; each person still answers for themselves). */
export const SHARE_TEAM_LEAD = 'Your team asks members to share anonymous weekly counts with ModelMancer. '

export type Consent = 'unasked' | 'yes' | 'no'

/** The pooled starting guess for this model tier, kind of work and size, else for all models; null when none has shipped. */
export function communityPrior(d: CommunityDefaults | null | undefined, tier: Tier, category: Category, size: Size): Prior | null {
  return d?.priors?.[`${tier}|${category}|${size}`] ?? d?.priors?.[`*|${category}|${size}`] ?? null
}

/**
 * The starting shift for a task: local learning wins once it has enough evidence for this repo
 * and category; before that, the community default (if any) is the starting point.
 */
export function startShift(localShift: number | null, localTasks: number, community: CommunityDefaults | null, category: Category): number {
  if (localShift !== null && localTasks >= 8) return localShift
  const c = community?.cats[category]
  if (!c) return localShift ?? 0
  const s = Math.max(-1, Math.min(1, c.shift))
  return FLOOR_CATEGORIES.includes(category) ? Math.max(0, s) : s
}

/** What /mancer share preview shows: the exact JSON that would be sent. */
export function previewText(c: Contribution): string {
  return [
    'This is exactly what ModelMancer would send this week (numbers have noise added on this device):',
    '```json',
    JSON.stringify(c, null, 2),
    '```',
    'Per cell: n, good and bad are tasks that went well or badly. tok and min are tasks per size band (tokens: t0 under 10k, t1 10k–50k, t2 50k–200k, t3 200k–1M, t4 over 1M; minutes: m0 under 2, m1 2–10, m2 10–30, m3 30–90, m4 over 90). chk is tasks whose checks passed or failed at the end, com tasks that ended in a commit, undo commits undone within 7 days (checked from your local git history, only a count is sent), exp tasks where the explore setting swapped the pick, wk the tasks that ended in the last 7 days (n, good, bad). consent is the version of the sharing text you agreed to. picks (from modelmancer route) counts how often it picked each model and effort, per coding tool and kind of work, in the last 7 days; whether those tasks went well is not known, and picks never change the community defaults. est is per model (or provider), kind of work and size, for real tasks of the last 7 days: usd and req count tasks whose cost and requests came in below the typical figure shown, between typical and high, and above high; r counts tasks per request band (r0 under 4, r1 4-7, r2 8-15, r3 16-31, r4 32-63, r5 64-127, r6 128 or more). lim is how much of your limit a dollar of work uses, as measured on this computer, sent only as a band (25% steps, moved by noise): w weekly per model and for all models (*), f the five-hour window; plan is the plan you stated with /mancer plan (unknown if none).',
  ].join('\n')
}

/** ISO 8601 week, e.g. 2026-W50 (UTC). */
export function isoWeek(t: number): string {
  const d = new Date(t)
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7) + 3)
  const jan4 = new Date(Date.UTC(d.getUTCFullYear(), 0, 4))
  const week = 1 + Math.round(((d.getTime() - jan4.getTime()) / 86400_000 - 3 + ((jan4.getUTCDay() + 6) % 7)) / 7)
  return `${d.getUTCFullYear()}-W${String(week).padStart(2, '0')}`
}
