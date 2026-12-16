// The person's subscription plan, as they state it with `/mancer plan`.
//
// Claude Code does not tell a plugin which plan or seat an account has: at most the organization's
// type ("claude_team", "claude_enterprise"), and only under a managed organization pin, never the
// seat (standard or premium) or Max 5x against 20x. ModelMancer does not need it for the person's
// own estimates: it measures how far a dollar of work moves their limit (core/ledger.ts), whatever
// the plan. The stated plan does two things only:
// - until that rate is measured (about a day of normal use), estimates start from the rate pooled
//   across installs on the same plan, once a release ships one (core/community-defaults.ts);
// - with community sharing on, the weekly limit-rate bands carry the plan label, so those pooled
//   rates can exist. Unset, the label is `unknown`: pooled for research only, never a starting rate.
// A fixed label, never typed text; kept in the plugin store.

/** The plans a person can state. */
export const PLANS = ['pro', 'max5', 'max20', 'team-standard', 'team-premium', 'enterprise', 'api'] as const
export type Plan = (typeof PLANS)[number]
/** The label shared rate bands carry: a stated plan, or `unknown`. */
export type PlanLabel = Plan | 'unknown'
export const PLAN_LABELS: readonly PlanLabel[] = [...PLANS, 'unknown']

export const PLAN_NAMES: Record<Plan, string> = {
  pro: 'Pro',
  max5: 'Max 5x',
  max20: 'Max 20x',
  'team-standard': 'Team, standard seat',
  'team-premium': 'Team, premium seat',
  enterprise: 'Enterprise',
  api: 'API key or cloud provider (pay per use, no limits)',
}

/** Other ways people write a plan. */
const ALIASES: Record<string, Plan> = {
  max: 'max5',
  'max-5x': 'max5',
  max5x: 'max5',
  '5x': 'max5',
  'max-20x': 'max20',
  max20x: 'max20',
  '20x': 'max20',
  'team-premium-seat': 'team-premium',
  premium: 'team-premium',
  'team-standard-seat': 'team-standard',
  standard: 'team-standard',
  'pay-per-use': 'api',
  'api-key': 'api',
  'api-key-or-cloud-provider-pay-per-use-no-limits': 'api',
  bedrock: 'api',
  vertex: 'api',
}

/** A plan from what the person typed (`max 20x`, `team-premium`), or null when it names none. `team` alone is not enough: the seat decides the limit. */
export function parsePlan(text: string): Plan | null {
  const t = text.trim().toLowerCase().replace(/[(),.]/g, ' ').trim().replace(/[\s_-]+/g, '-')
  // Also as ModelMancer itself writes it: "Team, premium seat".
  if ((PLANS as readonly string[]).includes(t)) return t as Plan
  return ALIASES[t] ?? null
}

/** A stored plan, or null. */
export const validPlan = (x: unknown): Plan | null => ((PLANS as readonly unknown[]).includes(x) ? (x as Plan) : null)

/** What `/mancer plan` says. */
export function planText(plan: Plan | null, start: { installs: number } | null, measured: boolean): string {
  const list = PLANS.map((p) => `${p} (${PLAN_NAMES[p]})`).join(', ')
  const now = plan ? `Your plan: ${PLAN_NAMES[plan]}.` : 'Your plan: not set.'
  const rate = measured
    ? 'Your own usage is measured on this computer, so forecasts use that whatever the plan.'
    : start
      ? `Until your own usage is measured (about a day of work), forecasts start from ${start.installs} other installs on this plan.`
      : 'Your own usage is not measured yet (about a day of work).'
  return [
    now,
    rate,
    'Claude Code does not tell plugins your plan, so ModelMancer asks: it makes the forecast of when your limits run out fit your plan.',
    `Set it with /mancer plan <plan>: ${list}. /mancer plan unset clears it.`,
  ].join('\n')
}
