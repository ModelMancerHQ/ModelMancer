#!/usr/bin/env node
// Type-checks the code the plugin test kit does not: core/, adapters/, cli/ and proxy/
// (tsconfig.check.json; the kit checks hooks/ and tests/). It uses TypeScript and Node's types from
// ./node_modules and downloads nothing itself. Install them first (CI does this):
//
//   npm install --no-save typescript@7.0.2 @types/node@18.19.130
//   node scripts/typecheck.mjs

import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const tsc = join(root, 'node_modules', 'typescript', 'bin', 'tsc')
if (!existsSync(tsc) || !existsSync(join(root, 'node_modules', '@types', 'node'))) {
  process.stderr.write('typecheck: needs typescript and @types/node in ./node_modules:\n  npm install --no-save typescript@7.0.2 @types/node@18.19.130\n')
  process.exit(2)
}
const r = spawnSync(process.execPath, [tsc, '-p', join(root, 'tsconfig.check.json')], { stdio: 'inherit' })
if (r.status === 0) process.stdout.write('typecheck: ok (core, adapters, cli, proxy)\n')
process.exit(r.status ?? 1)
