// The pick for a conversation, a helper agent or a reviewer: from the provider's own table, within team rules
// and what the person set, replanned as the task turns out.

import { type Chat, DEFAULT_OPTIONS, type KeptTask, type Options, replan, route, type RouteResult, STRETCH_NOTE } from '../cli/route'
import type { Advice } from '../core/advice'
import type { CommunityDefaults } from '../core/community'
import { COMMUNITY_DEFAULTS } from '../core/community-defaults'
import { emptyLearned, type Learned, mergePeers } from '../core/learn'
import { type Effort, EFFORTS, MODEL_IDS, quality, type Tier, tierOf, TIERS } from '../core/models'
import type { PathRisk } from '../core/paths'
import { effortFloorFor, type ModelMaker, policyFloors, teamModelFor } from '../core/policy'
import { pickFor, PROVIDER_TABLES, type ProviderId, providerModel } from '../core/providers'
import { defaultEnv, initialState, onAgentSpawn } from '../core/session'
import { stretchByEstimate } from './engine-limits'
import { type Conversation, inTool, type Settings, type Task, type TurnPick } from './engine-state'

const vendorOf = (p: ProviderId): Options['vendor'] => (p === 'anthropic' ? 'claude' : p)

// The adapters apply the provider's API ids themselves, so route() is asked as for a tool that
// takes every effort and any model id (OpenCode's entry); the tool's own offer is `st.only`.
export const optionsFor = (st: Settings): Options => ({ ...DEFAULT_OPTIONS, floor: st.floor, effort: st.effort, fable: st.fable, vendor: vendorOf(st.provider), tool: 'opencode', repo: false, fixedEffort: st.fixedEffort ?? null, stretch: stretchFor(st).mode })

/** Stretch as the plugin decides it (core/session.ts stretchWanted): auto turns on from the limit estimate, as from a forecast in Claude Code. */
function stretchFor(st: Settings): { mode: 'auto' | 'on' | 'off'; why: string | null } {
  const mode = st.stretch ?? 'auto'
  if (mode !== 'auto' || st.provider !== 'anthropic') return { mode, why: null }
  const why = stretchByEstimate(st.limits ?? null)
  return why ? { mode: 'on', why } : { mode, why: null }
}

// Claude picks learn their start as in Claude Code; other providers learn per model and effort.
/** Pooled community outcomes per provider model: an add-on's fresher defaults, else the ones this release shipped. */
const pooledFor = (st: Settings) => (st.defaults ?? COMMUNITY_DEFAULTS)?.providers ?? null

/** The add-on's learning as settings fields (none when it handed over nothing, or reading it failed). */
export function learningOf(read: (() => { peers: readonly Learned[]; advice: Advice | null; defaults: CommunityDefaults | null }) | undefined): Pick<Settings, 'peers' | 'advice' | 'defaults'> {
  try {
    const l = read?.()
    return l ? { peers: l.peers, advice: l.advice, defaults: l.defaults } : {}
  } catch {
    return {}
  }
}

/** This machine's learned starts for Claude picks, merged with the peers' (core/learn.ts mergePeers) for decisions only. */
const learnedFor = (st: Settings) => (st.provider !== 'anthropic' ? null : st.peers?.length ? mergePeers(st.learned ?? emptyLearned(), st.peers) : st.learned ?? null)

/** The conversation's size and its warm cache, for pricing a switch as Claude Code does. Without a known request (Gemini CLI, a new one): none. */
function chatOf(c: Conversation): Chat | null {
  if (c.provider !== 'anthropic' || !c.lastRequestAt || !c.contextTokens) return null
  const role = c.served ? providerModel('anthropic', c.served)?.role ?? null : null
  return role ? { contextTokens: c.contextTokens, currentTier: role, lastMainRequestAt: c.lastRequestAt, cacheTtlMs: c.cacheTtlMs ?? null } : null
}

/** What the planner takes besides the task, as Claude Code gives it (core/session.ts Env). */
export const moreFor = (st: Settings, c?: Conversation) => ({ trials: st.trials ?? ('on' as const), rand: st.provider === 'anthropic' ? st.rand ?? Math.random : undefined, chat: c ? chatOf(c) : null, learned: learnedFor(st), ranges: st.ranges ?? null, advice: st.provider === 'anthropic' ? st.advice ?? null : null, community: st.defaults ?? null })

/** The engine's pick for a task, from the provider's own table. Null when it has nothing to offer. */
export function pickTask(text: string, st: Settings, now: number): TurnPick | null {
  return planned(text, st, now)?.pick ?? null
}

/**
 * The pick for the message that starts a task, the plugin's task to keep for it (without the text)
 * and what it attaches for the model.
 */
export function planned(text: string, st: Settings, now: number, c?: Conversation): { pick: TurnPick; kept: KeptTask | null; context: string[]; stretchNote: string | null } | null {
  const r = route(text, optionsFor(st), st.repo, null, now, st.outcomes, { ...moreFor(st, c), keep: true })
  const pick = toPick(r, st)
  if (!pick) return null
  const context = [...(allows(st, 'reminders') ? r.context?.reminders ?? [] : []), ...(allows(st, 'delegation') && r.context?.split ? [r.context.split] : [])]
  // The plugin's stretch note, in this tool's terms (route reads the task as on mode does).
  const said0 = (r.startNotes ?? []).find((n) => n.startsWith(STRETCH_NOTE))
  // Turned on by the limit estimate: the note says why, as the plugin's says it from a forecast.
  const why = stretchFor(st).why
  const said = said0 && why ? said0.replace('stretch mode, turned on.', `stretch mode, ${why}.`) : said0
  const stretchNote = said ? inTool(st.mode === 'on' ? said : said.replace('Routine work runs', 'Routine work would run'), st.tool) : null
  return { pick, kept: r.kept ?? null, context, stretchNote }
}

/** Whether text for the model of this kind is sent: on mode, and not turned off (as the plugin's options). */
export const allows = (st: Settings, kind: 'reminders' | 'delegation') => st.mode === 'on' && st[kind] !== false

/**
 * Something happened to the task (a file changed, a check ran): the plugin's own handler runs on its
 * task, in the environment the pick was made in, and the pick follows it, as in Claude Code. The
 * escalations it counted and a hand-back (askedForHelp) carry over; its notes wait in `notes`.
 */
export function carryOn(c: Conversation, st: Settings, now: number, f: Parameters<typeof replan>[6], repick = true): Conversation {
  const t = c.task
  if (!t?.kept) return c
  const s = { ...st, provider: c.provider }
  const r = replan(t.kept, optionsFor(s), s.repo, now, s.outcomes, moreFor(s, c), f)
  if (!r) return c
  const notes = [...(c.notes ?? []), ...r.notes].slice(-10)
  const context = [...(c.context ?? []), ...r.context].slice(-5)
  const extra = { ...(notes.length ? { notes } : {}), ...(context.length ? { context } : {}) }
  // A step that does not re-plan (a tool ran): the pick stays as it is.
  if (!repick) return { ...c, task: { ...t, kept: r.kept }, ...extra }
  const before = t.kept.task
  const after = r.kept.task
  // The reasons that came with this step first: they are why the pick changed.
  const fresh = r.result.reasons.filter((x) => !t.pick.reasons.includes(x))
  const p = toPick({ ...r.result, reasons: [...fresh, ...r.result.reasons.filter((x) => !fresh.includes(x))] }, s)
  // The plugin asked for a stronger model: one role above the model that runs now (the team's
  // included), in this provider's table; Fable only where the plan includes it. Claude's own step
  // (minTier) counts too.
  const last = after.escalationsBy[after.escalationsBy.length - 1]
  const asked = after.escalationsBy.length > before.escalationsBy.length && last?.kind === 'model'
  let stepUp = t.stepUp
  if (asked) {
    const now = currentPick(c, s)
    const role = now ? providerModel(s.provider, now.model)?.role ?? null : null
    const above = role ? TIERS[Math.min(RANK(role) + 1, TIERS.length - 1)]! : null
    const up: Tier | null = above === 'fable' && (s.provider !== 'anthropic' || s.fable !== 'included') ? 'opus' : above
    const want = [up, after.minTier, stepUp].filter((x): x is Tier => !!x).sort((a, b) => RANK(b) - RANK(a))[0]
    if (want) stepUp = want
  }
  const task: Task = {
    ...t,
    kept: r.kept,
    escalations: t.escalations + Math.max(0, after.escalations - before.escalations),
    ...(after.signals.askedForHelp && !t.signals.askedForHelp ? { signals: { ...t.signals, askedForHelp: true } } : {}),
    ...(stepUp ? { stepUp } : {}),
    ...(p ? { pick: { ...p, ...(t.pick.learn ? { learn: t.pick.learn } : {}) } } : {}),
  }
  return { ...c, task, ...(p && c.pick ? { pick: task.pick } : {}), ...extra }
}

/** The settings for this conversation: without the models found unavailable here, observing once it stepped back. */
export function avoiding(st: Settings, c: Conversation): Settings {
  if (!c.unavailable?.length && !c.observing) return st
  const all = st.only ?? PROVIDER_TABLES[st.provider].models.map((m) => m.id)
  return { ...st, ...(c.unavailable?.length ? { only: all.filter((id) => !c.unavailable!.includes(id)) } : {}), ...(c.observing ? { mode: 'observe' as const } : {}) }
}

/**
 * The table model an API's answer names: its id, or the id with a date or version after it
 * (gpt-6.2-sol-2026-11-01, gemini-4-neon-001); for Claude, the role's current model, as the plugin
 * reads a response's model (core/models.ts tierOf). Null when it is none of this provider's.
 */
export function answeredModel(provider: ProviderId, answered: string): string | null {
  if (provider === 'anthropic') {
    const t = tierOf(answered)
    return t ? MODEL_IDS.anthropic[t] ?? null : null
  }
  const a = answered.toLowerCase().replace(/^models\//, '')
  let best: string | null = null
  for (const m of PROVIDER_TABLES[provider].models) {
    const id = m.id.toLowerCase()
    if ((a === id || a.startsWith(`${id}-`) || a.startsWith(`${id}@`)) && (!best || id.length > best.length)) best = m.id
  }
  return best
}

/**
 * The model that answered a request ModelMancer set, checked as Claude Code checks it (core/session.ts
 * onMainResponse): a different one means the pick is not served here (an account without it, a
 * gateway, a safety fallback). It is not picked again in this conversation; once two picks were
 * answered by other models, something else decides the model, and the conversation steps back to
 * observing. Claude picks are compared by role, as the plugin does. On mode only.
 */
export function onAnswered(c: Conversation, requested: string, answered: string | null, st: Settings): Conversation {
  if (st.mode !== 'on' || c.observing || !answered) return c
  const got = answeredModel(c.provider, answered)
  const want = c.provider === 'anthropic' ? answeredModel('anthropic', requested) : requested
  if (!got || !want || got === want || (c.unavailable ?? []).includes(want)) return c
  const name = (id: string) => providerModel(c.provider, id)?.name ?? id
  const unavailable = [...(c.unavailable ?? []), want]
  const observing = unavailable.length >= 2
  const notes = [
    ...(c.notes ?? []),
    `ModelMancer: ${name(want)} was answered by ${name(got)}; not picking ${name(want)} again in this conversation`,
    ...(observing ? ['ModelMancer: another setting, gateway or router is choosing the model here, so ModelMancer only observes this conversation.'] : []),
  ]
  return { ...c, unavailable, notes, ...(observing ? { observing: true, ...(c.task ? { task: { ...c.task, observed: true } } : {}) } : {}) }
}

/** route()'s pick in the provider's own terms. */
export function toPick(r: RouteResult, st: Settings): TurnPick | null {
  const claude = st.provider === 'anthropic'
  const apiId = st.provider === 'anthropic' ? MODEL_IDS.anthropic[r.tier] ?? null : PROVIDER_TABLES[st.provider].models.find((m) => m.name === r.modelName)?.id ?? null
  if (!apiId) return null
  const risky = { ...(r.risky ? { risky: true } : {}), ...(claude && r.learn ? { learn: r.learn } : {}) }
  const requests = r.estimate.requests ? { requests: r.estimate.requests } : {}
  if (st.only && !st.only.includes(apiId)) return narrowTo(st, r.category, r.tier, r.effort, { category: r.category, size: r.size, reasons: r.reasons.slice(0, 3), estimate: r.estimate.usd, ...requests, ...risky })
  const name = st.provider === 'anthropic' ? `Claude ${r.tier.charAt(0).toUpperCase()}${r.tier.slice(1)}` : r.modelName ?? apiId
  const need = r.calibration?.target ?? `${r.tier} ${r.effort}`
  return { provider: st.provider, model: apiId, modelName: name, effort: r.effort, need, category: r.category, size: r.size, reasons: r.reasons.slice(0, 3), estimate: r.estimate.usd, ...requests, ...risky }
}

/** When the tool offers fewer models than the table: the provider's pick among the ones it offers. */
function narrowTo(st: Settings, category: string, tier: Tier, effort: Effort, rest: Pick<TurnPick, 'category' | 'size' | 'reasons' | 'estimate' | 'requests' | 'risky' | 'learn'>): TurnPick | null {
  const cat = (category === 'follow-up' ? 'coding' : category) as Parameters<typeof quality>[0]
  const p = pickFor({ provider: st.provider, category: cat, need: quality(cat, tier, effort), floor: st.floor, minEffort: st.effort && EFFORTS.indexOf(st.effort) > 1 ? st.effort : null, fixedEffort: st.fixedEffort ?? null, only: st.only, balancedEffort: effort, local: st.outcomes, pooled: pooledFor(st) })
  if (!p) return null
  return { provider: st.provider, model: p.model.id, modelName: p.model.name, effort: p.effort, need: `${tier} ${effort}`, ...rest, reasons: [...rest.reasons, ...p.reasons].slice(0, 3) }
}

/** A pinned role or effort (m:opus, m:high) in the provider's own terms. */
export function pinned(p: TurnPick, c: Conversation, st: Settings): TurnPick {
  let out = p
  if (c.pinTier) {
    const models = PROVIDER_TABLES[st.provider].models.filter((m) => !st.only || st.only.includes(m.id))
    // The provider's model with that role, or the nearest stronger one, or its strongest.
    const want = TIERS.indexOf(c.pinTier)
    const m = models.find((x) => TIERS.indexOf(x.role) === want) ?? models.find((x) => TIERS.indexOf(x.role) > want) ?? models[models.length - 1]
    if (m) {
      const { teamModel: _, ...own } = out
      out = { ...own, model: m.id, modelName: m.name, effort: m.efforts.includes(out.effort) ? out.effort : nearestEffort(m.efforts, out.effort) }
    }
  }
  if (c.pinEffort) {
    const m = providerModel(st.provider, out.model)
    out = { ...out, effort: m ? nearestEffort(m.efforts, c.pinEffort) : c.pinEffort }
  }
  return out
}

/** The nearest effort a model accepts: never lower when it can be helped. */
export function nearestEffort(allowed: readonly Effort[], e: Effort): Effort {
  const i = EFFORTS.indexOf(e)
  return EFFORTS.slice(i).find((x) => allowed.includes(x)) ?? [...EFFORTS.slice(0, i)].reverse().find((x) => allowed.includes(x)) ?? e
}

export const RANK = (t: Tier) => TIERS.indexOf(t)

/**
 * The pick in force for a conversation; null when off. In order, as in the Claude Code plugin
 * (core/session.ts planTask and applied): the task's own pick, which follows the plugin's handling
 * of changed files and failing checks (carryOn); the team's model for this kind of
 * work in its place where it applies (teamPick), or, once a check kept failing on it, at least the
 * stronger role it stepped up to; the person's pins (m:opus replaces the model, the team's included;
 * m:high sets the effort); then the team's floors, which may raise the model above the team's.
 */
export function currentPick(c: Conversation, st: Settings): TurnPick | null {
  if (c.off || !c.pick) return null
  const s = { ...avoiding(st, c), provider: c.provider }
  const files = c.task?.files ?? []
  // The pick for this message: the task's, as the plugin re-planned it, with this message's own effort.
  let p = c.pick
  // A model another one answered for (onAnswered): the provider's pick for the same need among the
  // others, as the plugin's planner leaves out a role found unavailable; kept when none is left.
  if (c.unavailable?.includes(p.model)) {
    const [t, e] = p.need.split(' ')
    const tier = (TIERS as readonly string[]).includes(t ?? '') ? (t as Tier) : providerModel(s.provider, p.model)?.role ?? 'sonnet'
    const effort = (EFFORTS as readonly string[]).includes(e ?? '') ? (e as Effort) : p.effort
    p = narrowTo(s, p.category, tier, effort, { category: p.category, size: p.size, reasons: p.reasons, estimate: p.estimate, ...(p.risky ? { risky: true } : {}) }) ?? p
  }
  const step = c.task?.stepUp
  let team = c.pinTier || c.task?.teamEnded ? null : teamPick(p, s, files)
  // An escalation asked for a stronger model than the team's: the team's model gives way (as in planTask).
  if (team && step && RANK(providerModel(s.provider, team.model)?.role ?? 'haiku') < RANK(step)) team = null
  if (team) p = team
  else if (c.task?.stepUp) p = raiseRole(p, c.task.stepUp, null, s, 'a check kept failing: stronger model')
  // A held commit reviewed by the main model itself: on the plugin's reviewer model until the next commit runs.
  if (c.task?.reviewHeld && s.reviewer === 'self') {
    const r = reviewerFor(s, c.task.reviewHeld)
    if (r && RANK(providerModel(s.provider, r.model)?.role ?? 'haiku') >= RANK(providerModel(s.provider, p.model)?.role ?? 'haiku')) {
      const { teamModel: _, ...rest } = p
      p = { ...rest, model: r.model, modelName: r.modelName, effort: r.effort, reasons: ['a commit is held for review: the reviewer\'s model', ...p.reasons].slice(0, 3) }
    }
  }
  p = withPolicy(pinned(p, c, s), files, s)
  // The team's model only while the request still runs on it (a team rule may have raised it).
  if (p.teamModel && p.teamModel !== p.model) {
    const { teamModel: _, ...rest } = p
    p = rest
  }
  return p
}

export const categoryOf = (c: string) => (c === 'follow-up' ? 'coding' : c) as Parameters<typeof quality>[0]

/**
 * The team's model for this kind of work in place of the own pick, or null to keep the own pick.
 * The rules of core/session.ts planTask: the policy's model for the maker of this provider
 * (core/policy.ts teamModelFor: never for security, debugging, architecture, analysis or
 * orchestration); only a model in the provider's table that the tool offers (`only`), and Fable
 * only where the plan includes it; not below the person's floor setting; on risky work (its
 * words, or a team rule marking a changed file risky) never a weaker model role than the own pick.
 * The effort is what the task needs on that model, never below the person's explicit higher effort.
 */
export function teamPick(p: TurnPick, st: Settings, files: readonly string[] = []): TurnPick | null {
  const category = categoryOf(p.category)
  const id = teamModelFor(st.policy, category, p.provider as ModelMaker)
  const m = id ? providerModel(p.provider, id) : null
  if (!id || !m || (st.only && !st.only.includes(id))) return null
  if (m.role === 'fable' && st.fable !== 'included') return null
  if (RANK(m.role) < RANK(st.floor)) return null
  const own = providerModel(p.provider, p.model)
  const risky = !!p.risky || policyFloors(st.policy, files).risk !== 'normal'
  if (risky && own && RANK(m.role) < RANK(own.role)) return null
  const reasons = [`team's model for ${category}`, ...p.reasons].slice(0, 3)
  if (id === p.model) return { ...p, teamModel: id, reasons }
  const [tier, effort] = p.need.split(' ') as [Tier, Effort]
  const minEffort = st.effort && EFFORTS.indexOf(st.effort) > EFFORTS.indexOf('medium') ? st.effort : null
  const need = TIERS.includes(tier) && EFFORTS.includes(effort) ? quality(category, tier, effort) : null
  const at = need === null ? null : pickFor({ provider: p.provider, category, need, minEffort, allowMax: p.effort === 'max', fixedEffort: st.fixedEffort ?? null, only: [id], hard: true, balancedEffort: p.effort, local: st.outcomes, pooled: pooledFor(st) })
  const e = at?.effort ?? nearestEffort(m.efforts, minEffort && EFFORTS.indexOf(minEffort) > EFFORTS.indexOf(p.effort) ? minEffort : p.effort)
  return { ...p, model: id, modelName: m.name, effort: e, teamModel: id, reasons }
}

/** The provider's cheapest model with at least this role (its strongest when it has none that high), if stronger than the pick's. */
function raiseRole(p: TurnPick, floor: Tier, effortFloor: Effort | null, st: Settings, reason: string | null): TurnPick {
  const category = categoryOf(p.category)
  const want = TIERS.indexOf(floor)
  const now = providerModel(p.provider, p.model)
  if (!now || TIERS.indexOf(now.role) >= want) return p
  const top = Math.max(...PROVIDER_TABLES[p.provider].models.filter((m) => !st.only || st.only.includes(m.id)).map((m) => TIERS.indexOf(m.role)))
  const floorTier = TIERS[Math.min(want, top)]!
  const up = pickFor({ provider: p.provider, category, need: quality(category, floorTier, effortFloor ?? p.effort), floor: floorTier, minEffort: effortFloor, fixedEffort: st.fixedEffort ?? null, only: st.only, hard: true, local: st.outcomes, pooled: pooledFor(st) })
  if (!up || TIERS.indexOf(up.model.role) <= TIERS.indexOf(now.role)) return p
  const { teamModel: _, ...rest } = p
  return { ...rest, model: up.model.id, modelName: up.model.name, effort: EFFORTS.indexOf(up.effort) > EFFORTS.indexOf(p.effort) ? up.effort : nearestEffort(up.model.efforts, p.effort), ...(reason ? { reasons: [reason, ...p.reasons].slice(0, 3) } : {}) }
}

/**
 * The team's floors on a pick: at least the model role and effort its path rules name for the files
 * the task changed, and at least its effort floor for the kind of work. Never lower: a pick already
 * above a floor stays as it is. The model is the provider's own cheapest one with that role or above.
 */
export function withPolicy(p: TurnPick, files: readonly string[], st: Settings): TurnPick {
  const policy = st.policy
  if (!policy) return p
  const category = (p.category === 'follow-up' ? 'coding' : p.category) as Parameters<typeof quality>[0]
  const pf = policyFloors(policy, files)
  const ef = effortFloorFor(category, undefined, policy)
  const effortFloor = [pf.effort, ef].filter((e): e is Effort => !!e).sort((a, b) => EFFORTS.indexOf(b) - EFFORTS.indexOf(a))[0] ?? null
  let out = p
  const reasons: string[] = pf.matched.slice(0, 2).map((m) => `team rule ${m}`)
  if (ef && !reasons.length) reasons.push(`team floor for ${category}`)
  // Fable has no counterpart elsewhere: the strongest role a provider has stands in for it.
  if (pf.tier) out = raiseRole(out, pf.tier, effortFloor, st, null)
  if (effortFloor && EFFORTS.indexOf(out.effort) < EFFORTS.indexOf(effortFloor)) {
    const m = providerModel(out.provider, out.model)
    const raised = m ? nearestEffort(m.efforts, effortFloor) : effortFloor
    if (EFFORTS.indexOf(raised) > EFFORTS.indexOf(out.effort)) out = { ...out, effort: raised }
  }
  return out === p ? p : { ...out, reasons: [...reasons, ...p.reasons].slice(0, 3) }
}

/**
 * A helper's pick: the plugin's helper reading of the brief, then the provider's own model for it.
 * As in Claude Code (core/session.ts onAgentSpawn): a learner's advice for helpers of this job and
 * kind of work (Claude picks), and the parent task's risky files raise a helper that writes code.
 */
export function helperPick(brief: string, parentModel: string | null, st: Settings, parent: KeptTask | null = null): TurnPick | null {
  const p = helperPickRaw(brief, parentModel, st, parent)
  // The team's effort floor for the helper's kind of work holds for helpers too.
  return p ? withPolicy(p, [], st) : null
}

function helperPickRaw(brief: string, parentModel: string | null, st: Settings, parent: KeptTask | null): TurnPick | null {
  const parentTier = (parentModel && providerModel(st.provider, parentModel)?.role) || 'sonnet'
  const claude = st.provider === 'anthropic'
  const limits = { available: claude ? TIERS.filter((t) => t !== 'fable' || st.fable !== 'off') : TIERS.filter((t) => t !== 'fable'), fable: claude ? st.fable : ('off' as const), interactive: false, quotaUsed: null, maxEffort: null }
  const state = parent ? { ...initialState('on'), task: parent.task } : initialState('on')
  const a = onAgentSpawn(state, brief, { ...defaultEnv(0), repo: st.repo.name, limits, advice: claude ? (st.advice ?? null) : null }, { parentTier })
  if (!a) return null
  const rest = { category: a.category, size: 'small' as const, reasons: a.reasons.slice(0, 3), estimate: null }
  if (st.provider === 'anthropic') {
    const id = MODEL_IDS.anthropic[a.tier]
    if (!id || (st.only && !st.only.includes(id))) return narrowTo(st, a.category, a.tier, a.effort, rest)
    return { provider: 'anthropic', model: id, modelName: `Claude ${a.tier.charAt(0).toUpperCase()}${a.tier.slice(1)}`, effort: a.effort, need: `${a.tier} ${a.effort}`, ...rest }
  }
  return narrowTo(st, a.category, a.tier, a.effort, rest)
}

/**
 * The plugin's reviewer for a held commit (hooks/register.ts: Opus xhigh; Fable high for critical
 * files where Fable is included), as the provider's own model: the cheapest one with at least that
 * role that reaches a review at that level, else its strongest.
 */
export function reviewerFor(st: Settings, risk: PathRisk): TurnPick | null {
  const fable = st.provider === 'anthropic' && st.fable === 'included' && risk === 'critical' && (!st.only || st.only.includes(MODEL_IDS.anthropic.fable ?? ''))
  const [tier, effort]: [Tier, Effort] = fable ? ['fable', 'high'] : ['opus', 'xhigh']
  const rest = { category: 'review', size: 'small' as const, reasons: ['commit review'], estimate: null }
  if (st.provider === 'anthropic') {
    const id = MODEL_IDS.anthropic[tier]
    if (id && (!st.only || st.only.includes(id))) return { provider: 'anthropic', model: id, modelName: `Claude ${tier.charAt(0).toUpperCase()}${tier.slice(1)}`, effort, need: `${tier} ${effort}`, ...rest }
  }
  const p = pickFor({ provider: st.provider, category: 'review', need: quality('review', tier, effort), floor: tier, fixedEffort: st.fixedEffort ?? null, only: st.only, hard: true, local: st.outcomes, pooled: pooledFor(st) })
  return p ? { provider: st.provider, model: p.model.id, modelName: p.model.name, effort: p.effort, need: `${tier} ${effort}`, ...rest } : null
}
