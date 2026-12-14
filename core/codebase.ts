// The coarse kind of codebase a task ran in, and the coding tool that ran it: the two extra
// dimensions of the outcome map (core/providers.ts), so learning can tell "this model does
// TypeScript well in OpenCode" from "this model does Python well in Claude Code".
//
// Buckets only, computed on this machine from the list of tracked file names: the main language
// (by file extension), a size bucket (by number of tracked files) and whether the repository has
// tests. Never names, paths or code. Only the bucket label is stored, and only the label is ever
// shared (opt-in, core/community.ts).

/** Main languages, by file extension. Anything else is "other". */
export const LANGUAGES = ['typescript', 'javascript', 'python', 'go', 'rust', 'java', 'kotlin', 'csharp', 'cpp', 'c', 'ruby', 'php', 'swift', 'scala', 'elixir', 'dart', 'shell', 'other'] as const
export type Language = (typeof LANGUAGES)[number]

/** Size by tracked files: small under 200, medium under 2,000, large from 2,000. */
export const SIZES = ['small', 'medium', 'large'] as const
export type SizeBucket = (typeof SIZES)[number]
export const SMALL_FILES = 200
export const LARGE_FILES = 2000

export interface Codebase {
  lang: Language
  size: SizeBucket
  tests: boolean
}

const EXT: Record<string, Language> = {
  ts: 'typescript', tsx: 'typescript', mts: 'typescript', cts: 'typescript',
  js: 'javascript', jsx: 'javascript', mjs: 'javascript', cjs: 'javascript', vue: 'javascript', svelte: 'javascript',
  py: 'python', pyi: 'python', ipynb: 'python',
  go: 'go', rs: 'rust', java: 'java', kt: 'kotlin', kts: 'kotlin', cs: 'csharp',
  cc: 'cpp', cpp: 'cpp', cxx: 'cpp', hpp: 'cpp', hh: 'cpp', c: 'c', h: 'c',
  rb: 'ruby', php: 'php', swift: 'swift', scala: 'scala', ex: 'elixir', exs: 'elixir', dart: 'dart', sh: 'shell', bash: 'shell', zsh: 'shell',
}

/** Folders that hold other people's code or build output: not counted for the language. */
const VENDORED = /(^|\/)(node_modules|vendor|third_party|dist|build|out|target|\.venv|venv|Pods)\//

/** Test files and folders, by common conventions across languages (as ModelMancer Pro's benchmark). */
export const TEST_FILE = /(^|\/)(tests?|__tests__|spec|specs)\/|\.(test|spec)\.[a-z]+$|_test\.(go|py|rb|exs?)$|(^|\/)test_[^/]+\.py$|Tests?\.(java|kt|cs|swift)$/

/**
 * The codebase bucket of a repository from its tracked file names, or null when there are none.
 * The main language is the one with the most source files, if it has at least a fifth of them.
 */
export function codebaseOf(files: readonly string[] | null | undefined): Codebase | null {
  if (!files || !files.length) return null
  const counts = new Map<Language, number>()
  let code = 0
  let tests = false
  for (const f of files) {
    if (!tests && TEST_FILE.test(f)) tests = true
    if (VENDORED.test(f)) continue
    const ext = f.slice(f.lastIndexOf('.') + 1).toLowerCase()
    const lang = f.includes('.') ? EXT[ext] : undefined
    if (!lang) continue
    code++
    counts.set(lang, (counts.get(lang) ?? 0) + 1)
  }
  const top = [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0]
  const lang: Language = top && top[1] >= code / 5 ? top[0] : 'other'
  const size: SizeBucket = files.length < SMALL_FILES ? 'small' : files.length < LARGE_FILES ? 'medium' : 'large'
  return { lang, size, tests }
}

/** The bucket as a label: `typescript/medium/tests`. */
export const codebaseKey = (c: Codebase): string => `${c.lang}/${c.size}/${c.tests ? 'tests' : 'no-tests'}`

/** A label back to a bucket, or null when it is not one (anything else is refused, never stored). */
export function parseCodebase(key: unknown): Codebase | null {
  if (typeof key !== 'string' || key.length > 40) return null
  const [lang, size, tests, ...rest] = key.split('/')
  if (rest.length || !(LANGUAGES as readonly string[]).includes(lang ?? '') || !(SIZES as readonly string[]).includes(size ?? '') || (tests !== 'tests' && tests !== 'no-tests')) return null
  return { lang: lang as Language, size: size as SizeBucket, tests: tests === 'tests' }
}

// ---------------------------------------------------------------------------------------------
// Coding tools

/**
 * The tools an outcome can come from: a fixed list, so no free text is stored or shared. The
 * command's own names are accepted too (claude, agy). Anything else counts as "other".
 */
export const OUTCOME_TOOLS = ['claude-code', 'opencode', 'gemini-cli', 'codex', 'copilot', 'aider', 'cline', 'kiro', 'antigravity', 'proxy', 'other'] as const
export type OutcomeTool = (typeof OUTCOME_TOOLS)[number]

const TOOL_ALIASES: Record<string, OutcomeTool> = { claude: 'claude-code', 'claude-code': 'claude-code', agy: 'antigravity', gemini: 'gemini-cli', 'copilot-cli': 'copilot', 'codex-cli': 'codex', 'kiro-cli': 'kiro' }

/** A tool name as given (the command's --tool, an adapter's label) to the fixed list; null when none was given. */
export function toolOf(x: unknown): OutcomeTool | null {
  if (typeof x !== 'string' || !x.trim()) return null
  const t = x.trim().toLowerCase().slice(0, 40)
  if ((OUTCOME_TOOLS as readonly string[]).includes(t)) return t as OutcomeTool
  return TOOL_ALIASES[t] ?? 'other'
}

/** The slice of the outcome map a result belongs to: `opencode`, or `opencode|typescript/medium/tests`. */
export const sliceKey = (tool: OutcomeTool, codebase?: Codebase | string | null): string => {
  const cb = typeof codebase === 'string' ? parseCodebase(codebase) : codebase ?? null
  return cb ? `${tool}|${codebaseKey(cb)}` : tool
}

/** Whether a string is a well-formed slice key (known tool, optional valid codebase bucket). */
export function validSliceKey(key: string): boolean {
  const [tool, cb, ...rest] = key.split('|')
  if (rest.length || !(OUTCOME_TOOLS as readonly string[]).includes(tool ?? '')) return false
  return cb === undefined || parseCodebase(cb) !== null
}
