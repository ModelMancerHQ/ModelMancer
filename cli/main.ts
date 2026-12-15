// The command's I/O on Node: arguments, standard input, the repository (git), and the answer.
// All decisions are in cli/route.ts and the shared engine (core/).

import { execFileSync, spawn } from 'node:child_process'
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { providerFrom } from '../core/models'
import { type ProviderOutcomes, validOutcomes } from '../core/providers'
import { forgetLearning, readLearned, readMode, readPlan, readReceipts, readRouteReceipts, readSeenModels, realFinished, shareIO, takeNotes, writeMode, writePlan, writeRouteReceipt, writeSeenModels } from '../adapters/store'
import { fitNote, limitText, noticeModels, planEstimate, planSetText, planTextOther, receiptsText, REPORT_TOOLS, stretchByEstimate, verdictIds, verdictReport, weekText } from '../adapters/engine'
import { accuracyText, exportLearned, learnedText, weekStart } from '../core/report'
import { PLAN_NAMES } from '../core/plan'
import { COMMUNITY_DEFAULTS } from '../core/community-defaults'
import type { CommunityDefaults } from '../core/community'
import { readCheckMemory, startBackground, toolCheckOff, toolVersionText } from '../adapters/versioncheck'
import { markAsked, recordRoutePick, shareAnswer, shareCommand, shareQuestion } from '../adapters/share'
import { askOpinion, envAuth, type OpinionFetch } from '../adapters/opinion'
import { askVerdict, loadAddon, policyHolder } from '../adapters/addon'
import { emptyLearned, mergePeers } from '../core/learn'
import { applyRecord, CLI_VERSION, commandHelp, forRoute, importTerms, modeText, NO_ROUTE_WEEK, parseArgs, type RepoFacts, render, route, routeLabel, routeOpinionAsk, routePick, routeReceipt, type RouteReceipt, routeReceiptsText, routeWeekLine, USAGE, validRouteReceipt } from './route'
import { cap, OUTCOME_WORDS, plural } from '../core/words'
import { PROVIDER_TABLES } from '../core/providers'
import type { Effort } from '../core/models'

const MAX_FILES = 50_000
const MAX_TASK_BYTES = 64 * 1024

declare const process: { argv: string[]; pid: number; execPath: string; env: Record<string, string | undefined>; stdout: { write(s: string): void }; stderr: { write(s: string): void }; exitCode?: number }

/** git with an argument list (no shell), bounded in time and output; null when it fails. */
function git(cwd: string, args: string[], timeout: number): string | null {
  try {
    return execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', timeout, maxBuffer: 32 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] })
  } catch (err) {
    // git grep exits 1 when nothing matches: that is an answer, not a failure.
    const e = err as { status?: number; stdout?: string }
    return e.status === 1 && typeof e.stdout === 'string' ? e.stdout : null
  }
}

function repoFacts(cwd: string, read: boolean): { facts: RepoFacts; root: string | null } {
  const dir = resolve(cwd)
  if (!read) return { facts: { name: basename(dir), files: null, teamRules: null }, root: null }
  const root = git(dir, ['rev-parse', '--show-toplevel'], 3000)?.trim() || null
  if (!root) return { facts: { name: basename(dir), files: null, teamRules: null }, root: null }
  const files = git(root, ['ls-files'], 5000)?.split('\n', MAX_FILES).filter(Boolean) ?? null
  let teamRules: string | null = null
  try {
    teamRules = readFileSync(`${root}/.modelmancer.json`, 'utf8')
  } catch {
    // no team rules in this repository
  }
  return { facts: { name: basename(root), files, teamRules }, root }
}

/** Files that import the area the task names: the blast radius (as in the plugin, 1.5 s at most). */
function importers(root: string | null, task: string): number | null {
  const terms = importTerms(task)
  if (!root || !terms.length) return null
  const out = git(root, ['grep', '-l', '-i', '-E', '--max-count=1', `(import|require|from|include|using|use)[^\\n]*(${terms.join('|')})`], 1500)
  return out === null ? null : out.split('\n').filter(Boolean).length
}

/** Where recorded outcomes live: $MODELMANCER_HOME, or ~/.modelmancer. */
const home = () => process.env.MODELMANCER_HOME || join(homedir(), '.modelmancer')

/** Recorded outcomes, or null when there are none or the file is not well-formed (then ignored). */
function readOutcomes(): ProviderOutcomes | null {
  try {
    const x = JSON.parse(readFileSync(join(home(), 'outcomes.json'), 'utf8'))
    return validOutcomes(x) ? x : null
  } catch {
    return null
  }
}

function writeOutcomes(o: ProviderOutcomes): void {
  const dir = home()
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const tmp = join(dir, `outcomes.json.${process.pid}.tmp`)
  writeFileSync(tmp, `${JSON.stringify(o)}\n`, { mode: 0o600 })
  renameSync(tmp, join(dir, 'outcomes.json'))
}

export async function main(argv: string[]): Promise<number> {
  const detected = {
    provider: providerFrom({
      bedrock: process.env.CLAUDE_CODE_USE_BEDROCK,
      vertex: process.env.CLAUDE_CODE_USE_VERTEX,
      foundry: process.env.CLAUDE_CODE_USE_FOUNDRY,
      mantle: process.env.CLAUDE_CODE_USE_MANTLE,
      baseUrl: process.env.ANTHROPIC_BASE_URL,
    }),
  }
  const p = parseArgs(argv, detected)
  // Fresher community defaults from an add-on (its pooled limit rates), for plan and forecast.
  const addonDefaults = async (): Promise<CommunityDefaults | null> => {
    const h = policyHolder({ shareAnswer: () => shareAnswer(shareIO(home())) })
    await loadAddon(process.env, h, 'route', (spec) => import(spec))
    return h.learning().defaults
  }
  if (p.command === 'help') return process.stdout.write(`${p.topic ? commandHelp(p.topic) : USAGE}\n`), 0
  if (p.command === 'version') return process.stdout.write(`${p.full ? toolVersionText(CLI_VERSION, readCheckMemory(shareIO(home())), toolCheckOff(process.env)) : CLI_VERSION}\n`), 0
  if (p.command === 'error') {
    const help = `modelmancer ${p.topic && p.topic !== 'help' ? `${p.topic} --help` : 'help'}`
    // A message that already names the help (a mistyped word) is not followed by a second pointer to it.
    const tail = p.message.includes('--help') || p.message.includes('modelmancer help') ? '' : `Run "${help}" for usage.\n`
    return process.stderr.write(`modelmancer: ${p.message}\n${tail}`), 2
  }
  if (p.command === 'mode') {
    // The mode for OpenCode and Gemini CLI (mode.json): read by them where MODELMANCER_MODE is not set.
    if (p.mode) writeMode(p.mode, home())
    return process.stdout.write(`${modeText(p.mode ?? readMode(home()), p.mode !== null, process.env.MODELMANCER_MODE)}\n`), 0
  }
  if (p.command === 'share') return process.stdout.write(`${shareCommand(shareIO(home()), p.what, Date.now())}\n`), 0
  if (p.command === 'week' || p.command === 'receipt') {
    // The tools' receipts on this machine (<tool>-receipts.jsonl), read because the person asked.
    const now = Date.now()
    const from = p.command === 'week' ? weekStart(now) - 7 * 86400_000 : 0
    // And the picks modelmancer route gave (route-receipts.jsonl).
    const routed = readRouteReceipts().map(validRouteReceipt).filter((r): r is RouteReceipt => !!r)
    if (p.tool === 'route') {
      const text = p.command === 'week' ? routeWeekLine(routed, weekStart(now), now) ?? NO_ROUTE_WEEK : routeReceiptsText(routed, p.count, !!p.capped)
      return process.stdout.write(`${text}\n`), 0
    }
    const byTool = Object.fromEntries(REPORT_TOOLS.map((t) => [t, readReceipts(t, from)]))
    const text = p.command === 'week' ? weekText(byTool, readLearned(), now, p.tool) : receiptsText(REPORT_TOOLS.flatMap((t) => byTool[t]!), p.count, p.tool)
    const capped = p.command === 'receipt' && p.capped && REPORT_TOOLS.reduce((n, t) => n + (byTool[t]?.length ?? 0), 0) > 20 ? 'Showing the last 20 (the most).\n\n' : ''
    const extra = p.tool ? null : p.command === 'week' ? routeWeekLine(routed, weekStart(now), now) : null
    return process.stdout.write(`${capped}${text}${extra ? `\n\n${extra}` : ''}${openCodeFooter()}\n`), 0
  }
  if (p.command === 'plan') {
    // The stated plan (plan.json), as /mancer plan keeps it in Claude Code's store.
    const shipped = (await addonDefaults())?.rates ?? COMMUNITY_DEFAULTS?.rates
    if (p.plan === 'show') {
      const plan = readPlan()
      return process.stdout.write(`${planTextOther(plan, plan ? (shipped?.[`${plan}|*`] ?? null) : null)}\n`), 0
    }
    writePlan(p.plan)
    return process.stdout.write(`${planSetText(p.plan, p.plan ? (shipped?.[`${p.plan}|*`] ?? null) : null)}\n`), 0
  }
  if (p.command === 'forecast') {
    const now = Date.now()
    const plan = readPlan()
    const receipts = REPORT_TOOLS.flatMap((t) => readReceipts(t, now - 7 * 86400_000))
    return process.stdout.write(`${limitText(planEstimate(receipts, plan, await addonDefaults(), now), plan, now)}\n`), 0
  }
  if (p.command === 'learned') {
    // What these tools learned (learned.json), as /mancer learned shows Claude Code's.
    const { facts } = repoFacts('.', true)
    return process.stdout.write(`${learnedText(readLearned() ?? emptyLearned(), facts.name).replace('Reset with /mancer forget.', 'Reset with modelmancer forget (Claude Code keeps its own: /mancer forget).')}\n`), 0
  }
  if (p.command === 'export') return process.stdout.write(`${exportLearned(readLearned() ?? emptyLearned(), CLI_VERSION)}\n`), 0
  if (p.command === 'forget') {
    const gone = forgetLearning()
    return process.stdout.write(`${gone.length ? `ModelMancer forgot what it learned in OpenCode, Gemini CLI, the proxy and modelmancer route (removed ${gone.join(', ')}).` : 'Nothing to forget: OpenCode, Gemini CLI, the proxy and modelmancer route have not learned anything on this machine yet.'} Receipts and recorded outcomes stay. Claude Code keeps its own learning (/mancer forget there).\n`), 0
  }
  if (p.command === 'fit') {
    // How the estimates shown at each task's start compared with what it used, from the tools' receipts, as /mancer fit shows Claude Code's.
    const now = Date.now()
    const tools = p.tool ? [p.tool] : REPORT_TOOLS
    const names: Record<string, string> = { opencode: 'OpenCode', 'gemini-cli': 'Gemini CLI', proxy: 'the proxy' }
    // One heading, then each tool: its score, or how many finished tasks it still needs.
    const lines = tools.map((t) => {
      const first = accuracyText(readReceipts(t, now - 90 * 86400_000), null, now).split('\n')[0]!.replace(/^Estimate accuracy:\s*/, '')
      const few = /^(\d+) real tasks? with an estimate so far/.exec(first)
      const n = few ? Number(few[1]) : null
      return `  ${cap(names[t] ?? t)}: ${n === null ? first : n === 0 ? '(needs 5 finished tasks)' : `(needs 5 finished tasks; ${n} so far)`}`
    })
    return process.stdout.write(`Estimate accuracy (how the cost estimates compared with what tasks used):\n${lines.join('\n')}\n`), 0
  }
  if (p.command === 'verdict') {
    // The models new in the tables since these tools last looked (models.json), then the verdict from
    // the results recorded on this machine, as Claude Code's /mancer verdict gives it.
    const prev = readSeenModels()
    const n = noticeModels(prev)
    if (n.next) writeSeenModels(n.next)
    // An add-on's verdict (ModelMancer Pro's: benchmarks, pooled results), after ModelMancer's own.
    const holder = policyHolder({ shareAnswer: () => shareAnswer(shareIO(home())) })
    await loadAddon(process.env, holder, 'route', (spec) => import(spec))
    const seen = n.next ?? prev
    const ids = verdictIds(p.model, seen)
    const extra: string[] = []
    for (const id of ids.slice(0, 3)) {
      const t = await askVerdict(holder.verdict(), { model: id, vs: p.vs })
      if (t) extra.push(t)
    }
    if (p.vs && !holder.verdict()) extra.push('(vs needs an add-on such as ModelMancer Pro)')
    return process.stdout.write(`${[verdictReport(p.model, readOutcomes(), seen), ...extra].join('\n\n')}\n`), 0
  }
  if (p.command === 'record') {
    writeOutcomes(applyRecord(readOutcomes(), p.record))
    const r = p.record
    // With the tool named, the per-tool log keeps it too (the same line the tool adapters write).
    if (r.tool) {
      mkdirSync(home(), { recursive: true, mode: 0o700 })
      appendFileSync(join(home(), 'outcomes.jsonl'), `${JSON.stringify({ v: 1, at: Date.now(), tool: r.tool, provider: r.provider, model: r.model, effort: r.effort, category: r.category, outcome: r.outcome })}\n`, { mode: 0o600 })
    }
    const said = r.outcome === 'success' ? OUTCOME_WORDS.good : r.outcome === 'failure' ? OUTCOME_WORDS.bad : 'needed a stronger model'
    return process.stdout.write(`recorded: ${routeLabel(r.provider, r.model, r.effort as Effort)} (${PROVIDER_TABLES[r.provider].name}), ${r.category}, ${r.outcome}: ${said}${r.tool ? ` (in ${r.tool})` : ''}\n`), 0
  }
  let task = p.task
  if (task === '-') {
    try {
      task = readFileSync(0, 'utf8').slice(0, MAX_TASK_BYTES).trim()
    } catch {
      task = ''
    }
    if (!task) return process.stderr.write('modelmancer: standard input was empty\n'), 2
  }
  // A repository that is not there: said, and the pick made without it.
  if (p.options.repo && p.options.cwd !== '.' && !existsSync(p.options.cwd)) process.stderr.write(`modelmancer: -C ${p.options.cwd}: no such directory; picking without reading a repository\n`)
  const { facts, root } = repoFacts(p.options.cwd, p.options.repo)
  // Team rules and learning from an add-on (MODELMANCER_ADDON), as the other tools load them; none without one.
  const holder = policyHolder({ shareAnswer: () => shareAnswer(shareIO(home())) })
  await loadAddon(process.env, holder, 'route', (spec) => import(spec))
  // Claude picks start where the adapters learned they should (learned.json), merged with the person's other
  // machines' learning and given the learner's advice, as in Claude Code; community defaults for every vendor.
  const claude = p.options.vendor === 'claude'
  const l = holder.learning()
  const own = claude ? readLearned() : null
  const learned = claude && l.peers.length ? mergePeers(own ?? emptyLearned(), l.peers) : own
  // A Claude pick for Claude's own tools (no other tool named): the weekly limit estimated from the
  // stated plan, as in OpenCode; stretch auto acts on it, and the pick says its share.
  const nowMs = Date.now()
  const plan = claude && !p.options.tool ? readPlan() : null
  const limits = plan ? planEstimate(REPORT_TOOLS.flatMap((t) => readReceipts(t, nowMs - 7 * 86400_000)), plan, l.defaults, nowMs) : null
  // Stretch mode: --stretch, else MODELMANCER_STRETCH as the other tools read it, else auto.
  const envStretch = (['auto', 'on', 'off'] as const).find((v) => v === process.env.MODELMANCER_STRETCH)
  const stretch = p.options.stretch ?? envStretch ?? 'auto'
  const stretchWhy = stretch === 'auto' ? stretchByEstimate(limits) : null
  const options = { ...p.options, stretch: stretchWhy ? ('on' as const) : stretch }
  // The second opinion (--second-opinion or MODELMANCER_SECOND_OPINION=on), as Claude Code asks it: only on a
  // task the rules are unsure of, the provider's small model, the key in the environment, 2.5 seconds at most.
  const oa = routeOpinionAsk(task, { ...options, secondOpinion: options.secondOpinion || process.env.MODELMANCER_SECOND_OPINION === 'on' })
  const auth = oa ? envAuth(oa.provider, process.env) : null
  const opinion = oa && auth ? await askOpinion(oa.provider, oa.ask, auth, fetch as unknown as OpinionFetch) : null
  const result = route(task, options, facts, importers(root, task), nowMs, readOutcomes(), { learned, policy: holder.get(), advice: claude ? l.advice : null, community: l.defaults, opinion, trials: process.env.MODELMANCER_TRIALS === 'off' ? 'off' : 'on' })
  const fit = limits ? fitNote(limits, result.estimate.usd, result.tier) : null
  let out = render(result, p.options.format)
  if (stretchWhy) out = out.replace('stretch mode, turned on.', `stretch mode, ${stretchWhy}.`)
  // Anything still worded for Claude Code (its /mancer commands), in the command's terms.
  if (p.options.format === 'text' && out.includes('/mancer')) out = out.split('\n').map((l) => (l.includes('/mancer') ? forRoute(l) : l)).join('\n')
  if (fit) out = p.options.format === 'json' ? JSON.stringify({ ...JSON.parse(out), limit: fit }, null, 2) : p.options.format === 'text' ? `${out}\n  limit: ${fit}` : out
  // Whether the second opinion was asked and answered (nothing when it was not asked).
  const KEYS: Record<string, string> = { anthropic: 'ANTHROPIC_API_KEY', openai: 'OPENAI_API_KEY', google: 'GEMINI_API_KEY (or GOOGLE_API_KEY)', xai: 'XAI_API_KEY', mistral: 'MISTRAL_API_KEY', deepseek: 'DEEPSEEK_API_KEY', qwen: 'DASHSCOPE_API_KEY' }
  const wanted = options.secondOpinion || process.env.MODELMANCER_SECOND_OPINION === 'on'
  const second = !wanted ? null : !oa ? 'not needed (the rules were sure)' : !auth ? `not asked: ${KEYS[oa.provider] ?? `the ${oa.provider} key`} is not set` : opinion ? 'asked' : 'asked, no usable answer'
  if (second) out = p.options.format === 'json' ? JSON.stringify({ ...JSON.parse(out), secondOpinion: second }, null, 2) : p.options.format === 'text' ? `${out}\n  second opinion: ${second}` : out
  // Models new in the tables since these tools last looked, as Claude Code notices them at a session's
  // start: in the answer for text and JSON, on standard error where a shell reads the answer.
  let fresh: string | null = null
  try {
    const n = noticeModels(readSeenModels())
    if (n.next) writeSeenModels(n.next)
    fresh = n.note
  } catch {
    fresh = null
  }
  if (fresh && p.options.format === 'json') out = JSON.stringify({ ...JSON.parse(out), note: fresh }, null, 2)
  else if (fresh && p.options.format === 'text') out = `${out}\n  ${fresh}`
  else if (fresh) process.stderr.write(`${fresh}\n`)
  process.stdout.write(`${out}\n`)
  // Its receipt (route-receipts.jsonl): what was picked and the estimate, never the task's words.
  try {
    const rec = routeReceipt(result, nowMs)
    if (rec) writeRouteReceipt(rec)
  } catch {
    // no receipt then
  }
  // The pick, counted for the weekly share only while sharing is on (adapters/share.ts); a failure is silent.
  recordRoutePick(shareIO(home()), routePick(result), Date.now())
  // Community sharing, asked once after enough uses, as Claude Code asks it: on standard error, never in the answer.
  try {
    const now = Date.now()
    const q = shareQuestion(shareIO(home()), { ...realFinished(now), sessionStart: now, teamAsks: holder.teamAsks() }, now)
    if (q) {
      process.stderr.write(`${q.text}\n`)
      q.shown()
    }
  } catch {
    // not asked then
  }
  // The daily version check and the weekly share (cli/background.mjs), in their own process: this command never waits for them.
  startBackground(shareIO(home()), process.env, Date.now(), (script) => spawn(process.execPath, [script], { detached: true, stdio: 'ignore', env: process.env }).unref(), join(dirname(fileURLToPath(import.meta.url)), 'background.mjs'))
  return 0
}

/**
 * OpenCode's notes nobody has seen yet (its server side cannot show them; without its TUI part they
 * wait in opencode-notes.json): shown once, under week and receipt. Empty when there are none.
 */
function openCodeFooter(): string {
  try {
    const notes = takeNotes('opencode', 5)
    if (!notes.length) return ''
    if (notes.some((n) => n.ask)) markAsked(shareIO(home()), Date.now())
    return `\n\nFrom OpenCode (${plural(notes.length, 'note')} not shown there yet):\n${notes.map((n) => `  ${n.text}`).join('\n')}`
  } catch {
    return ''
  }
}
