#!/usr/bin/env node
// ModelMancer as a local proxy: a coding tool sends its API requests here (base URL
// http://127.0.0.1:4141/v1), the engine picks the model and effort for each new task, and the
// request goes on to the real API with the tool's own key. Same loader as the command
// (cli/modelmancer.mjs): Node 22.18 or later, no build step, no dependencies.
//
//   node proxy/modelmancer-proxy.mjs --port 4141

import { registerHooks } from 'node:module'
import { load, resolve } from '../cli/resolve.mjs'

const [major, minor] = process.versions.node.split('.').map(Number)
if (major < 22 || (major === 22 && minor < 18)) {
  process.stderr.write(`modelmancer-proxy: needs Node 22.18 or later (this is ${process.versions.node}).\n`)
  process.exit(1)
}

// The reader went away (modelmancer log | head): not an error.
for (const s of [process.stdout, process.stderr]) s.on('error', (e) => process.exit(e?.code === 'EPIPE' ? 0 : 1))

registerHooks({ resolve, load })
const { main } = await import('./server.ts')
process.exitCode = await main(process.argv.slice(2))
