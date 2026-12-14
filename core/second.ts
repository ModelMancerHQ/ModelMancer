// Second-opinion classifier: for the few new tasks the rules are unsure about, ask a small model
// what kind of work it is. OFF by default. When on: only low-confidence reads, at most a few calls
// per session, a short timeout, and the rules' answer stands whenever anything goes wrong. It can
// raise care, never lower it below what the rules found risky.

import { CATEGORIES, type Category, MODEL_IDS } from './models'
import { PROVIDER_TABLES, type ProviderId } from './providers'
import type { TaskRead } from './classify'

export interface SecondOpinionConfig {
  enabled: boolean
  /** Ask only below this confidence. */
  threshold: number
  /** Calls allowed per session. */
  maxCalls: number
  timeoutMs: number
}

export const SECOND_OPINION_DEFAULTS: SecondOpinionConfig = { enabled: false, threshold: 0.4, maxCalls: 15, timeoutMs: 2500 }

/**
 * The model a provider's second opinion asks: its small model (Haiku's role), else its middle one, else
 * the cheapest it has (xAI, Mistral and Qwen have one model each in the tables).
 */
export function opinionModel(p: ProviderId): string | null {
  if (p === 'anthropic') return MODEL_IDS.anthropic.haiku ?? null
  const ms = PROVIDER_TABLES[p]?.models ?? []
  const m = ms.find((x) => x.role === 'haiku') ?? ms.find((x) => x.role === 'sonnet') ?? [...ms].sort((a, b) => a.price.input - b.price.input)[0]
  return m?.id ?? null
}

export function shouldAsk(read: TaskRead, ownWords: string, callsSoFar: number, cfg: SecondOpinionConfig): boolean {
  return cfg.enabled && callsSoFar < cfg.maxCalls && read.confidence < cfg.threshold && ownWords.length >= 40 && read.reasons[0] !== 'pasted material'
}

export const SYSTEM = `You classify software-development requests for a model router. Reply with one line of JSON only:
{"category": <one of ${CATEGORIES.map((c) => `"${c}"`).join(', ')}>, "difficulty": <0 routine, 1 needs care, 2 hard or high-stakes>}`

/** The request text sent: the person's own words only, trimmed. */
export function promptFor(ownWords: string): string {
  return `Request:\n"""\n${ownWords.slice(0, 1500)}\n"""`
}

export interface Opinion {
  category: Category
  difficulty: 0 | 1 | 2
}

export function parseOpinion(text: string): Opinion | null {
  const m = text.match(/\{[\s\S]*?\}/)
  if (!m) return null
  try {
    const j = JSON.parse(m[0])
    const category = String(j.category) as Category
    const difficulty = Number(j.difficulty)
    if (!CATEGORIES.includes(category) || ![0, 1, 2].includes(difficulty)) return null
    return { category, difficulty: difficulty as 0 | 1 | 2 }
  } catch {
    return null
  }
}

/** Categories whose ladder is a safety floor: a second opinion may not move work out of them. */
const FLOOR: readonly Category[] = ['security', 'debugging', 'architecture', 'reasoning', 'orchestration']

/**
 * Merges the opinion into the rules' read. Care only goes up: the difficulty bump never drops,
 * risky stays risky, and work the rules put in a safety-floor category stays there.
 */
export function merge(read: TaskRead, o: Opinion): TaskRead {
  if (FLOOR.includes(read.category) && o.category !== read.category) o = { ...o, category: read.category }
  const bump = Math.min(2, Math.max(read.bump, o.difficulty))
  const reasons = [...read.reasons.filter((r) => r !== 'everyday coding'), `second opinion: ${o.category}${o.difficulty ? ', ' + ['', 'needs care', 'hard'][o.difficulty] : ''}`]
  return { ...read, category: o.category, bump, reasons, confidence: Math.max(read.confidence, 0.6) }
}
