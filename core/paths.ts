// Risk from the files being changed (feature: route by changed files) and team rules committed
// to the repository as .modelmancer.json (feature: team rules in the repo). Pure functions.

import type { Category, Effort, Tier } from './models'

export type PathRisk = 'critical' | 'risky' | 'normal' | 'cheap'

export interface PathRule {
  /** A glob: `*` within a folder, `**` across folders, matched against the repo-relative path. */
  pattern: string
  risk: PathRisk
  label: string
}

/** Built-in rules. Team rules come first and win. */
export const DEFAULT_PATH_RULES: PathRule[] = [
  // Documentation first: a README inside auth/ or migrations/ is still documentation.
  { pattern: '**/*.{md,mdx,rst}', risk: 'cheap', label: 'docs' },
  { pattern: '**/{docs,doc}/**', risk: 'cheap', label: 'docs' },
  { pattern: '**/migrations/**', risk: 'critical', label: 'database migration' },
  { pattern: '**/migrate/**', risk: 'critical', label: 'database migration' },
  { pattern: '**/*.sql', risk: 'risky', label: 'SQL' },
  { pattern: '**/{auth,authn,authz,security,crypto,iam,permissions,acl}/**', risk: 'critical', label: 'auth or security code' },
  // File names whose stem is a security word: auth.ts, auth_service.py, AuthController.java, jwt-utils.ts.
  // Whole stems only, so author.ts, tokenizer.ts and session.ts are not caught.
  { pattern: '**/{auth,Auth,oauth,OAuth,jwt,Jwt,JWT,token,Token,password,Password,crypto,Crypto,credential,Credential}{,s,_*,-*,.*,[A-Z]*}.*', risk: 'risky', label: 'auth or security code' },
  { pattern: '**/{payments,payment,billing,invoices,invoice,checkout,ledger,wallet,trading}/**', risk: 'critical', label: 'money logic' },
  { pattern: '**/.env*', risk: 'critical', label: 'secrets file' },
  { pattern: '**/{secrets,credentials}*', risk: 'critical', label: 'secrets file' },
  { pattern: '**/{terraform,infra,infrastructure,k8s,kubernetes,helm,deploy,deployment}/**', risk: 'risky', label: 'infrastructure' },
  { pattern: '**/*.{tf,tfvars}', risk: 'risky', label: 'infrastructure' },
  { pattern: '**/.github/workflows/**', risk: 'risky', label: 'CI pipeline' },
  { pattern: '**/{Dockerfile,docker-compose.yml,docker-compose.yaml}', risk: 'risky', label: 'deployment config' },
  { pattern: '**/{schema.prisma,schema.rb,schema.sql}', risk: 'critical', label: 'database schema' },
  { pattern: '**/*.{snap,lock}', risk: 'cheap', label: 'generated file' },
  { pattern: '**/{package-lock.json,yarn.lock,pnpm-lock.yaml,Cargo.lock,poetry.lock}', risk: 'cheap', label: 'lock file' },
]

/** Most alternatives one pattern may expand to through `{a,b}` groups. */
export const MAX_GLOB_EXPANSIONS = 128

type Tok = { k: 'lit'; c: string } | { k: 'one' } | { k: 'star' } | { k: 'globstar' } | { k: 'dirs' } | { k: 'class'; ranges: [string, string][]; neg: boolean }

/** Expands `{a,b}` groups (not nested) into plain patterns; null when there would be too many. */
function expandBraces(glob: string): string[] | null {
  const open = glob.indexOf('{')
  const close = open < 0 ? -1 : glob.indexOf('}', open)
  if (open < 0 || close < 0) return [glob]
  const rest = expandBraces(glob.slice(close + 1))
  if (!rest) return null
  const out: string[] = []
  for (const alt of glob.slice(open + 1, close).split(',')) {
    for (const r of rest) {
      out.push(glob.slice(0, open) + alt + r)
      if (out.length > MAX_GLOB_EXPANSIONS) return null
    }
  }
  return out
}

function tokenize(glob: string): Tok[] {
  const toks: Tok[] = []
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i]!
    if (c === '*') {
      if (glob[i + 1] === '*') {
        i++
        if (glob[i + 1] === '/') {
          i++
          toks.push({ k: 'dirs' })
        } else toks.push({ k: 'globstar' })
      } else if (toks[toks.length - 1]?.k !== 'star') toks.push({ k: 'star' }) // `**` without a slash and repeated `*` collapse
    } else if (c === '?') toks.push({ k: 'one' })
    else if (c === '[') {
      const end = glob.indexOf(']', i + 2)
      if (end < 0) {
        toks.push({ k: 'lit', c })
        continue
      }
      let body = glob.slice(i + 1, end)
      const neg = body.startsWith('!') || body.startsWith('^')
      if (neg) body = body.slice(1)
      const ranges: [string, string][] = []
      for (let j = 0; j < body.length; j++) {
        if (body[j + 1] === '-' && j + 2 < body.length) {
          ranges.push([body[j]!, body[j + 2]!])
          j += 2
        } else ranges.push([body[j]!, body[j]!])
      }
      toks.push({ k: 'class', ranges, neg })
      i = end
    } else toks.push({ k: 'lit', c })
  }
  return toks
}

/**
 * Matches one tokenized pattern against a path in O(tokens × path length), by dynamic programming
 * from the end. No regular expressions, so no catastrophic backtracking on hostile patterns.
 */
function matchTokens(toks: Tok[], path: string): boolean {
  const n = path.length
  let next = new Uint8Array(n + 1)
  next[n] = 1 // no tokens left: matches only at the end of the path
  for (let i = toks.length - 1; i >= 0; i--) {
    const t = toks[i]!
    const cur = new Uint8Array(n + 1)
    if (t.k === 'star' || t.k === 'globstar') {
      for (let j = n; j >= 0; j--) cur[j] = next[j] || (j < n && (t.k === 'globstar' || path[j] !== '/') && cur[j + 1]) ? 1 : 0
    } else if (t.k === 'dirs') {
      // Zero or more whole folders: empty, or any text ending with a slash.
      let anyAfterSlash = 0
      for (let j = n; j >= 0; j--) {
        if (j < n && path[j] === '/' && next[j + 1]) anyAfterSlash = 1
        cur[j] = next[j] || anyAfterSlash ? 1 : 0
      }
    } else {
      for (let j = 0; j < n; j++) {
        const ch = path[j]!
        let ok: boolean
        if (t.k === 'lit') ok = ch === t.c
        else if (t.k === 'one') ok = ch !== '/'
        else ok = ch !== '/' && t.ranges.some(([a, b]) => ch >= a && ch <= b) !== t.neg
        cur[j] = ok && next[j + 1] ? 1 : 0
      }
    }
    next = cur
  }
  return next[0] === 1
}

/**
 * Compiles a glob to a matcher. Supports `**` (any folders), `*` and `?` within a folder, `[a-z]`
 * classes and `{a,b}` alternatives. Runs in linear time per alternative; a pattern that expands
 * to more than MAX_GLOB_EXPANSIONS alternatives matches nothing.
 */
export function globMatcher(glob: string): (path: string) => boolean {
  const alts = expandBraces(glob)
  if (!alts) return () => false
  const compiled = alts.map(tokenize)
  return (path) => compiled.some((t) => matchTokens(t, path))
}

// Matchers are memoised per pattern: compiling is the costly part, and patterns repeat.
const matchers = new Map<string, (path: string) => boolean>()
function matches(pattern: string, path: string): boolean {
  let m = matchers.get(pattern)
  if (!m) matchers.set(pattern, (m = globMatcher(pattern)))
  return m(path)
}

/** Repo-relative path, with forward slashes and no leading "./". */
export function relativePath(file: string, cwd: string): string {
  let p = file.replace(/\\/g, '/')
  const root = cwd.replace(/\\/g, '/').replace(/\/$/, '') + '/'
  if (p.startsWith(root)) p = p.slice(root.length)
  return p.replace(/^\.\//, '')
}

export interface PathVerdict {
  risk: PathRisk
  label: string
}

/** The first matching rule decides; team rules are checked before the built-in ones. */
export function riskOf(path: string, teamRules: PathRule[] = []): PathVerdict {
  const p = path.startsWith('/') ? path.slice(1) : path
  for (const r of [...teamRules, ...DEFAULT_PATH_RULES]) if (matches(r.pattern, p) || matches(r.pattern, '/' + p)) return { risk: r.risk, label: r.label }
  return { risk: 'normal', label: 'code' }
}

const RISK_ORDER: PathRisk[] = ['cheap', 'normal', 'risky', 'critical']
export const higherRisk = (a: PathRisk, b: PathRisk): PathRisk => (RISK_ORDER.indexOf(a) >= RISK_ORDER.indexOf(b) ? a : b)

/** Rungs to add for a path risk: critical work goes two rungs up, risky one. */
export const rungBumpFor = (r: PathRisk) => (r === 'critical' ? 2 : r === 'risky' ? 1 : 0)

// ---------------------------------------------------------------------------------------------
// Team rules: .modelmancer.json in the repository root.

export interface TeamRules {
  /** Path globs and their risk, e.g. { "payments/**": "critical", "docs/**": "cheap" }. */
  paths?: Record<string, PathRisk>
  /** Effort floor per category, e.g. { "security": "xhigh" }. */
  effortFloor?: Partial<Record<Category, Effort>>
  /** Models the team never wants picked automatically. */
  neverAuto?: Tier[]
  /** Extra checks reminded for risky work, e.g. "run make check-migrations". */
  reminders?: string[]
  /** Commit review for this repo: "risky" (default), "always" or "off". */
  commitReview?: 'risky' | 'always' | 'off'
}

const RISKS: PathRisk[] = ['critical', 'risky', 'normal', 'cheap']
const EFFORT_NAMES = ['low', 'medium', 'high', 'xhigh', 'max']
const TIER_NAMES = ['haiku', 'sonnet', 'opus', 'fable']

/** Limits on .modelmancer.json: it comes from the repository, so it is untrusted input. */
export const TEAM_RULES_MAX_BYTES = 64 * 1024
export const TEAM_RULES_MAX_PATHS = 100
export const TEAM_RULES_MAX_PATTERN = 200

/** Parses and validates .modelmancer.json; anything malformed is dropped with a warning. */
export function parseTeamRules(json: string): { rules: TeamRules; pathRules: PathRule[]; warnings: string[] } {
  const warnings: string[] = []
  if (json.length > TEAM_RULES_MAX_BYTES) return { rules: {}, pathRules: [], warnings: [`.modelmancer.json is larger than ${TEAM_RULES_MAX_BYTES / 1024} KB; ignored`] }
  let raw: any
  try {
    raw = JSON.parse(json)
  } catch {
    return { rules: {}, pathRules: [], warnings: ['.modelmancer.json is not valid JSON; ignored'] }
  }
  if (!raw || typeof raw !== 'object') return { rules: {}, pathRules: [], warnings: ['.modelmancer.json must hold an object; ignored'] }
  const rules: TeamRules = {}
  const pathRules: PathRule[] = []
  if (raw.paths && typeof raw.paths === 'object') {
    rules.paths = {}
    const entries = Object.entries(raw.paths)
    if (entries.length > TEAM_RULES_MAX_PATHS) warnings.push(`paths: only the first ${TEAM_RULES_MAX_PATHS} rules are used`)
    for (const [pattern, risk] of entries.slice(0, TEAM_RULES_MAX_PATHS)) {
      if (pattern.length > TEAM_RULES_MAX_PATTERN) warnings.push(`paths: a pattern longer than ${TEAM_RULES_MAX_PATTERN} characters was ignored`)
      else if (typeof risk === 'string' && RISKS.includes(risk as PathRisk)) {
        rules.paths[pattern] = risk as PathRisk
        pathRules.push({ pattern: pattern.replace(/^\//, ''), risk: risk as PathRisk, label: `team rule ${pattern}` })
      } else warnings.push(`paths["${pattern}"]: risk must be one of ${RISKS.join(', ')}`)
    }
  }
  if (raw.effortFloor && typeof raw.effortFloor === 'object') {
    rules.effortFloor = {}
    for (const [c, e] of Object.entries(raw.effortFloor)) {
      if (typeof e === 'string' && EFFORT_NAMES.includes(e)) (rules.effortFloor as any)[c] = e
      else warnings.push(`effortFloor["${c}"]: effort must be one of ${EFFORT_NAMES.join(', ')}`)
    }
  }
  const strange = (Array.isArray(raw.neverAuto) ? raw.neverAuto : raw.neverAuto === undefined ? [] : [raw.neverAuto]).filter((t: unknown) => typeof t !== 'string' || !TIER_NAMES.includes(t))
  if (strange.length || (raw.neverAuto !== undefined && !Array.isArray(raw.neverAuto))) warnings.push(`neverAuto: must be a list of models (${TIER_NAMES.join(', ')})${strange.length ? `; "${String(strange[0]).slice(0, 30)}" was ignored` : ''}`)
  if (raw.commitReview !== undefined && !['risky', 'always', 'off'].includes(raw.commitReview)) warnings.push('commitReview: must be one of risky, always, off')
  if (Array.isArray(raw.neverAuto)) rules.neverAuto = raw.neverAuto.filter((t: unknown) => typeof t === 'string' && TIER_NAMES.includes(t))
  if (Array.isArray(raw.reminders)) rules.reminders = raw.reminders.filter((r: unknown) => typeof r === 'string').map((r: string) => r.slice(0, 200)).slice(0, 10)
  if (['risky', 'always', 'off'].includes(raw.commitReview)) rules.commitReview = raw.commitReview
  return { rules, pathRules, warnings }
}
