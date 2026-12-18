// What other plugins can ask ModelMancer ($.mancer, types/index.d.ts).

import { type Advice, adviceReview, type Lesson, validAdvice } from '../core/advice'
import { ownWords, readTask } from '../core/classify'
import { codebaseKey } from '../core/codebase'
import { validDefaults, withKinds } from '../core/community'
import { type Learned, validLearned } from '../core/learn'
import { CATEGORIES, MODEL_GENERATION } from '../core/models'
import { helperNotice } from '../core/handback'
import { policyFloors, type TeamPolicy, validTeamPolicy } from '../core/policy'
import { RELEASE as VERSION } from '../core/release'
import { diffId, needsReview, type ReviewDecision, reviewRequest } from '../core/review'
import { sizeOf } from '../core/scope'
import { appHandoff, applied, fitCheck, forecast, levelOf, onHelperReport, onPrompt, onReviewHeld, type Receipt } from '../core/session'
import { type AddonGift, available, change, type Ctx, env, isObject, live, log, type NoteKind, now, sharing } from './context'
import { weeklyForecast } from './learning'
import { shareMoment } from './rows'

/** Notes what an add-on handed over (on) or took back (off), in the order first given. */
function gave(c: Ctx, what: AddonGift, on: boolean) {
  const has = c.addonGave.includes(what)
  if (on && !has) c.addonGave = [...c.addonGave, what]
  if (!on && has) c.addonGave = c.addonGave.filter((x) => x !== what)
}

/**
 * Whether a commit of these staged files wants one review first, by the commitReview setting, the
 * repository's and the team's rules: once per diff (the diff is marked as seen), else null.
 */
/** Whether a commit can get a review note at all: commitReview not off, or a team rule asking for reviews. */
export function reviewWanted(c: Ctx): boolean {
  return (c.team.commitReview ?? c.opt.commitReview) !== 'off' || !!c.teamPolicy?.rules.some((r) => r.review)
}

export function commitReview(c: Ctx, files: string[]): { d: ReviewDecision; reviewer: string } | null {
  const mode = c.team.commitReview ?? c.opt.commitReview
  if (!files.length || !reviewWanted(c)) return null
  const t = c.s.task
  const pf = policyFloors(c.teamPolicy, files)
  const d = needsReview(files, mode, c.teamPaths, { cheaper: !!t && levelOf(t) < 0, advised: adviceReview(c.advice, c.repo, files), team: pf.review ? pf.matched[0] : null })
  if (!d.review) return null
  const id = diffId(`${c.s.task?.id ?? 0}|${[...d.files].sort().join('\n')}`)
  if (c.persisted.reviewed.includes(id)) return null
  change(c, (p) => ({ ...p, reviewed: [...p.reviewed, id].slice(-200) }))
  const reviewer = c.fable === 'included' && d.risk === 'critical' && available(c).includes('fable') ? 'Fable high' : 'Opus xhigh'
  return { d, reviewer }
}

type MancerNote = { kind: NoteKind; text: string }

// The current session's context, read by the $.mancer interface that other plugins (ModelMancer
// Pro) use. Module-level, as the interface is built before any hook runs.

/** $.mancer: a read-only view for other plugins. Numbers and labels only, never prompt text. */
/** A value as plain JSON data: a deep copy, undefined fields left out, NaN and Infinity as null. */
function plain<T>(x: T): T {
  return JSON.parse(JSON.stringify(x)) as T
}

export function mancerNoun() {
  return {
    async receipts(input: { since?: number } = {}) {
      const since = input.since ?? 0
      // Copies: another plugin must never be able to change ModelMancer's stored data.
      // Without commit hashes: they stay in ModelMancer's own store (core/settle.ts).
      return (JSON.parse(JSON.stringify((live.c?.persisted.receipts ?? []).filter((r) => r.endedAt >= since))) as Receipt[]).map(({ commits: _c, ...r }) => r)
    },
    async status(_input: Record<string, never> = {}) {
      const c = live.c
      if (!c) return null
      const a = applied(c.s, env(c))
      // A copy as plain JSON: nothing of ModelMancer's own state, no undefined or NaN.
      return plain({ version: VERSION, mode: c.s.mode, repo: c.repo, provider: c.provider, fable: c.fable, line: a?.line ?? null, category: c.s.task?.category ?? null, contextTokens: c.s.contextTokens, generation: MODEL_GENERATION, forgotAt: c.persisted.forgotAt, codebase: c.codebase ? codebaseKey(c.codebase) : null, plan: c.persisted.plan ?? null })
    },
    async limits(_input: Record<string, never> = {}) {
      const c = live.c
      if (!c) return null
      const last = c.s.quotaSamples[c.s.quotaSamples.length - 1] ?? null
      return plain({ last, weekly: weeklyForecast(c), fiveHour: forecast(c.s, now(), 'five-hour', c.persisted.ledger), fit: fitCheck(c.s, c.persisted.fit, env(c)) })
    },
    /** This machine's own learning (numbers and hashed word features), for the person's sync. */
    async learned(_input: Record<string, never> = {}) {
      return live.c ? (JSON.parse(JSON.stringify(live.c.persisted.learned)) as Learned) : null
    },
    /**
     * Learning from the person's other machines. Kept in memory, merged for decisions only, never
     * stored or counted twice; malformed snapshots are dropped, and safety floors still hold.
     */
    async setPeers(input: { learned: unknown[] }) {
      const c = live.c
      if (!c || !Array.isArray(input?.learned)) return { accepted: 0 }
      c.peers = input.learned.filter(validLearned).slice(0, 10) as Learned[]
      gave(c, 'peers', c.peers.length > 0)
      return { accepted: c.peers.length }
    },
    /** What finished tasks taught, oldest first: numbers, labels, folder names and hashed words, never prompt text. */
    async lessons(input: { since?: number } = {}) {
      const since = input?.since ?? 0
      return JSON.parse(JSON.stringify((live.c?.persisted.lessons ?? []).filter((l) => l.endedAt > since))) as Lesson[]
    },
    /**
     * Advice from a learner (ModelMancer Pro): validated whole, kept in memory, and applied only
     * within ModelMancer's own safety rules (core/advice.ts). null clears it.
     */
    async setAdvice(input: { advice: unknown }) {
      const c = live.c
      if (!c) return { accepted: false }
      if (input?.advice === null) {
        c.advice = null
        gave(c, 'advice', false)
        return { accepted: true }
      }
      if (!validAdvice(input?.advice)) return { accepted: false }
      c.advice = JSON.parse(JSON.stringify(input.advice)) as Advice
      gave(c, 'advice', true)
      return { accepted: true }
    },
    /**
     * Team policy from a dashboard (ModelMancer Team, through Pro): floors per path (model, effort,
     * review, risk) and per kind of work, on top of the repository's and the person's settings.
     * They only add care. Refused whole when malformed; kept in memory, never stored; null clears it.
     */
    async setTeamRules(input: { rules: unknown }) {
      const c = live.c
      if (!c) return { accepted: false }
      if (input?.rules === null) {
        c.teamPolicy = null
        gave(c, 'rules', false)
        return { accepted: true }
      }
      if (!validTeamPolicy(input?.rules)) return { accepted: false }
      c.teamPolicy = JSON.parse(JSON.stringify(input.rules)) as TeamPolicy
      gave(c, 'rules', true)
      const kinds = Object.keys(c.teamPolicy.modelFor ?? {}).length
      log(c, 'team', `team policy: ${c.teamPolicy.rules.length} path rule${c.teamPolicy.rules.length === 1 ? '' : 's'}${kinds ? `, the team's model for ${kinds} kind${kinds === 1 ? '' : 's'} of work` : ''}`)
      return { accepted: true }
    },
    /** Fresher community defaults than this release shipped (validated; the floors still hold). */
    async setDefaults(input: { defaults: unknown }) {
      const c = live.c
      const d = withKinds(input?.defaults, CATEGORIES)
      if (!c || !validDefaults(d)) return { accepted: false }
      c.defaults = d
      gave(c, 'defaults', true)
      return { accepted: true }
    },
    /** What a team asks of its members (ModelMancer Pro): only ever an ask; each person answers for themselves. */
    async setTeamAsks(input: unknown) {
      const c = live.c
      if (!c) return { accepted: false }
      const a = input as any
      if (a === null) {
        c.teamAsks = null
        gave(c, 'asks', false)
        return { accepted: true }
      }
      if (!isObject(a) || Object.keys(a).some((k) => k !== 'sharing') || typeof a.sharing !== 'boolean') return { accepted: false }
      c.teamAsks = { sharing: a.sharing }
      gave(c, 'asks', a.sharing)
      // A team's ask is a good moment: asked when the person is next idle (a no stays a no).
      if (a.sharing) shareMoment(c)
      return { accepted: true }
    },
    /** The person's answer to the sharing question, as the setting and the answer decide it. */
    async shareAnswer() {
      const c = live.c
      if (!c) return 'unasked' as const
      if (c.opt.community === 'off') return 'no' as const
      if (sharing(c)) return 'yes' as const
      return c.persisted.community.consent === 'no' ? ('no' as const) : ('unasked' as const)
    },
    /**
     * The notes ModelMancer has for Claude about a prompt about to be sent (risk checklists, a split
     * or hand-off to a helper) or, with notice, about a helper's finished report (parts it left out).
     * Worked out on a copy: nothing changes. In on mode only. For an add-on (ModelMancer Pro) that
     * gives them to Claude; ModelMancer itself sends none.
     */
    async preview(input: { text: string; notice?: boolean }): Promise<{ notes: MancerNote[] }> {
      const c = live.c
      if (!c || c.s.mode !== 'on' || typeof input?.text !== 'string') return { notes: [] }
      if (input.notice) {
        const n = helperNotice(input.text)
        if (!n || (n.report === null && !n.failed)) return { notes: [] }
        const done = onHelperReport(c.s, n, n.failed, n.report ?? '', now())
        return { notes: done.note ? [{ kind: 'delegation', text: done.note }] : [] }
      }
      const r = onPrompt(c.s, input.text, env(c))
      const notes: MancerNote[] = r.context.map((text) => ({ kind: 'reminder', text }))
      const handoff = r.kind === 'new-task' ? appHandoff(r.state.task) : null
      if (handoff) notes.push({ kind: 'delegation', text: handoff })
      else if (r.split) notes.push({ kind: 'delegation', text: r.split.note })
      return { notes }
    },
    /** The notes kept about one tool call of the main conversation, by its tool_use_id: handed over once. */
    async notes(input: { call: string }): Promise<{ notes: MancerNote[] }> {
      const c = live.c
      const call = input?.call
      if (!c || typeof call !== 'string' || !call) return { notes: [] }
      const mine = c.notes.filter((n) => n.call === call)
      if (!mine.length) return { notes: [] }
      c.notes = c.notes.filter((n) => n.call !== call)
      return { notes: mine.map(({ kind, text }) => ({ kind, text })) }
    },
    /**
     * Whether a commit of these staged files wants one review first (once per diff), and Claude's
     * brief for it: for an add-on (ModelMancer Pro) that holds the commit until then. null: no review.
     */
    async review(input: { files: string[] }): Promise<{ request: string; labels: string[]; reviewer: string } | null> {
      const c = live.c
      if (!c || c.s.mode !== 'on' || !Array.isArray(input?.files)) return null
      const files = input.files.filter((f): f is string => typeof f === 'string' && f.length > 0).slice(0, 5000)
      const r = commitReview(c, files)
      if (!r) return null
      c.s = onReviewHeld(c.s, r.d.reasons)
      log(c, 'review', `an add-on held the commit for a review: ${r.d.labels.join(', ')}`)
      return { request: reviewRequest(r.d, r.reviewer), labels: [...r.d.labels], reviewer: r.reviewer }
    },
    /** Kind of work and size for a piece of text (for example a commit message): labels only. */
    async classify(input: { text: string }) {
      const text = String(input?.text ?? '').slice(0, 2000)
      const read = readTask(text)
      return { category: read.category, size: sizeOf(ownWords(text), read.category).size }
    },
  }
}
