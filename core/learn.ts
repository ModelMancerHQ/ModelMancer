// Self-learning, all local. Two learners:
//
// 1. Where to start: per repository and category, how often tasks that started on a given rung
//    went well, and what they cost. It moves the start up where tasks often go wrong and tries one
//    rung lower where they always go well. Never lower on risky work, never without enough tasks.
//
// 2. Vocabulary: which words in this person's prompts signal harder or easier work, learned from
//    their overrides (m:fable = too weak, m:sonnet = too strong) and outcomes. A tiny hashed-word
//    linear model on top of the built-in rules.
//
// Old evidence fades (decay), so the learners follow new habits and new models.

import { type Category, EFFORTS, type Effort, type Tier, TIERS } from './models'
import { kindName } from './words'

// ---------------------------------------------------------------------------------------------
// Outcomes

export type Outcome = 'good' | 'bad' | 'unknown'

export type Costs = Record<string, [n: number, ln: number]>

export interface Evidence {
  /** Tasks seen (decayed). */
  n: number
  good: number
  bad: number
  /** Sum of estimated USD (decayed). */
  usd: number
  /** Results counted here without fading: how many tries there were. Missing in evidence of older versions. */
  runs?: number
  /** Per size, for tasks that may be compared (core/session.ts comparedAs): how many (decayed) and the sum of the logarithms of their costs, so one huge task does not decide. */
  costs?: Costs
}

export interface StartStats {
  /** Learned shift of the starting rung: -1, 0, +1 or +2. */
  shift: number
  /** Evidence per starting shift ("-1", "0", "1", "2"). */
  byShift: Record<string, Evidence>
  /** When the shift last changed (ms), to explain and to let new evidence build up. */
  changedAt: number
  why: string
}

export interface Learned {
  version: 1
  /**
   * 1: gathered since a cheaper start really runs cheaper (0.5.11). Missing: from before, when the
   * level below the usual start ran the same model and effort; see withoutUntested.
   */
  tested?: 1
  starts: Record<string, StartStats> // key: `${repo}|${category}`
  vocab: Record<string, number> // hashed feature -> weight (positive: harder)
  vocabUpdates: number
}

export const emptyLearned = (): Learned => ({ version: 1, tested: 1, starts: {}, vocab: {}, vocabUpdates: 0 })

export const DECAY = 0.97 // per task recorded in the same bucket: about half weight after 23 tasks
export const MIN_TASKS_UP = 8
export const MIN_TASKS_DOWN = 15
export const BAD_RATE_UP = 0.35
export const BAD_RATE_DOWN = 0.05
/** Below the usual start, work goes back up sooner: quality comes first. */
export const BAD_RATE_BACK = 0.2

/** How often a task that may try a cheaper start does. */
export const TRIAL_RATE = 0.2
/** The least weight judged trials must still have before the start moves down (older ones fade), how many there must have been, and the most that may have gone badly. */
export const TRIAL_MIN = 3
export const TRIAL_RUNS = 6
export const TRIAL_BAD_RATE = 0.1
/** A trial that went badly pauses them until its weight has decayed below this: about a dozen tasks of that kind. */
export const TRIAL_PAUSE_BAD = 0.7
/** What a task that started cheaper may cost at most, against the usual start, for the start to move down. */
export const CHEAPER_AT_MOST = 0.95
/** From here on it costs more: more tries and longer work ate the saving, and the start goes back. */
export const DEARER_FROM = 1.1
/** Tasks with a known cost each side needs before the two are compared. */
export const PRICED_MIN = 3
/** Once a start has moved down, this share of its tasks still starts as usual, so the comparison goes on. */
export const HOLD_BACK = 0.1

export const startKey = (repo: string, category: Category) => `${repo}|${category}`

const emptyEvidence = (): Evidence => ({ n: 0, good: 0, bad: 0, usd: 0 })

/** Categories where a cheaper start is never tried: their default already is the safety floor. */
export const NO_DOWNSHIFT: readonly Category[] = ['security', 'debugging', 'architecture', 'reasoning', 'orchestration', 'finance', 'legal']

export function shiftFor(l: Learned, repo: string, category: Category): StartStats | null {
  return l.starts[startKey(repo, category)] ?? null
}

/**
 * What tasks that started cheaper cost against those at the usual start (1: the same), by their typical
 * cost; null: too few to say. Small tasks are compared with small ones and medium with medium: trials
 * are never large, and against a mix of sizes they would look cheap for that alone. `only`: one size.
 */
export function costRatio(cheaper: Pick<Evidence, 'costs'> | null | undefined, usual: Pick<Evidence, 'costs'> | null | undefined, only?: string): number | null {
  let a = 0
  let b = 0
  let weight = 0
  let sum = 0
  for (const [size, [n, ln]] of Object.entries(cheaper?.costs ?? {})) {
    const [m, lm] = usual?.costs?.[size] ?? [0, 0]
    if (n < 0.5 || m < 0.5 || (only && size !== only)) continue
    const w = (n * m) / (n + m)
    a += n
    b += m
    weight += w
    sum += w * (ln / n - lm / m)
  }
  if (a < PRICED_MIN || b < PRICED_MIN) return null
  const r = Math.exp(sum / weight)
  return Number.isFinite(r) ? r : null
}

const fadedCosts = (c: Costs): Costs => Object.fromEntries(Object.entries(c).map(([k, [n, ln]]) => [k, [n * DECAY, ln * DECAY]]))
/** A cost too small to be a task's (nothing measured) compares nothing. */
const withCost = (c: Costs | undefined, size: string | null, usd: number): Costs | undefined => {
  if (!size || !Number.isFinite(usd) || usd <= 1e-6) return c
  const [n, ln] = c?.[size] ?? [0, 0]
  return { ...c, [size]: [n + 1, ln + Math.log(usd)] }
}
const addedCosts = (a: Costs | undefined, b: Costs | undefined): Costs | undefined => {
  if (!a || !b) return a ?? b
  const out: Costs = { ...a }
  for (const [k, [n, ln]] of Object.entries(b)) out[k] = [(out[k]?.[0] ?? 0) + n, (out[k]?.[1] ?? 0) + ln]
  return out
}
const validCosts = (c: unknown): boolean => c === undefined || (record(c) && Object.keys(c).length <= 5 && Object.values(c).every((x) => Array.isArray(x) && x.length === 2 && finite(x[0], 0, 1e6) && finite(x[1], -1e8, 1e8)))

/**
 * Whether the cheaper level held up where it was tried, in trials or in stretch mode: tried often enough,
 * as good as ever, and really cheaper. Less effort that needs more steps saves nothing.
 */
export const trialsHeld = (e: Evidence | undefined, usual: Evidence | undefined): boolean => !!e && e.n >= TRIAL_MIN && (e.runs ?? 0) >= TRIAL_RUNS && e.bad / e.n <= TRIAL_BAD_RATE && (costRatio(e, usual) ?? 1) <= CHEAPER_AT_MOST

/** Whether enough tries showed that starting cheaper costs no less. */
const noSaving = (e: Evidence | undefined, usual: Evidence | undefined, from: number): boolean => (e?.runs ?? 0) >= TRIAL_RUNS && (costRatio(e, usual) ?? 0) >= from

/** Whether a task of a kind that starts lower is one of those that still start as usual. */
export const heldBack = (shift: number, rand: (() => number) | undefined): boolean => shift < 0 && typeof rand === 'function' && rand() >= 1 - HOLD_BACK

/**
 * Whether a kind of work that starts as usual may try a cheaper start now: the usual start has gone
 * well, and no cheaper one went badly lately. A start already lower passes too: an add-on may hold one
 * size of the work at the usual start, and only trials can show that size that less is enough.
 */
export function trialDue(l: Learned, repo: string, category: Category): boolean {
  if (NO_DOWNSHIFT.includes(category)) return false
  const st = shiftFor(l, repo, category)
  const here = st?.byShift['0']
  if (!st || st.shift > 0 || !here || here.n < MIN_TASKS_UP || here.bad / here.n > BAD_RATE_DOWN) return false
  // Tried and no cheaper: not again until that evidence has faded.
  return (st.byShift['-1']?.bad ?? 0) < TRIAL_PAUSE_BAD && !noSaving(st.byShift['-1'], here, 1)
}

type CheaperTask = { cheaper?: boolean; escalations: number; pathRisk: string; pathLabels: readonly string[]; lifted?: boolean }

/** Whether something raised a task after its start: a failed check, a risky file, a change larger than it looked, or the person (a pin, their own higher effort). */
export const raisedSince = (t: CheaperTask): boolean => t.escalations > 0 || t.pathRisk !== 'normal' || t.pathLabels.includes('large scope') || !!t.lifted

/**
 * What a finished task says about the level it started at. For one that started cheaper (a trial,
 * stretch mode, a learned start), a check that had to raise it says the start was not enough, whatever
 * came of it; raised by its files or the person, it did not run cheaper for long enough to say
 * anything good.
 */
export function startOutcome(t: CheaperTask, outcome: Outcome): Outcome {
  if (!t.cheaper || outcome === 'bad') return outcome
  return t.escalations > 0 ? 'bad' : raisedSince(t) ? 'unknown' : outcome
}

/** What a task's start asked for, and whether it made a difference (core/session.ts Task). */
export interface StartLevel {
  learnedShift: number
  stretch?: number
  cheaper?: boolean
}

/** Whether a start one step cheaper was asked for: stretch mode, or a learned cheaper start. */
export const asksCheaper = (t: StartLevel): boolean => (t.stretch ?? 0) < 0 || t.learnedShift < 0

/** The level asked for: the learned start, one step lower in stretch mode. */
export const askedLevel = (t: StartLevel): number => t.learnedShift + (t.stretch ?? 0)

/**
 * The level a task really started at. A cheaper step that changed nothing (the person's own higher
 * effort, a floor or a pin held it, or there was nothing lower) counts as the level above: it is no
 * evidence that less is enough, and its work was not done cheaper.
 */
export const levelOf = (t: StartLevel): number => askedLevel(t) + (asksCheaper(t) && !t.cheaper ? 1 : 0)

/** Whether stretch mode really made the task cheaper. */
export const ranStretched = (t: StartLevel): boolean => (t.stretch ?? 0) < 0 && t.cheaper === true

/**
 * Learning from before a cheaper start really ran cheaper, without what it does not show. Those tasks
 * ran at the usual model and effort or above, so their good results say nothing about less: the
 * cheaper starts go back to the usual one, and they and the good record behind them start again.
 * Results that argue for more care stay.
 */
export function withoutUntested(l: Learned): Learned {
  if (l.tested) return l
  const starts = Object.fromEntries(
    Object.entries(l.starts).map(([key, s]) => {
      const byShift = Object.fromEntries(Object.entries(s.byShift).filter(([k, e]) => Number(k) > 0 || (Number(k) === 0 && e.n > 0 && e.bad / e.n > BAD_RATE_DOWN)))
      return [key, s.shift < 0 ? { ...s, shift: 0, byShift, why: '' } : { ...s, byShift }]
    }),
  )
  return { ...l, tested: 1, starts }
}

/**
 * Records a finished task: which shift it started with, whether it went well, what it cost.
 * `risky` work (risky files, risky signals) never teaches a downshift. `like`: the size its cost may be
 * compared under (core/session.ts comparedAs); null: not at all.
 */
export function recordOutcome(l: Learned, repo: string, category: Category, startShift: number, outcome: Outcome, usd: number, risky: boolean, now: number, weight = 1, seedShift = startShift, like: string | null = null): Learned {
  if (outcome === 'unknown') return l
  const key = startKey(repo, category)
  // The first outcome seeds the local start from the shift the task normally starts at (which may
  // be a community default). A stretched task's evidence goes to the level it really ran at, but
  // never seeds the start: stretch is temporary. Nor does one task ever seed a cheaper start (a team's
  // budget or a community default asked for it): that takes trials.
  const cur: StartStats = l.starts[key] ?? { shift: Math.max(0, seedShift), byShift: {}, changedAt: 0, why: '' }
  const by: Record<string, Evidence> = {}
  for (const [k, e] of Object.entries(cur.byShift)) by[k] = { n: e.n * DECAY, good: e.good * DECAY, bad: e.bad * DECAY, usd: e.usd * DECAY, ...(e.runs !== undefined ? { runs: e.runs } : {}), ...(e.costs ? { costs: fadedCosts(e.costs) } : {}) }
  const k = String(startShift)
  const e = by[k] ?? emptyEvidence()
  // A weaker good (outcomeWeight) counts part of a task: a cheaper start needs more of them.
  const w = outcome === 'good' ? Math.min(1, Math.max(0, weight)) : 1
  by[k] = { n: e.n + w, good: e.good + (outcome === 'good' ? w : 0), bad: e.bad + (outcome === 'bad' ? 1 : 0), usd: e.usd + usd, runs: Math.min(1e6, (e.runs ?? 0) + w) }
  const costs = withCost(e.costs, like, usd)
  if (costs) by[k] = { ...by[k]!, costs }

  let shift = cur.shift
  let why = cur.why
  let changedAt = cur.changedAt
  const here = by[String(shift)]
  if (here && here.n >= MIN_TASKS_UP && here.bad / here.n >= (shift < 0 ? BAD_RATE_BACK : BAD_RATE_UP) && shift < 2) {
    shift += 1
    why = `${Math.round(here.bad)} of ${Math.round(here.n)} recent ${category} tasks went wrong at the previous start`
    changedAt = now
  } else if (shift < 0 && noSaving(here, by['0'], DEARER_FROM)) {
    shift = 0
    why = `starting ${category} tasks lower cost no less here`
    changedAt = now
  } else if (here && here.n >= MIN_TASKS_DOWN && here.bad / here.n <= BAD_RATE_DOWN && shift > (NO_DOWNSHIFT.includes(category) ? 0 : -1) && !risky) {
    // Only step down when the level below has not already proven worse.
    const below = by[String(shift - 1)]
    // Below the usual start, only where some tasks tried it first and it was enough.
    if (shift === 0 ? trialsHeld(below, here) : !below || below.n < MIN_TASKS_UP || below.bad / below.n < BAD_RATE_UP) {
      why = shift === 0 ? `${Math.round(here.n)} recent ${category} tasks went well, and so did ${Math.round(below?.runs ?? 0)} cheaper ones at ${Math.round((1 - (costRatio(below, here) ?? 1)) * 100)}% less cost` : `${Math.round(here.n)} recent ${category} tasks went well; trying one level lower`
      shift -= 1
      changedAt = now
    }
  }
  return { ...l, starts: { ...l.starts, [key]: { shift, byShift: by, changedAt, why } } }
}

// ---------------------------------------------------------------------------------------------
// Vocabulary

const BUCKETS = 4096
const STOP = new Set('the a an and or to of in on for with is are be this that it i you we my our me please can could would should do does make get use need want also just'.split(' '))

export function features(text: string): string[] {
  const words = text.toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, ' ').split(/\s+/).filter((w) => w.length > 2 && !STOP.has(w)).slice(0, 200)
  const out = new Set<string>()
  for (let i = 0; i < words.length; i++) {
    out.add(words[i]!)
    if (i + 1 < words.length) out.add(words[i] + ' ' + words[i + 1])
  }
  return [...out].map(hash)
}

function hash(s: string): string {
  let h = 2166136261
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619)
  return String((h >>> 0) % BUCKETS)
}

/** Learned difficulty of a text in rungs: positive means harder than the rules think. */
export function vocabScore(l: Learned, text: string): number {
  if (l.vocabUpdates < 5) return 0
  const f = features(text)
  if (!f.length) return 0
  let s = 0
  for (const k of f) s += l.vocab[k] ?? 0
  return s / Math.sqrt(f.length)
}

/** Rungs the vocabulary adds: only when it is clearly sure (|score| >= 1), at most one rung. */
export function vocabBump(l: Learned, text: string): number {
  const s = vocabScore(l, text)
  return s >= 1 ? 1 : s <= -1 ? -1 : 0
}

/**
 * One learning step from a correction: direction +1 (the choice was too weak) or -1 (too strong).
 * Plain online gradient step with weight decay; weights are kept small and the table bounded.
 */
export function learnVocab(l: Learned, text: string, direction: 1 | -1, rate = 0.4): Learned {
  return learnVocabFrom(l, features(text), direction, rate)
}

/** learnVocab from a request's hashed features (kept where the words are not: the other tools' tasks). */
export function learnVocabFrom(l: Learned, f: readonly string[], direction: 1 | -1, rate = 0.4): Learned {
  if (!f.length) return l
  const vocab = { ...l.vocab }
  const step = (rate * direction) / Math.sqrt(f.length)
  for (const k of f) vocab[k] = Math.max(-3, Math.min(3, (vocab[k] ?? 0) * 0.995 + step))
  // Bound the table: drop the smallest weights when it grows past the bucket count.
  const keys = Object.keys(vocab)
  if (keys.length > BUCKETS) {
    keys.sort((a, b) => Math.abs(vocab[a] ?? 0) - Math.abs(vocab[b] ?? 0))
    for (const k of keys.slice(0, keys.length - BUCKETS)) delete vocab[k]
  }
  return { ...l, vocab, vocabUpdates: l.vocabUpdates + 1 }
}

/** A task's outcome signals. `approved` is missing in state saved by older versions. */
export interface OutcomeSignals {
  negative: number
  positive: number
  checksPassedAtEnd: boolean | null
  committed: boolean
  askedForHelp: boolean
  reverted: boolean
  /** The person approved what the task produced ("ok, do it"), e.g. a plan or an analysis. */
  approved?: boolean
  /** The person's own verdict (👍/👎, m:good, m:bad): it decides the outcome. */
  feedback?: 'up' | 'down' | null
  /** Why, when the person said (a fixed reason, never their words). */
  feedbackWhy?: FeedbackReason | null
  /** A strong-model review of the commit: clean, or blocking issues found (counts as one objection). */
  review?: 'clean' | 'issues' | null
}

/** Why a person gave 👍 or 👎: fixed reasons, so they can be learned from and shared without any text. */
export const FEEDBACK_REASONS = ['quality', 'value', 'too-weak', 'too-costly', 'wrong', 'broke'] as const
export type FeedbackReason = (typeof FEEDBACK_REASONS)[number]
/** Which reasons go with which verdict. */
export const REASONS_FOR: Record<'up' | 'down', readonly FeedbackReason[]> = { up: ['quality', 'value'], down: ['too-weak', 'too-costly', 'wrong', 'broke'] }
/** How each reason reads on a button. */
export const REASON_LABEL: Record<FeedbackReason, string> = {
  quality: 'great quality',
  value: 'good value',
  'too-weak': 'quality too low',
  'too-costly': 'cost more than needed',
  wrong: 'misunderstood',
  broke: 'broke something',
}
/** The same reasons in a word or two, for a narrow screen. */
export const REASON_SHORT: Record<FeedbackReason, string> = {
  quality: 'quality',
  value: 'value',
  'too-weak': 'too weak',
  'too-costly': 'too costly',
  wrong: 'misunderstood',
  broke: 'broke it',
}
/**
 * What an m:wrong note says about the pick. It decides the task's outcome, so only notes that speak of the
 * pick itself count: "too weak" and "opus was too weak" do, "the password is too weak" does not.
 */
const OF_PICK = String.raw`^\W*(?:(?:it|that|this|the|your|a|an|pick|choice|model|effort|level|start|was|is|bit|little|way|far|much|just|still|clearly|total|complete|fable|opus|sonnet|haiku|low|medium|high|xhigh|max|das|es|dein|die|der|wahl|modell|war|ist|viel|etwas|deutlich)\W+)*`
const TOO_WEAK = new RegExp(String.raw`${OF_PICK}(?:too (?:weak|dumb)|weak\W*$|(?:not|\w+n['’]t) (?:strong|smart|good) enough|zu schwach|nicht (?:stark|gut) genug)(?!\w)`, 'i')
const TOO_STRONG = new RegExp(String.raw`${OF_PICK}(?:too (?:strong|expensive|costly|much\W*$)|costs? too much|strong\W*$|overkill|zu (?:stark|teuer))(?!\w)`, 'i')
/** What would have been right, by name. */
const MORE = String.raw`(?:(?:a |some )?(?:stronger|smarter|bigger)(?: model| one)?|more (?:effort|thinking))`
const LESS = String.raw`(?:(?:a )?(?:cheaper|smaller|weaker)(?: model| one)?|less (?:effort|thinking))`
/** A model or level by name: which way it points depends on what was picked. */
const NAMED = String.raw`(?:fable|opus|sonnet|haiku|xhigh|max|low)`
const right = (what: string, enough: string) =>
  new RegExp(String.raw`\b(?:needs?|needed|should have (?:been|used)|should be|use|wanted) ${what}(?!\w)|(?<![\w-])${what} (?:(?:was|is|were) (?:needed|required|${enough})|needed|would (?:do|have (?:done|been)|be (?:right|better|${enough}))|should have been used)(?!\w)|^\W*${what} please\W*$`, 'i')
const NEEDS_MORE = right(MORE, 'right')
const NEEDS_LESS = right(LESS, 'enough')
const NEEDS_NAMED = right(NAMED, '(?:right|enough)')
/** "Should not have been opus", "why opus?": then the model named says nothing about which way. */
const DENIED = /\b(?:not|no|never|without|why|cannot|nicht|kein\w*|warum)\b|n['’]t\b/i
const BOTH = [/\btoo weak\b|\bzu schwach\b/i, /\btoo (?:strong|expensive|costly)\b|\boverkill\b|\bzu (?:stark|teuer)\b/i] as const

/** Which way a model or level named as the right one lies from the pick: "opus would do" is up from Sonnet, down from Fable. */
function namedDirection(note: string, pick: { tier: Tier; effort: Effort } | null | undefined): number {
  const m = NEEDS_NAMED.exec(note)
  const name = m && /\b(fable|opus|sonnet|haiku|xhigh|max|low)\b/i.exec(m[0])?.[1]?.toLowerCase()
  if (!name || !pick) return 0
  const tier = TIERS.indexOf(name as Tier)
  return Math.sign(tier >= 0 ? tier - TIERS.indexOf(pick.tier) : EFFORTS.indexOf(name as Effort) - EFFORTS.indexOf(pick.effort))
}

/**
 * Which way an m:wrong note says the pick was off: +1 too weak, -1 stronger than needed, 0 not said.
 * `pick`: what ran, for notes that name a model or level instead of a direction.
 */
export function wrongDirection(note: string, pick?: { tier: Tier; effort: Effort } | null): 1 | -1 | 0 {
  if (BOTH.every((re) => re.test(note))) return 0
  if (TOO_WEAK.test(note)) return 1
  if (TOO_STRONG.test(note)) return -1
  if (DENIED.test(note)) return 0
  const said = [NEEDS_MORE.test(note) ? 1 : 0, NEEDS_LESS.test(note) ? -1 : 0, namedDirection(note, pick)].filter((d) => d !== 0)
  return said.length && said.every((d) => d === said[0]) ? (said[0] as 1 | -1) : 0
}

/** The verdict on a task that an m:wrong note gives by saying which way; null when it does not say. */
export const wrongReason = (note: string, pick?: { tier: Tier; effort: Effort } | null): 'too-weak' | 'too-costly' | null => {
  const d = wrongDirection(note, pick)
  return d > 0 ? 'too-weak' : d < 0 ? 'too-costly' : null
}

/** What to type so that a correction is learned from. */
export const SAY_WHICH_WAY = 'To have it learn, say which way: m:wrong too weak, or m:wrong too strong.'

/** Which way a reason says the pick was off: +1 too weak, -1 stronger than needed, 0 neither. */
export const reasonDirection = (r: FeedbackReason | null | undefined): number => (r === 'too-weak' ? 1 : r === 'too-costly' ? -1 : 0)

/** An approval counts when nothing was objected to and the checks did not end failing (the build came after it). */
const approvedOk = (sig: OutcomeSignals) => sig.approved === true && objections(sig) === 0 && sig.checksPassedAtEnd !== false

/** Objections: the person's, plus a review that found blocking issues. */
const objections = (sig: OutcomeSignals) => sig.negative + (sig.review === 'issues' ? 1 : 0)

/** What a task's outcome signals add up to. The bad rules come first: quality first. */
export function judgeOutcome(sig: OutcomeSignals): Outcome {
  // The person's own verdict outweighs every guess.
  // "Cost more than needed" is no quality problem: the work was fine, only a cheaper pick would have done.
  if (sig.feedback === 'down') return sig.feedbackWhy === 'too-costly' ? 'good' : 'bad'
  if (sig.feedback === 'up') return 'good'
  const negative = objections(sig)
  if (sig.reverted || negative >= 2 || sig.askedForHelp) return 'bad'
  if (negative === 1 && !sig.positive && sig.checksPassedAtEnd !== true) return 'bad'
  if (sig.positive > 0 || approvedOk(sig) || (sig.committed && sig.checksPassedAtEnd !== false) || sig.checksPassedAtEnd === true) return 'good'
  return 'unknown'
}

/**
 * How much a result counts when learning a cheaper start: a good result backed only by a commit
 * (no check run, no word from the person) counts half; tests, praise, approval and bad results fully.
 */
export function outcomeWeight(sig: OutcomeSignals): number {
  if (judgeOutcome(sig) !== 'good') return 1
  const backed = !!sig.feedback || sig.positive > 0 || approvedOk(sig) || sig.checksPassedAtEnd === true || sig.review === 'clean'
  return backed ? 1 : 0.5
}

/** For /mancer learned: what changed and why, readable. */
export function describeLearned(l: Learned, repo?: string): string[] {
  const out: string[] = []
  for (const [key, s] of Object.entries(l.starts)) {
    const [r, c] = key.split('|')
    if (repo && r !== repo) continue
    const total = Object.values(s.byShift).reduce((n, e) => n + e.n, 0)
    if (s.shift !== 0) out.push(`${kindName(c ?? '')} in ${r}: starts ${Math.abs(s.shift)} ${Math.abs(s.shift) === 1 ? 'level' : 'levels'} ${s.shift > 0 ? 'higher' : 'lower'} (${s.why})`)
    else if (total >= 3) out.push(`${kindName(c ?? '')} in ${r}: usual start, ${Math.round(total)} tasks seen`)
  }
  if (l.vocabUpdates) out.push(`vocabulary: learned from ${l.vocabUpdates} ${l.vocabUpdates === 1 ? 'correction' : 'corrections'}`)
  return out.length ? out : ['nothing learned yet']
}

// ---------------------------------------------------------------------------------------------
// Learning from the person's other machines (ModelMancer Pro sync)
//
// Each machine keeps learning only from its own tasks. Snapshots from the person's other machines
// are merged into a view used for decisions, never written back, so nothing is counted twice
// however often machines sync. The view respects the same safety floors as local learning.

const MAX_PEERS = 10
const MAX_STARTS = 2000
const MAX_VOCAB = 20_000
const finite = (x: unknown, lo: number, hi: number) => typeof x === 'number' && Number.isFinite(x) && x >= lo && x <= hi
const record = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x)

/**
 * Whether a value is a well-formed Learned snapshot of bounded size. Never throws: use it on
 * snapshots from other machines before merging them. This machine's own stored learning is
 * repaired entry by entry when it loads (hooks/stored.ts storedLearned) instead, so a large or
 * older record is never discarded whole.
 */
export function validLearned(x: unknown): x is Learned {
  const l = x as Learned
  if (!record(l) || l.version !== 1 || !record(l.starts) || !record(l.vocab) || !finite(l.vocabUpdates, 0, 1e9)) return false
  const starts = Object.entries(l.starts)
  const vocab = Object.entries(l.vocab)
  if (starts.length > MAX_STARTS || vocab.length > MAX_VOCAB) return false
  for (const [k, s] of starts) {
    if (k.length > 200 || !record(s) || !finite(s.shift, -1, 2) || !record(s.byShift) || !finite(s.changedAt, 0, 1e15) || typeof s.why !== 'string' || s.why.length > 500) return false
    for (const e of Object.values(s.byShift)) if (!record(e) || !finite(e.n, 0, 1e6) || !finite(e.good, 0, 1e6) || !finite(e.bad, 0, 1e6) || !finite(e.usd, 0, 1e9) || (e.runs !== undefined && !finite(e.runs, 0, 1e6)) || !validCosts(e.costs)) return false
  }
  for (const [k, w] of vocab) if (k.length > 64 || !finite(w, -3, 3)) return false
  return true
}

/**
 * The view used for decisions: this machine's learning plus the person's other machines'. Evidence
 * adds up; the start comes from the machine with the most evidence for that kind of work, and
 * never goes below the safety floor; vocabulary weights are averaged by how much each machine
 * learned.
 */
export function mergePeers(own: Learned, peers: readonly Learned[]): Learned {
  // A machine on an older version cannot bring back cheaper starts that never ran cheaper.
  const list = peers.filter(validLearned).slice(0, MAX_PEERS).map(withoutUntested)
  if (!list.length) return own
  const all = [own, ...list]
  const starts: Record<string, StartStats> = {}
  const keys = new Set(all.flatMap((l) => Object.keys(l.starts)))
  for (const key of keys) {
    const have = all.map((l) => l.starts[key]).filter((s): s is StartStats => !!s)
    const byShift: Record<string, Evidence> = {}
    for (const s of have)
      for (const [k, e] of Object.entries(s.byShift)) {
        const cur = byShift[k] ?? emptyEvidence()
        byShift[k] = { n: cur.n + e.n, good: cur.good + e.good, bad: cur.bad + e.bad, usd: cur.usd + e.usd, runs: (cur.runs ?? 0) + (e.runs ?? 0), ...(cur.costs || e.costs ? { costs: addedCosts(cur.costs, e.costs) } : {}) }
      }
    const total = (s: StartStats) => Object.values(s.byShift).reduce((n, e) => n + e.n, 0)
    const lead = have.reduce((a, b) => (total(b) > total(a) ? b : a))
    const category = key.split('|')[1] as Category
    const floor = NO_DOWNSHIFT.includes(category) ? 0 : -1
    starts[key] = { ...lead, shift: Math.max(floor, Math.min(2, Math.round(lead.shift))), byShift }
  }
  const vocab: Record<string, number> = {}
  const weight = all.reduce((n, l) => n + Math.max(1, l.vocabUpdates), 0)
  for (const l of all) {
    const w = Math.max(1, l.vocabUpdates) / weight
    for (const [k, v] of Object.entries(l.vocab)) vocab[k] = Math.max(-3, Math.min(3, (vocab[k] ?? 0) + v * w))
  }
  return { version: 1, tested: 1, starts, vocab, vocabUpdates: all.reduce((n, l) => n + l.vocabUpdates, 0) }
}
