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
import { READING_COMMAND, readingOn } from './reading'
import { SHARE_NO, SHARE_THANKS } from './rows'
import { contribution } from './sharing'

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
export function modelsLine(c: Ctx, tier: Tier | null): string[] {
  const parts: string[] = []
  if (c.provider !== 'anthropic') parts.push(`models served by ${PROVIDER_NAMES[c.provider] ?? c.provider}`)
  if (tier === 'fable' || c.s.task?.choice?.tier === 'fable') parts.push(`Fable ${c.fable === 'included' ? 'is included in your plan' : c.fable === 'credits' ? 'uses credits on your plan' : 'is not available here'}`)
  return parts.length ? [parts.join(' · ')] : []
}

/** /mancer status: what an add-on such as ModelMancer Pro handed over (shown only when it did). */
export function addonLine(c: Ctx): string {
  return `add-on (ModelMancer Pro or another plugin) handed over: ${c.addonGave.map((g) => ADDON_GIFT_WORDS[g]).join(', ')}`
}

/** Who serves the models, as people say it. */
const PROVIDER_NAMES: Partial<Record<Provider, string>> = { anthropic: 'Anthropic', bedrock: 'Amazon Bedrock', vertex: 'Google Vertex AI', foundry: 'Microsoft Foundry', 'aws-platform': 'Claude Platform on AWS', gateway: 'a gateway' }

/** Every /mancer command, for "did you mean" (why is status's other name). */
export const MANCER_COMMANDS = ['help', 'status', 'why', 'on', 'off', 'observe', 'reading', 'stretch', 'receipt', 'week', 'forecast', 'fit', 'plan', 'replay', 'learned', 'verdict', 'forget', 'wrong', 'share', 'handoff', 'export', 'log', 'version'] as const

/** /mancer help: one line per command, grouped. */
export const MANCER_HELP = [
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

