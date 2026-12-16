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
import { save } from './stored'

// /mancer replay: the person's past conversations on this machine, read only when they ask.

/** $.fs reads at most 4 MiB at a time: a larger range is read in pieces. */
const READ_CHUNK = 4 * 1024 * 1024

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

/** The engine's settings for a replayed conversation: the person's own, and team rules only in this repository. */
function replayEnv(c: Ctx, repo: string): Env {
  const e = env(c)
  const here = repo === c.repo
  return { ...e, repo, limits: { ...e.limits, interactive: true, quotaUsed: null, limitReached: false }, team: here ? e.team : {}, teamPaths: here ? e.teamPaths : [], policy: here ? e.policy : null, files: here ? e.files : undefined, history: [], recent: [], stretch: 'off', rand: undefined }
}

/** What a replay run read and replayed. `tasks` carry whether they ran in this repository (for sharing history). */
interface ReplayRun {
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

/** The answer to a word replay does not take: guessing would read other conversations than meant. */
const replayWords = (bad: string) => notOneOf(bad, 'something /mancer replay takes', ['all', 'share'], 'It takes all (every project) and a number of days, for example /mancer replay all 60 (at most 90).')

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
      const res = await $.http.fetch(COMMUNITY_URL, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).catch(() => null)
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
