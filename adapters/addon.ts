// The plug-in point for an add-on (such as ModelMancer Pro) that hands over team rules and learning to
// the adapters, the proxy and the command, as Pro does for Claude Code through `$.mancer`
// (setTeamRules, setPeers, setAdvice, setDefaults; hooks/register.ts).
//
// Contract. An add-on is a module named by MODELMANCER_ADDON (an absolute path or file: URL). Its
// default export is called once per process with this API:
//
//   export default async function (api: AddonApi) {
//     api.setTeamRules({ rules: { version: 1, rules: [{ path: 'payments/**', model: 'opus', effort: 'high' }], effortFloor: { security: 'high' } } })
//     api.setPeers({ learned: [otherMachine] })   // core/learn.ts Learned, at most 10; merged for Claude picks
//     api.setAdvice({ advice })                     // core/advice.ts Advice; null clears it
//     api.setDefaults({ defaults })                 // core/community.ts CommunityDefaults
//     api.setVerdict({ verdict })                   // async ({ model, vs }) => text or null; null clears it
//     api.setTeamAsks({ sharing: true })            // the person's team asks members to share (see below)
//     api.shareAnswer()                             // 'yes' | 'no' | 'unasked': the command line's own answer
//   }
//
// `setTeamAsks({ sharing })` (optional for an add-on to call; check it exists): an admin asked the team's
// members to share anonymous weekly counts. Kept in memory for this process only. When true and the person
// has not answered, the tools' sharing question may be asked from the first session and starts with the
// team's wording (core/community.ts SHARE_TEAM_LEAD); each person still answers for themselves, and a no
// stays a no. Anything but `{ sharing: boolean }` is refused. `shareAnswer()` reads the command line's own
// answer (~/.modelmancer/community.json), so an add-on never asks twice.
//
// Each is checked as Claude Code checks it (validLearned, validAdvice, validDefaults): malformed input is
// refused, and ModelMancer's safety floors still hold. All are kept in memory, for this process, and
// never written to disk. Peers' learning is merged with this machine's for decisions only (mergePeers)
// and never stored or counted twice; it and the learner's advice apply to Claude picks, as the start
// shifts learned here do; the advice's commit-review entries apply to every tool that can hold a
// commit; community defaults apply to every provider.
//
// `verdict` (modelmancer verdict only) is the add-on's own verdict on a model, from evidence it holds
// that ModelMancer does not (such as benchmarks and pooled results): asked once per model, shown after
// ModelMancer's own verdict, as text. It gets ASK_VERDICT_MS to answer; an answer that is not text, or
// is late, is left out, and the text is cut to MAX_VERDICT_TEXT characters with control characters
// removed. It never changes a pick.
//
// `rules` is core/policy.ts's TeamPolicy, checked with validTeamPolicy: anything malformed, including an
// unknown key, is refused whole ({ accepted: false }). `null` clears it. The policy is kept in memory
// only, for this process, and never written to disk. Floors per path (at least this model role and
// effort, for the files the task changed) and per kind of work (an effort floor); and, where an admin
// turned it on, the team's model per kind of work (`modelFor`, applied by adapters/engine.ts teamPick
// with the Claude Code plugin's rules). It carries no text into any prompt. Review entries hold a
// commit for review where a tool can hold one (OpenCode, Gemini CLI); risk marks a changed file risky.
//
// Where it applies:
//   OpenCode plugin  once at start; also reachable in the same process as
//                    globalThis[Symbol.for('modelmancer.adapter')].setTeamRules(…)
//   Gemini CLI hook  once per hook run (each hook is its own process)
//   proxy            once at start (`createProxy(...).setTeamRules` for code that embeds it)
//   modelmancer route once per run, given to the planner as Claude Code gives them (cli/route.ts RouteMore.policy);
//                    modelmancer verdict loads it too (with tool 'route'), for the verdict alone
//
// ModelMancer itself checks no licence and ships no add-on.

import { type TeamPolicy, validTeamPolicy } from '../core/policy'
import { cancel, later } from './timers'
import { type Learned, validLearned } from '../core/learn'
import { type Advice, validAdvice } from '../core/advice'
import { CATEGORIES } from '../core/models'
import { type CommunityDefaults, validDefaults, withKinds } from '../core/community'

export interface AddonApi {
  /** Hands over team rules (TeamPolicy) or null to clear them. */
  setTeamRules(input: { rules: unknown }): { accepted: boolean }
  /** Learning from the person's other machines (Learned snapshots, at most 10); how many were accepted. */
  setPeers(input: { learned: unknown[] }): { accepted: number }
  /** A learner's advice (Advice) or null to clear it. */
  setAdvice(input: { advice: unknown }): { accepted: boolean }
  /** Fresher community defaults than this release shipped. */
  setDefaults(input: { defaults: unknown }): { accepted: boolean }
  /** The add-on's own verdict on a model (modelmancer verdict), or null to clear it. */
  setVerdict(input: { verdict: unknown }): { accepted: boolean }
  /** The person's team asks its members to share (in memory only); the sharing question may then come early, with the team's wording. */
  setTeamAsks(input: { sharing: boolean }): { accepted: boolean }
  /** The command line's own sharing answer. */
  shareAnswer(): 'yes' | 'no' | 'unasked'
  /** Which tool loaded the add-on. */
  readonly tool: 'opencode' | 'gemini-cli' | 'proxy' | 'route'
}

/** What an add-on handed over besides team rules, as the engine takes it (adapters/engine.ts Settings). */
export interface AddonLearning {
  peers: Learned[]
  advice: Advice | null
  defaults: CommunityDefaults | null
}

/** The add-on's verdict on a model: what it says, as text, or null for nothing to add. */
export type VerdictSource = (q: { model: string; vs: string | null }) => unknown

/** How long the add-on's verdict may take, and how much of its text is shown. */
export const ASK_VERDICT_MS = 8000
export const MAX_VERDICT_TEXT = 6000

/** A holder for what the add-on hands over: the add-on writes it, the adapter reads it. In memory only. */
export interface PolicyHolder {
  get(): TeamPolicy | null
  learning(): AddonLearning
  verdict(): VerdictSource | null
  /** Whether an add-on said the person's team asks its members to share (setTeamAsks). */
  teamAsks(): boolean
  api(tool: AddonApi['tool']): AddonApi
}

const copy = <T>(x: unknown): T => JSON.parse(JSON.stringify(x)) as T

/**
 * `shareAnswer`: reads the command line's sharing answer (adapters/share.ts shareAnswer on the store's
 * files); without it the answer reads as 'unasked'.
 */
export function policyHolder(opts: { shareAnswer?: () => 'yes' | 'no' | 'unasked' } = {}): PolicyHolder {
  let policy: TeamPolicy | null = null
  let peers: Learned[] = []
  let advice: Advice | null = null
  let defaults: CommunityDefaults | null = null
  let verdict: VerdictSource | null = null
  let teamAsks = false
  return {
    get: () => policy,
    learning: () => ({ peers, advice, defaults }),
    verdict: () => verdict,
    teamAsks: () => teamAsks,
    api: (tool) => ({
      tool,
      setTeamAsks(input) {
        const x = input as unknown
        if (typeof x !== 'object' || x === null || Array.isArray(x)) return { accepted: false }
        const keys = Object.keys(x)
        if (keys.length !== 1 || keys[0] !== 'sharing' || typeof (x as { sharing: unknown }).sharing !== 'boolean') return { accepted: false }
        teamAsks = (x as { sharing: boolean }).sharing
        return { accepted: true }
      },
      shareAnswer() {
        try {
          const a = opts.shareAnswer?.()
          return a === 'yes' || a === 'no' ? a : 'unasked'
        } catch {
          return 'unasked'
        }
      },
      setVerdict(input) {
        const v = input?.verdict
        if (v !== null && typeof v !== 'function') return { accepted: false }
        verdict = v as VerdictSource | null
        return { accepted: true }
      },
      setPeers(input) {
        if (!Array.isArray(input?.learned)) return { accepted: 0 }
        peers = input.learned.filter(validLearned).slice(0, 10).map((l) => copy<Learned>(l))
        return { accepted: peers.length }
      },
      setAdvice(input) {
        if (input?.advice === null) {
          advice = null
          return { accepted: true }
        }
        if (!validAdvice(input?.advice)) return { accepted: false }
        advice = copy<Advice>(input.advice)
        return { accepted: true }
      },
      setDefaults(input) {
        const d = withKinds(input?.defaults, CATEGORIES)
        if (!validDefaults(d)) return { accepted: false }
        defaults = copy<CommunityDefaults>(d)
        return { accepted: true }
      },
      setTeamRules(input) {
        if (input?.rules === null) {
          policy = null
          return { accepted: true }
        }
        if (!validTeamPolicy(input?.rules)) return { accepted: false }
        policy = JSON.parse(JSON.stringify(input.rules)) as TeamPolicy
        return { accepted: true }
      },
    }),
  }
}

/**
 * The add-on's verdict on one model, as text to show: within ASK_VERDICT_MS, text only, control
 * characters (but line breaks) removed, at most MAX_VERDICT_TEXT characters. Never throws.
 */
export async function askVerdict(source: VerdictSource | null, q: { model: string; vs: string | null }, timeoutMs = ASK_VERDICT_MS): Promise<string | null> {
  if (!source) return null
  let timer: unknown
  try {
    const late = new Promise<null>((resolve) => {
      timer = later(() => resolve(null), timeoutMs)
    })
    const answer = await Promise.race([Promise.resolve().then(() => source({ ...q })), late])
    if (typeof answer !== 'string') return null
    const text = answer.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u2028\u2029]/g, '').trim()
    if (!text) return null
    return text.length > MAX_VERDICT_TEXT ? `${text.slice(0, MAX_VERDICT_TEXT - 1)}…` : text
  } catch {
    return null
  } finally {
    cancel(timer)
  }
}

/**
 * Loads the add-on named by MODELMANCER_ADDON and lets it hand over its rules. Never throws: a missing
 * or failing add-on leaves the adapter without team rules. `importer` is the runtime's dynamic import.
 */
export async function loadAddon(env: Record<string, string | undefined>, holder: PolicyHolder, tool: AddonApi['tool'], importer: (spec: string) => Promise<any>): Promise<boolean> {
  const spec = env.MODELMANCER_ADDON
  if (!spec) return false
  try {
    const mod = await importer(spec.startsWith('/') ? `file://${spec}` : spec)
    const fn = mod?.default ?? mod?.addon
    if (typeof fn !== 'function') return false
    await fn(holder.api(tool))
    return true
  } catch {
    return false
  }
}
