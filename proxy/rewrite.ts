// The proxy's decisions, without I/O: which API a request speaks, the person's newest words in it,
// the new model and effort written into the body, and the token usage read from a response
// (whole or streamed). The pick itself comes from the same engine and the same `route` the command
// uses (cli/route.ts); nothing here classifies on its own.
//
// Privacy: these functions read prompt text only to classify it, in memory. Nothing returned for
// logging or receipts contains prompt text, keys or headers.

import { kindOf, parseOverrides } from '../core/classify'
import { EFFORTS, type Effort, MODEL_IDS, PRICES, type Provider, type Tier, tierOf } from '../core/models'
import type { Receipt, Usage } from '../core/session'
import { DEFAULT_OPTIONS, type Options, type RepoFacts, route, type RouteResult } from '../cli/route'
import { OPENAI, vendorModel } from '../cli/vendors'
import { PROVIDER_TABLES } from '../core/providers'

export type Shape = 'anthropic-messages' | 'openai-chat' | 'openai-responses' | 'gemini-generate'

/** The sentinel model name a tool can be set to, meaning "let ModelMancer choose". */
export const SENTINEL = 'modelmancer'

/** Which API a request speaks, from its method and path (any prefix, such as /v1). */
export function shapeOf(method: string, path: string): Shape | null {
  if (method !== 'POST') return null
  const p = path.split('?')[0]!.replace(/\/+$/, '')
  if (/\/messages$/.test(p)) return 'anthropic-messages'
  if (/\/chat\/completions$/.test(p)) return 'openai-chat'
  if (/\/responses$/.test(p)) return 'openai-responses'
  // Gemini: POST …/models/{model}:generateContent or :streamGenerateContent (the model is in the path).
  if (GEMINI_PATH.test(p)) return 'gemini-generate'
  return null
}

const GEMINI_PATH = /\/models\/([\w.-]+):(generateContent|streamGenerateContent)$/

/** The model a Gemini request names in its path, or null. */
export function geminiModelOf(path: string): string | null {
  return GEMINI_PATH.exec(path.split('?')[0]!.replace(/\/+$/, ''))?.[1] ?? null
}

/** The same Gemini path with another model; the query (?alt=sse, ?key=…) is kept as it is. */
export function geminiPathWith(path: string, model: string): string {
  const q = path.indexOf('?')
  const head = q < 0 ? path : path.slice(0, q)
  return head.replace(/\/models\/[\w.-]+:(generateContent|streamGenerateContent)(\/*)$/, `/models/${model}:$1$2`) + (q < 0 ? '' : path.slice(q))
}

const MAX_TEXT = 64 * 1024

type Json = Record<string, unknown>
const isObj = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v)

/** The text parts of a message's content (string, or blocks of text / input_text). */
function textOf(content: unknown): string {
  if (typeof content === 'string') return content
  // Gemini: { parts: [{ text }, …] }
  if (isObj(content) && Array.isArray(content.parts)) return content.parts.filter((b): b is Json => isObj(b) && typeof b.text === 'string' && b.thought !== true).map((b) => b.text as string).join('\n')
  if (!Array.isArray(content)) return ''
  return content
    .filter((b): b is Json => isObj(b) && (b.type === 'text' || b.type === 'input_text') && typeof b.text === 'string')
    .map((b) => b.text as string)
    .join('\n')
}

/**
 * The person's newest words: the last message, when it is theirs and has text. Null when the
 * request continues a turn (tool results, function call output): the pick then stays as it was,
 * which keeps the prompt cache warm.
 */
export function lastUserText(shape: Shape, body: unknown): string | null {
  if (!isObj(body)) return null
  let last: unknown
  if (shape === 'gemini-generate') {
    if (!Array.isArray(body.contents)) return null
    last = body.contents[body.contents.length - 1]
    // A user turn that only carries function responses continues the model's turn.
    if (!isObj(last) || (last.role !== undefined && last.role !== 'user') || !Array.isArray(last.parts) || last.parts.some((b) => isObj(b) && 'functionResponse' in b)) return null
    const text = textOf(last).trim()
    return text ? text.slice(0, MAX_TEXT) : null
  }
  if (shape === 'openai-responses') {
    if (typeof body.input === 'string') return body.input.slice(0, MAX_TEXT) || null
    if (!Array.isArray(body.input)) return null
    last = body.input[body.input.length - 1]
    if (!isObj(last) || (last.type !== undefined && last.type !== 'message') || last.role !== 'user') return null
  } else {
    if (!Array.isArray(body.messages)) return null
    last = body.messages[body.messages.length - 1]
    if (!isObj(last) || last.role !== 'user') return null
    // Anthropic: a user turn that only carries tool results continues the assistant's turn.
    if (shape === 'anthropic-messages' && Array.isArray(last.content) && last.content.some((b) => isObj(b) && b.type === 'tool_result')) return null
  }
  const text = textOf((last as Json).content).trim()
  return text ? text.slice(0, MAX_TEXT) : null
}

/** The first user words of the conversation: with the system prompt, identifies it in memory. */
export function firstUserText(shape: Shape, body: unknown): string | null {
  if (!isObj(body)) return null
  if (shape === 'gemini-generate') {
    if (!Array.isArray(body.contents)) return null
    const first = body.contents.find((m) => isObj(m) && (m.role === undefined || m.role === 'user') && textOf(m).trim())
    return first ? textOf(first).slice(0, 4096) : null
  }
  const items = shape === 'openai-responses' ? (typeof body.input === 'string' ? [{ role: 'user', content: body.input }] : body.input) : body.messages
  if (!Array.isArray(items)) return null
  const first = items.find((m) => isObj(m) && m.role === 'user' && textOf(m.content).trim())
  return first ? textOf((first as Json).content).slice(0, 4096) : null
}

/** Whose models a request asks for, or null when it names a model ModelMancer does not route. */
export function familyOf(shape: Shape, model: unknown): Family | null {
  if (typeof model !== 'string') return null
  const m = model.toLowerCase()
  if (shape === 'gemini-generate') return m === SENTINEL || PROVIDER_TABLES.google.models.some((x) => x.id === m) ? 'google' : null
  if (m === SENTINEL) return shape === 'anthropic-messages' ? 'claude' : 'openai'
  if (shape === 'anthropic-messages') return tierOf(m) ? 'claude' : null
  const ids = Object.values(OPENAI).map((v) => v!.id)
  return ids.includes(m) || /^gpt-6([.-]|$)/.test(m) ? 'openai' : null
}

/** Whose models: Claude, OpenAI's or Google's. */
export type Family = 'claude' | 'openai' | 'google'

/** A copy of the body with the model and effort written in the field each API uses. */
/** The effort the tool asked for in a request body (each API's own field), or null when it names none. */
export function effortIn(shape: Shape, body: Json): Effort | null {
  const gc = isObj(body.generationConfig) && isObj(body.generationConfig.thinkingConfig) ? body.generationConfig.thinkingConfig : null
  const v = shape === 'gemini-generate' ? gc?.thinkingLevel : shape === 'anthropic-messages' ? (isObj(body.output_config) ? body.output_config.effort : null) : shape === 'openai-chat' ? body.reasoning_effort : isObj(body.reasoning) ? body.reasoning.effort : null
  const e = typeof v === 'string' ? v.toLowerCase() : null
  return e && (EFFORTS as readonly string[]).includes(e) ? (e as Effort) : null
}

export function rewriteBody(shape: Shape, body: Json, model: string, effort: Effort): Json {
  if (shape === 'gemini-generate') {
    // The model is in the path (geminiPathWith). Thinking: generationConfig.thinkingConfig.thinkingLevel,
    // an upper-case enum in the REST reference; a thinkingBudget the tool sent is dropped so only the level applies.
    const gc = isObj(body.generationConfig) ? body.generationConfig : {}
    const { thinkingBudget: _drop, ...tc } = isObj(gc.thinkingConfig) ? gc.thinkingConfig : ({} as Json)
    return { ...body, generationConfig: { ...gc, thinkingConfig: { ...tc, thinkingLevel: effort.toUpperCase() } } }
  }
  const out: Json = { ...body, model }
  if (shape === 'anthropic-messages') out.output_config = { ...(isObj(body.output_config) ? body.output_config : {}), effort }
  else if (shape === 'openai-chat') out.reasoning_effort = effort
  else out.reasoning = { ...(isObj(body.reasoning) ? body.reasoning : {}), effort }
  return out
}

// ---------------------------------------------------------------------------------------------
// Conversations: one pick per task, kept for the turns that follow it.

export interface Pick {
  tier: Tier
  effort: Effort
  model: string
  category: string
  size: RouteResult['size']
  reasons: string[]
  estimate: [number, number] | null
}

export interface Conversation {
  family: 'claude' | 'openai'
  lastText: string | null
  pinTier: Tier | null
  pinEffort: Effort | null
  off: boolean
  pick: Pick | null
  task: { id: number; startedAt: number; usage: Usage; pick: Pick } | null
}

export const newConversation = (family: 'claude' | 'openai'): Conversation => ({ family, lastText: null, pinTier: null, pinEffort: null, off: false, pick: null, task: null })

export interface Settings {
  floor: Tier
  effort: Effort | null
  fable: Options['fable']
  /** Who serves Claude models upstream (model ids differ on gateways). */
  provider: Provider
  repo: RepoFacts
}

const zero = (): Usage => ({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0, usd: 0, requests: 0 })

function pickFor(text: string, family: 'claude' | 'openai', st: Settings, now: number): Pick | null {
  const o: Options = { ...DEFAULT_OPTIONS, floor: st.floor, effort: st.effort, fable: st.fable, provider: st.provider, vendor: family, repo: false }
  const r = route(text, o, st.repo, null, now)
  if (!r.model) return null
  return { tier: r.tier, effort: r.effort, model: r.model, category: r.category, size: r.size, reasons: r.reasons.slice(0, 3), estimate: r.estimate.usd }
}

/** A pinned model or effort (typed as m:opus, m:high), mapped to the family's ids. */
function pinned(p: Pick, c: Conversation, st: Settings): Pick {
  let { tier, model, effort } = p
  if (c.pinTier) {
    const id = c.family === 'openai' ? vendorModel('openai', c.pinTier)?.id : MODEL_IDS[st.provider][c.pinTier]
    if (id) (tier = c.pinTier), (model = id)
  }
  if (c.pinEffort) effort = c.pinEffort
  return { ...p, tier, model, effort }
}

export interface Step {
  conversation: Conversation
  /** The pick for this request, or null to pass it on unchanged. */
  pick: Pick | null
  /** A task that ended with this request (a new one began). */
  finished: { id: number; startedAt: number; usage: Usage; pick: Pick } | null
  newTask: boolean
}

/**
 * One request in a conversation. New words from the person: overrides (m:opus, m:auto, m:off),
 * then a new task gets a new pick from the engine; a follow-up, an approval or tool results keep
 * the current one (models change at task boundaries, as in the plugin).
 */
export function step(c0: Conversation, text: string | null, st: Settings, nextId: () => number, now: number): Step {
  let c = { ...c0 }
  let finished: Step['finished'] = null
  let newTask = false
  if (text !== null && text !== c.lastText) {
    c.lastText = text
    const { overrides, rest } = parseOverrides(text)
    for (const o of overrides) {
      if (o.kind === 'tier') c.pinTier = o.tier
      else if (o.kind === 'effort') c.pinEffort = o.effort
      else if (o.kind === 'auto') (c.pinTier = null), (c.pinEffort = null), (c.off = false)
      else if (o.kind === 'off') c.off = true
      else if (o.kind === 'on' || o.kind === 'observe') c.off = false
    }
    const words = rest.trim()
    if (words && (!c.pick || kindOf(words) === 'new-task')) {
      const p = pickFor(words, c.family, st, now)
      if (p) {
        if (c.task) finished = c.task
        c.pick = p
        c.task = { id: nextId(), startedAt: now, usage: zero(), pick: p }
        newTask = true
      }
    }
  }
  const pick = c.off || !c.pick ? null : pinned(c.pick, c, st)
  return { conversation: c, pick, finished, newTask }
}

// ---------------------------------------------------------------------------------------------
// Usage: from a JSON response or a stream of server-sent events. Only numbers are kept.

export interface Tokens {
  input: number
  output: number
  cacheRead: number
  cacheWrite: number
  /** Of the cache writes, the ones kept for an hour (Anthropic). */
  cacheWrite1h?: number
}

const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : 0)

/** Token counts from one usage object, whichever API it came from. */
export function tokensOf(u: unknown): Tokens | null {
  if (!isObj(u)) return null
  if ('prompt_tokens' in u || 'completion_tokens' in u) {
    const cached = num(isObj(u.prompt_tokens_details) ? u.prompt_tokens_details.cached_tokens : 0)
    return { input: Math.max(0, num(u.prompt_tokens) - cached), output: num(u.completion_tokens), cacheRead: cached, cacheWrite: 0 }
  }
  if ('input_tokens_details' in u) {
    const cached = num(isObj(u.input_tokens_details) ? u.input_tokens_details.cached_tokens : 0)
    return { input: Math.max(0, num(u.input_tokens) - cached), output: num(u.output_tokens), cacheRead: cached, cacheWrite: 0 }
  }
  // Gemini usageMetadata: promptTokenCount includes cached tokens; thinking tokens are billed as output.
  if ('promptTokenCount' in u || 'candidatesTokenCount' in u) {
    const cached = num(u.cachedContentTokenCount)
    return { input: Math.max(0, num(u.promptTokenCount) - cached), output: num(u.candidatesTokenCount) + num(u.thoughtsTokenCount), cacheRead: cached, cacheWrite: 0 }
  }
  if ('input_tokens' in u || 'output_tokens' in u) {
    // Anthropic says how many of the writes are kept for an hour (priced at 2x, not 1.25x).
    // None of them is said too: the cache then lives five minutes (core/session.ts writtenTtl).
    const hour = isObj(u.cache_creation) && typeof u.cache_creation.ephemeral_1h_input_tokens === 'number' ? num(u.cache_creation.ephemeral_1h_input_tokens) : undefined
    return { input: num(u.input_tokens), output: num(u.output_tokens), cacheRead: num(u.cache_read_input_tokens), cacheWrite: num(u.cache_creation_input_tokens), ...(hour !== undefined ? { cacheWrite1h: hour } : {}) }
  }
  return null
}

const usageIn = (o: unknown): unknown => (isObj(o) ? (o.usage ?? o.usageMetadata ?? (isObj(o.message) ? o.message.usage : undefined) ?? (isObj(o.response) ? o.response.usage : undefined)) : undefined)

/** The model a response names (OpenAI and Anthropic `model`, a stream's message or response, Gemini `modelVersion`). */
const modelIn = (o: unknown): string | null => {
  if (!isObj(o)) return null
  const m = o.model ?? o.modelVersion ?? (isObj(o.message) ? o.message.model : undefined) ?? (isObj(o.response) ? o.response.model : undefined)
  return typeof m === 'string' && m.length <= 200 ? m : null
}

/** The model named in a whole (non-streamed) JSON response body, or null. */
export function modelFromJson(text: string): string | null {
  try {
    return modelIn(JSON.parse(text))
  } catch {
    return null
  }
}

/** Usage from a whole (non-streamed) JSON response body. */
export function usageFromJson(text: string): Tokens | null {
  try {
    return tokensOf(usageIn(JSON.parse(text)))
  } catch {
    return null
  }
}

/**
 * Reads usage from a server-sent event stream as it passes, without holding it: only the current
 * incomplete line is buffered, and only lines that mention usage are parsed. Counts are merged by
 * maximum (Anthropic sends input counts at the start and the final output count at the end).
 */
export class UsageTap {
  private rest = ''
  private seen: Tokens | null = null
  /** The first model the stream names (the model that answered), or null. */
  model: string | null = null
  push(chunk: string): void {
    const lines = (this.rest + chunk).split('\n')
    this.rest = (lines.pop() ?? '').slice(-1_000_000)
    for (const line of lines) {
      const wantModel = !this.model && line.includes('"model')
      if (!line.startsWith('data:') || !(line.includes('"usage"') || line.includes('"usageMetadata"') || wantModel)) continue
      try {
        const o = JSON.parse(line.slice(5))
        if (wantModel) this.model = modelIn(o)
        const t = tokensOf(usageIn(o))
        if (t) this.seen = this.seen ? { input: Math.max(this.seen.input, t.input), output: Math.max(this.seen.output, t.output), cacheRead: Math.max(this.seen.cacheRead, t.cacheRead), cacheWrite: Math.max(this.seen.cacheWrite, t.cacheWrite), ...((this.seen.cacheWrite1h ?? t.cacheWrite1h) !== undefined ? { cacheWrite1h: Math.max(this.seen.cacheWrite1h ?? 0, t.cacheWrite1h ?? 0) } : {}) } : t
      } catch {
        // not JSON: ignore
      }
    }
  }
  result(): Tokens | null {
    if (this.rest) this.push('\n')
    return this.seen
  }
}

/** USD at list prices for the model that served the request. */
export function costOf(family: 'claude' | 'openai', tier: Tier, t: Tokens): number {
  if (family === 'openai') {
    const p = vendorModel('openai', tier)?.price
    if (!p) return 0
    return (t.input * p.input + t.cacheWrite * p.input + t.cacheRead * p.cachedInput + t.output * p.output) / 1e6
  }
  const p = PRICES[tier]
  return (t.input * p.input + t.cacheWrite * p.cacheWrite5m + t.cacheRead * p.cacheRead + t.output * p.output) / 1e6
}

export function addUsage(u: Usage, t: Tokens | null, usd: number): Usage {
  return { input: u.input + (t?.input ?? 0), output: u.output + (t?.output ?? 0), cacheRead: u.cacheRead + (t?.cacheRead ?? 0), cacheWrite: u.cacheWrite + (t?.cacheWrite ?? 0), usd: u.usd + usd, requests: u.requests + 1 }
}

/** A finished task as a receipt, in the plugin's shape. No prompt text. */
export function receiptOf(task: NonNullable<Conversation['task']>, st: Settings, family: 'claude' | 'openai', endedAt: number): Receipt {
  const p = task.pick
  return {
    id: task.id,
    category: p.category as Receipt['category'],
    reasons: p.reasons,
    // OpenAI work names its own model (gpt-...); Claude work keeps the tier, as the plugin's receipts do.
    chosen: family === 'openai' ? `${p.model} ${p.effort}` : `${p.tier} ${p.effort}`,
    rival: null,
    usage: task.usage,
    escalations: 0,
    outcome: 'unknown',
    quotaUsed: null,
    startedAt: task.startedAt,
    endedAt,
    repo: st.repo.name,
    baselineUsd: task.usage.usd,
    baseline: `${st.floor} ${st.effort ?? 'medium'}`,
    size: p.size,
    files: 0,
    planSteps: null,
    predictedUsd: p.estimate,
    provider: family === 'openai' ? 'openai' : st.provider,
    // Tools behind the proxy call the API with their own key: billed per token.
    billing: 'api',
  }
}

/** The API shapes as people know them, for the log. */
const SHAPE_WORDS: Record<string, string> = { 'openai-chat': 'OpenAI chat', 'openai-responses': 'OpenAI responses', 'anthropic-messages': 'Anthropic messages', 'gemini-generate': 'Gemini' }

/** The one log line per request: labels and numbers only, never prompt text, keys or headers. */
export function logLine(f: { shape: Shape | null; requested: string | null; pick: { model: string; effort: Effort; category: string; size: string } | null; observe: boolean; newTask: boolean; status: number; ms: number; tokens: Tokens | null }): string {
  const safe = (s: string | null) => (s ?? '-').replace(/[^\w.:-]/g, '').slice(0, 40) || '-'
  const label = (s: string) => s.replace(/[^\w .:()-]/g, '').slice(0, 60)
  const what = f.pick ? `${f.observe ? 'would use' : 'using'} ${safe(f.pick.model)} ${f.pick.effort}${f.newTask ? ` (new task: ${label(f.pick.category)}, ${label(f.pick.size)})` : ''}` : 'left as asked'
  const tok = f.tokens ? ` · tokens: ${f.tokens.input + f.tokens.cacheRead + f.tokens.cacheWrite} in, ${f.tokens.output} out` : ''
  return `${f.shape ? SHAPE_WORDS[f.shape] ?? f.shape : 'other'} request for ${safe(f.requested)}: ${what} · status ${f.status} · ${f.ms} ms${tok}`
}
