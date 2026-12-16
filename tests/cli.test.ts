import { expect, test } from 'claude-code/testing'
import { applyRecord, DEFAULT_OPTIONS, floorOf, modeText, parseArgs, render, route, routeOpinionAsk, toolEffort, toolFor } from '../cli/route'
import { envWithMode } from '../adapters/engine'
import { agyLabel, TOOLS, toolModelId } from '../cli/tools'

const NO_REPO = { name: 'app', files: null, teamRules: null }
const NOW = Date.parse('2026-12-11T12:00:00Z')

test('arguments: options, the task words, standard input, and clear errors', () => {
  const p = parseArgs(['route', '--floor', 'sonnet', '--format', 'json', 'fix', 'the', 'bug'])
  expect(p).toMatchObject({ command: 'route', task: 'fix the bug', options: { floor: 'sonnet', format: 'json' } })
  expect(parseArgs(['route', '-'])).toMatchObject({ task: '-' })
  expect(parseArgs(['route', '--', '--floor', 'is', 'text'])).toMatchObject({ task: '--floor is text' })
  expect(parseArgs(['route', '--floor', 'gpt'])).toMatchObject({ command: 'error' })
  expect(parseArgs(['route', '--nope', 'x'])).toMatchObject({ command: 'error' })
  expect(parseArgs(['route'])).toMatchObject({ command: 'error' })
  expect(parseArgs(['deploy'])).toMatchObject({ command: 'error' })
  expect(parseArgs([])).toEqual({ command: 'help' })
  expect(parseArgs(['--version'])).toEqual({ command: 'version' })
  expect(parseArgs(['route', 'x'], { provider: 'vertex' })).toMatchObject({ options: { provider: 'vertex' } })
})

test('a small edit stays cheap; a risky redesign goes up, with reasons and an estimate', () => {
  const small = route('fix the typo in the README heading', DEFAULT_OPTIONS, NO_REPO, null, NOW)
  const big = route('Refactor the entire authentication system and migrate all sessions to the new token store', DEFAULT_OPTIONS, NO_REPO, null, NOW)
  const rank = (t: string) => ['haiku', 'sonnet', 'opus', 'fable'].indexOf(t)
  expect(rank(big.tier)).toBeGreaterThanOrEqual(rank(small.tier))
  expect(big.size).toBe('large')
  expect(small.size).toBe('small')
  expect(big.reasons.length).toBeGreaterThan(0)
  expect(big.estimate.usd![1]).toBeGreaterThan(small.estimate.usd![1])
  expect(big.model).toMatch(/^claude-/)
})

test('the floor is respected, and is moved to a model the provider offers', () => {
  const r = route('fix the typo in the README heading', { ...DEFAULT_OPTIONS, floor: 'opus' }, NO_REPO, null, NOW)
  expect(r.tier === 'opus' || r.tier === 'fable').toBe(true)
  const b = route('fix the typo in the README heading', { ...DEFAULT_OPTIONS, provider: 'bedrock' }, NO_REPO, null, NOW)
  expect(['opus', 'fable']).toContain(b.tier)
  expect(b.warnings.join(' ')).toContain('not offered on bedrock')
  const off = route('design the architecture for a multi-region event store', { ...DEFAULT_OPTIONS, fable: 'off' }, NO_REPO, null, NOW)
  expect(off.tier).not.toBe('fable')
})

test('repository facts: team rules apply, malformed rules are reported, not fatal', () => {
  const bad = route('add a button', DEFAULT_OPTIONS, { name: 'app', files: [], teamRules: '{not json' }, null, NOW)
  expect(bad.warnings.join(' ')).toContain('not valid JSON')
  const files = Array.from({ length: 60 }, (_, i) => `src/auth/f${i}.ts`)
  const task = 'refactor the auth module'
  const wide = route(task, DEFAULT_OPTIONS, { name: 'app', files, teamRules: null }, 50, NOW)
  expect(wide.sizeReasons.join(' ')).toContain('60 files in that area, imported by 50')
  const alone = route(task, DEFAULT_OPTIONS, NO_REPO, null, NOW)
  const order = ['small', 'medium', 'large']
  expect(order.indexOf(wide.size)).toBeGreaterThan(order.indexOf(alone.size))
})

test('not a task: says so and returns the floor', () => {
  const r = route('thanks!', DEFAULT_OPTIONS, NO_REPO, null, NOW)
  expect(r.tier).toBe('haiku')
  expect(r.warnings.join(' ')).toContain('does not read as a task')
})

test('formats: flags for claude, environment lines, JSON, readable text', () => {
  const r = route('fix the login redirect bug', DEFAULT_OPTIONS, NO_REPO, null, NOW)
  expect(render(r, 'args')).toMatch(/^--model claude-[a-z0-9-]+ --effort (low|medium|high|xhigh|max)$/)
  expect(render(r, 'env')).toMatch(/^ANTHROPIC_MODEL=claude-[a-z0-9-]+\nCLAUDE_CODE_EFFORT_LEVEL=[a-z]+$/)
  expect(JSON.parse(render(r, 'json')).tier).toBe(r.tier)
  expect(render(r, 'text')).toContain(r.category)
})

test('OpenAI: the pick comes from OpenAI\'s own table, with Codex flags and OpenAI prices', () => {
  const p = parseArgs(['route', '--provider', 'openai', '--format', 'args', '--no-repo', 'find the root cause of the race condition in the job queue'])
  expect(p.command).toBe('route')
  if (p.command !== 'route') return
  expect(p.options.vendor).toBe('openai')
  // Sol is OpenAI's balanced default: everyday debugging runs on it at the engine's effort.
  const everyday = route('find the root cause of the race condition in the job queue', { ...p.options, repo: false }, NO_REPO, null, NOW)
  expect(everyday.model).toBe('gpt-6.2-sol')
  // The default-model sentence is a note of its own, not a reason in the summary row.
  expect(everyday.warnings.join(' ')).toContain('default for OpenAI')
  expect(everyday.reasons.join(' ')).not.toContain('default for OpenAI')
  // Security, and work at xhigh or above, goes to the strongest: 6.3 Astra.
  const hard = route('find the root cause of the race condition in the job queue', { ...p.options, effort: 'xhigh', repo: false }, NO_REPO, null, NOW)
  expect(route('security audit of the payment service for vulnerabilities', { ...p.options, repo: false }, NO_REPO, null, NOW).model).toBe('gpt-6.3-astra')
  expect(hard.model).toBe('gpt-6.3-astra')
  expect(hard.effort).toBe('xhigh')
  expect(hard.tool).toBe('codex')
  expect(hard.calibration).toMatchObject({ reaches: true })
  expect(render(hard, 'args')).toBe('-m gpt-6.3-astra -c model_reasoning_effort=xhigh')
  expect(hard.start).toBe('codex -m gpt-6.3-astra -c model_reasoning_effort=xhigh')
  expect(hard.estimate.requests).toBeNull()
  expect(hard.estimate.basis).toContain('at API prices (OpenAI')
  // A smaller need is met by a cheaper model: Sol, not Astra.
  const doc = route('find where the retry helper is used', { ...p.options, repo: false }, NO_REPO, null, NOW)
  expect(doc.model).toBe('gpt-6.2-sol')
  expect(render(doc, 'text')).toContain('GPT-6.2 Sol')
  // Fable has no OpenAI counterpart: the need is worked out without it.
  const top = route('design the architecture for the new multi-region event platform end to end', { ...p.options, floor: 'opus' }, NO_REPO, null, NOW)
  expect(top.tier).not.toBe('fable')
})

test('OpenAI: floors by OpenAI names, no environment format, switching back to Claude', () => {
  const p = parseArgs(['route', '--provider', 'openai', '--floor', 'sol', 'rename a variable'])
  expect(p.command === 'route' && p.options.floor).toBe('sonnet')
  expect(parseArgs(['route', '--floor', 'gpt-6.3-astra', 'x'])).toMatchObject({ options: { floor: 'opus' } })
  expect(parseArgs(['route', '--floor', 'neon', 'x'])).toMatchObject({ options: { floor: 'sonnet' } })
  const o = { ...DEFAULT_OPTIONS, floor: 'sonnet' as const, repo: false, vendor: 'openai' as const }
  const r = route('rename the variable count to total in utils', o, NO_REPO, null, NOW)
  // The floor is a role: Sol or above, never Luna or Terra.
  expect(['gpt-6.2-sol', 'gpt-6.3-astra']).toContain(r.model)
  expect(parseArgs(['route', '--provider', 'openai', '--format', 'env', 'x']).command).toBe('error')
  const back = parseArgs(['route', '--provider', 'openai', '--provider', 'anthropic', 'x'])
  expect(back.command === 'route' && back.options.vendor).toBe('claude')
  expect(parseArgs(['route', '--floor', 'gpt', 'x']).command).toBe('error')
})

test('recorded outcomes move the pick: a failing model is skipped, a proven cheaper one is taken', () => {
  const o = { ...DEFAULT_OPTIONS, repo: false, vendor: 'openai' as const, effort: 'xhigh' as const }
  const task = 'find the root cause of the race condition in the job queue'
  let out = null as ReturnType<typeof applyRecord> | null
  for (let i = 0; i < 12; i++) out = applyRecord(out, { provider: 'openai', model: 'gpt-6.3-astra', effort: 'xhigh', category: 'debugging', outcome: 'failure' })
  const r = route(task, o, NO_REPO, null, NOW, out)
  expect(r.model).not.toBe('gpt-6.3-astra')
  expect(r.reasons.join(' ')).toContain('skipped GPT-6.3 Astra xhigh')
  // Hard coding (xhigh): 6.2 Sol at xhigh is below the prior, until it proves itself.
  const coding = 'add a retry with backoff to the http client'
  expect(route(coding, o, NO_REPO, null, NOW).model).toBe('gpt-6.3-astra')
  let good = null as ReturnType<typeof applyRecord> | null
  for (let i = 0; i < 30; i++) good = applyRecord(good, { provider: 'openai', model: 'gpt-6.2-sol', effort: 'xhigh', category: 'coding', outcome: 'success' })
  const learned = route(coding, o, NO_REPO, null, NOW, good)
  expect(learned.model).toBe('gpt-6.2-sol')
  expect(learned.calibration!.evidence).toContain('recorded results (local)')
})

test('record: arguments are checked against the provider tables', () => {
  expect(parseArgs(['record', '--provider', 'openai', '--model', 'gpt-6.2-sol', '--effort', 'high', '--category', 'coding', 'success'])).toMatchObject({ command: 'record', record: { provider: 'openai', model: 'gpt-6.2-sol', outcome: 'success' } })
  expect(parseArgs(['record', '--provider', 'openai', '--model', 'gpt-9', '--effort', 'high', '--category', 'coding', 'success']).command).toBe('error')
  expect(parseArgs(['record', '--provider', 'mistral', '--model', 'mistral-large-4', '--effort', 'max', '--category', 'coding', 'success']).command).toBe('error')
  expect(parseArgs(['record', '--provider', 'openai', '--model', 'gpt-6.2-sol', '--effort', 'high', '--category', 'coding']).command).toBe('error')
  expect(parseArgs(['record', '--provider', 'openai', '--model', 'gpt-6.2-sol', '--effort', 'high', '--category', 'poetry', 'success']).command).toBe('error')
  expect(parseArgs(['record', 'whatever']).command).toBe('error')
  // The tool, for the per-tool log.
  expect(parseArgs(['record', '--provider', 'google', '--model', 'gemini-4-neon', '--effort', 'high', '--category', 'coding', '--tool', 'gemini-cli', 'success'])).toMatchObject({ command: 'record', record: { provider: 'google', tool: 'gemini-cli' } })
  expect(parseArgs(['record', '--provider', 'google', '--model', 'gemini-4-neon', '--effort', 'high', '--category', 'coding', '--tool', 'vim', 'success']).command).toBe('error')
})

const TASK = 'add a retry with backoff to the http client'
const opts = (argv: string[]) => {
  const p = parseArgs(['route', '--no-repo', ...argv, TASK])
  if (p.command !== 'route') throw new Error(JSON.stringify(p))
  return p.options
}

test('tools: each one gets its own documented flags', () => {
  const run = (argv: string[]) => route(TASK, opts(argv), NO_REPO, null, NOW)
  const agy = run(['--tool', 'agy'])
  expect(agy.vendor).toBe('google')
  expect(agy.start).toMatch(/^agy --model gemini-[a-z0-9.-]+ --effort (low|medium|high|xhigh)$/)
  const copilot = run(['--tool', 'copilot'])
  // Copilot names Claude models with a dot.
  expect(copilot.start).toMatch(/^copilot --model=claude-(haiku|sonnet|opus)-5\.5 --effort=(low|medium|high|xhigh|max)$/)
  const copilotOpenai = run(['--tool', 'copilot', '--provider', 'openai'])
  expect(['gpt-6-luna', 'gpt-6.1-terra', 'gpt-6.2-sol']).toContain(copilotOpenai.model)
  const aider = run(['--tool', 'aider', '--provider', 'openai'])
  expect(aider.start).toMatch(/^aider --model openai\/gpt-6[a-z0-9.-]+ --reasoning-effort (low|medium|high)$/)
  const aiderX = run(['--tool', 'aider', '--provider', 'xai'])
  expect(aiderX.start).toMatch(/^aider --model xai\/grok-4\.7 --reasoning-effort (low|medium|high) --no-check-model-accepts-settings$/)
  const cline = run(['--tool', 'cline', '--provider', 'google'])
  expect(cline.start).toMatch(/^cline -P gemini -m gemini-[a-z0-9.-]+ --thinking (low|medium|high|xhigh)$/)
  const clineClaude = run(['--tool', 'cline'])
  expect(clineClaude.start).toMatch(/^cline -P anthropic -m claude-[a-z0-9-]+ --thinking (low|medium|high|xhigh)$/)
  const kiro = run(['--tool', 'kiro', '--provider', 'xai'])
  expect(kiro.start).toMatch(/^kiro-cli chat --model grok-4\.7 --effort (low|medium|high|xhigh)$/)
  expect(kiro.warnings.join(' ')).toContain('--list-models')
  const opencode = run(['--tool', 'opencode', '--provider', 'openai'])
  expect(opencode.start).toMatch(/^opencode --model openai\/gpt-6[a-z0-9.-]+#(low|medium|high|xhigh)$/)
  expect(render(opencode, 'args')).toBe(opencode.start!.replace(/^opencode /, ''))
})

test('tools: environment and settings formats where the tool documents them, errors where not', () => {
  const copilot = route(TASK, opts(['--tool', 'copilot']), NO_REPO, null, NOW)
  const cfg = render(copilot, 'config')
  expect(cfg).toContain('settings.json')
  expect(JSON.parse(cfg.split('\n').slice(1).join('\n'))).toEqual({ model: copilot.model, effortLevel: copilot.effort })
  expect(render(copilot, 'env')).toBe(`COPILOT_MODEL=${copilot.model}`)
  const aider = route(TASK, opts(['--tool', 'aider']), NO_REPO, null, NOW)
  expect(render(aider, 'env')).toBe(`AIDER_MODEL=${aider.model}\nAIDER_REASONING_EFFORT=${aider.effort}`)
  const codex = route(TASK, opts(['--tool', 'codex']), NO_REPO, null, NOW)
  expect(render(codex, 'config')).toContain(`model_reasoning_effort = "${codex.effort}"`)
  // agy's settings file saves the model by its documented label; only Neon's label carries the level,
  // so for the others the answer says to pass the effort as a flag.
  const agy = route(TASK, opts(['--tool', 'agy']), NO_REPO, null, NOW)
  const agyCfg = render(agy, 'config')
  expect(JSON.parse(agyCfg.split('\n').slice(1).join('\n'))).toEqual({ model: agyLabel(agy.model!, agy.effort) })
  if (agy.model !== 'gemini-4-neon') expect(agyCfg).toContain('--effort')
  const cfgOf = (m: string, e: 'low' | 'medium' | 'high' | 'xhigh' | 'max') => TOOLS.agy.config!('google', m, e)
  expect(cfgOf('gemini-4-neon', 'xhigh')).toEqual({ file: '~/.gemini/antigravity-cli/settings.json', text: '{"model":"Gemini 4 Neon (Extra)"}', complete: true })
  expect(cfgOf('gemini-4-neon', 'low').text).toBe('{"model":"Gemini 4 Neon (Low)"}')
  expect(cfgOf('gemini-4-neon', 'medium').text).toBe('{"model":"Gemini 4 Neon (Medium)"}')
  expect(cfgOf('gemini-4-neon', 'high').text).toBe('{"model":"Gemini 4 Neon (High)"}')
  expect(cfgOf('gemini-4-carbon', 'high')).toMatchObject({ text: '{"model":"Gemini 4 Carbon"}', complete: false })
  expect(cfgOf('gemini-4-hydrogen', 'low').text).toBe('{"model":"Gemini 4 Hydrogen"}')
  expect(cfgOf('gemini-3.8-flash', 'low').text).toBe('{"model":"Gemini 3.8 Flash"}')
  // No documented label: the id, as before.
  expect(agyLabel('gemini-9-new', 'high')).toBeNull()
  expect(cfgOf('gemini-9-new', 'high')).toMatchObject({ text: '{"model":"gemini-9-new"}', complete: false })
  expect(parseArgs(['route', '--tool', 'cline', '--format', 'env', 'x']).command).toBe('error')
  expect(parseArgs(['route', '--tool', 'kiro', '--format', 'config', 'x']).command).toBe('error')
  expect(parseArgs(['route', '--tool', 'agy', '--provider', 'openai', 'x']).command).toBe('error')
  expect(parseArgs(['route', '--tool', 'codex', '--provider', 'anthropic', 'x']).command).toBe('error')
  expect(parseArgs(['route', '--tool', 'copilot', '--provider', 'bedrock', 'x']).command).toBe('error')
  expect(parseArgs(['route', '--tool', 'nano', 'x']).command).toBe('error')
  expect(toolFor({ tool: null, vendor: 'openai' })).toBe('codex')
  expect(toolFor({ tool: null, vendor: 'mistral' })).toBe('opencode')
})

test('tools: an effort the tool cannot take becomes the next one up, and Claude models the tool lacks are skipped', () => {
  expect(toolEffort(TOOLS.aider, 'xhigh')).toBe('high')
  expect(toolEffort(TOOLS.cline, 'max')).toBe('xhigh')
  expect(toolEffort(TOOLS.cline, 'medium')).toBe('medium')
  // Copilot has no Fable: even with Fable included, the pick is a model it offers.
  const r = route('design the architecture for the new multi-region event platform end to end', { ...opts(['--tool', 'copilot', '--fable', 'included']) }, NO_REPO, null, NOW)
  expect(r.model).not.toContain('fable')
  expect(toolModelId(TOOLS.copilot, 'anthropic', 'claude-fable-5-2')).toBeNull()
  expect(toolModelId(TOOLS.copilot, 'anthropic', 'claude-opus-5-5')).toBe('claude-opus-5.5')
  expect(floorOf('carbon')).toBe('opus')
  expect(floorOf('nope')).toBeNull()
})

test('providers with no score that reaches the need: the strongest model, and a note saying so', () => {
  const r = route(TASK, opts(['--provider', 'deepseek']), NO_REPO, null, NOW)
  expect(r.model).toBe('deepseek/deepseek-flash')
  expect(r.calibration!.reaches).toBe(false)
  expect(r.warnings.join(' ')).toContain('no DeepSeek model is expected to reach')
  expect(r.start).toMatch(/^opencode --model deepseek\/deepseek-flash#/)
})

test('verdict: one model id, one vs another, or nothing', () => {
  expect(parseArgs(['verdict'])).toEqual({ command: 'verdict', model: null, vs: null })
  expect(parseArgs(['verdict', 'gpt-6.1-terra'])).toEqual({ command: 'verdict', model: 'gpt-6.1-terra', vs: null })
  expect(parseArgs(['verdict', 'claude-opus-5-5', 'vs', 'claude-opus-5'])).toEqual({ command: 'verdict', model: 'claude-opus-5-5', vs: 'claude-opus-5' })
  expect(parseArgs(['verdict', 'a', 'b']).command).toBe('error')
  expect(parseArgs(['verdict', 'a', 'vs']).command).toBe('error')
  expect(parseArgs(['verdict', 'a', 'vs', 'rm -rf /']).command).toBe('error')
  expect(parseArgs(['verdict', 'a', 'vs', 'b', 'c']).command).toBe('error')
  expect(parseArgs(['verdict', 'rm -rf /']).command).toBe('error')
})

test('week and receipt: a tool to narrow to, and how many receipts', () => {
  expect(parseArgs(['week'])).toEqual({ command: 'week', tool: null })
  expect(parseArgs(['week', '--tool', 'gemini-cli'])).toEqual({ command: 'week', tool: 'gemini-cli' })
  expect(parseArgs(['week', 'last', '--tool', 'proxy'])).toEqual({ command: 'week', tool: 'proxy', last: true })
  expect(parseArgs(['week', 'lsat'])).toMatchObject({ command: 'error', message: 'week takes last and --tool <tool>, not "lsat"' })
  expect(parseArgs(['receipt'])).toEqual({ command: 'receipt', tool: null, count: 3 })
  expect(parseArgs(['receipt', '5', '--tool', 'proxy'])).toEqual({ command: 'receipt', tool: 'proxy', count: 5 })
  expect(parseArgs(['week', '--tool', 'claude']).command).toBe('error')
  expect(parseArgs(['week', '5']).command).toBe('error')
  expect(parseArgs(['receipt', '0']).command).toBe('error')
})

test('route --second-opinion: asked of the provider\'s small model; its kind of work is picked for', () => {
  const parse = parseArgs
  const pick = route
  const D = DEFAULT_OPTIONS
  const p = parse(['route', '--second-opinion', 'x'])
  expect(p.command === 'route' && p.options.secondOpinion).toBe(true)
  const unsure = 'the thing with the export page from yesterday needs another look please, our partner mentioned it twice already'
  expect(routeOpinionAsk(unsure, D)).toBeNull()
  const a = routeOpinionAsk(unsure, { ...D, secondOpinion: true })!
  expect(a.provider).toBe('anthropic')
  expect(a.ask.model).toBe('claude-haiku-5-5')
  expect(a.ask.prompt).toContain('export page')
  expect(routeOpinionAsk(unsure, { ...D, secondOpinion: true, vendor: 'openai' })!.ask.model).toBe('gpt-6-luna')
  // Too few words, or an override typed: not asked.
  expect(routeOpinionAsk('add a dark mode toggle to the settings page', { ...D, secondOpinion: true })).not.toBeNull()
  expect(routeOpinionAsk('fix it', { ...D, secondOpinion: true })).toBeNull()
  expect(routeOpinionAsk(`m:opus ${unsure}`, { ...D, secondOpinion: true })).toBeNull()
  // The opinion's kind of work and care are applied as in Claude Code.
  const repo = { name: 'app', files: null, teamRules: null }
  const plain = pick(unsure, D, repo, null, Date.parse('2026-12-12T12:00:00Z'))
  const told = pick(unsure, D, repo, null, Date.parse('2026-12-12T12:00:00Z'), null, { opinion: { category: 'debugging', sensitive: false } })
  expect(told.category).toBe('debugging')
  expect(plain.category).not.toBe('debugging')
})

test('modelmancer fit, export, forget and route --stretch parse as /mancer has them', () => {
  expect(parseArgs(['fit'])).toEqual({ command: 'fit', tool: null })
  expect(parseArgs(['fit', '--tool', 'proxy'])).toEqual({ command: 'fit', tool: 'proxy' })
  expect(parseArgs(['fit', '--tool', 'route']).command).toBe('error')
  expect(parseArgs(['export'])).toEqual({ command: 'export' })
  expect(parseArgs(['forget'])).toEqual({ command: 'forget' })
  expect(parseArgs(['forget', 'all']).command).toBe('error')
  const r = parseArgs(['route', '--stretch', 'on', 'x'])
  expect(r.command === 'route' && r.options.stretch).toBe('on')
  expect(parseArgs(['route', '--stretch', 'sometimes', 'x']).command).toBe('error')
})

test('modelmancer mode: on, observe or off for OpenCode and Gemini CLI, kept in mode.json; a set variable still wins', () => {
  expect(parseArgs(['on'])).toEqual({ command: 'mode', mode: 'on' })
  expect(parseArgs(['observe'])).toEqual({ command: 'mode', mode: 'observe' })
  expect(parseArgs(['off'])).toEqual({ command: 'mode', mode: 'off' })
  expect(parseArgs(['mode'])).toEqual({ command: 'mode', mode: null })
  expect(parseArgs(['mode', 'on'])).toEqual({ command: 'mode', mode: 'on' })
  expect(parseArgs(['mode', 'onn'])).toMatchObject({ command: 'error', topic: 'mode' })
  expect(parseArgs(['mode', 'on', 'now'])).toMatchObject({ command: 'error', topic: 'mode' })
  // "on" with more words is not the short form: no task is ever read as a mode.
  expect(parseArgs(['on', 'it'])).toMatchObject({ command: 'error' })
  expect(modeText('on', true)).toMatch(/^ModelMancer is on in OpenCode and Gemini CLI from their next session: it picks the model and effort for each task\. /)
  expect(modeText('on', true)).toContain('Claude Code has its own: /mancer on.')
  expect(modeText(null, false)).toMatch(/^No mode chosen yet: OpenCode and Gemini CLI watch/)
  expect(modeText('off', false, 'on')).toContain('MODELMANCER_MODE=on is set here, so tools started from this shell use on.')
  expect(envWithMode({ HOME: '/h' }, 'on')).toEqual({ HOME: '/h', MODELMANCER_MODE: 'on' })
  expect(envWithMode({ MODELMANCER_MODE: 'observe' }, 'on')).toEqual({ MODELMANCER_MODE: 'observe' })
  expect(envWithMode({ MODELMANCER_MODE: '' }, 'off')).toEqual({ MODELMANCER_MODE: 'off' })
  expect(envWithMode({}, null)).toEqual({})
})
