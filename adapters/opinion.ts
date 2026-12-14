// The second opinion's one call (core/second.ts), for OpenCode, Gemini CLI and the proxy. OFF by
// default, as in Claude Code: on with MODELMANCER_SECOND_OPINION=on (the proxy: --second-opinion).
//
// For a new task the rules are unsure of (engine.ts opinionAsk), a small model of the provider the
// person already uses is asked what kind of work it is. Sent: the person's own words of that request
// (at most 1,500 characters) and the fixed classifying instruction; nothing else, nothing kept. At
// most 2.5 seconds; any failure (no key, an error, a refusal, an answer that does not parse) leaves
// the rules' answer. Its answer can only raise care (core/second.ts merge).
//
// The key: OpenCode, Gemini CLI and modelmancer route read the provider's key from the environment
// (ANTHROPIC_API_KEY, OPENAI_API_KEY, GEMINI_API_KEY or GOOGLE_API_KEY, XAI_API_KEY, MISTRAL_API_KEY,
// DEEPSEEK_API_KEY, DASHSCOPE_API_KEY; base URLs from ANTHROPIC_BASE_URL, OPENAI_BASE_URL and
// DASHSCOPE_BASE_URL, whose host depends on the account's region); without one there is no call. The
// proxy sends the call where the tool's own request goes, with that request's own headers.
//
// Each provider at its least thinking, so a one-line answer comes quickly: Claude and DeepSeek with
// thinking off, Qwen with enable_thinking false, Mistral Large 4 at low effort (it accepts no less),
// xAI through its Responses API at low effort (Grok 4.7's reasoning cannot be turned off; xAI calls
// its Chat Completions legacy). Plain HTTP on purpose: the plugin carries no dependencies.

import { cancel, later } from './timers'
import { parseOpinion, type Opinion } from '../core/second'
import type { ProviderId } from '../core/providers'
import type { OpinionAsk } from './engine'

/** Where the call goes and how it is signed. `headers` (the proxy) replace the key's own. */
export interface OpinionAuth {
  base: string
  key?: string
  headers?: Record<string, string>
}

export type OpinionFetch = (url: string, init: { method: string; headers: Record<string, string>; body: string; signal: AbortSignal }) => Promise<{ ok: boolean; json(): Promise<unknown> }>

const DEFAULT_BASE: Record<ProviderId, string> = { anthropic: 'https://api.anthropic.com', openai: 'https://api.openai.com', google: 'https://generativelanguage.googleapis.com', xai: 'https://api.x.ai', mistral: 'https://api.mistral.ai', deepseek: 'https://api.deepseek.com', qwen: 'https://dashscope-intl.aliyuncs.com/compatible-mode' }

/** The provider's key from the environment, or null (no call then). */
export function envAuth(provider: ProviderId, env: Record<string, string | undefined>): OpinionAuth | null {
  const base = (v: string | undefined) => (v && /^https?:\/\/[^\s?#]+$/.test(v) ? v.replace(/\/+$/, '') : null)
  if (provider === 'anthropic' && env.ANTHROPIC_API_KEY) return { base: base(env.ANTHROPIC_BASE_URL) ?? DEFAULT_BASE.anthropic!, key: env.ANTHROPIC_API_KEY }
  if (provider === 'openai' && env.OPENAI_API_KEY) return { base: base(env.OPENAI_BASE_URL)?.replace(/\/v1$/, '') ?? DEFAULT_BASE.openai!, key: env.OPENAI_API_KEY }
  const g = env.GEMINI_API_KEY || env.GOOGLE_API_KEY
  if (provider === 'google' && g) return { base: DEFAULT_BASE.google, key: g }
  if (provider === 'xai' && env.XAI_API_KEY) return { base: DEFAULT_BASE.xai, key: env.XAI_API_KEY }
  if (provider === 'mistral' && env.MISTRAL_API_KEY) return { base: DEFAULT_BASE.mistral, key: env.MISTRAL_API_KEY }
  if (provider === 'deepseek' && env.DEEPSEEK_API_KEY) return { base: DEFAULT_BASE.deepseek, key: env.DEEPSEEK_API_KEY }
  if (provider === 'qwen' && env.DASHSCOPE_API_KEY) return { base: base(env.DASHSCOPE_BASE_URL)?.replace(/\/v1$/, '') ?? DEFAULT_BASE.qwen, key: env.DASHSCOPE_API_KEY }
  return null
}

/** The request for a provider, or null where none is built. */
export function opinionRequest(provider: ProviderId, ask: OpinionAsk, auth: OpinionAuth): { url: string; headers: Record<string, string>; body: string } | null {
  const json = { 'content-type': 'application/json' }
  if (provider === 'anthropic') {
    // Thinking off at low effort: a one-line classification (Claude Haiku 5.5 accepts it at high or below).
    const headers = auth.headers ?? { 'x-api-key': auth.key ?? '', 'anthropic-version': '2023-06-01' }
    return { url: `${auth.base}/v1/messages`, headers: { ...headers, ...json }, body: JSON.stringify({ model: ask.model, max_tokens: 60, system: ask.system, messages: [{ role: 'user', content: ask.prompt }], thinking: { type: 'disabled' }, output_config: { effort: 'low' } }) }
  }
  if (provider === 'openai') {
    const headers = auth.headers ?? { authorization: `Bearer ${auth.key ?? ''}` }
    return { url: `${auth.base}/v1/chat/completions`, headers: { ...headers, ...json }, body: JSON.stringify({ model: ask.model, max_completion_tokens: 300, messages: [{ role: 'system', content: ask.system }, { role: 'user', content: ask.prompt }] }) }
  }
  const bearer = { authorization: `Bearer ${auth.key ?? ''}`, ...json }
  const messages = [{ role: 'system', content: ask.system }, { role: 'user', content: ask.prompt }]
  // xAI: the Responses API, reasoning at its lowest (it cannot be turned off on Grok 4.7).
  if (provider === 'xai') return { url: `${auth.base}/v1/responses`, headers: bearer, body: JSON.stringify({ model: ask.model, instructions: ask.system, input: ask.prompt, reasoning: { effort: 'low' }, max_output_tokens: 2000 }) }
  // Mistral Large 4: low is its least reasoning (none is refused).
  if (provider === 'mistral') return { url: `${auth.base}/v1/chat/completions`, headers: bearer, body: JSON.stringify({ model: ask.model, messages, max_tokens: 2000, reasoning_effort: 'low' }) }
  if (provider === 'deepseek') return { url: `${auth.base}/chat/completions`, headers: bearer, body: JSON.stringify({ model: ask.model, messages, max_tokens: 300, thinking: { type: 'disabled' } }) }
  if (provider === 'qwen') return { url: `${auth.base}/v1/chat/completions`, headers: bearer, body: JSON.stringify({ model: ask.model, messages, max_tokens: 300, enable_thinking: false }) }
  if (provider === 'google') {
    const headers = auth.headers ?? { 'x-goog-api-key': auth.key ?? '' }
    return { url: `${auth.base}/v1beta/models/${encodeURIComponent(ask.model)}:generateContent`, headers: { ...headers, ...json }, body: JSON.stringify({ systemInstruction: { parts: [{ text: ask.system }] }, contents: [{ role: 'user', parts: [{ text: ask.prompt }] }], generationConfig: { maxOutputTokens: 300 } }) }
  }
  return null
}

/** The answer's text from a provider's reply, or null (a refusal, an empty or unknown reply). */
export function opinionReply(provider: ProviderId, reply: unknown): string | null {
  const r = reply as any
  try {
    if (provider === 'anthropic') {
      if (r?.stop_reason === 'refusal' || !Array.isArray(r?.content)) return null
      return r.content.filter((b: any) => b?.type === 'text' && typeof b.text === 'string').map((b: any) => b.text).join('') || null
    }
    if (provider === 'openai' || provider === 'mistral' || provider === 'deepseek' || provider === 'qwen') {
      const t = r?.choices?.[0]?.message?.content
      // Mistral answers with chunks when it reasons: the text ones, not the thinking.
      if (Array.isArray(t)) return t.map((p: any) => (p?.type === 'text' && typeof p.text === 'string' ? p.text : '')).join('') || null
      return typeof t === 'string' && t ? t : null
    }
    if (provider === 'xai') {
      if (typeof r?.output_text === 'string' && r.output_text) return r.output_text
      const out = Array.isArray(r?.output) ? r.output : []
      return out.flatMap((o: any) => (o?.type === 'message' && Array.isArray(o.content) ? o.content : [])).map((p: any) => (p?.type === 'output_text' && typeof p.text === 'string' ? p.text : '')).join('') || null
    }
    if (provider === 'google') {
      const parts = r?.candidates?.[0]?.content?.parts
      return Array.isArray(parts) ? parts.map((p: any) => (typeof p?.text === 'string' ? p.text : '')).join('') || null : null
    }
  } catch {
    return null
  }
  return null
}

/** Asks once, within the time limit; the opinion or null. Never throws. */
export async function askOpinion(provider: ProviderId, ask: OpinionAsk, auth: OpinionAuth, fetch: OpinionFetch, timeoutMs = 2500): Promise<Opinion | null> {
  const req = opinionRequest(provider, ask, auth)
  if (!req) return null
  const stop = new AbortController()
  const timer = later(() => stop.abort(), timeoutMs)
  try {
    const res = await fetch(req.url, { method: 'POST', headers: req.headers, body: req.body, signal: stop.signal })
    if (!res.ok) return null
    const text = opinionReply(provider, await res.json())
    return text ? parseOpinion(text) : null
  } catch {
    return null
  } finally {
    cancel(timer)
  }
}
