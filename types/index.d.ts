// ModelMancer's $.mancer interface, for plugins that depend on ModelMancer (such as ModelMancer Pro).
// Read-only, apart from the advice and peer learning another plugin hands in. Numbers and labels,
// never prompt text (lessons also carry folder names and hashed word features); notes are
// ModelMancer's own words.

export type MancerUsage = { input: number; output: number; cacheRead: number; cacheWrite: number; usd: number; requests: number }

export type MancerReceipt = {
  id: number
  category: string
  reasons: string[]
  chosen: string
  rival: string | null
  usage: MancerUsage
  escalations: number
  outcome: 'good' | 'bad' | 'unknown'
  quotaUsed: number | null
  startedAt: number
  endedAt: number
  repo: string
  baselineUsd: number
  baseline: string
  size: 'small' | 'medium' | 'large'
  files: number
  planSteps: number | null
  predictedUsd: [number, number] | null
  /** The request and weekly-limit estimates when the task began, when recorded. */
  predictedRequests?: [number, number] | null
  predictedPercent?: [number, number] | null
  /** What helper agents cost on top (USD at API prices), when there were any. */
  helperUsd?: number
  /** A short turn (a few requests): kept for history; a learner should not calibrate on it. */
  short?: boolean
  /** Who served the models: anthropic, bedrock, vertex, foundry, mantle or gateway. */
  provider?: string
  /** How the task was paid for: a plan's included usage, usage credits, or per-token API or cloud billing. */
  billing?: 'plan' | 'credits' | 'api'
  /** Ran one step cheaper in stretch mode. */
  stretched?: true
  /** Since 0.5.11: a cheaper start (stretch mode, or learned) really made it cheaper. */
  cheaper?: true
  /** Since 0.5.11: a trial of a cheaper start, one step below the usual one. */
  trial?: true
  /** Since 0.5.11: the earlier task whose files this one had to fix. */
  redoes?: { id: number; endedAt: number }
  /** Before 0.5.11: the explore setting swapped its pick for an equally rated one. */
  explored?: boolean
  /** The person's 👍/👎 and its fixed reason, the commit review's verdict, and the outcome ModelMancer had guessed. */
  feedback?: 'up' | 'down'
  feedbackWhy?: 'quality' | 'value' | 'too-weak' | 'too-costly' | 'wrong' | 'broke'
  review?: 'clean' | 'issues'
  guessed?: 'good' | 'bad' | 'unknown'
  /** The exact Claude model the task ran on (since 0.3). */
  model?: string
  /** The repository's coarse codebase bucket, `language/size/tests` (since 0.3): a label, never a name or path. */
  codebase?: string
  /** Tokens helper agents used on top of the main conversation (input, output and cache); 0 or missing when there were none. */
  helperTokens?: number
  /** Whether the checks (tests, build, lint) passed or failed at the end of the task; missing when none ran. */
  checksAtEnd?: 'pass' | 'fail'
  /** The task ended in a commit (the commit hashes themselves are never exposed). */
  committed?: true
  /** The level shift the task ran at: a label for community data. */
  shift?: number
  /** Whether the commits were undone within 7 days, once checked (on a later session start), and when it was checked (ms). */
  undone?: boolean
  settledAt?: number
}

/** A note for Claude: care with risky work (reminder), or a helper agent that would fit (delegation). */
export type MancerNote = { kind: 'reminder' | 'delegation'; text: string }

export type MancerStatus = {
  version: string
  mode: string
  repo: string
  provider: string
  fable: string
  line: string | null
  category: string | null
  contextTokens: number
  /** Which models the model data describes: evidence about other models should start fresh. */
  generation: string
  /** When the person last ran /mancer forget (ms; 0: never): a learner should forget too. */
  forgotAt: number
  /** The repository's coarse codebase bucket, `language/size/tests`, or null (since 0.3). */
  codebase?: string | null
  /** The Claude plan the person set with /mancer plan (core/plan.ts PLANS), or null (since 0.5.9). */
  plan?: string | null
}

/** What one finished task teaches a learner. */
export type MancerLesson = {
  id: number
  repo: string
  endedAt: number
  category: string
  size: 'small' | 'medium' | 'large'
  startShift: number
  outcome: 'good' | 'bad' | 'unknown'
  usd: number
  helperUsd: number
  requests: number
  quotaUsed: number | null
  risky: boolean
  confidence: number
  corrected: boolean
  wrongCategory: string | null
  escalations: number
  escalationsBy: { kind: 'effort' | 'model'; helped: boolean }[]
  helpers: { job: 'read' | 'review' | 'decide' | 'build' | 'terminal'; category: string; shift: number; verdict: 'good' | 'bad' | null; cheaper?: true }[]
  helpersUsed: number
  folders: string[]
  predicted: { usd: [number, number] | null; requests: [number, number] | null; percent: [number, number] | null }
  features: string[]
  generation: string
  rework?: true
  /** A short turn (a few requests): a learner should not calibrate on it. */
  short?: true
  /** A good outcome backed only by a commit: it teaches at half weight. */
  weak?: true
  /** Ran one step cheaper in stretch mode: `startShift` is that level; the normal start is one higher. */
  stretched?: true
  /** Since 0.5.11: a cheaper start (stretch mode, or learned) really made it cheaper. Without it, a `startShift` below the usual start ran at the usual one. */
  cheaper?: true
  /** Since 0.5.11: a trial of a cheaper start: `startShift` is that level, the normal start is 0. */
  trial?: true
  /** Since 0.8.0: an ordinary task a trial could have been (not risky, not large, no extra care asked): its cost may be compared. */
  alike?: true
  /** What a cheaper start that was raised on the way says about that level, where it differs from `outcome`: a failed check says it was not enough, a risky file or a larger change says nothing. */
  startOutcome?: 'bad' | 'unknown'
  /** Before 0.5.11: the explore setting swapped its pick: a good one teaches at half weight. */
  explored?: true
  /** The person's own verdict and its fixed reason, and the commit review's, when there was one. */
  feedback?: 'up' | 'down'
  feedbackWhy?: 'quality' | 'value' | 'too-weak' | 'too-costly' | 'wrong' | 'broke'
  review?: 'clean' | 'issues'
  /** Since 0.3: the exact model and effort the task ran at, the tool, and the codebase bucket (`language/size/tests`), for per-model learning. */
  model?: string
  effort?: 'low' | 'medium' | 'high' | 'xhigh' | 'max'
  tool?: 'claude-code' | 'opencode' | 'proxy' | 'gemini-cli' | 'route'
  codebase?: string
}

/** Team rules from a dashboard (ModelMancer Team), already filtered to the current repository. */
export type MancerTeamPolicy = {
  version: 1
  /** At most 50. `path` is a glob ([A-Za-z0-9._*{}/,-], no '..', at most 200 characters). */
  rules: {
    path: string
    /** At least this model; Fable only where the plan includes it (otherwise Opus). */
    model?: 'haiku' | 'sonnet' | 'opus' | 'fable'
    /** At least this effort. */
    effort?: 'low' | 'medium' | 'high' | 'xhigh' | 'max'
    /** Review a commit touching these files, even where commit review is off. */
    review?: 'always'
    /** Path risk at least this. */
    risk?: 'risky' | 'critical'
  }[]
  /** Effort floor per kind of work; the higher of this and the repository's applies. */
  effortFloor?: Partial<Record<string, 'low' | 'medium' | 'high' | 'xhigh' | 'max'>>
  /**
   * Newer than 0.3.0 (0.3.0 and older refuse a policy that has it): the exact model the team chose
   * per kind of work, one per model maker (`anthropic`, `openai`, `google`, `xai`, `mistral`,
   * `deepseek`, `qwen`), such as `{ coding: { anthropic: 'claude-sonnet-5-5' } }`. Each tool uses its
   * maker's entry. It replaces ModelMancer's own model choice for that kind of work, even a cheaper
   * one; never for security, debugging, architecture, reasoning or orchestration (refused whole);
   * path rules, effort floors and risky files still raise it; a failing check steps it back up.
   */
  modelFor?: Partial<Record<string, Partial<Record<'anthropic' | 'openai' | 'google' | 'xai' | 'mistral' | 'deepseek' | 'qwen', string>>>>
}

/**
 * Advice for ModelMancer's decisions, applied only within its safety rules (see core/advice.ts):
 * levels never below the floors or more than two up, escalation one to three steps, folders only
 * gain care. Refused whole when malformed or oversized.
 */
export type MancerAdvice = {
  version: 1
  starts: Record<string, number>
  helpers: Record<string, number>
  escalation: Record<string, { maxAuto: number; modelFirst: boolean }>
  split: Record<string, boolean>
  predict: Record<string, { bias: number; widen: number }>
  risky: Record<string, string>
  cats: Record<string, Record<string, number>>
  explain: string[]
  /** Per kind of work: false where stretch mode went wrong too often (it is then skipped there). */
  stretch?: Record<string, boolean>
  /** Per `${repo}|${folder}`: 'always' where commit reviews often found issues, 'skip' where they never do. */
  review?: Record<string, 'always' | 'skip'>
  /** Since 0.5.11: levels below the usual start rest on lessons with `cheaper`, or on a team's budget. Without it they are not applied. */
  cheaper?: true
}

export type MancerQuotaSample = { at: number; weekly: number | null; fiveHour: number | null; weeklyResetsAt?: string; fiveHourResetsAt?: string }

export type MancerForecast = { window: 'weekly' | 'five-hour'; used: number; perHour: number; runsOutAt: number | null; resetsAt: number | null }

export type MancerFit = {
  verdict: 'fits' | 'tight' | 'wont-fit' | 'unknown'
  need: [number, number] | null
  weeklyLeft: number | null
  fiveHourLeft: number | null
  fiveHourNeed: [number, number] | null
  resetsAt: { weekly?: string; fiveHour?: string }
  basis: string
  usd: [number, number] | null
  requests: [number, number] | null
  freshSaving: number | null
}

export type MancerLimits = { last: MancerQuotaSample | null; weekly: MancerForecast | null; fiveHour: MancerForecast | null; fit: MancerFit }

export type Mancer = {
  receipts(input?: { since?: number }): Promise<MancerReceipt[]>
  status(input?: Record<string, never>): Promise<MancerStatus | null>
  limits(input?: Record<string, never>): Promise<MancerLimits | null>
  /** This machine's own learning (numbers and hashed word features), for the person's sync. */
  learned(input?: Record<string, never>): Promise<MancerLearned | null>
  /** Learning from the person's other machines: merged for decisions only, never stored. */
  setPeers(input: { learned: unknown[] }): Promise<{ accepted: number }>
  /** What finished tasks taught, oldest first, after `since` (ms). */
  lessons(input?: { since?: number }): Promise<MancerLesson[]>
  /** Advice from a learner; null clears it. */
  setAdvice(input: { advice: MancerAdvice | null }): Promise<{ accepted: boolean }>
  /** Fresher community defaults than the release shipped. */
  setDefaults(input: { defaults: unknown }): Promise<{ accepted: boolean }>
  /**
   * Team policy from a dashboard: floors per path and kind of work that only add care, and, where an
   * admin turned it on, the team's model per kind of work (`modelFor`). Refused whole when
   * malformed; kept in memory for the session, never stored; null clears it.
   */
  setTeamRules(input: { rules: MancerTeamPolicy | null }): Promise<{ accepted: boolean }>
  /**
   * Since 0.8.12: the notes ModelMancer has for Claude about a prompt about to be sent (risk
   * checklists, a split or hand-off to a helper) or, with `notice`, about a helper's finished report.
   * Worked out on a copy, nothing changes; on mode only. ModelMancer itself sends none to Claude.
   */
  preview(input: { text: string; notice?: boolean }): Promise<{ notes: MancerNote[] }>
  /** Since 0.8.12: the notes kept about one tool call of the main conversation (its tool_use_id), handed over once. */
  notes(input: { call: string }): Promise<{ notes: MancerNote[] }>
  /**
   * Since 0.8.12: whether a commit of these staged files wants one review first (once per diff), with
   * Claude's brief for it; null when it does not. ModelMancer itself only tells the person.
   */
  review(input: { files: string[] }): Promise<{ request: string; labels: string[]; reviewer: string } | null>
  /** Kind of work and size for a piece of text, such as a commit message. */
  classify(input: { text: string }): Promise<{ category: string; size: 'small' | 'medium' | 'large' }>
  /**
   * Since 0.5.6: what a team asks of its members. `sharing`: the team asks members to share
   * anonymous weekly counts, so the sharing question may come sooner, with the team's ask named.
   * Each person still answers for themselves; nothing is turned on. In memory only; null clears it.
   */
  setTeamAsks(input: { sharing: boolean } | null): Promise<{ accepted: boolean }>
  /** Since 0.5.6: the person's answer to the sharing question (the setting "community" decides when it is not "ask"). */
  shareAnswer(): Promise<'yes' | 'no' | 'unasked'>
}

export type MancerLearned = {
  version: 1
  starts: Record<string, { shift: number; byShift: Record<string, { n: number; good: number; bad: number; usd: number }>; changedAt: number; why: string }>
  vocab: Record<string, number>
  vocabUpdates: number
}

declare module 'claude-code' {
  interface EngineInterface {
    mancer: Mancer
  }
}
