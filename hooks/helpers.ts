// Handing work over: the delegation policy in the system prompt, which helper agents have a model of
// their own, and the effort each runs at.

import { type AgentSource, foldersUp, modelIn, ownModel, shippedModel } from '../core/agents'
import { DELEGATION_POLICY } from '../core/delegation'
import { type Effort, effortPerMessage, type Tier, tierOf } from '../core/models'
import { onHelperOwnEffort } from '../core/session'
import { type Ctx, log, MAX_ERRORS, now } from './context'

export const POLICY_ID = 'modelmancer:delegation'

/**
 * The delegation policy as context, when the system prompt does not carry it. Only the compose
 * hook below can tell: `$.prompt.compose` skips the calling plugin's own hooks, so composing to
 * look for the policy never finds it. The hook is not reached where a host sends its own system
 * prompt (the desktop app) or a plugin above answers prompt.compose without calling next. So
 * until the hook has added the policy to a prompt the engine sends, it goes beside the prompt,
 * once per conversation and again after compaction or /clear (an earlier copy may be gone).
 * Before the first render of a conversation that can mean one copy too many; never none.
 */
export function policyFallback(c: Ctx): string[] {
  if (!c.opt.delegation || c.s.mode !== 'on' || c.policy !== 'unchecked' || c.errors >= MAX_ERRORS) return []
  c.policy = 'context'
  log(c, 'policy', 'the system prompt has not carried the delegation policy in this conversation; sent it with the prompt')
  return [DELEGATION_POLICY]
}

/** A render the engine sends for this conversation: not a /context measurement, not a teammate's copy. */
export const sentRender = (e: { traits?: readonly string[] }) => !(e.traits ?? []).some((t) => t === 'analysis' || t === 'teammate')

/** How much of an agents folder is read at most: files and folders. */
const AGENT_FILES = 500

const AGENT_FOLDERS = 100

/** The `.md` files in an agents folder and the folders in it. Links to folders are not followed: they may lead anywhere. */
async function readAgentFolder($: any, dir: string, left = { files: AGENT_FILES, folders: AGENT_FOLDERS }, folders: string[] = []): Promise<AgentSource[]> {
  if (left.folders-- <= 0) return []
  const list = (await $.fs.list(dir).catch(() => null)) as { name: string; kind: string }[] | null
  const parts = await Promise.all(
    (list ?? []).map(async (e) => {
      const path = `${dir}/${e.name}`
      if (e.kind === 'dir') return folders.length < 5 ? readAgentFolder($, path, left, [...folders, e.name]) : []
      if (!/\.md$/i.test(e.name) || left.files-- <= 0) return []
      const text = await $.fs.read(path).catch(() => null)
      return typeof text === 'string' ? [{ path, text, folders }] : []
    }),
  )
  return parts.flat()
}

/** The same, read once for helpers started together (kept a few seconds, so an edited file counts soon). */
function agentFiles($: any, c: Ctx, dir: string): Promise<AgentSource[]> {
  for (const [k, v] of c.agentFolders) if (Math.abs(now() - v.at) > 5000) c.agentFolders.delete(k)
  const kept = c.agentFolders.get(dir)
  if (kept) return kept.files
  const files = readAgentFolder($, dir)
  c.agentFolders.set(dir, { at: now(), files })
  return files
}

async function readJson($: any, path: string): Promise<any> {
  try {
    return JSON.parse(await $.fs.read(path))
  } catch {
    return null
  }
}

/** A relative path from a manifest, without its leading `./`; null when it leads out of its folder. */
const inside = (p: string): string | null => (/^([\\/~]|[a-z]:)/i.test(p) || p.split(/[\\/]/).includes('..') ? null : p.replace(/^\.(\/|$)/, ''))

/** The folders an installed plugin (`name@marketplace`) may load from; none when it was loaded for this session only. */
async function pluginRoots($: any, c: Ctx, id: string, config: string): Promise<string[]> {
  const at = id.lastIndexOf('@')
  const name = id.slice(0, at)
  const market = id.slice(at + 1)
  const dir = (await $.env.get('CLAUDE_CODE_PLUGIN_CACHE_DIR').catch(() => undefined)) || `${config}/plugins`
  if (market === 'synced') {
    const list = (await $.fs.list(`${config}/plugins/synced`).catch(() => null)) as { name: string; kind: string }[] | null
    return (list ?? []).filter((e) => e.kind === 'dir').map((e) => `${config}/plugins/synced/${e.name}/${name}`)
  }
  // A marketplace on this computer (a folder, or its file): its plugins load from there, not from the copy.
  const known = (await readJson($, `${dir}/known_marketplaces.json`))?.[market]
  const kind = known?.source?.source
  if ((kind === 'directory' || kind === 'file') && typeof known.installLocation === 'string') {
    const at = known.installLocation.replace(/\\/g, '/').replace(/\/+$/, '')
    const root = kind === 'file' ? at.replace(/(\/\.claude-plugin)?\/[^/]*$/, '') : at
    const list = (await readJson($, kind === 'file' ? at : `${root}/.claude-plugin/marketplace.json`))?.plugins
    const source = Array.isArray(list) ? list.find((p: any) => p?.name === name)?.source : null
    if (typeof source === 'string') return inside(source) === null ? [] : [`${root}/${inside(source)}`.replace(/\/+$/, '')]
  }
  const installs = (await readJson($, `${dir}/installed_plugins.json`))?.plugins?.[id]
  // One installed for another project only is not this one's.
  const here = (i: any) => typeof i?.projectPath !== 'string' || foldersUp(c.cwd, i.projectPath).length > 1 || i.projectPath === c.cwd
  return (Array.isArray(installs) ? installs : []).filter(here).map((i: any) => i?.installPath).filter((p: unknown): p is string => typeof p === 'string')
}

/**
 * The model an agent has of its own: from its definition, or the one the person set for all helpers.
 * Null: none, so ModelMancer picks. `'?'`: its definition was not found (given on the command line, by
 * the organization, by a plugin loaded for this session only, ...), so the agent is left as it is.
 */
export async function agentModel($: any, c: Ctx, type: string, provider: string): Promise<string | null> {
  const unset = () => undefined
  const forAll = ownModel(await $.env.get('CLAUDE_CODE_SUBAGENT_MODEL').catch(unset))
  const forced = /^(1|true|yes|on)$/i.test(String((await $.env.get('CLAUDE_CODE_SUBAGENT_MODEL_FORCE').catch(unset)) ?? ''))
  if (forced) return forAll ?? 'the one set for all helpers'
  // Shipped with Claude Code: a few come with a small model of their own, which goes before the variable.
  // Explore and Plan do not follow the variable.
  if (provider === 'engine' || provider.endsWith('@builtin')) return shippedModel(type) ?? (/^(explore|plan)$/i.test(type) ? null : forAll)
  const home = (await $.env.get('HOME').catch(unset)) || (await $.env.get('USERPROFILE').catch(unset))
  const config = String((await $.env.get('CLAUDE_CONFIG_DIR').catch(unset)) || (home ? `${home}/.claude` : '')).replace(/[\\/]+$/, '')
  let found: string | null | undefined
  if (provider.includes('@')) {
    const name = type.slice(type.indexOf(':') + 1)
    for (const root of config ? await pluginRoots($, c, provider, config) : []) {
      // `agents` in the manifest names the files, in place of the folder.
      const listed = (await readJson($, `${root}/.claude-plugin/plugin.json`))?.agents
      const paths = (Array.isArray(listed) ? listed : [listed]).filter((p): p is string => typeof p === 'string')
      const named = paths.map(inside).filter((p): p is string => !!p)
      const files: AgentSource[] = paths.length
        ? (await Promise.all(named.map(async (path) => ({ path, text: await $.fs.read(`${root}/${path}`).catch(() => null) })))).filter((f): f is { path: string; text: string } => typeof f.text === 'string')
        : await agentFiles($, c, `${root}/agents`)
      const m = modelIn(files, name, true)
      if (m !== undefined) found = ownModel(found) ? found : (m ?? found ?? null)
    }
  } else if (provider === 'project') {
    // Every folder from here up to the repository's root; the nearest definition is the one used.
    for (const dir of foldersUp(c.cwd, c.root || c.cwd)) {
      found = modelIn(await agentFiles($, c, `${dir}/.claude/agents`), type)
      if (found !== undefined) break
    }
  } else if (provider === 'user' && config) found = modelIn(await agentFiles($, c, `${config}/agents`), type)
  if (found === undefined) return '?'
  // `inherit` comes before the model set for all helpers, and names none: ModelMancer picks.
  return found === null ? forAll : ownModel(found)
}

/**
 * A helper's request at the effort its model was picked for. Left as it is where the agent has an
 * effort of its own (its definition's or the call's), where another model runs than the one picked (one
 * forced for every helper, a fallback), and where the request carries no effort level to change.
 */
export async function helperStep($: any, c: Ctx, h: { call: string; tier: Tier; effort: Effort; own: boolean | null; asked: number }, e: any) {
  if (typeof e.effort !== 'string' || tierOf(e.model) !== h.tier) return e
  if (h.own === null) {
    const agents = await $.agent.list().catch(() => null)
    const me = agents?.find((a: any) => a.id === e.agentId)
    // Not listed (yet): nothing says the effort is the session's to change. Asked again at the next requests.
    if (!me && ++h.asked < 3) return e
    // Where a running request keeps the effort it began with, a later one cannot change it any more.
    const late = Number(e.index) > 0 && c.provider === 'anthropic' && effortPerMessage(String(e.model))
    h.own = !me || late || me.effort !== undefined
    if (h.own) c.s = onHelperOwnEffort(c.s, h.call)
    log(c, 'agent', !me || late ? `stays at ${e.effort}: could not see whether it has an effort of its own` : h.own ? `keeps its own effort (${e.effort})` : `runs at ${h.tier} ${h.effort}`)
  }
  return h.own ? e : { ...e, effort: h.effort }
}
