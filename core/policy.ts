// Team policy from a dashboard (ModelMancer Team, through Pro's `$.mancer.setTeamRules`).
//
// Floors per path: at least this model and effort, a review before commit, at least this risk;
// and an effort floor per kind of work. They come on top of what the repository's
// `.modelmancer.json` and the person set, and only ever add care: nothing here can lower a pick,
// turn a review off or carry text into the prompt. Kept in memory for the session, never stored.
//
// One optional part can lower cost: `modelFor`, the model the team chose per kind of work (from
// the team's day-one verdict on a new model, adopted by an admin). It is present only while an
// admin has it turned on, never names a safety-floor kind of work (the whole policy is refused if
// it does), sits below every floor above (a path rule's model or effort, the effort floors, risky
// files), and a failing check steps it back up the way escalation always does. Versions up to
// 0.3.0 refuse a policy that has it; ModelMancer Pro then hands them the floors alone.

import { NO_DOWNSHIFT } from './learn'
import { type Category, CATEGORIES, type Effort, type Tier } from './models'
import { maxEffort, maxTier, type Limits } from './planner'
import { globMatcher, higherRisk, type PathRisk } from './paths'

export interface PolicyRule {
  /** A glob, as in `.modelmancer.json` `paths`. */
  path: string
  /** At least this model. */
  model?: Tier
  /** At least this effort. */
  effort?: Effort
  /** Review a commit touching these files, even where commit review is off. */
  review?: 'always'
  /** Path risk at least this. */
  risk?: 'risky' | 'critical'
}

/** Model makers a team model choice can name, as in core/providers.ts PROVIDER_IDS. */
export type ModelMaker = 'anthropic' | 'openai' | 'google' | 'xai' | 'mistral' | 'deepseek' | 'qwen'
/** The start of every model id of each maker, as in its own model list. */
export const MAKER_PREFIX: Record<ModelMaker, string> = { anthropic: 'claude-', openai: 'gpt-', google: 'gemini-', xai: 'grok-', mistral: 'mistral-', deepseek: 'deepseek-', qwen: 'qwen' }

export interface TeamPolicy {
  version: 1
  rules: PolicyRule[]
  effortFloor?: Partial<Record<Category, Effort>>
  /**
   * Optional (newer than 0.3.0): the exact model the team chose per kind of work, one per model
   * maker, such as `{ coding: { anthropic: 'claude-sonnet-5-5' } }`. Each tool uses the entry of the
   * maker whose models it runs; Claude Code uses `anthropic`. Never for the safety-floor kinds of
   * work (core/learn.ts NO_DOWNSHIFT). See the note at the top of this file for how it applies.
   */
  modelFor?: Partial<Record<Category, Partial<Record<ModelMaker, string>>>>
}

export const POLICY_MAX_RULES = 50
export const POLICY_MAX_PATH = 200
const PATH_OK = /^[A-Za-z0-9._*{}/,-]+$/
const TIERS: readonly string[] = ['haiku', 'sonnet', 'opus', 'fable']
const EFFORTS: readonly string[] = ['low', 'medium', 'high', 'xhigh', 'max']
const RULE_KEYS = new Set(['path', 'model', 'effort', 'review', 'risk'])
const TOP_KEYS = new Set(['version', 'rules', 'effortFloor', 'modelFor'])
const MODEL_ID = /^[a-z0-9][a-z0-9.-]{2,59}$/

/** Whether a model id is one of this maker's (by the start its ids share): a new model counts too. */
export const makersModel = (maker: ModelMaker, id: unknown): id is string => typeof id === 'string' && MODEL_ID.test(id) && id.startsWith(MAKER_PREFIX[maker]) && id.length > MAKER_PREFIX[maker].length + 1

const plain = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x)

/** Whether a policy is well formed; anything else, including an unknown key, refuses the whole of it. */
export function validTeamPolicy(x: unknown): x is TeamPolicy {
  if (!plain(x) || x.version !== 1 || !Array.isArray(x.rules) || x.rules.length > POLICY_MAX_RULES) return false
  if (Object.keys(x).some((k) => !TOP_KEYS.has(k))) return false
  for (const r of x.rules) {
    if (!plain(r) || Object.keys(r).some((k) => !RULE_KEYS.has(k))) return false
    if (typeof r.path !== 'string' || !r.path || r.path.length > POLICY_MAX_PATH || !PATH_OK.test(r.path) || r.path.includes('..')) return false
    if (r.model !== undefined && !TIERS.includes(r.model as string)) return false
    if (r.effort !== undefined && !EFFORTS.includes(r.effort as string)) return false
    if (r.review !== undefined && r.review !== 'always') return false
    if (r.risk !== undefined && r.risk !== 'risky' && r.risk !== 'critical') return false
  }
  if (x.effortFloor !== undefined) {
    if (!plain(x.effortFloor)) return false
    for (const [c, e] of Object.entries(x.effortFloor)) if (!(CATEGORIES as readonly string[]).includes(c) || !EFFORTS.includes(e as string)) return false
  }
  if (x.modelFor !== undefined) {
    if (!plain(x.modelFor)) return false
    for (const [c, byMaker] of Object.entries(x.modelFor)) {
      // A safety-floor kind of work keeps ModelMancer's own choice: a policy that names one is refused whole.
      if (!(CATEGORIES as readonly string[]).includes(c) || (NO_DOWNSHIFT as readonly string[]).includes(c) || !plain(byMaker) || !Object.keys(byMaker).length) return false
      for (const [m, id] of Object.entries(byMaker)) if (!(m in MAKER_PREFIX) || !makersModel(m as ModelMaker, id)) return false
    }
  }
  return true
}

/**
 * The model the team chose for this kind of work and maker, or null: none set, or a safety-floor
 * kind of work (checked again here, whatever the policy says).
 */
export function teamModelFor(policy: TeamPolicy | null | undefined, category: Category, maker: ModelMaker = 'anthropic'): string | null {
  if (NO_DOWNSHIFT.includes(category)) return null
  const id = policy?.modelFor?.[category]?.[maker]
  return makersModel(maker, id) ? id : null
}

const matchers = new Map<string, (path: string) => boolean>()
function ruleMatches(rule: PolicyRule, file: string): boolean {
  const pattern = rule.path.replace(/^\//, '')
  let m = matchers.get(pattern)
  if (!m) matchers.set(pattern, (m = globMatcher(pattern)))
  const p = file.replace(/^\//, '')
  return m(p) || m('/' + p)
}

export interface PolicyFloors {
  tier: Tier | null
  effort: Effort | null
  risk: PathRisk
  review: boolean
  /** The rules' patterns that matched, for reasons ("team rule payments/**"). */
  matched: string[]
}

/** The floors the policy sets for these files: the highest of every matching rule. */
export function policyFloors(policy: TeamPolicy | null | undefined, files: readonly string[]): PolicyFloors {
  const out: PolicyFloors = { tier: null, effort: null, risk: 'normal', review: false, matched: [] }
  if (!policy?.rules.length || !files.length) return out
  for (const r of policy.rules) {
    if (!files.some((f) => ruleMatches(r, f))) continue
    out.matched.push(r.path)
    if (r.model) out.tier = out.tier ? maxTier(out.tier, r.model) : r.model
    if (r.effort) out.effort = out.effort ? maxEffort(out.effort, r.effort) : r.effort
    if (r.risk) out.risk = higherRisk(out.risk, r.risk)
    if (r.review) out.review = true
  }
  return out
}

/**
 * A model floor the session can honour: Fable only where the plan includes it (a floor never spends
 * credits or reaches for a model the person turned off); otherwise Opus, the next strongest.
 */
export function reachableTier(t: Tier, limits: Pick<Limits, 'available' | 'fable'>): Tier {
  if (t === 'fable' && (limits.fable !== 'included' || !limits.available.includes('fable'))) return 'opus'
  return limits.available.includes(t) ? t : (['opus', 'sonnet', 'haiku'] as Tier[]).find((x) => limits.available.includes(x)) ?? t
}

/** The effort floor for a kind of work: the higher of the repository's and the dashboard's. */
export function effortFloorFor(category: Category, repo: Partial<Record<Category, Effort>> | undefined, policy: TeamPolicy | null | undefined): Effort | null {
  const a = repo?.[category]
  const b = policy?.effortFloor?.[category]
  return a && b ? maxEffort(a, b) : (a ?? b ?? null)
}
