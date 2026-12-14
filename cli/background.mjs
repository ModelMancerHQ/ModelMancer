#!/usr/bin/env node
// The background work of `modelmancer route` (how Antigravity and Kiro use ModelMancer). The command
// starts this in a separate process (adapters/versioncheck.ts startBackground) so it never waits:
//
// - the daily version check: the same request and the same memory (~/.modelmancer/version-check.json)
//   as the check from OpenCode, Gemini CLI and the proxy. A newer version is noted once in
//   ~/.modelmancer/cli.log. Off with MODELMANCER_VERSION_CHECK=off and the other switches.
// - the weekly community share (adapters/share.ts maybeShare), only after `modelmancer share on`: the
//   same consent, format, caps, noise and week claim as the other command-line senders, so a week is
//   sent once per install. Nothing is sent when the week has no counts.
//
// It prints its two results, which nobody reads in normal use (the command starts it with its output
// ignored). Failures are silent.

import { registerHooks } from 'node:module'
import { load, resolve } from './resolve.mjs'

registerHooks({ resolve, load })
let version = 'failed'
let share = 'failed'
try {
  const { maybeCheckVersion } = await import('../adapters/versioncheck.ts')
  const { maybeShare } = await import('../adapters/share.ts')
  const store = await import('../adapters/store.ts')
  const { appendFileSync, mkdirSync } = await import('node:fs')
  const { join } = await import('node:path')
  const log = (line) => {
    try {
      mkdirSync(store.home(), { recursive: true, mode: 0o700 })
      appendFileSync(join(store.home(), 'cli.log'), `${new Date().toISOString()} ${line}\n`, { mode: 0o600 })
    } catch {
      // no log then
    }
  }
  const send = (url, init) => fetch(url, { ...init, signal: AbortSignal.timeout(5000) })
  const now = Date.now()
  ;[version, share] = await Promise.all([
    maybeCheckVersion(store.shareIO(), send, now, process.env, log).catch(() => 'failed'),
    maybeShare(store.shareIO(), send, now).catch(() => 'failed'),
  ])
} catch {
  // failures are silent
}
process.stdout.write(`version: ${version}\nshare: ${share}\n`)
