// ModelMancer for Claude Code: a thin adapter between Claude Code's plugin hooks and the pure
// engine in ../core. Every hook fails open: on any internal error it passes the request through
// unchanged, and after repeated errors ModelMancer switches itself off for the session.

import type { Register } from 'claude-code'
import { readToolReceipts, RECEIPT_TOOLS } from '../adapters/share'
import { adviceReview } from '../core/advice'
import { foldersUp, modelIn, ownModel as agentOwnModel, shippedModel, type AgentSource } from '../core/agents'
import { agentCategory, ownWords, parseOverrides } from '../core/classify'
import { codebaseKey, codebaseOf } from '../core/codebase'
import { COMMUNITY_URL, CONSENT_TEXT, CONSENT_VERSION, countNudge, emptyFeatureCounts, hasCounts, isoWeek, previewText, SHARE_LEAD, SHARE_LEAD_SHORT, SHARE_TEAM_LEAD, sharedOutcomes, type PickCells } from '../core/community'
import { COMMUNITY_DEFAULTS } from '../core/community-defaults'
import { checkBrief, DELEGATION_POLICY, RESULT_FOOTER } from '../core/delegation'
import { helperNotice } from '../core/handback'
import { buildHistory, historyPreviewText, historyShareBlock } from '../core/history'
import { ASK_FILE, claimWeek, cliSharing, heldNo, readSharedText, releaseWeek, SHARED_FILE, weekFree, withInstall, type SharedCommunity } from '../core/install'
import { emptyLearned, type FeedbackReason, learnVocab, REASON_LABEL, REASON_SHORT, REASONS_FOR } from '../core/learn'
import { costScaleOf, ratesOf, weeklyRisk } from '../core/ledger'
import { DATA_AS_OF, type Effort, effortPerMessage, MODEL_IDS, providerFrom, type Tier, tierOf } from '../core/models'
import { showNote, type Shown } from '../core/notices'
import { parseTeamRules, relativePath } from '../core/paths'
import { parsePicks, PICKS_FILE, weekPicks } from '../core/picks'
import { parsePlan, PLAN_NAMES, PLANS, planText, type Plan } from '../core/plan'
import { learnOutput, tierRank } from '../core/planner'
import { policyFloors } from '../core/policy'
import { providerOfModel } from '../core/providers'
import { RELEASE as VERSION } from '../core/release'
import { parseLog, projectFolderName, readPlan, replayArgs, replayTasks, summarizeReplay, type LogFile } from '../core/replay'
import { accuracyText, exportLearned, fitText, forecastText, learnedText, logText, receiptText, replayText, statusText, weekNote, weekReport, weekStart } from '../core/report'
import { diffId, needsReview, reviewRequest } from '../core/review'
import { areaTerms } from '../core/scope'
import { merge, parseOpinion, promptFor, SECOND_OPINION_DEFAULTS, shouldAsk, SYSTEM } from '../core/second'
import { appHandoff, applied, applyRead, CACHE_SHOW_TOKENS, cacheEnds, cacheNote, commandFiles, contextAdvice, costSuffix, emptyWatched, feedbackThanks, fitCheck, fitUpdate, forecast, freshNudge, giveFeedback, HANDOFF_PROMPT, levelOf, markWrong, noteLift, noteRan, noteStartFit, nudgeAfterTask, observeNudge, onAgentSpawn, onClear, onCommand, onCopy, onFileChange, onHelperId, onHelperOwnEffort, onHelperReport, onHelperStart, onHelperUsage, onMainResponse, onMainTool, onPlanTool, onPrompt, onReviewHeld, recordQuota, SHORTEN_KEEP, stretchWanted, watchedSummary, withCacheInfo, withImporters, withOwn, type Mode, type Receipt, type Task } from '../core/session'
import { dropStaleHashes, dueForSettling, SETTLE_UNTIL_MS, settleReceipt, type CommitState } from '../core/settle'
import { currentPicks, modelVerdict, noticeModels, tableModels, verdictText } from '../core/verdict'
import { type CheckMemory, isNewerVersion, planCheck, readLatest, storedCheckMemory, syncedCopy, trafficOff, updateNotice, VERSION_CHECK_KEY, VERSION_TIMEOUT_MS, versionText, type UpdatePath } from '../core/versioncheck'
import { localDate, localTime, notOneOf, plural, SUPPORT_EMAIL, welcomeNote } from '../core/words'
import { addonLine, MANCER_COMMANDS, MANCER_HELP, modelsLine, pinsSaid, saidWrong } from './command'
import { available, cap, change, consentCurrent, type Ctx, env, freshCommunity, live, log, MAX_ERRORS, modelId, newCtx, now, optionsNote, optionsOf, ratesNow, sharing, wantsToShare } from './context'
import { AGENT_FILES, AGENT_FOLDERS, inside, POLICY_ID, policyFallback, sentRender } from './helpers'
import { checkCost, learnRework, logReading, logSpend, MAX_FILES, recordFinished, weeklyForecast } from './learning'
import { working } from './notices'
import { mancerNoun } from './noun'
import { AUTOMATIC, FROM_PERSON, noteUnsure, READING_COMMAND, readingOn, readingTier, readRowDue } from './reading'
import { READ_CHUNK, replayEnv, type ReplayRun, replayWords } from './replay'
import { bandAfterPrompt, bandWanted, compacted, type Kept, maybeObserveNudge, modeChosen, modeReply, SHARE_NO, SHARE_THANKS, shareDue, shareMoment, TURN_ON_NO } from './rows'
import { contribution } from './sharing'
import { fromStored, pinModel, SAVE_TRIES, saveFailed } from './stored'
import { launched } from './tool-result'
export { mancerNoun } from './noun'
export { modeReply } from './rows'



/**
 * The person's own model, asked before a prompt is read: the first request, which also tells the
 * effort, comes only after the task was planned. A model ModelMancer does not know changes nothing.
 */
async function ownModel($: any, c: Ctx): Promise<void> {
  const own = tierOf(await $.session.model().catch(() => null))
  if (own) c.s = withOwn(c.s, own, c.s.baseTier === own ? c.s.baseEffort : null, env(c))
}


/** A notice that a helper is done: its report is checked, and what is missing goes beside it. */
function reported($: any, c: Ctx, text: string): string[] {
  const n = helperNotice(text)
  if (!n || (n.report === null && !n.failed)) return []
  const r = onHelperReport(c.s, n, n.failed, n.report ?? '', now())
  c.s = r.state
  if (r.note) log(c, 'helper', 'its report was incomplete')
  return r.note && c.s.mode === 'on' && c.opt.delegation ? [r.note] : []
}


export const register: Register = (on, options) => {
  const c = newCtx(optionsOf(options))
  c.settingsNote = optionsNote(options)
  live.c = c
  /** The session start has read what was stored. */
  let started = false

  on('engine.create', async ($, e, next) => {
    const beneath = await next(e)
    return { ...beneath, mancer: mancerNoun() }
  })

  // -------------------------------------------------------------------------------------------
  // Session start: read settings, plan, the repo's team rules and what was learned before.

  on('session.start', async ($, e, next) => {
    const r = await next(e)
    await safe($, c, 'start', undefined, async () => {
      // The desktop app runs Claude Code without a prompt of its own (isInteractive false) and says it is there by attaching.
      c.interactive = e.isInteractive || c.attached
      c.greeted = false
      c.cwd = e.cwd
      c.updatePath = await updatePathNow($)
      const unset = () => undefined
      c.provider = providerFrom({
        bedrock: await $.env.get('CLAUDE_CODE_USE_BEDROCK').catch(unset),
        vertex: await $.env.get('CLAUDE_CODE_USE_VERTEX').catch(unset),
        foundry: await $.env.get('CLAUDE_CODE_USE_FOUNDRY').catch(unset),
        mantle: await $.env.get('CLAUDE_CODE_USE_MANTLE').catch(unset),
        baseUrl: await $.env.get('ANTHROPIC_BASE_URL').catch(unset),
      })
      const sessionRepo = await $.session.repo().catch(() => null)
      c.repo = String((sessionRepo as any)?.name ?? (sessionRepo as any)?.root ?? c.cwd).split('/').slice(-1)[0] || 'unknown'
      const held = await readStore($).catch(() => null)
      const stored = fromStored(held?.value)
      if (stored) c.saved = stored
      // Anything this session changed before the store was read is kept on top of it.
      c.persisted = c.changes.reduce((p, f) => f(p), c.saved)
      // Fable: "auto" never spends extra on its own. It suggests Fable (credits) where Fable
      // exists; people whose plan includes Fable set fable to "included".
      // How the session pays: a cloud provider or an API key per token; a claude.ai login from its plan.
      const id = (await $.session.identity().catch(() => null)) as { kind?: string } | null
      c.billing = ['bedrock', 'vertex', 'foundry', 'mantle'].includes(c.provider) || (id?.kind && ['api-key', 'console'].includes(id.kind)) ? 'pay-per-use' : id?.kind === 'claude.ai' ? 'subscription' : null
      c.fable = c.opt.fable === 'auto' ? (c.provider === 'gateway' ? 'off' : 'credits') : c.opt.fable
      // Team rules from the repository.
      // Team rules live at the repository root, wherever in the repository the session started.
      const root = String((sessionRepo as any)?.root ?? c.cwd)
      c.root = root
      c.files = await trackedFiles($, root)
      c.codebase = codebaseOf(c.files)
      // Receipts from before 0.3 name only a tier: pin them to the model it meant, once, before a new model takes the tier.
      const pinned = c.persisted.receipts.map(pinModel)
      if (pinned.some((r, i) => r !== c.persisted.receipts[i])) {
        change(c, (p) => ({ ...p, receipts: p.receipts.map(pinModel) }))
        c.dirty = true
      }
      const raw = await $.fs.read(`${root}/.modelmancer.json`).catch(() => null)
      if (typeof raw === 'string') {
        const parsed = parseTeamRules(raw)
        c.team = parsed.rules
        c.teamPaths = parsed.pathRules
        c.teamWarnings = parsed.warnings
      }
      await $.command.register({ name: 'mancer', description: 'ModelMancer: status, receipt, week, forecast, plan, share and more (/mancer help lists them)', argumentHint: '[help|status|on|observe|off|week|receipt|fit|forecast|…]' }).catch(() => {})
      show($, c)
      await settleCommits($, c).catch(() => {})
      await syncInstall($, c).catch(() => {})
      started = true
      greet($, c)
      await communityUpload($, c)
    })
    return r
  })

  // An app joined: a person is there, though the session itself has no prompt. It stays so when the
  // app leaves (it does so when another session is opened), so a task never changes model over it.
  on('session.attach', async ($, e, next) => {
    const r = await next(e)
    await safe($, c, 'attach', undefined, async () => {
      c.attached = true
      if (c.interactive && c.greeted) return
      c.interactive = true
      // Before the session start has read the store, it does this itself.
      if (!started) return
      greet($, c)
      show($, c)
      await save($, c)
    })
    return r
  })

  // -------------------------------------------------------------------------------------------
  // Prompts: overrides, task changes, pace, reminders.

  on('prompt.submit', async ($, e, next) => {
    if (e.command || e.isMeta) return next(e)
    working(c)
    if (e.turnId) c.wrote = true
    if (AUTOMATIC.includes(e.origin?.kind)) {
      const said = e.origin?.kind === 'task-notification' && c.s.mode !== 'off' ? await safe($, c, 'helper report', [] as string[], () => reported($, c, String(e.text ?? ''))) : []
      return next(said.length ? ({ ...e, context: [...((e as any).context ?? []), ...said] } as any) : e)
    }
    let alone: string | null = null
    const result = await safe($, c, 'prompt', null, async () => {
      await ownModel($, c)
      const before = c.s
      const r = onPrompt(c.s, e.text, env(c))
      c.s = r.state
      bandAfterPrompt(c)
      const { overrides } = parseOverrides(e.text)
      modeChosen(c, overrides.map((o) => o.kind))
      // Nothing but m: words: the message ends here, and what they did is said as its answer (an image is sent on).
      if (overrides.length && !r.text.trim() && !e.attachments?.length) alone = [...(r.wrong ? [`${saidWrong(c, r.wrong)} (Not sent to Claude.)`] : []), ...r.notes, ...pinsSaid(overrides, c.s.mode)].join('\n') || 'ModelMancer: noted.'
      if (r.kind === 'new-task') {
        // Only what the person sent: not another session's, a channel's, a schedule's or a plugin's message.
        if (FROM_PERSON.includes(e.origin?.kind)) {
          noteUnsure(c)
          await secondOpinion($, c, r.text)
        }
      }
      if (r.finished) recordFinished(c, r.finished)
      // Corrections teach the vocabulary, once, in the prompt where the pin is typed: a stronger pin
      // means the pick was too weak, a weaker one that it was too strong.
      if (r.pinnedNow && c.s.task?.choice) {
        const diff = tierRank(r.pinnedNow) - tierRank(c.s.task.choice.tier)
        const text = c.s.task.text
        if (diff !== 0) change(c, (p) => ({ ...p, learned: learnVocab(p.learned, text, diff > 0 ? 1 : -1) }))
      }
      if (r.wrong && alone === null) toast($, c, saidWrong(c, r.wrong, r.kind === 'new-task' ? before : c.s))
      // A mode change is important: it says what ModelMancer does from now on.
      if (alone === null) for (const n of r.notes) toast($, c, n, n.startsWith('ModelMancer is '))
      if (r.split) log(c, 'split', c.s.mode === 'on' ? `suggested ${r.split.line}` : `would suggest ${r.split.line}`)
      if (r.kind === 'new-task') {
        const f = fitCheck(c.s, c.persisted.fit, env(c))
        // An unrelated task in a long conversation: suggest a fresh session (rate-limited, backs off).
        // A row asks once the task is done (rows.ts shortenRow): a note now could not be acted on.
        const at = now()
        change(c, (p) => ({ ...p, nudge: nudgeAfterTask(p.nudge, at, false) }))
        const unrelated = !!freshNudge(c.s, env(c), c.persisted.nudge, f)
        // A long one otherwise: once, and again only when it grew by another 100k tokens.
        const long = !!contextAdvice(c.s) && c.s.contextTokens >= c.contextAdvisedAt + 100_000 && at - c.persisted.nudge.lastAt >= 3600_000
        if ((unrelated || long) && c.interactive && at >= c.persisted.nudge.snoozeUntil) c.shortenRow = { armed: true, shown: false, done: false }
        maybeObserveNudge(c)
        c.s = noteStartFit(c.s, f)
        // A fit warning once per verdict and limit window in a session: the same warning at every task is noise.
        const fit = fitText(f, now())
        const fitKey = `${f.verdict}|${f.resetsAt.weekly ?? ''}|${f.resetsAt.fiveHour ?? ''}`
        if (fit && !c.fitWarned.includes(fitKey)) {
          c.fitWarned = [...c.fitWarned, fitKey].slice(-20)
          toast($, c, fit)
        }
        // Blast radius: measured after the prompt, so the prompt is never held up by it.
        const terms = c.s.task ? areaTerms(c.s.task.text) : []
        if (terms.length && c.s.task?.size.areaFiles) {
          const id = c.s.task.id
          void importers($, c, terms).then((n) => {
            if (n !== null && c.s.task?.id === id) c.s = withImporters(c.s, Math.max(0, n - (c.s.task.size.areaFiles ?? 0)))
          })
        }
      }
      c.dirty = true
      show($, c)
      return r
    })
    if (!result) return next(e)
    if (alone !== null) return { drop: alone }
    // Context reaches the model only when it is attached on the way down: a block added to what
    // next(e) answered arrives after the prompt entered and is not sent.
    const handoff = result.kind === 'new-task' ? appHandoff(c.s.task) : null
    const split = c.s.mode !== 'on' || !c.opt.delegation ? [] : handoff ? [handoff] : result.split ? [result.split.note] : []
    const extra = [...(c.opt.reminders ? result.context : []), ...split, ...policyFallback(c)]
    return next(extra.length ? { ...e, text: result.text, context: [...((e as any).context ?? []), ...extra] } : { ...e, text: result.text })
  })

  // -------------------------------------------------------------------------------------------
  // The delegation policy, once in the system prompt.

  on('prompt.compose', async ($, e, next) => {
    const r = await next(e)
    if (!c.opt.delegation || c.s.mode !== 'on' || !Array.isArray(r?.sections)) return r
    if (sentRender(e)) c.policy = 'system'
    // Every section the hooks beneath answered stays, in order; ours goes last, on the session
    // side of the cache boundary (a shared section after a session one would skip this hook), and
    // only once: a copy already in the list (a second install, a re-composed list) is replaced.
    const others = r.sections.filter((s) => s.id !== POLICY_ID)
    return { ...r, sections: [...others, { id: POLICY_ID, text: DELEGATION_POLICY, scope: 'session' } as any] }
  })

  // -------------------------------------------------------------------------------------------
  // Each model request: set the main conversation's model and effort, and learn from usage.

  on('turn.step', async function* ($, e, next) {
    let input = e
    let requested: Tier | null = null
    if (!e.agentId) {
      working(c)
      // A new turn, or the person's words in it: this request takes its effort anew.
      if (e.index === 0 || c.wrote) c.held = null
      c.wrote = false
    }
    if (!e.agentId && c.s.mode !== 'off' && c.errors < MAX_ERRORS) {
      try {
        const own = tierOf(e.model)
        if (!own && typeof e.model === 'string' && e.model && c.s.otherModel !== e.model) {
          c.s = { ...c.s, otherModel: e.model }
          show($, c)
        }
        if (own) {
          const planned = c.s.task?.choice
          c.s = withOwn({ ...c.s, otherModel: null }, own, typeof e.effort === 'string' ? (e.effort as Effort) : null, env(c))
          if (c.s.task?.fitAtStart && c.s.task.choice !== planned) c.s = noteStartFit(c.s, fitCheck(c.s, c.persisted.fit, env(c)))
          const a = applied(c.s, env(c))
          if (a && c.s.mode === 'on') {
            const ran = { tier: a.tier, effort: typeof e.effort === 'number' ? ('max' as const) : c.held ?? a.effort }
            c.s = noteRan(noteLift(c.s, env(c), ran), ran)
          }
          requested = own
          if (a && c.s.mode === 'on' && typeof e.effort !== 'number') {
            // The team's exact model where it chose one (on the Anthropic API; clouds take the tier's alias).
            const team = a.modelId && c.provider === 'anthropic' ? (/\[1m\]/i.test(e.model) ? `${a.modelId}[1m]` : a.modelId) : null
            const id = team ?? (a.tier === own ? e.model : modelId(c, a.tier, e.model))
            if (id) {
              input = { ...e, model: id, effort: a.effort }
              requested = a.tier
              if (a.tier !== own || a.effort !== e.effort) log(c, 'step', `${own} ${e.effort ?? '-'} → ${a.tier} ${a.effort} · ${a.reasons.slice(0, 2).join(', ')}`)
            }
          }
        }
      } catch (err) {
        c.errors++
        log(c, 'error', `step: ${String((err as Error)?.message ?? err).slice(0, 200)}`)
        input = e
      }
    }
    // From here on the turn is held at this effort, whatever its later requests ask for.
    if (!e.agentId && c.held === null && c.provider === 'anthropic' && typeof input.effort === 'string' && effortPerMessage(input.model)) c.held = input.effort
    const helper = e.agentId && c.s.mode === 'on' && c.errors < MAX_ERRORS ? c.helperEffort.get(e.agentId) : undefined
    if (helper) input = (await safe($, c, 'helper effort', e, () => helperStep($, c, helper, e))) ?? e
    const r = yield* next(input)
    // A helper agent's request: what it costs counts towards the task, for learning about splits.
    if (e.agentId && r?.usage) {
      const tier = tierOf(r.usage.model) ?? tierOf(e.model)
      if (tier) await safe($, c, 'helper usage', undefined, () => {
        c.s = onHelperUsage(c.s, tier, r.usage as any, costScaleOf(c.persisted.costCheck))
        logSpend(c, tier, r.usage as any)
      })
    }
    if (!e.agentId && r?.usage) {
      await safe($, c, 'usage', undefined, async () => {
        const answered = tierOf(r.usage!.model)
        logSpend(c, answered ?? requested ?? tierOf(e.model) ?? 'opus', r.usage as any)
        c.s = onMainResponse(c.s, requested ?? tierOf(e.model) ?? 'opus', r.usage as any, env(c), answered)
        const eff = (c.held ?? input.effort ?? 'medium') as Effort
        const out = r.usage!.output_tokens
        if (answered && typeof eff === 'string' && out > 0) change(c, (p) => ({ ...p, cal: learnOutput(p.cal, answered, eff, out) }))
        for (const n of c.s.notes) toast($, c, n)
        c.s = { ...c.s, notes: [] }
        const u = await $.session.usage().catch(() => null)
        checkCost(c, (u as any)?.cost)
        c.s = withCacheInfo(c.s, (u as any)?.promptCache)
        if (u?.rateLimits?.length) {
          c.s = recordQuota(c.s, now(), u.rateLimits)
          logReading(c, u.rateLimits)
          const weekly = u.rateLimits.find((w: any) => w.kind === 'seven_day')
          c.quotaUsed = weekly?.percentUsed ?? c.quotaUsed
          // Only a subscription has these windows; at 100% further work draws on usage credits.
          c.billing = 'subscription'
          c.limitReached = u.rateLimits.some((w: any) => (w.kind === 'seven_day' || w.kind === 'five_hour') && w.percentUsed >= 100)
        }
        // Once there is evidence, warn once if the task turns out bigger than it looked.
        const upd = fitUpdate(c.s, c.persisted.fit, env(c))
        c.s = upd.state
        if (upd.note) toast($, c, upd.note)
        c.dirty = true
        show($, c)
      })
    }
    return r
  })

  on('turn.complete', async ($, e, next) => {
    const r = await next(e)
    if (!e.agentId) {
      c.held = null
      await safe($, c, 'turn end', undefined, () => atRest($, c))
    }
    return r
  })

  on('session.compact', async ($, e, next) => {
    const r = await next(e)
    if (!e.agentId) {
      compacted(c)
    }
    return r
  })

  // -------------------------------------------------------------------------------------------
  // Helper agents: a model and effort per job, a footer for short reports, a brief check.

  on('agent.spawn', async ($, e, next) => {
    // The person or the agent definition already set a model: respect it (it still counts as a split).
    if (e.model || c.s.mode === 'off' || c.errors >= MAX_ERRORS || e.subagentType === 'fork') {
      if (c.s.mode !== 'off' && !e.parentAgentId) await safe($, c, 'agent', undefined, () => {
        c.s = onHelperStart(c.s, e.tool_use_id, null)
      })
      return next(e)
    }
    // A model the agent has of its own stays, as one named in the call does.
    const own = await safe($, c, 'agent model', '?', () => agentModel($, c, e.subagentType, String(e.provider?.plugin ?? 'engine')))
    if (own) {
      if (!e.parentAgentId) c.s = onHelperStart(c.s, e.tool_use_id, null)
      log(c, 'agent', own === '?' ? `${e.subagentType} left as it is: its definition cannot be read here, so it may have a model of its own` : `${e.subagentType} keeps its own model (${own})`)
      return next(e)
    }
    const pick = await safe($, c, 'agent', null, async () => onAgentSpawn(c.s, e.prompt, env(c), { parentTier: c.s.baseTier }))
    // Helpers of the main conversation are judged for learning, only where ModelMancer set their model.
    const counted = (picked: boolean) => {
      if (!e.parentAgentId) c.s = onHelperStart(c.s, e.tool_use_id, picked && pick ? { job: pick.job, category: pick.category, shift: pick.shift, brief: e.prompt.slice(0, 500) } : null)
    }
    if (!pick) {
      counted(false)
      return next(e)
    }
    const { job } = agentCategory(e.prompt)
    const brief = checkBrief(e.prompt, job)
    if (!brief.ok) log(c, 'brief', `${job} agent brief missing: ${brief.missing.join('; ')}`)
    if (c.s.mode !== 'on') {
      counted(false)
      log(c, 'agent', `would use ${pick.line}`)
      return next(e)
    }
    const id = modelId(c, pick.tier, '')
    counted(!!id)
    if (!id) return next(e)
    log(c, 'agent', `${e.subagentType} → ${pick.line}`)
    const prompt = e.prompt.includes('ModelMancer: when you finish') ? e.prompt : e.prompt + RESULT_FOOTER
    const started = await next({ ...e, model: id, prompt } as any)
    // The model was picked for this effort: set on each of the helper's requests (helperStep). A workflow
    // script chooses its agents' effort itself, and Claude Code does not say whether it did.
    const agent = (started as any)?.agentId
    if (typeof agent === 'string') c.s = onHelperId(c.s, e.tool_use_id, agent)
    if (typeof agent === 'string' && !e.workflow) {
      if (c.helperEffort.size >= 100) c.helperEffort.delete(c.helperEffort.keys().next().value!)
      c.helperEffort.set(agent, { call: e.tool_use_id, tier: pick.tier, effort: pick.effort, own: null, asked: 0 })
    }
    return started
  })

  // -------------------------------------------------------------------------------------------
  // Tools: file edits raise care on risky paths; checks drive escalation; risky commits get a
  // second opinion first.

  on('tool.call', async ($, e: any, next) => {
    if (e.agentId || c.s.mode === 'off' || c.errors >= MAX_ERRORS) return next(e)
    const tool = e.tool as string
    if (tool === 'TodoWrite' || tool === 'TaskCreate') {
      await safe($, c, 'plan', undefined, () => {
        c.s = onPlanTool(c.s, tool, e)
      })
      return afterTool($, c, e, await next(e))
    }
    if ((tool === 'Edit' || tool === 'Write' || tool === 'MultiEdit' || tool === 'NotebookEdit') && typeof (e.file_path ?? e.notebook_path) === 'string') {
      const said = await safe($, c, 'file', [] as string[], () => fileChanged($, c, e.file_path ?? e.notebook_path))
      return afterTool($, c, e, await next(e), undefined, said)
    }
    if (tool !== 'Bash' || typeof e.command !== 'string') return afterTool($, c, e, await next(e))
    const command: string = e.command
    // Second opinion before committing risky changes, once per diff.
    const mode = c.team.commitReview ?? c.opt.commitReview
    if (c.s.mode === 'on' && (mode !== 'off' || !!c.teamPolicy?.rules.some((r) => r.review)) && /\bgit\s+(commit|push)\b/.test(command)) {
      const held = await safe($, c, 'review', null, async () => {
        const staged = await $.process.run(['git', 'diff', '--cached', '--name-only'], { cwd: c.cwd }).catch(() => null)
        const files = staged?.exitCode === 0 ? staged.stdout.split('\n').filter(Boolean) : []
        if (!files.length) return null
        const t = c.s.task
        const pf = policyFloors(c.teamPolicy, files)
        const d = needsReview(files, mode, c.teamPaths, { cheaper: !!t && levelOf(t) < 0, advised: adviceReview(c.advice, c.repo, files), team: pf.review ? pf.matched[0] : null })
        if (!d.review) return null
        const id = diffId(`${c.s.task?.id ?? 0}|${[...d.files].sort().join('\n')}`)
        if (c.persisted.reviewed.includes(id)) return null
        change(c, (p) => ({ ...p, reviewed: [...p.reviewed, id].slice(-200) }))
        const reviewer = c.fable === 'included' && d.risk === 'critical' && available(c).includes('fable') ? 'Fable high' : 'Opus xhigh'
        log(c, 'review', `held commit: ${d.labels.join(', ')}`)
        c.s = onReviewHeld(c.s, d.reasons)
        // Said on screen too: the commit did not happen, and Claude is asked for a review first.
        toast($, c, `ModelMancer held this commit for a review first (${d.labels.join(', ')}): ${reviewer} reviews the change, then the commit can go ahead.`, true)
        return reviewRequest(d, reviewer)
      })
      if (held) return { deny: held }
    }
    const r: any = await next(e)
    const said = await safe($, c, 'command', [] as string[], () => {
      // Files written from the shell count as files changed, before the checks that ran after them.
      const files = commandFiles(command, !!r?.isError).flatMap((f) => fileChanged($, c, f))
      const out = onCommand(c.s, command, !!r?.isError, String(r?.text ?? ''), env(c))
      c.s = out.state
      learnRework(c)
      for (const n of out.notes) toast($, c, n)
      if (out.notes.length) show($, c)
      return [...files, ...out.context]
    })
    await save($, c)
    return afterTool($, c, e, r, command, said)
  })

  // -------------------------------------------------------------------------------------------
  // /mancer

  on('command.run', { command: 'mancer' }, async ($, e) => mancerCommand($, c, e))

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const t = await safe($, c, 'band', null, async () => bandWanted(c))
    const props = (e as any).props ?? {}
    const narrow = typeof props.bodyColumns === 'number' && props.bodyColumns < 90
    // Never while Claude is still working, over a survey, or in a band the person collapsed: a row
    // not seen is not counted as passed over. A reason being asked for stays until answered.
    const answering = c.band?.task === t?.id && !!c.band?.asking
    if (props.hasSurvey || props.isCollapsed) return next(e)
    // Before the rating, which comes after most tasks: this one asks once an hour at most.
    if (!props.isWorking && !answering && c.shortenRow.armed && !c.shortenRow.done) return shortenRow($, c, e, narrow)
    if (!t || (props.isWorking && !answering)) {
      // No rating to ask: in watching mode the turn-on question first, then the sharing question at a
      // good moment, while the person is not mid-work.
      if (!props.isWorking && c.turnOnRow.armed && !c.turnOnRow.done) return turnOnRow($, c, e, narrow)
      if (!props.isWorking && readRowDue(c)) return readRow($, c, e, narrow)
      const due = !props.isWorking && c.shareRow.moment && !c.shareRow.done ? await safe($, c, 'share', null, async () => shareDue(c)) : null
      if (!due) return next(e)
      return shareRow($, c, e, due, narrow)
    }
    const { Box, Button, Text } = $.ui.resolve(e)
    if (c.band?.task !== t.id) c.band = { task: t.id, asking: null, done: false }
    const asking = c.band.asking
    if (asking) {
      // Why: fixed reasons, one press; "skip" keeps the verdict without one. Short words on a narrow screen.
      return (h as any)(Box, null,
        h(Text, { dimColor: true }, `ModelMancer · why ${asking === 'up' ? '👍' : '👎'}? `),
        ...REASONS_FOR[asking].map((r) => h(Button, { key: r, label: narrow ? REASON_SHORT[r] : REASON_LABEL[r], onPress: () => bandPress(c, t.id, asking, r, $) })),
        h(Button, { key: 'skip', label: 'skip', onPress: () => {
          c.band = { task: t.id, asking: null, done: true }
          toast($, c, feedbackThanks(asking, null))
          $.ui.invalidate("ui.render")
        } }),
      )
    }
    return (h as any)(Box, null,
      h(Text, { dimColor: true }, narrow ? 'ModelMancer · this task: ' : 'ModelMancer · how did this task go? '),
      h(Button, { key: 'up', label: '👍 good', onPress: () => bandPress(c, t.id, 'up', null, $) }),
      h(Button, { key: 'down', label: '👎 bad', onPress: () => bandPress(c, t.id, 'down', null, $) }),
    )
  })

  on('session.end', async ($, e, next) => {
    // /clear and a real end both close the open task, so its receipt is kept; a restart of the
    // interface ('other') keeps the session going.
    if (e.reason !== 'other') {
      await safe($, c, 'clear', undefined, async () => {
        const out = onClear(c.s, env(c))
        c.s = out.state
        c.shortenRow = { armed: false, shown: false, done: false }
        c.contextAdvisedAt = 0
        if (c.policy === 'context') c.policy = 'unchecked'
        if (out.finished) recordFinished(c, out.finished)
      })
    }
    const r = await next(e)
    // A save says its own failures (stored.ts saveNow); anything that gets past it is said here, once.
    await save($, c).catch((err) => saveFailed(c, String((err as Error)?.message ?? err)))
    return r
  })
}

// ModelMancer's work on Claude Code, kept in this file so that every use of $ is a plain call the directory
// can follow. The other files in hooks/ hold the plain logic: they get values, never $.

// From hooks/command.ts's logic.

/** Answers /mancer and its words. */
export async function mancerCommand($: any, c: Ctx, e: { args: string }) {
  // No word means status; words are read case-insensitively ("/mancer Week" is week).
  const words = e.args.trim().split(/\s+/).filter(Boolean)
  const sub = (words[0] ?? 'status').toLowerCase()
  const rest = words.slice(1)
  const a = applied(c.s, env(c))
  const reply = (text: string) => ({ text, isTextDisplayOnly: true as const })
  switch (sub) {
    case 'help':
    case '-h':
    case '--help':
      return reply(MANCER_HELP)
    case 'on':
    case 'off':
    case 'observe':
      return reply(await chooseMode($, c, sub as 'on' | 'observe' | 'off'))
    case 'why':
    case 'status':
      return reply(
        statusText(c.s, a?.line ?? null, [
          ...modelsLine(c, a?.tier ?? null),
          `reading tasks with a small model: ${readingOn(c) ? `on (asked ${plural(c.secondStats.asked, 'time')}, changed ${plural(c.secondStats.changed, 'pick')}${c.secondStats.failed ? `, ${c.secondStats.failed} failed` : ''})` : 'off (/mancer reading on turns it on)'}`,
          `learning: ${c.advice ? 'built in, plus advice from ModelMancer Pro' : 'built in'} · ${plural(c.persisted.lessons.length, 'lesson')} kept on this computer`,
          ...(c.addonGave.length ? [addonLine(c)] : []),
        ], fitCheck(c.s, c.persisted.fit, env(c)).usd),
      )
    case 'receipt': {
      // The saved receipts (every session on this computer), newest last; this session's are among them.
      const asked = rest[0] === undefined ? 3 : Number(rest[0])
      if (!Number.isInteger(asked) || asked < 1) return reply(`"${rest[0]}" is not a number of tasks. /mancer receipt 5 shows the last five (at most 20).`)
      const n = Math.min(20, asked)
      const saved = c.persisted.receipts
      const ids = new Set(saved.map((r) => `${r.startedAt}|${r.id}`))
      const all = [...saved, ...c.s.receipts.filter((r) => !ids.has(`${r.startedAt}|${r.id}`))].sort((x, y) => x.endedAt - y.endedAt)
      const list = all.slice(-n)
      if (!list.length) return reply('No finished tasks yet. A task finishes when you start the next one or the session ends.')
      return reply([...(asked > 20 ? ['Showing the last 20 (the most).'] : []), ...list.map((r) => `${localTime(r.endedAt)}${r.repo !== c.repo ? ` · ${r.repo}` : ''}\n${receiptText(r)}`)].join('\n\n'))
    }
    case 'forecast': {
      const w = weeklyForecast(c)
      const f = forecast(c.s, now(), 'five-hour', c.persisted.ledger)
      // Neither window read yet: one line says so, not two.
      return reply(!w && !f ? forecastText(null, now()) : [forecastText(w, now(), weeklyRisk(c.persisted.ledger, now())), forecastText(f, now())].join('\n'))
    }
    case 'plan': {
      const v = rest.join(' ').trim()
      const shipped = (c.defaults ?? COMMUNITY_DEFAULTS)?.rates
      const measured = !!ratesOf(c.persisted.ledger, now()).weekly
      if (!v) return reply(planText(c.persisted.plan, c.persisted.plan ? (shipped?.[`${c.persisted.plan}|*`] ?? null) : null, measured))
      const plan = v === 'unset' || v === 'none' ? null : parsePlan(v)
      if (plan === null && v !== 'unset' && v !== 'none') return reply(`"${v.slice(0, 30)}" is not a plan ModelMancer knows. ${v.toLowerCase().startsWith('team') ? 'For Team, say the seat: team-standard or team-premium. ' : ''}One of: ${PLANS.join(', ')}; or unset.`)
      change(c, (p) => ({ ...p, plan }))
      c.dirty = true
      c.rates = null
      await save($, c)
      return reply(plan ? `Plan set: ${PLAN_NAMES[plan]}.\n${planText(plan, shipped?.[`${plan}|*`] ?? null, measured).split('\n').slice(1, 2).join('')}` : 'Plan cleared.')
    }
    case 'fit':
      return reply([fitText(fitCheck(c.s, c.persisted.fit, env(c)), now(), true) ?? 'Fit check: nothing to say yet.', accuracyText(c.persisted.receipts, ratesNow(c), now())].join('\n'))
    case 'learned':
      return reply(learnedText(c.persisted.learned, c.repo, c.advice))
    case 'forget': {
      const p0 = c.persisted
      const nothing = JSON.stringify(p0.learned) === JSON.stringify(emptyLearned()) && !p0.lessons.length && !p0.recent.length && !c.advice
      if (nothing) return reply("Nothing to forget: ModelMancer hasn't learned anything on this computer yet.")
      if ((rest[0] ?? '').toLowerCase() !== 'yes')
        return reply(
          [
            'This clears what ModelMancer has learned on this computer: its adjusted picks per kind of work and repository, the lessons and recent tasks it learns from, and its feature counts.',
            `${c.advice ? 'The learning advice from ModelMancer Pro is dropped too, and Pro starts over. ' : ''}Your receipts, the decision log, your settings and your sharing answer stay. It cannot be undone.`,
            'To go ahead: /mancer forget yes',
          ].join('\n'),
        )
      const at = now()
      change(c, (p) => ({ ...p, learned: emptyLearned(), lessons: [], recent: [], features: emptyFeatureCounts(), watched: emptyWatched(), forgotAt: at }))
      c.advice = null
      c.dirty = true
      await save($, c)
      return reply('ModelMancer forgot what it had learned on this computer. It starts again from its built-in picks; receipts, the log and your settings are kept.')
    }
    case 'wrong': {
      // With words: the same as m:wrong and those words.
      const note = rest.join(' ').slice(0, 300)
      if (note) {
        const r = markWrong(c.s, note)
        c.s = r.state
        return reply(saidWrong(c, r.wrong))
      }
      return reply(
        c.lastWrongIssue
          ? `${c.lastWrongIssue}\n\nTo send it: copy the report above into an email to ${SUPPORT_EMAIL}. Nothing is sent by ModelMancer.`
          : 'Was the pick for this task wrong? /mancer wrong too weak or /mancer wrong too strong tells ModelMancer, and it learns from it when the task ends. The same in a message: m:wrong too weak, or what would have been right (m:wrong opus was needed). After that, /mancer wrong shows an anonymous report you can email.',
      )
    }
    case 'log':
      return reply(logText(c.persisted.log))
    case 'export':
      return reply(exportLearned(c.persisted.learned, VERSION))
    case 'handoff':
      // A nudge followed: it worked, so it is not counted as passed over.
      if (c.persisted.nudge.pending) {
        change(c, (p) => ({ ...p, nudge: { ...p.nudge, pending: false, ignored: 0 }, features: countNudge(p.features, 'followed') }))
        c.dirty = true
      }
      // Claude writes it. Where a plugin may not start a turn, the instruction to send is shown instead.
      void submitHandoff($, c)
      return { text: 'Asked Claude to write a summary of this conversation. Paste it into a new one to continue there.' }
    case 'week': {
      const v = rest[0]?.toLowerCase()
      if (v !== undefined && v !== 'last') return reply(notOneOf(rest[0]!, 'a week', ['last'], 'Use /mancer week, or /mancer week last for all of last week.'))
      const [start, end] = v ? [weekStart(now(), 1), weekStart(now())] : [weekStart(now()), Infinity]
      const rework = c.persisted.lessons.filter((l) => l.rework && l.endedAt >= start && l.endedAt < end).length
      const week = weekReport(c.persisted.receipts, c.persisted.learned, now(), { rework, ...(v ? { last: true } : {}) })
      return reply(c.addonGave.length ? `${week}\nAll your machines, with ModelMancer Pro: /pro week.` : week)
    }
    case 'reading': {
      const v = rest[0]?.toLowerCase()
      if (v !== undefined && v !== 'on' && v !== 'off') return reply(notOneOf(rest[0]!, 'a reading setting', ['on', 'off'], 'Use /mancer reading on or off.'))
      if (v) return reply(await chooseReading($, c, v === 'on'))
      return reply(`Reading tasks with a small model: ${readingOn(c) ? 'on' : 'off'}. It gets your message (up to 1,500 characters, without code blocks, quotes and marked pastes), through your own Claude connection, once per new task. ${READING_COMMAND}`)
    }
    case 'stretch': {
      const v = rest[0]?.toLowerCase()
      if (v !== undefined && v !== 'on' && v !== 'off' && v !== 'auto') return reply(notOneOf(rest[0]!, 'a stretch setting', ['on', 'off', 'auto'], 'Use /mancer stretch on, off or auto.'))
      if (v === 'on' || v === 'off' || v === 'auto') {
        c.stretchOverride = v
        return reply(`Stretch mode for this session: ${v}.${v === 'auto' ? ' It turns on near a limit that would run out before it resets.' : ''} New sessions follow the plugin setting.`)
      }
      const why = stretchWanted(c.s, env(c))
      return reply(`Stretch mode: ${c.stretchOverride ?? c.opt.stretch}${why ? ` · active now (${why})` : ' · not active now'}. For this session: /mancer stretch on|off|auto.\n${forecastText(weeklyForecast(c), now())}`)
    }
    case 'verdict': {
      // Local only: the command's recorded outcomes are read here because the person asked.
      c.recorded ??= await readRecorded($)
      const outcomes = sharedOutcomes(c.persisted.receipts, c.recorded)
      const ids = rest[0] ? [rest[0].slice(0, 60)] : c.persisted.models.fresh.map((k) => k.slice(k.indexOf('/') + 1))
      if (!ids.length) return reply('No new models since ModelMancer last checked. /mancer verdict <model id> judges any model it knows against what runs each kind of work now, from your own results.')
      // Your own results only: the full day-one verdict (benchmarks, pooled data) is ModelMancer Pro's.
      const out: string[] = []
      for (const id of ids.slice(0, 5)) {
        const provider = providerOfModel(id)
        const v = provider ? modelVerdict({ model: id, current: currentPicks(outcomes, provider, id), local: outcomes, tool: provider === 'anthropic' ? 'claude-code' : null, codebase: c.codebase }) : null
        out.push(v ? verdictText(v) : notOneOf(id, "a model in ModelMancer's tables", tableModels().map((k) => k.slice(k.indexOf('/') + 1)), 'Model ids are written as the provider writes them, such as claude-opus-5-5.'))
      }
      return reply(out.join('\n\n'))
    }
    case 'share': {
      const cm = c.persisted.community
      const what = (rest[0] ?? 'status').toLowerCase()
      if (!['status', 'on', 'off', 'yes', 'no', 'preview', 'reset'].includes(what)) return reply(notOneOf(rest[0]!, 'a /mancer share option', ['on', 'off', 'preview', 'reset'], 'Use /mancer share on, off, preview or reset; /mancer share alone shows where it stands.'))
      if (what === 'preview') {
        c.recorded ??= await readRecorded($)
        c.tools = await readToolData($, (await readShared($))?.shared ?? null)
        const body = contribution(c)
        c.tools = null
        return reply(previewText(body))
      }
      if (what === 'on' || what === 'off' || what === 'yes' || what === 'no') {
        const yes = what === 'on' || what === 'yes'
        await answerShare($, c, yes)
        if (c.opt.community !== 'ask') return reply(`Saved. The plugin setting "community" in /config is "${c.opt.community}", though, and it decides: ${c.opt.community === 'off' ? 'nothing is sent' : 'weekly counts are shared'}.`)
        return reply(yes ? SHARE_THANKS : SHARE_NO)
      }
      if (what === 'reset') {
        const fresh = freshCommunity()
        change(c, (p) => ({ ...p, community: { ...fresh, consent: p.community.consent, asked: true, version: p.community.version, askedVersion: p.community.askedVersion, historySent: p.community.historySent } }))
        await save($, c)
        // The command line uses the new id too: one install per machine.
        await changeShared($, (s, exists) => (exists ? { ...s, install: fresh.install } : null)).catch(() => false)
        return reply('New random install id: earlier contributions can no longer be linked to this install.')
      }
      // In plain words: on or off, and why; the full wording when there is a question to answer.
      const since = cm.answeredAt ? ` since ${localDate(cm.answeredAt)}` : ''
      const state =
        c.opt.community === 'off'
          ? 'off (the "community" setting in /config is off)'
          : sharing(c)
            ? `on${since}${c.opt.community === 'share' ? ' (the "community" setting in /config is share)' : ''}`
            : wantsToShare(c)
              ? 'off: the wording has changed since your yes, so nothing is sent until you agree to it'
              : cm.consent === 'no'
                ? `off (you said no${since})`
                : "off (you haven't answered yet)"
      const open = c.opt.community !== 'off' && !sharing(c)
      return reply(
        [
          `Community sharing: ${state}.`,
          ...(open ? ['', CONSENT_TEXT, '', 'Yes: /mancer share on · No: /mancer share off · See exactly what would be sent: /mancer share preview', ''] : []),
          `Last shared: ${cm.lastUpload ? localDate(cm.lastUpload) : 'never'}${COMMUNITY_URL ? '' : ' (the community service is not live yet, so nothing is sent)'}`,
          `Your install id: ${cm.install}. To have your raw contributions deleted, email this id to ${SUPPORT_EMAIL}. /mancer share reset gives this computer a new id.`,
          `Starting picks from shared counts in this release: ${COMMUNITY_DEFAULTS ? `yes, from ${COMMUNITY_DEFAULTS.installs} installs` : 'not yet'}.`,
          ...(sharing(c) ? ['Your past weeks can be shared once too: /mancer replay share preview shows exactly what, /mancer replay share send sends it.'] : []),
        ].join('\n'),
      )
    }
    case 'replay': {
      // Only when the person asks; local only. An error here is reported, never counted against the session.
      try {
        if (rest[0] === 'share') {
          const what = rest[1]
          if (what !== 'preview' && what !== 'send') return reply('Usage: /mancer replay share preview|send [all] [days] [--again]. preview shows exactly what would be sent as a one-time summary of your past weeks (at most 12, counts only); send sends exactly that, only after a yes to community sharing. Nothing is ever sent without both.')
          return reply(await replayShare($, c, what, rest.slice(2)))
        }
        return reply(await replay($, c, rest))
      } catch (err) {
        log(c, 'error', `replay: ${String((err as Error)?.message ?? err).slice(0, 200)}`)
        return reply('ModelMancer replay could not finish; nothing was changed or sent. /mancer log shows why.')
      }
    }
    case 'version': {
      const held = await readStore($, VERSION_CHECK_KEY).catch(() => null)
      const why = await versionCheckOff($, c)
      return reply(versionText(VERSION, storedCheckMemory(held?.value), !why, why, c.updatePath))
    }
    default:
      return reply(notOneOf(words[0]!, 'a /mancer command', MANCER_COMMANDS, '/mancer help lists them all.'))
  }
}

/** Not awaited by the command: Claude starts once it has answered. */
async function submitHandoff($: any, c: Ctx) {
  const sent = await $.prompt.submit({ text: HANDOFF_PROMPT }).catch(() => null)
  if (!sent || sent.drop) toast($, c, `ModelMancer: that could not be sent from here. Send this to Claude: ${HANDOFF_PROMPT}`, true)
}

// From hooks/context.ts's logic.

/** Runs a piece of engine work; on error counts it, logs it, and returns the fallback. */
export async function safe<T>($: any, c: Ctx, what: string, fallback: T, work: () => Promise<T> | T): Promise<T> {
  if (c.errors >= MAX_ERRORS) return fallback
  try {
    return await work()
  } catch (err) {
    c.errors++
    log(c, 'error', `${what}: ${String((err as Error)?.message ?? err).slice(0, 200)}`)
    if (c.errors >= MAX_ERRORS) {
      c.s = { ...c.s, mode: 'off' }
      toast($, c, 'ModelMancer hit repeated internal errors and switched itself off for this session. /mancer log shows why.')
    }
    return fallback
  }
}

// From hooks/helpers.ts's logic.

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
  const forAll = agentOwnModel(await $.env.get('CLAUDE_CODE_SUBAGENT_MODEL').catch(unset))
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
      if (m !== undefined) found = agentOwnModel(found) ? found : (m ?? found ?? null)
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
  return found === null ? forAll : agentOwnModel(found)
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

// From hooks/learning.ts's logic.

/**
 * What local git history says about one commit a task made: on no branch or tag any more (undone),
 * reverted in the week after the task (undone), or still there (kept). Any failure to ask, or a commit
 * this clone does not have, is no answer: the task stays unsettled. Only the verdict leaves this function.
 */
async function commitState($: any, root: string, hash: string, endedAt: number): Promise<CommitState> {
  if (!/^[0-9a-f]{7,40}$/.test(hash)) return 'unknown'
  const answer = (r: any): string | null => (r?.exitCode === 0 && typeof r.stdout === 'string' ? r.stdout.trim() : null)
  const found = await $.process.run(['git', 'rev-parse', '--verify', '--quiet', `${hash}^{commit}`], { cwd: root }).catch(() => null)
  const id = answer(found)
  if (!id || !/^[0-9a-f]{40,64}$/.test(id)) return 'unknown'
  const branches = await $.process.run(['git', 'for-each-ref', '--contains', id, '--count=1', '--format=%(refname)'], { cwd: root }).catch(() => null)
  const refs = answer(branches)
  if (refs === null) return 'unknown'
  if (!refs) return 'undone'
  const since = Math.floor(endedAt / 1000)
  const reverts = await $.process.run(['git', 'log', '--all', '--fixed-strings', `--grep=This reverts commit ${id}`, '--format=%H', '-n', '1', `--since=${since}`, `--until=${since + 7 * 86400}`], { cwd: root }).catch(() => null)
  const revert = answer(reverts)
  return revert === null ? 'unknown' : revert ? 'undone' : 'kept'
}

/**
 * On a session start: tasks a week or two old whose commits are not judged yet are looked up in the
 * local git history, for installs that share (only the count of undone commits is ever sent). Hashes
 * of tasks too old to judge are dropped. Bounded in time; never blocks work for long.
 */
export async function settleCommits($: any, c: Ctx) {
  const at = now()
  const stale = c.persisted.receipts.some((r) => r.commits && at - r.endedAt > SETTLE_UNTIL_MS)
  const due = wantsToShare(c) ? dueForSettling(c.persisted.receipts, c.repo, at) : []
  if (!stale && !due.length) return
  const key = (r: Receipt) => `${r.id}:${r.endedAt}`
  const lookups = async () => {
    const out = new Map<string, CommitState[]>()
    for (const i of due) {
      const r = c.persisted.receipts[i]!
      const states: CommitState[] = []
      for (const h of r.commits ?? []) states.push(await commitState($, c.root, h, r.endedAt))
      out.set(key(r), states)
    }
    return out
  }
  const verdicts = due.length ? await Promise.race([lookups(), $.clock.sleep(5000).then(() => new Map<string, CommitState[]>())]).catch(() => new Map<string, CommitState[]>()) : new Map<string, CommitState[]>()
  change(c, (p) => ({ ...p, receipts: dropStaleHashes(p.receipts.map((r) => (verdicts.has(key(r)) ? settleReceipt(r, verdicts.get(key(r))!, at) : r)), at) }))
  c.dirty = true
}

/** The repository's tracked file paths; null outside a git repository. */
export async function trackedFiles($: any, root: string): Promise<string[] | null> {
  const r = await $.process.run(['git', 'ls-files'], { cwd: root }).catch(() => null)
  if (r?.exitCode !== 0 || typeof r.stdout !== 'string') return null
  return r.stdout.split('\n', MAX_FILES).filter(Boolean)
}

/**
 * How many files import the area a task names: the blast radius of a change there. One bounded
 * `git grep` (fixed terms of letters, digits and dashes only), given up on after 1.5 seconds.
 */
export async function importers($: any, c: Ctx, terms: string[]): Promise<number | null> {
  if (!terms.length || !c.files) return null
  // git grep is line-based and reads each line of a pattern as its own pattern: `.*` stays on one line.
  const pattern = `(import|require|from|include|using|use).*(${terms.join('|')})`
  const run = $.process.run(['git', 'grep', '-l', '-i', '-E', '--max-count=1', pattern], { cwd: c.root }).catch(() => null)
  const r = await Promise.race([run, $.clock.sleep(1500).then(() => null)]).catch(() => null)
  if (!r || (r.exitCode !== 0 && r.exitCode !== 1) || typeof r.stdout !== 'string') return null
  return r.stdout.split('\n').filter(Boolean).length
}

// From hooks/notices.ts's logic.

/** Models new in the tables since the last session: one note, then /mancer verdict. The first run only takes note of them. */
export function noticeNewModels($: any, c: Ctx, quiet = false): boolean {
  const { next, note } = noticeModels(c.persisted.models, '/mancer verdict')
  if (!next || (quiet && note)) return false
  change(c, (p) => ({ ...p, models: next }))
  c.dirty = true
  if (note) toast($, c, note)
  return !!note
}

/** Why the daily version check is off, or null when it is on. */
export async function versionCheckOff($: any, c: Ctx): Promise<string | null> {
  if (!c.opt.versionCheck) return 'setting versionCheck is false'
  if (c.opt.mode === 'off') return 'ModelMancer is set to off'
  const unset = () => undefined
  if (trafficOff({ doNotTrack: await $.env.get('DO_NOT_TRACK').catch(unset), noNonessential: await $.env.get('CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC').catch(unset) })) return 'DO_NOT_TRACK or CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC is set'
  return null
}

/**
 * At most once a day, interactive sessions only: the version number goes out, the latest comes back.
 * The same steps as core/versioncheck.ts runVersionCheck, which the other tools use, written here with
 * Claude Code's calls; the decisions (when, what is sent, what is new) are core's.
 */
async function versionCheck($: any, c: Ctx) {
  if (!c.interactive || (await versionCheckOff($, c))) return
  const held = await readStore($, VERSION_CHECK_KEY)
  const mem = storedCheckMemory(held.value)
  const plan = planCheck(mem, now(), VERSION)
  if (!plan) return
  const claim = await writeVersionCheck($, plan.next, held.version)
  if (!claim.isSet) return
  const res = await $.http.fetch('https://api.modelmancer.dev/v1/version', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(plan.body), timeoutMs: VERSION_TIMEOUT_MS }).catch(() => null)
  if (!res || !res.ok) {
    // Not counted (no answer, rate-limited or a server error): try again next session. Any other
    // refusal would repeat, so the day stays claimed.
    if (!res || res.status === 429 || res.status >= 500) await writeVersionCheck($, mem, claim.version).catch(() => null)
    return
  }
  const latest = readLatest(res.text)
  if (!latest) return
  const next: CheckMemory = { ...plan.next, latest }
  if (!isNewerVersion(latest, VERSION) || mem.told === latest) {
    if (latest !== mem.latest) await writeVersionCheck($, next, claim.version).catch(() => null)
    return
  }
  toast($, c, updateNotice(latest, VERSION, c.updatePath))
  await writeVersionCheck($, { ...next, told: latest }, claim.version).catch(() => null)
}

/** Saves the version check's memory: claimed only if nobody saved it since it was read (ifVersion). */
async function writeVersionCheck($: any, value: CheckMemory, ifVersion: number | null): Promise<{ isSet: boolean; version: number | null }> {
  if (ifVersion === null) {
    await $.store.set(VERSION_CHECK_KEY, value)
    return { isSet: true, version: null }
  }
  const r: any = await $.store.set(VERSION_CHECK_KEY, value, { ifVersion })
  return { isSet: r?.isSet === true, version: typeof r?.version === 'number' ? r.version : null }
}

/** Where this copy of ModelMancer came from, as Claude Code lists its loaded plugins: 'synced' for one added on claude.ai. */
export async function updatePathNow($: any): Promise<UpdatePath> {
  try {
    const { value } = await $.state.get({ plugin: 'engine', key: 'plugins' })
    return syncedCopy(value) ? 'synced' : 'marketplace'
  } catch {
    return 'marketplace'
  }
}

/** Old model data: said once a week at most, not at every session. */
function dataAgeNote($: any, c: Ctx): boolean {
  const ageDays = (now() - Date.parse(DATA_AS_OF)) / 86400_000
  const thisWeek = isoWeek(now())
  if (ageDays > 90 && c.persisted.dataAgeWeek !== thisWeek) {
    change(c, (p) => ({ ...p, dataAgeWeek: thisWeek }))
    c.dirty = true
    toast($, c, `ModelMancer: its model data is ${Math.round(ageDays)} days old, so newer models may be missing. ${c.updatePath === 'synced' ? 'Your copy from claude.ai updates by itself.' : '/plugin update modelmancer@modelmancer brings current data.'}`)
    return true
  }
  return false
}

/** Once a session, as soon as someone is there: the welcome, last week's note, the sharing question, the version check. */
export function greet($: any, c: Ctx) {
  if (!c.interactive || c.greeted) return
  c.greeted = true
  // The first session on this computer: one note on what it does and how to steer it.
  if (!c.persisted.welcomed) {
    change(c, (p) => ({ ...p, welcomed: true }))
    c.dirty = true
    toast($, c, welcomeNote(c.s.mode === 'on' ? 'on' : 'observe', '/mancer on', '/mancer status', c.opt.versionCheck ? '/config' : null), true)
  }
  if (c.settingsNote) toast($, c, c.settingsNote, true)
  // One notice for a file with several mistakes.
  if (c.teamWarnings.length) toast($, c, `ModelMancer: ${c.teamWarnings.slice(0, 2).join('; ')}${c.teamWarnings.length > 2 ? `; and ${c.teamWarnings.length - 2} more in .modelmancer.json` : ''}`)
  // One piece of news a session: what waits is said at the next start.
  let told = weeklyNote($, c)
  told = noticeNewModels($, c, told) || told
  if (!told) dataAgeNote($, c)
  // Sharing is wanted but waits for a yes to the current wording: ask at the first idle moment.
  if (wantsToShare(c) && !consentCurrent(c)) shareMoment(c)
  // Not awaited: the session never waits on the network.
  void versionCheck($, c).catch(() => {})
}

/** Once a week, at the first session: a line about last week (never in headless runs). */
function weeklyNote($: any, c: Ctx): boolean {
  // The person's own week, named by the day in its middle.
  const week = isoWeek(weekStart(now()) + 3.5 * 86400_000)
  if (!c.interactive || c.persisted.reportedWeek === week) return false
  const note = weekNote(c.persisted.receipts, now())
  change(c, (p) => ({ ...p, reportedWeek: week }))
  c.dirty = true
  if (note) {
    toast($, c, note)
    // A look back at the week is a good moment to ask about sharing.
    shareMoment(c)
  }
  return !!note
}

/**
 * Every notice goes through here: none in headless runs (nobody reads them), repeats dropped,
 * and only so many in ten minutes (core/notices.ts), a few more for what the person must know.
 */
export function toast($: any, c: Ctx, text: string, important = false) {
  if (!c.interactive || !text) return
  const next = showNote(c.shown, text, now(), { important })
  if (!next) return
  c.shown = next
  const shown: unknown = $.ui.toast(text)
  void Promise.resolve(shown).catch(() => {})
}

export function show($: any, c: Ctx) {
  if (!c.opt.statusLine) return
  const a = applied(c.s, env(c))
  const cache = c.idle && c.opt.statusCache && c.interactive ? cacheNote(c.s, now(), c) : null
  // The desktop app cuts the line after about twenty characters: there it begins with the model.
  const line = a && (c.attached ? a.line.replace(/^this request: /, '') : a.line)
  $.ui.status(a ? line + (c.opt.statusCost ? costSuffix(fitCheck(c.s, c.persisted.fit, env(c)).usd) : '') + (cache ? ` · ${cache}` : '') : 'off')
}

/**
 * The turn ended: in a long conversation the status line says until when its cache holds, and once
 * it has run out, that. One timer, only while the person is away; the next message stops it.
 */
export async function atRest($: any, c: Ctx, last: number | null = null) {
  c.cacheTimer?.cancel()
  c.cacheTimer = null
  c.idle = true
  // Requests between turns move it too, so Claude Code's own figure is read again.
  c.s = withCacheInfo(c.s, (await $.session.usage().catch(() => null))?.promptCache)
  if (!c.idle) return
  show($, c)
  const end = cacheEnds(c.s, c)
  // `last`: the timer for this very moment fired already.
  if (!c.opt.statusLine || !c.opt.statusCache || !c.interactive || end === null || end === last || end <= now() || c.s.contextTokens < CACHE_SHOW_TOKENS) return
  c.cacheTimer = $.clock.after(end - now() + 1000, () => {
    c.cacheTimer = null
    if (c.idle) void atRest($, c, end).catch(() => {})
  })
}

function toastAll($: any, c: Ctx, notes: string[]) {
  for (const n of notes) toast($, c, n)
}

// From hooks/reading.ts's logic.

export async function chooseReading($: any, c: Ctx, yes: boolean): Promise<string> {
  change(c, (p) => ({ ...p, reading: yes ? 'yes' : 'no' }))
  c.readRow = { ...c.readRow, done: true }
  await save($, c)
  return yes ? `ModelMancer: ${cap(readingTier(c) ?? 'haiku')} reads each new task from now on. ${READING_COMMAND}` : `ModelMancer: it keeps reading tasks by their words alone. ${READING_COMMAND}`
}

/** After a yes: asks a small model what kind of work a new task is. */
export async function secondOpinion($: any, c: Ctx, text: string) {
  const t = c.s.task
  const own = ownWords(text)
  if (!t || !shouldAsk(t.read, own, c.secondCalls, { ...SECOND_OPINION_DEFAULTS, enabled: readingOn(c) && c.s.mode === 'on' })) return
  const tier = readingTier(c)
  const model = tier && MODEL_IDS[c.provider][tier]
  if (!model) return
  // Another session may have said no since this one started.
  const held = fromStored((await readStore($).catch(() => null))?.value)
  if (held?.reading === 'no' && !c.changes.length) {
    c.persisted = { ...c.persisted, reading: 'no' }
    return
  }
  c.secondCalls++
  c.secondStats.asked++
  // Time limit: abort the call after the timeout; the timer itself is cancelled once the call ends.
  const stop = new AbortController()
  const timer = new AbortController()
  void $.clock.sleep(SECOND_OPINION_DEFAULTS.timeoutMs, { signal: timer.signal }).then(() => stop.abort()).catch(() => {})
  let why = ''
  const r = await $.model.complete({ model, system: SYSTEM, prompt: promptFor(own), maxTokens: 300, effort: 'low' }, { signal: stop.signal }).catch((err: unknown) => {
    why = String((err as Error)?.message ?? err).slice(0, 120)
    return null
  })
  timer.abort()
  const o = r?.isAnswered ? parseOpinion(r.text) : null
  if (!o) {
    c.secondStats.failed++
    log(c, 'second', `no usable answer: ${why || r?.reason || 'unparseable reply'}`)
    return
  }
  // Another task began while the answer was on its way: it says nothing about that one.
  if (c.s.task?.id !== t.id) return
  if (o.category !== t.category) c.secondStats.changed++
  c.s = applyRead(c.s, merge(t.read, o, own), env(c))
  log(c, 'second', `${t.category} (${t.read.confidence}) → ${o.category}${o.sensitive ? ', sensitive' : ''}`)
}

// From hooks/replay.ts's logic.

/**
 * Where Claude Code keeps this machine's conversations: the folder of this session's own
 * transcript (`$.session.info().transcriptPath`), and the folder above it that holds every
 * project's. Without a transcript (a session that keeps none), Claude Code's configuration folder
 * (`CLAUDE_CONFIG_DIR`, else `~/.claude`) and the project's folder name there.
 */
async function transcriptFolders($: any, c: Ctx): Promise<{ here: string; root: string } | null> {
  const info = (await $.session.info().catch(() => null)) as { transcriptPath?: unknown } | null
  const tp = typeof info?.transcriptPath === 'string' ? info.transcriptPath.replace(/\\/g, '/') : ''
  const cut = tp.lastIndexOf('/')
  if (cut > 0) {
    const here = tp.slice(0, cut)
    return { here, root: here.slice(0, Math.max(0, here.lastIndexOf('/'))) }
  }
  const unset = () => undefined
  const home = (await $.env.get('HOME').catch(unset)) || (await $.env.get('USERPROFILE').catch(unset))
  const config = (await $.env.get('CLAUDE_CONFIG_DIR').catch(unset)) || (home ? `${home}/.claude` : null)
  if (typeof config !== 'string' || !config) return null
  const root = `${config.replace(/[\\/]+$/, '')}/projects`
  return { here: `${root}/${projectFolderName(c.cwd)}`, root }
}

/** A byte range of a file as text, in pieces of at most 4 MiB; null when it cannot be read. */
async function readRange($: any, path: string, offset: number, length: number): Promise<string | null> {
  let text = ''
  for (let at = 0; at < length; at += READ_CHUNK) {
    const piece = await $.fs.read(path, { offset: offset + at, length: Math.min(READ_CHUNK, length - at) }).catch(() => null)
    if (typeof piece !== 'string') return null
    text += piece
  }
  return text
}

/**
 * Reads this project's (or every project's) conversations of the last days, newest first and
 * capped (core/replay.ts readPlan), and replays each through the engine. Local only: nothing is
 * sent and nothing is stored; prompt text is held only while its conversation is replayed. A string
 * is a plain answer for when nothing could be read.
 */
async function runReplay($: any, c: Ctx, args: string[]): Promise<ReplayRun | string> {
  const { all, days, bad } = replayArgs(args)
  if (bad !== undefined) return replayWords(bad)
  const scope = all ? ('all projects' as const) : ('this project' as const)
  const folders = await transcriptFolders($, c)
  if (!folders) return 'ModelMancer replay: could not find where Claude Code keeps conversations on this machine (no home folder). Nothing was read.'
  let dirs: string[]
  if (all) {
    const list = (await $.fs.list(folders.root).catch(() => null)) as { name: string; kind: string }[] | null
    if (!list) return 'ModelMancer replay: Claude Code has no saved conversations on this machine yet. Nothing was read.'
    dirs = list.filter((e) => e.kind === 'dir').map((e) => `${folders.root}/${e.name}`)
  } else dirs = [folders.here]
  const files: LogFile[] = []
  let found = 0
  for (const dir of dirs) {
    const list = (await $.fs.list(dir).catch(() => null)) as { name: string; kind: string; size: number; mtimeMs: number }[] | null
    if (!list) continue
    found++
    for (const e of list) if (e.kind === 'file' && e.name.endsWith('.jsonl')) files.push({ path: `${dir}/${e.name}`, size: e.size, mtimeMs: e.mtimeMs })
  }
  if (!found) return `ModelMancer replay: no saved Claude Code conversations for ${scope} on this machine yet. Nothing was read.`
  const since = now() - days * 86400_000
  const plan = readPlan(files, since)
  const tasks: ReplayRun['tasks'] = []
  let read = 0
  let skipped = 0
  let unreadable = 0
  for (const r of plan.reads) {
    const text = await readRange($, r.path, r.offset, r.length)
    if (text === null) {
      unreadable++
      continue
    }
    read++
    // The parsed conversation (with its prompt text) lives only for this step.
    const parsed = parseLog(text, { partialStart: r.offset > 0 })
    skipped += parsed.skipped
    const here = (parsed.repo ?? 'unknown') === c.repo
    for (const task of replayTasks(parsed, { envFor: (repo) => replayEnv(c, repo), since })) tasks.push({ task, here })
  }
  log(c, 'replay', `${scope}, ${days} days: ${read} conversations, ${tasks.length} tasks, ${skipped} lines skipped`)
  return { scope, all, days, tasks, read, skipped, unreadable, leftOut: plan.leftOut, capped: plan.cappedFiles || plan.cappedBytes || plan.leftOut > 0, since }
}

/** /mancer replay [all] [days]: the summary, then one line on how the person may share it (never automatic). */
export async function replay($: any, c: Ctx, args: string[]): Promise<string> {
  const run = await runReplay($, c, args)
  if (typeof run === 'string') return run
  const text = replayText(summarizeReplay(run.tasks.map((x) => x.task)), { scope: run.scope, days: run.days, conversations: run.read, skipped: run.skipped, leftOut: run.leftOut, unreadable: run.unreadable })
  if (!run.tasks.length) return text
  return `${text}\n\nYou can share a one-time summary of these past weeks (counts only, at most 12 weeks, only if you say yes): /mancer replay share preview${run.all ? ' all' : ''}${run.days !== 30 ? ` ${run.days}` : ''} shows exactly what would be sent. Nothing is sent unless you then type send.`
}

/**
 * /mancer replay share preview|send [all] [days] [--again]: the history summary of core/history.ts.
 * Both need a yes to community sharing at the current wording and a community service; neither is
 * ever started by a hook. `preview` builds the bodies once, shows them in full and keeps them in
 * memory; `send` posts exactly those (it never builds anything the person has not seen), records the
 * weeks that were accepted and does not send them again without --again.
 */
export async function replayShare($: any, c: Ctx, what: string, rest: string[]): Promise<string> {
  const again = rest.some((a) => a === '--again' || a === 'again')
  const args = rest.filter((a) => a !== '--again' && a !== 'again')
  const cm = c.persisted.community
  const block = historyShareBlock({ consent: cm.consent, version: cm.version, setting: c.opt.community, url: COMMUNITY_URL })
  if (block) return block
  const { all, days, bad } = replayArgs(args)
  if (bad !== undefined) return replayWords(bad)
  const key = `${all ? 'all' : 'here'}|${days}|${again ? 'again' : 'new'}`
  if (what === 'send') {
    const held = c.historyDraft
    if (!held || held.key !== key || now() - held.at > 3600_000) return `Nothing was sent: you have not previewed these exact arguments in this session (or the preview is over an hour old). Run /mancer replay share preview${all ? ' all' : ''} ${days}${again ? ' --again' : ''} first, then send.`
    const sentNow = new Set(c.persisted.community.historySent)
    const todo = held.draft.bodies.filter((b) => again || !sentNow.has(b.week))
    if (!todo.length) return `Nothing to send: ${held.draft.bodies.length ? 'those weeks were already sent' : 'the preview had no week to send'}. Add --again to send weeks again.`
    const done: string[] = []
    let failed: string | null = null
    for (const body of todo) {
      const res = await $.http.fetch('https://community.modelmancer.dev/v1/contribute', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).catch(() => null)
      if (!res?.ok) {
        failed = body.week
        break
      }
      done.push(body.week)
    }
    if (done.length) {
      change(c, (p) => ({ ...p, community: { ...p.community, historySent: [...new Set([...p.community.historySent, ...done])].sort().slice(-60) } }))
      await save($, c)
      log(c, 'community', `history shared: ${done.length} weeks`)
    }
    if (!failed) c.historyDraft = null
    return failed ? `Sent ${done.length} of ${todo.length} weeks (${done.join(', ') || 'none'}). ${failed} was not accepted (the service did not answer or refused it), so it and the weeks after it were not sent and are not marked as sent. Run send again to retry them.` : `Sent ${done.length} ${done.length === 1 ? 'week' : 'weeks'} of history: ${done.join(', ')}. They are remembered here and not sent again unless you add --again. Thank you.`
  }
  const run = await runReplay($, c, args)
  if (typeof run === 'string') return run
  const draft = buildHistory(run.tasks, { install: cm.install, version: VERSION, data: DATA_AS_OF, consent: cm.version, now: now(), codebase: c.codebase ? codebaseKey(c.codebase) : null, since: run.since, sent: cm.historySent, again })
  c.historyDraft = draft.bodies.length ? { key, at: now(), draft } : null
  return historyPreviewText(draft, { scope: run.scope, days: run.days, partial: run.capped, again })
}

// From hooks/rows.ts's logic.

/** The row: what watching found, Turn on (kept for new sessions, chooseMode) and Keep watching (never asked again). */
export function turnOnRow($: any, c: Ctx, e: any, narrow: boolean) {
  const { Box, Button, Text } = $.ui.resolve(e)
  if (!c.turnOnRow.shown) {
    const at = now()
    c.turnOnRow = { ...c.turnOnRow, shown: true }
    change(c, (p) => ({ ...p, observeNudge: { ...p.observeNudge, shown: p.observeNudge.shown + 1, lastAt: at } }))
    c.dirty = true
  }
  const w = c.persisted.watched
  const text = narrow ? `would have picked differently in ${w.lighter + w.more} of ${w.tasks} tasks. Let it pick?` : `has ${watchedSummary(w)}. Let it pick, now and in new sessions?`
  const press = (yes: boolean) => () => {
    c.turnOnRow = { ...c.turnOnRow, done: true }
    const said = yes ? chooseMode($, c, 'on') : keepWatching($, c)
    void said.then((t) => toast($, c, t, true)).catch(() => {})
    $.ui.invalidate('ui.render')
  }
  return (h as any)(Box, { flexDirection: 'column' },
    h(Text, { dimColor: true }, `ModelMancer ${text}`),
    (h as any)(Box, null,
      h(Button, { key: 'on', label: 'Turn on', onPress: press(true) }),
      h(Button, { key: 'watch', label: 'Keep watching', onPress: press(false) }),
    ),
  )
}

async function keepWatching($: any, c: Ctx): Promise<string> {
  modeChosen(c, ['observe'])
  await save($, c)
  return TURN_ON_NO
}

/**
 * A long conversation, asked about between two tasks: one press shortens it to a summary (the engine's
 * own compaction, told what to keep). Passed over three times in a row, it stays away for a week
 * (core/session.ts nudgeAfterTask, freshNudge).
 */
export function shortenRow($: any, c: Ctx, e: any, narrow: boolean) {
  const { Box, Button, Text } = $.ui.resolve(e)
  if (!c.shortenRow.shown) {
    const at = now()
    c.shortenRow = { ...c.shortenRow, shown: true }
    c.contextAdvisedAt = c.s.contextTokens
    change(c, (p) => ({ ...p, nudge: { ...p.nudge, lastAt: at, pending: true }, features: countNudge(p.features, 'shown') }))
    c.dirty = true
  }
  const k = `${Math.round(c.s.contextTokens / 1000)}k tokens`
  const text = narrow ? `this conversation is ${k}, reread at every request. Shorten it to a summary?` : `this conversation is ${k}, and every request rereads it. Shorten it to a summary of the goal, what is done, decisions and next steps? Best before something new.`
  const press = (yes: boolean) => () => {
    c.shortenRow = { ...c.shortenRow, done: true }
    if (yes) void shorten($, c).then((t) => toast($, c, t, true)).catch(() => {})
    $.ui.invalidate('ui.render')
  }
  return (h as any)(Box, { flexDirection: 'column' },
    h(Text, { dimColor: true }, `ModelMancer · ${text}`),
    (h as any)(Box, null,
      h(Button, { key: 'shorten', label: 'Shorten it', onPress: press(true) }),
      h(Button, { key: 'later', label: 'Not now', onPress: press(false) }),
    ),
  )
}

async function shorten($: any, c: Ctx): Promise<string> {
  const could = 'ModelMancer: the conversation could not be shortened just now; /compact does the same.'
  let r: any
  try {
    r = await $.session.compact({ instructions: SHORTEN_KEEP })
  } catch {
    // The desktop app and other programs that run Claude Code take it as the command only.
    try {
      r = (await $.command.run({ command: 'compact', args: SHORTEN_KEEP })) ?? {}
    } catch {
      return could
    }
  }
  if (!r || r.skip) return could
  // Claude Code does not tell a plugin of what the plugin itself started.
  compacted(c)
  // The command answers with words only when it has something to say, such as why it did nothing.
  if (typeof r.text === 'string' && r.text.trim()) return `ModelMancer: /compact answered: ${r.text.trim().slice(0, 200)}`
  change(c, (p) => ({ ...p, nudge: { ...p.nudge, pending: false, ignored: 0 }, features: countNudge(p.features, 'followed') }))
  c.dirty = true
  const size = typeof r.tokensBefore === 'number' && typeof r.tokensAfter === 'number' ? ` from ${Math.round(r.tokensBefore / 1000)}k to ${Math.round(r.tokensAfter / 1000)}k tokens` : ''
  return `ModelMancer: the conversation is shorter now${size}.`
}

/**
 * Keeps a mode for new sessions in the plugin's own mode setting (its /config row), as if the person
 * set it there. 'locked': a trusted source (managed settings) owns the row; 'not kept': no row here or
 * the change was refused. The engine may reload the module with the new options afterwards.
 */
export async function keepMode($: any, mode: Mode): Promise<Kept> {
  try {
    const rows: any[] = await $.config.list()
    // The row's key is fixed text (<plugin>.<field>), so the directory can read which setting this writes.
    const row = rows.find((r) => r?.key === 'modelmancer.mode' && String(r?.provider?.plugin ?? '').split('@')[0] === 'modelmancer')
    if (!row) return 'not kept'
    if (row.isLocked) return 'locked'
    if (row.value === mode) return 'kept'
    const r = await $.config.set({ key: 'modelmancer.mode', value: mode })
    return r?.deny ? 'not kept' : 'kept'
  } catch {
    return 'not kept'
  }
}

/** /mancer on|observe|off and the row's Turn on: this session at once, and new sessions where the setting allows. */
export async function chooseMode($: any, c: Ctx, mode: 'on' | 'observe' | 'off'): Promise<string> {
  modeChosen(c, [mode])
  c.s = { ...c.s, mode }
  if (mode !== 'off' && c.errors >= MAX_ERRORS) c.errors = 0 // an explicit choice re-arms after the error breaker
  show($, c)
  // Saved first: keeping the mode may reload the module, and what this choice changed must not be lost.
  if (c.dirty) await save($, c)
  const kept = await keepMode($, mode)
  if (kept === 'kept') c.opt = { ...c.opt, mode }
  return modeReply(mode, kept)
}

/**
 * The sharing question as a row: the summary (or, after "See what's sent", the full wording of
 * record), then three buttons. Counted as shown the first time it is drawn in a session.
 */
export function shareRow($: any, c: Ctx, e: any, due: { again: boolean; team: boolean }, narrow: boolean) {
  const { Box, Button, Text } = $.ui.resolve(e)
  if (!c.shareRow.shown) {
    const at = now()
    c.shareRow = { ...c.shareRow, shown: true }
    change(c, (p) => ({ ...p, community: { ...p.community, asked: true, askedVersion: CONSENT_VERSION, shown: p.community.shown + 1, shownAt: at } }))
    c.dirty = true
  }
  const lead = `${due.team ? SHARE_TEAM_LEAD : ''}${due.again ? 'The wording of sharing has changed, so nothing is sent until you agree to it. ' : ''}`
  const text = c.shareRow.full ? `${lead}${CONSENT_TEXT.replace(' See exactly what would be sent with /mancer share preview.', '')} The exact counts: /mancer share preview.` : `${lead}${narrow ? SHARE_LEAD_SHORT : SHARE_LEAD}`
  const answer = (yes: boolean) => () => {
    void answerShare($, c, yes).then(() => toast($, c, yes ? SHARE_THANKS : SHARE_NO, true))
    $.ui.invalidate('ui.render')
  }
  return (h as any)(Box, { flexDirection: 'column' },
    h(Text, { dimColor: true }, `ModelMancer · ${text}`),
    (h as any)(Box, null,
      h(Button, { key: 'yes', label: 'Share counts', onPress: answer(true) }),
      h(Button, { key: 'no', label: 'No thanks', onPress: answer(false) }),
      ...(c.shareRow.full ? [] : [h(Button, { key: 'see', label: "See what's sent", onPress: () => {
        c.shareRow = { ...c.shareRow, full: true }
        $.ui.invalidate('ui.render')
      } })]),
    ),
  )
}

/** A press on the row: a verdict (then, optionally, why), or a reason for it. */
export function bandPress(c: Ctx, task: number, value: 'up' | 'down', why: FeedbackReason | null, $: any) {
  if (c.s.task?.id !== task) return
  c.s = giveFeedback(c.s, value, why)
  c.band = { task, asking: why ? null : value, done: !!why }
  if (why) toast($, c, feedbackThanks(value, why))
  // A 👍 is a good moment to ask about sharing (once the row is done).
  if (value === 'up') shareMoment(c)
  c.dirty = true
  $.ui.invalidate("ui.render")
}

/** The person answered (row, /mancer share on|off): a yes is to the wording shown now; a no leaves its version. */
export async function answerShare($: any, c: Ctx, yes: boolean) {
  const at = now()
  change(c, (p) => ({ ...p, community: { ...p.community, consent: yes ? 'yes' : 'no', asked: true, answeredAt: at, ...(yes ? { version: CONSENT_VERSION, askedVersion: CONSENT_VERSION } : {}) } }))
  c.shareRow = { ...c.shareRow, done: true }
  c.dirty = true
  await save($, c)
}

/** The row: what it is, what is sent, what it takes. Shown in one session only; unanswered, it is not asked again. */
export function readRow($: any, c: Ctx, e: any, narrow: boolean) {
  const { Box, Button, Text } = $.ui.resolve(e)
  if (!c.readRow.shown) {
    c.readRow = { ...c.readRow, shown: true }
    change(c, (p) => ({ ...p, reading: p.reading === 'unasked' ? 'asked' : p.reading }))
    c.dirty = true
  }
  const model = cap(readingTier(c)!)
  const text = narrow
    ? `could not tell the kind of work in ${c.readRow.unsure} tasks. Let ${model} read each new task first?`
    : `could not tell the kind of work in ${c.readRow.unsure} tasks. Let ${model}, a small model, read each new task first? It gets your message (up to 1,500 characters, without code blocks, quotes and marked pastes), through your own Claude connection; usually under a second and a tiny part of your usage.`
  const press = (yes: boolean) => () => {
    void chooseReading($, c, yes).then((t) => toast($, c, t, true)).catch(() => {})
    $.ui.invalidate('ui.render')
  }
  return (h as any)(Box, { flexDirection: 'column' },
    h(Text, { dimColor: true }, `ModelMancer ${text}`),
    (h as any)(Box, null,
      h(Button, { key: 'yes', label: 'Use it', onPress: press(true) }),
      h(Button, { key: 'no', label: 'No thanks', onPress: press(false) }),
    ),
  )
}

// From hooks/sharing.ts's logic.

/**
 * The other tools' receipts (<tool>-receipts.jsonl) and route picks (route-picks.json) of the last 7
 * days, read only when the command line shares too (its own yes, in community.json); null otherwise.
 */
export async function readToolData($: any, shared: SharedCommunity | null): Promise<Ctx['tools']> {
  if (!shared || !cliSharing(shared)) return null
  const dir = await modelmancerDir($)
  if (!dir) return null
  const texts: Record<string, string> = {}
  for (const name of [...RECEIPT_TOOLS.map((t) => `${t}-receipts.jsonl`), PICKS_FILE]) {
    const raw = await $.fs.read(`${dir}/${name}`).catch(() => null)
    if (typeof raw === 'string') texts[name] = raw
  }
  const at = now()
  const receipts = readToolReceipts({ read: (n) => texts[n] ?? null, write: () => {}, newId: () => '' }, at)
  let picks: PickCells | null = null
  try {
    picks = texts[PICKS_FILE] ? weekPicks(parsePicks(JSON.parse(texts[PICKS_FILE]!)), at) : null
  } catch {
    picks = null
  }
  return { receipts, picks }
}

/** ~/.modelmancer (or $MODELMANCER_HOME), or null without a home directory (a relative path would resolve against the repository). */
async function modelmancerDir($: any): Promise<string | null> {
  const unset = () => undefined
  const home = (await $.env.get('HOME').catch(unset)) || (await $.env.get('USERPROFILE').catch(unset))
  const dir = (await $.env.get('MODELMANCER_HOME').catch(unset)) || (home ? `${home}/.modelmancer` : null)
  return typeof dir === 'string' && dir ? dir : null
}

/** The command's recorded outcomes, read before a contribution is built; anything missing or unreadable is none. */
export async function readRecorded($: any): Promise<unknown> {
  const dir = await modelmancerDir($)
  if (!dir) return null
  const raw = await $.fs.read(`${dir}/outcomes.json`).catch(() => null)
  try {
    return typeof raw === 'string' ? JSON.parse(raw) : null
  } catch {
    return null
  }
}

/** The shared file, or null where there is no home directory; `exists` is false when there is no file yet. */
export async function readShared($: any): Promise<{ dir: string; shared: SharedCommunity; exists: boolean; damaged: string | null } | null> {
  const dir = await modelmancerDir($)
  if (!dir) return null
  const raw = await $.fs.read(`${dir}/${SHARED_FILE}`).catch(() => null)
  const text = typeof raw === 'string' ? raw : null
  const { shared, damaged } = readSharedText(text)
  const asked = shared.cli.consent === 'yes' ? await $.fs.read(`${dir}/${ASK_FILE}`).catch(() => null) : null
  return { dir, shared: heldNo(shared, typeof asked === 'string' ? asked : null), exists: text !== null, damaged: damaged ? text : null }
}

/**
 * Changes the shared file as it is at that moment, read right before it is written (null: leaves it
 * alone), so the command line's answer given meanwhile is not written over with an older one. True when
 * written. A damaged file is kept as community.json.bad. (The plugin cannot set file modes: the command
 * line makes it owner only.)
 */
export async function changeShared($: any, f: (s: SharedCommunity, exists: boolean) => SharedCommunity | null): Promise<boolean> {
  const now = await readShared($)
  const next = now && f(now.shared, now.exists)
  if (!now || !next) return false
  const file = `${now.dir}/${SHARED_FILE}`
  if (now.damaged !== null) await $.fs.write(`${file}.bad`, now.damaged).catch(() => null)
  return $.fs.write(file, `${JSON.stringify(next)}\n`).then(() => true, () => false)
}

/**
 * At session start: the install id the command line created is adopted; where the file has none, this
 * install's id is written to it, so the command line uses it too (only once there is a reason: the file
 * exists, or this install shares or has shared; an install that never shares creates no file).
 */
export async function syncInstall($: any, c: Ctx) {
  const f = await readShared($)
  if (!f) return
  const own = c.persisted.community.install
  if (f.shared.install) {
    if (f.shared.install !== own) {
      const id = f.shared.install
      change(c, (p) => ({ ...p, community: { ...p.community, install: id } }))
      c.dirty = true
      log(c, 'community', 'install id taken from ~/.modelmancer/community.json (one install per machine)')
    }
    return
  }
  if (!f.exists && !sharing(c) && !c.persisted.community.lastUpload) return
  await changeShared($, (s) => {
    const r = withInstall(s, own)
    return r.changed ? r.shared : null
  })
}

/**
 * Weekly, only with consent, only once a community service exists. Failures are silent and retried next
 * session. A week the command line already sent is skipped; the week is claimed in the shared file
 * just before sending, so the command line skips it too.
 */
export async function communityUpload($: any, c: Ctx) {
  if (!sharing(c) || !COMMUNITY_URL || now() - c.persisted.community.lastUpload < 7 * 86400_000) return
  const week = isoWeek(now())
  const f = await readShared($)
  if (f && !weekFree(f.shared, week)) return
  // Read only when about to send: an install that does not share never opens the file.
  c.recorded ??= await readRecorded($)
  c.tools = await readToolData($, f?.shared ?? null)
  const body = contribution(c)
  c.tools = null
  if (!hasCounts(body)) return
  let taken = false
  if (f)
    await changeShared($, (s) => {
      // The last look before sending: the week, this plugin's answer, and the command line's, whose counts are in it.
      taken = !weekFree(s, week) || !sharing(c) || cliSharing(s) !== cliSharing(f.shared)
      return taken ? null : claimWeek(withInstall(s, c.persisted.community.install).shared, week, 'claude-code')
    })
  if (taken) return
  const res = await $.http.fetch('https://community.modelmancer.dev/v1/contribute', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).catch(() => null)
  if (!res?.ok && f) {
    // Give the week back (only this sender's claim): the command line, or the next session, may send it.
    await changeShared($, (s, exists) => (exists ? releaseWeek(s, week, 'claude-code') : null))
  }
  if (res?.ok) {
    const at = now()
    // The feature counts were sent: the next week is counted afresh.
    change(c, (p) => ({ ...p, community: { ...p.community, lastUpload: at }, features: emptyFeatureCounts() }))
    log(c, 'community', 'weekly counts shared')
  }
}

// From hooks/stored.ts's logic.

/**
 * Reads the stored data with its version. Claude Code versions without versioned reads answer the
 * plain value: then the version is null.
 */
export async function readStore($: any, key = 'persisted'): Promise<{ value: unknown; version: number | null }> {
  const r: unknown = await $.store.get(key, { isVersioned: true })
  const v = r as { value?: unknown; version?: unknown } | null
  if (v && typeof v === 'object' && typeof v.version === 'number' && Object.keys(v).every((k) => k === 'value' || k === 'version')) return { value: v.value, version: v.version }
  return { value: r, version: null }
}

/**
 * Saves this session's changes. Several sessions share the store, so a save reads it first and
 * replays this session's changes on what is there, keeping what other sessions saved meanwhile.
 * Where Claude Code has versioned writes it writes only if nobody wrote in between, else retries.
 * Changes made while saving stay for the next save. Saves in one session wait for each other:
 * two at once (parallel tool calls, a session ending) would each count off the same changes.
 */
export function save($: any, c: Ctx): Promise<void> {
  const run = c.saving.then(() => saveNow($, c))
  c.saving = run.catch(() => {})
  return run
}

async function saveNow($: any, c: Ctx) {
  if (!c.changes.length) return
  const n = c.changes.length
  try {
    for (let attempt = 0; attempt < SAVE_TRIES; attempt++) {
      const held = await readStore($)
      const next = c.changes.slice(0, n).reduce((p, f) => f(p), fromStored(held.value) ?? c.saved)
      // Claude Code without versioned writes: a plain write straight after the read.
      const r = held.version === null ? (await $.store.set('persisted', next), { isSet: true, version: null }) : ((await $.store.set('persisted', next, { ifVersion: held.version })) as { isSet: boolean; version: number })
      if (!r.isSet) continue
      c.saved = next
      c.changes = c.changes.slice(n)
      c.persisted = c.changes.reduce((p, f) => f(p), next)
      c.dirty = c.changes.length > 0
      return
    }
    // Another session wrote in between every time: the changes stay for the next save.
    saveFailed(c, `another session kept writing; gave up after ${SAVE_TRIES} tries, kept for the next save`)
  } catch (err) {
    // fail open: the changes stay for the next save
    saveFailed(c, String((err as Error)?.message ?? err))
  }
}

// From hooks/tool-result.ts's logic.

/**
 * After a tool ran in the main conversation: a helper agent's report closes its run; any other
 * tool counts towards the read-only streak and huge-log nudges. A nudge rides beside the tool's
 * result for the model (on mode, with the delegation policy on); in observe mode it is only logged.
 */
export async function afterTool($: any, c: Ctx, e: any, r0: any, command?: string, said: string[] = []): Promise<any> {
  if (!r0 || typeof r0 !== 'object' || 'deny' in r0) return r0
  // What Claude should read beside this result (a failing check, a risky file).
  const r = said.length && c.s.mode === 'on' ? { ...r0, context: [...(Array.isArray(r0.context) ? r0.context : []), ...said] } : r0
  const extended = await safe($, c, 'tool result', null, () => {
    if (e.tool === 'Agent' || e.tool === 'Task') {
      const delegating = c.s.mode === 'on' && c.opt.delegation
      const text = typeof r.text === 'string' ? r.text : ''
      const said: string[] = []
      if (e.subagent_type === 'fork') {
        const copy = onCopy(c.s, String(e.prompt ?? ''))
        c.s = copy.state
        if (copy.nudge) {
          log(c, 'nudge', `${delegating ? 'suggested' : 'would suggest'} a named helper: a copy of the conversation was sent to search or run commands`)
          said.push(copy.nudge)
        }
      }
      // Started in the background: its report comes later, by a notice (prompt.submit).
      if (!launched(r, text)) {
        const done = onHelperReport(c.s, { call: String(e.tool_use_id ?? '') }, r.isError === true, text, now())
        c.s = done.state
        if (done.note) {
          log(c, 'helper', 'its report was incomplete')
          said.push(done.note)
        }
      }
      return delegating && said.length ? { ...r, context: [...(Array.isArray(r.context) ? r.context : []), ...said] } : null
    }
    const out = onMainTool(c.s, { readOnly: r.isReadOnly === true, chars: typeof r.text === 'string' ? r.text.length : 0, command }, env(c))
    c.s = out.state
    if (!out.nudge) return null
    const what = out.nudge.includes('read-only steps') ? 'many read-only steps here' : 'huge command output here'
    if (c.s.mode !== 'on' || !c.opt.delegation) {
      log(c, 'nudge', `would suggest a helper: ${what}`)
      return null
    }
    log(c, 'nudge', `suggested a helper: ${what}`)
    return { ...r, context: [...(Array.isArray(r.context) ? r.context : []), out.nudge] }
  })
  return extended ?? r
}

/** A file is about to change, or a command changed it: what follows for the task, and what Claude should read about it. */
export function fileChanged($: any, c: Ctx, path: string): string[] {
  const r = onFileChange(c.s, relativePath(path, c.cwd), env(c))
  c.s = r.state
  learnRework(c)
  for (const n of r.notes) toast($, c, n)
  show($, c)
  return c.opt.reminders ? r.context : []
}
