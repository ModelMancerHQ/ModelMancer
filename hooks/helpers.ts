// Handing work over: which helper agents have a model of their own, and the effort each runs at.

import { type AgentSource, foldersUp, modelIn, ownModel, shippedModel } from '../core/agents'
import { type Effort, effortPerMessage, type Tier, tierOf } from '../core/models'
import { onHelperOwnEffort } from '../core/session'

/** How much of an agents folder is read at most: files and folders. */
export const AGENT_FILES = 500

export const AGENT_FOLDERS = 100




/** A relative path from a manifest, without its leading `./`; null when it leads out of its folder. */
export const inside = (p: string): string | null => (/^([\\/~]|[a-z]:)/i.test(p) || p.split(/[\\/]/).includes('..') ? null : p.replace(/^\.(\/|$)/, ''))



