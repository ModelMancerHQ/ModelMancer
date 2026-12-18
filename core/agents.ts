// Agent definitions: whether an agent has a model of its own. Claude Code tells a plugin where an agent
// comes from, not the model its definition names, so the definition is read where it lives. Pure: the
// adapter finds and reads the files.

/** What an agent file says about itself. `model`: null when it has none; `inherit` (the conversation's) is kept as written. */
export interface AgentFile {
  name: string | null
  model: string | null
}

const scalar = (raw: string): string => {
  const v = raw.trim()
  const quoted = /^(["'])(.*?)\1/.exec(v)
  return (quoted ? quoted[2]! : v.replace(/(^|\s)#.*$/, '')).trim()
}

/** Reads an agent file's frontmatter (`---` on its first line); null when it has none. */
export function parseAgentFile(text: string): AgentFile | null {
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/)
  if (lines[0]?.trim() !== '---') return null
  const end = lines.findIndex((l, i) => i > 0 && l.trim() === '---')
  if (end < 0) return null
  const field = (key: string): string | null => {
    const at = new RegExp(`^(["']?)${key}\\1\\s*:(?:\\s|$)`)
    const line = lines.slice(1, end).find((l) => at.test(l))
    return line === undefined ? null : scalar(line.slice(line.indexOf(':') + 1)) || null
  }
  const model = field('model')
  return { name: field('name'), model: model && (ownModel(model) ?? 'inherit') }
}

/** A model setting as a model of its own: null when absent, or `inherit` (the conversation's). */
export function ownModel(v: unknown): string | null {
  const m = typeof v === 'string' ? v.trim() : ''
  return m && m.toLowerCase() !== 'inherit' ? m : null
}

/** An agent file as read. `folders`: for a plugin's, the folders it lies in under `agents`, part of its agent's name. */
export interface AgentSource {
  path: string
  text: string
  folders?: readonly string[]
}

/**
 * The agents Claude Code ships with a smaller model for their narrow job (its sub-agents page). A pick
 * from the brief would only make them cost more. The others it ships follow the conversation's model.
 */
const SHIPPED: Readonly<Record<string, string>> = { 'claude-code-guide': 'haiku', 'web-fetch': 'haiku', 'statusline-setup': 'sonnet' }

/** The model a built-in agent comes with, or null. */
export const shippedModel = (agent: string): string | null => (Object.hasOwn(SHIPPED, agent) ? SHIPPED[agent]! : null)

/**
 * What the files say of an agent's model: its own, `inherit`, null when its file names none, undefined
 * when no file is its definition. Where two files claim one name, one with a model of its own counts.
 * `plugin`: the name is a plugin agent's (without the plugin's), so its folders count and a file without
 * a name goes by its own.
 */
export function modelIn(files: readonly AgentSource[], agent: string, plugin = false): string | null | undefined {
  let found: string | null | undefined
  for (const f of files) {
    const a = parseAgentFile(f.text)
    const stem = f.path.split(/[\\/]/).pop()!.replace(/\.md$/i, '')
    const name = plugin ? [...(f.folders ?? []), a?.name ?? stem].join(':') : a?.name
    if (name !== agent) continue
    const model = a?.model ?? null
    if (ownModel(model)) return model
    found = found ?? model
  }
  return found
}

/** The folders from `from` up to `root`, nearest first, with forward slashes; only `from` when it is not inside `root`. */
export function foldersUp(from: string, root: string): string[] {
  const clean = (p: string) => p.replace(/\\/g, '/').replace(/(?!^)\/+$/, '')
  const top = clean(root)
  let at = clean(from)
  if (at !== top && !at.startsWith(top === '/' ? '/' : `${top}/`)) return [at]
  const out = [at]
  while (at !== top) {
    at = at.slice(0, at.lastIndexOf('/')) || '/'
    out.push(at)
  }
  return out
}
