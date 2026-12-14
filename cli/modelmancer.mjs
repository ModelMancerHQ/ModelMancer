#!/usr/bin/env node
// ModelMancer for any coding tool. Runs the TypeScript engine directly on Node 22.18 or later
// (built-in type stripping): no build step and no dependencies.
//
//   node cli/modelmancer.mjs route "fix the login redirect bug"

import { registerHooks } from 'node:module'
import { load, resolve } from './resolve.mjs'

const [major, minor] = process.versions.node.split('.').map(Number)
if (major < 22 || (major === 22 && minor < 18)) {
  process.stderr.write(`modelmancer: needs Node 22.18 or later (this is ${process.versions.node}).\n`)
  process.exit(1)
}

registerHooks({ resolve, load })
const { main } = await import('./main.ts')
process.exitCode = await main(process.argv.slice(2))
