// The local proxy on Node: an HTTP server on 127.0.0.1 only, fetch for the upstream, a file for
// receipts. Everything it decides is in proxy/handler.ts and proxy/rewrite.ts.

import { appendFileSync, mkdirSync, readFileSync } from 'node:fs'
import { createServer, type IncomingMessage, type Server } from 'node:http'
import { basename, dirname, join, resolve } from 'node:path'
import type { RepoFacts } from '../cli/route'
import { addRecent, dropRecent, markWelcomed, readWelcomed, realFinished, home, readLearned, readRecent, readNotedWeek, readOutcomes, readRanges, readReceipts, readSeenModels, shareIO, updateLearned, updateRanges, readFreshNudge, writeFreshNudge, writeLesson, writeNotedWeek, writeRecord, writeSeenModels } from '../adapters/store'
import { noticeModels, weekNoteFor } from '../adapters/engine'
import { maybeShare, shareAnswer, shareQuestion } from '../adapters/share'
import { welcomeNote } from '../core/words'
import { maybeCheckVersion } from '../adapters/versioncheck'
import { loadAddon } from '../adapters/addon'
import { createProxy, DEFAULT_PROXY, isLoopback, parseProxyArgs, PROXY_USAGE, PROXY_VERSION, type ProxyOptions, type Upstream } from './handler'

const MAX_BODY = 64 * 1024 * 1024

function readBody(req: IncomingMessage): Promise<Buffer> {
  return new Promise((ok, fail) => {
    const parts: Buffer[] = []
    let size = 0
    req.on('data', (c: Buffer) => {
      size += c.length
      if (size > MAX_BODY) {
        fail(new Error('too large'))
        req.destroy()
      } else parts.push(c)
    })
    req.on('end', () => ok(Buffer.concat(parts)))
    req.on('error', fail)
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
  const file = o.receipts === undefined ? join(home(), 'proxy-receipts.jsonl') : o.receipts === null ? null : resolve(o.receipts)
  // Models new in the tables since these tools last looked, as Claude Code notices them at a session's start.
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
        log(welcomeNote(o.mode, 'Starting the proxy without --observe', 'This log'))
        markWelcomed('proxy')
      }
    } catch {
      // nothing to note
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
      mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
      appendFileSync(file, `${JSON.stringify(r)}\n`, { mode: 0o600 })
    },
  })

  const server = createServer(async (req, res) => {
    let body: Buffer
    try {
      body = await readBody(req)
    } catch {
      res.writeHead(413, { 'content-type': 'application/json' }).end('{"error":{"message":"modelmancer proxy: request too large"}}')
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
  tick()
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
  return loadAddon(process.env, proxy.policy, 'proxy', (spec) => import(spec)).then(askSharing).then(() => new Promise<RunningProxy>((ok, fail) => {
    server.once('error', fail)
    server.listen(o.port, o.host, () => {
      const addr = server.address()
      const port = typeof addr === 'object' && addr ? addr.port : o.port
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

/** The entry: parse, start, stop cleanly on Ctrl-C. */
export async function main(argv: string[]): Promise<number> {
  const p = parseProxyArgs(argv)
  if ('help' in p) return process.stdout.write(`${PROXY_USAGE}\n`), 0
  if ('version' in p) return process.stdout.write(`${PROXY_VERSION}\n`), 0
  if ('error' in p) return process.stderr.write(`modelmancer-proxy: ${p.error}\n`), 2
  const running = await startProxy(p.options)
  process.stderr.write(`modelmancer proxy ${PROXY_VERSION} on ${running.url} (${p.options.mode === 'on' ? 'applying picks' : 'watching only'}); OpenAI -> ${p.options.upstream.openai}, Anthropic -> ${p.options.upstream.anthropic}, Gemini -> ${p.options.upstream.google}\n`)
  const stop = () => void running.close().then(() => process.exit(0))
  process.once('SIGINT', stop)
  process.once('SIGTERM', stop)
  return new Promise(() => {}) // runs until stopped
}
