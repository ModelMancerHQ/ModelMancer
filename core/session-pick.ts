// Which model and effort the next request gets, trials of a cheaper start, and the line that says so.

import type { TaskRead } from './classify'
import { askedLevel, asksCheaper, NO_DOWNSHIFT, raisedSince, TRIAL_RATE, trialDue, vocabBump } from './learn'
import { type Effort, EFFORTS, LADDERS, type Tier, TIERS, tierOf, USUAL_EFFORT } from './models'
import { rungBumpFor } from './paths'
import { costOf, effortRank, maxEffort, maxTier, minEffort, type Option, plan, rival, rungAt, rungBelow, type Situation, tierRank } from './planner'
import { effortFloorFor, policyFloors, reachableTier, teamModelFor } from './policy'
import { SECOND_OPINION_DEFAULTS } from './second'
import { CACHE_1H_MS, cacheCold, cacheTtl, type Env, limitsFor, type Receipt, type State, stepEffort, type Task } from './session-state'
import { kindName } from './words'

/** The rung index the task aims at right now (0: the lowest of its kind of work's ladder). */
export function rungIndex(t: Task, env: Env): number {
  return aimOf(t, env, askedLevel(t)).rung
}

/**
 * Where a task aims at a start level: a rung of its ladder, or one step below the lowest (`below`).
 * Below only when a cheaper start was asked for on routine work that nothing raises: never for the
 * floor kinds of work, risky readings or files, or once a check failed.
 */
function aimOf(t: Task, env: Env, level: number): { rung: number; below: boolean } {
  // A floor category (after a flaky check or a second opinion) never keeps a cheaper learned start.
  const start = NO_DOWNSHIFT.includes(t.category) || t.read.sensitive ? Math.max(0, level) : level
  const shift = start + (t.vocab ?? vocabBump(env.learned, t.text))
  const raised = rungBumpFor(t.pathRisk) + t.escalations
  const rung = Math.max(0, Math.min(baseRung(t.read, shift) + raised, LADDERS[t.category].length - 1))
  return { rung, below: start < 0 && belowLowest(t.read, shift) && raised === 0 && !t.minTier }
}

/**
 * The reading's rung after a learned, vocabulary or advised shift. A cheaper shift lowers only the
 * base, never below rung 0 (see belowLowest) and never on risky work; safety steps (risky paths,
 * escalations) go on top.
 */
export function baseRung(read: TaskRead, shift: number): number {
  return shift < 0 && read.risky ? read.bump : Math.max(0, read.bump + shift)
}

/** Whether a shift asks for less than the lowest rung. Normal work starts on that rung, so this is where a cheaper start has to act. */
export const belowLowest = (read: TaskRead, shift: number): boolean => !read.risky && !read.thinkMax && read.bump + shift < 0

/**
 * The least effort a model may run at because of the person's own setting; null where it asks for
 * none (medium and below are free to change). On their own model it is the level they set. On a
 * stronger one it is as far above that model's usual effort as theirs is above their model's: high is
 * what Sonnet runs at anyway, so it asks for nothing more on Opus than its medium, while xhigh asks for high there. Max stays max.
 */
export function ownEffort(s: Pick<State, 'baseTier' | 'baseEffort' | 'effortIsMinimum'>, tier: Tier): Effort | null {
  const own = s.baseEffort
  if (!own || effortRank(own) <= effortRank('medium')) return null
  if (s.effortIsMinimum || own === 'max' || tierRank(tier) <= tierRank(s.baseTier)) return own
  return EFFORTS[effortRank(own) + Math.min(0, effortRank(USUAL_EFFORT[tier]) - effortRank(USUAL_EFFORT[s.baseTier]))]!
}

/** The own effort per model, for the planner: what is compared is what would run. */
const leastEfforts = (s: State): Partial<Record<Tier, Effort>> => Object.fromEntries(TIERS.flatMap((t) => (ownEffort(s, t) ? [[t, ownEffort(s, t)!]] : [])))

/**
 * The person's own model and effort, as a request or the app says them. Claude Code tells the effort
 * only with the first request, after the task was planned: a task that has not run yet is then
 * planned again. One that has keeps its pick.
 */
export function withOwn(s: State, tier: Tier, effort: Effort | null, env: Env): State {
  if (s.baseTier === tier && s.baseEffort === effort) return s
  const next = { ...s, baseTier: tier, baseEffort: effort }
  const t = s.task
  if (!t || t.ran || t.usage.requests > 0) return next
  return planTask({ ...next, task: { ...t, choice: null, rival: null, switches: 0, cheaper: undefined } }, env)
}

/** Plans (or re-plans) the main conversation's model and effort for the current task. */
export function planTask(s: State, env: Env): State {
  const t = s.task
  if (!t) return s
  const asked = askedLevel(t)
  const low = pickAt(s, t, env, asked)
  // A cheaper step counts only when what runs costs less than it would have without it: the person's
  // own higher effort, a floor or a pin may hold it, and there may be nothing lower. Settled once, at
  // the task's start: what raises the task later does not change how it started, and one that did not
  // start cheaper keeps the usual pick, also when the person lowers their own effort on the way.
  const usual = asksCheaper(t) && !t.cheaper ? pickAt(s, t, env, asked + 1) : null
  const cheaper = asksCheaper(t) && (t.cheaper ?? costsLess(s, t, env, low, usual!, low.situation))
  const { chosen, teamModel, target, situation } = usual && !cheaper ? usual : low
  const alt = chosen ? rival(chosen, target, situation) : null
  const switches = t.choice && chosen && chosen.tier !== t.choice.tier ? t.switches + 1 : t.switches
  return { ...s, task: { ...t, choice: chosen, rival: alt, switches, teamModel, base: { tier: s.baseTier, effort: s.baseEffort }, ...(asksCheaper(t) ? { cheaper } : {}) } }
}

/** The task as it would start without the cheaper step it asked for: what a tool compares its own pick with (cli/route.ts, adapters/engine.ts). */
export const atUsualStart = (t: Task): Task => ({ ...t, learnedShift: t.learnedShift + (t.stretch ? 0 : 1), stretch: 0, trial: undefined, cheaper: undefined, choice: null, switches: 0 })

/** Whether one pick, as it would really run (applied: with the person's effort, the floors and the pins), costs less than another. */
function costsLess(s: State, t: Task, env: Env, pick: Pick<Picked, 'chosen' | 'teamModel'>, than: Pick<Picked, 'chosen' | 'teamModel'>, situation: Situation): boolean {
  const cost = (p: Pick<Picked, 'chosen' | 'teamModel'>) => {
    const a = applied({ ...s, messageEffort: null, messageEffortDelta: 0, task: { ...t, choice: p.chosen, teamModel: p.teamModel } }, env)
    return a ? costOf(a.tier, a.effort, situation).cost : 0
  }
  return cost(pick) < cost(than) - 1e-12
}

interface Picked {
  chosen: Option | null
  teamModel?: string
  target: { tier: Tier; effort: Effort }
  situation: Situation
}

/** The model and effort for the task at a start level, within the limits, the floors and the team's rules. */
function pickAt(s: State, t: Task, env: Env, level: number): Picked {
  const limits = limitsFor(s, env)
  const { rung, below } = aimOf(t, env, level)
  const target = below ? rungBelow(t.category) : rungAt(t.category, rung)
  const floor = maxTier(s.baseTier, t.minTier ?? s.baseTier)
  const situation = {
    category: t.category,
    current: cacheCold(s, env.now, limits) ? null : s.currentTier ?? s.baseTier,
    cacheHour: cacheTtl(s, limits) === CACHE_1H_MS,
    contextTokens: s.contextTokens,
    floor,
    limits,
    cal: env.cal,
    allowMax: t.read.thinkMax,
    least: leastEfforts(s),
    own: s.effortIsMinimum ? undefined : s.baseTier,
  }
  let chosen = plan(target, situation)
  // Hold the model within a task: at most one switch beyond the start, unless an escalation asks.
  // Holding re-plans on the held model, so effort, quality and cost stay consistent with it.
  if (chosen && t.choice && chosen.tier !== t.choice.tier && t.switches >= 1 && !t.minTier) {
    const held = t.choice.tier
    chosen = plan(target, { ...situation, floor: held, limits: { ...limits, available: [held] } }) ?? t.choice
  }
  // Nothing fits the constraints (an escalation floor above what is allowed): keep the last choice.
  chosen = chosen ?? t.choice
  // The team's model for this kind of work (an admin adopted it from the team's verdict): it takes
  // the place of ModelMancer's own model, even a cheaper one, at the effort this rung needs. Not
  // once an escalation asked for a stronger model (a failing check steps up as always), not where
  // the plan cannot use it (Fable on credits, a model this provider does not offer), and on risky
  // work only when it is no weaker than ModelMancer's own choice. Path rules and floors still raise
  // it afterwards (applied).
  const teamId = teamModelFor(env.policy, t.category)
  const teamTier = teamId ? tierOf(teamId) : null
  let teamModel: string | undefined
  if (teamId && teamTier && !(t.minTier && tierRank(t.minTier) > tierRank(teamTier))) {
    const risky = t.read.risky || t.pathRisk === 'risky' || t.pathRisk === 'critical'
    const team = plan(target, { ...situation, floor: teamTier, limits: { ...limits, available: limits.available.filter((x) => x === teamTier) } })
    if (team && (!risky || !chosen || tierRank(team.tier) >= tierRank(chosen.tier))) {
      chosen = team
      teamModel = teamId
    }
  }
  return { chosen, teamModel, target, situation }
}

// Trials of a cheaper start (the `trials` setting, on by default)
//
// Good results at the usual start do not say that less would do. So before a kind of work starts
// cheaper in a repository, some of its tasks try it first (core/learn.ts trialDue): one in five, one
// effort step lower, once the usual start has gone well for a while. The start moves down only when
// the trials hold up, and one that goes badly pauses them. Never:
//   - outside on mode, or with a pinned model or effort;
//   - for the safety kinds of work (NO_DOWNSHIFT), risky readings, large tasks, or a request to think
//     hard or that reads as harder than usual;
//   - when the rules are unsure of the kind of work;
//   - where the start is already raised or lowered (learned, advised or stretch mode).
// Everything that raises a task raises a trial too, and its commit is reviewed as cheaper work.

/** Whether a request is of the sort that may start cheaper: nothing asks for more care, and the kind of work is clear. */
const ordinary = (read: TaskRead): boolean => !read.quick && !read.risky && !read.sensitive && !read.thinkMax && read.bump <= 0 && read.confidence >= SECOND_OPINION_DEFAULTS.threshold

/**
 * The size under which a finished task's cost may be compared with that of cheaper starts, or null: a
 * task no trial could have been (risky, large, asked to think hard) costs more for reasons of its own.
 */
export const comparedAs = (t: Pick<Task, 'read' | 'size' | 'pathRisk'>): 'small' | 'medium' | null => (t.size.size !== 'large' && t.pathRisk === 'normal' && ordinary(t.read) ? t.size.size : null)

/** Whether a new task starts as a trial; the random source is asked last. */
export function trialWanted(s: Pick<State, 'mode' | 'pinTier' | 'pinEffort'>, env: Pick<Env, 'trials' | 'rand' | 'learned' | 'repo'>, read: TaskRead): boolean {
  if (env.trials === 'off' || s.mode !== 'on' || typeof env.rand !== 'function' || s.pinTier || s.pinEffort) return false
  // "Think hard", or a sign that it is harder than usual work, asks for more, not less.
  if (!ordinary(read)) return false
  return trialDue(env.learned, env.repo, read.category) && env.rand() < TRIAL_RATE
}

/**
 * What a request is about to run on. Above what the pick alone gives, the person raised it (a pin,
 * their own higher model or effort) or a team rule for a changed file did: a cheaper start then did
 * not run cheaper throughout. Floors that held from the start are no such raise.
 */
export function noteLift(s: State, env: Env, ran: { tier: Tier; effort: Effort }): State {
  const t = s.task
  if (!t?.cheaper || t.lifted || !t.choice) return s
  const own = applied({ ...s, baseTier: t.choice.tier, baseEffort: null, pinTier: null, pinEffort: null, messageEffort: null, messageEffortDelta: 0, task: { ...t, filesChanged: [] } }, env)
  const above = !!own && (tierRank(ran.tier) > tierRank(own.tier) || effortRank(ran.effort) > effortRank(own.effort))
  return above ? { ...s, task: { ...t, lifted: true } } : s
}

/** The model and effort a request of the task really ran at. */
export function noteRan(s: State, ran: { tier: Tier; effort: Effort }): State {
  if (!s.task) return s
  const key = `${ran.tier} ${ran.effort}`
  return { ...s, task: { ...s.task, ran: { ...s.task.ran, [key]: (s.task.ran?.[key] ?? 0) + 1 } } }
}

/** What a task's requests ran at, the most used first; the pick where nothing else is known. */
export function ranAt(t: Task, s: State): { tier: Tier; effort: Effort; n: number }[] {
  const pick = t.choice ?? { tier: s.baseTier, effort: s.baseEffort ?? ('medium' as const) }
  const own = `${pick.tier} ${pick.effort}`
  const list = Object.entries(t.ran ?? {}).sort(([a, n], [b, m]) => m - n || Number(b === own) - Number(a === own))
  return list.length ? list.map(([k, n]) => ({ tier: k.split(' ')[0] as Tier, effort: k.split(' ')[1] as Effort, n })) : [{ tier: pick.tier, effort: pick.effort, n: 1 }]
}

/** The start a task's kind of work normally has: a trial, like stretch mode, is no change of it. */
export const usualStart = (t: Pick<Task, 'learnedShift' | 'trial'>): number => (t.trial ? 0 : t.learnedShift)

/**
 * How much a finished task's good outcome counts towards a cheaper start: half when it is weak
 * (backed only by a commit), or from before 0.5.11 with the explore setting (another pick than its
 * level's). A bad outcome always counts fully.
 */
export function learnWeight(r: Pick<Receipt, 'weak' | 'explored'>): number {
  return r.weak || r.explored ? 0.5 : 1
}

/**
 * The optional cost suffix (` · task ~$0.40`): the typical work-based estimate made when the current
 * task began (core/estimate.ts, through fitCheck). Empty when there is no task or no estimate: a
 * number is never invented.
 */
export function costSuffix(cost: readonly [number, number] | null): string {
  const usd = cost?.[0]
  return typeof usd === 'number' && Number.isFinite(usd) && usd > 0 ? ` · task ~$${usd.toFixed(2)}` : ''
}

export interface Applied {
  tier: Tier
  effort: Effort
  /** Readable reasons for the status line and log. */
  reasons: string[]
  line: string
  /** The exact model to request, where the team chose one for this kind of work and the tier is still its own. */
  modelId?: string
}

/** What the next main-conversation request should use, or null to leave it alone. */
export function applied(s: State, env: Env): Applied | null {
  if (s.mode === 'off') return null
  const t = s.task
  let tier: Tier = s.baseTier
  let effort: Effort = s.baseEffort ?? 'medium'
  /** The effort the pick alone gives, before this message and the person's own setting. */
  let planned: Effort = effort
  const reasons: string[] = []
  // The team's model, while the policy in force still names it (an admin may turn it off mid-task).
  const teamModel = t?.teamModel && teamModelFor(env.policy, t.category) === t.teamModel ? t.teamModel : null
  if (t?.choice) {
    // The person's own model is a floor for ModelMancer's choice; the team's model replaces both.
    tier = teamModel ? t.choice.tier : maxTier(t.choice.tier, s.baseTier)
    effort = t.choice.effort
    if (teamModel) reasons.push(`team's model for ${kindName(t.category)}`)
    reasons.push(...t.read.reasons)
    if (t.pathLabels.length) reasons.push(`touches ${t.pathLabels.slice(0, 2).join(', ')}`)
    if (t.escalations) reasons.push(`raised ${t.escalations === 1 ? 'once' : `${t.escalations} times`}`)
    // Think high, type low: plan one effort level above the build level, same model.
    if (t.phase === 'plan') {
      effort = minEffort(stepEffort(effort, 1), t.choice.tier === 'fable' ? 'high' : 'xhigh')
      reasons.push('planning')
    }
    const floor = effortFloorFor(t.category, env.team.effortFloor, env.policy)
    if (floor) effort = maxEffort(effort, floor)
    if (t.pathRisk === 'critical' || t.pathRisk === 'risky' || t.read.risky) effort = maxEffort(effort, 'high')
    // The team's floors for the files this task touches: at least this model and effort.
    const pf = policyFloors(env.policy, t.filesChanged)
    if (pf.tier) {
      const floorTier = reachableTier(pf.tier, env.limits)
      if (tierRank(floorTier) > tierRank(tier)) tier = floorTier
    }
    if (pf.tier || pf.effort) reasons.push(`team rule ${pf.matched[0]}`)
    planned = effort
  }
  // A routine step, as long as it stays one.
  if (t?.read.quick && !t.escalations && !t.filesChanged.length && !t.touched) effort = 'low'
  // Per message: progress questions go low; pace nudges by one step, never under risky floors.
  if (s.messageEffort) effort = s.messageEffort
  else if (s.messageEffortDelta) {
    const risky = !!t && (t.read.risky || t.pathRisk === 'critical' || t.pathRisk === 'risky')
    const nudged = stepEffort(effort, s.messageEffortDelta)
    effort = risky ? maxEffort(nudged, 'high') : maxEffort(nudged, 'low')
    if (effortRank(nudged) > effortRank('xhigh') && !t?.read.thinkMax) effort = 'xhigh'
  }
  // The floors hold for every message: a status question or a quick reply may continue the work.
  if (t?.choice) {
    const floor = effortFloorFor(t.category, env.team.effortFloor, env.policy)
    if (floor) effort = maxEffort(effort, floor)
    if (t.pathRisk === 'critical' || t.pathRisk === 'risky' || t.read.risky) effort = maxEffort(effort, 'high')
    if (t.read.sensitive) effort = maxEffort(effort, 'medium')
    const pf = policyFloors(env.policy, t.filesChanged)
    if (pf.effort) effort = maxEffort(effort, pf.effort)
  }
  // The person's own higher effort is respected: the pick holds it already, what came after it (a quick step, the pace) may not.
  const own = ownEffort(s, tier)
  if (own && !s.messageEffort) effort = maxEffort(effort, own)
  if (env.limits.maxEffort) effort = minEffort(effort, env.limits.maxEffort)
  if (s.pinTier) {
    tier = s.pinTier
    reasons.unshift(`pinned ${s.pinTier}`)
  }
  if (s.pinEffort) {
    effort = s.pinEffort
    reasons.unshift(`pinned ${s.pinEffort}`)
  }
  const idle = !reasons.length
  if (idle) reasons.push('no task yet')
  const modelId = teamModel && !s.pinTier && tierOf(teamModel) === tier ? teamModel : undefined
  // While the trial runs as it started: a failed check or a risky file raises it, and then it is none.
  const trying = s.mode === 'on' && !s.pinTier && !s.pinEffort && !!t?.trial && !!t.cheaper && !raisedSince(t) && tier === t.choice?.tier && effortRank(effort) <= effortRank(planned)
  // What runs now, not what was asked for too late.
  const held = s.mode === 'on' && env.heldEffort && env.heldEffort !== effort ? env.heldEffort : null
  // Before a task there is no pick to show yet, only the mode.
  const line = idle ? `${s.mode === 'on' ? 'on' : 'watching'} · no task yet` : `${pickLine(s, tier, held ?? effort)}${held ? `, ${effort} from your next message` : ''} · ${shortReasons(reasons)}${trying ? ' · trying a cheaper start' : ''}`
  // A model ModelMancer does not know runs as the person set it.
  const shown = s.otherModel ? `not changing ${s.otherModel.slice(0, 40)} · ModelMancer doesn't know this model` : line
  return { tier, effort, reasons, line: shown, ...(modelId ? { modelId } : {}) }
}

/** The first two reasons, as far as they fit the status line's width; the first always. `/mancer status` has them all. */
const shortReasons = (reasons: readonly string[]): string => {
  const first = clip(reasons[0] ?? '', 48)
  return reasons[1] && first.length + reasons[1].length <= 46 ? `${first}, ${reasons[1]}` : first
}
const clip = (x: string, n: number): string => (x.length > n ? `${x.slice(0, n - 1).trimEnd()}…` : x)

export const cap = (x: string) => x.charAt(0).toUpperCase() + x.slice(1)

/**
 * A note about a change of pick. In on mode it was made: "ModelMancer: npm test failed again → more
 * effort (Opus high)". Watching (observe mode) nothing changes, so it says what it would do and how
 * to let it: "ModelMancer (watching): npm test failed again; it would add effort (Opus high). /mancer
 * on lets it."
 */
export function changeNote(s: Pick<State, 'mode'>, what: string, done: string, would: string): string {
  return s.mode === 'observe' ? `ModelMancer (watching): ${what}; it would ${would}. /mancer on lets it.` : `ModelMancer: ${what} → ${done}`
}

/**
 * The pick as the status line shows it. The app's own picker sits beside the line and keeps showing
 * the person's setting, so the line speaks only of this request: "this request: Opus high", or
 * "this request: Opus medium, your setting" when nothing changes. In observe mode nothing is changed, so it
 * says what it would use: "would use Opus high", or "would keep Opus medium (your setting)".
 */
export function pickLine(s: State, tier: Tier, effort: Effort): string {
  const sent = `${cap(tier)} ${effort}`
  // "your setting" only when it is known to be the same; an unknown effort may differ.
  const same = tier === s.baseTier && s.baseEffort !== null && effort === s.baseEffort
  if (s.mode === 'observe') return same ? `would keep ${sent} (your setting)` : `would use ${sent}`
  return `this request: ${sent}${same ? ', your setting' : ''}`
}
