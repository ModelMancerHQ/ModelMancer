// The generic adapter: ModelMancer's engine for any coding tool, as a command. It reads a task the
// way the Claude Code plugin does and says which model and effort to run it on, with the reasons
// and an estimate. Pure: the Node entry (cli/main.ts) does the I/O and passes everything in.
//
// For Claude the engine's pick is the answer. For another provider, the engine's pick says what
// quality the task needs, and core/providers.ts picks that provider's cheapest model and effort
// expected to reach it, from the provider's own table and any outcomes recorded so far.
//
// It recommends; it does not switch anything. A tool (or a wrapper script) applies the answer,
// for example `claude $(modelmancer route --format args "…")`; cli/tools.ts has the flags for
// each tool.

import { weekStart } from '../core/report'
import { RELEASE } from '../core/release'
import { COMMUNITY_DEFAULTS } from '../core/community-defaults'
import { emptyCalibration, type FableAccess, type Limits } from '../core/planner'
import { emptyLearned, type Learned, vocabBump } from '../core/learn'
import type { RangeCals } from '../core/estimate'
import { type Category, CATEGORIES, EFFORTS, type Effort, MODEL_IDS, type Provider, quality, type Tier, TIERS } from '../core/models'
import { costRatio, emptyOutcomes, pickFor, PROVIDER_IDS, PROVIDER_TABLES, PROVIDERS_CHECKED, type ProviderId, type ProviderOutcomes, providerModel, recordProviderOutcome, type OutcomeKind } from '../core/providers'
import { parseTeamRules } from '../core/paths'
import type { TeamPolicy } from '../core/policy'
import { type Plan, parsePlan, PLANS } from '../core/plan'
import type { Advice } from '../core/advice'
import type { CommunityDefaults } from '../core/community'
import { type RoutePick, validPick } from '../core/picks'
import { areaTerms } from '../core/scope'
import { applied, applyRead, atUsualStart, emptyFitHistory, type Env, fitCheck, initialState, levelOf, onPrompt, planTask, ranStretched, type State, type Task, usualStart, withImporters } from '../core/session'
import { merge as mergeOpinion, type Opinion, opinionModel, promptFor as opinionPrompt, SECOND_OPINION_DEFAULTS, shouldAsk, SYSTEM as OPINION_SYSTEM } from '../core/second'
import { ownWords, parseOverrides, readTask } from '../core/classify'
import { type Tool, TOOL_IDS, type ToolId, toolModelId, TOOLS } from './tools'
import { cap, localTime, notOneOf, pickLabel, plural, range, usd, AT_API_PRICES, splitFlags, kindName } from '../core/words'

export const CLI_VERSION = RELEASE

export type Format = 'text' | 'json' | 'args' | 'env' | 'config'
/** Whose models: Claude (on any of its providers), or another provider's. */
export type Vendor = 'claude' | Exclude<ProviderId, 'anthropic'>

export interface Options {
  /** The lowest model allowed: ModelMancer may go higher, never lower. */
  floor: Tier
  /** Your usual effort; above medium it is respected as a minimum. */
  effort: Effort | null
  /** Another vendor's tool that runs every model at one effort (core/providers.ts PickInput.fixedEffort). */
  fixedEffort?: Effort | null
  /**
   * Stretch mode (core/session.ts stretchWanted): on starts routine work one step cheaper, off never;
   * auto (default) only near a subscription limit that would run out first, which needs limit readings.
   */
  stretch?: 'auto' | 'on' | 'off'
  /** Ask the provider's small model what kind of work the task is (core/second.ts), with the key in the environment. Off by default. */
  secondOpinion?: boolean
  fable: FableAccess
  provider: Provider
  vendor: Vendor
  /** The coding tool to start; null: Claude Code for Claude, Codex for OpenAI. */
  tool: ToolId | null
  format: Format
  /** Read the repository (tracked files, imports, .modelmancer.json) for the size of the work. */
  repo: boolean
  cwd: string
}

export const DEFAULT_OPTIONS: Options = { floor: 'haiku', effort: null, fable: 'credits', provider: 'anthropic', vendor: 'claude', tool: null, format: 'text', repo: true, cwd: '.' }

export interface RepoFacts {
  name: string
  files: readonly string[] | null
  /** The repository's .modelmancer.json, as text. */
  teamRules: string | null
}

export interface RouteResult {
  category: string
  size: 'small' | 'medium' | 'large'
  /** Why it looks that size: words, files in the area it names, importers. */
  sizeReasons: string[]
  vendor: Vendor
  tool: ToolId
  /** The engine's pick as a Claude tier: for another vendor, the quality the task needs. */
  tier: Tier
  effort: Effort
  /** The model id for the provider or vendor (the tool's name for it), or null when it has none. */
  model: string | null
  /** The model's display name for another vendor. */
  modelName: string | null
  reasons: string[]
  /** Plan first at a higher effort, then build. */
  planFirst: boolean
  /** With planFirst: the effort it builds at once the plan is approved. */
  buildEffort?: Effort
  estimate: { usd: [number, number] | null; requests: [number, number] | null; basis: string }
  /** Another vendor: whether its pick is expected to reach the quality needed, and on what evidence. */
  calibration: { need: number; target: string; reaches: boolean; evidence: string } | null
  /** The command line that starts the tool with the pick (without the task). */
  start: string | null
  warnings: string[]
  /** Set when the task reads as risky (its words or the files it names): the adapters keep the team's model from going below the own pick there. */
  risky?: true
  /** With RouteMore.keep: the engine's task without its text, for replan(). */
  kept?: KeptTask
  /**
   * With RouteMore.keep: what the Claude Code plugin attaches beside the prompt for the model
   * (core/session.ts onPrompt): its risk reminders, and its split suggestion (which quotes the
   * task's words: for the model, never stored).
   */
  context?: { reminders: string[]; split: string | null }
  /** With RouteMore.keep: the plugin's notes on starting this task (core/session.ts planTask), as it words them. */
  startNotes?: string[]
  /** The plugin's risk reminders for the task (a migration, security-sensitive code, money logic, infrastructure, the repository's checklist). */
  reminders?: string[]
  /**
   * What a finished task teaches about this start, as in the Claude Code plugin (core/learn.ts
   * recordOutcome): the level it ran at, the shift it would normally start at (seeds a new entry),
   * and whether it was risky (risky work never teaches a cheaper start). Absent when no task.
   */
  learn?: { level: number; seed: number; risky: boolean }
}

/** What the planner knows of a running conversation in Claude Code, for the tools that see their requests (core/session.ts State). */
export type Chat = Partial<Pick<State, 'contextTokens' | 'currentTier' | 'lastMainRequestAt' | 'cacheTtlMs'>>

/** What else route() takes: the adapters' learned starts and whether to plan the raised picks too. */
export interface RouteMore {
  /** Start shifts learned on this machine (core/learn.ts), as the Claude Code plugin keeps them. */
  learned?: Learned | null
  /** Also return the engine's task without its text (RouteResult.kept), so replan() can carry it on. */
  keep?: boolean
  /** How this tool's estimate ranges are calibrated (core/estimate.ts learnRange), as the plugin keeps them. */
  ranges?: RangeCals | null
  /**
   * Team rules an add-on handed over (adapters/addon.ts), given to the planner as Claude Code gives
   * them (core/session.ts Env.policy): effort floors and the team's model per kind of work. Only the
   * command passes them; the adapters apply theirs in the provider's terms (adapters/engine.ts).
   */
  policy?: TeamPolicy | null
  /** A learner's advice an add-on handed over (core/advice.ts), as Claude Code passes it (Env.advice). */
  advice?: Advice | null
  /** Trials of a cheaper start (core/session.ts trialWanted), and their random source: without one there are none, so a command answers the same each time. */
  trials?: 'on' | 'off'
  rand?: () => number
  /** The conversation as it stands (Claude picks): its size, and the model its cache is warm for, so a switch is priced. */
  chat?: Chat | null
  /** Fresher community defaults an add-on handed over; otherwise the ones this release shipped. */
  community?: CommunityDefaults | null
  /** The second opinion on this task (routeOpinionAsk, asked by the command), as the plugin applies it. */
  opinion?: Opinion | null
}

/**
 * Whether `modelmancer route` asks a second opinion on this task, as Claude Code decides it (core/second.ts
 * shouldAsk: enough words of the person's own), and what it asks: the provider's small model,
 * the fixed instruction and the person's own words. Null: not asked (off, an override, sure enough).
 */
export function routeOpinionAsk(task: string, o: Options): { provider: ProviderId; ask: { model: string; system: string; prompt: string } } | null {
  if (!o.secondOpinion) return null
  const { overrides, rest } = parseOverrides(task)
  const words = rest.trim()
  if (!words || overrides.some((x) => x.kind === 'off' || x.kind === 'tier')) return null
  if (!shouldAsk(readTask(words), ownWords(words), 0, { ...SECOND_OPINION_DEFAULTS, enabled: true })) return null
  const provider = providerOf(o.vendor)
  const model = opinionModel(provider)
  return model ? { provider, ask: { model, system: OPINION_SYSTEM, prompt: opinionPrompt(ownWords(words)) } } : null
}

/**
 * The engine's task as the adapters keep it between requests: core/session.ts Task with its text
 * removed (its vocabulary reading kept as `vocab`), and the folders the task touched. Labels, counts,
 * repository-relative paths and hashes; never the person's words.
 */
export interface KeptTask {
  task: Task
  dirs: string[]
}

/** The options every vendor's --floor takes: Claude roles, then other vendors' models by role. */
export const FLOOR_HELP = 'haiku|sonnet|opus|fable, or another vendor\'s model by role: luna, terra, sol, astra, hydrogen, neon, carbon (or any model id in the tables)'

export const USAGE = `modelmancer ${CLI_VERSION}: picks the model and effort for a coding task, for Claude or another provider, and the flags to start a coding tool with it.

Usage:
  modelmancer route [options] "<task>"       the pick for a task (the task as an argument)
  modelmancer route [options] -              the task from standard input
  modelmancer mode [on|observe|off]          whether OpenCode and Gemini CLI apply their picks (on), only show them
                                             (observe, the start) or stay out (off), from their next session;
                                             short: modelmancer on, modelmancer observe, modelmancer off
  modelmancer record --provider <p> --model <id> --effort <level> --category <kind> [--tool <tool>] success|escalation|failure
                                             how a task went: later picks for that provider learn from it
  modelmancer week [last] [--tool <tool>]    this week and last (last: all of last week) in OpenCode, Gemini CLI and the proxy, from their receipts,
                                             and the picks modelmancer route gave (--tool route: those alone)
  modelmancer receipt [<n>] [--tool <tool>]  the last finished tasks (3 unless <n> says, 20 at most);
                                             --tool route: the last picks modelmancer route gave
  modelmancer verdict [<model id> [vs <id>]] a model new since the last check (or the one named), judged from your own recorded results;
                                             with an add-on (MODELMANCER_ADDON) such as ModelMancer Pro, its verdict follows
                                             (vs names the model to compare with, for the add-on)
  modelmancer plan [<plan> | unset]          your Claude plan (pro, max5, max20, team-standard, team-premium, enterprise, api)
  modelmancer forecast                       how much of the weekly limit these tools' Claude tasks used, once limit
                                             estimates for your plan are available
  modelmancer fit [--tool <tool>]            how the cost estimates compared with what tasks used
  modelmancer learned                        what ModelMancer learned in these tools
  modelmancer export                         that learning as JSON
  modelmancer forget                         forget it (learned starts, lessons, recent work, observe notes, route
                                             counts); receipts and recorded outcomes stay
  modelmancer share [on|off|preview]         community sharing from OpenCode, Gemini CLI, the proxy and route: off until
                                             you say on; shows the consent text and exactly what would be sent
  modelmancer version                        the version and the daily version check's state
  modelmancer help [<command>]               this help, or one command's (also: modelmancer <command> --help)

  -h, --help                                 help (after a command: that command's help)
  -v, --version                              the version number alone

Options for route:
  --floor <model>                   lowest model allowed (default haiku): haiku, sonnet, opus or fable;
                                    another vendor's model by role: luna, terra, sol, astra, hydrogen,
                                    neon, carbon; or any model id in the tables
  --effort low|medium|high|xhigh|max
                                    your usual effort; above medium it is kept as a minimum
  --fable included|credits|off      how Fable is paid for (default credits: suggested, not chosen)
  --provider anthropic|bedrock|vertex|foundry|mantle|aws-platform|gateway
                                    Claude, by who serves it
             openai|google|xai|mistral|deepseek|qwen
                                    another provider's models;
                                    default: from CLAUDE_CODE_USE_BEDROCK and similar, or the tool's
  --tool claude|codex|agy|copilot|aider|cline|kiro|opencode
                                    the coding tool to start (default claude; codex for openai)
  --format text|json|args|env|config
                                    args: the tool's flags, e.g. claude $(modelmancer route --format args "…");
                                    env: its environment variables; config: its settings file
  --stretch auto|on|off             stretch mode: on starts routine work one step cheaper; auto (default)
                                    only near a weekly limit that would run out first. Also MODELMANCER_STRETCH
  --second-opinion                  reading with a small model: ask the provider's small model what
                                    kind of work the task is (your key:
                                    ANTHROPIC_API_KEY, OPENAI_API_KEY, GEMINI_API_KEY,
                                    XAI_API_KEY, MISTRAL_API_KEY, DEEPSEEK_API_KEY or DASHSCOPE_API_KEY);
                                    also MODELMANCER_SECOND_OPINION=on. Off by default
  --no-repo                         do not read the repository (git) for the size of the work
  -C <dir>                          the repository (default: the current directory)
  --                                everything after it is the task, even words that start with "-"

The text and json formats also carry the risk reminders Claude Code gives for the task (a migration,
security-sensitive code, money logic, infrastructure). Team rules from an add-on (MODELMANCER_ADDON)
apply as in Claude Code.

route recommends and never changes a tool's settings. Nothing is sent anywhere, except the task's words to your
provider's small model when you turn on reading with it (--second-opinion). Outcomes you record stay in
~/.modelmancer/outcomes.json (or $MODELMANCER_HOME).`

/** The commands, in the order help lists them. */
export const COMMANDS = ['route', 'mode', 'record', 'week', 'receipt', 'verdict', 'plan', 'forecast', 'fit', 'learned', 'export', 'forget', 'share', 'version', 'help'] as const

const MODE_SAID = {
  on: 'ModelMancer is on in OpenCode and Gemini CLI from their next session: it picks the model and effort for each task.',
  observe: 'ModelMancer is watching in OpenCode and Gemini CLI from their next session: it shows what it would pick and changes nothing. modelmancer on lets it pick.',
  off: 'ModelMancer is off in OpenCode and Gemini CLI from their next session: their own model and effort run. modelmancer on or modelmancer observe brings it back.',
} as const

/** What `modelmancer mode` says: the mode chosen now (`changed`) or kept, and what still wins over it. */
export function modeText(mode: 'on' | 'observe' | 'off' | null, changed: boolean, envMode?: string): string {
  const head = changed && mode ? MODE_SAID[mode] : mode ? `The mode for OpenCode and Gemini CLI: ${mode}. modelmancer on, observe or off changes it.` : 'No mode chosen yet: OpenCode and Gemini CLI watch (observe) and change nothing. modelmancer on lets them pick.'
  const env = envMode === 'on' || envMode === 'observe' || envMode === 'off' ? ` MODELMANCER_MODE=${envMode} is set here, so tools started from this shell use ${envMode}.` : ''
  return `${head}${env} A MODELMANCER_MODE variable or OpenCode's "mode" option still wins where set. Claude Code has its own: /mancer on. The proxy reads it when it starts, unless started with --on or --observe.`
}

/** One command's help: its lines from USAGE (and route's options). */
export function commandHelp(command: string): string {
  if (command === 'route') return USAGE.slice(USAGE.indexOf('Usage:')).split('\n  modelmancer mode')[0]! + '\n\n' + USAGE.slice(USAGE.indexOf('Options for route:'))
  const lines = USAGE.split('\n')
  const i = lines.findIndex((l) => l.startsWith(`  modelmancer ${command}`))
  if (i < 0) return USAGE
  const out = [lines[i]!]
  for (let j = i + 1; j < lines.length && /^ {20,}/.test(lines[j]!); j++) out.push(lines[j]!)
  if (command === 'record') out.push('', `  --provider ${[...PROVIDER_IDS, ...CLAUDE_CLOUDS].join('|')}`, `  --category ${CATEGORIES.join('|')}`, `  --tool ${RECORD_TOOLS.join('|')}`, '  --model: a model id in that provider\'s table; --effort: one that model takes')
  return `Usage:\n${out.join('\n')}`
}

const ONE_OF = <T extends string>(v: string | undefined, allowed: readonly T[]): T | null => (v && (allowed as readonly string[]).includes(v) ? (v as T) : null)
const PROVIDERS: readonly Provider[] = ['anthropic', 'bedrock', 'vertex', 'foundry', 'mantle', 'aws-platform', 'gateway']
/** Who serves Claude besides Anthropic: route takes them, and record files them under Claude's models. */
const CLAUDE_CLOUDS: readonly string[] = PROVIDERS.filter((p) => p !== 'anthropic')
const VENDORS: readonly Vendor[] = ['openai', 'google', 'xai', 'mistral', 'deepseek', 'qwen']
const FABLES: readonly FableAccess[] = ['included', 'credits', 'off']
const FORMATS: readonly Format[] = ['text', 'json', 'args', 'env', 'config']
const OUTCOMES: readonly OutcomeKind[] = ['success', 'escalation', 'failure']
/** route's options, for "did you mean" on a mistyped one. */
const ROUTE_FLAGS = ['--floor', '--effort', '--fable', '--provider', '--tool', '--format', '--stretch', '--second-opinion', '--no-repo', '-C', '--help', '--']

/** Options that take a value: also written --option=value. */
const VALUE_FLAGS = ['--floor', '--effort', '--fable', '--provider', '--tool', '--format', '--stretch', '--model', '--category']

/** Floor names users of other vendors know, mapped to the Claude tier with the same role. */
export const FLOOR_NAMES: Record<string, Tier> = { luna: 'haiku', terra: 'haiku', sol: 'sonnet', astra: 'opus', hydrogen: 'haiku', neon: 'sonnet', carbon: 'opus' }

/** A floor by tier, short name or any model id in the provider tables. */
export function floorOf(raw: string | undefined): Tier | null {
  if (!raw) return null
  const t = ONE_OF(raw, TIERS) ?? (Object.hasOwn(FLOOR_NAMES, raw) ? FLOOR_NAMES[raw]! : null)
  if (t) return t
  for (const p of PROVIDER_IDS) for (const m of PROVIDER_TABLES[p].models) if (m.id === raw) return m.role
  return null
}

/** Everything --floor takes, for "did you mean". */
const FLOOR_WORDS = (): string[] => [...TIERS, ...Object.keys(FLOOR_NAMES), ...PROVIDER_IDS.flatMap((p) => PROVIDER_TABLES[p].models.map((m) => m.id))]

export interface RecordArgs {
  provider: ProviderId
  model: string
  effort: Effort
  category: Category
  outcome: OutcomeKind
  /** The coding tool the task ran in (kept in the per-tool log, ~/.modelmancer/outcomes.jsonl). */
  tool?: string
}

/** Tools an outcome can be recorded for: the command's tools, the Gemini CLI extension, the proxy. */
export const RECORD_TOOLS: readonly string[] = [...TOOL_IDS, 'gemini-cli', 'proxy']

export type Parsed =
  | { command: 'route'; options: Options; task: string | '-' }
  | { command: 'record'; record: RecordArgs }
  | { command: 'share'; what: 'status' | 'on' | 'off' | 'preview' }
  | { command: 'mode'; mode: 'on' | 'observe' | 'off' | null }
  | { command: 'verdict'; model: string | null; vs: string | null }
  | { command: 'plan'; plan: Plan | null | 'show' }
  | { command: 'forecast' }
  | { command: 'learned' }
  | { command: 'export' }
  | { command: 'forget' }
  | { command: 'fit'; tool: 'opencode' | 'gemini-cli' | 'proxy' | null }
  | { command: 'week'; tool: 'opencode' | 'gemini-cli' | 'proxy' | 'route' | null; last?: true }
  | { command: 'receipt'; tool: 'opencode' | 'gemini-cli' | 'proxy' | 'route' | null; count: number; capped?: true }
  | { command: 'help'; topic?: string }
  | { command: 'version'; full?: true }
  | { command: 'error'; message: string; topic?: string }

/** The provider whose table a vendor picks from. */
const providerOf = (v: Vendor): ProviderId => (v === 'claude' ? 'anthropic' : v)

/** A value that is not one of the choices: named, with the closest one (core/words.ts notOneOf). */
const notIn = (flag: string, v: string | undefined, options: readonly string[], topic: string): Parsed =>
  v === undefined || v.startsWith('-')
    ? { command: 'error', message: `${flag} needs a value: one of ${options.join(', ')}`, topic }
    : { command: 'error', message: notOneOf(v.slice(0, 40), `a value ${flag} takes`, options, `It takes ${options.join(', ')}.`), topic }

function parseRecord(rest: readonly string[]): Parsed {
  const r: Partial<RecordArgs> = {}
  const bad = (flag: string, v: string | undefined, options: readonly string[]) => notIn(flag, v, options, 'record')
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i]!
    const v = rest[i + 1]
    if (a === '--provider') {
      // Claude's clouds (bedrock, vertex, …) run Claude's models: recorded as Anthropic's, as route takes them.
      const p = ONE_OF(v, PROVIDER_IDS) ?? (v && CLAUDE_CLOUDS.includes(v) ? ('anthropic' as const) : null)
      if (!p) return bad(a, v, [...PROVIDER_IDS, ...CLAUDE_CLOUDS])
      ;(r.provider = p), i++
    } else if (a === '--model') {
      if (!v || v.startsWith('-')) return { command: 'error', message: '--model needs a model id', topic: 'record' }
      ;(r.model = v), i++
    } else if (a === '--effort') {
      if (!ONE_OF(v, EFFORTS)) return bad(a, v, EFFORTS)
      ;(r.effort = v as Effort), i++
    } else if (a === '--category') {
      if (!ONE_OF(v, CATEGORIES)) return bad(a, v, CATEGORIES)
      ;(r.category = v as Category), i++
    } else if (a === '--tool') {
      if (!ONE_OF(v, RECORD_TOOLS)) return bad(a, v, RECORD_TOOLS)
      ;(r.tool = v), i++
    } else if (ONE_OF(a, OUTCOMES)) r.outcome = a as OutcomeKind
    else if (a.startsWith('-')) return { command: 'error', message: notOneOf(a.slice(0, 40), 'an option of record', ['--provider', '--model', '--effort', '--category', '--tool'], 'modelmancer record --help lists them.'), topic: 'record' }
    else return { command: 'error', message: notOneOf(a.slice(0, 40), 'an outcome', OUTCOMES, 'The outcome is success, escalation or failure.'), topic: 'record' }
  }
  if (!r.provider) return { command: 'error', message: `record needs --provider: one of ${[...PROVIDER_IDS, ...CLAUDE_CLOUDS].join(', ')}`, topic: 'record' }
  const ids = PROVIDER_TABLES[r.provider].models.map((x) => x.id)
  const m = providerModel(r.provider, r.model ?? '')
  if (!m) return { command: 'error', message: r.model ? notOneOf(r.model.slice(0, 60), `a ${PROVIDER_TABLES[r.provider].name} model in ModelMancer's tables`, ids, `They are ${ids.join(', ')}.`) : `record needs --model: one of ${ids.join(', ')}`, topic: 'record' }
  if (!r.effort || !m.efforts.includes(r.effort)) return { command: 'error', message: r.effort ? `${m.name} takes no ${r.effort} effort: one of ${m.efforts.join(', ')}` : `record needs --effort: one of ${m.efforts.join(', ')}`, topic: 'record' }
  if (!r.category) return { command: 'error', message: `record needs --category: one of ${CATEGORIES.join(', ')}`, topic: 'record' }
  if (!r.outcome) return { command: 'error', message: 'record needs the outcome: success, escalation or failure', topic: 'record' }
  return { command: 'record', record: r as RecordArgs }
}

/** Whether the words (before a --) ask for help. */
const asksHelp = (rest: readonly string[]): boolean => {
  const end = rest.indexOf('--')
  return (end < 0 ? rest : rest.slice(0, end)).some((a) => a === '-h' || a === '--help')
}

/** Parses the command line. `detected` holds defaults detected from the environment. */
export function parseArgs(args: readonly string[], detected: Partial<Options> = {}): Parsed {
  const argv = splitFlags(args, VALUE_FLAGS)
  const [command, ...rest] = argv
  if (!command || command === '--help' || command === '-h') return { command: 'help' }
  if (command === 'help') return rest[0] && (COMMANDS as readonly string[]).includes(rest[0]) ? { command: 'help', topic: rest[0] } : { command: 'help' }
  if (command === '--version' || command === '-v') return { command: 'version' }
  // modelmancer on, observe or off: short for modelmancer mode on, observe or off.
  if ((command === 'on' || command === 'observe' || command === 'off') && !rest.length) return { command: 'mode', mode: command }
  if (!(COMMANDS as readonly string[]).includes(command)) {
    return { command: 'error', message: command.startsWith('-') ? notOneOf(command.slice(0, 40), 'an option here', ['--help', '--version'], 'Options go after a command, e.g. modelmancer route --floor sonnet "…".') : notOneOf(command.slice(0, 40), 'a modelmancer command', COMMANDS, 'modelmancer help lists them.') }
  }
  // -h or --help after any command: that command's help, never a task.
  if (asksHelp(rest)) return { command: 'help', topic: command }
  if (command === 'version') return rest.length ? { command: 'error', message: 'version takes nothing (-v prints the number alone)', topic: 'version' } : { command: 'version', full: true }
  if (command === 'record') return parseRecord(rest)
  if (command === 'mode') {
    if (rest.length > 1) return { command: 'error', message: 'mode takes one word: on, observe or off (or nothing to show it)', topic: 'mode' }
    if (!rest[0]) return { command: 'mode', mode: null }
    if (!['on', 'observe', 'off'].includes(rest[0])) return { command: 'error', message: notOneOf(rest[0].slice(0, 40), 'a mode', ['on', 'observe', 'off'], 'The modes: on, observe or off.'), topic: 'mode' }
    return { command: 'mode', mode: rest[0] as 'on' | 'observe' | 'off' }
  }
  if (command === 'share') {
    const what = rest[0] ?? 'status'
    const ok = ['on', 'off', 'preview', 'status']
    if (rest.length > 1) return { command: 'error', message: 'share takes one word: on, off or preview (or nothing for the status)', topic: 'share' }
    if (!ok.includes(what)) return { command: 'error', message: notOneOf(what.slice(0, 40), 'a share command', ['on', 'off', 'preview'], 'share takes on, off or preview (or nothing for the status).'), topic: 'share' }
    return { command: 'share', what: what as 'status' | 'on' | 'off' | 'preview' }
  }
  if (command === 'week' || command === 'receipt') {
    const tools = ['opencode', 'gemini-cli', 'proxy', 'route'] as const
    let tool: (typeof tools)[number] | null = null
    let count = 3
    let capped = false
    let last = false
    for (let i = 0; i < rest.length; i++) {
      const a = rest[i]!
      if (command === 'week' && a === 'last') last = true
      else if (a === '--tool') {
        const v = rest[++i]
        if (!v || !(tools as readonly string[]).includes(v)) return notIn('--tool', v, tools, command)
        tool = v as (typeof tools)[number]
      } else if (command === 'receipt' && /^\d{1,6}$/.test(a)) {
        const n = Number(a)
        if (n < 1) return { command: 'error', message: 'receipt takes how many to show, from 1 to 20 (0 shows nothing)', topic: 'receipt' }
        count = Math.min(20, n)
        capped = n > 20
      } else return { command: 'error', message: a.startsWith('-') ? notOneOf(a.slice(0, 40), `an option of ${command}`, ['--tool'], `modelmancer ${command} --help shows what it takes.`) : `${command} takes ${command === 'receipt' ? 'a count and ' : 'last and '}--tool <tool>, not "${a.slice(0, 40)}"`, topic: command }
    }
    return command === 'week' ? { command: 'week', tool, ...(last ? { last: true as const } : {}) } : { command: 'receipt', tool, count, ...(capped ? { capped: true as const } : {}) }
  }
  if (command === 'plan') {
    const v = rest.join(' ').trim()
    if (!v) return { command: 'plan', plan: 'show' }
    if (v === 'unset' || v === 'none') return { command: 'plan', plan: null }
    const plan = parsePlan(v)
    if (!plan) return { command: 'error', message: v.toLowerCase().startsWith('team') ? `"${v.slice(0, 30)}" is not a plan ModelMancer knows. For Team, say the seat: team-standard or team-premium.` : notOneOf(v.slice(0, 30), 'a plan ModelMancer knows', [...PLANS, 'unset'], `The plans: ${PLANS.join(', ')}; or unset.`), topic: 'plan' }
    return { command: 'plan', plan }
  }
  if (command === 'fit') {
    if (!rest.length) return { command: 'fit', tool: null }
    const tools = ['opencode', 'gemini-cli', 'proxy'] as const
    if (rest[0] === '--tool' && rest.length <= 2 && !(tools as readonly string[]).includes(rest[1] ?? '')) return notIn('--tool', rest[1], tools, 'fit')
    if (rest[0] !== '--tool' || rest.length !== 2) return { command: 'error', message: `fit takes nothing, or --tool with one of ${tools.join(', ')}`, topic: 'fit' }
    return { command: 'fit', tool: rest[1] as (typeof tools)[number] }
  }
  if (command === 'export' || command === 'forget' || command === 'forecast' || command === 'learned') {
    if (rest.length) return { command: 'error', message: `${command} takes nothing`, topic: command }
    return { command }
  }
  if (command === 'verdict') {
    const id = (x: string | undefined) => x !== undefined && /^[A-Za-z0-9._@-]{1,60}$/.test(x)
    const one = rest.length === 1 && id(rest[0])
    const pair = rest.length === 3 && id(rest[0]) && rest[1] === 'vs' && id(rest[2])
    if (rest.length && !one && !pair) return { command: 'error', message: 'verdict takes one model id, or <model id> vs <model id> (or nothing for the models new in the tables)', topic: 'verdict' }
    return { command: 'verdict', model: rest[0] ?? null, vs: pair ? rest[2]! : null }
  }
  if (command === 'help') return { command: 'help' }
  const o: Options = { ...DEFAULT_OPTIONS, ...detected }
  let vendorGiven = false
  const words: string[] = []
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i]!
    const value = () => rest[++i]
    const bad = (options: readonly string[]) => notIn(a, rest[i], options, 'route')
    if (a === '--floor') {
      const raw = value()
      const v = floorOf(raw)
      if (!v) return raw === undefined || raw.startsWith('-') ? { command: 'error', message: `--floor needs a model: ${FLOOR_HELP}`, topic: 'route' } : { command: 'error', message: notOneOf(raw.slice(0, 40), 'a model --floor takes', FLOOR_WORDS(), `It takes ${FLOOR_HELP}.`), topic: 'route' }
      o.floor = v
    } else if (a === '--effort') {
      const v = ONE_OF(value(), EFFORTS)
      if (!v) return bad(EFFORTS)
      o.effort = v
    } else if (a === '--fable') {
      const v = ONE_OF(value(), FABLES)
      if (!v) return bad(FABLES)
      o.fable = v
    } else if (a === '--provider') {
      const raw = value()
      vendorGiven = true
      const vendor = ONE_OF(raw, VENDORS)
      if (vendor) {
        o.vendor = vendor
        continue
      }
      const v = ONE_OF(raw, PROVIDERS)
      if (!v) return bad([...PROVIDERS, ...VENDORS])
      o.provider = v
      o.vendor = 'claude'
    } else if (a === '--tool') {
      const v = ONE_OF(value(), TOOL_IDS)
      if (!v) return bad(TOOL_IDS)
      o.tool = v
    } else if (a === '--format') {
      const v = ONE_OF(value(), FORMATS)
      if (!v) return bad(FORMATS)
      o.format = v
    } else if (a === '--stretch') {
      const v = ONE_OF(value(), ['auto', 'on', 'off'] as const)
      if (!v) return bad(['auto', 'on', 'off'])
      o.stretch = v
    } else if (a === '--second-opinion') o.secondOpinion = true
    else if (a === '--no-repo') o.repo = false
    else if (a === '-C') {
      const v = value()
      if (!v) return { command: 'error', message: '-C needs a directory', topic: 'route' }
      o.cwd = v
    } else if (a === '--') {
      words.push(...rest.slice(i + 1))
      break
    } else if (a.startsWith('--')) return { command: 'error', message: notOneOf(a.slice(0, 40), 'an option of route', ROUTE_FLAGS, 'modelmancer route --help lists them.'), topic: 'route' }
    // A lone - is standard input; any other word that starts with "-" is taken for an option, never for the task.
    else if (a.startsWith('-') && a !== '-') return { command: 'error', message: `unknown option ${a.slice(0, 40)} (to pass a task that starts with "-", put -- before it)`, topic: 'route' }
    else words.push(a)
  }
  const task = words.join(' ').trim()
  if (!task) return { command: 'error', message: 'no task given (pass it as an argument, or - to read standard input)', topic: 'route' }
  // A tool with no provider given runs its own default provider's models.
  if (o.tool && !vendorGiven) {
    const p = TOOLS[o.tool].defaultProvider
    o.vendor = p === 'anthropic' ? 'claude' : p
  }
  const tool = TOOLS[toolFor(o)]
  const provider = providerOf(o.vendor)
  if (!tool.providers[provider]) return { command: 'error', message: `${tool.name} does not run ${PROVIDER_TABLES[provider].name} models (it runs ${Object.keys(tool.providers).join(', ')})`, topic: 'route' }
  if (o.vendor === 'claude' && o.provider !== 'anthropic' && tool.id !== 'claude') return { command: 'error', message: `--provider ${o.provider} is for Claude Code; ${tool.name} is given Anthropic model ids`, topic: 'route' }
  if (o.format === 'env' && !tool.env) return { command: 'error', message: `${tool.name} reads no environment variables for the model or effort: use --format args${tool.config ? ' or config' : ''}`, topic: 'route' }
  if (o.format === 'config' && !tool.config) return { command: 'error', message: `${tool.name} documents no settings file for the model: use --format args`, topic: 'route' }
  return { command: 'route', options: o, task: task === '-' ? '-' : task }
}

/** The tool: the one asked for, else Claude Code for Claude and Codex for OpenAI. */
export function toolFor(o: Pick<Options, 'tool' | 'vendor'>): ToolId {
  if (o.tool) return o.tool
  if (o.vendor === 'claude') return 'claude'
  return o.vendor === 'openai' ? 'codex' : 'opencode'
}

/** The terms whose importers the caller should count (git grep), as the plugin does. */
export const importTerms = (task: string) => areaTerms(task)

/** Adds a recorded outcome to the outcomes on disk (or a fresh store). */
export function applyRecord(o: ProviderOutcomes | null, r: RecordArgs): ProviderOutcomes {
  return recordProviderOutcome(o ?? emptyOutcomes(), r.provider, r.model, r.effort, r.category, r.outcome, r.tool ? { tool: r.tool } : {})
}

const RANK = (e: Effort) => EFFORTS.indexOf(e)

/**
 * What route() and replan() share: the engine's environment for this setup (the tool's models, the
 * floor, team rules, learned starts) and how a planned task is told as a pick.
 */
function setupFor(o: Options, repo: RepoFacts, now: number, outcomes: ProviderOutcomes | null, learned: Learned | null, ranges: RangeCals | null = null, policy: TeamPolicy | null = null, advice: Advice | null = null, community: CommunityDefaults | null = null, more: Pick<RouteMore, 'trials' | 'rand'> = {}) {
  const warnings: string[] = []
  const team = repo.teamRules !== null ? parseTeamRules(repo.teamRules) : { rules: {}, pathRules: [], warnings: [] }
  warnings.push(...team.warnings)
  const toolId = toolFor(o)
  const tool: Tool = TOOLS[toolId]
  const claude = o.vendor === 'claude'
  const provider = providerOf(o.vendor)
  const tp = tool.providers[provider]
  // Claude: the models this provider and tool offer. Another vendor: the engine works out what the
  // task needs on Claude's scale, without Fable (no other vendor has a model above Opus's role).
  const offered = (t: Tier) => {
    const id = MODEL_IDS[o.provider][t]
    return !!id && (toolId === 'claude' || !tp?.models || tp.models.includes(MODEL_IDS.anthropic[t]!))
  }
  const available = claude ? TIERS.filter((t) => offered(t) && (t !== 'fable' || o.fable !== 'off')) : TIERS.filter((t) => t !== 'fable')
  const fable = claude ? o.fable : 'off'
  const limits: Limits = { available, fable, interactive: false, quotaUsed: null, maxEffort: null }
  const env: Env = { now, repo: repo.name, limits, cal: emptyCalibration(), learned: learned ?? emptyLearned(), team: team.rules, teamPaths: team.pathRules, community: community ?? COMMUNITY_DEFAULTS, files: repo.files ?? undefined, ...(ranges ? { ranges } : {}), ...(o.stretch ? { stretch: o.stretch } : {}), ...(policy ? { policy } : {}), ...(advice ? { advice } : {}), ...(more.trials ? { trials: more.trials } : {}), ...(more.rand ? { rand: more.rand } : {}) }
  // The floor must be a model this setup offers; otherwise the lowest one it does.
  const floor = available.includes(o.floor) ? o.floor : (available.find((t) => TIERS.indexOf(t) >= TIERS.indexOf(o.floor)) ?? available[available.length - 1] ?? o.floor)
  if (claude && floor !== o.floor) warnings.push(`${o.floor} is not offered on ${toolId === 'claude' ? o.provider : tool.name}; using ${floor} as the floor`)
  return { warnings, floor, env, resultFor }

  function resultFor(s: State, warnings: string[], notes: readonly string[]): RouteResult {
    const a = applied(s, env)
    const t = s.task
    const fit = fitCheck(s, emptyFitHistory(), env)
    const tier = a?.tier ?? floor
    const engineEffort = a?.effort ?? o.effort ?? 'medium'
    const category: Category = t?.category ?? 'coding'
    if (!t) warnings.push('this does not read as a task (a thank-you, a complaint or a progress question); the pick is your floor')
    if (notes.length) warnings.push(...notes.map((n) => forRoute(n.replace(/^ModelMancer: /, ''))))
    if (tool.note) warnings.push(tool.note)
    if (tp?.note) warnings.push(tp.note)
    if (tp && !tp.verified) warnings.push(`${tool.name}'s documentation does not confirm this model id: check it before relying on it`)
    const base = {
      category: t?.category ?? 'follow-up',
      size: t?.size.size ?? ('small' as const),
      sizeReasons: t?.size.reasons ?? [],
      vendor: o.vendor,
      tool: toolId,
      tier,
      planFirst: t?.phase === 'plan',
      warnings,
      ...(t && (t.read.risky || t.pathRisk === 'risky' || t.pathRisk === 'critical') ? { risky: true as const } : {}),
      ...(t ? { learn: { level: levelOf(t), seed: usualStart(t), risky: t.read.risky || t.pathRisk !== 'normal' } } : {}),
    }
    const reasons = (a?.reasons ?? []).filter((x) => x !== 'no task yet' && x !== t?.category)
    // Planning first: the effort it builds at once the plan is approved (one level lower, as the plugin plans).
    const build = t?.phase === 'plan' ? applied({ ...s, task: { ...t, phase: 'build' } }, env)?.effort ?? null : null
    const planned = build ? { buildEffort: build } : {}

    if (claude) {
      // The tool's effort flag may not take the engine's effort: the nearest it does, never lower.
      const effort = toolEffort(tool, engineEffort)
      const apiId = MODEL_IDS[o.provider][tier] ?? null
      const model = apiId && toolId !== 'claude' ? toolModelId(tool, 'anthropic', MODEL_IDS.anthropic[tier]!) : apiId
      return { ...base, ...planned, effort, model, modelName: null, reasons, estimate: { usd: fit.usd, requests: fit.requests, basis: fit.basis }, calibration: null, start: model ? `${tool.bin} ${tool.args('anthropic', model, effort)}` : null }
    }

    // Another vendor: the quality the engine's pick reaches is what the task needs.
    const need = quality(category, tier, engineEffort)
    const minEffort = o.effort && RANK(o.effort) > RANK('medium') ? o.effort : null
    const only = PROVIDER_TABLES[provider].models.map((m) => m.id).filter((id) => !tp?.models || tp.models.includes(id))
    const pick = pickFor({
      provider,
      category,
      need,
      floor: o.floor,
      minEffort,
      allowMax: engineEffort === 'max' && tool.efforts.includes('max'),
      fixedEffort: o.fixedEffort ?? null,
      only,
      hard: (tier === 'opus' && RANK(engineEffort) >= RANK('xhigh')) || category === 'security',
      balancedEffort: engineEffort,
      local: outcomes,
      pooled: env.community?.providers ?? null,
    })
    if (!pick) {
      warnings.push(`${tool.name} offers no ${PROVIDER_TABLES[provider].name} model ModelMancer has a table for`)
      return { ...base, effort: engineEffort, model: null, modelName: null, reasons, estimate: { usd: null, requests: null, basis: 'no model' }, calibration: null, start: null }
    }
    const effort = toolEffort(tool, pick.effort)
    if (effort !== pick.effort) warnings.push(`${tool.name} takes no ${pick.effort} effort; using ${effort}`)
    // Sentences, not reasons: notes of their own (the summary row keeps short reasons only).
    const sentence = (x: string) => x.startsWith('no ') || x.includes(' is the default for ')
    warnings.push(...pick.reasons.filter(sentence))
    const chosen = pick.candidates.find((c) => c.model.id === pick.model.id && c.effort === pick.effort)!
    const ev = chosen.evidence
    const evidence = ev.source === 'none' ? `published scores (${PROVIDERS_CHECKED} tables)` : `${plural(Math.round(ev.n), 'recorded result')} (${ev.source}), ${Math.round(ev.badRate * 100)}% expected to go badly`
    const ratio = costRatio(pick.model, pick.effort, tier, engineEffort)
    const model = toolModelId(tool, provider, pick.model.id)
    return {
      ...base,
      effort,
      model,
      modelName: pick.model.name,
      ...(build ? { buildEffort: toolEffort(tool, build) } : {}),
      reasons: [...reasons, ...pick.reasons.filter((x) => !sentence(x))],
      // Plan requests are Claude's, so they are left out; token use differs between vendors.
      estimate: { usd: fit.usd ? [fit.usd[0] * ratio, fit.usd[1] * ratio] : null, requests: null, basis: `${fit.basis}; Claude token estimate ${AT_API_PRICES} (${PROVIDER_TABLES[provider].name}'s, ${PROVIDERS_CHECKED})` },
      calibration: { need, target: `${tier} ${engineEffort}`, reaches: pick.reaches, evidence },
      start: model ? `${tool.bin} ${tool.args(provider, model, effort)}` : null,
    }
  }
}

/**
 * Reads the task with the engine and returns the pick. `importers`: files importing the area, if
 * counted. `outcomes`: what was recorded on this machine, for other providers' picks. `more`: see
 * RouteMore.
 */
export function route(task: string, o: Options, repo: RepoFacts, importers: number | null = null, now = Date.now(), outcomes: ProviderOutcomes | null = null, more: RouteMore = {}): RouteResult {
  const su = setupFor(o, repo, now, outcomes, more.learned ?? null, more.ranges ?? null, more.policy ?? null, more.advice ?? null, more.community ?? null, more)
  let s: State = { ...initialState('on'), ...chatOf(o, more), baseTier: su.floor, baseEffort: o.effort, effortIsMinimum: true }
  const r = onPrompt(s, task, su.env, { asTask: true })
  s = r.state
  // The second opinion's kind of work (core/second.ts merge), as in Claude Code.
  if (more.opinion && s.task) s = applyRead(s, mergeOpinion(s.task.read, more.opinion, ownWords(task)), su.env)
  if (importers !== null) s = withImporters(s, importers)
  // The plugin's risk reminders for this task (core/session.ts onPrompt), as Claude Code attaches them.
  const started = startedCheaper(s, su)
  const notes = started === s ? r.notes : r.notes.filter((n) => !n.startsWith(STRETCH_NOTE))
  s = started
  const main = { ...su.resultFor(s, su.warnings, notes), ...(r.context.length ? { reminders: [...r.context] } : {}) }
  if (!more.keep || !s.task) return main
  // The task without the person's words: its text and the split suggestion (which quotes it) are
  // dropped; the vocabulary's reading of the text is kept as a number instead.
  return { ...main, kept: { task: { ...s.task, text: '', split: null, vocab: vocabBump(su.env.learned, s.task.text) }, dirs: s.touchedDirs }, context: { reminders: r.context, split: r.split?.note ?? null }, ...(r.notes.length ? { startNotes: [...r.notes] } : {}) }
}

/** The running conversation for Claude's models. Other vendors' picks come from their own tables, which weigh no switch. */
const chatOf = (o: Options, more: RouteMore): Chat => (o.vendor === 'claude' && more.chat ? more.chat : {})

/** How the plugin's stretch note begins. */
export const STRETCH_NOTE = 'ModelMancer: stretch mode'

/**
 * The task with its cheaper step settled for this tool and provider. The engine judges it on Claude's
 * scale; here another vendor's table, or a tool that does not take the lower effort, may give the same
 * model and effort as without it. Then nothing runs cheaper, and it is not called so.
 */
function startedCheaper(s: State, su: { env: Env; resultFor: (s: State, warnings: string[], notes: readonly string[]) => RouteResult }): State {
  const t = s.task
  if (!t?.cheaper) return s
  const now = su.resultFor(s, [], [])
  const usual = su.resultFor(planTask({ ...s, task: atUsualStart(t) }, su.env), [], [])
  return now.model === usual.model && now.effort === usual.effort ? { ...s, task: { ...t, cheaper: false } } : s
}

/**
 * A kept task (RouteResult.kept) after something happened to it, as the Claude Code plugin handles
 * it: `f` is the plugin's own handler (core/session.ts onFileChange, onCommand), run in the same
 * environment route() planned the task in. Returns the new pick, the task to keep, the plugin's
 * notes (on Claude's scale) and what it attaches for the model; null when there is no task.
 */
export function replan(kept: KeptTask, o: Options, repo: RepoFacts, now: number, outcomes: ProviderOutcomes | null, more: RouteMore, f: (s: State, env: Env) => { state: State; notes: string[]; context?: string[] }): { result: RouteResult; kept: KeptTask; notes: string[]; context: string[] } | null {
  const su = setupFor(o, repo, now, outcomes, more.learned ?? null, more.ranges ?? null, null, more.advice ?? null, more.community ?? null, more)
  const out = f({ ...initialState('on'), ...chatOf(o, more), baseTier: su.floor, baseEffort: o.effort, effortIsMinimum: true, task: kept.task, touchedDirs: kept.dirs }, su.env)
  const t = out.state.task
  if (!t) return null
  return { result: su.resultFor(out.state, [], []), kept: { task: t, dirs: out.state.touchedDirs }, notes: out.notes, context: out.context ?? [] }
}

/** The tool's effort for the pick's: the nearest one its flag takes, never lower when it can. */
export function toolEffort(tool: Tool, e: Effort): Effort {
  return EFFORTS.slice(RANK(e)).find((x) => tool.efforts.includes(x)) ?? tool.efforts[tool.efforts.length - 1]!
}

/**
 * What `modelmancer route` counts for the weekly share (core/picks.ts), or null when it picked no
 * model: the tool label, the model key (`provider/model/effort`, from the provider's table, so Claude's
 * picks are anthropic keys whatever the cloud) and the kind of work. Labels only, nothing of the task.
 */
export function routePick(r: RouteResult): RoutePick | null {
  if (!r.model) return null
  const provider = providerOf(r.vendor)
  const id = r.vendor === 'claude' ? MODEL_IDS.anthropic[r.tier] : PROVIDER_TABLES[provider].models.find((m) => m.name === r.modelName)?.id
  const pick = { tool: r.tool, key: `${r.vendor === 'claude' ? 'anthropic' : provider}/${id}/${r.effort}`, category: r.category }
  return id && validPick(pick) ? pick : null
}

// ---------------------------------------------------------------------------------------------
// Receipts (route-receipts.jsonl): each pick `modelmancer route` gave, as the tools keep theirs. What
// it chose, for which tool, and its estimate; labels and numbers only, never the task's words. The
// work ran elsewhere, so nothing was measured: `modelmancer record` says how it went.

export interface RouteReceipt {
  v: 1
  at: number
  /** The tool the pick was for (claude, antigravity, kiro, …). */
  tool: ToolId
  provider: ProviderId
  model: string
  effort: Effort
  category: string
  size: 'small' | 'medium' | 'large'
  usd: [number, number] | null
  requests: [number, number] | null
  stretch: boolean
  risky: boolean
}

/** The receipt for a pick, or null when it named no model. */
export function routeReceipt(r: RouteResult, at: number): RouteReceipt | null {
  if (!r.model) return null
  const provider = providerOf(r.vendor)
  const model = r.vendor === 'claude' ? MODEL_IDS.anthropic[r.tier] : PROVIDER_TABLES[provider].models.find((m) => m.name === r.modelName)?.id
  if (!model || !providerModel(provider, model)) return null
  return { v: 1, at, tool: r.tool, provider, model, effort: r.effort, category: r.category, size: r.size, usd: r.estimate.usd, requests: r.estimate.requests, stretch: !!r.kept && ranStretched(r.kept.task), risky: !!r.risky }
}

const pair = (x: unknown): [number, number] | null => (Array.isArray(x) && x.length === 2 && x.every((n) => typeof n === 'number' && Number.isFinite(n) && n >= 0) ? [x[0], x[1]] : null)

/** A stored receipt, checked; anything else is skipped. */
export function validRouteReceipt(x: unknown): RouteReceipt | null {
  if (typeof x !== 'object' || x === null || Array.isArray(x)) return null
  const r = x as Record<string, unknown>
  if (r.v !== 1 || typeof r.at !== 'number' || !Number.isFinite(r.at) || typeof r.tool !== 'string' || !Object.hasOwn(TOOLS, r.tool) || !(PROVIDER_IDS as readonly string[]).includes(r.provider as string)) return null
  if (!providerModel(r.provider as ProviderId, r.model as string) || !(EFFORTS as readonly string[]).includes(r.effort as string) || !(CATEGORIES as readonly string[]).includes(r.category as Category) || !['small', 'medium', 'large'].includes(r.size as string)) return null
  return { v: 1, at: r.at, tool: r.tool as ToolId, provider: r.provider as ProviderId, model: r.model as string, effort: r.effort as Effort, category: r.category as string, size: r.size as RouteReceipt['size'], usd: pair(r.usd), requests: pair(r.requests), stretch: r.stretch === true, risky: r.risky === true }
}

/** The tool's name as people know it (Claude Code, Codex CLI, …). */
const toolName = (id: ToolId) => TOOLS[id]?.name ?? id

/** A pick as people say it (core/words.ts pickLabel): "Opus high" for Claude, "GPT-6.2 Sol high" for others. */
export function routeLabel(provider: ProviderId, model: string, effort: Effort): string {
  if (provider === 'anthropic') {
    const tier = TIERS.find((t) => MODEL_IDS.anthropic[t] === model)
    return pickLabel(tier ?? model, effort)
  }
  return pickLabel(PROVIDER_TABLES[provider].models.find((m) => m.id === model)?.name ?? model, effort)
}

/** A cost range in dollars: "$0.42–$1.40" (core/words.ts usd, range). */
export const moneyRange = (r: readonly [number, number]) => range(usd(r[0]), usd(r[1]))

/** How to record how a pick went: the command, which needs the pick's details (modelmancer record --help). */
export const RECORD_HINT = 'Record how one went with modelmancer record (modelmancer record --help shows how).'

/** `modelmancer receipt --tool route`: the last picks, newest last. */
export function routeReceiptsText(list: readonly RouteReceipt[], count: number, capped = false): string {
  const mine = [...list].sort((a, b) => a.at - b.at).slice(-Math.max(1, Math.min(20, count)))
  if (!mine.length) return 'No picks from modelmancer route yet.'
  const tools = [...new Set(mine.map((r) => toolName(r.tool)))]
  const head = `Picks from modelmancer route${capped && list.length > 20 ? ', showing the last 20 (the most)' : ''}. Not measured: the work ran in ${tools.join(', ')}, so these are the estimates shown at the start. ${RECORD_HINT}`
  const lines = mine.map((r) => {
    const est = [r.usd ? `about ${moneyRange(r.usd)} ${AT_API_PRICES}` : '', r.requests ? `${range(String(r.requests[0]), String(r.requests[1]))} requests` : ''].filter(Boolean).join(', ')
    return `${localTime(r.at)} · for ${toolName(r.tool)}: ${r.category}, ${r.size} → ${routeLabel(r.provider, r.model, r.effort)}${r.stretch ? ' (stretch)' : ''}${r.risky ? ' (risky work)' : ''}${est ? `\n  estimate: ${est}` : ''}`
  })
  return [head, ...lines].join('\n\n')
}

/** The picks in a window, by kind of work: "3 debugging, 1 coding". */
function byKind(list: readonly RouteReceipt[]): string {
  const by: Record<string, number> = {}
  for (const r of list) by[r.category] = (by[r.category] ?? 0) + 1
  return Object.entries(by).sort((a, b) => b[1] - a[1]).map(([k, n]) => `${n} ${kindName(k)}`).join(', ')
}

/**
 * `modelmancer week`: the picks given this week (from `weekFrom`) and last week, in one line; null
 * when there were none in either. `lastWeek`: `weekFrom` begins last week and `now` is its end.
 */
export function routeWeekLine(list: readonly RouteReceipt[], weekFrom: number, now: number, lastWeek = false): string | null {
  const last = list.filter((r) => r.at >= weekStart(weekFrom, 1) && r.at < weekFrom)
  const week = list.filter((r) => r.at >= weekFrom && r.at <= now)
  if (!week.length && !last.length) return null
  const kinds = (l: readonly RouteReceipt[]) => (l.length ? ` (${byKind(l)})` : '')
  return `modelmancer route: ${plural(week.length, 'pick')} ${lastWeek ? 'last' : 'this'} week${kinds(week)}, ${last.length} ${lastWeek ? 'the week before' : 'last week'}${kinds(last)}. ${RECORD_HINT}`
}

/** route's empty week. */
export const NO_ROUTE_WEEK = 'No picks from modelmancer route this week or last.'

/** A text written for Claude Code (its /mancer commands, m: words), in route's terms; a sentence with a command route has no match for is left out. */
export function forRoute(text: string): string {
  const t = text
    .replace('/mancer stretch off turns it off.', '--stretch off (or MODELMANCER_STRETCH=off) turns it off.')
    .replace(/type m:fable to use it\.?/, 'pass --fable included to allow it.')
    .replace(/\/mancer (week|receipt|verdict|plan|forecast|fit|learned|export|forget|share)\b/g, 'modelmancer $1')
  return t.includes('/mancer') ? t.split(/(?<=\.)\s+/).filter((x) => !x.includes('/mancer')).join(' ') : t
}

/** Money in JSON: to the cent, as shown (scripts read the same numbers people see). */
const cents = (r: readonly [number, number] | null) => (r ? [Math.round(r[0] * 100) / 100, Math.round(r[1] * 100) / 100] : null)

/** The kind of work as people say it: a migration or money logic is handled as risky work, not called "security". */
export function workLabel(category: string, reasons: readonly string[]): string {
  if (category !== 'security' || reasons.includes('security')) return category
  const r = reasons.find((x) => x === 'data migration' || x === 'money or trading logic')
  return r ? `${r} (handled as risky work)` : category
}

/** The answer in the requested format. Shell-safe: model ids and efforts are fixed vocabularies. */
export function render(r: RouteResult, format: Format): string {
  if (format === 'json') return JSON.stringify({ ...r, estimate: { ...r.estimate, usd: cents(r.estimate.usd) } }, null, 2)
  const tool = TOOLS[r.tool]
  const provider = providerOf(r.vendor)
  const id = r.model ?? (r.tool === 'claude' ? r.tier : null)
  if (format === 'args') return id ? tool.args(provider, id, r.effort) : ''
  if (format === 'env') return id && tool.env ? tool.env(provider, id, r.effort).text : ''
  if (format === 'config') {
    const c = id && tool.config ? tool.config(provider, id, r.effort) : null
    return c ? `# ${c.file}${c.complete ? '' : ` (sets the model only; pass the effort with the flags: ${tool.args(provider, id!, r.effort)})`}\n${c.text}` : ''
  }
  const name = pickLabel(r.modelName ?? r.tier, r.effort)
  const kind = workLabel(r.category, r.reasons)
  const used = kind === r.category ? null : r.reasons.find((x) => kind.startsWith(x))
  const rest = r.reasons.filter((x) => x !== used && x !== 'planning')
  const lines = [
    `${name}${r.model ? ` (${r.model})` : ''}`,
    `  ${kind} · ${r.size} task${rest.length ? ` · ${rest.slice(0, 3).join(', ')}` : ''}`,
  ]
  if (r.sizeReasons.length) lines.push(`  size: ${r.sizeReasons.join(', ')}`)
  if (r.planFirst) lines.push(r.buildEffort && r.buildEffort !== r.effort ? `  plan first at ${r.effort} effort, then build at ${r.buildEffort} once the plan is approved` : `  plan first, then build once the plan is approved (both at ${r.effort} effort)`)
  if (r.calibration) {
    const [tier, effort] = r.calibration.target.split(' ')
    const by = r.calibration.evidence.startsWith('published') ? 'published scores' : r.calibration.evidence
    const stronger = PROVIDER_TABLES[provider].models.find((m) => TIERS.indexOf(m.role) > TIERS.indexOf(PROVIDER_TABLES[provider].models.find((x) => x.name === r.modelName)?.role ?? 'fable'))
    lines.push(`  quality: ${r.calibration.reaches ? 'expected to match' : 'below'} Claude ${cap(tier ?? r.tier)} (${effort ?? r.effort}) on ${r.category} by ${by}${r.calibration.reaches ? '' : `; for a stronger pick: --floor ${stronger?.id ?? '<model>'}`}`)
  }
  if (r.estimate.usd) lines.push(`  about ${moneyRange(r.estimate.usd)} ${AT_API_PRICES}${r.estimate.requests ? `, ${range(String(r.estimate.requests[0]), String(r.estimate.requests[1]))} requests` : ''}`)
  if (r.start) lines.push(`  start: ${r.start}`)
  for (const w of r.warnings) lines.push(`  note: ${w}`)
  // The plugin's risk reminders: for the person to keep in mind, or to give the model with the task.
  for (const m of (r.reminders ?? []).flatMap((x) => x.split('\n')).filter((x) => x.trim())) lines.push(`  reminder: ${m.replace(/^ModelMancer reminder for /, 'for ')}`)
  return lines.join('\n')
}
