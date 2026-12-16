#!/usr/bin/env node
// ModelMancer's Gemini CLI hook: reads the hook's JSON on stdin, prints JSON on stdout, exits 0.
// Same loader as the command (cli/modelmancer.mjs): Node 22.18 or later, no dependencies. The engine
// is found next to this file (`gemini extensions link` keeps the extension in this repository), or in
// MODELMANCER_DIR. Whatever goes wrong, Gemini CLI carries on unchanged; a broken setup is said on screen.

import { appendFileSync, existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

let event = null
let session = ''
/**
 * Something is wrong with the setup: Gemini CLI carries on, but the person hears why nothing happens,
 * on screen once a session and in the log.
 */
const broken = (why) => {
  const line = `ModelMancer is not working here: ${why}`
  let said = false
  try {
    const dir = process.env.MODELMANCER_HOME || join(homedir(), '.modelmancer')
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    const mark = join(dir, 'gemini-cli-setup.txt')
    // The sessions that heard it, the newest last: two may be open at once.
    const heard = existsSync(mark) ? readFileSync(mark, 'utf8').split('\n') : []
    said = heard.includes(session)
    if (!said && event === 'BeforeAgent') {
      writeFileSync(mark, [...heard, session].slice(-50).join('\n'), { mode: 0o600 })
      appendFileSync(join(dir, 'gemini-cli.log'), `${new Date().toISOString()} ${line}\n`, { mode: 0o600 })
    }
  } catch {
    // no log then
  }
  out(!said && event === 'BeforeAgent' && process.env.MODELMANCER_NOTES !== 'off' && process.env.MODELMANCER_MODE !== 'off' ? { systemMessage: line } : {})
}
const out = (o) => process.stdout.write(`${JSON.stringify(o)}\n`)
let ready = false
try {
  const input = JSON.parse(readFileSync(0, 'utf8') || '{}')
  event = input?.hook_event_name ?? null
  session = String(input?.session_id ?? '')
  const [major, minor] = process.versions.node.split('.').map(Number)
  if (major < 22 || (major === 22 && minor < 18)) throw new Error(`it needs Node 22.18 or later (this is ${process.versions.node}).`)
  const here = dirname(realpathSync(fileURLToPath(import.meta.url)))
  const root = process.env.MODELMANCER_DIR || join(here, '..', '..')
  if (!existsSync(join(root, 'adapters', 'gemini-cli', 'hook.ts'))) throw new Error(`its engine is not in ${root}. Install it with "gemini extensions link <your ModelMancer folder>/adapters/gemini-cli", or set MODELMANCER_DIR to your ModelMancer folder.`)
  const at = (p) => pathToFileURL(join(root, p)).href
  const { registerHooks } = await import('node:module')
  const { load, resolve } = await import(at('cli/resolve.mjs'))
  registerHooks({ resolve, load })
  const { handle } = await import(at('adapters/gemini-cli/hook.ts'))
  const store = await import(at('adapters/store.ts'))
  const share = await import(at('adapters/share.ts'))
  // Team rules from an add-on (adapters/addon.ts, MODELMANCER_ADDON): for this hook run, in memory only.
  const addon = await import(at('adapters/addon.ts'))
  const holder = addon.policyHolder({ shareAnswer: () => share.shareAnswer(store.shareIO()) })
  await addon.loadAddon(process.env, holder, 'gemini-cli', (s) => import(s))
  const log = (line) => {
    mkdirSync(store.home(), { recursive: true, mode: 0o700 })
    appendFileSync(join(store.home(), 'gemini-cli.log'), `${new Date().toISOString()} ${line}\n`, { mode: 0o600 })
  }
  // A shared file written without its lock is said in the log: stdout carries only the hook's JSON.
  store.storeNotes(log)
  ready = true
  // The mode chosen with `modelmancer on|observe|off`, where MODELMANCER_MODE is not set.
  const env = store.withSavedMode(process.env)
  const io = {
      env,
      now: () => Date.now(),
      repo: (cwd) => store.repoFacts(cwd),
      readOutcomes: () => store.readOutcomes(),
      readConversation: (id) => store.readConversation('gemini-cli', id),
      writeConversation: (id, c) => store.writeConversation('gemini-cli', id, c),
      writeRecord: (r) => store.writeRecord(r),
      writeReceipt: (r) => store.writeReceipt(r),
      log,
      policy: holder.get,
      learning: holder.learning,
      stagedFiles: (dir) => store.stagedFiles(dir),
      seenModels: () => store.readSeenModels(),
      keepSeenModels: (m) => store.writeSeenModels(m),
      receipts: (from) => store.readReceipts('gemini-cli', from),
      notedWeek: () => store.readNotedWeek('gemini-cli'),
      noteWeek: (w) => store.writeNotedWeek('gemini-cli', w),
      watch: () => store.readWatch('gemini-cli'),
      updateWatch: (f) => store.updateWatch('gemini-cli', f),
      recent: (repo) => store.readRecent(repo, Date.now()),
      // A Gemini CLI session's first message is this hook run's start: the question never comes before a real task of an earlier one.
      shareQuestion: () => share.shareQuestion(store.shareIO(), { ...store.realFinished(Date.now()), sessionStart: Date.now(), teamAsks: holder.teamAsks() }, Date.now()),
      welcomed: () => store.readWelcomed('gemini-cli'),
      markWelcomed: () => store.markWelcomed('gemini-cli'),
      addRecent: (ref) => store.addRecent(ref, Date.now()),
      dropRecent: (ref) => store.dropRecent(ref, Date.now()),
      freshNudge: () => store.readFreshNudge('gemini-cli'),
      keepFreshNudge: (m) => store.writeFreshNudge('gemini-cli', m),
    }
  // The second opinion (off unless MODELMANCER_SECOND_OPINION=on): asked here, before the hook runs,
  // with the Gemini key from the environment (GEMINI_API_KEY or GOOGLE_API_KEY); no key, no call.
  const { opinionFor } = await import(at('adapters/gemini-cli/hook.ts'))
  const ask = process.env.MODELMANCER_SECOND_OPINION === 'on' && env.MODELMANCER_MODE !== 'off' ? opinionFor(input, io) : null
  if (ask) {
    const opinion = await import(at('adapters/opinion.ts'))
    const auth = opinion.envAuth('google', process.env)
    if (auth) {
      const answer = await opinion.askOpinion('google', ask, auth, fetch)
      io.opinion = () => ({ opinion: answer })
    }
  }
  out(handle(input, io))
  // When a session ends: community sharing (only after `modelmancer share on`, at most once a week) and
  // the daily version check (adapters/versioncheck.ts: its version number and two yes/no flags, at most once a day).
  // Waited on together for at most 5 seconds (the answer is already printed); failures are silent.
  if (input?.hook_event_name === 'SessionEnd' && env.MODELMANCER_MODE !== 'off') {
    const check = await import(at('adapters/versioncheck.ts'))
    const send = (url, init) => fetch(url, { ...init, signal: AbortSignal.timeout(5000) })
    const quiet = (line) => {
      try {
        log(line)
      } catch {
        // no log then
      }
    }
    await Promise.all([share.maybeShare(store.shareIO(), send, Date.now()).catch(() => {}), check.maybeCheckVersion(store.shareIO(), send, Date.now(), env, quiet).catch(() => {})])
  }
} catch (e) {
  if (ready) out({})
  else broken(e instanceof SyntaxError && event === null ? 'the hook got no readable input.' : e?.message ?? String(e))
}
