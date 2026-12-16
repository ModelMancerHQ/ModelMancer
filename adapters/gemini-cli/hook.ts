// ModelMancer inside Gemini CLI: one handler for the extension's hooks (hooks/hooks.json). Checked
// against google-gemini/gemini-cli main at 1ae374fd57f7 (2026-12-13), v0.73.0:
//
//   BeforeAgent  { session_id, cwd, prompt }           once per user message: the person's words. Its output's
//                hookSpecificOutput.additionalContext is added to the user's request for the model
//                (core/client.ts sendMessageStream, as <hook_context>): a task's starting text goes there.
//   BeforeModel  { session_id, llm_request: { model } } before every model request. Its output may set
//                hookSpecificOutput.llm_request.model; the CLI copies back only the model, the messages and
//                temperature / maxOutputTokens / topP / topK (hookTranslator.ts fromHookLLMRequest).
//                The THINKING LEVEL CANNOT BE SET FROM A HOOK, so Gemini CLI keeps its own (HIGH for Gemini 3
//                and later, defaultModelConfigs.ts) and the pick is made at that level.
//   BeforeTool   { tool_name, tool_input }               before each tool (matched to run_shell_command). Its output
//                { decision: 'deny', reason } blocks that tool alone; the model gets "Tool execution blocked:
//                <reason>" as the tool's error and the turn goes on (hooks/types.ts, core/coreToolHookTriggers.ts):
//                a risky commit is held there for one review.
//   Any output may carry systemMessage: shown to the person, not the model (hooks/hookRunner.ts), so
//                ModelMancer's pick at a new task (Claude Code's status line) and its notes (Claude Code's
//                toasts) go there, within the plugin's toast limits. MODELMANCER_STATUS_LINE=off leaves out
//                the pick, MODELMANCER_STATUS_COST=on adds its cost estimate, MODELMANCER_NOTES=off shows nothing.
//   AfterTool    { tool_name, tool_input, tool_response: { llmContent?, error? } }   commits and test runs, changed
//                files. Its hookSpecificOutput.additionalContext is added to the tool's result
//                for the model (core/coreToolHookTriggers.ts): the plugin's mid-task risk reminder goes there.
//   SessionEnd   the open task ends: its receipt and, when it can teach, its outcome record
//
// Each hook runs as its own process, so a conversation's state (pick, signals, counts; never its text)
// is kept in ~/.modelmancer/state/gemini-cli-<session>.json. Model and thinking level both change only
// through the proxy (API-key mode, GOOGLE_GEMINI_BASE_URL); when the CLI points there, these hooks step aside.
//
// Output: JSON on stdout, nothing else; anything wrong prints {} and lets Gemini CLI carry on.

import { type AdapterReceipt, contextFor, type Conversation, currentPick, finishedRecords, forPerson, holdCommit, onPlanList, onReviewReport, onUsage, opinionAsk, type OpinionAsk, takeRework, workRef, type WorkRef, learningOf, noteAsked, noticeModels, observeNote, weekNoteFor, reviewText, type SeenModels, watchFinished, type WatchMemory, notesFor, onFileChanged, finishOpen, type Finished, newConversation, onCommand, onUserText, type OutcomeRecord, pickLine, type Settings } from '../engine'
import type { NudgeMemory } from '../../core/session'
import type { Opinion } from '../../core/second'
import { EFFORTS, type Effort, type Tier, TIERS } from '../../core/models'
import { PROVIDER_TABLES, type ProviderOutcomes, providerModel } from '../../core/providers'
import type { RepoFacts } from '../../cli/route'
import type { TeamPolicy } from '../../core/policy'
import type { AddonLearning } from '../addon'
import { toolCheckOff } from '../versioncheck'
import { settingsNote, welcomeNote } from '../../core/words'

/** How Gemini CLI switches ModelMancer on, said in its notes. */
export const GEMINI_APPLY = 'modelmancer on applies it.'

/** The thinking level Gemini CLI sends for Gemini 3 and later (defaultModelConfigs.ts): what runs. */
export const CLI_THINKING: Effort = 'high'

/** Names Gemini CLI resolves itself (models.ts): the session's main model, which may be switched. */
export const CLI_ALIASES: readonly string[] = ['auto', 'pro', 'flash', 'auto-gemini-3', 'auto-gemini-2.5']

export interface HookIO {
  env: Record<string, string | undefined>
  now(): number
  repo(cwd: string): RepoFacts
  readOutcomes(): ProviderOutcomes | null
  readConversation(id: string): Conversation | null
  writeConversation(id: string, c: Conversation): void
  writeRecord(r: OutcomeRecord): void
  writeReceipt(r: AdapterReceipt): void
  log(line: string): void
  /** Team rules an add-on handed over in this hook run (adapters/addon.ts); absent or null: none. */
  policy?: () => TeamPolicy | null
  /** What the add-on handed over besides team rules: peers' learning, a learner's advice, community defaults. */
  learning?: () => AddonLearning
  /** The staged files' paths in this folder's repository (git diff --cached --name-only); null when unknown. */
  stagedFiles?(dir: string): string[] | null
  /** What the command-line tools last saw in the model tables (models.json), and keeping what they hold now. */
  seenModels?(): SeenModels | null
  keepSeenModels?(m: SeenModels): void
  /** This tool's receipts since a time, and the week its weekly note was given (weeks.json). */
  receipts?(from: number): AdapterReceipt[]
  notedWeek?(): string | null
  noteWeek?(week: string): void
  /** This tool's watched tasks and observe-mode nudge (observe.json): read, and a change applied to it read fresh. */
  watch?(): WatchMemory
  updateWatch?(f: (m: WatchMemory) => WatchMemory | null): void
  /** The sharing question (adapters/share.ts shareQuestion) when it is time, or null; `shown()` once it is on screen. */
  shareQuestion?(): { text: string; shown(): void } | null
  /** Whether Gemini CLI showed ModelMancer's welcome note already, and remembering that it did. */
  welcomed?(): boolean
  markWelcomed?(): void
  /** This message's second opinion, asked before the hook ran (opinionFor, adapters/opinion.ts); absent: not asked. */
  opinion?(): { opinion: Opinion | null } | null
  /** Tasks finished lately in this repository, with their files (recent.json), and keeping or dropping one. */
  recent?(repo: string): WorkRef[]
  addRecent?(ref: WorkRef): void
  dropRecent?(ref: WorkRef): void
  /** The fresh-session advice's memory across Gemini CLI's sessions (nudges.json). */
  freshNudge?(): NudgeMemory | null
  keepFreshNudge?(m: NudgeMemory): void
}

const pickOne = <T extends string>(v: string | undefined, allowed: readonly T[]): T | null => (v && (allowed as readonly string[]).includes(v) ? (v as T) : null)

export function modeOf(env: Record<string, string | undefined>): 'on' | 'observe' | 'off' {
  return pickOne(env.MODELMANCER_MODE, ['on', 'observe', 'off'] as const) ?? 'observe'
}

/** Whether Gemini CLI sends its requests to the ModelMancer proxy (it then sets model and thinking itself). */
export function viaProxy(env: Record<string, string | undefined>): boolean {
  const u = env.GOOGLE_GEMINI_BASE_URL
  if (!u) return false
  try {
    return ['127.0.0.1', 'localhost', '[::1]', '::1'].includes(new URL(u).hostname)
  } catch {
    return false
  }
}

/** The Gemini models this setup may use: MODELMANCER_GEMINI_MODELS (comma list), else Google's table. */
export function offered(env: Record<string, string | undefined>): string[] {
  const table = PROVIDER_TABLES.google.models.map((m) => m.id)
  const want = (env.MODELMANCER_GEMINI_MODELS ?? '').split(',').map((s) => s.trim()).filter(Boolean)
  const only = want.length ? table.filter((id) => want.includes(id)) : table
  return only
}

/**
 * Before the hook runs: whether this prompt gets a second opinion (off unless
 * MODELMANCER_SECOND_OPINION=on), and what to ask; hook.mjs then asks with the Gemini key from the
 * environment (adapters/opinion.ts) and hands the answer in through io.opinion.
 */
export function opinionFor(input: any, io: HookIO): OpinionAsk | null {
  if (input?.hook_event_name !== 'BeforeAgent' || typeof input.prompt !== 'string') return null
  const id = typeof input.session_id === 'string' && input.session_id ? input.session_id : 'default'
  try {
    const st = settings(io, typeof input.cwd === 'string' ? input.cwd : '')
    return opinionAsk(io.readConversation(id) ?? newConversation('google'), input.prompt.slice(0, 64 * 1024), st)
  } catch {
    return null
  }
}

function settings(io: HookIO, cwd: string): Settings {
  let outcomes: ProviderOutcomes | null = null
  try {
    outcomes = io.readOutcomes()
  } catch {
    outcomes = null
  }
  const own = pickOne(io.env.MODELMANCER_EFFORT, EFFORTS)
  // No split suggestions or helper nudges: helpers here cannot get a model of their own, so they would
  // save nothing (no delegation policy either). Risk reminders only. Not confirmed: whether BeforeModel
  // runs for a subagent's requests and tells them apart from the session's own; until a real run shows
  // it, a helper keeps the session's model rather than risk switching the main conversation's.
  // A request for a model outside Google's table (a utility model) is never switched (BeforeModel).
  // Picks are made at the level Gemini CLI actually runs (it cannot be changed from a hook): each model
  // is weighed at that level only, so a stronger model is taken where it cannot reach the need. Your own
  // effort (MODELMANCER_EFFORT) still sets how much the task needs, as everywhere else.
  const repo = io.repo(cwd || '.')
  const recent = (() => {
    try {
      return io.recent?.(repo.name) ?? null
    } catch {
      return null
    }
  })()
  const freshMemory = (() => {
    try {
      return io.freshNudge?.() ?? null
    } catch {
      return null
    }
  })()
  const opinion = (() => {
    try {
      return io.opinion?.() ?? null
    } catch {
      return null
    }
  })()
  return { ...(opinion ? { opinion } : {}), secondOpinion: io.env.MODELMANCER_SECOND_OPINION === 'on', recent, freshMemory, tool: 'gemini-cli', provider: 'google', mode: modeOf(io.env) === 'on' ? 'on' : 'observe', floor: pickOne(io.env.MODELMANCER_FLOOR, TIERS) ?? ('haiku' as Tier), effort: own, fixedEffort: CLI_THINKING, fable: 'off', repo, outcomes, only: offered(io.env), policy: io.policy?.() ?? null, ...learningOf(io.learning), reminders: io.env.MODELMANCER_REMINDERS !== 'off', delegation: false, commitReview: pickOne(io.env.MODELMANCER_COMMIT_REVIEW, ['risky', 'always', 'off'] as const) ?? 'risky', reviewer: 'self', stretch: pickOne(io.env.MODELMANCER_STRETCH, ['auto', 'on', 'off'] as const) ?? 'auto' }
}

/** The pick at the thinking level that actually runs (the model's nearest one when it lacks HIGH). */
function atCliLevel(c: Conversation): Conversation {
  const fix = <T extends { model: string; effort: Effort }>(p: T): T => {
    const m = providerModel('google', p.model)
    return m && m.efforts.includes(CLI_THINKING) ? { ...p, effort: CLI_THINKING } : p
  }
  return { ...c, pick: c.pick ? fix(c.pick) : null, task: c.task ? { ...c.task, pick: fix(c.task.pick) } : null }
}

function finish(f: Finished | null, st: Settings, io: HookIO): void {
  if (!f) return
  const { receipt, record } = finishedRecords(f, st, io.now())
  if (receipt) io.writeReceipt(st.mode === 'observe' ? ({ ...receipt, observe: true } as AdapterReceipt) : receipt)
  // Observe: Gemini CLI's own model ran, not the pick: nothing to teach about the pick.
  if (record && st.mode === 'on') io.writeRecord(record)
  // Observe: the pick against the model Gemini CLI asked for, counted for the nudge as in Claude Code.
  if (st.mode === 'observe' && io.updateWatch) io.updateWatch((m) => {
    const watched = watchFinished(m.watched, f, st)
    return watched === m.watched ? null : { ...m, watched }
  })
  // Its files, to notice when they need fixing again (rework), as Claude Code keeps its recent tasks.
  const ref = st.mode === 'on' ? workRef(f, st, io.now()) : null
  if (ref) io.addRecent?.(ref)
}

/** A task found to need rework: counted once, as a failure for its model and kind of work (engine.ts takeRework). */
function reworked(c: Conversation, io: HookIO): Conversation {
  const r = takeRework(c, io.now())
  if (!r.rework) return c
  try {
    if (r.record) io.writeRecord(r.record)
    io.dropRecent?.(r.rework)
    if (r.note) io.log(r.note)
  } catch {
    // at worst it is not counted
  }
  return r.conversation
}

/** About four characters a token (Gemini's own rule of thumb): the request's text, measured, never kept. */
export const CHARS_PER_TOKEN = 4

/** The text of the last model message in a request (the answer before it), or ''. Read, never kept. */
export function lastAnswerText(messages: unknown): string {
  if (!Array.isArray(messages)) return ''
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i] as { role?: unknown } | null
    if (!m || typeof m !== 'object' || (m.role !== 'model' && m.role !== 'assistant')) continue
    const out: string[] = []
    let seen = 0
    const walk = (x: unknown, depth: number): void => {
      if (seen++ > 50_000 || depth > 12) return
      if (typeof x === 'string') out.push(x)
      else if (Array.isArray(x)) for (const y of x) walk(y, depth + 1)
      else if (x && typeof x === 'object') for (const [k, y] of Object.entries(x)) if (k !== 'role') walk(y, depth + 1)
    }
    walk(m, 0)
    return out.join('\n')
  }
  return ''
}

/** The estimated tokens of the last model message in a request (the answer before it), or 0. */
export function lastAnswerTokens(messages: unknown): number {
  if (!Array.isArray(messages)) return 0
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i] as { role?: unknown } | null
    if (m && typeof m === 'object' && (m.role === 'model' || m.role === 'assistant')) return textTokens([m]) ?? 0
  }
  return 0
}

/** The estimated tokens of a request's messages (their text at any depth, not the role labels), or null when there are none. */
export function textTokens(messages: unknown): number | null {
  if (!Array.isArray(messages) || !messages.length) return null
  let chars = 0
  let seen = 0
  const walk = (x: unknown, depth: number): void => {
    if (seen++ > 200_000 || depth > 12) return
    if (typeof x === 'string') chars += x.length
    else if (Array.isArray(x)) for (const y of x) walk(y, depth + 1)
    else if (x && typeof x === 'object') for (const [k, y] of Object.entries(x)) if (k !== 'role') walk(y, depth + 1)
  }
  walk(messages, 0)
  return Math.round(chars / CHARS_PER_TOKEN)
}

/** Lines for the person's screen (systemMessage), unless MODELMANCER_NOTES=off. */
function onScreen(lines: readonly string[], io: HookIO): { systemMessage?: string } {
  return lines.length && io.env.MODELMANCER_NOTES !== 'off' ? { systemMessage: lines.join('\n') } : {}
}

/** Handles one hook call; returns what to print on stdout. */
export function handle(input: any, io: HookIO): Record<string, unknown> {
  const mode = modeOf(io.env)
  if (mode === 'off' || viaProxy(io.env) || !input || typeof input !== 'object') return {}
  const event = String(input.hook_event_name ?? '')
  const id = String(input.session_id ?? 'default')
  const cwd = typeof input.cwd === 'string' ? input.cwd : '.'
  const st = settings(io, cwd)
  let c = io.readConversation(id) ?? newConversation('google')

  if (event === 'BeforeAgent') {
    // A session's first message: models new in the tables since these tools last looked, as Claude Code
    // notices them at a session's start.
    let fresh: string | null = null
    if (!c.lastPromptAt && io.seenModels) {
      try {
        const n = noticeModels(io.seenModels())
        if (n.next) io.keepSeenModels?.(n.next)
        fresh = n.note
      } catch {
        fresh = null
      }
    }
    if (fresh) c = { ...c, notes: [...(c.notes ?? []), fresh] }
    // A variable set to something it does not take: said once a session, with what applies instead.
    const wrong = c.lastPromptAt ? null : settingsNote([{ name: 'MODELMANCER_MODE', value: io.env.MODELMANCER_MODE, takes: ['on', 'observe', 'off'], used: 'observe' }])
    if (wrong) c = { ...c, notes: [...(c.notes ?? []), wrong] }
    // Once a week, at the first session: Claude Code's line about last week, from Gemini CLI's receipts.
    if (!c.lastPromptAt && io.receipts && io.notedWeek && io.noteWeek) {
      try {
        const w = weekNoteFor('gemini-cli', io.receipts(io.now() - 15 * 86400_000), io.notedWeek(), io.now())
        if (w.week) io.noteWeek(w.week)
        if (w.note) c = { ...c, notes: [...(c.notes ?? []), w.note] }
      } catch {
        // nothing to note
      }
    }
    // The first time: what ModelMancer does here, how to switch it on, where it says why (core/words.ts welcomeNote).
    let welcome: string | null = null
    if (!c.lastPromptAt && io.welcomed && io.markWelcomed && io.env.MODELMANCER_NOTES !== 'off') {
      try {
        if (!io.welcomed()) {
          welcome = welcomeNote(mode, 'modelmancer on', 'modelmancer receipt', toolCheckOff(io.env) ? null : 'MODELMANCER_VERSION_CHECK=off')
          io.markWelcomed()
        }
      } catch {
        welcome = null
      }
    }
    // Community sharing, with the Claude Code plugin's timing (adapters/share.ts shareQuestion): on screen
    // only, remembered as asked once it is shown.
    let ask: { text: string; shown(): void } | null = null
    if (!c.lastPromptAt && io.shareQuestion && io.env.MODELMANCER_NOTES !== 'off') {
      try {
        ask = io.shareQuestion()
      } catch {
        ask = null
      }
    }
    const text = typeof input.prompt === 'string' ? input.prompt.slice(0, 64 * 1024) : null
    const r = onUserText(c, text, st, io.now())
    c = atCliLevel(r.conversation)
    finish(r.finished, st, io)
    if (r.nudge) io.keepFreshNudge?.(r.nudge)
    // With what the message pinned: what runs, not only what ModelMancer would pick.
    const runs = currentPick(c, st) ?? c.pick
    if (r.newTask && runs) io.log(pickLine(runs, mode === 'observe', true, null, GEMINI_APPLY))
    // Observing because nothing was set: after enough watched tasks, the plugin's note on switching it on.
    if (r.newTask && io.watch && io.updateWatch) {
      const n = observeNote(io.watch(), st, io.env.MODELMANCER_MODE === 'observe', io.now())
      if (n.note && n.next) {
        io.updateWatch(() => n.next)
        c = { ...c, notes: [...(c.notes ?? []), n.note] }
      }
    }
    // The plugin's notes on this message (a follow-up's step), after the pick.
    const said = notesFor(c, currentPick(c, st))
    for (const line of said.notes) io.log(line)
    // On screen: the pick at a new task (as Claude Code's status line shows it) and the notes (its toasts).
    const shown = forPerson(said.conversation, said.notes, io.now())
    c = shown.conversation
    io.writeConversation(id, c)
    // The pick line without the cost estimate unless asked for, as Claude Code's statusLine / statusCost options.
    const status = r.newTask && runs && !c.off && io.env.MODELMANCER_STATUS_LINE !== 'off'
    const lines = [...(welcome ? [welcome] : []), ...(status ? [pickLine(runs!, mode === 'observe', io.env.MODELMANCER_STATUS_COST === 'on', null, GEMINI_APPLY)] : []), ...shown.lines, ...(ask ? [ask.text] : [])]
    if (welcome) io.log(welcome)
    if (ask) {
      io.log(ask.text)
      ask.shown()
    }
    // The plugin's risk reminders, beside the person's words (on mode only).
    return {
      ...(r.context.length ? { hookSpecificOutput: { hookEventName: 'BeforeAgent', additionalContext: r.context.join('\n\n') } } : {}),
      ...onScreen(lines, io),
    }
  }

  if (event === 'BeforeModel') {
    const requested = typeof input.llm_request?.model === 'string' ? input.llm_request.model : null
    // Only the session's main model is switched: requests for a model outside Google's table (a utility
    // model, Gemma, 2.5) keep theirs.
    const main = requested !== null && (CLI_ALIASES.includes(requested) || PROVIDER_TABLES.google.models.some((m) => m.id === requested))
    // Its hooks get no token counts, so a main request's usage is estimated from its text (about four
    // characters a token): what it sends, and the answer before it (the last model message); nothing of
    // the text is kept. The conversation's size for the fresh-session advice comes from the same count.
    // Other requests (utility models) only count as requests.
    // A held commit is reviewed by the main model here: its answer's last REVIEW line is the verdict.
    if (main && c.task?.reviewPending) c = onReviewReport(c, lastAnswerText(input.llm_request?.messages))
    if (main) {
      const size = textTokens(input.llm_request?.messages)
      const pickNow = currentPick(c, st)
      const runs = mode === 'on' && pickNow && st.only?.includes(pickNow.model) ? pickNow.model : requested
      c = onUsage(c, runs, { input: size ?? 0, output: lastAnswerTokens(input.llm_request?.messages), cacheRead: 0, cacheWrite: 0 })
      if (c.task) c = { ...c, task: { ...c.task, estimated: true } }
    } else if (c.task) c = { ...c, task: { ...c.task, usage: { ...c.task.usage, requests: c.task.usage.requests + 1 } } }
    // The model Gemini CLI asked for (a model in Google's table; an alias says nothing), at the task's first request.
    if (main) c = noteAsked(c, requested, CLI_THINKING)
    io.writeConversation(id, c)
    const pick = currentPick(c, st)
    if (mode !== 'on' || !pick || !main || pick.model === requested || !st.only?.includes(pick.model)) return {}
    return { hookSpecificOutput: { hookEventName: 'BeforeModel', llm_request: { model: pick.model } } }
  }

  if (event === 'BeforeTool') {
    const command = input.tool_input?.command
    if (input.tool_name !== 'run_shell_command' || typeof command !== 'string' || !/\bgit\s+(commit|push)\b/.test(command)) return {}
    // A risky commit is held for one review, as in Claude Code; Gemini CLI's helpers cannot get a model, so the
    // main model reviews it, on the reviewer's model until the next commit goes through (engine.ts holdCommit).
    const where = [input.tool_input?.dir_path, input.tool_input?.directory].find((x) => typeof x === 'string' && x)
    const dir = !where ? cwd : where.startsWith('/') ? where : `${cwd.replace(/\/+$/, '')}/${where}`
    const r = holdCommit(c, command, io.stagedFiles?.(dir) ?? null, st)
    io.writeConversation(id, r.conversation)
    if (!r.held) return {}
    io.log(`ModelMancer: held a commit for one review: ${r.held.labels.join(', ')}`)
    return { decision: 'deny', reason: reviewText(r.held, st) }
  }

  if (event === 'AfterTool') {
    const command = input.tool_input?.command
    // The plugin's handling of checks and changed files (adapters/engine.ts carryOn); only the model can change here.
    const res = input.tool_response ?? {}
    if (input.tool_name === 'run_shell_command' && typeof command === 'string') {
      // What the command printed: read to tell kinds of failure apart, never kept.
      const output = [res.error?.message, res.error, res.llmContent, res.returnDisplay].filter((x) => typeof x === 'string').join('\n')
      c = reworked(atCliLevel(onCommand(c, command, !!res.error, st, output, io.now(), cwd)), io)
    } else if (/todo/i.test(String(input.tool_name ?? '')) && Array.isArray(input.tool_input?.todos) && !res.error) {
      // The agent's to-do list (Gemini CLI's write_todos, its name and `todos` field not verified here):
      // its steps are the task's size, as TodoWrite in Claude Code.
      c = atCliLevel(onPlanList(c, input.tool_input, st, io.now()))
    } else if ((input.tool_name === 'write_file' || input.tool_name === 'replace') && typeof input.tool_input?.file_path === 'string' && !res.error) {
      // A file the agent changed: team path rules, and its risk raises the pick as in Claude Code (only the path is kept).
      c = reworked(atCliLevel(onFileChanged(c, input.tool_input.file_path, cwd, st, io.now())), io)
    }
    // No read-streak or huge-output nudges: they suggest a helper on a cheaper model, which Gemini CLI cannot give one.
    const n = notesFor(c, currentPick(c, st))
    for (const line of n.notes) io.log(line)
    // The plugin's text for the model (a risk reminder, a nudge), beside this tool's result as in Claude Code.
    const x = contextFor(n.conversation)
    const shown = forPerson(x.conversation, n.notes, io.now())
    io.writeConversation(id, shown.conversation)
    return {
      ...(x.context.length ? { hookSpecificOutput: { hookEventName: 'AfterTool', additionalContext: x.context.join('\n\n') } } : {}),
      ...onScreen(shown.lines, io),
    }
  }

  if (event === 'SessionEnd') {
    const r = finishOpen(c)
    finish(r.finished, st, io)
    io.writeConversation(id, r.conversation)
    return {}
  }
  return {}
}
