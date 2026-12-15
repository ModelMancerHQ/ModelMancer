// Estimates from the person's own finished tasks.
//
// The work-based estimate (core/estimate.ts) predicts a task from what it is. This adds what the
// person's own receipts say about the most similar finished tasks, and blends the two. Only
// numbers and labels already on receipts are used (kind of work, size, files changed, plan steps,
// repository, provider, age). Never prompt text.

import { taskCost } from './estimate'
import type { Category } from './models'
import type { Size } from './scope'
import type { Receipt } from './session'

/** Fewest similar finished tasks (with a known cost) that are used at all. */
export const MIN_SIMILAR = 5
/** Most neighbours used. */
export const MAX_SIMILAR = 8
/** Receipts older than this many days are ignored. */
export const SIMILAR_DAYS = 90
/** The neighbours' pull on the blend is n / (n + BLEND_PRIOR). */
export const BLEND_PRIOR = 5

const DAY = 86_400_000
const SIZE_RANK: Record<Size, number> = { small: 0, medium: 1, large: 2 }

/** What a new task is, in the terms receipts record. files is null until it is known. */
export interface TaskProfile {
  category: Category
  size: Size
  files: number | null
  planSteps: number | null
  repo: string
  provider?: string
}

/** The neighbours' actual numbers as ranges; requests and percent are null without enough of them. */
export interface Similar {
  n: number
  usd: [number, number]
  requests: [number, number] | null
  percent: [number, number] | null
}

const gap = (a: number, b: number) => Math.abs(a - b) / Math.max(a, b, 1)

/** How far a receipt is from a task: smaller is closer. */
function distance(r: Receipt, t: TaskProfile, now: number): number {
  let d = Math.abs(SIZE_RANK[r.size] - SIZE_RANK[t.size])
  if (t.files !== null) d += gap(r.files, t.files)
  if (t.planSteps !== null && r.planSteps !== null) d += gap(r.planSteps, t.planSteps)
  if (r.repo !== t.repo) d += 0.5
  d += (0.5 * Math.max(0, now - r.endedAt)) / (SIMILAR_DAYS * DAY)
  return d
}

/** A weighted quantile: the first value (smallest first) whose share of the weight reaches q. */
function weightedQuantile(items: { v: number; w: number }[], q: number): number {
  const s = [...items].sort((a, b) => a.v - b.v)
  const total = s.reduce((n, i) => n + i.w, 0)
  let seen = 0
  for (const i of s) {
    seen += i.w
    if (seen / total >= q - 1e-9) return i.v
  }
  return s[s.length - 1]?.v ?? 0
}

function rangeOf(items: { v: number; w: number }[]): [number, number] | null {
  if (items.length < MIN_SIMILAR) return null
  return [weightedQuantile(items, 0.2), weightedQuantile(items, 0.8)]
}

/**
 * The most similar finished tasks: same kind of work and provider, finished in the last 90 days
 * with a known cost (short turns, under SHORT_TURN_REQUESTS requests, are left out), nearest first (size, files changed, plan steps, same repository, recency),
 * up to 8. Returns their cost as a range (weighted 20th to 80th percentile), or null when fewer
 * than MIN_SIMILAR qualify.
 */
export function similarTasks(receipts: readonly Receipt[], task: TaskProfile, now: number): Similar | null {
  const near = receipts
    .filter((r) => r.category === task.category && (r.provider ?? '') === (task.provider ?? '') && r.endedAt <= now && now - r.endedAt <= SIMILAR_DAYS * DAY && r.usage.usd > 0 && r.short !== true)
    .map((r) => ({ r, d: distance(r, task, now) }))
    .sort((a, b) => a.d - b.d)
    .slice(0, MAX_SIMILAR)
  if (near.length < MIN_SIMILAR) return null
  const weighted = (value: (r: Receipt) => number | null) =>
    near.flatMap(({ r, d }) => {
      const v = value(r)
      return v === null ? [] : [{ v, w: 1 / (1 + d) }]
    })
  const usd = rangeOf(weighted(taskCost))
  if (!usd) return null
  return {
    n: near.length,
    usd,
    requests: rangeOf(weighted((r) => (r.usage.requests > 0 ? r.usage.requests : null))),
    // The share derived from cost and the measured rate; the limit's movement while a task ran (quotaUsed) mixes in other sessions.
    percent: rangeOf(weighted((r) => (typeof r.percentUsed === 'number' && r.percentUsed > 0 ? r.percentUsed : null))),
  }
}

/**
 * Blends the model's range with the neighbours' in log space: the neighbours get weight
 * n / (n + 5). With no neighbours (n = 0) the model's range comes back as it was. Always lo <= hi.
 */
export function blendRange(model: [number, number], similar: [number, number], n: number): [number, number] {
  if (n <= 0) return model
  const w = n / (n + BLEND_PRIOR)
  const mix = (m: number, s: number) => Math.exp((1 - w) * Math.log(Math.max(m, 1e-6)) + w * Math.log(Math.max(s, 1e-6)))
  const a = mix(model[0], similar[0])
  const b = mix(model[1], similar[1])
  return [Math.min(a, b), Math.max(a, b)]
}
