// Shared wording for everything ModelMancer shows a person: the Claude Code plugin, the command-line
// tools, the adapters (OpenCode, Gemini CLI, the proxy) and ModelMancer Pro use these, so the same
// thing reads the same everywhere: one way to name a pick, count things, show money, ranges and
// times, and answer a mistyped word.

/** "1 task", "3 tasks"; give the plural for words that do not just add an "s". */
export const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`

/** First letter in upper case: "opus" → "Opus". */
export const cap = (x: string): string => x.charAt(0).toUpperCase() + x.slice(1)

/**
 * A pick as people say it, the same in notes, status lines, logs and receipts: a Claude role in
 * capitals ("Opus high"), another provider's display name ("GPT-6.2 Sol high").
 */
export const pickLabel = (model: string, effort?: string | null): string => `${cap(model)}${effort ? ` ${effort}` : ''}`

/** Money: "$0.42", "<$0.01". Costs ModelMancer works out are at API prices (AT_API_PRICES). */
export const usd = (n: number): string => (n < 0.01 ? '<$0.01' : `$${n.toFixed(2)}`)

/** A worked-out amount: "≈ $0.42", "under $0.01" (never "≈ <$0.01"). */
export const aboutUsd = (n: number): string => (n < 0.01 ? 'under $0.01' : `≈ ${usd(n)}`)

/** A share of a limit: "0.42%", "3.4%", "12%"; never "0.00%". */
export const pctText = (n: number): string => (n <= 0 ? '0%' : n < 0.01 ? 'under 0.01%' : n < 1 ? `${n.toFixed(2)}%` : n < 10 ? `${n.toFixed(1)}%` : `${Math.round(n)}%`)

/** The one label for costs ModelMancer works out: never "list prices" or "OpenAI prices". */
export const AT_API_PRICES = 'at API prices'

/** A range with an en dash: "$0.42–$1.40", "10–30"; one value when both ends are the same. */
export const range = (lo: string, hi: string): string => (lo === hi ? lo : `${lo}–${hi}`)

/** How a task went, in the words reports use: never "bad", "failure" or "outcome: unknown". */
export const OUTCOME_WORDS = { good: 'went well', bad: 'went badly', unknown: 'no clear outcome' } as const

/** Where people get help: the public support address (also in the README and on modelmancer.dev). */
export const SUPPORT_EMAIL = 'hello@modelmancer.dev'

const two = (n: number) => String(n).padStart(2, '0')

/** Local date: "2026-12-14". */
export const localDate = (ms: number): string => {
  const d = new Date(ms)
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`
}

/** Local date and time to the minute: "2026-12-14 13:23" (never UTC without saying so). */
export const localTime = (ms: number): string => `${localDate(ms)} ${clockTime(ms)}`
/** The local time of day: "14:32". */
export const clockTime = (ms: number): string => {
  const d = new Date(ms)
  return `${two(d.getHours())}:${two(d.getMinutes())}`
}

/** A moment in the coming days: "Tue 14:32", in local time and on the 24-hour clock like every other time. */
export const weekdayTime = (ms: number): string => `${new Date(ms).toLocaleDateString(undefined, { weekday: 'short' })} ${clockTime(ms)}`

/**
 * The first note a person sees, once, in any tool: what ModelMancer does, how to let it pick, how to
 * override. `turnOn`: how this tool switches it on ("/mancer on", "MODELMANCER_MODE=on"); `status`:
 * where the reasons are shown ("/mancer status"); `checkOff`: what turns the daily version check off
 * (null: it is off already).
 */
export function welcomeNote(mode: 'observe' | 'on', turnOn: string, status: string, checkOff: string | null = null): string {
  const check = checkOff ? ` It looks for updates once a day (${checkOff} turns that off).` : ''
  const override = 'Start a message with m:opus, m:sonnet or m:high to choose yourself; that stays until m:auto.'
  return mode === 'observe'
    ? `ModelMancer is watching: it shows the model and effort it would pick for each task and changes nothing yet. ${turnOn} lets it pick.${check}`
    : `ModelMancer picks the model and effort for each task. ${override} ${status} shows why.${check}`
}

/** Kinds of work whose stored name is not how people say it. */
const KIND_NAMES: Record<string, string> = { 'small-edit': 'small edit', 'long-context': 'long material', read: 'reading' }

/** A kind of work by its name in reports: "small-edit" → "small edit". */
export const kindName = (category: string): string => (Object.hasOwn(KIND_NAMES, category) ? KIND_NAMES[category]! : category)

/**
 * The kind of work as people read it. A migration or money logic that the rules handle as security
 * work is "risky work", not "security" (as `modelmancer route` says: "handled as risky work").
 */
export function kindLabel(category: string, reasons: readonly string[]): string {
  return category === 'security' && !reasons.includes('security') && reasons.some((x) => x === 'data migration' || x === 'money or trading logic') ? 'risky work' : kindName(category)
}

/** How a cost compares with another: "12% less", "8% more", or "about the same" within half a percent. */
export function pctWords(a: number, b: number): string {
  const p = b > 0 ? Math.round(((a - b) / b) * 100) : 0
  return p > 0 ? `${p}% more` : p < 0 ? `${-p}% less` : 'about the same'
}

/** A setting as given, what it takes, and what applies instead when it is none of those. */
export interface GivenSetting {
  name: string
  value: unknown
  takes: readonly string[]
  used: string
}

/** One line on settings that hold something they do not take, or null: else the fallback would go unnoticed. */
export function settingsNote(given: readonly GivenSetting[]): string | null {
  const bad = given.filter((g) => g.value !== undefined && g.value !== null && g.value !== '' && !g.takes.includes(String(g.value)))
  return bad.length ? `ModelMancer: ${bad.map((g) => `the setting ${g.name} cannot be "${String(g.value).slice(0, 30)}" (it takes ${g.takes.join(', ')}), so ${g.used} applies`).join('; ')}.` : null
}

/** `--flag=value` as `--flag value`, for the flags given; everything after a `--` stays as it is. */
export function splitFlags(argv: readonly string[], flags: readonly string[]): string[] {
  const end = argv.indexOf('--')
  return argv.flatMap((a, i) => {
    const at = a.indexOf('=')
    return at > 2 && a.startsWith('--') && (end < 0 || i < end) && flags.includes(a.slice(0, at)) ? [a.slice(0, at), a.slice(at + 1)] : [a]
  })
}

/** Edit distance between two short words (insertions, deletions, substitutions, swaps). */
function distance(a: string, b: string): number {
  const d: number[][] = Array.from({ length: a.length + 1 }, (_, i) => Array.from({ length: b.length + 1 }, (_, j) => (i === 0 ? j : j === 0 ? i : 0)))
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1
      d[i]![j] = Math.min(d[i - 1]![j]! + 1, d[i]![j - 1]! + 1, d[i - 1]![j - 1]! + cost)
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i]![j] = Math.min(d[i]![j]!, d[i - 2]![j - 2]! + 1)
    }
  }
  return d[a.length]![b.length]!
}

/** The option a mistyped word most likely meant: a unique prefix, or the nearest within two edits; else null. */
export function didYouMean(word: string, options: readonly string[]): string | null {
  const w = word.toLowerCase()
  if (!w) return null
  const prefixed = options.filter((o) => o.toLowerCase().startsWith(w))
  if (prefixed.length === 1) return prefixed[0]!
  let best: string | null = null
  let bestD = 3
  for (const o of options) {
    const dist = distance(w, o.toLowerCase())
    if (dist < bestD) {
      best = o
      bestD = dist
    }
  }
  return bestD <= Math.min(2, Math.max(1, Math.floor(w.length / 3))) ? best : null
}

/**
 * The answer to a word that is not one of the choices, the same everywhere:
 * `"staus" is not a /mancer command. Did you mean status? /mancer help lists them all.`
 */
export function notOneOf(word: string, what: string, options: readonly string[], listHint: string): string {
  const guess = didYouMean(word, options)
  return `"${word}" is not ${what}.${guess ? ` Did you mean ${guess}?` : ''} ${listHint}`
}
