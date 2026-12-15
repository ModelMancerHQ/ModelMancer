// Observe mode: what ModelMancer would have picked, counted, and the note that says so.

import { SHORT_TURN_REQUESTS } from '../core/estimate'
import type { Effort } from '../core/models'
import { providerModel } from '../core/providers'
import { emptyWatched, observeNudge, type ObserveNudgeMemory, observeNudgeMemory, type Watched, watchTask } from '../core/session'
import { answeredModel } from './engine-pick'
import { type Conversation, count, type Finished, inTool, type Settings } from './engine-state'

// The observe-mode nudge (core/session.ts watchTask, observeNudge), as in Claude Code: after enough
// watched tasks, one note says what the pick would have done and how to switch it on; at most once a
// day and three times in all, and never when the person chose observe themselves.

/** A tool's watched tasks and its nudge's memory (observe.json, one entry per tool). */
export interface WatchMemory {
  watched: Watched
  nudge: ObserveNudgeMemory
}

/** A stored WatchMemory, checked: anything else reads as nothing watched. */
export function validWatch(x: unknown): WatchMemory {
  const o = typeof x === 'object' && x !== null && !Array.isArray(x) ? (x as Record<string, any>) : {}
  const w = typeof o.watched === 'object' && o.watched !== null ? o.watched : {}
  const n = typeof o.nudge === 'object' && o.nudge !== null ? o.nudge : {}
  const watched = { tasks: count(w.tasks, 1e6), lighter: count(w.lighter, 1e6), more: count(w.more, 1e6) }
  return {
    watched: watched.lighter + watched.more <= watched.tasks ? watched : emptyWatched(),
    nudge: { shown: count(n.shown, 100), lastAt: count(n.lastAt, 1e15), optedOut: n.optedOut === true },
  }
}

export const emptyWatch = (): WatchMemory => ({ watched: emptyWatched(), nudge: observeNudgeMemory() })

/**
 * The model the tool asked for, kept at its task's first request: a model in the provider's table
 * (the table's id), with the effort it asked for. Anything else (an alias, a model outside the table)
 * is not kept, and the task is not compared.
 */
export function noteAsked(c: Conversation, model: string | null, effort: Effort | null): Conversation {
  if (!c.task || c.task.asked !== undefined || !model) return c
  const id = answeredModel(c.provider, model)
  if (!id) return c
  return { ...c, task: { ...c.task, asked: { model: id, effort: effort && providerModel(c.provider, id)?.efforts.includes(effort) ? effort : null } } }
}

/**
 * A finished task watched in observe mode, as Claude Code counts it: its pick against the model the
 * tool asked for, by role (the Claude tier with the same role) then effort; short turns and tasks with
 * nothing to compare are not counted.
 */
export function watchFinished(w: Watched, f: Finished, st: Settings): Watched {
  const t = f.task
  const a = t.asked
  if (st.mode !== 'observe' || !a || !t.usage.requests || t.pick.provider !== st.provider) return w
  const pm = providerModel(t.pick.provider, t.pick.model)
  const am = providerModel(st.provider, a.model)
  if (!pm || !am) return w
  const short = t.usage.requests < SHORT_TURN_REQUESTS
  return watchTask(w, { chosen: `${pm.role} ${t.pick.effort}`, baseline: `${am.role} ${a.effort ?? am.defaultEffort ?? 'medium'}`, ...(short ? { short: true } : {}) })
}

/** The environment with a saved mode as MODELMANCER_MODE where that variable is not set (adapters/store.ts withSavedMode). */
export function envWithMode<E extends Record<string, string | undefined>>(env: E, saved: 'on' | 'observe' | 'off' | null): E {
  return env.MODELMANCER_MODE || !saved ? env : { ...env, MODELMANCER_MODE: saved }
}

/**
 * At a new task: the plugin's nudge in this tool's terms, and the memory to keep (null: unchanged).
 * Only when observing because nothing was set: a person who set observe themselves is never asked.
 */
export function observeNote(m: WatchMemory, st: Settings, chosen: boolean, now: number): { note: string | null; next: WatchMemory | null } {
  if (st.mode !== 'observe' || chosen) return { note: null, next: null }
  const note = observeNudge(m.watched, m.nudge, now)
  if (!note) return { note: null, next: null }
  return { note: inTool(note, st.tool), next: { ...m, nudge: { ...m.nudge, shown: m.nudge.shown + 1, lastAt: now } } }
}
