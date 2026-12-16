// Reads text and decides what kind of work it is. Pure functions, no I/O.
//
// This file: a task's category and care, helper agents' briefs, and typed overrides. Beside it:
// classify-signals (words that name a kind of work), classify-reply (what a message is: new work, a
// go-ahead, praise, a complaint), classify-routine (the fixed steps that take no thought),
// classify-words (word lists and how patterns are put together). Everything is imported from here.

import type { MessageKind } from './classify-reply'
import { quickAsk } from './classify-routine'
import { difficultyOf, IRREVERSIBLE, ownWords, signalsIn, THINK_HARD, THINK_MAX } from './classify-signals'
import { inEnglish } from './german'
import { APP_BRIEF, beyondCode, CODE, FILE, othersSee, SENSITIVE, SOFTWARE_RISK } from './kinds'
import { type FeedbackReason, REASONS_FOR } from './learn'
import type { Category } from './models'
import { didYouMean } from './words'

export { difficultyOf, ownWords, type Signal, SIGNALS, signalsIn, THINK_HARD, THINK_MAX } from './classify-signals'
export { accepts, goAhead, justThanks, kindOf, type MessageKind, resumes, satisfied } from './classify-reply'
export { greets } from './classify-routine'

export interface TaskRead {
  category: Category
  /** Rungs above the ladder's default asked for by the text (0-2). */
  bump: number
  risky: boolean
  reasons: string[]
  thinkMax: boolean
  /** A step in an app that others see or that is hard to undo: never at the lowest level. */
  sensitive?: boolean
  /** The part of `bump` that the subject of the work does not explain (asked to think hard, hard to undo, vague): it holds whatever kind of work it turns out to be. */
  care?: number
  /** A routine step: low effort is enough while nothing else comes up (core/session.ts applied). */
  quick?: true
  /** The message asks for a plan before building ("plan", "design first", "propose"). */
  planFirst: boolean
  /**
   * How sure the rules are, 0-1: high when one category clearly wins on strong signals, low when
   * nothing matched or two categories tie. Low-confidence reads are what a second opinion is for.
   */
  confidence: number
}

const PLAN_FIRST = /\b(plan (it|this|out)?|make a plan|give me a plan|propose|proposal|design first|before (you )?(implement|start|code)|outline|approach)\b/i

export function readTask(raw: string): TaskRead {
  const own = ownWords(raw)
  // Only pasted material, no words of the person's own: keep their model and effort.
  if (!own) return { category: 'coding', bump: 0, risky: false, reasons: ['pasted material'], thinkMax: false, planFirst: false, confidence: 1 }
  const t = inEnglish(own)
  const found = signalsIn(t)
  const beyond = beyondCode(own, t)
  if (beyond) {
    return readBeyond(t, beyond.category, beyond.label, !!beyond.sensitive)
  }
  const byCategory = new Map<Category, number>()
  for (const s of found) byCategory.set(s.category, (byCategory.get(s.category) ?? 0) + s.weight)
  // The category with the most weight wins; ties go to the riskier, more demanding categories.
  const PRIORITY: Category[] = ['security', 'reasoning', 'architecture', 'debugging', 'review', 'orchestration', 'coding', 'research', 'writing', 'terminal', 'small-edit', 'read', 'business', 'long-context']
  let category: Category = 'coding'
  let best = 0
  for (const c of PRIORITY) {
    const w = byCategory.get(c) ?? 0
    if (w > best) {
      best = w
      category = c
    }
  }
  const second = Math.max(0, ...[...byCategory.entries()].filter(([c]) => c !== category).map(([, w]) => w))
  // Clear winner on strong signals → sure; nothing matched or a near tie → unsure.
  const confidence = best === 0 ? (own.length < 80 ? 0.6 : 0.3) : Math.min(1, (best - second) / best * 0.7 + Math.min(best, 3) / 3 * 0.3)
  // A single weak hint does not make terminal work: deploy or merge questions stay everyday work.
  if (category === 'terminal' && best < 2) category = 'coding'
  // A small edit to documentation is a small edit. "readme", "docstring" or "comment" only say
  // where the edit is; writing a document is asked for with the writing signal ("write the README",
  // "draft", "business case"). Without this, "fix the typo in the README heading" tied writing
  // with small-edit and went to the writing ladder (Opus medium) for a one-word change. MM-22.
  if (category === 'writing' && found.some((s) => s.id === 'small') && !found.some((s) => s.id === 'writing')) category = 'small-edit'
  // A read-only question with building words is building.
  if (category === 'read' && found.some((s) => s.id === 'build')) category = 'coding'
  if (raw.length > 60_000 && (category === 'read' || category === 'research')) category = 'long-context'

  const risky = found.some((s) => s.risky)
  const thinkHard = THINK_HARD.test(t)
  const thinkMax = THINK_MAX.test(t)
  const total = found.reduce((n, s) => n + s.weight, 0)
  const diff = difficultyOf(t)
  let bump = 0
  if (risky && !['security', 'debugging'].includes(category)) bump++ // those ladders already start high
  if (thinkHard || total >= 7) bump++
  if (diff.irreversible) bump++
  if (diff.ambiguous && category !== 'read') bump++
  bump = Math.min(bump, 2)
  const care = careOf(t) + (diff.ambiguous && category !== 'read' ? 1 : 0)

  const quick = quickAsk(t, own.length) && raw.length < 2000 && !risky && !bump && !thinkMax
  const reasons = found.filter((s) => s.weight >= 2).map((s) => s.label)
  if (quick) reasons.unshift('routine step')
  if (thinkHard || thinkMax) reasons.push('asked for extra care')
  if (diff.irreversible) reasons.push('hard to undo')
  if (diff.ambiguous) reasons.push('vague request')
  if (!reasons.length) reasons.push(category === 'coding' ? (found.length || CODE.test(t) ? 'everyday coding' : 'everyday work') : found[0]?.label ?? 'everyday work')
  return { category, bump, risky, ...(quick ? { quick: true as const } : {}), ...(care ? { care: Math.min(care, 2) } : {}), reasons: [...new Set(reasons)], thinkMax, confidence: Math.round(confidence * 100) / 100, planFirst: PLAN_FIRST.test(t) && ['coding', 'orchestration', 'architecture', 'debugging'].includes(category) }
}

const careOf = (t: string): number => (THINK_HARD.test(t) ? 1 : 0) + (IRREVERSIBLE.test(t) ? 1 : 0)

/** Work outside software: what its subject is ("payments", "customers") says nothing about risk here. */
function readBeyond(t: string, category: Category, label: string, sensitive: boolean): TaskRead {
  const care = careOf(t)
  const reasons = [label]
  if (sensitive) reasons.push('others see it or it is hard to undo')
  if (THINK_HARD.test(t) || THINK_MAX.test(t)) reasons.push('asked for extra care')
  if (IRREVERSIBLE.test(t)) reasons.push('hard to undo')
  return { category, bump: Math.min(2, care + (sensitive ? 1 : 0)), risky: IRREVERSIBLE.test(t), ...(sensitive ? { sensitive } : {}), ...(care ? { care } : {}), reasons, thinkMax: THINK_MAX.test(t), confidence: 0.8, planFirst: false }
}

/** Whether a message in an app task asks for something others see or that is hard to undo; a plain "yes" may be the go-ahead for just that. */
export const sensitiveStep = (raw: string, kind: MessageKind): boolean => kind === 'approval' || SENSITIVE.test(ownWords(raw))

export type AgentJob = 'read' | 'review' | 'decide' | 'build' | 'terminal'

const READ_ONLY_MARK = /\b(read[- ]only|no edits|nur lesen)\b/i

// "Do not commit" or "do not edit tests" limit a job; they make it read-only only when nothing else in it writes.
const NEGATED_EDIT = /\b(do not (edit|change|modify|commit|write)|don'?t (edit|change|modify|commit)|without (editing|changing))\b/gi

const READ_ONLY_JOB = /^\s*(find|search|list|locate|map|trace|read|summari[sz]e|explain|inventory|collect|gather|look (up|for|at)|check (whether|if|what)|what|where|which|how (does|do|is)|count)\b/i

const WRITES = /\b(implement|fix|edit|change|write|add|remove|delete|update|refactor|rename|create|modify|replace|apply|commit|push|migrate|patch|install|build|generate|deploy)\b/i

const REVIEW_JOB = /\b(review|audit|assess|evaluate|critique|verify|judge|second opinion|sign[- ]?off)\b/i

const TERMINAL_JOB = /^\s*(run|execute|triage|check the (ci|build|logs?)|collect (the )?logs?)\b/i

/** Classifies a helper agent's brief. When unsure, an agent counts as one that writes. */
export function agentJob(prompt: string): AgentJob {
  const head = prompt.slice(0, 600)
  const rest = prompt.replace(NEGATED_EDIT, ' ')
  const readOnly = READ_ONLY_MARK.test(prompt) || (rest !== prompt && !WRITES.test(rest)) || (READ_ONLY_JOB.test(prompt) && !WRITES.test(rest))
  if (REVIEW_JOB.test(head) && (readOnly || !WRITES.test(head))) return 'review'
  const found = signalsIn(head)
  if (found.some((s) => s.category === 'architecture' || s.category === 'reasoning') && !WRITES.test(head) && !/\binventory\b/i.test(head)) return 'decide'
  if (readOnly) return 'read'
  if (TERMINAL_JOB.test(prompt) && !/\b(fix|implement|edit|change|refactor)\b/i.test(head)) return 'terminal'
  return 'build'
}

/** Maps a helper agent's job and brief onto a task category. */
export function agentCategory(prompt: string): { job: AgentJob; read: TaskRead } {
  // A brief that names a source file or risky software work is read as any other.
  if (APP_BRIEF.test(prompt) && !FILE.test(prompt) && !SOFTWARE_RISK.test(prompt)) {
    // At the level of a normal app task, not of a quick step: a helper gets the long ones.
    const sensitive = othersSee(prompt.slice(0, 4000))
    return { job: 'build', read: { ...readBeyond('', 'apps', 'steps in an app', sensitive), bump: 1 } }
  }
  const job = agentJob(prompt)
  const read = readTask(prompt)
  switch (job) {
    case 'read':
      return { job, read: { ...read, category: prompt.length > 60_000 ? 'long-context' : 'read', bump: 0 } }
    case 'terminal':
      return { job, read: { ...read, category: 'terminal' } }
    case 'review':
      return { job, read: { ...read, category: read.category === 'security' ? 'security' : 'review' } }
    case 'decide':
      return { job, read: { ...read, category: read.category === 'reasoning' ? 'reasoning' : 'architecture' } }
    default:
      return { job, read: ['read', 'research', 'writing', 'long-context', 'business', 'apps'].includes(read.category) ? { ...read, category: 'coding' } : read }
  }
}

export type Override =
  | { kind: 'tier'; tier: 'haiku' | 'sonnet' | 'opus' | 'fable' }
  | { kind: 'effort'; effort: 'low' | 'medium' | 'high' | 'xhigh' | 'max' }
  | { kind: 'auto' | 'off' | 'on' | 'observe' }
  | { kind: 'wrong'; note: string }
  | { kind: 'feedback'; value: 'up' | 'down'; why: FeedbackReason | null }

const OVERRIDE = /^\s*m:(fable|opus|sonnet|haiku|low|medium|high|xhigh|max|auto|off|on|observe|wrong|good|bad)\b[ \t]*/i

const FEEDBACK_WHY = /^(too weak|quality too low|low quality|too costly|too expensive|cost too much|cost more than needed|overkill|misunderstood|wrong|broke something|broke it|broke|great quality|quality|good value|value)\b[ \t,.:-]*/i

/** The fixed reason a typed phrase names, if it fits the verdict. */
function whyOf(phrase: string, value: 'up' | 'down'): FeedbackReason | null {
  const r: FeedbackReason = /weak|low/.test(phrase) ? 'too-weak' : /costly|expensive|cost|overkill/.test(phrase) ? 'too-costly' : /misunderstood|wrong/.test(phrase) ? 'wrong' : /broke/.test(phrase) ? 'broke' : /value/.test(phrase) ? 'value' : 'quality'
  return REASONS_FOR[value].includes(r) ? r : null
}

const OVERRIDE_WORDS = ['fable', 'opus', 'sonnet', 'haiku', 'low', 'medium', 'high', 'xhigh', 'max', 'auto', 'on', 'observe', 'off', 'good', 'bad', 'wrong']

/**
 * A note for a message that starts with a mistyped m: word ("m:opsu fix this"), else null: a word close to
 * none of them ("M:Drive", "m:ss") is the person's own. `applied`: others before it were understood.
 */
export function unknownOverride(text: string, applied = false): string | null {
  const word = /^\s*m:([a-z][a-z0-9-]{2,19}(?:\.\d+)?)[,.;:!?]?(?=\s|$)/i.exec(text)?.[1]
  if (!word || OVERRIDE_WORDS.includes(word.toLowerCase())) return null
  const meant = didYouMean(word.replace(/[\d.]+$/, ''), OVERRIDE_WORDS)
  // Three letters are near too much ("m:map", "m:log"): only a beginning or the same letters count.
  if (!meant || (word.length === 3 && !meant.startsWith(word.toLowerCase()) && [...meant].sort().join() !== [...word.toLowerCase()].sort().join())) return null
  return `ModelMancer: "m:${word}" is not something it knows. Did you mean m:${meant}? ${applied ? 'What came before it was taken.' : 'Nothing was changed.'} It takes m: with ${OVERRIDE_WORDS.join(', ')}.`
}

export function parseOverrides(text: string): { overrides: Override[]; rest: string } {
  const overrides: Override[] = []
  let t = text
  for (let m = t.match(OVERRIDE); m; m = t.match(OVERRIDE)) {
    const k = (m[1] ?? '').toLowerCase()
    t = t.slice(m[0].length)
    if (k === 'wrong') {
      // The note is the rest of its line; what stands below it is a message of its own.
      const end = t.search(/\r?\n/)
      overrides.push({ kind: 'wrong', note: (end < 0 ? t : t.slice(0, end)).trim().slice(0, 300) })
      t = end < 0 ? '' : t.slice(end).trim()
      continue
    }
    if (k === 'good' || k === 'bad') {
      // An optional reason right after: "m:bad too weak", "m:bad cost too much", "m:good value".
      const m2 = t.match(FEEDBACK_WHY)
      const why = m2 ? whyOf(m2[1]!.toLowerCase(), k === 'good' ? 'up' : 'down') : null
      if (m2 && why) t = t.slice(m2[0].length)
      overrides.push({ kind: 'feedback', value: k === 'good' ? 'up' : 'down', why })
    }
    else if (['fable', 'opus', 'sonnet', 'haiku'].includes(k)) overrides.push({ kind: 'tier', tier: k as 'fable' })
    else if (['low', 'medium', 'high', 'xhigh', 'max'].includes(k)) overrides.push({ kind: 'effort', effort: k as 'low' })
    else overrides.push({ kind: k as 'auto' })
  }
  return { overrides, rest: t }
}
