// Per-provider model tables and the pick for each provider, computed from that provider's own
// models, prices, efforts, token use and strengths per kind of work, and corrected by that
// provider's own outcomes as they come in.
//
// The engine decides what a task needs in Claude terms: the quality its pick reaches for the task's
// category, on that category's own scale (core/models.ts). For another provider, this module finds
// the cheapest model and effort of that provider expected to reach the same quality (quality
// first: when none is expected to, the strongest one).
//
// Each provider's own picking logic (PROVIDER_TABLES, `rule` says it in plain words):
// - its own models, cheapest to strongest, and the efforts each one accepts (its own scale: OpenAI
//   and xAI call it reasoning effort, Google thinking level; DeepSeek offers low, high and max only);
// - its own prices, including the ones that change by date or prompt size (`priceAt`);
// - its own token use per effort (how much more an effort costs), measured by Artificial Analysis
//   for every model the same way (`outputTokens`);
// - its own strengths per kind of work, where one benchmark measures every vendor the same way
//   (`STRENGTH_BENCHMARKS`): a model is never credited above the strongest Claude model it matches
//   on that kind of work's benchmark. Kinds with no such benchmark are marked unknown;
// - its own rule where the vendor names a default (OpenAI's balanced coding model).
//
// Quality priors. Claude's tables are measured per category. The one score measured the same way
// for every vendor here is the Artificial Analysis Intelligence Index v5.0.2 (independent), per
// effort. A model's index is carried to a category's scale through Claude's own points at the same
// effort: it gets the quality of the strongest Claude model whose index it matches or exceeds, and
// nothing below Claude's measured range. That credit is then capped by the kind of work's own
// benchmark (above). Efforts with no published score are derived from the same model's measured
// efforts with the steepest published drop between those two efforts in any model (conservative);
// efforts above the highest measured one get no extra credit. A model with no score has no prior:
// it is picked only once outcomes show it does the work.
//
// Learning. Outcome counts per provider, model, effort and category (success, escalation, failure),
// split further by coding tool and coarse codebase type (core/codebase.ts), from local receipts and
// the command's `record`, and from pooled community data, update the prior with a Beta-binomial
// model: a uniform Beta(1, 1) on the share of tasks that go badly (escalated or failed). Each
// provider learns from its own results only: a Claude result never counts for another vendor's
// model. Thin cells fall back step by step (this tool and codebase type → this tool → the provider
// across tools → the published prior → not picked until it proves itself), and every pick says
// how sure it is (`confidenceOf`). Evidence overrides the prior only past the same minimum samples
// and rates the Claude side's start learning uses (core/learn.ts): demoted at 8 tasks with a bad
// share of 35% or more, promoted at 15 tasks with 5% or less, and never promoted in the
// safety-floor categories. Local evidence wins once it has the minimum; before that, local and
// pooled counts add up.
//
// Sources and dates are in docs/PROVIDERS.md. Every number below is copied from a vendor's page or
// Artificial Analysis on the date its table gives, or is null where none was found.

import { type Codebase, type OutcomeTool, parseCodebase, sliceKey, toolOf, validSliceKey } from './codebase'
import { BAD_RATE_DOWN, BAD_RATE_UP, DECAY, MIN_TASKS_DOWN, MIN_TASKS_UP, NO_DOWNSHIFT } from './learn'
import { AA_TOKENS, appOutput, appReadFactor, type Category, CATEGORIES, EFFORTS, type Effort, effortOutputFactor, effortReadFactor, HAIKU_PRICE_JUMP_TOKENS, MODEL_IDS, OUTPUT_AT_MEDIUM, PRICES, QUALITY, TIERS, type Tier } from './models'

/** When the facts in the tables below were last checked against their sources. */
export const PROVIDERS_CHECKED = '2026-12-13'

export type ProviderId = 'anthropic' | 'openai' | 'google' | 'xai' | 'mistral' | 'deepseek' | 'qwen'
export const PROVIDER_IDS: readonly ProviderId[] = ['anthropic', 'openai', 'google', 'xai', 'mistral', 'deepseek', 'qwen']

/** One value per effort (low, medium, high, xhigh, max); null where not published. */
export type IndexRow = [number | null, number | null, number | null, number | null, number | null]

/** USD per million tokens. cachedInput null: not published. */
export interface ProviderPrice {
  input: number
  cachedInput: number | null
  output: number
}

/** A price that applies from or until a date, or past a prompt size, instead of the list price. */
export interface PriceRule {
  /** ISO date the rule starts (inclusive). */
  from?: string
  /** Prompts above this many tokens. */
  overPromptTokens?: number
  /** The price that replaces the one before it. */
  price?: ProviderPrice
  /** Or: the whole request at this many times the price (Haiku's long prompts). */
  times?: number
  note: string
}

/**
 * Benchmarks measured the same way for every vendor (Artificial Analysis, independent), and the
 * kinds of work each one stands for. Kinds missing here (read, research, architecture) have no
 * such benchmark: their strength is unknown and only the general index applies.
 */
export const STRENGTH_BENCHMARKS = {
  frontiercode: { name: 'FrontierCode-AA 2.0', categories: ['coding', 'small-edit', 'debugging', 'review', 'security'] },
  terminal: { name: 'Terminal-Bench 4.1', categories: ['terminal'] },
  lcr: { name: 'AA-LCR v1.1', categories: ['long-context'] },
  gdpval: { name: 'GDPval-AA v2.1 (Elo)', categories: ['writing', 'business', 'finance', 'legal'] },
  hle: { name: 'HLE-Diamond', categories: ['reasoning'] },
  automation: { name: 'AutomationBench-AA', categories: ['orchestration', 'apps'] },
} as const satisfies Record<string, { name: string; categories: readonly Category[] }>
export type BenchmarkId = keyof typeof STRENGTH_BENCHMARKS
export const BENCHMARK_IDS = Object.keys(STRENGTH_BENCHMARKS) as BenchmarkId[]

/** A model's scores on those benchmarks, at the one setting Artificial Analysis shows them for. */
export interface Strengths {
  /** The effort the scores were measured at ('persistent' is OpenAI's setting above max). */
  setting: Effort | 'persistent'
  scores: Partial<Record<BenchmarkId, number>>
}

export interface ProviderModel {
  id: string
  name: string
  /** List price, standard tier, short prompts. */
  price: ProviderPrice
  /** Prices that replace the list price by date or prompt size (priceAt). */
  priceRules?: readonly PriceRule[]
  /** Effort values the API accepts, in ModelMancer's names (each vendor's names are the same words). */
  efforts: readonly Effort[]
  /** The vendor's default effort, or null where not published. */
  defaultEffort: Effort | null
  /** The Claude tier with the same role (for --floor and for receipts); not a quality claim. */
  role: Tier
  /** Claude models: quality comes from core/models.ts directly. */
  claudeTier?: Tier
  /** Measured general intelligence per effort, or null where nothing is published. */
  index: IndexRow | null
  /** Output tokens (thousands) used to run the index, per effort: the model's own cost of each effort. */
  tokens: IndexRow | null
  /** Scores on the strength benchmarks, or null where none is published. */
  strengths: Strengths | null
  /** Where the numbers come from, and what is missing. */
  notes: string
}

export interface ProviderTable {
  id: ProviderId
  name: string
  /** The API parameter that sets effort. */
  effortParam: string
  /** Whether reasoning can be switched off (null: not published). ModelMancer never switches it off. */
  canTurnOff: boolean | null
  /** This provider's picking logic in plain words (shown by the command and /mancer verdict). */
  rule: string
  models: readonly ProviderModel[]
  /**
   * The model picked by default in place of a costlier one: a product decision, not a score. A
   * costlier model is taken only for hard tasks (PickInput.hard) or when recorded results demote
   * the default for that kind of work.
   */
  balanced?: string
  /** When this table was last checked against its sources. */
  checked: string
}

const AA = 'Artificial Analysis Intelligence Index v5.0.2'
const ALL: readonly Effort[] = ['low', 'medium', 'high', 'xhigh', 'max']
const s = (setting: Strengths['setting'], frontiercode?: number, terminal?: number, lcr?: number, gdpval?: number, hle?: number, automation?: number): Strengths => {
  const scores: Strengths['scores'] = {}
  for (const [k, v] of Object.entries({ frontiercode, terminal, lcr, gdpval, hle, automation })) if (v !== undefined) scores[k as BenchmarkId] = v
  return { setting, scores }
}

const CLAUDE_STRENGTHS: Record<Tier, Strengths> = {
  fable: s('max', 48.8, 61.6, 83.3, 1833, 80.2, 76.4),
  opus: s('max', 46.9, 59.1, 84.7, 1866, 67.9, 69.5),
  sonnet: s('max', 41.9, 65.2, 82.7, 1838, 53.3, 71.8),
  haiku: s('max', 34.9, 33.3, 82.7, 1629, 29.6, 35.4),
}

const claude = (tier: Tier, name: string, defaultEffort: Effort): ProviderModel => ({
  id: MODEL_IDS.anthropic[tier]!,
  name,
  price: { input: PRICES[tier].input, cachedInput: PRICES[tier].cacheRead, output: PRICES[tier].output },
  ...(tier === 'haiku' ? { priceRules: [{ overPromptTokens: HAIKU_PRICE_JUMP_TOKENS, times: 5, note: 'the whole request at 5x past 100K-token prompts' }] } : {}),
  efforts: ALL,
  defaultEffort,
  role: tier,
  claudeTier: tier,
  index: QUALITY.reasoning[tier] as IndexRow,
  tokens: AA_TOKENS[tier] as IndexRow,
  strengths: CLAUDE_STRENGTHS[tier],
  notes: 'quality per category from core/models.ts (measured for Claude); prices from platform.claude.com pricing',
})

export const PROVIDER_TABLES: Record<ProviderId, ProviderTable> = {
  anthropic: {
    id: 'anthropic',
    name: 'Anthropic',
    effortParam: 'effort',
    canTurnOff: null,
    rule: 'Quality is measured per kind of work and effort for every Claude model (core/models.ts); the plugin climbs its own ladder per kind of work, and here the cheapest Claude model and effort that reaches the same quality is taken.',
    checked: '2026-12-13',
    models: [claude('haiku', 'Claude Haiku 5.5', 'medium'), claude('sonnet', 'Claude Sonnet 5.5', 'high'), claude('opus', 'Claude Opus 5.5', 'medium'), claude('fable', 'Claude Fable 5.2', 'high')],
  },
  openai: {
    id: 'openai',
    name: 'OpenAI',
    effortParam: 'reasoning.effort (Responses) / reasoning_effort (Chat Completions)',
    canTurnOff: true,
    rule: 'GPT-6.2 Sol, OpenAI\'s balanced coding model, runs most work at the effort the task needs; GPT-6.3 Astra is kept for security work and the hardest tasks; Luna or Terra where they reach the quality for less. Scores per effort and per kind of work are measured for all four.',
    balanced: 'gpt-6.2-sol',
    checked: '2026-12-13',
    models: [
      { id: 'gpt-6-luna', name: 'GPT-6 Luna', price: { input: 0.1, cachedInput: 0.01, output: 0.5 }, efforts: ALL, defaultEffort: 'medium', role: 'haiku', index: [10, 18, 21, 23, 28], tokens: [3.3, 19.8, 32.8, 43.9, 75.3], strengths: s('max', 25.2, 12.6, 83.3, 1446, 22.2, 53.2), notes: `${AA}: 10 / 18 / 21 / 23 / 28 at low to max. Also accepts none.` },
      { id: 'gpt-6.1-terra', name: 'GPT-6.1 Terra', price: { input: 1, cachedInput: 0.05, output: 5 }, efforts: ALL, defaultEffort: 'medium', role: 'haiku', index: [29, 38, 43, 45, 51], tokens: [4.42, 10.9, 16.7, 26.2, 59.9], strengths: s('max', 42.1, 56.6, 82.7, 1476, 47.3, 60.2), notes: `${AA}: 29 / 38 / 43 / 45 / 51 at low to max. Also accepts none.` },
      { id: 'gpt-6.2-sol', name: 'GPT-6.2 Sol', price: { input: 2, cachedInput: 0.1, output: 10 }, efforts: ALL, defaultEffort: null, role: 'sonnet', index: [41, 52, 55, 56, 57], tokens: [5.98, 13.7, 20.2, 24.3, 40.4], strengths: s('max', 44.4, 60.1, undefined, 1549, 64.0, 71.3), notes: `${AA}: 41 / 52 / 55 / 56 / 57 at low to max. Default effort not published (rejects none).` },
      { id: 'gpt-6.3-astra', name: 'GPT-6.3 Astra', price: { input: 8, cachedInput: 0.4, output: 40 }, efforts: ALL, defaultEffort: null, role: 'opus', index: [43, 57, 61, 62, 64], tokens: [3.13, 7.94, 14, 20.2, 44.6], strengths: s('persistent', 48.1, 63.6, undefined, undefined, 74.6, 74.8), notes: `${AA}: 43 / 57 / 61 / 62 / 64 at low to max (63 at "persistent", not used). Default effort not published.` },
    ],
  },
  google: {
    id: 'google',
    name: 'Google Gemini',
    effortParam: 'thinking_level',
    canTurnOff: null,
    rule: 'The cheapest Gemini model and thinking level expected to reach the quality, at the price that applies on the day (Gemini 3.8 Flash doubles on 1 Jan 2027). Neon and Hydrogen take one level more (xhigh) than Carbon and Flash.',
    checked: '2026-12-13',
    models: [
      { id: 'gemini-3.8-flash', name: 'Gemini 3.8 Flash', price: { input: 0.75, cachedInput: 0.075, output: 3.75 }, priceRules: [{ from: '2027-01-01', price: { input: 1.5, cachedInput: 0.15, output: 7.5 }, note: 'promotional price ends 31 Dec 2026' }], efforts: ['low', 'medium', 'high'], defaultEffort: 'medium', role: 'haiku', index: [22, 30, 31, null, null], tokens: [null, 82.1, 98.9, null, null], strengths: s('high', 18.7, 18.2, 81.3, 1447, 33.1, 59.9), notes: `${AA}: 22 / 30 / 31 at low to high. Promotional price until 31 Dec 2026.` },
      { id: 'gemini-4-hydrogen', name: 'Gemini 4 Hydrogen', price: { input: 1.5, cachedInput: 0.075, output: 7.5 }, efforts: ['low', 'medium', 'high', 'xhigh'], defaultEffort: 'high', role: 'haiku', index: [27, 41, 51, 54, null], tokens: [14.1, 39.4, 85, 154, null], strengths: s('xhigh', 39.0, 55.1, undefined, undefined, 58.8, 76.1), notes: `${AA}: 27 / 41 / 51 / 54 at low to xhigh.` },
      { id: 'gemini-4-neon', name: 'Gemini 4 Neon', price: { input: 3, cachedInput: 0.15, output: 15 }, efforts: ['low', 'medium', 'high', 'xhigh'], defaultEffort: 'high', role: 'sonnet', index: [44, 55, 60, 62, null], tokens: [21.7, 50, 90.2, 142, null], strengths: s('xhigh', 44.4, 65.2, undefined, undefined, 71.3, 79.3), notes: `${AA}: 44 / 55 / 60 / 62 at low to xhigh.` },
      { id: 'gemini-4-carbon', name: 'Gemini 4 Carbon', price: { input: 4, cachedInput: 0.2, output: 20 }, efforts: ['low', 'medium', 'high'], defaultEffort: 'medium', role: 'opus', index: [54, 58, 60, null, null], tokens: [86.2, 103, 123, null, null], strengths: s('high', 40.6, 66.2, undefined, 1733, 69.1, 77.8), notes: `${AA}: 54 / 58 / 60 at low to high. Google calls it the most capable Gemini 4.` },
    ],
  },
  xai: {
    id: 'xai',
    name: 'xAI',
    effortParam: 'reasoning_effort (reasoning.effort in the Responses API)',
    canTurnOff: false,
    rule: 'One model, Grok 4.7: the lowest effort expected to reach the quality (no score is published for medium). Prompts over 200K tokens cost twice the input price.',
    checked: '2026-12-13',
    models: [{ id: 'grok-4.7', name: 'Grok 4.7', price: { input: 2, cachedInput: 0.5, output: 6 }, priceRules: [{ overPromptTokens: 200_000, price: { input: 4, cachedInput: 1, output: 12 }, note: 'prompts over 200K tokens' }], efforts: ['low', 'medium', 'high', 'xhigh'], defaultEffort: 'high', role: 'opus', index: [31, null, 35, 35, null], tokens: [42.7, null, 89.1, 105, null], strengths: s('xhigh', 28.9, 24.2, 76.7, 1719, 23.2, 65.6), notes: `${AA}: 31 / 35 / 35 at low, high, xhigh. Reasoning cannot be turned off.` }],
  },
  mistral: {
    id: 'mistral',
    name: 'Mistral',
    effortParam: 'reasoning_effort',
    canTurnOff: false,
    rule: 'One model, Mistral Large 4. Its scores are below every Claude model, so it has no prior: it is used as Mistral\'s strongest, with a note, until your results show what it does well.',
    checked: '2026-12-13',
    models: [{ id: 'mistral-large-4', name: 'Mistral Large 4', price: { input: 0.7, cachedInput: 0.07, output: 2.1 }, efforts: ['low', 'medium', 'high'], defaultEffort: 'high', role: 'opus', index: [null, 23, 26, null, null], tokens: [null, 56.3, 82, null, null], strengths: s('high', 15.0, 24.7, undefined, undefined, 17.3, 57.8), notes: `${AA}: 23 at medium, 26 at high. Always reasons (none is rejected).` }],
  },
  deepseek: {
    id: 'deepseek',
    name: 'DeepSeek',
    effortParam: 'reasoning_effort (thinking on by default)',
    canTurnOff: true,
    rule: 'V4.1 Flash first, V4 Pro only where Flash is not expected to do. Both score below every Claude model in general, so neither has a prior: the stronger is used, with a note, until your results say more. Peak-hour prices (off-peak is half).',
    checked: '2026-12-13',
    models: [
      { id: 'deepseek-flash', name: 'DeepSeek V4.1 Flash', price: { input: 0.3, cachedInput: 0.006, output: 1.2 }, efforts: ['low', 'high', 'max'], defaultEffort: 'high', role: 'sonnet', index: [null, null, 29, null, 32], tokens: [null, null, 110, null, 139], strengths: s('max', 28.2, 32.3, 82.7, 1746, 25.3, 66.6), notes: `${AA}: 29 at high, 32 at max. Peak-hour price; off-peak is half.` },
      { id: 'deepseek-v4-pro', name: 'DeepSeek V4 Pro', price: { input: 1.32, cachedInput: 0.044, output: 3.96 }, efforts: ['low', 'high', 'max'], defaultEffort: 'high', role: 'opus', index: [null, null, 21, null, 23], tokens: [null, null, 70.3, null, 98.7], strengths: s('max', 17.1, 14.1, 80.3, 1459, 19.5, 56.7), notes: `${AA}: 21 at high, 23 at max. Peak-hour price; off-peak is half. DeepSeek's own pages disagree on whether V4 Pro is still served after 14 Sep 2026.` },
    ],
  },
  qwen: {
    id: 'qwen',
    name: 'Alibaba Qwen',
    effortParam: 'reasoning_effort (enable_thinking on by default)',
    canTurnOff: true,
    rule: 'One model, Qwen4-Max, measured only at xhigh: lower efforts are derived conservatively. Its cached-input price is not published, so the full input price is used.',
    checked: '2026-12-13',
    models: [{ id: 'qwen4-max', name: 'Qwen4-Max', price: { input: 1.5, cachedInput: null, output: 4.5 }, efforts: ['low', 'high', 'xhigh'], defaultEffort: 'high', role: 'opus', index: [null, null, null, 43, null], tokens: [null, null, null, 105, null], strengths: s('xhigh', 26.5, 47.5, undefined, 1809, 44.9, 72.6), notes: `${AA}: 43 at xhigh (AA's setting). Cached-input price not published (the input price is used). International price.` }],
  },
}

/**
 * Steps in connected apps per effort, for other vendors' models: the same measurement as Claude's
 * (models.ts APPS: all five of five runs right, AutomationBench 1.5.3). A model not listed has no
 * published figure per effort, and keeps the general method below.
 */
const APPS_MEASURED: Record<string, IndexRow> = {
  'gpt-6-luna': [1, 0, 1, 2, 5],
  'gpt-6.1-terra': [11, 17, 15, 18, 24],
  'gpt-6.3-astra': [12, 31, 40, 45, 45],
  'gemini-3.8-flash': [4, 12, 18, null, null],
  'gemini-4-hydrogen': [19, 36, 44, null, null],
  'gemini-4-neon': [43, 45, 55, 71, null],
  'gemini-4-carbon': [35, 37, 45, null, null],
  'deepseek-flash': [null, null, 11, null, 14],
}
const idx = (e: Effort) => EFFORTS.indexOf(e)

/** The model of a provider by id, or null. */
export function providerModel(provider: ProviderId, id: string): ProviderModel | null {
  return PROVIDER_TABLES[provider].models.find((m) => m.id === id) ?? null
}

/** Which provider's table a model id is in, or null. */
export function providerOfModel(id: string): ProviderId | null {
  for (const p of PROVIDER_IDS) if (providerModel(p, id)) return p
  return null
}

// ---------------------------------------------------------------------------------------------
// Prices

/**
 * The rules that apply on a date (ms) for a prompt of this many tokens: the price of the last one that
 * sets a price, else the list price, and how many times it the whole request costs.
 */
function pricing(m: ProviderModel, at: number, promptTokens: number): { price: ProviderPrice; times: number } {
  let price = m.price
  let times = 1
  for (const r of m.priceRules ?? []) {
    if (r.from && at < Date.parse(`${r.from}T00:00:00Z`)) continue
    if (r.overPromptTokens !== undefined && promptTokens <= r.overPromptTokens) continue
    if (r.price) price = r.price
    if (r.times !== undefined) times *= r.times
  }
  return { price, times }
}

/** The price of a model on a date (ms) for a prompt of this many tokens: the rules that apply, else the list price. */
export function priceAt(m: ProviderModel, at: number = Date.now(), promptTokens = 0): ProviderPrice {
  const { price, times } = pricing(m, at, promptTokens)
  return times === 1 ? price : { input: price.input * times, cachedInput: price.cachedInput === null ? null : price.cachedInput * times, output: price.output * times }
}

/** A five-minute cache write costs this many times the input price at Anthropic. */
export const CACHE_WRITE_5M_FACTOR = 1.25
/** A one-hour cache write costs this many times the input price at Anthropic. */
export const CACHE_WRITE_1H_FACTOR = 2

/** Token counts of one request. */
export interface RequestTokens {
  input: number
  output: number
  cacheRead: number
  cacheWrite: number
  /** Of the cache writes, the ones kept for an hour, where the response says so (Anthropic). */
  cacheWrite1h?: number
}

/**
 * USD for one answered request at the model's price for that day and prompt size (the rules priceAt
 * applies: promotions that end, Haiku's whole request at 5x past 100K-token prompts). Every tool
 * prices a request with it: Claude Code (core/planner.ts requestCost) and the others
 * (adapters/engine-work.ts costAt). At Anthropic a cache write costs 1.25x the input price, or 2x
 * for the ones kept an hour; without that split every write is priced as five minutes. Other
 * providers bill cache writes as input.
 */
export function tokensUsd(provider: ProviderId, m: ProviderModel, t: RequestTokens, at: number = Date.now()): number {
  const { price: p, times } = pricing(m, at, t.input + t.cacheRead + t.cacheWrite)
  const hour = provider === 'anthropic' ? Math.max(0, Math.min(t.cacheWrite, t.cacheWrite1h ?? 0)) : 0
  const writes = provider === 'anthropic' ? (t.cacheWrite - hour) * (p.input * CACHE_WRITE_5M_FACTOR) + hour * p.input * CACHE_WRITE_1H_FACTOR : t.cacheWrite * p.input
  return ((t.input * p.input + t.cacheRead * (p.cachedInput ?? p.input) + writes + t.output * p.output) * times) / 1e6
}

// ---------------------------------------------------------------------------------------------
// Quality priors

/** Every published per-effort curve: Claude's (core/models.ts) and the other models' own. */
function curves(): IndexRow[] {
  const out: IndexRow[] = []
  for (const t of PROVIDER_IDS) for (const m of PROVIDER_TABLES[t].models) if (m.index && m.index.filter((x) => x !== null).length >= 2) out.push(m.index)
  return out
}

/**
 * The share of the index kept when going down from effort `from` to effort `to`: the steepest drop
 * between those two efforts in any published curve. Going up earns nothing (1).
 */
export function effortRatio(from: Effort, to: Effort): number {
  const a = idx(from)
  const b = idx(to)
  if (b >= a) return 1
  let r = 1
  for (const c of curves()) {
    const x = c[a]
    const y = c[b]
    if (x != null && y != null && x > 0) r = Math.min(r, y / x)
  }
  return r
}

/** A model's general index at an effort: measured, or derived conservatively, or null. */
export function indexAt(m: ProviderModel, e: Effort): number | null {
  if (!m.index) return null
  const here = m.index[idx(e)]
  if (here != null) return here
  const above = EFFORTS.filter((x) => idx(x) > idx(e) && m.index![idx(x)] != null)
  const below = EFFORTS.filter((x) => idx(x) < idx(e) && m.index![idx(x)] != null)
  const atLeast = below.length ? m.index[idx(below[below.length - 1]!)]! : null
  if (!above.length) return atLeast
  // Never below a lower effort's measured score.
  const derived = Math.min(...above.map((x) => m.index![idx(x)]! * effortRatio(x, e)))
  return atLeast === null ? derived : Math.max(derived, atLeast)
}

/**
 * Carries a general index at an effort to a category's scale through Claude's measured points at the
 * same effort: the quality of the strongest Claude setting whose index this one matches or exceeds.
 * Null when it is below every Claude model at that effort (no credit is given below the measured
 * range).
 */
export function transfer(category: Category, effort: Effort, index: number): number | null {
  const i = idx(effort)
  let best: number | null = null
  for (const t of TIERS) {
    const g = QUALITY.reasoning[t][i]!
    const q = QUALITY[category][t][i]!
    if (g <= index + 1e-9) best = best === null ? q : Math.max(best, q)
  }
  return best
}

const transferAt = (m: ProviderModel, category: Category, e: Effort): number | null => {
  const g = indexAt(m, e)
  return g === null ? null : transfer(category, e, g)
}

/** The benchmark that measures a kind of work the same way for every vendor, or null (unknown). */
export function benchmarkFor(category: Category): BenchmarkId | null {
  for (const b of BENCHMARK_IDS) if ((STRENGTH_BENCHMARKS[b].categories as readonly Category[]).includes(category)) return b
  return null
}

export interface Strength {
  benchmark: string
  score: number
  setting: Strengths['setting']
  source: string
  checked: string
}

/** A model's published strength for a kind of work, or 'unknown' when no comparable score is published. */
export function strengthOf(provider: ProviderId, m: ProviderModel, category: Category): Strength | 'unknown' {
  const b = benchmarkFor(category)
  const score = b ? m.strengths?.scores[b] : undefined
  if (!b || score === undefined) return 'unknown'
  return { benchmark: STRENGTH_BENCHMARKS[b].name, score, setting: m.strengths!.setting, source: `https://artificialanalysis.ai/models/${m.id.replace(/\./g, '-').replace(/^deepseek-flash$/, 'deepseek-v4-1-flash-1017')}`, checked: PROVIDER_TABLES[provider].checked }
}

/**
 * The most a model can be credited with for a kind of work at an effort, from that kind's own
 * benchmark: the quality, at this effort, of the strongest Claude model it matches or beats there
 * (Claude measured at max, so the cap leans conservative). Null: below every Claude model on that
 * benchmark (no credit). Undefined: no comparable score (unknown; no cap).
 */
export function categoryCap(m: ProviderModel, category: Category, e: Effort): number | null | undefined {
  const b = benchmarkFor(category)
  const score = b ? m.strengths?.scores[b] : undefined
  if (!b || score === undefined) return undefined
  let best: number | null = null
  for (const t of TIERS) {
    const ref = CLAUDE_STRENGTHS[t].scores[b]
    if (ref === undefined || ref > score + 1e-9) continue
    const q = QUALITY[category][t][idx(e)]!
    best = best === null ? q : Math.max(best, q)
  }
  return best
}

/**
 * The prior quality of a model at an effort for a category, on the category's scale; null if
 * unknown. For other vendors: the general index carried over, capped by the kind of work's own
 * benchmark, and never above what the same model is credited with at a higher effort up to xhigh
 * (max is left out: it is not better than xhigh in published coding runs), so a lower effort never
 * looks stronger than a higher one.
 */
export function priorQuality(m: ProviderModel, category: Category, e: Effort): number | null {
  if (m.claudeTier) return QUALITY[category][m.claudeTier][idx(e)] ?? null
  const apps = category === 'apps' ? APPS_MEASURED[m.id] : undefined
  const at = (x: Effort): number | null => {
    if (apps) return apps[idx(x)] ?? null
    const q = transferAt(m, category, x)
    if (q === null) return null
    const cap = categoryCap(m, category, x)
    return cap === undefined ? q : cap === null ? null : Math.min(q, cap)
  }
  let q = at(e)
  if (q === null) return null
  for (const x of m.efforts) {
    if (idx(x) <= idx(e) || x === 'max') continue
    const up = at(x)
    if (up !== null) q = Math.min(q, up)
  }
  return q
}

// ---------------------------------------------------------------------------------------------
// Outcomes and learning

export type OutcomeKind = 'success' | 'escalation' | 'failure'
export interface Counts {
  success: number
  escalation: number
  failure: number
}
type CellMap = Record<string, Partial<Record<Category, Counts>>>
export interface ProviderOutcomes {
  version: 1
  /** Key: `${provider}/${model}/${effort}`, across tools and codebases. Counts fade like the start learning's evidence. */
  cells: CellMap
  /**
   * Since 0.3: the same counts per coding tool (`opencode`) and per tool and codebase type
   * (`opencode|typescript/medium/tests`), core/codebase.ts. Older versions ignore it and keep it.
   */
  slices?: Record<string, CellMap>
}

export const emptyOutcomes = (): ProviderOutcomes => ({ version: 1, cells: {} })
export const cellKey = (provider: ProviderId, model: string, effort: Effort) => `${provider}/${model}/${effort}`

/** At most this many slices and this many keys per slice are kept: the store stays small. */
export const MAX_SLICES = 64
const MAX_KEYS = 500

/** Whether a key names a model and effort in the tables (nothing else is stored or shared). */
export function knownKey(key: string): boolean {
  const [p, m, e, ...rest] = key.split('/')
  if (rest.length || !PROVIDER_IDS.includes(p as ProviderId)) return false
  const model = providerModel(p as ProviderId, m ?? '')
  return !!model && model.efforts.includes(e as Effort)
}

/** Where a result came from: the coding tool (any name; unknown ones count as "other") and the codebase bucket. */
export interface OutcomeContext {
  tool?: string | null
  codebase?: Codebase | string | null
}

const bump = (cells: CellMap, key: string, category: Category, kind: OutcomeKind): CellMap => {
  const cur = cells[key]?.[category] ?? { success: 0, escalation: 0, failure: 0 }
  const next: Counts = { success: cur.success * DECAY, escalation: cur.escalation * DECAY, failure: cur.failure * DECAY }
  next[kind] += 1
  return { ...cells, [key]: { ...cells[key], [category]: next } }
}

/**
 * Records one finished task for its provider, model, effort and kind of work, and (when the tool is
 * given) for that tool and that tool with that codebase type. Older counts in the same cell fade
 * (core/learn.ts DECAY). Nothing is recorded for a model or kind of work not in the tables.
 */
export function recordProviderOutcome(o: ProviderOutcomes, provider: ProviderId, model: string, effort: Effort, category: Category, kind: OutcomeKind, ctx: OutcomeContext = {}): ProviderOutcomes {
  const key = cellKey(provider, model, effort)
  if (!knownKey(key) || !CATEGORIES.includes(category)) return o
  const out: ProviderOutcomes = { ...o, cells: bump(o.cells, key, category, kind) }
  const tool: OutcomeTool | null = toolOf(ctx.tool)
  if (!tool) return out
  const codebase = typeof ctx.codebase === 'string' ? parseCodebase(ctx.codebase) : ctx.codebase ?? null
  const slices = { ...(o.slices ?? {}) }
  for (const sk of codebase ? [sliceKey(tool), sliceKey(tool, codebase)] : [sliceKey(tool)]) {
    const cur = slices[sk]
    if (!cur && Object.keys(slices).length >= MAX_SLICES) continue
    if (cur && !cur[key] && Object.keys(cur).length >= MAX_KEYS) continue
    slices[sk] = bump(cur ?? {}, key, category, kind)
  }
  return { ...out, slices }
}

function validCells(x: unknown): x is CellMap {
  if (typeof x !== 'object' || x === null) return false
  const keys = Object.keys(x)
  if (keys.length > MAX_KEYS) return false
  for (const k of keys) {
    const byCat = (x as CellMap)[k]
    if (!knownKey(k) || typeof byCat !== 'object' || byCat === null) return false
    for (const [c, n] of Object.entries(byCat)) {
      if (!CATEGORIES.includes(c as Category) || !n) return false
      for (const v of [n.success, n.escalation, n.failure]) if (typeof v !== 'number' || !Number.isFinite(v) || v < 0 || v > 1e6) return false
    }
  }
  return true
}

/** Whether a value read from disk is well-formed outcomes of bounded size (with or without slices). */
export function validOutcomes(x: unknown): x is ProviderOutcomes {
  const o = x as ProviderOutcomes
  if (!o || o.version !== 1 || !validCells(o.cells)) return false
  if (o.slices === undefined) return true
  if (typeof o.slices !== 'object' || o.slices === null || Object.keys(o.slices).length > MAX_SLICES) return false
  return Object.entries(o.slices).every(([k, v]) => validSliceKey(k) && validCells(v))
}

/** A plugin receipt as outcomes need it: its tier and effort, or the exact model it ran on, and the codebase bucket. */
export type OutcomeReceipt = { category: Category; chosen: string; outcome: 'good' | 'bad' | 'unknown'; escalations: number; provider?: string; short?: boolean; model?: string; codebase?: string; tool?: string; observed?: true }

/**
 * The plugin's receipts as outcome counts: Claude served them, in Claude Code, at the model and
 * effort they record (the exact model where the receipt names it; older receipts by tier). Unknown
 * outcomes (every proxy receipt) and short turns add nothing, and OpenAI-family receipts are not Claude's.
 */
export function outcomesFromReceipts(receipts: readonly OutcomeReceipt[], start: ProviderOutcomes = emptyOutcomes()): ProviderOutcomes {
  let o = start
  for (const r of receipts) {
    const t = receiptTarget(r)
    if (t) o = recordProviderOutcome(o, 'anthropic', t.model, t.effort, r.category, t.kind, { tool: 'claude-code', codebase: r.codebase ?? null })
  }
  return o
}

/**
 * Where a plugin receipt counts: the model and effort it ran at and how it went, or null when it
 * adds nothing (outcome unknown, a short turn, another provider's or tool's receipt). The one rule
 * for outcomes and for the per-cell evidence shared with them (core/community.ts).
 */
export function receiptTarget(r: OutcomeReceipt): { model: string; effort: Effort; kind: OutcomeKind } | null {
  if (typeof r.chosen !== 'string') return null
  const [tier, effort] = r.chosen.split(' ') as [Tier, Effort]
  const id = r.model && providerModel('anthropic', r.model) ? r.model : MODEL_IDS.anthropic[tier]
  // Receipts another tool's adapter wrote (a `tool` field) are already in outcomes.json: never counted twice.
  // A watched task (observe mode) ran on the person's own setting, not on the pick: no evidence for it.
  if (!id || !EFFORTS.includes(effort) || r.outcome === 'unknown' || r.provider === 'openai' || r.short === true || r.observed === true || (r.tool !== undefined && r.tool !== 'claude-code')) return null
  return { model: id, effort, kind: r.outcome === 'bad' ? 'failure' : r.escalations > 0 ? 'escalation' : 'success' }
}

/** The slices a result counts in: its tool, and its tool with its codebase type (core/codebase.ts). Empty for a tool not in the lists. */
export function sliceKeysFor(ctx: OutcomeContext): string[] {
  const tool: OutcomeTool | null = toolOf(ctx.tool)
  if (!tool) return []
  const codebase = typeof ctx.codebase === 'string' ? parseCodebase(ctx.codebase) : ctx.codebase ?? null
  return codebase ? [sliceKey(tool), sliceKey(tool, codebase)] : [sliceKey(tool)]
}

/** Pooled community evidence per key and category, as the community service publishes it. */
export type Pooled = Record<string, Partial<Record<Category, { n: number; bad: number; installs: number; tok?: BandSpread; min?: BandSpread }>>>
/** Typical size of a task in a pooled cell: the 25th, 50th and 75th percentile band (core/community.ts TOKEN_BANDS, MINUTE_BANDS), only where 30+ installs sent bands. */
export type BandSpread = { p25: string; median: string; p75: string; installs: number }
/** Pooled evidence per slice (tool, or tool and codebase type): only cells the service published. */
export type PooledSlices = Record<string, Pooled>

/** Where the deciding evidence came from: this tool in this kind of codebase, this tool, or the provider across tools. */
export type EvidenceLevel = 'tool+codebase' | 'tool' | 'provider'

export interface Posterior {
  /** Tasks counted and how many went badly (escalated or failed). */
  n: number
  bad: number
  /** Posterior mean of the bad share under a uniform Beta(1, 1) prior. */
  badRate: number
  /** A 90% range for the bad share (normal approximation to the Beta posterior). */
  range: [number, number]
  source: 'none' | 'local' | 'pooled' | 'local+pooled'
  /** What the evidence says about the prior: too weak, strong enough, or not enough to say. */
  verdict: 'demoted' | 'promoted' | 'prior'
  /** Which step of the fallback decided (provider when no narrower cell had enough tasks). */
  level: EvidenceLevel
}

/** The Beta-binomial posterior for one model, effort and category, and what it decides. */
export function posterior(category: Category, local: Counts | undefined, pooled: { n: number; bad: number } | undefined, level: EvidenceLevel = 'provider'): Posterior {
  const ln = local ? local.success + local.escalation + local.failure : 0
  const lb = local ? local.escalation + local.failure : 0
  const useLocalOnly = ln >= MIN_TASKS_UP
  const n = useLocalOnly ? ln : ln + (pooled?.n ?? 0)
  const bad = useLocalOnly ? lb : lb + (pooled?.bad ?? 0)
  const source = n === 0 ? 'none' : useLocalOnly || !pooled?.n ? 'local' : ln > 0 ? 'local+pooled' : 'pooled'
  const a = bad + 1
  const b = n - bad + 1
  const badRate = a / (a + b)
  const sd = Math.sqrt((a * b) / ((a + b) ** 2 * (a + b + 1)))
  const range: [number, number] = [Math.max(0, badRate - 1.645 * sd), Math.min(1, badRate + 1.645 * sd)]
  let verdict: Posterior['verdict'] = 'prior'
  if (n >= MIN_TASKS_UP && badRate >= BAD_RATE_UP) verdict = 'demoted'
  else if (n >= MIN_TASKS_DOWN && badRate <= BAD_RATE_DOWN && !NO_DOWNSHIFT.includes(category)) verdict = 'promoted'
  return { n, bad, badRate, range, source, verdict, level }
}

export interface EvidenceInput {
  provider: ProviderId
  model: string
  effort: Effort
  category: Category
  local?: ProviderOutcomes | null
  pooled?: Pooled | null
  pooledSlices?: PooledSlices | null
  tool?: string | null
  codebase?: Codebase | string | null
}

/**
 * The evidence for one model, effort and kind of work, from the narrowest cell with enough tasks
 * to decide (MIN_TASKS_UP): this tool in this kind of codebase, then this tool, then the provider
 * across tools. Only this provider's own results count. When no cell has enough, the provider-wide
 * one is returned and the prior decides.
 */
export function evidenceFor(x: EvidenceInput): Posterior {
  const key = cellKey(x.provider, x.model, x.effort)
  const tool = toolOf(x.tool)
  const levels: { level: EvidenceLevel; local?: CellMap; pooled?: Pooled }[] = []
  if (tool) {
    const cb = typeof x.codebase === 'string' ? parseCodebase(x.codebase) : x.codebase ?? null
    if (cb) levels.push({ level: 'tool+codebase', local: x.local?.slices?.[sliceKey(tool, cb)], pooled: x.pooledSlices?.[sliceKey(tool, cb)] })
    levels.push({ level: 'tool', local: x.local?.slices?.[sliceKey(tool)], pooled: x.pooledSlices?.[sliceKey(tool)] })
  }
  for (const l of levels) {
    const p = posterior(x.category, l.local?.[key]?.[x.category], l.pooled?.[key]?.[x.category], l.level)
    if (p.n >= MIN_TASKS_UP) return p
  }
  return posterior(x.category, x.local?.cells[key]?.[x.category], x.pooled?.[key]?.[x.category], 'provider')
}

export type ConfidenceLabel = 'high' | 'medium' | 'low' | 'none'
const LEVEL_WORDS: Record<EvidenceLevel, string> = { 'tool+codebase': 'in this tool and kind of codebase', tool: 'in this tool', provider: 'across tools' }

/**
 * How sure a pick is, in plain words: high with enough results to promote, medium with enough to
 * demote, low on published scores alone, none without either.
 */
export function confidenceOf(prior: number | null, ev: Posterior): { label: ConfidenceLabel; text: string } {
  const pct = (x: number) => `${Math.round(x * 100)}%`
  const results = `${Math.round(ev.n)} results ${LEVEL_WORDS[ev.level]} (${ev.source}), ${pct(ev.badRate)} expected to go badly (90% range ${pct(ev.range[0])}–${pct(ev.range[1])})`
  if (ev.n >= MIN_TASKS_DOWN) return { label: 'high', text: results }
  if (ev.n >= MIN_TASKS_UP) return { label: 'medium', text: results }
  if (prior !== null) return { label: 'low', text: ev.n > 0 ? `published scores; ${Math.round(ev.n)} results so far, too few to decide` : 'published scores only, no results yet' }
  return { label: 'none', text: ev.n > 0 ? `no published score; ${Math.round(ev.n)} results so far, too few to decide` : 'no published score and no results yet: used only once it proves itself' }
}

// ---------------------------------------------------------------------------------------------
// The pick

/** The request the costs compare: a conversation of this many tokens read from cache, plus the answer. */
export const REFERENCE_CONTEXT = 50_000

const mean = (f: (t: Tier) => number) => TIERS.reduce((sum, t) => sum + f(t), 0) / TIERS.length
/** Answer tokens per request for each thousand index tokens: Claude's measured requests over Claude's index runs, averaged. */
const REQUEST_PER_INDEX_TOKEN = mean((t) => OUTPUT_AT_MEDIUM[t] / AA_TOKENS[t][1]!)

/** A model's index tokens at an effort: measured, or carried from its nearest measured effort with Claude's average growth, or null. */
function tokensAt(m: ProviderModel, e: Effort): number | null {
  if (!m.tokens) return null
  const here = m.tokens[idx(e)]
  if (here != null) return here
  const measured = EFFORTS.filter((x) => m.tokens![idx(x)] != null).sort((a, b) => Math.abs(idx(a) - idx(e)) - Math.abs(idx(b) - idx(e)))
  const near = measured[0]
  if (!near) return null
  return m.tokens[idx(near)]! * (mean((t) => effortOutputFactor(t, e)) / mean((t) => effortOutputFactor(t, near)))
}

/**
 * Output tokens per request. Claude: measured over real Claude Code requests. Other vendors: their
 * own measured token use at that effort (Artificial Analysis), on Claude's requests-per-index-token
 * scale, so a terse model costs less per answer and a verbose one more. Claude's average where a
 * vendor publishes nothing.
 */
export function outputTokens(m: ProviderModel, e: Effort, category?: Category): number {
  if (m.claudeTier && category === 'apps') return appOutput(m.claudeTier, e)
  if (m.claudeTier) return OUTPUT_AT_MEDIUM[m.claudeTier] * effortOutputFactor(m.claudeTier, e)
  const own = tokensAt(m, e)
  if (own !== null) return own * REQUEST_PER_INDEX_TOKEN
  return mean((t) => OUTPUT_AT_MEDIUM[t]) * mean((t) => effortOutputFactor(t, e))
}

/**
 * USD for one reference request at the price on that date (cached input where published, else full
 * input), with the share of a task's extra reading at that effort (models.ts effortReadFactor, measured
 * on Claude; other vendors are taken to grow alike), as the planner prices Claude's.
 */
export function requestUsd(m: ProviderModel, e: Effort, at: number = Date.now(), category?: Category): number {
  const p = priceAt(m, at, REFERENCE_CONTEXT)
  return (REFERENCE_CONTEXT * (m.claudeTier && category === 'apps' ? appReadFactor(m.claudeTier, e) : effortReadFactor(e)) * (p.cachedInput ?? p.input) + outputTokens(m, e, category) * p.output) / 1e6
}

export interface Candidate {
  model: ProviderModel
  effort: Effort
  /** Prior quality on the category's scale, or null when nothing is published. */
  prior: number | null
  evidence: Posterior
  /** Whether it is expected to reach the needed quality, prior and evidence together. */
  reaches: boolean
  usd: number
  confidence: { label: ConfidenceLabel; text: string }
}

export interface PickInput {
  provider: ProviderId
  category: Category
  /** The quality the task needs, on the category's scale (the engine's pick). */
  need: number
  /** Lowest role allowed (--floor). */
  floor?: Tier
  /** Lowest effort allowed (the person's own, when above medium). */
  minEffort?: Effort | null
  /** The person asked for max: only then is max picked. */
  allowMax?: boolean
  /**
   * The tool runs every model at this effort where the model has it (Gemini CLI's fixed thinking
   * level): such a model is weighed at that effort only, so a stronger model is taken where that
   * level cannot reach the need. A model without it keeps its own efforts.
   */
  fixedEffort?: Effort | null
  /** Only these model ids (what a coding tool offers). */
  only?: readonly string[] | null
  /** The hardest work (Opus at xhigh or max, or security): the balanced default does not apply. */
  hard?: boolean
  /** The effort the balanced default runs at (the engine's own effort for the task). */
  balancedEffort?: Effort
  local?: ProviderOutcomes | null
  pooled?: Pooled | null
  /** Pooled evidence per tool and codebase type, where the service published it. */
  pooledSlices?: PooledSlices | null
  /** The coding tool the work runs in, and the codebase bucket, for the narrower evidence. */
  tool?: string | null
  codebase?: Codebase | string | null
  /** The date prices are taken at (ms); now by default. */
  at?: number
}

export interface Pick {
  model: ProviderModel
  effort: Effort
  /** The chosen candidate reaches the need; false means the provider's strongest was taken. */
  reaches: boolean
  candidates: Candidate[]
  reasons: string[]
  /** How sure the pick is. */
  confidence: { label: ConfidenceLabel; text: string }
}

/** Every model and effort the provider allows for this task, with prior, evidence, cost and confidence. */
export function candidates(p: PickInput): Candidate[] {
  const out: Candidate[] = []
  const floor = p.floor ? TIERS.indexOf(p.floor) : 0
  const models = PROVIDER_TABLES[p.provider].models
  // The floor must be met by some model: otherwise the highest role there is.
  const top = Math.max(...models.filter((m) => !p.only || p.only.includes(m.id)).map((m) => TIERS.indexOf(m.role)), 0)
  const at = p.at ?? Date.now()
  for (const m of models) {
    if (p.only && !p.only.includes(m.id)) continue
    if (TIERS.indexOf(m.role) < Math.min(floor, top)) continue
    const fixed = p.fixedEffort && m.efforts.includes(p.fixedEffort) ? p.fixedEffort : null
    for (const e of m.efforts) {
      if (fixed) {
        if (e !== fixed) continue
      } else {
        if (e === 'max' && !p.allowMax) continue
        if (p.minEffort && idx(e) < idx(p.minEffort)) continue
      }
      const prior = priorQuality(m, p.category, e)
      const evidence = evidenceFor({ provider: p.provider, model: m.id, effort: e, category: p.category, local: p.local, pooled: p.pooled, pooledSlices: p.pooledSlices, tool: p.tool, codebase: p.codebase })
      const reaches = evidence.verdict === 'promoted' || (evidence.verdict !== 'demoted' && prior !== null && prior >= p.need - 1e-9)
      out.push({ model: m, effort: e, prior, evidence, reaches, usd: requestUsd(m, e, at, p.category), confidence: confidenceOf(prior, evidence) })
    }
  }
  // Where more effort on the same model failed, less of it is not expected to do, unless it was seen to.
  return out.map((c) => (c.reaches && failedHigher(out, c) ? { ...c, reaches: false } : c))
}

/** The same model went badly at this effort or a higher one, and not well at this one. */
const failedHigher = (all: readonly Candidate[], c: Candidate): boolean =>
  c.evidence.verdict !== 'promoted' && all.some((x) => x.model.id === c.model.id && x.evidence.verdict === 'demoted' && idx(x.effort) >= idx(c.effort))

/**
 * The provider's pick: the cheapest model and effort expected to reach the needed quality; when none
 * is, the strongest (by prior, evidence permitting). Null when the provider offers nothing allowed.
 */
export function pickFor(p: PickInput): Pick | null {
  const all = candidates(p)
  if (!all.length) return null
  const reasons: string[] = []
  const meeting = all.filter((c) => c.reaches).sort((a, b) => a.usd - b.usd || (b.prior ?? 0) - (a.prior ?? 0))
  let chosen = meeting[0]
  if (!chosen) {
    const ok = all.filter((c) => !failedHigher(all, c) && c.prior !== null)
    const pool = ok.length ? ok : all
    // Where everything has failed, a model's highest effort stays: going back down is no remedy.
    const higher = (a: Candidate, b: Candidate) => (!ok.length && a.model.id === b.model.id ? idx(b.effort) - idx(a.effort) : 0)
    chosen = [...pool].sort((a, b) => (b.prior ?? -1) - (a.prior ?? -1) || higher(a, b) || (indexAt(b.model, b.effort) ?? -1) - (indexAt(a.model, a.effort) ?? -1) || a.usd - b.usd)[0]!
    reasons.push(`no ${PROVIDER_TABLES[p.provider].name} model is expected to reach the quality this needs; using its strongest`)
  }
  // The provider's balanced default replaces a costlier pick, except for hard tasks or where it failed.
  const balancedId = PROVIDER_TABLES[p.provider].balanced
  if (balancedId && !p.hard && chosen.model.id !== balancedId) {
    const own = all.filter((c) => c.model.id === balancedId && !failedHigher(all, c))
    const want = p.balancedEffort ?? chosen.effort
    const at = own.find((c) => c.effort === want) ?? [...own].sort((a, b) => idx(b.effort) - idx(a.effort)).find((c) => idx(c.effort) <= idx(want))
    if (at && at.usd < chosen.usd) {
      reasons.push(`${at.model.name} is the default for ${PROVIDER_TABLES[p.provider].name}: a balanced coding model; ${chosen.model.name} is kept for the hardest tasks`)
      chosen = at
    }
  }
  const ev = chosen.evidence
  if (ev.verdict === 'promoted') reasons.push(`${Math.round(ev.n)} ${p.category} tasks went well on it (${LEVEL_WORDS[ev.level]})`)
  const skipped = all.filter((c) => c.evidence.verdict === 'demoted' && c.prior !== null && c.prior >= p.need - 1e-9)
  if (skipped.length) reasons.push(`skipped ${skipped[0]!.model.name} ${skipped[0]!.effort}: ${Math.round(skipped[0]!.evidence.bad)} of ${Math.round(skipped[0]!.evidence.n)} tasks went badly`)
  if (chosen.prior === null && ev.verdict !== 'promoted') {
    const cap = categoryCap(chosen.model, p.category, chosen.effort)
    reasons.push(!chosen.model.index ? 'no published score for this model' : cap === null && transferAt(chosen.model, p.category, chosen.effort) !== null ? `its ${STRENGTH_BENCHMARKS[benchmarkFor(p.category)!].name} score is below every Claude model` : 'its published score is below every Claude model at that effort')
  }
  return { model: chosen.model, effort: chosen.effort, reaches: chosen.reaches || (!!meeting.length && meeting.includes(chosen)), candidates: all, reasons, confidence: chosen.confidence }
}

/** USD of the same work on a provider's model relative to a Claude tier, at the reference request. */
export function costRatio(m: ProviderModel, e: Effort, tier: Tier, claudeEffort: Effort, at: number = Date.now()): number {
  const base = requestUsd(claudeModel(tier), claudeEffort, at)
  return base > 0 ? requestUsd(m, e, at) / base : 1
}

const claudeModel = (tier: Tier) => PROVIDER_TABLES.anthropic.models.find((m) => m.claudeTier === tier)!
