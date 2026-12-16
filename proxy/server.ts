// The local proxy on Node: an HTTP server on 127.0.0.1 only, fetch for the upstream, a file for
// receipts. Everything it decides is in proxy/handler.ts and proxy/rewrite.ts.

import { readFileSync } from 'node:fs'
import { createServer, type IncomingMessage, type Server } from 'node:http'
import { basename, join, resolve } from 'node:path'
import type { RepoFacts } from '../cli/route'
import { addRecent, appendLine, dropRecent, withSavedMode, markWelcomed, readWelcomed, realFinished, home, readLearned, readRecent, readNotedWeek, readOutcomes, readRanges, readReceipts, readSeenModels, shareIO, storeNotes, updateLearned, updateRanges, readFreshNudge, writeFreshNudge, writeLesson, writeNotedWeek, writeRecord, writeSeenModels } from '../adapters/store'
import { noticeModels, weekNoteFor } from '../adapters/engine'
import { maybeShare, shareAnswer, shareQuestion } from '../adapters/share'
import { welcomeNote } from '../core/words'
import { maybeCheckVersion } from '../adapters/versioncheck'
import { loadAddon } from '../adapters/addon'
import { createProxy, DEFAULT_PROXY, isLoopback, parseProxyArgs, PROXY_USAGE, PROXY_VERSION, type ProxyOptions, startMode, type Upstream } from './handler'

const MAX_BODY = 64 * 1024 * 1024
/** How long a request that is too large may take to send the rest before it is answered anyway. */
const DRAIN_MS = 60_000
class TooLarge extends Error {}

function readBody(req: IncomingMessage): Promise<Buffer> {
  return new Promise((ok, fail) => {
    const parts: Buffer[] = []
    let late: ReturnType<typeof setTimeout> | undefined
    let size = 0
    req.on('data', (c: Buffer) => {
      size += c.length
      if (size > MAX_BODY) {
        // Read to its end but not kept: a tool that is still sending does not see an answer before that.
        parts.length = 0
        late ??= setTimeout(() => fail(new TooLarge()), DRAIN_MS)
        late.unref()
      } else parts.push(c)
    })
    req.on('end', () => (clearTimeout(late), size > MAX_BODY ? fail(new TooLarge()) : ok(Buffer.concat(parts))))
    req.on('error', (e) => (clearTimeout(late), fail(e)))
    req.on('close', () => (clearTimeout(late), fail(new Error('closed'))))
  })
}

function repoFacts(cwd: string): RepoFacts {
  const dir = resolve(cwd)
  let teamRules: string | null = null
  try {
    teamRules = readFileSync(join(dir, '.modelmancer.json'), 'utf8')
  } catch {
    // no team rules here
  }
  return { name: basename(dir), files: null, teamRules }
}

export interface RunningProxy {
  server: Server
  port: number
  url: string
  /** Stops listening and writes receipts for tasks still open. */
  close(): Promise<void>
}

/** Starts the proxy. Refuses any address that is not loopback. */
export function startProxy(opts: Partial<ProxyOptions> & { log?: (line: string) => void; /** false: no community sharing check (tests). */ share?: boolean; /** false: no daily version check (tests). */ versionCheck?: boolean } = {}): Promise<RunningProxy> {
  const o: ProxyOptions = { ...DEFAULT_PROXY, ...opts, upstream: { ...DEFAULT_PROXY.upstream, ...opts.upstream } }
  // Changed files are named relative to the repository, as in Claude Code.
  o.cwd = resolve(o.cwd)
  // The second opinion: --second-opinion, or MODELMANCER_SECOND_OPINION=on as in the other tools; off by default.
  if (opts.secondOpinion === undefined && process.env.MODELMANCER_SECOND_OPINION === 'on') o.secondOpinion = true
  if (!isLoopback(o.host)) return Promise.reject(new Error('modelmancer proxy listens on loopback (127.0.0.1) only'))
  const log = opts.log ?? ((line: string) => process.stderr.write(`${line}\n`))
  // A shared file written without its lock is said in the proxy's log too.
  storeNotes(log)
  const file = o.receipts === undefined ? join(home(), 'proxy-receipts.jsonl') : o.receipts === null ? null : resolve(o.receipts)
  const greet = () => {
    // Said once the proxy listens, so a start that fails does not use up what is said once. Models new in the tables since these tools last looked, as Claude Code notices them at a session's start.
    if (o.receipts !== null) {
      try {
        const n = noticeModels(readSeenModels())
        if (n.next) writeSeenModels(n.next)
        if (n.note) log(n.note)
        // Once a week, at the first start: Claude Code's line about last week, from the proxy's receipts.
        const w = weekNoteFor('proxy', readReceipts('proxy', Date.now() - 15 * 86400_000), readNotedWeek('proxy'), Date.now())
        if (w.week) writeNotedWeek('proxy', w.week)
        if (w.note) log(w.note)
        // The first time: what ModelMancer does here, how to switch it on, where it says why (core/words.ts welcomeNote).
        if (!readWelcomed('proxy')) {
          log(welcomeNote(o.mode, 'Starting the proxy with --on (or modelmancer on before it starts)', 'This log'))
          markWelcomed('proxy')
        }
      } catch {
        // nothing to note
      }
    }
  }
  const facts = repoFacts(o.cwd)
  const proxy = createProxy(o, facts, {
    log,
    shareAnswer: () => shareAnswer(shareIO(home())),
    // Tasks finished lately in this repository and their files (~/.modelmancer/recent.json), to notice rework across sessions and tools.
    recent: () => (o.receipts === null ? null : readRecent(facts.name, Date.now())),
    addRecent: (ref) => {
      if (o.receipts !== null) addRecent(ref, Date.now())
    },
    dropRecent: (ref) => {
      if (o.receipts !== null) dropRecent(ref, Date.now())
    },
    // Outcomes it can judge go where every pick learns from them (~/.modelmancer/outcomes.json), per provider.
    outcomes: () => (o.receipts === null ? null : readOutcomes()),
    onRecord: (r) => {
      if (o.receipts !== null) writeRecord(r)
    },
    // Claude picks' start shifts (~/.modelmancer/learned.json), learned as in Claude Code.
    learned: () => (o.receipts === null ? null : readLearned()),
    updateLearned: (f) => {
      if (o.receipts !== null) updateLearned(f)
    },
    // This tool's cost range calibration per provider (~/.modelmancer/ranges.json), learned as in Claude Code.
    ranges: (provider) => (o.receipts === null ? null : readRanges(`proxy|${provider}`)),
    updateRanges: (provider, f) => {
      if (o.receipts !== null) updateRanges(`proxy|${provider}`, f)
    },
    // A finished Claude task's lesson for ModelMancer Pro's learner (~/.modelmancer/lessons.jsonl).
    onLesson: (l) => {
      if (o.receipts !== null) writeLesson(l)
    },
    // The fresh-session advice's quiet hour and quiet week, across the proxy's runs (~/.modelmancer/nudges.json).
    freshNudge: () => (o.receipts === null ? null : readFreshNudge('proxy')),
    keepFreshNudge: (m) => {
      if (o.receipts !== null) writeFreshNudge('proxy', m)
    },
    onReceipt: (r) => {
      if (!file) return
      appendLine(file, JSON.stringify(r))
    },
  })

  const server = createServer(async (req, res) => {
    let body: Buffer
    try {
      body = await readBody(req)
    } catch (e) {
      // The tool hung up while it was sending (Esc): nobody is there to answer.
      if (!(e instanceof TooLarge)) return void res.destroy()
      res.writeHead(413, { 'content-type': 'application/json', connection: 'close' }).end(`{"error":{"message":"modelmancer proxy: this request is over ${MAX_BODY / 1024 / 1024} MB, the most it passes on. Start a new conversation, or attach smaller files."}}`)
      log(`modelmancer: refused a request over ${MAX_BODY / 1024 / 1024} MB`)
      setTimeout(() => req.destroy(), 5000).unref()
      return
    }
    // A client that hangs up before the answer is complete (Esc in the tool) cancels the upstream
    // request, so the model stops generating on the user's key and the handler finishes.
    const gone = new AbortController()
    res.on('close', () => {
      if (!res.writableFinished) gone.abort()
    })
    const send: Upstream = async (url, init) => {
      const up = await fetch(url, { method: init.method, headers: init.headers, body: init.body, redirect: 'manual', signal: gone.signal })
      return { status: up.status, headers: up.headers.entries(), body: up.body as unknown as AsyncIterable<Uint8Array> | null }
    }
    try {
      await proxy.handle({ method: req.method ?? 'GET', path: req.url ?? '/', headers: req.headers, body }, send, {
        head: (status, headers) => void (res.destroyed || res.writeHead(status, headers)),
        write: (chunk) =>
          res.destroyed || res.write(chunk)
            ? undefined
            : new Promise<void>((ok) => {
                const done = () => (res.off('drain', done), res.off('close', done), ok())
                res.once('drain', done).once('close', done)
              }),
        end: () => void res.end(),
        get started() {
          return res.headersSent
        },
        get gone() {
          return gone.signal.aborted
        },
        fail: () => void res.destroy(),
      })
    } catch {
      if (!res.headersSent) res.writeHead(500).end()
      else res.destroy()
    }
  })
  // Checked at start and every 6 hours, never waited on, failures silent: community sharing (only after
  // `modelmancer share on`, sent at most once a week) and the daily version check (adapters/versioncheck.ts:
  // the version number only, at most once a day; a newer version is logged here).
  const share = () => void maybeShare(shareIO(), (url, init) => fetch(url, { ...init, signal: AbortSignal.timeout(10_000) }), Date.now()).catch(() => {})
  const check = () => void maybeCheckVersion(shareIO(), (url, init) => fetch(url, { ...init, signal: AbortSignal.timeout(5000) }), Date.now(), process.env, log).catch(() => {})
  const tick = () => {
    if (opts.share !== false) share()
    if (opts.versionCheck !== false) check()
  }
  const timer = opts.share === false && opts.versionCheck === false ? null : setInterval(tick, 6 * 3600_000)
  timer?.unref()
  server.once('close', () => timer && clearInterval(timer))
  // Team rules from an add-on (adapters/addon.ts, MODELMANCER_ADDON), before the first request; in memory only.
  // Community sharing, with the Claude Code plugin's timing (adapters/share.ts shareQuestion), once the add-on
  // said whether the team asks its members; this terminal shows it, so it is remembered as asked. The
  // proxy's start is its session's start.
  const askSharing = () => {
    if (o.receipts === null || opts.share === false) return
    try {
      const now = Date.now()
      const ask = shareQuestion(shareIO(home()), { ...realFinished(now), sessionStart: now, teamAsks: proxy.policy.teamAsks() }, now)
      if (ask) {
        log(ask.text)
        ask.shown()
      }
    } catch {
      // not asked then
    }
  }
  return loadAddon(process.env, proxy.policy, 'proxy', (spec) => import(spec)).then(() => new Promise<RunningProxy>((ok, fail) => {
    server.once('error', (e) => {
      if (timer) clearInterval(timer)
      fail(e)
    })
    server.listen(o.port, o.host, () => {
      const addr = server.address()
      const port = typeof addr === 'object' && addr ? addr.port : o.port
      greet()
      askSharing()
      tick()
      ok({
        server,
        port,
        url: `http://${o.host.includes(':') ? `[${o.host}]` : o.host}:${port}`,
        close: () =>
          new Promise<void>((done) => {
            proxy.flush()
            server.close(() => done())
            server.closeAllConnections()
          }),
      })
    })
  }))
}

/** Why the proxy could not start, and what to do. */
export function startError(e: unknown, o: Pick<ProxyOptions, 'host' | 'port'>): string {
  const code = (e as { code?: string } | null)?.code
  if (code === 'EADDRINUSE') return `port ${o.port} is in use, perhaps by another ModelMancer proxy that is still running. Stop that one, or pick another port with --port ${o.port < 65535 ? o.port + 1 : 4141} (and use it in your tool's base URL).`
  if (code === 'EACCES') return `this account may not listen on port ${o.port}. Pick a port above 1023 with --port.`
  if (code === 'EADDRNOTAVAIL') return `${o.host} is not an address of this computer. Leave --host out to use 127.0.0.1.`
  return `could not start: ${e instanceof Error ? e.message : String(e)}`
}

/** The entry: parse, start, stop cleanly on Ctrl-C. */
export async function main(argv: string[]): Promise<number> {
  const p = parseProxyArgs(argv)
  if ('help' in p) return process.stdout.write(`${PROXY_USAGE}\n`), 0
  if ('version' in p) return process.stdout.write(`${PROXY_VERSION}\n`), 0
  if ('error' in p) return process.stderr.write(`modelmancer-proxy: ${p.error}\n`), 2
  const options = { ...p.options, mode: startMode(p.options, withSavedMode(process.env).MODELMANCER_MODE) }
  let running: RunningProxy
  try {
    running = await startProxy(options)
  } catch (e) {
    return process.stderr.write(`modelmancer-proxy: ${startError(e, options)}\n`), 1
  }
  process.stderr.write(`modelmancer proxy ${PROXY_VERSION} on ${running.url} (${options.mode === 'on' ? 'applying picks' : 'watching only: --on applies its picks'}); OpenAI -> ${p.options.upstream.openai}, Anthropic -> ${p.options.upstream.anthropic}, Gemini -> ${p.options.upstream.google}\n`)
  const stop = () => void running.close().then(() => process.exit(0))
  process.once('SIGINT', stop)
  process.once('SIGTERM', stop)
  return new Promise(() => {}) // runs until stopped
}
