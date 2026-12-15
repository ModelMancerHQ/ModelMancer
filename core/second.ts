// Second opinion: a small model of the provider in use says what kind of work a new task is. The words
// alone (classify.ts) read coding well and most other work badly, so once the person said yes to it,
// every new task is asked. A short time limit, at most `maxCalls` a session, and the rules' answer
// stands whenever anything goes wrong. It chooses the kind of work; what the rules found risky or hard
// to undo in software, and what was asked to be thought through, stays.

import { CODE, FILE, SENSITIVE, SOFTWARE_RISK } from './kinds'
import { CATEGORIES, type Category, MODEL_IDS } from './models'
import { PROVIDER_TABLES, type ProviderId } from './providers'
import type { TaskRead } from './classify'

export interface SecondOpinionConfig {
  enabled: boolean
  /** Below this confidence the rules count as unsure: no trial of a cheaper start (session.ts). */
  threshold: number
  /** Calls allowed per session. */
  maxCalls: number
  timeoutMs: number
}

export const SECOND_OPINION_DEFAULTS: SecondOpinionConfig = { enabled: false, threshold: 0.4, maxCalls: 60, timeoutMs: 2500 }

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

/** Fewer characters of the person's own words say too little to ask about. */
const ENOUGH_WORDS = 12

export function shouldAsk(read: TaskRead, ownWords: string, callsSoFar: number, cfg: SecondOpinionConfig): boolean {
  return cfg.enabled && callsSoFar < cfg.maxCalls && ownWords.length >= ENOUGH_WORDS && read.reasons[0] !== 'pasted material'
}

const MEANING: Record<Category, string> = {
  coding: 'build or change software',
  'small-edit': 'a tiny exact change (rename, a value, a label)',
  debugging: 'find or fix why something is wrong',
  review: 'judge existing code or a diff',
  security: 'logins, permissions, secrets, payment code, deleting or moving live data',
  architecture: 'decide how software should be designed',
  reasoning: 'hard maths or analysis',
  research: 'find facts or compare options outside this project, with sources',
  writing: 'text people will read (posts, emails, docs, translations, names)',
  read: 'look up or summarize something that already exists here or in an app, changing nothing',
  orchestration: 'run many agents on one large job',
  terminal: 'run commands, CI, deploys',
  'long-context': 'answer over very long input',
  business: 'decide or plan strategy, pricing, launches, sales, priorities',
  finance: 'money figures, forecasts, expenses, invoices, tax',
  legal: 'contracts, terms, privacy rules, licences, rights',
  apps: 'carry out steps in an app (mail, calendar, tickets, chat, CRM, files): create, move, send, assign, schedule, delete',
}

export const SYSTEM = `You sort requests typed to an assistant by the main kind of work. Judge what is to be DONE, not the topic: code for invoices is coding, an invoice itself is finance.
${CATEGORIES.map((c) => `${c}: ${MEANING[c]}`).join('\n')}

When two fit: money figures are finance and rights or contracts are legal, even when the step is to look up, calculate, compare or write; a decision about the business is business, even when it needs facts; anything broken is debugging, however small the fix; access, payments and live data are security, even as a feature.
Give the kind, and "sensitive": true when a step is seen by others or hard to undo (send, delete, merge, publish, pay, share, bulk change). Reply with one line of JSON only: {"kind": "...", "sensitive": true|false}`

/** The request text sent: the person's own words only, trimmed. */
export function promptFor(ownWords: string): string {
  return `Request:\n"""\n${ownWords.slice(0, 1500)}\n"""`
}

export interface Opinion {
  category: Category
  /** A step others see, or that is hard to undo. */
  sensitive: boolean
}

export function parseOpinion(text: string): Opinion | null {
  const m = text.match(/\{[\s\S]*?\}/)
  if (!m) return null
  try {
    const j = JSON.parse(m[0])
    const category = String(j.kind) as Category
    if (!CATEGORIES.includes(category) || typeof j.sensitive !== 'boolean') return null
    return { category, sensitive: j.sensitive }
  } catch {
    return null
  }
}

/** Kinds where the subject ("payments", "customers", "security") says nothing about how risky the work is. */
const NOT_SOFTWARE: readonly Category[] = ['business', 'finance', 'legal', 'apps', 'writing', 'research', 'read']

/**
 * Puts the opinion in place of the rules' kind of work. What the words (`own`) found risky in software
 * is not the model's to take back: an answer outside software is then ignored. In software, risky stays
 * risky and the bump never drops. Outside it, what raised the rules' reading was the subject, so only what the person
 * asked for or cannot be undone counts. A step the rules or the model call sensitive stays sensitive.
 */
export function merge(read: TaskRead, o: Opinion, own: string): TaskRead {
  if (NOT_SOFTWARE.includes(o.category) && read.risky && (SOFTWARE_RISK.test(own) || CODE.test(own) || FILE.test(own))) return read
  const { sensitive: was, ...rest } = read
  const label = o.category === 'apps' ? 'a step in an app' : o.category
  const sensitive = o.category === 'apps' && (o.sensitive || !!was || SENSITIVE.test(own))
  const by = read.category === o.category ? [] : ['read by a small model']
  const kept = read.reasons.filter((r) => r === 'asked for extra care' || r === 'hard to undo')
  if (NOT_SOFTWARE.includes(o.category)) {
    const undo = kept.includes('hard to undo')
    return { ...rest, category: o.category, bump: Math.min(2, (read.care ?? 0) + (sensitive ? 1 : 0)), risky: undo, ...(sensitive ? { sensitive } : {}), reasons: [...new Set([label, ...(sensitive ? ['others see it or it is hard to undo'] : []), ...kept, ...by])], confidence: 0.9, planFirst: false }
  }
  // The rules' own reasons where they read the same kind; otherwise the opinion's, and what stays risky.
  const reasons = read.category === o.category ? read.reasons : [o.category, ...(read.risky ? read.reasons : kept), ...by]
  const risky = read.risky || (o.category === 'terminal' && o.sensitive)
  return { ...rest, category: o.category, risky, reasons: [...new Set(reasons.filter((r) => r !== 'everyday work' || o.category === 'coding'))], confidence: 0.9 }
}
