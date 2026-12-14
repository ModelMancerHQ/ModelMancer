import { expect, test } from 'claude-code/testing'
import { policyHolder, loadAddon } from '../adapters/addon'
import { costAt, currentPick, notesFor, onFileChanged, teamPick, teamPolicyFrom, withPolicy, finishedRecords, finishOpen, hash, helperPick, nearestEffort, newConversation, onCommand, onHelper, onManualModel, onUsage, onUserText, pickLine, pickTask, type Settings } from '../adapters/engine'
import { PROVIDER_TABLES, type ProviderId } from '../core/providers'

// Invented prompts only.
const NOW = Date.parse('2026-12-13T12:00:00Z')
const base = (provider: ProviderId, over: Partial<Settings> = {}): Settings => ({ tool: 'opencode', provider, mode: 'on', floor: 'haiku', effort: null, fable: 'credits', repo: { name: 'app', files: null, teamRules: null }, outcomes: null, only: null, ...over })
const DEBUG = 'find the root cause of the race condition in the job queue'

test('each provider is picked from its own table, with its own model ids and efforts', () => {
  for (const p of ['anthropic', 'openai', 'google', 'xai', 'mistral', 'deepseek', 'qwen'] as ProviderId[]) {
    const pick = pickTask(DEBUG, base(p), NOW)!
    expect(pick.provider).toBe(p)
    const m = PROVIDER_TABLES[p].models.find((x) => x.id === pick.model)
    expect(m).toBeDefined()
    expect(m!.efforts.includes(pick.effort)).toBe(true)
    expect(pick.category).toBe('debugging')
  }
  // Gemini thinking levels stop at xhigh; a Gemini pick never asks for max.
  expect(pickTask('redesign the whole payment architecture across services', base('google'), NOW)!.effort).not.toBe('max')
})

test('per task: a new task gets a pick, an approval keeps it, a tool turn keeps it', () => {
  const st = base('openai')
  const s1 = onUserText(newConversation('openai'), 'fix the typo in the README heading', st, NOW)
  expect(s1.newTask).toBe(true)
  expect(s1.pick!.model).toMatch(/^gpt-6/)
  const s2 = onUserText(s1.conversation, 'yes, go ahead', st, NOW + 1)
  expect(s2.newTask).toBe(false)
  expect(s2.pick).toEqual(s1.pick)
  expect(s2.conversation.task!.signals.approved).toBe(true)
  const s3 = onUserText(s2.conversation, null, st, NOW + 2)
  expect(s3.pick).toEqual(s1.pick)
  const s4 = onUserText(s3.conversation, DEBUG, st, NOW + 3)
  expect(s4.newTask).toBe(true)
  expect(s4.finished!.outcome).toBe('good')
  // The same words resent (a retry) are not read twice.
  expect(onUserText(s4.conversation, DEBUG, st, NOW + 4).newTask).toBe(false)
  // No text is kept, only a short hash.
  expect(JSON.stringify(s4.conversation)).not.toContain('race condition')
  expect(s4.conversation.lastHash).toBe(hash(DEBUG))
})

test('overrides: m:opus pins the provider\'s own strongest role and counts as an escalation; m:off leaves the tool alone', () => {
  const st = base('google')
  const s1 = onUserText(newConversation('google'), 'fix the typo in the README heading', st, NOW)
  const s2 = onUserText(s1.conversation, 'm:opus', st, NOW + 1)
  expect(s2.pick!.model).toBe('gemini-4-carbon')
  expect(s2.conversation.task!.escalations).toBe(1)
  const s3 = onUserText(s2.conversation, 'm:max', st, NOW + 2)
  // Carbon takes low to high: max becomes the nearest it accepts.
  expect(s3.pick!.effort).toBe('high')
  expect(onUserText(s3.conversation, 'm:off', st, NOW + 3).pick).toBeNull()
  expect(onUserText(s3.conversation, 'm:auto', st, NOW + 3).pick!.model).toBe(s1.pick!.model)
})

test('outcomes: the person\'s words, m:good / m:bad, commits, tests and reverts are signals', () => {
  const st = base('deepseek')
  let c = onUserText(newConversation('deepseek'), DEBUG, st, NOW).conversation
  c = onCommand(c, 'npm test', false)
  expect(c.task!.signals.checksPassedAtEnd).toBe(true)
  c = onCommand(c, 'git commit -m "fix"', false)
  expect(c.task!.signals.committed).toBe(true)
  c = onUserText(c, 'm:bad too weak', st, NOW + 1).conversation
  expect(c.task!.signals.feedback).toBe('down')
  expect(finishOpen(c).finished!.outcome).toBe('bad')
  let d = onUserText(newConversation('deepseek'), DEBUG, st, NOW).conversation
  d = onUserText(d, 'that\'s wrong, still failing', st, NOW + 1).conversation
  d = onUserText(d, 'no, revert that', st, NOW + 2).conversation
  expect(d.task!.signals.reverted).toBe(true)
  expect(finishOpen(d).finished!.outcome).toBe('bad')
})

test('usage is priced at the provider\'s own list prices for the model that served it', () => {
  const st = base('openai')
  let c = onUserText(newConversation('openai'), DEBUG, st, NOW).conversation
  c = onUsage(c, 'gpt-6.2-sol', { input: 1_000_000, output: 0, cacheRead: 0, cacheWrite: 0 })
  expect(Math.abs(c.task!.usage.usd - 2) < 1e-9).toBe(true)
  expect(c.task!.usage.requests).toBe(1)
  expect(Math.abs(costAt('google', 'gemini-4-neon', { input: 0, output: 1_000_000, cacheRead: 0, cacheWrite: 0 }) - 15) < 1e-9).toBe(true)
  expect(costAt('google', 'not-a-model', { input: 5, output: 5, cacheRead: 0, cacheWrite: 0 })).toBe(0)
})

test('finished tasks: a receipt tagged with tool and provider; an outcome record only when it can teach', () => {
  const st = base('google', { tool: 'gemini-cli' })
  let c = onUserText(newConversation('google'), DEBUG, st, NOW).conversation
  for (let i = 0; i < 10; i++) c = onUsage(c, c.pick!.model, { input: 1000, output: 100, cacheRead: 0, cacheWrite: 0 })
  c = onUserText(c, 'perfect, thanks', st, NOW + 1).conversation
  const { finished } = finishOpen(c)
  const { receipt, record } = finishedRecords(finished!, st, NOW + 2)
  expect(receipt).toMatchObject({ tool: 'gemini-cli', provider: 'google', outcome: 'good', category: 'debugging' })
  expect(receipt!.chosen).toBe(`${c.pick!.model} ${c.pick!.effort}`)
  expect(record).toMatchObject({ tool: 'gemini-cli', provider: 'google', model: c.pick!.model, effort: c.pick!.effort, category: 'debugging', outcome: 'success' })
  expect(JSON.stringify(receipt)).not.toContain('race condition')
  // Unknown outcome: a receipt, no record. A short turn that went well: no record. One that went badly: a record.
  let u = onUserText(newConversation('google'), DEBUG, st, NOW).conversation
  for (let i = 0; i < 10; i++) u = onUsage(u, u.pick!.model, null)
  expect(finishedRecords(finishOpen(u).finished!, st, NOW).record).toBeNull()
  let s = onUserText(newConversation('google'), DEBUG, st, NOW).conversation
  s = onUsage(s, s.pick!.model, null)
  expect(finishedRecords(finishOpen(onUserText(s, 'great', st, NOW).conversation).finished!, st, NOW).record).toBeNull()
  expect(finishedRecords(finishOpen(onUserText(s, 'm:bad', st, NOW).conversation).finished!, st, NOW).record!.outcome).toBe('failure')
  // Nothing used: no receipt.
  expect(finishedRecords(finishOpen(onUserText(newConversation('google'), DEBUG, st, NOW).conversation).finished!, st, NOW).receipt).toBeNull()
})

test('escalations: the person switching to a stronger model mid-task teaches an escalation', () => {
  const st = base('openai')
  let c = onUserText(newConversation('openai'), 'fix the typo in the README heading', st, NOW).conversation
  c = onManualModel(c, 'gpt-6.3-astra')
  expect(c.task!.escalations).toBe(1)
  expect(onManualModel(c, 'gpt-6-luna').task!.escalations).toBe(1)
  for (let i = 0; i < 10; i++) c = onUsage(c, 'gpt-6.3-astra', null)
  expect(finishedRecords(finishOpen(c).finished!, st, NOW).record!.outcome).toBe('escalation')
  expect(onHelper(c).task!.helpers).toBe(1)
})

test('helpers get their own pick from the brief, from the session provider\'s table', () => {
  const read = helperPick('Search the codebase for every use of the session cookie and list the files', 'gpt-6.3-astra', base('openai'))!
  expect(read.provider).toBe('openai')
  expect(read.model).toMatch(/^gpt-6/)
  const claude = helperPick('Search the codebase for every use of the session cookie and list the files', null, base('anthropic'))!
  expect(claude.model).toMatch(/^claude-/)
  // Only the models the tool offers.
  const only = helperPick('Search the codebase for every use of the session cookie and list the files', null, base('google', { only: ['gemini-4-neon'] }))!
  expect(only.model).toBe('gemini-4-neon')
})

test('the tool\'s offer narrows the pick; nearest effort never goes lower when it can help it', () => {
  const p = pickTask(DEBUG, base('openai', { only: ['gpt-6-luna'] }), NOW)!
  expect(p.model).toBe('gpt-6-luna')
  expect(nearestEffort(['low', 'high', 'max'], 'medium')).toBe('high')
  expect(nearestEffort(['low', 'medium'], 'xhigh')).toBe('medium')
  expect(pickLine(p, true)).toMatch(/^ModelMancer \(watching only\): would use GPT-6 Luna/)
})

// ---------------------------------------------------------------------------------------------
// Team rules from an add-on (adapters/addon.ts): core/policy.ts's TeamPolicy, floors that only add care.

test('team policy: path rules raise the provider\'s own model and effort for files the task changed; never lower', () => {
  const policy = teamPolicyFrom({ version: 1, rules: [{ path: 'payments/**', model: 'opus', effort: 'xhigh' }], effortFloor: { 'small-edit': 'high' } })!
  expect(policy).not.toBeNull()
  const st = base('openai', { policy })
  let c = onUserText(newConversation('openai'), 'fix the typo in the README heading', st, NOW).conversation
  // The kind-of-work floor applies at once.
  expect(['high', 'xhigh', 'max']).toContain(currentPick(c, st)!.effort)
  // A file under payments/ raises the model to OpenAI's opus-role model.
  c = onFileChanged(c, '/work/app/payments/charge.ts', '/work/app')
  expect(c.task!.files).toEqual(['payments/charge.ts'])
  const p = currentPick(c, st)!
  expect(p.model).toBe('gpt-6.3-astra')
  expect(['xhigh', 'max']).toContain(p.effort)
  expect(p.reasons[0]).toBe('team rule payments/**')
  // Without the policy, the same conversation picks as before.
  expect(currentPick(c, base('openai'))!.model).toBe(onUserText(newConversation('openai'), 'fix the typo in the README heading', base('openai'), NOW).pick!.model)
  // A pick already above every floor is unchanged.
  const high = withPolicy({ ...p, effort: 'max' }, ['payments/x.ts'], st)
  expect(high.effort).toBe('max')
  // Gemini: the strongest Google role stands in for a Fable floor.
  const g = base('google', { policy: teamPolicyFrom({ version: 1, rules: [{ path: '**', model: 'fable' }] }) })
  const gc = onFileChanged(onUserText(newConversation('google'), 'fix the typo in the README heading', g, NOW).conversation, 'a.ts')
  expect(currentPick(gc, g)!.model).toBe('gemini-4-carbon')
  // Malformed policies are refused whole.
  expect(teamPolicyFrom({ version: 1, rules: [{ path: '../x', model: 'opus' }] })).toBeNull()
  expect(teamPolicyFrom({ version: 2, rules: [] })).toBeNull()
})

test('add-on plug-in point: setTeamRules validates, keeps a copy in memory, null clears; loading never throws', async () => {
  const h = policyHolder()
  const api = h.api('proxy')
  expect(api.setTeamRules({ rules: { version: 1, rules: [], effortFloor: { security: 'high' } } })).toEqual({ accepted: true })
  expect(h.get()!.effortFloor!.security).toBe('high')
  expect(api.setTeamRules({ rules: { version: 1, rules: [], extra: 1 } })).toEqual({ accepted: false })
  expect(h.get()).not.toBeNull()
  expect(api.setTeamRules({ rules: null })).toEqual({ accepted: true })
  expect(h.get()).toBeNull()
  let seen = ''
  expect(await loadAddon({ MODELMANCER_ADDON: '/opt/team/addon.mjs' }, h, 'opencode', async (spec) => ((seen = spec), { default: (a: any) => a.setTeamRules({ rules: { version: 1, rules: [{ path: 'infra/**', effort: 'high' }] } }) }))).toBe(true)
  expect(seen).toBe('file:///opt/team/addon.mjs')
  expect(h.get()!.rules[0]!.path).toBe('infra/**')
  expect(await loadAddon({}, h, 'proxy', async () => ({}))).toBe(false)
  expect(await loadAddon({ MODELMANCER_ADDON: 'x' }, h, 'proxy', async () => { throw new Error('missing') })).toBe(false)
})

// ---------------------------------------------------------------------------------------------
// The team's model per kind of work (TeamPolicy.modelFor) in the other tools: the rules of
// core/session.ts planTask and applied, for the maker of the session's provider.

const CODING = 'add a dark mode toggle to the settings page'
const teamFor = (modelFor: Record<string, Record<string, string>>, more: Record<string, unknown> = {}) => teamPolicyFrom({ version: 1, rules: [], modelFor, ...more })!

test('team model: replaces the own pick for that kind of work, from the entry of the session provider\'s maker', () => {
  const policy = teamFor({ coding: { openai: 'gpt-6.1-terra', google: 'gemini-4-hydrogen', anthropic: 'claude-haiku-5-5' } })
  for (const [provider, id] of [['openai', 'gpt-6.1-terra'], ['google', 'gemini-4-hydrogen'], ['anthropic', 'claude-haiku-5-5']] as [ProviderId, string][]) {
    const st = base(provider, { policy })
    const r = onUserText(newConversation(provider), CODING, st, NOW)
    expect(r.pick!.category).toBe('coding')
    expect(r.pick!.model).toBe(id)
    expect(r.pick!.teamModel).toBe(id)
    expect(r.pick!.reasons[0]).toBe("team's model for coding")
    expect(PROVIDER_TABLES[provider].models.find((m) => m.id === id)!.efforts).toContain(r.pick!.effort)
    // The task records what it runs on, for its receipt.
    expect(r.conversation.task!.team).toEqual({ model: id, effort: r.pick!.effort })
    // Without the policy: the own pick, no team model.
    const own = onUserText(newConversation(provider), CODING, base(provider), NOW)
    expect(own.pick!.teamModel).toBeUndefined()
    expect(own.conversation.task!.team).toBeUndefined()
  }
  // A maker the policy has no entry for keeps the own pick.
  const x = base('xai', { policy })
  expect(onUserText(newConversation('xai'), CODING, x, NOW).pick!.teamModel).toBeUndefined()
  // Another kind of work keeps the own pick.
  expect(onUserText(newConversation('openai'), 'fix the typo in the README heading', base('openai', { policy }), NOW).pick!.teamModel).toBeUndefined()
})

test('team model: never for the safety-floor kinds of work, whatever the policy says', () => {
  expect(teamPolicyFrom({ version: 1, rules: [], modelFor: { debugging: { openai: 'gpt-6-luna' } } })).toBeNull()
  expect(teamPolicyFrom({ version: 1, rules: [], modelFor: { security: { google: 'gemini-3.8-flash' } } })).toBeNull()
  // Even a policy that slipped past validation: teamModelFor refuses those kinds again.
  const forced = { version: 1 as const, rules: [], modelFor: { debugging: { openai: 'gpt-6-luna' }, security: { openai: 'gpt-6-luna' }, architecture: { openai: 'gpt-6-luna' } } }
  const st = base('openai', { policy: forced as any })
  const p = onUserText(newConversation('openai'), DEBUG, st, NOW).pick!
  expect(p.category).toBe('debugging')
  expect(p.teamModel).toBeUndefined()
  expect(p.model).not.toBe('gpt-6-luna')
  expect(teamPick(p, st)).toBeNull()
  expect(teamPick({ ...p, category: 'security' }, st)).toBeNull()
  expect(teamPick({ ...p, category: 'architecture' }, st)).toBeNull()
})

test('team model: path rules, effort floors and risky files still raise the pick above it', () => {
  const st = base('openai', { policy: teamFor({ coding: { openai: 'gpt-6-luna' } }, { rules: [{ path: 'payments/**', model: 'opus' }], effortFloor: { coding: 'xhigh' } }) })
  let c = onUserText(newConversation('openai'), CODING, st, NOW).conversation
  let p = currentPick(c, st)!
  // The effort floor raises the effort on the team's model; it is still the team's model.
  expect(p.model).toBe('gpt-6-luna')
  expect(p.teamModel).toBe('gpt-6-luna')
  expect(['xhigh', 'max']).toContain(p.effort)
  // A changed file under a team path rule raises the model above the team's.
  c = onFileChanged(c, 'payments/charge.ts')
  p = currentPick(c, st)!
  expect(p.model).toBe('gpt-6.3-astra')
  expect(p.teamModel).toBeUndefined()
  // Risky work: never a weaker role than the own pick.
  const risky = 'implement the export button on the invoices page'
  const own = onUserText(newConversation('openai'), risky, base('openai'), NOW).pick!
  expect(own.risky).toBe(true)
  const weak = base('openai', { policy: teamFor({ [own.category]: { openai: 'gpt-6-luna' } }) })
  const rp = onUserText(newConversation('openai'), risky, weak, NOW).pick!
  expect(rp.teamModel).toBeUndefined()
  expect(rp.model).toBe(own.model)
  // A team rule marking a changed file critical makes the work risky too.
  const crit = base('openai', { policy: teamFor({ coding: { openai: 'gpt-6-luna' } }, { rules: [{ path: 'auth/**', risk: 'critical' }] }) })
  let cc = onUserText(newConversation('openai'), CODING, crit, NOW).conversation
  const ownCoding = onUserText(newConversation('openai'), CODING, base('openai'), NOW).pick!
  expect(currentPick(cc, crit)!.teamModel).toBe('gpt-6-luna')
  cc = onFileChanged(cc, 'auth/session.ts')
  expect(currentPick(cc, crit)!.teamModel).toBeUndefined()
  expect(currentPick(cc, crit)!.model).toBe(ownCoding.model)
})

test('team model: the person\'s own choice comes first (m: pins, the floor setting, an explicit higher effort)', () => {
  const policy = teamFor({ coding: { openai: 'gpt-6-luna' } })
  const st = base('openai', { policy })
  // m:opus replaces the team's model.
  const pin = onUserText(newConversation('openai'), `m:opus ${CODING}`, st, NOW)
  expect(pin.pick!.model).toBe('gpt-6.3-astra')
  expect(pin.pick!.teamModel).toBeUndefined()
  expect(pin.conversation.task!.team).toBeUndefined()
  // m:high sets the effort on the team's model.
  const eff = onUserText(newConversation('openai'), `m:high ${CODING}`, st, NOW).pick!
  expect(eff.model).toBe('gpt-6-luna')
  expect(eff.effort).toBe('high')
  // A floor setting above the team's model's role keeps the own pick.
  const floored = onUserText(newConversation('openai'), CODING, base('openai', { policy, floor: 'sonnet' }), NOW).pick!
  expect(floored.teamModel).toBeUndefined()
  expect(floored.model).not.toBe('gpt-6-luna')
  // The person's usual effort above medium stays a minimum on the team's model.
  const usual = onUserText(newConversation('openai'), CODING, base('openai', { policy, effort: 'xhigh' }), NOW).pick!
  expect(usual.model).toBe('gpt-6-luna')
  expect(['xhigh', 'max']).toContain(usual.effort)
  // m:auto clears the pin: the team's model again.
  const back = onUserText(pin.conversation, 'm:auto', st, NOW + 1)
  expect(back.pick!.teamModel).toBe('gpt-6-luna')
})

test('team model: failing checks escalate as in Claude Code (retry, more effort, then a stronger model, which ends the team\'s model)', () => {
  const st = base('openai', { policy: teamFor({ coding: { openai: 'gpt-6-luna' } }) })
  const FAIL = 'FAIL src/list.test.ts\n  AssertionError: expected 3 to equal 4'
  let c = onUserText(newConversation('openai'), CODING, st, NOW).conversation
  // core/failures.ts nextStep: the first failure is a retry at the same level.
  c = onCommand(c, 'npm test', true, st, FAIL)
  expect(c.task!.escalations).toBe(0)
  expect(currentPick(c, st)!.teamModel).toBe('gpt-6-luna')
  // The same failure again: more effort, still on the team's model.
  c = onCommand(c, 'npm test', true, st, FAIL)
  expect(c.task!.escalations).toBe(1)
  expect(currentPick(c, st)!.teamModel).toBe('gpt-6-luna')
  // And again after more effort: a stronger model; the team's model gives way.
  c = onCommand(c, 'npm test', true, st, FAIL)
  expect(c.task!.escalations).toBe(2)
  expect(c.task!.stepUp).toBe('sonnet')
  const p = currentPick(c, st)!
  expect(p.teamModel).toBeUndefined()
  expect(['gpt-6.1-terra', 'gpt-6.2-sol', 'gpt-6.3-astra']).toContain(p.model)
  // It stays over for the task, even after a pass and on later turns.
  c = onUserText(onCommand(c, 'npm test', false, st), 'yes, go ahead', st, NOW + 1).conversation
  expect(currentPick(c, st)!.teamModel).toBeUndefined()
  // The outcome record teaches an escalation.
  for (let i = 0; i < 10; i++) c = onUsage(c, null, null)
  expect(finishedRecords(finishOpen(c).finished!, st, NOW).record!.outcome).toBe('escalation')
  // A new task starts on the team's model again.
  expect(onUserText(c, 'add a CSV export to the reports page with date filters', st, NOW + 2).pick!.teamModel).toBe('gpt-6-luna')
  // Past two automatic steps the plugin hands back to the person: the task counts as gone badly.
  let h = onUserText(newConversation('openai'), CODING, st, NOW).conversation
  for (let i = 0; i < 4; i++) h = onCommand(h, 'npm test', true, st, FAIL)
  expect(h.task!.signals.askedForHelp).toBe(true)
  expect(notesFor(h, currentPick(h, st)).notes.some((n) => n.includes('keeps failing after 2 automatic escalations'))).toBe(true)
  // Failures that are the environment's (a missing tool) are not the model's: no step.
  let e = onUserText(newConversation('openai'), CODING, st, NOW).conversation
  for (let i = 0; i < 3; i++) e = onCommand(e, 'npm test', true, st, 'sh: vitest: command not found')
  expect(e.task!.escalations).toBe(0)
  // A check that passes and fails with nothing changed in between is flaky: the task becomes debugging.
  let f = onUserText(newConversation('openai'), CODING, st, NOW).conversation
  f = onCommand(onCommand(onCommand(f, 'npm test', true, st, FAIL), 'npm test', false, st), 'npm test', true, st, FAIL)
  expect(currentPick(f, st)!.category).toBe('debugging')
  // Without settings, failing runs are signals only.
  let o = onUserText(newConversation('openai'), CODING, base('openai'), NOW).conversation
  o = onCommand(onCommand(o, 'npm test', true), 'npm test', true)
  expect(o.task!.escalations).toBe(0)
  expect(o.task!.signals.checksPassedAtEnd).toBe(false)
  // Fable only where included: an Opus team model steps up to nothing stronger on credits.
  const ast = base('anthropic', { policy: teamFor({ coding: { anthropic: 'claude-opus-5-5' } }) })
  let a = onUserText(newConversation('anthropic'), CODING, ast, NOW).conversation
  for (let i = 0; i < 3; i++) a = onCommand(a, 'npm test', true, ast, FAIL)
  expect(a.task!.stepUp).toBe('opus')
})

test('team model: only a model the provider\'s table has and the tool offers; Fable only where included', () => {
  const policy = teamFor({ coding: { openai: 'gpt-7-nova', google: 'gemini-4-hydrogen', anthropic: 'claude-fable-5-2' } })
  // Not in OpenAI's table: the own pick.
  expect(onUserText(newConversation('openai'), CODING, base('openai', { policy }), NOW).pick!.teamModel).toBeUndefined()
  // In the table but not offered by the tool: the own pick.
  const g = onUserText(newConversation('google'), CODING, base('google', { policy, only: ['gemini-4-neon', 'gemini-3.8-flash'] }), NOW).pick!
  expect(g.teamModel).toBeUndefined()
  expect(g.model).not.toBe('gemini-4-hydrogen')
  // Fable on credits: the own pick; included: the team's model.
  expect(onUserText(newConversation('anthropic'), CODING, base('anthropic', { policy }), NOW).pick!.teamModel).toBeUndefined()
  expect(onUserText(newConversation('anthropic'), CODING, base('anthropic', { policy, fable: 'included' }), NOW).pick!.teamModel).toBe('claude-fable-5-2')
})

test('team model: receipts and outcome records name it while the task runs on it; an admin turning it off ends it', () => {
  const policy = teamFor({ coding: { openai: 'gpt-6-luna' } })
  const st = base('openai', { policy })
  let c = onUserText(newConversation('openai'), CODING, st, NOW).conversation
  for (let i = 0; i < 10; i++) c = onUsage(c, 'gpt-6-luna', { input: 1000, output: 100, cacheRead: 0, cacheWrite: 0 })
  c = onUserText(c, 'perfect, thanks', st, NOW + 1).conversation
  const team = c.task!.team!
  const { receipt, record } = finishedRecords(finishOpen(c).finished!, st, NOW + 2)
  expect(receipt!.model).toBe('gpt-6-luna')
  expect(receipt!.chosen).toBe(`gpt-6-luna ${team.effort}`)
  expect(receipt!.reasons[0]).toBe("team's model for coding")
  expect(record).toMatchObject({ model: 'gpt-6-luna', effort: team.effort, outcome: 'success' })
  // The policy turned off mid-task: the own pick from the next request, and the receipt names it.
  let d = onUserText(newConversation('openai'), CODING, st, NOW).conversation
  d = onUserText(d, 'yes, go ahead', base('openai'), NOW + 1).conversation
  expect(d.task!.team).toBeUndefined()
  for (let i = 0; i < 10; i++) d = onUsage(d, null, null)
  expect(finishedRecords(finishOpen(d).finished!, base('openai'), NOW).receipt!.model).toBe(d.pick!.model)
  // Helpers keep their own pick (as in Claude Code).
  expect(helperPick('Implement the dark mode toggle in src/settings.tsx and add tests', null, st)!.teamModel).toBeUndefined()
})
