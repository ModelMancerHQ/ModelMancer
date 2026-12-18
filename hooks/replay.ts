// /mancer replay: past conversations on this computer, read locally and only when asked.

import { codebaseKey } from '../core/codebase'
import { COMMUNITY_URL } from '../core/community'
import { buildHistory, historyPreviewText, historyShareBlock } from '../core/history'
import { DATA_AS_OF } from '../core/models'
import { RELEASE as VERSION } from '../core/release'
import { notOneOf } from '../core/words'
import { type LogFile, parseLog, projectFolderName, readPlan, replayArgs, type ReplayTask, replayTasks, summarizeReplay } from '../core/replay'
import { replayText } from '../core/report'
import type { Env } from '../core/session'
import { change, type Ctx, env, log, now } from './context'

// /mancer replay: the person's past conversations on this machine, read only when they ask.

/** $.fs reads at most 4 MiB at a time: a larger range is read in pieces. */
export const READ_CHUNK = 4 * 1024 * 1024



/** The engine's settings for a replayed conversation: the person's own, and team rules only in this repository. */
export function replayEnv(c: Ctx, repo: string): Env {
  const e = env(c)
  const here = repo === c.repo
  return { ...e, repo, limits: { ...e.limits, interactive: true, quotaUsed: null, limitReached: false }, team: here ? e.team : {}, teamPaths: here ? e.teamPaths : [], policy: here ? e.policy : null, files: here ? e.files : undefined, history: [], recent: [], stretch: 'off', rand: undefined }
}

/** What a replay run read and replayed. `tasks` carry whether they ran in this repository (for sharing history). */
export interface ReplayRun {
  scope: 'this project' | 'all projects'
  all: boolean
  days: number
  tasks: { task: ReplayTask; here: boolean }[]
  read: number
  skipped: number
  unreadable: number
  leftOut: number
  /** A cap (200 conversations, 50 MB) left something out. */
  capped: boolean
  /** The oldest start the conversations were read from (ms). */
  since: number
}


/** The answer to a word replay does not take: guessing would read other conversations than meant. */
export const replayWords = (bad: string) => notOneOf(bad, 'something /mancer replay takes', ['all', 'share'], 'It takes all (every project) and a number of days, for example /mancer replay all 60 (at most 90).')


