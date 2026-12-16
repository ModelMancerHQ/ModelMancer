// ModelMancer's model data: prices, quality per task category and effort, token use, caps and
// provider model ids. Everything the brain and planner know about the models lives here, so a
// new model or a price change is a data edit, not a code change.
//
// Sources (December 2026): Anthropic's documentation and announcements, independent leaderboards
// and benchmarks, and practitioner reports; see the README's Evidence section.
// Values marked (est) are interpolations where no published number exists; please replace them
// with measured data when it appears (see CONTRIBUTING.md).

export type Tier = 'haiku' | 'sonnet' | 'opus' | 'fable'
export type Effort = 'low' | 'medium' | 'high' | 'xhigh' | 'max'

export const TIERS: readonly Tier[] = ['haiku', 'sonnet', 'opus', 'fable']
export const EFFORTS: readonly Effort[] = ['low', 'medium', 'high', 'xhigh', 'max']

/** When this data was last checked against its sources. ModelMancer warns once it is 90 days old. */
export const DATA_AS_OF = '2026-12-11'

export type Category =
  | 'coding' // implementing features, well-scoped changes
  | 'small-edit' // renames, one-line fixes, formatting
  | 'debugging' // root cause, failing tests, outages
  | 'review' // general code review
  | 'security' // security review, auth, secrets, PII, migrations of sensitive data
  | 'architecture' // planning, system design, ADRs, trade-offs
  | 'reasoning' // hard analysis: math, statistics, research conclusions
  | 'research' // multi-step research synthesis, comparisons, reports from sources
  | 'writing' // documents, business cases, emails, docs
  | 'read' // read-only search, exploration, inventories, summaries
  | 'orchestration' // long-horizon agentic work coordinating many agents
  | 'terminal' // tool and terminal work: running commands, CI, deploy scripts
  | 'long-context' // reading and answering over very long inputs
  | 'business' // strategy, pricing, launches, sales, priorities
  | 'finance' // money figures: forecasts, expenses, invoices, tax
  | 'legal' // contracts, terms, privacy rules, licences
  | 'apps' // steps in connected apps: mail, calendar, tickets, chat, files

export const CATEGORIES: readonly Category[] = ['coding', 'small-edit', 'debugging', 'review', 'security', 'architecture', 'reasoning', 'research', 'writing', 'read', 'orchestration', 'terminal', 'long-context', 'business', 'finance', 'legal', 'apps']

/** The kinds of work version 0.5.11 and older know: they refuse a whole file that names another (community.ts, withKinds). */
export const FIRST_KINDS: readonly Category[] = CATEGORIES.slice(0, 13)

/** USD per million tokens, Anthropic API list prices. Source: platform.claude.com pricing, Dec 2026. */
export interface Price {
  input: number
  cacheWrite5m: number
  cacheRead: number
  output: number
}

export const PRICES: Record<Tier, Price> = {
  haiku: { input: 0.1, cacheWrite5m: 0.125, cacheRead: 0.01, output: 0.5 }, // up to 100k-token prompts; 5x above
  sonnet: { input: 2, cacheWrite5m: 2.5, cacheRead: 0.1, output: 10 },
  opus: { input: 4, cacheWrite5m: 5, cacheRead: 0.2, output: 20 },
  fable: { input: 8, cacheWrite5m: 10, cacheRead: 0.2, output: 40 },
}

/** Haiku bills the whole request at 5x past this prompt size. */
export const HAIKU_PRICE_JUMP_TOKENS = 100_000

type Row = [number, number, number, number, number] // low, medium, high, xhigh, max
type Table = Record<Tier, Row>

// General intelligence: Artificial Analysis Intelligence Index v5.0.2 per effort (independent).
const GENERAL: Table = {
  fable: [54, 56, 62, 62, 65],
  opus: [35, 48, 52, 58, 59],
  sonnet: [26, 31, 41, 50, 55],
  haiku: [19, 25, 30, 35, 37],
}

// Coding: SWE-bench Pro (Anthropic cost guide, vendor). Opus sweep measured; others partly (est).
// Opus: 87.4 / 92.8 / 95.3 / 96.7; Sonnet high 87.6; Fable low 94.6, high 96.3.
// Max is never better than xhigh in published coding runs (FrontierCode), so it is not credited.
const CODING: Table = {
  fable: [94.6, 95.5 /* est */, 96.3, 96.5 /* est */, 96.0 /* est: max < xhigh */],
  opus: [87.4, 92.8, 95.3, 96.7, 96.7 /* est */],
  sonnet: [75.0 /* est */, 80.6 /* est: ~7 below high */, 87.6, 89.0 /* est */, 88.0 /* est */],
  haiku: [62.0 /* est */, 68.0 /* est */, 72.0 /* est */, 74.0 /* est */, 74.0 /* est */],
}

// Terminal and tool use: Sonnet 5.5 >= Opus 5.5 (Terminal-Bench 4.1 63.6 vs 62.1, tau2 airline).
const TERMINAL: Table = {
  fable: [58, 61, 66, 66, 66],
  opus: [50, 56, 60, 62, 62],
  sonnet: [48, 55, 61, 64, 63],
  haiku: [25, 30, 34, 36, 36],
}

// Research synthesis: DeepResearch Bench II: Opus +2.4 over Sonnet, Fable no measurable gain.
const RESEARCH: Table = {
  fable: [70, 74, 76, 76, 76],
  opus: [70, 74, 76, 77, 77],
  sonnet: [67, 71.5, 74, 75, 75],
  haiku: [55, 60, 63, 64, 64],
}

// Writing and knowledge work: GDPval-AA Elo (Opus 1866, Sonnet 1838, Fable 1830, Haiku 1629),
// rescaled; Opus >= Fable.
const WRITING: Table = {
  fable: [80, 82, 83, 83, 83],
  opus: [80, 83, 85, 85, 85],
  sonnet: [78, 81, 83, 83, 83],
  haiku: [65, 68, 70, 70, 70],
}

// Long context: AA-LCR, all four within 2 points (82.7-84.7).
const LONG_CONTEXT: Table = {
  fable: [82, 84, 84.7, 84.7, 84.7],
  opus: [82, 84, 84.5, 84.5, 84.5],
  sonnet: [81, 83.5, 84, 84, 84],
  haiku: [80, 82.7, 83, 83, 83],
}

// Read-only lookups: all tiers pass checkable lookups; low effort skips checks (Anthropic docs).
const READ: Table = {
  fable: [80, 88, 89, 89, 89],
  opus: [80, 88, 89, 89, 89],
  sonnet: [79, 87, 88, 88, 88],
  haiku: [70, 84, 86, 86, 86],
}

// Steps in connected apps: share of tasks done right in all five of five runs, Zapier AutomationBench
// 1.5.3 (independent; every value measured, except Opus high, measured 14 and kept at medium's 15).
const APPS: Table = {
  fable: [23, 28, 32, 38, 45],
  opus: [11, 15, 15, 23, 27],
  sonnet: [3, 3, 8, 17, 35],
  haiku: [0, 2, 3, 6, 6],
}

/** Quality of each model and effort, per task category, on that category's own scale. */
export const QUALITY: Record<Category, Table> = {
  coding: CODING,
  'small-edit': CODING,
  debugging: CODING, // Sonnet within ~3 on SRE Bench; no direct debugging benchmark
  review: CODING, // no controlled review benchmark; coding is the closest proxy
  security: CODING,
  architecture: GENERAL, // novel planning tracks general reasoning (ARC-AGI-3, RLI)
  reasoning: GENERAL, // HLE: Fable 74.3, Opus 61.4, Sonnet 55.0, Haiku 44.4
  research: RESEARCH,
  writing: WRITING,
  read: READ,
  orchestration: GENERAL,
  terminal: TERMINAL,
  'long-context': LONG_CONTEXT,
  business: WRITING, // documents and decisions from knowledge work (GDPval-AA), as writing
  finance: WRITING,
  legal: WRITING,
  apps: APPS,
}

export const quality = (c: Category, t: Tier, e: Effort): number => QUALITY[c][t][EFFORTS.indexOf(e)] ?? 0

/** A rung: one model at one effort. */
export interface Rung {
  tier: Tier
  effort: Effort
}

/**
 * Escalation ladders per category, from the report's per-task table. Rung 0 is the default;
 * each risk signal or failure moves one rung up. The planner treats a rung as a quality target
 * and may meet it with a cheaper model and effort that scores at least as well.
 */
// small-edit stays at Sonnet medium (MM-22): it is the report's pick for "small, precise edits and
// renames" (per-task table), and the only data below it is estimated (Sonnet low and every Haiku
// coding value are marked est). Haiku is a near-equal only on read-only, checkable work, and low
// effort "is more likely to skip a search, stop early, or skip a check" (Anthropic effort docs).
// A cheaper start would also be caught late: failures.ts escalates on failed checks (tests, build,
// lint), which a typo or wording fix in prose rarely runs, so a wrong pick shows up only as a bad
// outcome for learn.ts. Typo and wording fixes in docs now classify as small-edit (classify.ts)
// instead of writing, so on an Opus floor they already drop from Opus medium to Opus low.
// Only a start that was asked to be cheaper (stretch mode, or enough good tasks here: learn.ts) goes
// one effort step under rung 0 (planner.ts rungBelow), on routine work alone.
export const LADDERS: Record<Category, Rung[]> = {
  coding: [{ tier: 'opus', effort: 'medium' }, { tier: 'opus', effort: 'high' }, { tier: 'opus', effort: 'xhigh' }, { tier: 'fable', effort: 'high' }],
  'small-edit': [{ tier: 'sonnet', effort: 'medium' }, { tier: 'sonnet', effort: 'high' }, { tier: 'opus', effort: 'medium' }],
  debugging: [{ tier: 'opus', effort: 'high' }, { tier: 'opus', effort: 'xhigh' }, { tier: 'fable', effort: 'high' }],
  review: [{ tier: 'opus', effort: 'medium' }, { tier: 'opus', effort: 'high' }, { tier: 'opus', effort: 'xhigh' }],
  security: [{ tier: 'opus', effort: 'high' }, { tier: 'opus', effort: 'xhigh' }, { tier: 'fable', effort: 'high' }],
  architecture: [{ tier: 'opus', effort: 'high' }, { tier: 'fable', effort: 'high' }],
  reasoning: [{ tier: 'fable', effort: 'medium' }, { tier: 'fable', effort: 'high' }],
  research: [{ tier: 'opus', effort: 'medium' }, { tier: 'opus', effort: 'high' }],
  writing: [{ tier: 'opus', effort: 'medium' }, { tier: 'opus', effort: 'high' }],
  read: [{ tier: 'sonnet', effort: 'medium' }, { tier: 'opus', effort: 'medium' }],
  orchestration: [{ tier: 'opus', effort: 'xhigh' }, { tier: 'fable', effort: 'high' }],
  terminal: [{ tier: 'sonnet', effort: 'high' }, { tier: 'opus', effort: 'high' }],
  'long-context': [{ tier: 'sonnet', effort: 'medium' }, { tier: 'opus', effort: 'medium' }],
  business: [{ tier: 'opus', effort: 'medium' }, { tier: 'opus', effort: 'high' }],
  // A wrong figure or clause is found late and costs more than the effort: these start high and never lower.
  finance: [{ tier: 'opus', effort: 'high' }, { tier: 'opus', effort: 'xhigh' }],
  legal: [{ tier: 'opus', effort: 'high' }, { tier: 'opus', effort: 'xhigh' }],
  // A quick step at the lowest rung; what others see or what is hard to undo starts one up (classify.ts `sensitive`).
  apps: [{ tier: 'opus', effort: 'low' }, { tier: 'opus', effort: 'medium' }, { tier: 'opus', effort: 'high' }],
}

/** Highest effort ModelMancer picks by itself, per model. Max only when the person asks. */
export const AUTO_EFFORT_CAP: Record<Tier, Effort> = { fable: 'high', opus: 'xhigh', sonnet: 'high', haiku: 'high' }
/** The effort each model runs at when nobody sets one (Anthropic's effort docs). */
export const USUAL_EFFORT: Record<Tier, Effort> = { haiku: 'medium', sonnet: 'high', opus: 'medium', fable: 'high' }
/** Fable may go to xhigh on long agentic runs (orchestration), per Anthropic guidance. */
export const FABLE_XHIGH_CATEGORIES: readonly Category[] = ['orchestration']

/**
 * Output tokens per request at medium effort, measured over ~42,000 real Claude Code requests
 * (Opus 760, Fable 1,780, Sonnet 830, Haiku 1,700), and how output grows with effort within a
 * model (Artificial Analysis tokens per task, relative to medium). Calibration replaces these
 * with the person's own numbers once it has 20 requests for a model and effort.
 */
export const OUTPUT_AT_MEDIUM: Record<Tier, number> = { haiku: 1700, sonnet: 830, opus: 760, fable: 1780 }
/** Output tokens (thousands) Artificial Analysis measured to run its Intelligence Index, per effort. */
export const AA_TOKENS: Table = {
  fable: [35.9, 43.1, 97.8, 162, 274],
  opus: [19.1, 43.8, 60.1, 103, 173],
  sonnet: [20.9, 30.7, 58.4, 122, 285],
  haiku: [28.2, 53.3, 88.1, 136, 226],
}
export const effortOutputFactor = (t: Tier, e: Effort): number => (AA_TOKENS[t][EFFORTS.indexOf(e)] ?? 1) / (AA_TOKENS[t][1] ?? 1)

/** Requests a task takes before calibration has the person's own number. */
export const DEFAULT_STEPS_PER_TASK = 20

/**
 * How much a whole task reads at each effort, relative to medium. Higher effort makes more tool calls
 * and takes more steps, and every one reads the conversation again, so in a long conversation this,
 * not the longer answer, is most of what effort costs. Opus 5.5's input tokens per task (thousands)
 * in Zapier's AutomationBench, 657 agent tasks (zapier.com/benchmarks/claude-opus5_5-report); the
 * other models are taken to grow alike (est).
 */
const READ_PER_TASK = [341.0, 505.1, 557.6, 682.6, 856.9]
export const effortReadFactor = (e: Effort): number => (READ_PER_TASK[EFFORTS.indexOf(e)] ?? 1) / READ_PER_TASK[1]!

/**
 * What a task in connected apps takes, measured: output and input tokens (thousands) per task and
 * effort in the same benchmark's 657 tasks. Sonnet's xhigh takes 1.6 times its medium there, not the
 * 4 times of the general runs, so app work is priced from these. Fable and Haiku: as Opus (est).
 */
const APP_OPUS = { out: [12.7, 15.7, 17.2, 21.9, 39.5], read: READ_PER_TASK }
const APP_TASK: Record<Tier, { out: number[]; read: number[] }> = {
  fable: APP_OPUS,
  opus: APP_OPUS,
  sonnet: { out: [12.2, 13.4, 15.9, 22.0, 61.7], read: [320.0, 359.9, 437.4, 575.8, 1209.8] },
  haiku: APP_OPUS,
}
/** Output tokens per request for work in connected apps. */
export const appOutput = (t: Tier, e: Effort): number => (APP_TASK[t].out[EFFORTS.indexOf(e)]! * 1000) / DEFAULT_STEPS_PER_TASK
/** How much such a task reads, relative to Opus at medium. */
export const appReadFactor = (t: Tier, e: Effort): number => APP_TASK[t].read[EFFORTS.indexOf(e)]! / READ_PER_TASK[1]!

// ---------------------------------------------------------------------------------------------
// Providers

export type Provider = 'anthropic' | 'bedrock' | 'vertex' | 'foundry' | 'mantle' | 'aws-platform' | 'gateway'

const on = (v: string | undefined) => !!v && !/^(0|false|no|off)$/i.test(v.trim())

/**
 * Which provider serves the models, from Claude Code's environment variables. A base URL counts as
 * a third-party gateway only when it points somewhere other than Anthropic: the desktop app sets it
 * to Anthropic's own API.
 */
export function providerFrom(e: { bedrock?: string; vertex?: string; foundry?: string; mantle?: string; baseUrl?: string }): Provider {
  if (on(e.bedrock)) return 'bedrock'
  if (on(e.vertex)) return 'vertex'
  if (on(e.foundry)) return 'foundry'
  if (on(e.mantle)) return 'mantle'
  if (e.baseUrl) {
    let host = ''
    try {
      host = new URL(e.baseUrl).hostname.toLowerCase()
    } catch {
      return 'gateway'
    }
    if (host !== 'anthropic.com' && !host.endsWith('.anthropic.com')) return 'gateway'
  }
  return 'anthropic'
}

/**
 * Model ids per provider: full ids on the Anthropic API, aliases elsewhere. Where a provider's
 * alias resolves to an older model (Bedrock `sonnet` is Sonnet 4.5, `haiku` is Haiku 4.5), that
 * tier is left out, so ModelMancer never routes work to a model older than the person expects.
 */
export const MODEL_IDS: Record<Provider, Partial<Record<Tier, string>>> = {
  anthropic: { fable: 'claude-fable-5-2', opus: 'claude-opus-5-5', sonnet: 'claude-sonnet-5-5', haiku: 'claude-haiku-5-5' },
  bedrock: { fable: 'fable', opus: 'opus' }, // sonnet/haiku aliases point at 4.5 there: not offered
  mantle: { fable: 'fable', opus: 'opus' },
  vertex: { fable: 'fable', opus: 'opus', sonnet: 'sonnet' }, // haiku is 4.5
  foundry: { fable: 'fable', opus: 'opus', sonnet: 'sonnet' }, // haiku is 4.5; only deployed models work
  'aws-platform': { fable: 'fable', opus: 'opus' }, // sonnet is 4.6, haiku 4.5
  gateway: { opus: 'opus', sonnet: 'sonnet' }, // fable resolves to Fable 5 on gateways
}

/**
 * Which models this data describes. Learned levels are evidence about particular models, so a
 * learner (such as ModelMancer Pro's) starts that evidence fresh when a release brings new ones.
 */
export const MODEL_GENERATION = Object.values(MODEL_IDS.anthropic).sort().join(',')

/**
 * Models that take their effort per message: within a running request it stays what it was when the
 * request began, even where the model changes (measured in Claude Code, DECISIONS.md). Older ones take it with
 * every request, at the price of writing the conversation to the cache again.
 */
export const effortPerMessage = (model: string): boolean => /\b(fable|mythos)-5-[12]\b|\bopus-5(-5)?(?![-\d]*\d)|\b(sonnet|haiku)-5-5\b/i.test(model)

/** Maps a model id or alias ("claude-opus-5-5", "opus[1m]") to a tier, or null if unknown. */
export function tierOf(model: string | undefined | null): Tier | null {
  const m = (model ?? '').toLowerCase()
  if (m.includes('fable')) return 'fable'
  if (m.includes('opus') || m === 'best') return 'opus'
  if (m.includes('sonnet')) return 'sonnet'
  if (m.includes('haiku')) return 'haiku'
  return null
}
