// Task size: how much work a task is, read from three kinds of evidence, strongest last.
//
//   1. The words: "entire", "across the codebase", "migrate", many numbered steps; or "rename",
//      "typo", one named file.
//   2. The repository: how many files belong to the area the prompt names ("the auth system"),
//      and how many other files import them (the blast radius of a change there).
//   3. Claude's own plan: once it writes a task list, the number of steps is the best predictor.
//
// Prompt length is deliberately not evidence: pasted material is cheap to read once, while a
// five-word request can mean dozens of turns. Everything here runs locally on file names and
// the person's own words; nothing is sent anywhere.

import { inEnglish } from './german'
import type { Category } from './models'

export type Size = 'small' | 'medium' | 'large'
export const SIZES: readonly Size[] = ['small', 'medium', 'large']

export interface SizeRead {
  size: Size
  /** What decided it, for the person: "says 'entire'", "38 files in auth, imported by 80". */
  reasons: string[]
  /** Files in the named area (null: no area named, or no file list). */
  areaFiles: number | null
  /** Files importing that area (null: not measured). */
  importers: number | null
  /** Steps in Claude's own task list for this task (null: none written yet). */
  planSteps: number | null
}

const LARGE_WORDS =
  /\b(entire|whole|every(thing)?|all (of )?(the |our )?(files|modules|services|endpoints|tests|components|pages|routes|screens|handlers|models)|across (the |our )?(codebase|repo(sitory)?|project|app|services)|codebase[- ]wide|system[- ]wide|end[- ]to[- ]end|overhaul|rewrite|re-?architect|migrat(e|ion)|port (it |this )?(to|from)|from scratch|full (rewrite|refactor|redesign|implementation)|build (a|an|the) (new )?(app|service|system|platform|backend|frontend))\b/i
const SMALL_WORDS =
  /\b(rename|typo|one[- ]liner|this line|single (line|file|function)|small (fix|change|tweak)|quick (fix|change|tweak)|change the (label|text|title|colou?r|string|wording|copy|placeholder|default)|bump (the )?version|update the (comment|docstring|readme))\b/i
const NAMED_FILE = /\b[\w-]+\.(tsx?|jsx?|py|go|rs|rb|java|kt|swift|cs|cpp|c|h|php|vue|svelte|css|scss|html|md|json|ya?ml|toml|sql)\b/gi

/** Words that name an area of the code: "the payment flow", "our auth system". */
const AREA = /\b(?:the |our |this |that )?((?:[a-z][\w-]{2,30} ){0,2}[a-z][\w-]{2,30}) (system|module|layer|service|subsystem|flow|feature|component|package|api|pipeline|logic|handling|integration|backend|frontend|stack|code)\b/gi
const NOT_AREA = new Set(
  'the our this that entire whole new old current existing main core full complete same other some all every each refactor rewrite fix update change improve add remove build make implement review test debug clean migrate move port redesign overhaul simplify'.split(' '),
)

/** Common short names in paths for an area word. */
const SYNONYMS: Record<string, string[]> = {
  authentication: ['auth', 'login', 'session', 'token', 'oauth', 'jwt', 'password', 'credential', 'signin', 'signup'],
  auth: ['auth', 'login', 'session', 'token', 'oauth', 'jwt', 'password', 'credential', 'signin', 'signup'],
  authorization: ['authz', 'permission', 'role', 'policy', 'acl', 'rbac'],
  payment: ['payment', 'billing', 'checkout', 'invoice', 'stripe', 'subscription'],
  payments: ['payment', 'billing', 'checkout', 'invoice', 'stripe', 'subscription'],
  billing: ['billing', 'payment', 'invoice', 'subscription'],
  database: ['db', 'database', 'migration', 'schema', 'model', 'repository', 'dao', 'sql'],
  routing: ['route', 'router', 'routing'],
  notification: ['notif', 'notification', 'email', 'mailer', 'push'],
  notifications: ['notif', 'notification', 'email', 'mailer', 'push'],
}

/** Path fragments for the areas the text names, lower-case, letters, digits and dashes only. */
export function areaTerms(text: string): string[] {
  const terms = new Set<string>()
  for (const m of text.toLowerCase().matchAll(AREA)) {
    for (const w of m[1]!.split(' ')) {
      if (NOT_AREA.has(w) || w.length < 3) continue
      for (const t of SYNONYMS[w] ?? [w.replace(/(ies)$/, 'y').replace(/s$/, '')]) if (/^[a-z0-9-]{2,30}$/.test(t)) terms.add(t)
    }
  }
  return [...terms].slice(0, 12)
}

/** Files whose path contains one of the terms as a word part (auth matches auth.ts, oauth/, AuthService). */
export function filesInArea(terms: string[], files: readonly string[], cap = 5000): string[] {
  if (!terms.length) return []
  const out: string[] = []
  for (const f of files) {
    const p = f.toLowerCase()
    if (/(^|\/)(node_modules|vendor|dist|build|\.git)\//.test(p)) continue
    if (terms.some((t) => p.includes(t))) out.push(f)
    if (out.length >= cap) break
  }
  return out
}

/** A small, medium or large read of the task, from words, repository and plan. */
export function sizeOf(
  ownWords: string,
  category: Category,
  repo: { areaFiles: number | null; importers: number | null } = { areaFiles: null, importers: null },
  planSteps: number | null = null,
): SizeRead {
  const reasons: string[] = []
  let score = 0 // < 0 small, 0-1 medium, >= 2 large
  const english = inEnglish(ownWords)
  const said = ownWords.match(LARGE_WORDS)
  const large = !!said || LARGE_WORDS.test(english)
  if (large) {
    score += 2
    reasons.push(said ? `you wrote "${said[0].toLowerCase()}"` : 'you asked for a lot')
  }
  const steps = ownWords.match(/^\s*(\d+[.)]|[-*•])\s+\S/gm)?.length ?? 0
  if (steps >= 5) {
    score += 1
    reasons.push(`${steps} steps listed`)
  }
  const named = new Set((ownWords.match(NAMED_FILE) ?? []).map((f) => f.toLowerCase()))
  if (category === 'small-edit' || SMALL_WORDS.test(english)) {
    score -= 2
    reasons.push('a small edit')
  } else if (named.size === 1 && !large) {
    score -= 1
    reasons.push('one file named')
  } else if (named.size >= 4) {
    score += 1
    reasons.push(`${named.size} files named`)
  }
  if (['architecture', 'orchestration'].includes(category)) score += 1
  if (category === 'read') score -= 1

  const { areaFiles, importers } = repo
  if (areaFiles !== null && areaFiles > 0) {
    const blast = areaFiles + (importers ?? 0)
    if (blast >= 40) score += 2
    else if (blast >= 12) score += 1
    else if (blast <= 3) score -= 1
    reasons.push(`${areaFiles} ${areaFiles === 1 ? 'file' : 'files'} in that area${importers ? `, imported by ${importers}` : ''}`)
  }
  // Claude's own task list outweighs every guess above.
  if (planSteps !== null && planSteps > 0) {
    score = planSteps >= 8 ? 3 : planSteps >= 4 ? 1 : -1
    reasons.push(`Claude planned ${planSteps} steps`)
  }
  const size: Size = score >= 2 ? 'large' : score < 0 ? 'small' : 'medium'
  return { size, reasons, areaFiles, importers, planSteps }
}

/** Steps in a TodoWrite list or the number of TaskCreate calls so far: Claude's own plan. */
export function planStepsFrom(tool: string, input: unknown, current: number | null): number | null {
  if (tool === 'TodoWrite') {
    const todos = (input as { todos?: unknown[] })?.todos
    return Array.isArray(todos) && todos.length ? Math.max(current ?? 0, todos.length) : current
  }
  if (tool === 'TaskCreate') return (current ?? 0) + 1
  return current
}
