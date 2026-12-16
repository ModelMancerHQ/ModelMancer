// The /mancer command.

import type { Override } from '../core/classify'
import { COMMUNITY_URL, CONSENT_TEXT, countNudge, emptyFeatureCounts, previewText, sharedOutcomes } from '../core/community'
import { COMMUNITY_DEFAULTS } from '../core/community-defaults'
import { emptyLearned, SAY_WHICH_WAY } from '../core/learn'
import { ratesOf, weeklyRisk } from '../core/ledger'
import type { Provider, Tier } from '../core/models'
import { parsePlan, PLAN_NAMES, PLANS, planText } from '../core/plan'
import { providerOfModel } from '../core/providers'
import { RELEASE as VERSION } from '../core/release'
import { accuracyText, exportLearned, fitText, forecastText, learnedText, logText, receiptText, statusText, weekReport, weekStart, wrongIssue } from '../core/report'
import { applied, emptyWatched, feedbackThanks, fitCheck, forecast, HANDOFF_PROMPT, markWrong, type Mode, type State, stretchWanted, type Wrong } from '../core/session'
import { currentPicks, modelVerdict, tableModels, verdictText } from '../core/verdict'
import { storedCheckMemory, VERSION_CHECK_KEY, versionText } from '../core/versioncheck'
import { cap, localDate, localTime, notOneOf, plural, SUPPORT_EMAIL } from '../core/words'
import { type AddonGift, change, type Ctx, env, freshCommunity, log, now, ratesNow, sharing, wantsToShare } from './context'
import { weeklyForecast } from './learning'
import { toast, versionCheckOff } from './notices'
import { chooseReading, READING_COMMAND, readingOn } from './reading'
import { replay, replayShare } from './replay'
import { answerShare, chooseMode, SHARE_NO, SHARE_THANKS } from './rows'
import { changeShared, contribution, readRecorded, readShared, readToolData } from './sharing'
import { readStore, save } from './stored'

const ADDON_GIFT_WORDS: Record<AddonGift, string> = {
  peers: 'learning from your other computers',
  advice: "a learner's advice",
  rules: 'team rules',
  defaults: 'fresher community defaults',
  asks: "your team's request to share",
}

/**
 * /mancer status: who serves the models when it is not Anthropic, and how Fable is paid for when this
 * task's pick is Fable. Nothing when neither applies (the model data's date is in /mancer version).
 */
function modelsLine(c: Ctx, tier: Tier | null): string[] {
  const parts: string[] = []
  if (c.provider !== 'anthropic') parts.push(`models served by ${PROVIDER_NAMES[c.provider] ?? c.provider}`)
  if (tier === 'fable' || c.s.task?.choice?.tier === 'fable') parts.push(`Fable ${c.fable === 'included' ? 'is included in your plan' : c.fable === 'credits' ? 'uses credits on your plan' : 'is not available here'}`)
  return parts.length ? [parts.join(' · ')] : []
}

/** /mancer status: what an add-on such as ModelMancer Pro handed over (shown only when it did). */
function addonLine(c: Ctx): string {
  return `add-on (ModelMancer Pro or another plugin) handed over: ${c.addonGave.map((g) => ADDON_GIFT_WORDS[g]).join(', ')}`
}

/** Who serves the models, as people say it. */
const PROVIDER_NAMES: Partial<Record<Provider, string>> = { anthropic: 'Anthropic', bedrock: 'Amazon Bedrock', vertex: 'Google Vertex AI', foundry: 'Microsoft Foundry', 'aws-platform': 'Claude Platform on AWS', gateway: 'a gateway' }

/** Every /mancer command, for "did you mean" (why is status's other name). */
const MANCER_COMMANDS = ['help', 'status', 'why', 'on', 'off', 'observe', 'reading', 'stretch', 'receipt', 'week', 'forecast', 'fit', 'plan', 'replay', 'learned', 'verdict', 'forget', 'wrong', 'share', 'handoff', 'export', 'log', 'version'] as const

/** /mancer help: one line per command, grouped. */
const MANCER_HELP = [
  'ModelMancer commands (/mancer <command>):',
  '',
  'What it does now',
  '  status                       the pick for this task and why (also: why)',
  '  on · observe · off           let it pick · only watch · stop (new sessions keep it)',
  '  reading [on|off]             a small model reads each new task, for a better pick',
  '  stretch [on|off|auto]        routine work one step cheaper when a limit would run out',
  '',
  'Your usage',
  '  receipt [n]                  the last n finished tasks (3 unless you say, at most 20)',
  '  week [last]                  cost against your own setting, outcomes, where it went; last: all of last week',
  '  fit                          what the current task should cost, and whether your limits allow it',
  '  forecast                     when your limits run out at this pace',
  '  plan [name|unset]            your plan, for limit estimates (pro, max5, max20, team-standard …)',
  '  replay [all] [days]          what it would have picked in past conversations (local only)',
  '',
  'Learning',
  '  learned                      what it has learned on this computer',
  '  verdict [model]              how a model does on your own results',
  '  forget                       clear what it learned (asks first)',
  '  wrong [too weak|too strong]  the pick for this task was wrong: it learns; alone: a report to email',
  '',
  'Sharing (off until you say yes)',
  '  share                        where it stands; share on, off, preview (exactly what is sent), reset',
  '  replay share preview|send    share your past weeks once, after a yes',
  '',
  'Other',
  '  handoff                      a summary to continue in a fresh session',
  '  log · export · version       decisions · what it learned as JSON · version and updates',
  '',
  'At the start of a message',
  '  m:fable m:opus m:sonnet m:haiku          the model, until m:auto',
  '  m:low m:medium m:high m:xhigh m:max      the effort, until m:auto',
  '  m:auto                                   hands the choice back',
  '  m:on m:observe m:off                     for this session only',
  '  m:good m:bad                             how the task went',
  '  m:wrong <what was needed>                the pick was wrong',
].join('\n')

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

/**
 * The person said the pick was wrong (m:wrong, /mancer wrong …): the log line and the report to send,
 * and the words that answer. The note is the person's own text: it goes into the report shown to them,
 * never into storage. `about`: the state with the task it is about, where the same message began a new one.
 */
export function saidWrong(c: Ctx, w: Wrong, about: State = c.s): string {
  if (!about.task) return 'ModelMancer: there is no task yet whose pick could be wrong.'
  log(c, 'wrong', w.why === 'too-weak' ? 'pick too weak' : w.why === 'too-costly' ? 'pick too strong' : 'no direction given')
  c.lastWrongIssue = wrongIssue(about, w.note, VERSION)
  c.dirty = true
  const report = '/mancer wrong shows an anonymous report you can email.'
  if (w.why) return `${feedbackThanks('down', w.why)} ${report}`
  if (c.s.mode !== 'on') return `ModelMancer: thanks, noted. It ${c.s.mode === 'off' ? 'is off' : 'only watches'} here, so its pick did not run and there is nothing to learn from. ${report}`
  return `ModelMancer: thanks, noted. ${SAY_WHICH_WAY} ${report}`
}

/** What a message of m: words alone set, where no note says it: the model, the effort, or the choice handed back. */
export function pinsSaid(overrides: readonly Override[], mode: Mode): string[] {
  const last = (kind: 'tier' | 'effort' | 'auto') => overrides.map((o) => o.kind).lastIndexOf(kind)
  const auto = last('auto')
  const tier = overrides.findLast((o) => o.kind === 'tier')
  const effort = overrides.findLast((o) => o.kind === 'effort')
  const set = [...(tier && last('tier') > auto ? [cap(tier.tier)] : []), ...(effort && last('effort') > auto ? [`${effort.effort} effort`] : [])]
  if ((set.length || auto >= 0) && mode !== 'on') return [`ModelMancer ${mode === 'off' ? 'is off' : 'only watches'}, so Claude Code's own model and effort stay. /mancer on lets it set them.`]
  if (set.length) return [`ModelMancer: ${set.join(', ')} from your next message on, until m:auto.`]
  return auto >= 0 ? ['ModelMancer: it chooses the model and effort again.'] : []
}

/** Not awaited by the command: Claude starts once it has answered. */
async function submitHandoff($: any, c: Ctx) {
  const sent = await $.prompt.submit({ text: HANDOFF_PROMPT }).catch(() => null)
  if (!sent || sent.drop) toast($, c, `ModelMancer: that could not be sent from here. Send this to Claude: ${HANDOFF_PROMPT}`, true)
}
