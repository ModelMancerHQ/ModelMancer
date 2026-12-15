// What the adapters keep: the settings a tool runs with, a conversation, its task and the pick for it.

import type { KeptTask, Options, RepoFacts } from '../cli/route'
import type { ToolId } from '../cli/tools'
import type { Advice } from '../core/advice'
import type { CommunityDefaults } from '../core/community'
import type { RangeCals } from '../core/estimate'
import type { Learned, OutcomeSignals } from '../core/learn'
import type { Effort, Tier } from '../core/models'
import type { Shown } from '../core/notices'
import type { PathRisk } from '../core/paths'
import { type TeamPolicy, validTeamPolicy } from '../core/policy'
import type { ProviderId, ProviderOutcomes } from '../core/providers'
import type { CommitReviewMode } from '../core/review'
import type { Opinion } from '../core/second'
import type { NudgeMemory, Usage } from '../core/session'
import type { PlanEstimate } from './engine-limits'
import type { WorkRef } from './engine-work'

export const ADAPTER_VERSION = '0.1.0'

/** The tools that run this engine themselves (the proxy tags its receipts with the tool it serves). */
export type AdapterTool = ToolId | 'gemini-cli' | 'proxy'

export interface Settings {
  tool: AdapterTool
  /** Whose models this session runs: the pick is made from this provider's own table. */
  provider: ProviderId
  /** Review before a risky commit (the plugin's commitReview option, core/review.ts); a team rules file's own wins. Default risky. */
  commitReview?: CommitReviewMode
  /**
   * Stretch mode, the plugin's stretch option (core/session.ts stretchWanted): on starts routine work
   * one step cheaper (never debugging, security, architecture, reasoning or risky work, never below
   * the lowest start); off never. auto (default) acts only near a subscription limit that would run
   * out first. These tools give no limit readings, so auto acts on the estimate (`limits`) when the
   * person stated a Claude plan and a pooled rate for it exists, else not.
   */
  stretch?: 'auto' | 'on' | 'off'
  /** Trials of a cheaper start for Claude picks, as in Claude Code (core/session.ts trialWanted); off: nothing learned starts work cheaper. Default on. */
  trials?: 'on' | 'off'
  /** Their random source (tests pass their own). */
  rand?: () => number
  /** The weekly limit estimated from the stated plan and the receipts (planEstimate); null without a plan or pooled rate. */
  limits?: PlanEstimate | null
  /**
   * Tasks finished lately in these tools (recent.json, this repository, the last 3 days), with the
   * files they changed: a fix to their files, or a check failing on them, means they needed rework.
   */
  recent?: readonly WorkRef[] | null
  /** The fresh-session advice's memory across this tool's sessions (nudges.json): its quiet hour and quiet week. */
  freshMemory?: NudgeMemory | null
  /** The second opinion (core/second.ts): off unless turned on (MODELMANCER_SECOND_OPINION=on, the proxy's --second-opinion). */
  secondOpinion?: boolean
  /** This message's second opinion, asked by the adapter before (opinionAsk): null when it was asked and gave nothing usable. */
  opinion?: { opinion: Opinion | null } | null
  /**
   * Who reviews a held commit. helper (default): a subagent the tool starts, whose model is the plugin's
   * reviewer (as in Claude Code). self: the main model, on the reviewer's model until the next commit
   * goes through (Gemini CLI, whose helpers cannot get a model of their own).
   */
  reviewer?: 'helper' | 'self'
  /**
   * How this tool's cost ranges came out against what tasks used, per kind of work and size, for this
   * provider (core/estimate.ts learnRange; adapters/store.ts ranges.json): the estimate is calibrated
   * with it as the plugin calibrates its own.
   */
  ranges?: RangeCals | null
  /** on: apply picks. observe: work them out and report them, change nothing. */
  mode: 'on' | 'observe'
  floor: Tier
  /** The person's usual effort; above medium it is kept as a minimum. */
  effort: Effort | null
  fable: Options['fable']
  repo: RepoFacts
  /** What was recorded on this machine, per provider, model, effort and kind of work. */
  outcomes: ProviderOutcomes | null
  /** Model ids (the provider's API ids) the tool offers in this session; null: the whole table. */
  only: readonly string[] | null
  /**
   * Team policy handed over by an add-on (adapters/addon.ts): core/policy.ts's shape, kept in memory.
   * Path rules apply to the files the task changed; effort floors per kind of work; the team's model
   * per kind of work (`modelFor`) for this provider's maker, where it applies (teamPick). Null or
   * absent: none.
   */
  policy?: TeamPolicy | null
  /**
   * What an add-on handed over besides team rules (adapters/addon.ts), as Claude Code takes it from
   * ModelMancer Pro: the person's other machines' learning (merged with this machine's for Claude picks,
   * never stored), a learner's advice (for Claude picks; its commit-review entries everywhere) and
   * fresher community defaults (every provider).
   */
  peers?: readonly Learned[] | null
  advice?: Advice | null
  defaults?: CommunityDefaults | null
  /** The plugin's risk reminders for the model (on mode only); false turns them off. Default on. */
  reminders?: boolean
  /**
   * The tool runs every model at this effort where the model has it, and it cannot be changed
   * (Gemini CLI: HIGH): picks weigh each such model at that effort only.
   */
  fixedEffort?: Effort
  /** Split suggestions and helper nudges for the model (on mode only); false turns them off. Default on. */
  delegation?: boolean
  /**
   * Start shifts learned on this machine per repository and kind of work (core/learn.ts), the way
   * the Claude Code plugin learns: for Claude picks only. Other providers learn from `outcomes`
   * (per model and effort) instead; both at once would count the same tasks twice.
   */
  learned?: Learned | null
}

/** A team policy an add-on hands over: a private copy when well formed (validTeamPolicy), else null. */
export function teamPolicyFrom(x: unknown): TeamPolicy | null {
  return validTeamPolicy(x) ? (JSON.parse(JSON.stringify(x)) as TeamPolicy) : null
}

export interface TurnPick {
  provider: ProviderId
  /** The provider's API id for the model. */
  model: string
  modelName: string
  effort: Effort
  /** What the task needs, as the Claude setting that reaches it (the engine's own scale). */
  need: string
  category: string
  size: 'small' | 'medium' | 'large'
  reasons: string[]
  estimate: [number, number] | null
  /** The request range the plugin shows with the cost (cli/route.ts estimate.requests), where there is one. */
  requests?: [number, number] | null
  /** The task reads as risky (its words or files): the team's model never goes below the own pick there. */
  risky?: boolean
  /** The team's model for this kind of work (TeamPolicy.modelFor), when this pick runs on it. */
  teamModel?: string
  /** A Claude pick: what its task teaches about the start, when it ends (cli/route.ts RouteResult.learn). */
  learn?: { level: number; seed: number; risky: boolean }
}

export interface Task {
  id: number
  startedAt: number
  pick: TurnPick
  usage: Usage
  signals: OutcomeSignals
  escalations: number
  helpers: number
  /** Files the task changed (repository-relative paths, last 100): for team path rules. */
  files?: string[]
  /** The cost range shown when the task began (the plugin's predictedUsd): what the range calibration learns from. */
  startEstimate?: [number, number] | null
  /** The request range shown when the task began (the plugin's predictedRequests): what the request calibration learns from. */
  startRequests?: [number, number] | null
  /** Its usage is estimated from the text (Gemini CLI), not counted by the provider. */
  estimated?: boolean
  /** A commit was held for a review: the reviewer's REVIEW line is its verdict (onReviewReport). */
  reviewPending?: boolean
  /** The request sounds like a fix (core/session.ts soundsLikeFix): its file changes can reveal rework. */
  fix?: boolean
  /**
   * A Claude task: the hashed word features of the request (core/learn.ts features: numbers 0-4095,
   * never the words), for the lesson a learner reads (lessonFor), as the plugin's lessons keep them.
   */
  features?: string[]
  /** A commit of this task is held for one review (the staged files' risk): the reviewer's model applies until it runs. */
  reviewHeld?: PathRisk
  /** The task ran (partly) while its conversation only observed: the tool's own model, so the pick taught nothing. */
  observed?: boolean
  /**
   * The model the tool itself asked for at the task's first request, in its table's id, and the effort it
   * asked for (null: the model's default). Observing, it is what ran: the person's setting that the plugin
   * compares its pick with (core/session.ts watchTask).
   */
  asked?: { model: string; effort: Effort | null }
  /**
   * The Claude Code plugin's own task, without its text (cli/route.ts KeptTask): changed files and
   * failing checks go through the plugin's handlers and re-plan the pick (carryOn).
   */
  kept?: KeptTask
  /** It fixes files of an earlier task, which had to be done again (core/session.ts Receipt.redoes). */
  redoes?: { id: number; endedAt: number }
  /** The team's model and effort the task's last request ran on (for the receipt and the outcome record). */
  team?: { model: string; effort: Effort }
  /** Older conversations: a check kept failing on the team's model, which is over for this task. */
  teamEnded?: boolean
  /**
   * At least this model role for the rest of the task: the plugin's escalation asked for a stronger
   * model (its task's minTier). The team's model gives way where it is weaker.
   */
  stepUp?: Tier
}

/** One conversation's state. Kept in memory (OpenCode, proxy) or in a small file (Gemini CLI hooks). */
export interface Conversation {
  version: 1
  provider: ProviderId
  /** A short hash of the last words seen, so a resent request is not read twice (never the text). */
  lastHash: string | null
  pinTier: Tier | null
  pinEffort: Effort | null
  off: boolean
  pick: TurnPick | null
  task: Task | null
  nextId: number
  /** The plugin's notes on Claude's scale, waiting for the adapter to show them (notesFor). */
  notes?: string[]
  /** When the person last wrote (for the plugin's pace rule: quick replies lower effort). */
  lastPromptAt?: number
  /**
   * What the plugin attaches for the model mid-task (a risk reminder when a risky file is first
   * changed, a helper nudge), waiting for the adapter to attach it to a tool's result (contextFor).
   * Fixed texts and the repository's own reminders; never the person's words.
   */
  context?: string[]
  /** The last request's prompt size in tokens (input, cache reads and writes): what each request re-reads. */
  contextTokens?: number
  /** When the last main request was answered, by which model, and how long what it cached is kept (Claude): what a switch costs. */
  lastRequestAt?: number
  served?: string
  cacheTtlMs?: number
  /** The fresh-session advice's memory (core/session.ts NudgeMemory): its quiet hour and quiet week, per conversation. */
  nudge?: NudgeMemory
  /** The last task finished in this conversation, with its files: the same files fixed soon after mean rework. */
  lastFinished?: WorkRef
  /** A finished task whose files needed fixing again, for the adapter to learn from (takeRework). */
  rework?: WorkRef
  /** Tasks already counted as reworked in this conversation (refKey): each is counted once. */
  reworked?: string[]
  /** Second opinions asked in this conversation (at most 60, as per session in Claude Code). */
  opinions?: number
  /** Diffs already held for a review (core/review.ts diffId, last 200): each is held once, as in the plugin. */
  reviewed?: string[]
  /** Notes shown on the person's screen (forPerson): when, and the last 20 texts, for the plugin's toast limits. */
  shown?: Shown
  /** Models another one answered for (onAnswered): not picked again in this conversation, as in the plugin. */
  unavailable?: string[]
  /** Two picks were answered by other models: something else decides the model, so this conversation only observes. */
  observing?: boolean
  /** The stretch note was given in this conversation (the plugin tells it once per session). */
  stretchTold?: boolean
}

export const newConversation = (provider: ProviderId): Conversation => ({ version: 1, provider, lastHash: null, pinTier: null, pinEffort: null, off: false, pick: null, task: null, nextId: 1 })

export const zero = (): Usage => ({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0, usd: 0, requests: 0 })

export const noSignals = (): OutcomeSignals => ({ negative: 0, positive: 0, checksPassedAtEnd: null, committed: false, askedForHelp: false, reverted: false, approved: false, feedback: null, feedbackWhy: null, review: null })

/** FNV-1a: a short key for text, so the text itself is not kept. */
export function hash(s: string): string {
  let h = 0x811c9dc5
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193) >>> 0
  return h.toString(36)
}

export const count = (x: unknown, max: number) => (typeof x === 'number' && Number.isFinite(x) && x >= 0 ? Math.min(Math.floor(x), max) : 0)

export const num = (x: unknown) => typeof x === 'number' && Number.isFinite(x) && x >= 0

export interface Finished {
  task: Task
  /** The outcome judged from the task's signals. */
  outcome: 'good' | 'bad' | 'unknown'
}

export interface Step {
  conversation: Conversation
  /** The pick for this request, or null to leave the tool's own model and effort. */
  pick: TurnPick | null
  newTask: boolean
  finished: Finished | null
  /**
   * What the Claude Code plugin attaches beside the prompt for the model when a task starts, in on
   * mode (route's context): risk reminders, then the split suggestion. For the request only: the
   * split suggestion quotes the person's words, so it is never stored.
   */
  context: string[]
  /**
   * A correction of a Claude pick in on mode, as Claude Code learns it: a stronger or weaker model
   * pinned mid-task, or an m:wrong note that says which way. The adapter applies it to learned.json
   * (learnVocabFrom): the request's hashed features, which way the pick was off.
   */
  teach?: { features: string[]; direction: 1 | -1 }
  /** The fresh-session advice's memory changed: the adapter keeps it for this tool's next sessions. */
  nudge?: NudgeMemory
}

/** The plugin's advice with this tool's commands in place of Claude Code's (/mancer handoff, /compact). */
export function inTool(text: string, tool: AdapterTool): string {
  const own = tool === 'opencode'
  return text
    .replace(
      '/mancer on lets it pick, now and in new sessions.',
      own ? 'modelmancer on lets it pick from its next session (or "mode": "on" in its options).' : tool === 'proxy' ? 'Start the proxy without --observe to let it pick.' : 'modelmancer on lets it pick (or MODELMANCER_MODE=on).',
    )
    .replace('/mancer on lets it.', own ? 'modelmancer on lets it from its next session (or "mode": "on" in its options).' : tool === 'proxy' ? 'Start the proxy without --observe to let it.' : 'modelmancer on lets it.')
    .replace('/mancer on switches it back.', own ? 'modelmancer on switches it back from its next session.' : tool === 'proxy' ? 'Restart the proxy to switch it back.' : 'modelmancer on switches it back.')
    .replace('(/mancer on keeps it on in new sessions)', tool === 'proxy' ? '(start the proxy without --observe to keep it on)' : '(modelmancer on keeps it on)')
    .replace('/mancer week for details.', 'modelmancer week shows the details.')
    .replace('(/mancer handoff writes a summary to paste)', own ? '(ask for a handoff summary and paste it into /new)' : '(ask for a handoff summary to paste there)')
    .replace(
      '/mancer stretch off turns it off.',
      own ? 'Set "stretch": "off" in its options (or MODELMANCER_STRETCH=off) to turn it off.' : tool === 'proxy' ? 'Start the proxy with --stretch off to turn it off.' : 'MODELMANCER_STRETCH=off turns it off.',
    )
    .replace('/mancer handoff writes a summary to paste there.', own ? 'Ask for a handoff summary (goal, what is done, next steps) and paste it into a new session (/new).' : 'Ask for a handoff summary (goal, what is done, next steps) and paste it into a new conversation.')
    .replace(
      'Delegate noisy work (searches, logs, test output) to helper agents, run /compact, or start fresh with /mancer handoff.',
      own ? 'Hand noisy work (searches, logs, test output) to subagents, run /compact, or start a new session (/new) with a handoff summary.' : 'Compact the conversation, or start a new one with a handoff summary.',
    )
}
