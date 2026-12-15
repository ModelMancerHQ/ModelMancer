// Day-one model verdicts: when a new model appears in the tables, what this person's own results
// say about it, kind of work by kind of work: "switch these kinds of work, keep the rest".
//
// It claims nothing without data, and uses only this person's own results on this machine. A kind
// of work gets "switch" only on enough of them with the new model:
// at least as many tasks as a promotion needs (core/learn.ts MIN_TASKS_DOWN), no more going badly
// than on the current pick (within 2 points) when the new model is cheaper, and clearly fewer (5
// points) when it costs more. A cheaper model is never switched to for the safety-floor kinds of
// work. With too few results, the verdict is "no verdict yet", with the published scores shown
// apart as published scores, never as a result.
//
// The full day-one verdict (the person's own benchmark of past commits, benchmarks pooled across
// customers, community results by codebase type) is ModelMancer Pro's, built on the data this
// plugin exposes.

import { MIN_TASKS_DOWN, MIN_TASKS_UP, NO_DOWNSHIFT } from './learn'
import { type Category, CATEGORIES, EFFORTS, type Effort } from './models'
import {
  type ConfidenceLabel,
  confidenceOf,
  evidenceFor,
  type Posterior,
  priorQuality,
  PROVIDER_IDS,
  PROVIDER_TABLES,
  type ProviderId,
  type ProviderModel,
  type ProviderOutcomes,
  providerModel,
  providerOfModel,
  requestUsd,
} from './providers'
import type { Codebase } from './codebase'

/** No more going badly than this many points over the current pick, for a cheaper model. */
export const SAME_TOLERANCE = 0.02
/** A costlier model must have at least this many points fewer going badly. */
export const BETTER_MARGIN = 0.05

/** Every model in the tables, as `provider/model`. */
export function tableModels(): string[] {
  return PROVIDER_IDS.flatMap((p) => PROVIDER_TABLES[p].models.map((m) => `${p}/${m.id}`))
}

/**
 * Models in the tables that were not there before. `seen` null or empty (a first run, or an older
 * version that kept no list): none, so an update never calls every model new.
 */
export function newModels(seen: readonly string[] | null | undefined): { provider: ProviderId; model: ProviderModel }[] {
  if (!seen || !seen.length) return []
  const was = new Set(seen)
  return tableModels()
    .filter((k) => !was.has(k))
    .map((k) => {
      const [provider, id] = k.split('/') as [ProviderId, string]
      return { provider, model: providerModel(provider, id)! }
    })
}

/** The models in the tables when a person was last told, and the ones new at that time. */
export interface SeenModels {
  seen: string[]
  fresh: string[]
}

const MODEL_KEY = /^[a-z]{2,12}\/[a-z0-9.-]{2,60}$/

/** A stored SeenModels, checked: null when it is none at all. */
export function validSeen(x: unknown): SeenModels | null {
  if (typeof x !== 'object' || x === null || Array.isArray(x)) return null
  const list = (v: unknown) => (Array.isArray(v) ? v.filter((k): k is string => typeof k === 'string' && MODEL_KEY.test(k)).slice(0, 500) : [])
  return { seen: list((x as Record<string, unknown>).seen), fresh: list((x as Record<string, unknown>).fresh) }
}

/**
 * Models new in the tables since the person was last told: the list to keep (null: unchanged) and the
 * note (null: nothing new; a first run only takes note). `command` is this tool's way to a verdict.
 */
export function noticeModels(prev: SeenModels | null, command: string): { next: SeenModels | null; note: string | null } {
  const all = tableModels()
  const seen = prev?.seen ?? []
  if (seen.length === all.length && all.every((k) => seen.includes(k))) return { next: null, note: null }
  const fresh = newModels(seen)
  const next = { seen: all, fresh: fresh.length ? fresh.map((x) => `${x.provider}/${x.model.id}`) : prev?.fresh ?? [] }
  if (!fresh.length) return { next, note: null }
  const names = fresh.map((x) => x.model.name)
  return { next, note: `ModelMancer: new models it now knows: ${names.slice(0, 3).join(', ')}${names.length > 3 ? ` and ${names.length - 3} more` : ''}. ${command} shows what your own results say (no verdict until there are some).` }
}

export type Current = Partial<Record<Category, { model: string; effort: Effort }>>

/**
 * What runs each kind of work now for a provider: the model and effort with the most results in
 * that kind of work (all tools), leaving out `except` (the model being judged).
 */
export function currentPicks(o: ProviderOutcomes | null | undefined, provider: ProviderId, except?: string): Current {
  const best: Partial<Record<Category, { model: string; effort: Effort; n: number }>> = {}
  for (const [key, byCat] of Object.entries(o?.cells ?? {})) {
    const [p, model, effort] = key.split('/') as [ProviderId, string, Effort]
    if (p !== provider || model === except || !providerModel(p, model)) continue
    for (const [cat, k] of Object.entries(byCat) as [Category, { success: number; escalation: number; failure: number }][]) {
      const n = k.success + k.escalation + k.failure
      if (CATEGORIES.includes(cat) && n > (best[cat]?.n ?? 0)) best[cat] = { model, effort, n }
    }
  }
  const out: Current = {}
  for (const [cat, b] of Object.entries(best) as [Category, { model: string; effort: Effort }][]) out[cat] = { model: b.model, effort: b.effort }
  return out
}

export interface KindVerdict {
  category: Category
  action: 'switch' | 'keep' | 'no-data'
  current: { model: string; effort: Effort; evidence: Posterior }
  candidate: { effort: Effort; evidence: Posterior; prior: number | null }
  /** The new model's cost for the same request, relative to the current pick. */
  costRatio: number
  confidence: ConfidenceLabel
  why: string
}

export interface ModelVerdict {
  provider: ProviderId
  model: string
  name: string
  kinds: KindVerdict[]
  /** Kinds of work the evidence says to move to the new model. */
  switchKinds: Category[]
  summary: string
}

export interface VerdictInput {
  model: string
  current: Current
  local?: ProviderOutcomes | null
  tool?: string | null
  codebase?: Codebase | string | null
  at?: number
}

const pct = (x: number) => `${Math.round(x * 100)}%`

/** The verdict for one model against what runs each kind of work now. Null for a model not in the tables. */
export function modelVerdict(x: VerdictInput): ModelVerdict | null {
  const provider = providerOfModel(x.model)
  if (!provider) return null
  const m = providerModel(provider, x.model)!
  const at = x.at ?? Date.now()
  const kinds: KindVerdict[] = []
  for (const category of CATEGORIES) {
    const cur = x.current[category]
    const curModel = cur ? providerModel(providerOfModel(cur.model) ?? provider, cur.model) : null
    if (!cur || !curModel || cur.model === x.model) continue
    const ev = (model: string, effort: Effort) => evidenceFor({ provider: providerOfModel(model)!, model, effort, category, local: x.local, tool: x.tool, codebase: x.codebase })
    const curEv = ev(cur.model, cur.effort)
    const need = priorQuality(curModel, category, cur.effort)
    // The new model's effort with the most results here; without any, the cheapest expected to reach the current quality.
    const efforts = m.efforts.filter((e) => e !== 'max')
    const byEvidence = efforts.map((e) => ({ e, ev: ev(x.model, e) })).sort((a, b) => b.ev.n - a.ev.n || EFFORTS.indexOf(a.e) - EFFORTS.indexOf(b.e))
    let pick: { e: Effort; ev: Posterior } = byEvidence[0]!
    if (pick.ev.n === 0) {
      const reaching = efforts.find((e) => need !== null && (priorQuality(m, category, e) ?? -1) >= need - 1e-9)
      const e = reaching ?? m.defaultEffort ?? efforts[efforts.length - 1]!
      pick = { e, ev: ev(x.model, e) }
    }
    const prior = priorQuality(m, category, pick.e)
    const cand = pick.ev
    const ratio = requestUsd(m, pick.e, at) / Math.max(1e-12, requestUsd(curModel, cur.effort, at))
    const cheaper = ratio < 1
    const cost = cheaper ? `at ${pct(1 - ratio)} less cost` : ratio > 1 ? `at ${ratio.toFixed(1)}x the cost` : 'at the same cost'
    const rates = `${pct(cand.badRate)} went badly on it vs ${pct(curEv.badRate)} on ${curModel.name} ${cur.effort}`
    const published = prior === null ? 'no published score for this kind of work' : need !== null && prior >= need - 1e-9 ? 'published scores expect it to match your current pick here' : 'published scores put it below your current pick here'
    let action: KindVerdict['action'] = 'no-data'
    let why: string
    const enoughCur = curEv.n >= MIN_TASKS_UP
    const worse = cand.verdict === 'demoted' || (cand.n >= MIN_TASKS_UP && enoughCur && cand.badRate > curEv.badRate + SAME_TOLERANCE)
    if (cand.n < MIN_TASKS_UP) {
      why = `${cand.n ? `only ${Math.round(cand.n)}` : 'no'} results on it yet (a verdict needs ${MIN_TASKS_DOWN}); ${published}, not your results`
    } else if (worse) {
      action = 'keep'
      why = `${Math.round(cand.n)} results: ${rates}`
    } else if (cand.n < MIN_TASKS_DOWN) {
      why = `${Math.round(cand.n)} of ${MIN_TASKS_DOWN} results so far, no worse yet: ${rates}`
    } else if (cheaper && NO_DOWNSHIFT.includes(category)) {
      action = 'keep'
      why = `${category} is a safety floor: never moved to a cheaper model on results alone (${rates})`
    } else if (cheaper ? (enoughCur ? cand.badRate <= curEv.badRate + SAME_TOLERANCE : cand.verdict === 'promoted') : enoughCur && cand.badRate <= curEv.badRate - BETTER_MARGIN) {
      action = 'switch'
      why = `${Math.round(cand.n)} results: ${rates}, ${cost}`
    } else {
      action = 'keep'
      why = cheaper ? `not enough results on ${curModel.name} to compare (${Math.round(curEv.n)})` : `${rates}: not clearly better ${cost}`
    }
    kinds.push({ category, action, current: { model: cur.model, effort: cur.effort, evidence: curEv }, candidate: { effort: pick.e, evidence: cand, prior }, costRatio: ratio, confidence: confidenceOf(prior, cand).label, why })
  }
  const switchKinds = kinds.filter((k) => k.action === 'switch').map((k) => k.category)
  const kept = kinds.filter((k) => k.action === 'keep').map((k) => k.category)
  const open = kinds.filter((k) => k.action === 'no-data').map((k) => k.category)
  // Nothing to compare with: results only on this model, or none at all on this provider's models.
  let own = 0
  for (const [key, byCat] of Object.entries(x.local?.cells ?? {})) {
    const [p, model] = key.split('/')
    if (p !== provider || model !== x.model) continue
    for (const k of Object.values(byCat) as { success: number; escalation: number; failure: number }[]) own += k.success + k.escalation + k.failure
  }
  const name = PROVIDER_TABLES[provider].name
  const summary = !kinds.length
    ? own > 0
      ? `your ${own === 1 ? '1 recorded result is' : `${Math.round(own)} recorded results are all`} on this model, so there is nothing to compare it with yet. Record results on another ${name} model first.`
      : `No kinds of work to compare yet: there are no recorded results on ${name} models here. Record results on ${name} models first.`
    : switchKinds.length
      ? `Switch ${switchKinds.join(', ')} to ${m.name}; keep the rest${kept.length ? ` (${kept.join(', ')} by your results)` : ''}${open.length ? `; no verdict yet for ${open.join(', ')}` : ''}.`
      : kept.length
        ? `Keep everything: your results do not favour ${m.name}${open.length ? `; no verdict yet for ${open.join(', ')}` : ''}.`
        : `No verdict yet: too few of your results on ${m.name}. Nothing changes until there are.`
  return { provider, model: x.model, name: m.name, kinds, switchKinds, summary }
}

/** The verdict in plain lines, for /mancer verdict. */
export function verdictText(v: ModelVerdict): string {
  const word = { switch: 'switch', keep: 'keep', 'no-data': 'no verdict yet' } as const
  return [`${v.name} (${PROVIDER_TABLES[v.provider].name}): ${v.summary}`, ...v.kinds.map((k) => `- ${k.category}: ${word[k.action]} · ${k.why} · confidence ${k.confidence}`)].join('\n')
}
