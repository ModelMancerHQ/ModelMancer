// The tool calls a request carries: what the tool did since the person last wrote, read from the
// conversation history every request repeats (the model's calls and the tool's results). The proxy
// gets no events from the tool, so it reads them here, and the plugin's handling follows as in
// Claude Code's PostToolUse hook (adapters/engine.ts): a shell command and how it ended (checks,
// commits, failures), a to-do list (the task's size), a changed file (risk, team path rules, rework),
// and read-only streaks and huge outputs. Only paths, commands and lengths are used; what a command
// printed is read to tell kinds of failure apart and never kept. Tool names differ by tool: the
// known ones are listed; any edit/write/patch tool with a path field is taken as a file change.

import type { Shape } from './rewrite'

type Json = Record<string, unknown>
const isObj = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v)

export interface ToolEvent {
  /** Stable across requests: the call's own id, or a hash of what it asked for. */
  id: string
  name: string
  kind: 'shell' | 'plan' | 'file' | 'other'
  /** A shell command. */
  command?: string
  /** The command or tool failed. */
  failed: boolean
  /** What it returned (read, never kept). */
  output: string
  /** Changed files, as the tool named them. */
  files?: string[]
  /** A to-do list in TodoWrite's shape (`todos`). */
  plan?: { todos: unknown[] }
  /** The tool only reads (files, searches, listings, the web). */
  readOnly: boolean
  /** The length of what it returned, in full. */
  chars: number
}

/** Most of one result read; a longer output only counts by its length. */
const MAX_OUTPUT = 40_000

// Claude Code (Bash), OpenCode (bash), Codex (shell, exec_command, local_shell), Gemini CLI
// (run_shell_command), Cline (execute_command), Cursor-style (run_terminal_cmd).
const SHELL = /^(bash|shell|local_shell|exec_command|run_shell_command|execute_command|run_terminal_cmd|run_command|terminal)$/i
// Claude Code (Read, Grep, Glob, LS, WebFetch, WebSearch), OpenCode (read, grep, glob, list, webfetch,
// websearch, codesearch), Gemini CLI (read_file, read_many_files, list_directory, glob,
// search_file_content, google_web_search, web_fetch), Cline (read_file, list_files, search_files).
const READ_ONLY = /^(read|read_file|read_many_files|view|grep|glob|ls|list|list_directory|list_files|search_files|search_file_content|file_search|grep_search|codebase_search|codesearch|webfetch|web_fetch|websearch|web_search|google_web_search)$/i
const FILE_TOOL = /edit|write|patch|replace|create_file|str_replace/i
const PATH_FIELDS = ['file_path', 'filePath', 'path', 'target_file', 'notebook_path', 'file', 'filename'] as const

const fnv = (s: string): string => {
  let h = 0x811c9dc5
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193) >>> 0
  return h.toString(36)
}

const parseArgs = (v: unknown): Json => {
  if (isObj(v)) return v
  if (typeof v !== 'string') return {}
  try {
    const o = JSON.parse(v)
    return isObj(o) ? o : { input: v }
  } catch {
    // Codex's apply_patch (a custom tool) sends the patch itself.
    return { input: v }
  }
}

const textIn = (v: unknown): string => {
  if (typeof v === 'string') return v
  if (Array.isArray(v)) return v.map((p) => (typeof p === 'string' ? p : isObj(p) && typeof p.text === 'string' ? p.text : '')).join('\n')
  if (isObj(v)) {
    const parts = [v.output, v.llmContent, v.content, v.error, v.stderr, v.stdout].filter((x) => typeof x === 'string') as string[]
    if (parts.length) return parts.join('\n')
    try {
      return JSON.stringify(v)
    } catch {
      return ''
    }
  }
  return ''
}

/** A shell command's exit code as the tools print it: Codex's metadata or "Exit code: 1", Gemini CLI's "Exit Code: 1". */
const exitFailed = (out: string): boolean => {
  const head = out.slice(0, 400)
  const tail = out.slice(-400)
  return /"exit_code"\s*:\s*[1-9]/.test(head + tail) || /(^|\n)\s*exit[ _]?code:?\s*[1-9]\d*\b/i.test(head) || /(^|\n)\s*exit[ _]?code:?\s*[1-9]\d*\b/i.test(tail)
}

/** The files an apply_patch patch names (Codex: "*** Update File: path", Add, Delete, "*** Move to: path"). */
export function patchFiles(patch: string): string[] {
  const out: string[] = []
  for (const m of patch.matchAll(/^\*\*\* (?:Add|Update|Delete) File: (.+)$|^\*\*\* Move to: (.+)$/gm)) {
    const f = (m[1] ?? m[2] ?? '').trim()
    if (f && !out.includes(f)) out.push(f)
  }
  return out.slice(0, 100)
}

function commandOf(input: Json): string | null {
  const c = input.command ?? input.cmd ?? (isObj(input.action) ? input.action.command : undefined)
  if (typeof c === 'string') return c
  if (Array.isArray(c) && c.every((x) => typeof x === 'string')) {
    // Codex: ["bash", "-lc", "npm test"] is the script itself.
    if (c.length === 3 && /(^|\/)(ba|z)?sh$/.test(c[0]!) && (c[1] === '-lc' || c[1] === '-c')) return c[2]!
    return c.join(' ')
  }
  return null
}

/** One call and its result, as an event. */
export function eventOf(id: string, name: string, input0: unknown, result: unknown, isError: boolean): ToolEvent {
  const input = parseArgs(input0)
  const full = textIn(result)
  const output = full.slice(-MAX_OUTPUT)
  const base = { id, name, failed: isError, output, readOnly: false, chars: full.length }
  const command = SHELL.test(name) ? commandOf(input) : null
  if (command !== null) return { ...base, kind: 'shell', command, failed: isError || exitFailed(output) }
  if (/todo/i.test(name) && Array.isArray(input.todos)) return { ...base, kind: 'plan', plan: { todos: input.todos } }
  // Codex's update_plan: `plan: [{ step, status }]`.
  if (name === 'update_plan' && Array.isArray(input.plan)) return { ...base, kind: 'plan', plan: { todos: input.plan } }
  if (FILE_TOOL.test(name)) {
    const patch = typeof input.input === 'string' ? input.input : typeof input.patch === 'string' ? input.patch : null
    const files = patch && /\*\*\* (Begin Patch|Update File|Add File)/.test(patch) ? patchFiles(patch) : PATH_FIELDS.map((k) => input[k]).filter((x): x is string => typeof x === 'string' && !!x).slice(0, 1)
    if (files.length) return { ...base, kind: 'file', files }
  }
  return { ...base, kind: 'other', readOnly: !isError && READ_ONLY.test(name) }
}

interface Call {
  id: string
  name: string
  input: unknown
}

/**
 * The tool calls since the person last wrote, each with its result, in order. Calls without a result
 * yet (the request asks the model to call them) are left for the next request. Ids are the calls' own
 * where the API has them; otherwise a hash of the call and how often it came before.
 */
export function toolEventsOf(shape: Shape, body: unknown): ToolEvent[] {
  if (!isObj(body)) return []
  const out: ToolEvent[] = []
  const seen = new Map<string, number>()
  const idFor = (own: unknown, name: string, input: unknown): string => {
    if (typeof own === 'string' && own) return own.slice(0, 200)
    const h = fnv(`${name}\u0000${JSON.stringify(input ?? null)}`)
    const n = (seen.get(h) ?? 0) + 1
    seen.set(h, n)
    return `${h}.${n}`
  }
  const pending = new Map<string, Call>()
  const result = (id: string, value: unknown, isError: boolean) => {
    const c = pending.get(id)
    if (!c) return
    pending.delete(id)
    out.push(eventOf(c.id, c.name, c.input, value, isError))
  }

  if (shape === 'anthropic-messages') {
    const msgs = Array.isArray(body.messages) ? body.messages : []
    const start = lastPersonAt(msgs, (m) => isObj(m) && m.role === 'user' && !(Array.isArray(m.content) && m.content.some((b) => isObj(b) && b.type === 'tool_result')))
    for (const m of msgs.slice(start + 1)) {
      if (!isObj(m) || !Array.isArray(m.content)) continue
      for (const b of m.content) {
        if (!isObj(b)) continue
        if (b.type === 'tool_use' && typeof b.name === 'string') pending.set(String(b.id), { id: idFor(b.id, b.name, b.input), name: b.name, input: b.input })
        else if (b.type === 'tool_result') result(String(b.tool_use_id), b.content, b.is_error === true)
      }
    }
  } else if (shape === 'openai-chat') {
    const msgs = Array.isArray(body.messages) ? body.messages : []
    const start = lastPersonAt(msgs, (m) => isObj(m) && m.role === 'user')
    for (const m of msgs.slice(start + 1)) {
      if (!isObj(m)) continue
      if (m.role === 'assistant' && Array.isArray(m.tool_calls)) {
        for (const t of m.tool_calls) {
          const f = isObj(t) && isObj(t.function) ? t.function : null
          if (f && typeof f.name === 'string') pending.set(String(t.id), { id: idFor(t.id, f.name, f.arguments), name: f.name, input: f.arguments })
        }
      } else if (m.role === 'tool') result(String(m.tool_call_id), m.content, false)
    }
  } else if (shape === 'openai-responses') {
    const items = Array.isArray(body.input) ? body.input : []
    const start = lastPersonAt(items, (m) => isObj(m) && (m.type === undefined || m.type === 'message') && m.role === 'user')
    for (const it of items.slice(start + 1)) {
      if (!isObj(it)) continue
      if ((it.type === 'function_call' || it.type === 'custom_tool_call') && typeof it.name === 'string') pending.set(String(it.call_id), { id: idFor(it.call_id, it.name, it.arguments ?? it.input), name: it.name, input: it.arguments ?? it.input })
      else if (it.type === 'local_shell_call') pending.set(String(it.call_id), { id: idFor(it.call_id, 'local_shell', it.action), name: 'local_shell', input: { action: it.action } })
      else if (it.type === 'function_call_output' || it.type === 'custom_tool_call_output' || it.type === 'local_shell_call_output') result(String(it.call_id), it.output, false)
    }
  } else if (shape === 'gemini-generate') {
    const contents = Array.isArray(body.contents) ? body.contents : []
    const start = lastPersonAt(contents, (m) => isObj(m) && (m.role === undefined || m.role === 'user') && Array.isArray(m.parts) && !m.parts.some((p) => isObj(p) && 'functionResponse' in p))
    // Without ids, a response answers the oldest open call of the same name.
    const open: { key: string; name: string }[] = []
    for (const m of contents.slice(start + 1)) {
      if (!isObj(m) || !Array.isArray(m.parts)) continue
      for (const p of m.parts) {
        if (!isObj(p)) continue
        const fc = isObj(p.functionCall) ? p.functionCall : null
        const fr = isObj(p.functionResponse) ? p.functionResponse : null
        if (fc && typeof fc.name === 'string') {
          const id = idFor(fc.id, fc.name, fc.args)
          const key = typeof fc.id === 'string' && fc.id ? fc.id : id
          pending.set(key, { id, name: fc.name, input: fc.args })
          open.push({ key, name: fc.name })
        } else if (fr && typeof fr.name === 'string') {
          const at = typeof fr.id === 'string' && fr.id ? open.findIndex((o) => o.key === fr.id) : open.findIndex((o) => o.name === fr.name)
          if (at < 0) continue
          const [o] = open.splice(at, 1)
          const r = isObj(fr.response) ? fr.response : {}
          result(o!.key, r, r.error !== undefined && r.error !== null && r.error !== '')
        }
      }
    }
  }
  return out
}

/** The index of the person's last message, or -1. */
function lastPersonAt(list: unknown[], isPerson: (m: unknown) => boolean): number {
  for (let i = list.length - 1; i >= 0; i--) if (isPerson(list[i])) return i
  return -1
}
