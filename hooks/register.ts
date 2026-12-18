// ModelMancer for Claude Code: a thin adapter between Claude Code's plugin hooks and the pure
// engine in ../core. Every hook fails open: on any internal error it passes the request through
// unchanged, and after repeated errors ModelMancer switches itself off for the session.

import type { Register } from 'claude-code'
import { adviceReview } from '../core/advice'
import { agentCategory, parseOverrides } from '../core/classify'
import { codebaseOf } from '../core/codebase'
import { checkBrief, DELEGATION_POLICY, RESULT_FOOTER } from '../core/delegation'
import { learnVocab, REASON_LABEL, REASON_SHORT, REASONS_FOR } from '../core/learn'
import { costScaleOf } from '../core/ledger'
import { helperNotice } from '../core/handback'
import { type Effort, effortPerMessage, providerFrom, type Tier, tierOf } from '../core/models'
import { parseTeamRules, relativePath } from '../core/paths'
import { learnOutput, tierRank } from '../core/planner'
import { policyFloors } from '../core/policy'
import { RELEASE as VERSION } from '../core/release'
import { fitText } from '../core/report'
import { diffId, needsReview, reviewRequest } from '../core/review'
import { areaTerms } from '../core/scope'
import { appHandoff, applied, commandFiles, contextAdvice, feedbackThanks, fitCheck, fitUpdate, freshNudge, levelOf, noteLift, noteRan, noteStartFit, nudgeAfterTask, onAgentSpawn, onClear, onCommand, onCopy, onFileChange, onHelperId, onHelperReport, onHelperStart, onHelperUsage, onMainResponse, onMainTool, onPlanTool, onPrompt, onReviewHeld, recordQuota, withCacheInfo, withImporters, withOwn } from '../core/session'
import { mancerCommand as mancerCommandIn, pinsSaid, saidWrong } from './command'
import { available, change, type Ctx, env, live, log, MAX_ERRORS, modelId, newCtx, now, optionsNote, optionsOf, safe as safeIn } from './context'
import { agentModel as agentModelIn, helperStep as helperStepIn, POLICY_ID, policyFallback, sentRender } from './helpers'
import { checkCost, importers as importersIn, learnRework, logReading, logSpend, recordFinished, settleCommits as settleCommitsIn, trackedFiles as trackedFilesIn } from './learning'
import { atRest as atRestIn, greet as greetIn, show as showIn, toast as toastIn, updatePathNow as updatePathNowIn, working } from './notices'
import { mancerNoun } from './noun'
import { AUTOMATIC, FROM_PERSON, noteUnsure, readRowDue, secondOpinion as secondOpinionIn } from './reading'
import { bandAfterPrompt, bandPress, bandWanted, compacted, maybeObserveNudge, modeChosen, readRow as readRowIn, shareDue, shareRow as shareRowIn, shortenRow as shortenRowIn, turnOnRow as turnOnRowIn } from './rows'
import { communityUpload as communityUploadIn, syncInstall as syncInstallIn } from './sharing'
import { afterTool as afterToolIn, fileChanged as fileChangedIn } from './tool-result'
import { fromStored, pinModel, readStore as readStoreIn, save as saveIn, saveFailed } from './stored'
export { mancerNoun } from './noun'
export { keepMode, modeReply } from './rows'


/**
 * The calls that ModelMancer's helper files make, each written here as a plain call on $, so the directory
 * reads every call the mod makes in this file. The helpers get this object, never $ itself.
 */
function capsOf($: any) {
  return {
    agent: { list: () => $.agent.list() },
    clock: {
      after: (ms: number, run: () => void) => $.clock.after(ms, run),
      sleep: (ms: number, o?: any) => (o === undefined ? $.clock.sleep(ms) : $.clock.sleep(ms, o)),
    },
    command: { run: (a: any) => $.command.run(a) },
    config: {
      list: () => $.config.list(),
      setMode: (value: string) => $.config.set({ key: 'modelmancer.mode', value }),
    },
    env: {
      // Fixed names only: every variable the helpers read is listed here.
      get: (name: string): Promise<string | undefined> =>
      name === 'ANTHROPIC_BASE_URL' ? $.env.get('ANTHROPIC_BASE_URL') :
      name === 'CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC' ? $.env.get('CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC') :
      name === 'CLAUDE_CODE_PLUGIN_CACHE_DIR' ? $.env.get('CLAUDE_CODE_PLUGIN_CACHE_DIR') :
      name === 'CLAUDE_CODE_SUBAGENT_MODEL' ? $.env.get('CLAUDE_CODE_SUBAGENT_MODEL') :
      name === 'CLAUDE_CODE_SUBAGENT_MODEL_FORCE' ? $.env.get('CLAUDE_CODE_SUBAGENT_MODEL_FORCE') :
      name === 'CLAUDE_CODE_USE_BEDROCK' ? $.env.get('CLAUDE_CODE_USE_BEDROCK') :
      name === 'CLAUDE_CODE_USE_FOUNDRY' ? $.env.get('CLAUDE_CODE_USE_FOUNDRY') :
      name === 'CLAUDE_CODE_USE_MANTLE' ? $.env.get('CLAUDE_CODE_USE_MANTLE') :
      name === 'CLAUDE_CODE_USE_VERTEX' ? $.env.get('CLAUDE_CODE_USE_VERTEX') :
      name === 'CLAUDE_CONFIG_DIR' ? $.env.get('CLAUDE_CONFIG_DIR') :
      name === 'DO_NOT_TRACK' ? $.env.get('DO_NOT_TRACK') :
      name === 'HOME' ? $.env.get('HOME') :
      name === 'MODELMANCER_HOME' ? $.env.get('MODELMANCER_HOME') :
      name === 'USERPROFILE' ? $.env.get('USERPROFILE') :
      Promise.resolve(undefined),
    },
    fs: {
      list: (dir: string) => $.fs.list(dir),
      read: (path: string, o?: any) => (o === undefined ? $.fs.read(path) : $.fs.read(path, o)),
      write: (path: string, data: string) => $.fs.write(path, data),
    },
    http: { fetch: (url: string, init: any) => $.http.fetch(url, init) },
    model: { complete: (a: any, o?: any) => (o === undefined ? $.model.complete(a) : $.model.complete(a, o)) },
    process: { run: (argv: string[]) => $.process.run(argv) },
    prompt: { submit: (a: any) => $.prompt.submit(a) },
    session: {
      compact: (a: any) => $.session.compact(a),
      info: () => $.session.info(),
      usage: () => $.session.usage(),
    },
    state: { enginePlugins: () => $.state.get({ plugin: 'engine', key: 'plugins' }) },
    store: {
      get: (key: string, o?: any) => (o === undefined ? $.store.get(key) : $.store.get(key, o)),
      set: (key: string, value: unknown, o?: any) => (o === undefined ? $.store.set(key, value) : $.store.set(key, value, o)),
    },
    ui: {
      invalidate: (name: string) => $.ui.invalidate(name),
      resolve: (e: any) => $.ui.resolve(e),
      status: (text: string | undefined) => $.ui.status(text),
      toast: (text: string) => $.ui.toast(text),
    },
  }
}

// The hooks hand $ only to these functions; each gives the helper the calls above, not $.
function afterTool($: any, a1: Parameters<typeof afterToolIn>[1], a2: Parameters<typeof afterToolIn>[2], a3: Parameters<typeof afterToolIn>[3], a4?: Parameters<typeof afterToolIn>[4], a5?: Parameters<typeof afterToolIn>[5]): ReturnType<typeof afterToolIn> {
  return afterToolIn(capsOf($), a1, a2, a3, a4, a5)
}
function agentModel($: any, a1: Parameters<typeof agentModelIn>[1], a2: Parameters<typeof agentModelIn>[2], a3: Parameters<typeof agentModelIn>[3]): ReturnType<typeof agentModelIn> {
  return agentModelIn(capsOf($), a1, a2, a3)
}
function atRest($: any, a1: Parameters<typeof atRestIn>[1], a2?: Parameters<typeof atRestIn>[2]): ReturnType<typeof atRestIn> {
  return atRestIn(capsOf($), a1, a2)
}
function communityUpload($: any, a1: Parameters<typeof communityUploadIn>[1]): ReturnType<typeof communityUploadIn> {
  return communityUploadIn(capsOf($), a1)
}
function fileChanged($: any, a1: Parameters<typeof fileChangedIn>[1], a2: Parameters<typeof fileChangedIn>[2]): ReturnType<typeof fileChangedIn> {
  return fileChangedIn(capsOf($), a1, a2)
}
function greet($: any, a1: Parameters<typeof greetIn>[1]): ReturnType<typeof greetIn> {
  return greetIn(capsOf($), a1)
}
function helperStep($: any, a1: Parameters<typeof helperStepIn>[1], a2: Parameters<typeof helperStepIn>[2], a3: Parameters<typeof helperStepIn>[3]): ReturnType<typeof helperStepIn> {
  return helperStepIn(capsOf($), a1, a2, a3)
}
function importers($: any, a1: Parameters<typeof importersIn>[1], a2: Parameters<typeof importersIn>[2]): ReturnType<typeof importersIn> {
  return importersIn(capsOf($), a1, a2)
}
function mancerCommand($: any, a1: Parameters<typeof mancerCommandIn>[1], a2: Parameters<typeof mancerCommandIn>[2]): ReturnType<typeof mancerCommandIn> {
  return mancerCommandIn(capsOf($), a1, a2)
}
function readRow($: any, a1: Parameters<typeof readRowIn>[1], a2: Parameters<typeof readRowIn>[2], a3: Parameters<typeof readRowIn>[3]): ReturnType<typeof readRowIn> {
  return readRowIn(capsOf($), a1, a2, a3)
}
function readStore($: any, a1?: Parameters<typeof readStoreIn>[1]): ReturnType<typeof readStoreIn> {
  return readStoreIn(capsOf($), a1)
}
function safe<T>($: any, c: Ctx, what: string, fallback: T, work: () => Promise<T> | T): Promise<T> {
  return safeIn(capsOf($), c, what, fallback, work)
}
function save($: any, a1: Parameters<typeof saveIn>[1]): ReturnType<typeof saveIn> {
  return saveIn(capsOf($), a1)
}
function secondOpinion($: any, a1: Parameters<typeof secondOpinionIn>[1], a2: Parameters<typeof secondOpinionIn>[2]): ReturnType<typeof secondOpinionIn> {
  return secondOpinionIn(capsOf($), a1, a2)
}
function settleCommits($: any, a1: Parameters<typeof settleCommitsIn>[1]): ReturnType<typeof settleCommitsIn> {
  return settleCommitsIn(capsOf($), a1)
}
function shareRow($: any, a1: Parameters<typeof shareRowIn>[1], a2: Parameters<typeof shareRowIn>[2], a3: Parameters<typeof shareRowIn>[3], a4: Parameters<typeof shareRowIn>[4]): ReturnType<typeof shareRowIn> {
  return shareRowIn(capsOf($), a1, a2, a3, a4)
}
function shortenRow($: any, a1: Parameters<typeof shortenRowIn>[1], a2: Parameters<typeof shortenRowIn>[2], a3: Parameters<typeof shortenRowIn>[3]): ReturnType<typeof shortenRowIn> {
  return shortenRowIn(capsOf($), a1, a2, a3)
}
function show($: any, a1: Parameters<typeof showIn>[1]): ReturnType<typeof showIn> {
  return showIn(capsOf($), a1)
}
function syncInstall($: any, a1: Parameters<typeof syncInstallIn>[1]): ReturnType<typeof syncInstallIn> {
  return syncInstallIn(capsOf($), a1)
}
function toast($: any, a1: Parameters<typeof toastIn>[1], a2: Parameters<typeof toastIn>[2], a3?: Parameters<typeof toastIn>[3]): ReturnType<typeof toastIn> {
  return toastIn(capsOf($), a1, a2, a3)
}
function trackedFiles($: any, a1: Parameters<typeof trackedFilesIn>[1]): ReturnType<typeof trackedFilesIn> {
  return trackedFilesIn(capsOf($), a1)
}
function turnOnRow($: any, a1: Parameters<typeof turnOnRowIn>[1], a2: Parameters<typeof turnOnRowIn>[2], a3: Parameters<typeof turnOnRowIn>[3]): ReturnType<typeof turnOnRowIn> {
  return turnOnRowIn(capsOf($), a1, a2, a3)
}
function updatePathNow($: any): ReturnType<typeof updatePathNowIn> {
  return updatePathNowIn(capsOf($))
}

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
        const staged = await $.process.run(['git', '-C', c.cwd, 'diff', '--cached', '--name-only']).catch(() => null)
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
