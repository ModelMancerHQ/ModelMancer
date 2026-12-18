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
export const AGENT_FILES = 500

export const AGENT_FOLDERS = 100




/** A relative path from a manifest, without its leading `./`; null when it leads out of its folder. */
export const inside = (p: string): string | null => (/^([\\/~]|[a-z]:)/i.test(p) || p.split(/[\\/]/).includes('..') ? null : p.replace(/^\.(\/|$)/, ''))



