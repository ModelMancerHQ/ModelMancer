// The proxy's request flow, without I/O: the caller passes in the request, a function that sends
// it upstream, and a sink for the answer. proxy/server.ts connects it to Node's HTTP server and
// fetch; tests drive it directly. It holds no key: the Authorization / x-api-key header the tool
// sends is passed on as it is, and never logged.

import { cancel, later } from '../adapters/timers'
import { EFFORTS, type Effort, MODEL_IDS, type Provider, providerFrom, type Tier, tierOf } from '../core/models'
import type { ProviderId, ProviderOutcomes } from '../core/providers'
import type { Receipt } from '../core/session'
import { type Learned, learnVocabFrom } from '../core/learn'
import type { RangeCals } from '../core/estimate'
import type { Lesson } from '../core/advice'
import type { NudgeMemory } from '../core/session'
import { type Options, type RepoFacts, workLabel } from '../cli/route'
import { FLOOR_HELP, floorOf } from '../cli/route'
import { RELEASE } from '../core/release'
import { notOneOf, splitFlags } from '../core/words'
import { type PolicyHolder, policyHolder } from '../adapters/addon'
import { opinionAsk, type OpinionAsk } from '../adapters/engine'
import { opinionReply, opinionRequest } from '../adapters/opinion'
import { type Opinion, parseOpinion } from '../core/second'
import { helperPick, onHelper } from '../adapters/engine'
import { answeredModel, type Conversation, estimateText, finishedRecords, finishOpen, learnFinished, learningOf, learnRanges, learnRework, lessonFor, type Finished, newConversation, noteAsked, notesFor, onAnswered, onCommand, onFileChanged, onMainTool, onPlanList, onUsage, onUserText, type OutcomeRecord, type Settings, takeRework, type TurnPick, workRef, type WorkRef } from '../adapters/engine'
import { type ToolEvent, toolEventsOf } from './tools'
import { effortIn, type Family, familyOf, firstUserText, geminiModelOf, geminiPathWith, lastUserText, logLine, modelFromJson, rewriteBody, SENTINEL, shapeOf, type Tokens, UsageTap, usageFromJson } from './rewrite'

/** The proxy's version is the release's (core/release.ts), as the command's. */
export const PROXY_VERSION = RELEASE
const MAX_CONVERSATIONS = 200
/** The only addresses the proxy listens on, and the only Host names it answers. */
export const LOOPBACK: readonly string[] = ['127.0.0.1', '::1', 'localhost']

export interface ProxyOptions {
  port: number
  /** Loopback only: 127.0.0.1 (default), ::1 or localhost. */
  host: string
  upstream: { openai: string; anthropic: string; google: string }
  floor: Tier
  effort: Effort | null
  fable: Options['fable']
  /** Stretch mode, as in Claude Code: on starts routine work one step cheaper; auto needs limit readings, which API keys do not have. */
  stretch?: 'auto' | 'on' | 'off'
  /** Trials of a cheaper start for Claude picks, as in Claude Code (default on). */
  trials?: 'on' | 'off'
  /** The start line chose the mode (--on, --observe): the saved one does not count. */
  modeSet?: boolean
  /** observe: work out and report the pick (x-modelmancer header, log) without changing requests. */
  mode: 'on' | 'observe'
  /** Where finished tasks are appended as receipts (JSON lines), or null for none. Null: the default file. */
  receipts: string | null | undefined
  /** The repository the tool works in (its name and .modelmancer.json), as for the command. */
  cwd: string
  /**
   * The second opinion (core/second.ts), off by default as in Claude Code: each new task
   * is classified by the provider's small model, sent where the tool's own request goes,
   * with that request's headers; at most 2.5 seconds, before the request is forwarded.
   */
  secondOpinion?: boolean
}

export const DEFAULT_PROXY: ProxyOptions = {
  port: 4141,
  host: '127.0.0.1',
  upstream: { openai: 'https://api.openai.com', anthropic: 'https://api.anthropic.com', google: 'https://generativelanguage.googleapis.com' },
  floor: 'haiku',
  effort: null,
  fable: 'credits',
  mode: 'observe',
  receipts: undefined,
  cwd: '.',
}

export const PROXY_USAGE = `modelmancer-proxy ${PROXY_VERSION}: picks the model and effort for every request a coding tool sends.

Usage:
  node proxy/modelmancer-proxy.mjs [options]

Options:
  --port <n>                  port on 127.0.0.1 (default 4141; 0 picks a free one)
  --host 127.0.0.1|::1|localhost   loopback only; other addresses are refused
  --openai-upstream <url>     where OpenAI-shaped requests go (default https://api.openai.com)
  --anthropic-upstream <url>  where Anthropic Messages requests go (default https://api.anthropic.com)
  --google-upstream <url>     where Gemini generateContent requests go (default https://generativelanguage.googleapis.com)
  --floor <model>             lowest model allowed (default haiku): ${FLOOR_HELP}
  --effort low|medium|high|xhigh|max   your usual effort; above medium it is kept as a minimum
  --fable included|credits|off
  --stretch auto|on|off       stretch mode: on starts routine work one step cheaper; auto (default) only near a
                              weekly limit that would run out first (with API keys there is none, so it stays off)
  --trials on|off             Claude picks: when a kind of work keeps going well, 1 task in 5 tries one effort step
                              less, and that work starts lower only if those went well too (default on)
  --on                        apply the picks: requests run on the model and effort ModelMancer chooses
  --observe                   watch only: report the pick (x-modelmancer header and log); change nothing.
                              Without either, the mode set with "modelmancer on" counts, else it watches
  --receipts <file>           JSON lines of finished tasks (default ~/.modelmancer/proxy-receipts.jsonl)
  --no-receipts
  --second-opinion            reading with a small model: the provider's small model reads each new task
                              (off by default: it sends those words in one more request, with your key)
  -C <dir>                    the repository, for its name and .modelmancer.json (default .)
  -v, --version               the version
  -h, --help                  this help

Point the tool's base URL at http://127.0.0.1:<port>/v1 (Gemini tools: http://127.0.0.1:<port>) and keep
your own API key in the tool. Set the tool's model to one ModelMancer routes (a Claude, GPT-6 or Gemini
model in its tables, or "modelmancer").
A helper agent's requests marked with x-modelmancer-parent: <the parent's session id> get a helper's pick
(cheaper for searching and reading), counted to the parent's task; the header is not passed on.
Prompts and keys are never logged or stored. See docs/MIDSESSION.md.`

export const isLoopback = (host: string) => LOOPBACK.includes(host)

/** Parses the proxy's command line. */
const PROXY_FLAGS = ['--port', '--host', '--openai-upstream', '--anthropic-upstream', '--google-upstream', '--floor', '--effort', '--fable', '--stretch', '--trials', '--on', '--observe', '--receipts', '--no-receipts', '--second-opinion', '-C', '--version', '--help']

export function parseProxyArgs(args: readonly string[], base: ProxyOptions = DEFAULT_PROXY): { options: ProxyOptions } | { help: true } | { version: true } | { error: string } {
  const o: ProxyOptions = { ...base, upstream: { ...base.upstream } }
  const argv = splitFlags(args, ['--port', '--host', '--openai-upstream', '--anthropic-upstream', '--google-upstream', '--floor', '--effort', '--fable', '--stretch', '--trials', '--receipts'])
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!
    const v = () => argv[++i]
    if (a === '-h' || a === '--help' || a === 'help') return { help: true }
    if (a === '-v' || a === '--version') return { version: true }
    if (a === '--port') {
      const n = Number(v())
      if (!Number.isInteger(n) || n < 0 || n > 65535) return { error: '--port needs a number from 0 to 65535' }
      o.port = n
    } else if (a === '--host') {
      const h = v() ?? ''
      if (!isLoopback(h)) return { error: '--host must be 127.0.0.1, ::1 or localhost: the proxy never listens on other addresses' }
      o.host = h
    } else if (a === '--openai-upstream' || a === '--anthropic-upstream' || a === '--google-upstream') {
      const u = upstreamUrl(v())
      if (!u) return { error: `${a} needs an http(s) URL` }
      o.upstream[a === '--openai-upstream' ? 'openai' : a === '--anthropic-upstream' ? 'anthropic' : 'google'] = u
    } else if (a === '--floor') {
      const raw = v() ?? ''
      const t = floorOf(raw)
      if (!t) return { error: `--floor needs a model: ${FLOOR_HELP}` }
      o.floor = t
    } else if (a === '--effort') {
      const e = v() ?? ''
      if (!(EFFORTS as readonly string[]).includes(e)) return { error: '--effort needs one of low, medium, high, xhigh, max' }
      o.effort = e as Effort
    } else if (a === '--fable') {
      const f = v() ?? ''
      if (!['included', 'credits', 'off'].includes(f)) return { error: '--fable needs one of included, credits, off' }
      o.fable = f as Options['fable']
    } else if (a === '--trials') {
      const f = v()
      if (f !== 'on' && f !== 'off') return { error: '--trials needs one of on, off' }
      o.trials = f
    } else if (a === '--stretch') {
      const f = v() ?? ''
      if (!['auto', 'on', 'off'].includes(f)) return { error: '--stretch needs one of on, off, auto' }
      o.stretch = f as 'auto' | 'on' | 'off'
    } else if (a === '--on' || a === '--observe') {
      o.mode = a === '--on' ? 'on' : 'observe'
      o.modeSet = true
    }
    else if (a === '--receipts') {
      const f = v()
      if (!f) return { error: '--receipts needs a file' }
      o.receipts = f
    } else if (a === '--no-receipts') o.receipts = null
    else if (a === '--second-opinion') o.secondOpinion = true
    else if (a === '-C') {
      const d = v()
      if (!d) return { error: '-C needs a directory' }
      o.cwd = d
    } else return { error: notOneOf(a.slice(0, 40), 'an option of the proxy', PROXY_FLAGS, 'modelmancer-proxy --help lists them.') }
  }
  return { options: o }
}

/** An upstream base: http(s) only, without a trailing slash, query or fragment. */
export function upstreamUrl(raw: string | undefined): string | null {
  const m = /^(https?):\/\/([^/?#\s]+)(\/[^?#\s]*)?$/i.exec(raw ?? '')
  return m ? `${m[1]!.toLowerCase()}://${m[2]}${(m[3] ?? '').replace(/\/+$/, '')}` : null
}

const PROVIDER_OF: Record<Family, ProviderId> = { claude: 'anthropic', openai: 'openai', google: 'google' }

/**
 * The mode to start in: the start line's, else the one chosen for every tool (`modelmancer on`, or
 * MODELMANCER_MODE), else watching. Off has no proxy of its own: it watches and changes nothing.
 */
export function startMode(o: Pick<ProxyOptions, 'mode' | 'modeSet'>, chosen: string | null | undefined): ProxyOptions['mode'] {
  return o.modeSet ? o.mode : chosen === 'on' ? 'on' : 'observe'
}

/** The table id of the model a tool asked for, for pricing requests the proxy did not change. */
function servedModel(family: Family, model: string | null): string | null {
  if (!model) return null
  if (family !== 'claude') return model.toLowerCase()
  const t = tierOf(model)
  return t ? (MODEL_IDS.anthropic[t] ?? null) : null
}

/** The id to send upstream: Claude ids differ on Bedrock, Vertex and gateways; other providers' are their own. */
function wireModel(p: TurnPick, claudeProvider: Provider): string {
  if (p.provider !== 'anthropic') return p.model
  const t = tierOf(p.model)
  return (t && MODEL_IDS[claudeProvider][t]) || p.model
}

/** The network's own code for a failed request (ENOTFOUND, ECONNREFUSED), in brackets; nothing when there is none. */
function codeOf(err: unknown): string {
  const e = err as { code?: unknown; cause?: { code?: unknown } } | null
  const code = e?.cause?.code ?? e?.code
  return typeof code === 'string' && /^[A-Z][A-Z0-9_]{2,40}$/.test(code) ? ` (${code})` : ''
}

/** FNV-1a: a short in-memory key for a conversation, so its text is not kept as the key. */
function fnv(s: string): string {
  let h = 0x811c9dc5
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193) >>> 0
  return h.toString(36)
}

// Headers that describe one connection, not the request: not forwarded either way.
const HOP = new Set(['host', 'connection', 'keep-alive', 'proxy-authorization', 'proxy-authenticate', 'proxy-connection', 'te', 'trailer', 'transfer-encoding', 'upgrade', 'content-length', 'accept-encoding', 'origin', 'expect', 'x-modelmancer-parent'])
const HOP_BACK = new Set(['connection', 'keep-alive', 'transfer-encoding', 'content-length', 'content-encoding'])

export interface ProxyRequest {
  method: string
  path: string
  headers: Record<string, string | string[] | undefined>
  body: Uint8Array
}

export interface UpstreamResponse {
  status: number
  headers: Iterable<[string, string]>
  body: AsyncIterable<Uint8Array> | null
}

export type Upstream = (url: string, init: { method: string; headers: Record<string, string>; body: Uint8Array | undefined }) => Promise<UpstreamResponse>

export interface Sink {
  head(status: number, headers: Record<string, string>): void
  /** Writes a chunk; resolves when it may write the next one (back-pressure). */
  write(chunk: Uint8Array): Promise<void> | void
  end(): void
  /** True once the answer has started (headers sent). */
  readonly started: boolean
  /** True once the tool hung up (Esc): nothing is left to answer. */
  readonly gone?: boolean
  /** Drops the connection (a stream broke halfway). */
  fail(): void
}

export interface Proxy {
  handle(req: ProxyRequest, send: Upstream, out: Sink): Promise<void>
  /** Receipts for the tasks still open (at shutdown). */
  flush(): void
  /** Where an add-on hands over team rules (adapters/addon.ts): in memory; effort floors and the team's model per kind of work. */
  readonly policy: PolicyHolder
}

const encoder = new TextEncoder()
const json = (s: string) => encoder.encode(s)
/** Ends a helper request's setup in handle's try block (not an error). */
const HELPER = Symbol('helper')

/** The request's own headers, as they are forwarded: without the connection's, no compression. */
function forwardHeaders(req: ProxyRequest): Record<string, string> {
  const headers: Record<string, string> = {}
  for (const [k, v] of Object.entries(req.headers)) if (!HOP.has(k.toLowerCase()) && typeof v === 'string') headers[k.toLowerCase()] = v
  headers['accept-encoding'] = 'identity'
  return headers
}

/**
 * The second opinion's one request, sent where the tool's own request goes with its headers (its key
 * stays the tool's): at most 2.5 seconds and 64 KB of answer; any failure is null (the rules stand).
 */
async function opinionVia(send: Upstream, provider: ProviderId, ask: OpinionAsk, base: string, headers: Record<string, string>): Promise<Opinion | null> {
  const req = opinionRequest(provider, ask, { base, headers })
  if (!req) return null
  let timer: unknown
  const call = (async () => {
    const up = await send(req.url, { method: 'POST', headers: { ...req.headers, 'accept-encoding': 'identity' }, body: encoder.encode(req.body) })
    if (up.status < 200 || up.status >= 300 || !up.body) return null
    const parts: Uint8Array[] = []
    let size = 0
    for await (const chunk of up.body) {
      size += chunk.length
      if (size > 64_000) return null
      parts.push(chunk)
    }
    const all = new Uint8Array(size)
    let at = 0
    for (const p of parts) {
      all.set(p, at)
      at += p.length
    }
    const answer = opinionReply(provider, JSON.parse(new TextDecoder().decode(all)))
    return answer ? parseOpinion(answer) : null
  })().catch(() => null)
  const late = new Promise<null>((r) => {
    timer = later(() => r(null), 2500)
  })
  try {
    return await Promise.race([call, late])
  } finally {
    cancel(timer)
  }
}

/**
 * The proxy's behaviour. `onReceipt` gets each finished task in the plugin's receipt shape (tagged
 * with tool "proxy" and the provider); `onRecord` gets each outcome it can teach (adapters/engine.ts);
 * `outcomes` reads what was recorded, so each provider's pick learns from it; `learned` and
 * `updateLearned` keep Claude picks' start shifts, learned as in Claude Code; `log` gets one line
 * per request (labels and numbers, never prompt text, keys or headers).
 */
export function createProxy(o: ProxyOptions, repo: RepoFacts, hooks: { log: (line: string) => void; onReceipt: (r: Receipt) => void; onRecord?: (r: OutcomeRecord) => void; outcomes?: () => ProviderOutcomes | null; learned?: () => Learned | null; updateLearned?: (f: (l: Learned) => Learned | null) => void; ranges?: (provider: ProviderId) => RangeCals | null; updateRanges?: (provider: ProviderId, f: (r: RangeCals) => RangeCals | null) => void; onLesson?: (l: Lesson) => void; /** The command line's sharing answer, for an add-on (adapters/addon.ts shareAnswer). */ shareAnswer?: () => 'yes' | 'no' | 'unasked'; freshNudge?: () => NudgeMemory | null; keepFreshNudge?: (m: NudgeMemory) => void; recent?: () => WorkRef[] | null; addRecent?: (ref: WorkRef) => void; dropRecent?: (ref: WorkRef) => void; now?: () => number }): Proxy {
  const now = hooks.now ?? (() => Date.now())
  const claudeProvider = providerFrom({ baseUrl: o.upstream.anthropic })
  // A request that leaves the model to ModelMancer (it asks for "modelmancer") runs on the picks even
  // while the proxy only watches: no API has a model of that name. Only that request: a tool's other
  // ones keep their own model.
  const modeFor = (requested: string | null): ProxyOptions['mode'] => (requested?.toLowerCase() === SENTINEL ? 'on' : o.mode)
  // Per conversation, whether every request of its task so far ran on the picks: only such a task says something about them.
  const ranOnPicks = new Map<string, { task: number; all: boolean }>()
  // Team rules from an add-on: effort floors, the team's model per kind of work, and path rules on the files the tool changes (read from its tool calls).
  const policy = policyHolder({ shareAnswer: hooks.shareAnswer })
  const settingsFor = (provider: ProviderId, mode: ProxyOptions['mode'] = o.mode): Settings => ({ tool: 'proxy', provider, mode, floor: o.floor, effort: o.effort, fable: o.fable, repo, outcomes: safeOutcomes(), only: null, policy: policy.get(), ...learningOf(policy.learning), learned: provider === 'anthropic' ? safeLearned() : null, ranges: safeRanges(provider), stretch: o.stretch ?? 'auto', trials: o.trials ?? 'on', recent: safeRecent() })
  const safeRecent = () => {
    try {
      return hooks.recent?.() ?? null
    } catch {
      return null
    }
  }
  const safeOutcomes = () => {
    try {
      return hooks.outcomes?.() ?? null
    } catch {
      return null
    }
  }
  const safeLearned = () => {
    try {
      return hooks.learned?.() ?? null
    } catch {
      return null
    }
  }
  const safeRanges = (provider: ProviderId) => {
    try {
      return hooks.ranges?.(provider) ?? null
    } catch {
      return null
    }
  }
  const conversations = new Map<string, Conversation>()

  const finish = (f: Finished | null, key: string) => {
    if (!f) return
    try {
      const ran = ranOnPicks.get(key)
      const st = settingsFor(f.task.pick.provider, ran?.task === f.task.id ? (ran.all ? 'on' : 'observe') : o.mode)
      const { receipt, record } = finishedRecords(f, st, now())
      // In observe mode, or in a conversation that stepped back to observing, the tool's own model ran.
      const on = st.mode === 'on' && !f.task.observed
      // Tools behind the proxy call the API with their own key: billed per token.
      if (receipt) hooks.onReceipt({ ...receipt, provider: receipt.provider === 'anthropic' ? claudeProvider : receipt.provider, billing: 'api', ...(on ? {} : { observe: true }) } as Receipt)
      // Then nothing is taught about the pick.
      if (record && on) hooks.onRecord?.(record)
      // A Claude pick: its start learns as in Claude Code.
      if (on && hooks.updateLearned) hooks.updateLearned((l) => learnFinished(f, receipt, st, l, now()))
      // The cost ranges learn how the estimate compared with what the task used, as Claude Code's do.
      if (on && hooks.updateRanges) hooks.updateRanges(f.task.pick.provider, (r) => learnRanges(receipt, r))
      // A Claude task's lesson, for ModelMancer Pro's learner (lessons.jsonl), as in Claude Code.
      const lesson = on && hooks.onLesson ? lessonFor(f, receipt, st) : null
      if (lesson) hooks.onLesson!(lesson)
      // Its files, to notice when they need fixing again (rework), as Claude Code keeps its recent tasks.
      const ref = on ? workRef(f, st, now()) : null
      if (ref) hooks.addRecent?.(ref)
    } catch {
      hooks.log('modelmancer proxy: could not write a receipt')
    }
  }

  const conversationFor = (key: string, provider: ProviderId): Conversation => {
    const c = conversations.get(key) ?? newConversation(provider)
    conversations.delete(key)
    conversations.set(key, c) // most recently used last
    if (conversations.size > MAX_CONVERSATIONS) {
      const [oldKey, old] = conversations.entries().next().value as [string, Conversation]
      finish(finishOpen(old).finished, oldKey)
      conversations.delete(oldKey)
      ranOnPicks.delete(oldKey)
    }
    return c
  }

  // Tool calls already handled, per conversation (their ids): each request repeats the history.
  const handled = new Map<string, Set<string>>()
  /**
   * What the tool did since the last request (its calls and their results in the history), as Claude
   * Code's PostToolUse hook reads it: commands and checks, to-do lists, changed files and their risk,
   * rework, and in the main conversation read streaks and huge outputs. The pick follows (carryOn).
   */
  const applyTools = (key: string, provider: ProviderId, events: ToolEvent[], main: boolean) => {
    if (!events.length) return
    let ids = handled.get(key)
    if (!ids) {
      ids = new Set()
      handled.set(key, ids)
      if (handled.size > MAX_CONVERSATIONS * 2) handled.delete(handled.keys().next().value!)
    }
    const fresh = events.filter((e) => !ids!.has(e.id))
    for (const e of fresh) ids.add(e.id)
    while (ids.size > 1000) ids.delete(ids.values().next().value!)
    let c = conversations.get(key)
    if (!fresh.length || !c?.task) return
    const st = settingsFor(provider)
    const at = now()
    for (const e of fresh) {
      if (e.kind === 'shell') c = onCommand(c, e.command!, e.failed, st, e.output, at, o.cwd)
      else if (e.kind === 'plan' && !e.failed) c = onPlanList(c, e.plan, st, at)
      else if (e.kind === 'file' && !e.failed) for (const f of e.files!) c = onFileChanged(c, f, o.cwd, st, at)
      if (main) c = onMainTool(c, { readOnly: e.readOnly, chars: e.chars, ...(e.kind === 'shell' ? { command: e.command } : {}) }, st, at)
      // A finished task whose files needed fixing again: counted once (engine.ts takeRework), as in Claude Code.
      const rw = takeRework(c, at)
      if (rw.rework) {
        c = rw.conversation
        try {
          if (rw.record) hooks.onRecord?.(rw.record)
          if (rw.lesson) hooks.onLesson?.(rw.lesson)
          const ref = rw.rework
          hooks.updateLearned?.((l) => learnRework(ref, l, at))
          hooks.dropRecent?.(ref)
          if (rw.note) hooks.log(rw.note)
        } catch {
          // at worst it is not counted
        }
      }
    }
    conversations.set(key, c)
  }

  // Helper threads' picks (x-modelmancer-parent), made once per thread; at most 200 kept.
  const helperPicks = new Map<string, TurnPick | null>()
  async function handle(req: ProxyRequest, send: Upstream, out: Sink): Promise<void> {
    const started = now()
    const header = (k: string) => {
      const v = req.headers[k]
      return typeof v === 'string' ? v : undefined
    }
    // Only local tools: a browser page (Origin) or another host name (DNS rebinding) is refused.
    const host = (header('host') ?? '').replace(/:\d+$/, '').replace(/^\[|\]$/g, '')
    if (header('origin') || !isLoopback(host)) {
      out.head(403, { 'content-type': 'application/json' })
      await out.write(json('{"error":{"message":"modelmancer proxy: local tools only"}}'))
      out.end()
      return
    }
    // Only a path is appended to the upstream address: an absolute or other request target is refused.
    if (!req.path.startsWith('/')) {
      out.head(400, { 'content-type': 'application/json' })
      await out.write(json('{"error":{"message":"modelmancer proxy: the request target must be a path"}}'))
      out.end()
      return
    }
    const shape = shapeOf(req.method, req.path)
    let body = req.body
    let path = req.path
    let pick: TurnPick | null = null
    let wire: string | null = null
    let requested: string | null = null
    let family: Family | null = null
    let newTask = false
    let conv: { key: string; taskId: number | null; helper?: true } | null = null
    let observing = o.mode === 'observe'
    let mode = o.mode
    let answered: string | null = null
    try {
      const parsed = shape && body.length ? (JSON.parse(new TextDecoder().decode(body)) as Record<string, unknown>) : null
      // Gemini names the model in the path, the other APIs in the body.
      requested = shape === 'gemini-generate' ? geminiModelOf(req.path) : parsed && typeof parsed.model === 'string' ? parsed.model : null
      family = parsed ? familyOf(shape!, requested) : null
      mode = modeFor(requested)
      if (shape && parsed && family) {
        const provider = PROVIDER_OF[family]
        const sid = header('session_id') ?? header('x-session-id') ?? header('conversation_id')
        const first = firstUserText(shape, parsed)
        // A helper's request, marked by the tool or a wrapper with its parent session's id
        // (x-modelmancer-parent): the helper's own pick, as Claude Code gives a subagent one, its usage
        // counted to the parent's task. Helpers are not guessed from their prompts: no signal holds
        // across tools (a compacted conversation looks like a new helper).
        const parentSid = header('x-modelmancer-parent')
        if (parentSid) {
          const parentKey = `${family}:s${fnv(parentSid)}`
          // The helper's own tool calls count to the parent's task, as Claude Code's hooks see a subagent's.
          applyTools(parentKey, provider, toolEventsOf(shape, parsed), false)
          const hk = `${parentKey}:h${first ? fnv(first) : 'x'}`
          let hp = helperPicks.get(hk)
          if (hp === undefined) {
            const parentConv = conversationFor(parentKey, provider)
            hp = first ? helperPick(first, parentConv.pick?.model ?? null, settingsFor(provider, mode), parentConv.task?.kept ?? null) : null
            if (helperPicks.size >= 200) helperPicks.delete(helperPicks.keys().next().value!)
            helperPicks.set(hk, hp)
            if (parentConv.task) conversations.set(parentKey, onHelper(parentConv))
          }
          const parentNow = conversations.get(parentKey)
          conv = { key: parentKey, taskId: parentNow?.task?.id ?? null, helper: true }
          pick = hp
          observing = mode === 'observe' || !!parentNow?.observing
          if (pick) wire = wireModel(pick, claudeProvider)
          if (pick && wire && !observing) {
            body = encoder.encode(JSON.stringify(rewriteBody(shape, parsed, wire, pick.effort)))
            if (shape === 'gemini-generate') path = geminiPathWith(req.path, wire)
          }
          throw HELPER
        }
        const key = `${family}:${sid ? `s${fnv(sid)}` : first ? `t${fnv(first)}` : 'default'}`
        conversationFor(key, provider)
        applyTools(key, provider, toolEventsOf(shape, parsed), true)
        const conv0 = conversations.get(key)!
        const userText = lastUserText(shape, parsed)
        const st0 = { ...settingsFor(provider, mode), secondOpinion: !!o.secondOpinion }
        // A second opinion on a new task (off unless --second-opinion), before the pick.
        const ask = o.secondOpinion ? opinionAsk(conv0, userText, st0) : null
        const base = shape === 'anthropic-messages' ? o.upstream.anthropic : shape === 'gemini-generate' ? o.upstream.google : o.upstream.openai
        const wireProvider: ProviderId = shape === 'anthropic-messages' ? 'anthropic' : shape === 'gemini-generate' ? 'google' : 'openai'
        const opinion = ask && wireProvider === provider ? { opinion: await opinionVia(send, provider, ask, base, forwardHeaders(req)) } : null
        const r0 = onUserText(conv0, userText, opinion ? { ...st0, opinion } : st0, started)
        // The model and effort the tool asked for, at the task's first request: the person's own setting, for the receipt.
        const r = { ...r0, conversation: noteAsked(r0.conversation, requested, effortIn(shape, parsed)) }
        finish(r.finished, key)
        if (r.nudge) hooks.keepFreshNudge?.(r.nudge)
        // A correction of a Claude pick (a pin mid-task, m:wrong) teaches the vocabulary, as in Claude Code.
        if (r.teach && mode === 'on' && hooks.updateLearned) {
          const t = r.teach
          hooks.updateLearned((l) => learnVocabFrom(l, t.features, t.direction))
        }
        // The plugin's notes on this message (advice on a long conversation, a follow-up's step), in the log.
        const said = notesFor(r.conversation, r.pick)
        for (const line of said.notes) hooks.log(line)
        conversations.set(key, said.conversation)
        conv = { key, taskId: r.conversation.task?.id ?? null }
        if (conv.taskId !== null) {
          const ran = ranOnPicks.get(key)
          ranOnPicks.set(key, { task: conv.taskId, all: mode === 'on' && (ran?.task !== conv.taskId || ran.all) })
        }
        pick = r.pick
        newTask = r.newTask
        // A conversation whose picks were answered by other models only observes (onAnswered).
        observing = mode === 'observe' || !!said.conversation.observing
        if (pick) wire = wireModel(pick, claudeProvider)
        if (pick && wire && !observing) {
          body = encoder.encode(JSON.stringify(rewriteBody(shape, parsed, wire, pick.effort)))
          if (shape === 'gemini-generate') path = geminiPathWith(req.path, wire)
        }
      }
    } catch (err) {
      // A helper's request was set up above; anything else fails open: forward the request as it came.
      if (err !== HELPER) {
        body = req.body
        path = req.path
        pick = null
      }
    }

    const anthropic = shape === 'anthropic-messages' || (!shape && (!!header('x-api-key') || !!header('anthropic-version')))
    const google = shape === 'gemini-generate' || (!shape && (!!header('x-goog-api-key') || /^\/v1(beta|alpha)?\/(models|files|cachedContents)\b/.test(req.path.split('?')[0]!) && !header('authorization')))
    const headers = forwardHeaders(req)
    let status = 502
    let upstreamBase = ''
    let tokens: Tokens | null = null
    try {
      upstreamBase = anthropic ? o.upstream.anthropic : google ? o.upstream.google : o.upstream.openai
      const up = await send(upstreamBase + path, { method: req.method, headers, body: req.method === 'GET' || req.method === 'HEAD' ? undefined : body })
      status = up.status
      const back: Record<string, string> = {}
      let contentType = ''
      for (const [k, v] of up.headers) {
        if (k.toLowerCase() === 'content-type') contentType = v
        if (!HOP_BACK.has(k.toLowerCase())) back[k.toLowerCase()] = v
      }
      if (pick) {
        const est = estimateText(pick.estimate)
        back['x-modelmancer'] = `${observing ? 'would use ' : ''}${wire ?? pick.model} ${pick.effort}; ${pick.category}${est ? `; ${est}` : ''}`
      }
      out.head(up.status, back)
      const tap = contentType.includes('text/event-stream') ? new UsageTap() : null
      const kept: Uint8Array[] = []
      let keptSize = 0
      const decoder = new TextDecoder()
      if (up.body) {
        for await (const chunk of up.body) {
          // A character split across chunks decodes as U+FFFD: harmless, usage lines are ASCII numbers.
          if (tap) tap.push(decoder.decode(chunk))
          else if (shape && keptSize < 4 * 1024 * 1024) (kept.push(chunk), (keptSize += chunk.length))
          await out.write(chunk)
        }
      }
      out.end()
      if (tap) (tokens = tap.result()), (answered = tap.model)
      else if (shape) {
        const all = new Uint8Array(keptSize)
        let at = 0
        for (const k of kept) (all.set(k, at), (at += k.length))
        const text = new TextDecoder().decode(all)
        tokens = usageFromJson(text)
        answered = modelFromJson(text)
      }
    } catch (err) {
      // The tool hung up: no failure of the network, and nobody to tell.
      if (out.gone) (status = 499), out.fail()
      else if (!out.started) {
        out.head(502, { 'content-type': 'application/json' })
        const flag = anthropic ? '--anthropic-upstream' : google ? '--google-upstream' : '--openai-upstream'
        await out.write(json(JSON.stringify({ error: { message: `modelmancer proxy: could not reach ${upstreamBase || 'the upstream API'}${codeOf(err)}. Check the network, or point the proxy elsewhere with ${flag} <url>.` } })))
        out.end()
      } else out.fail()
    }
    // Usage counts toward the task this request belonged to. In observe mode the request ran on
    // the model the tool asked for.
    let latest = conv ? conversations.get(conv.key) : undefined
    // The model that answered a request ModelMancer set, as Claude Code checks it: a different one is
    // not picked again here, and after two this conversation only observes (engine.ts onAnswered).
    if (conv && !conv.helper && latest && pick && !observing && status < 300 && answered) {
      const st = settingsFor(latest.provider, mode)
      const said = notesFor(onAnswered(latest, pick.model, answered, st), null)
      for (const line of said.notes) hooks.log(line)
      latest = said.conversation
      conversations.set(conv.key, latest)
    }
    if (conv && family && latest?.task && latest.task.id === conv.taskId) {
      // Priced at the model that answered when the response names one of the table, else the one asked for.
      const named = answered && latest ? answeredModel(latest.provider, answered) : null
      const served = named ?? (!observing && pick ? pick.model : null) ?? servedModel(family, requested) ?? latest.task.pick.model
      // A helper's usage counts to the parent's task, not to its conversation's size.
      conversations.set(conv.key, onUsage(latest, served, tokens, !conv.helper, 1, now()))
    }
    hooks.log(logLine({ shape, requested, pick: pick ? { ...pick, model: wire ?? pick.model, category: workLabel(pick.category, pick.reasons) } : null, observe: observing, newTask, status, ms: now() - started, tokens }))
  }

  return {
    handle,
    policy,
    flush() {
      for (const [key, c] of conversations) finish(finishOpen(c).finished, key)
      conversations.clear()
    },
  }
}
