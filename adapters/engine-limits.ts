// Plan limits for these tools, estimated from receipts and shared rates.

import type { CommunityDefaults } from '../core/community'
import { COMMUNITY_DEFAULTS } from '../core/community-defaults'
import { emptyLedger, type Rates, ratesOf, startingRates, taskPercent } from '../core/ledger'
import { type Tier, tierOf, TIERS } from '../core/models'
import { type Plan, PLAN_NAMES, PLANS } from '../core/plan'
import { forecastText } from '../core/report'
import { type Forecast, STRETCH_AT } from '../core/session'
import { AT_API_PRICES, plural, range } from '../core/words'
import type { AdapterReceipt } from './engine-finish'

// Plan limits for the other tools (core/plan.ts, core/ledger.ts). Claude Code measures how far a
// dollar of work moves the person's limit from its readings. These tools give no readings, so the
// weekly limit is estimated: the person's stated plan (`modelmancer plan`, plan.json), the rate
// pooled across installs on that plan (community defaults `rates`: shipped, or an add-on's fresher
// ones), and the Claude tasks of the last 7 days in these tools' receipts. Claude Code and other
// tools on the same account use the same limit and are not seen here, so it is a floor, said so.

export interface PlanEstimate {
  plan: Plan
  /** Estimated share of the weekly limit the last 7 days used (percent). */
  used: number
  /** The pace over the last 24 hours (percent per hour). */
  perHour: number
  /** When it would reach 100% at this pace, if within the next 7 days. */
  runsOutAt: number | null
  /** Claude tasks counted. */
  tasks: number
  /** Installs the pooled rate comes from. */
  installs: number
  rates: Rates
}

const tierOfReceipt = (r: AdapterReceipt): Tier | null => {
  const t = r.chosen.split(' ')[0] as Tier
  return (TIERS as readonly string[]).includes(t) ? t : tierOf(r.model)
}

/** The starting rates for a stated Claude plan (core/ledger.ts startingRates), or null when none has been pooled. */
export function planRates(plan: Plan | null, defaults: CommunityDefaults | null | undefined, now: number): Rates | null {
  if (!plan || plan === 'api') return null
  const r = startingRates(ratesOf(emptyLedger(), now), plan, (defaults ?? COMMUNITY_DEFAULTS)?.rates ?? null)
  return r.weekly ? r : null
}

/** The weekly limit estimated for the stated plan from these receipts; null without a plan, or a pooled rate for it. */
export function planEstimate(receipts: readonly AdapterReceipt[], plan: Plan | null, defaults: CommunityDefaults | null | undefined, now: number): PlanEstimate | null {
  const rates = planRates(plan, defaults, now)
  if (!plan || !rates) return null
  const week = receipts.filter((r) => r.provider === 'anthropic' && r.endedAt <= now && now - r.endedAt < 7 * 86400_000)
  const pct = (r: AdapterReceipt) => taskPercent(r.usage.usd + (r.helperUsd ?? 0), tierOfReceipt(r), rates) ?? 0
  const used = week.reduce((s, r) => s + pct(r), 0)
  const perHour = week.filter((r) => now - r.endedAt < 86400_000).reduce((s, r) => s + pct(r), 0) / 24
  const out = used >= 100 ? now : perHour > 0 ? now + ((100 - used) / perHour) * 3600_000 : null
  return { plan, used, perHour, runsOutAt: out !== null && out - now <= 7 * 86400_000 ? out : null, tasks: week.length, installs: rates.start?.installs ?? 0, rates }
}

/** Why stretch should start from the estimate (as core/session.ts stretchWanted from a forecast), or null. */
export function stretchByEstimate(e: PlanEstimate | null): string | null {
  return e && e.used >= STRETCH_AT && e.runsOutAt !== null ? `the weekly limit is about ${Math.round(e.used)}% used by these tools (estimated) and at this pace runs out within the week` : null
}

/** The task's share of the weekly limit, from its estimate (the fit check's words); null without an estimate. */
export function fitNote(e: PlanEstimate | null, usd: [number, number] | null, tier: Tier | null): string | null {
  if (!e || !usd) return null
  const lo = taskPercent(usd[0], tier, e.rates)
  const hi = taskPercent(usd[1], tier, e.rates)
  if (lo === null || hi === null) return null
  const f = (n: number) => (n < 1 ? n.toFixed(1) : n.toFixed(0))
  const share = `about ${range(f(lo), f(hi))}% of the weekly limit (estimated)`
  return e.used + hi > 100 ? `${share}, may not fit what is left of it` : share
}

/**
 * Why plan-based limit estimates cannot show anything yet: they start from what other people on the
 * same plan shared, and none has been published for this plan.
 */
const NO_POOLED = (plan: Plan) => `Limit estimates for these tools need data shared by other ${PLAN_NAMES[plan]} users, which isn't available yet; Claude Code measures your limit itself (/mancer forecast).`

/** What `modelmancer plan <plan>` says once it is set. */
export function planSetText(plan: Plan | null, start: { installs: number } | null): string {
  if (!plan) return 'Plan cleared.'
  if (plan === 'api') return `Plan set: ${PLAN_NAMES[plan]}. API or cloud billing is per token, with no plan limit to estimate.`
  return `Plan set: ${PLAN_NAMES[plan]}. ${start ? `OpenCode and modelmancer route estimate your weekly limit from data shared by ${plural(start.installs, 'install')} on this plan.` : NO_POOLED(plan)}`
}

/** What `modelmancer plan` says (core/plan.ts planText, in these tools' terms: they never measure a rate). */
export function planTextOther(plan: Plan | null, start: { installs: number } | null): string {
  if (!plan) {
    // One pair of brackets each: "api (API key or cloud provider: pay per use, no limits)".
    const list = PLANS.map((p) => `${p} (${PLAN_NAMES[p].replace(/ \((.*)\)$/, ': $1')})`).join(', ')
    return [
      'Your plan: not set.',
      'These tools see no limit readings, so they ask which Claude plan you are on to estimate your weekly limit (Claude Code measures its own).',
      `Set it with modelmancer plan <plan>, one of: ${list}.`,
    ].join('\n')
  }
  return [
    `Your plan: ${PLAN_NAMES[plan]}.`,
    plan === 'api' ? 'API or cloud billing is per token, with no plan limit to estimate.' : start ? `OpenCode and modelmancer route estimate your weekly limit from data shared by ${plural(start.installs, 'install')} on this plan.` : NO_POOLED(plan),
    'Change it with modelmancer plan <plan>; modelmancer plan unset clears it.',
  ].join('\n')
}

/** What `modelmancer forecast` says. */
export function limitText(e: PlanEstimate | null, plan: Plan | null, now: number): string {
  if (!plan) return 'Forecast: no plan stated. modelmancer plan <plan> says which Claude plan you are on; these tools see no limit readings, so the estimate starts from it.'
  if (plan === 'api') return 'Forecast: API or cloud billing is per token, with no plan limit.'
  if (!e) return `Forecast: not available yet. ${NO_POOLED(plan)}`
  const f: Forecast = { window: 'weekly', used: e.used, perHour: e.perHour, runsOutAt: e.runsOutAt, resetsAt: null }
  return [
    forecastText(f, now).replace('Forecast: weekly limit', 'Forecast (estimated): weekly limit'),
    `From ${plural(e.tasks, 'Claude task')} in OpenCode and the proxy over the last 7 days, with data shared by ${plural(e.installs, 'install')} on ${PLAN_NAMES[plan]}. Claude Code and other tools on the same account use the same limit and are not counted here, so the real share is at least this.`,
  ].join('\n')
}

/**
 * The task's cost estimate as the plugin works it out (core/estimate.ts fitCheck, the Claude token
 * estimate at this provider's API prices). `ascii` (the default): plain ASCII with a hyphen, as it also
 * goes into an HTTP header; otherwise the shared range with an en dash (core/words.ts range). Null
 * when there is none.
 */
export function estimateText(usd: [number, number] | null, requests: [number, number] | null = null, ascii = true): string | null {
  if (!usd || !(usd[1] > 0)) return null
  const f = (n: number) => (n < 0.1 ? n.toFixed(3) : n.toFixed(2))
  const span = (a: string, b: string) => (ascii ? (a === b ? a : `${a}-${b}`) : range(a, b))
  return `about ${span(`$${f(usd[0])}`, `$${f(usd[1])}`)} ${AT_API_PRICES}${requests ? `, ${span(String(requests[0]), String(requests[1]))} requests` : ''}`
}
