#!/usr/bin/env node
// The Claude plugin directory's rules for a hooks module, as far as they can be read from the source.
// Runs in CI and before every push of the public repository; `claude plugin validate .` runs beside it
// and checks the rest. Each rule below is one the directory refused a version for, or states in its
// findings. The directory's own review can still find more: this script is the floor, not the bar.
//
//   node scripts/directory_check.mjs
//
// Exit 0: every rule holds. Exit 1: the broken rules are listed, one per line, with file and line.

import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const REGISTER = 'hooks/register.ts'

/** The events the free plugin hooks, each stated in the README's event table. A new one needs both. */
const HOOKS = ['engine.create', 'session.start', 'session.attach', 'prompt.submit', 'turn.step', 'turn.complete', 'session.compact', 'agent.spawn', 'tool.call', 'command.run', 'ui.render', 'session.end']

/** Events where a hook would change or add text Claude reads: never hooked by the free plugin. */
const NEVER = ['prompt.compose', 'prompt.section', 'prompt.context', 'prompt.attachment', 'session.append', 'agent.report', 'tool.describe', 'tool.list', 'skill.prompt']

const BOM = String.fromCharCode(0xfeff)
const problems = []
const fail = (file, line, rule) => problems.push(`${file}${line ? `:${line}` : ''}: ${rule}`)

const read = (file) => readFileSync(join(ROOT, file), 'utf-8')
const tracked = execFileSync('git', ['ls-files', '-z'], { cwd: ROOT, encoding: 'utf-8' }).split('\0').filter(Boolean)

/** Source without comments (block and line; `https://` in a string stays), lines kept in place. */
function code(text) {
  return text
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '))
    .split('\n')
    .map((l) => l.replace(/(^|[^:'"`\\])\/\/.*$/, '$1'))
    .join('\n')
}
const lineOf = (text, index) => text.slice(0, index).split('\n').length
function each(text, re, f) {
  for (const m of text.matchAll(re)) f(m, lineOf(text, m.index ?? 0))
}

const hookFiles = tracked.filter((f) => f.startsWith('hooks/') && f.endsWith('.ts'))
const reg = code(read(REGISTER))

// 1. Hooks: only the stated events, none that touch what Claude reads, each in the README.
const readme = read('README.md')
const hooked = new Set()
each(reg, /\bon\(\s*(?![a-z'"`])/g, (_m, line) => fail(REGISTER, line, 'hooks an event named by a variable: name each event as a fixed string'))
each(reg, /\bon\(\s*(['"`])([a-z.*]+)\1/g, (m, line) => {
  const ev = m[2]
  hooked.add(ev)
  if (NEVER.includes(ev)) fail(REGISTER, line, `hooks ${ev}, an event that changes what Claude reads`)
  else if (!HOOKS.includes(ev)) fail(REGISTER, line, `hooks ${ev}, which is not in the stated list (scripts/directory_check.mjs HOOKS and the README's event table)`)
})
for (const ev of hooked) if (!readme.includes(`| \`${ev}\` |`)) fail('README.md', 0, `the event table has no row for ${ev}`)

// 2. No text for Claude from the free plugin: nothing beside a prompt or result, no system prompt
//    section, no held tool call, no rewritten helper brief, and none of the steering texts.
for (const f of hookFiles) {
  const src = code(read(f))
  each(src, /\b(context|sections|deny)\s*:/g, (m, line) => fail(f, line, `sets ${m[1]}: the free plugin adds no text for Claude and holds no tool call`))
  each(src, /\{[^{}]*\.\.\.\w+[^{}]*,\s*(context|sections)\s*[,}]/g, (m, line) => fail(f, line, `sets ${m[1]} (shorthand): the free plugin adds no text for Claude`))
  each(src, /\.(context|sections)\.(push|unshift|splice)\(|Object\.assign\([^)]*\b(context|sections)\b/g, (_m, line) => fail(f, line, 'adds to context or sections: the free plugin adds no text for Claude'))
  each(src, /\bnext\(\s*\{[^}]*\bprompt\b/g, (_m, line) => fail(f, line, "rewrites a helper agent's brief"))
  each(src, /\b(DELEGATION_POLICY|RESULT_FOOTER|delegationPolicyFor)\b/g, (m, line) => fail(f, line, `uses ${m[1]}: steering text stays out of the Claude Code plugin`))
}

// 3. Claude Code's $ only in hooks/register.ts, as plain calls.
for (const f of hookFiles.filter((f) => f !== REGISTER)) {
  const src = code(read(f))
  each(src, /\$\.[a-z]+\.[a-zA-Z]+\(/g, (m, line) => fail(f, line, `calls ${m[0]}: every call on Claude Code sits in ${REGISTER}`))
  each(src, /[(,]\s*\$\s*[:,)]/g, (_m, line) => fail(f, line, `takes $: every function that takes Claude Code's $ sits in ${REGISTER}`))
}
const local = new Set([...reg.matchAll(/\bfunction\*?\s+([A-Za-z_]\w*)\s*(?:<[^>(]*>)?\s*\(|\b(?:const|let)\s+([A-Za-z_]\w*)\s*(?::[^=]+)?=\s*(?:async\s*)?\(/g)].map((m) => m[1] ?? m[2]))
each(reg, /\b([A-Za-z_]\w*)\(\s*\$\s*[,)]/g, (m, line) => {
  if (!local.has(m[1])) fail(REGISTER, line, `passes $ to ${m[1]}, which is not a function of this file`)
})
each(reg, /,\s*\$\s*[,)]/g, (_m, line) => fail(REGISTER, line, '$ passed as a later argument: it goes first, whole'))
each(reg, /(?:const|let|var)\s+\w+\s*=\s*\$\s*[;\n]/g, (_m, line) => fail(REGISTER, line, '$ kept in a variable'))

// 4. Fixed values where the directory and Claude Code ask for them.
each(reg, /\$\.env\.get\(\s*([^)]*)\)/g, (m, line) => {
  if (!/^'[A-Z0-9_]+'$/.test(m[1].trim())) fail(REGISTER, line, '$.env.get with a name that is not a fixed string')
})
each(reg, /\$\.state\.get\(\s*([^)]*)\)/g, (m, line) => {
  const arg = m[1].trim()
  if (!/^'[^']+'$/.test(arg) && !/^\{(\s*\w+:\s*'[^']*'\s*,?)+\}$/.test(arg)) fail(REGISTER, line, '$.state.get with a ref that is not fixed')
})
each(reg, /\$\.config\.set\(\s*([^)]*)\)/g, (m, line) => {
  if (!/^\{\s*key:\s*'modelmancer\.mode'/.test(m[1].trim())) fail(REGISTER, line, "$.config.set with a key other than the fixed 'modelmancer.mode'")
})
// plugin.json's network.hosts states the hosts the hooks module contacts (Claude Code reads it as the
// author's word); keep it, and fetch from no other host.
const manifest = JSON.parse(read('.claude-plugin/plugin.json'))
const hosts = manifest.network?.hosts ?? []
if (hosts.length === 0) fail('.claude-plugin/plugin.json', 1, 'network.hosts is missing: it states the hosts the hooks module contacts')
each(reg, /\$\.http\.fetch\(\s*([^,)]*)/g, (m, line) => {
  const url = /^'(https:\/\/([^/']+)[^']*)'$/.exec(m[1].trim())
  if (!url) fail(REGISTER, line, '$.http.fetch with an address that is not a fixed https string')
  else if (!hosts.includes(url[2])) fail(REGISTER, line, `$.http.fetch to ${url[2]}, which plugin.json's network.hosts does not list`)
})
each(reg, /\$\.process\.run\(\s*([^)]*)/g, (m, line) => {
  if (!/^\[\s*'git'/.test(m[1].trim())) fail(REGISTER, line, '$.process.run runs something other than a fixed git command')
})
each(reg, /\$\.process\.run\([^)]*'-C'/g, (_m, line) => fail(REGISTER, line, 'git -C: run git in the folder with { cwd } instead'))

// 4b. Only the calls the README states. A new one fails here until the README's "What the plugin
// does inside Claude Code" says what it does and this list names it.
const CALLS = ['agent.list', 'clock.after', 'clock.sleep', 'command.register', 'command.run', 'config.list', 'config.set', 'env.get', 'fs.list', 'fs.read', 'fs.write', 'http.fetch', 'model.complete', 'process.run', 'prompt.submit', 'session.compact', 'session.identity', 'session.info', 'session.model', 'session.repo', 'session.usage', 'state.get', 'store.get', 'store.set', 'ui.invalidate', 'ui.resolve', 'ui.status', 'ui.toast']
each(reg, /\$\.([a-z]+)\.([a-zA-Z]+)\b/g, (m, line) => {
  if (!CALLS.includes(`${m[1]}.${m[2]}`)) fail(REGISTER, line, `$.${m[1]}.${m[2]}, a call the README does not state (scripts/directory_check.mjs CALLS)`)
})
each(reg, /\$\.env\.get\(\s*'([A-Z0-9_]+)'/g, (m, line) => {
  if (!readme.includes(`\`${m[1]}\``)) fail(REGISTER, line, `reads ${m[1]}, which the README's list of environment variables does not name`)
})
// What it sends is built from named fields where it is sent.
each(reg, /\$\.http\.fetch\([^\n]*?body:\s*([^\n]{0,40})/g, (m, line) => {
  if (!/^JSON\.stringify\(\{/.test(m[1])) fail(REGISTER, line, '$.http.fetch with a body that is not an object literal of named fields')
})
// engine.create: its own noun, keys written out, everything beneath spread after it (replacing no one's).
{
  const at = reg.indexOf("on('engine.create'")
  const body = at < 0 ? '' : reg.slice(at, reg.indexOf('\n  })', at))
  if (at >= 0 && !/\.\.\.\(await next\(e\)\),?\s*\}\s*$/.test(body)) fail(REGISTER, lineOf(reg, at), 'engine.create: end the noun object with ...(await next(e)), so no noun beneath is replaced')
  if (/__proto__|\bconstructor\b|\bprototype\b/.test(body)) fail(REGISTER, lineOf(reg, at), 'engine.create: __proto__, constructor or prototype')
  if (/mancer:\s*mancerNoun\(\)|\.\.\.n\b/.test(body)) fail(REGISTER, lineOf(reg, at), 'engine.create: write the noun\'s keys out')
}

// 5. The plugin's one hooks module.
const hooksJson = JSON.parse(read('hooks/hooks.json'))
if (JSON.stringify(hooksJson.modules) !== JSON.stringify(['./register.ts'])) fail('hooks/hooks.json', 0, 'names a module other than ./register.ts')

// 6. Whole repository: no top-level `declare const` in code, no download-and-run line, no BOM.
for (const f of tracked) {
  if (f.startsWith('.github/') || /\.(png|gif|jpg|jpeg|ico|woff2?|ttf|pdf)$/i.test(f)) continue
  let text
  try {
    text = read(f)
  } catch {
    continue
  }
  if (f.endsWith('.ts') && !f.endsWith('.d.ts')) each(text, /^declare\s+const\b/gm, (_m, line) => fail(f, line, 'top-level declare const'))
  each(text, /\b(curl|wget)\b[^\n|]*\|\s*(sudo\s+)?(ba|z)?sh\b/g, (_m, line) => fail(f, line, 'a download-and-run command: point to the tool\'s own install page'))
  if (text.charCodeAt(0) === 0xfeff || text.includes(BOM)) fail(f, 0, 'an invisible byte-order mark: write it as an escape')
}

if (problems.length) {
  console.error(`Directory rules: ${problems.length} broken`)
  for (const p of problems) console.error(`  ${p}`)
  process.exit(1)
}
console.log(`Directory rules: ok (${hooked.size} events hooked and stated, ${hookFiles.length} hooks files, ${tracked.length} files scanned)`)
