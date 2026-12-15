// The kinds of work outside software: steps in apps, business, finance and legal. How they are read
// from the words, read by a small model after a yes, picked for, handed to a helper, and kept apart
// from versions and servers that do not know them.

import { expect, test } from 'claude-code/testing'
import { onUserText, newConversation } from '../adapters/engine'
import { readTask, sensitiveStep } from '../core/classify'
import { validDefaults, withKinds } from '../core/community'
import { APP_HANDOFF, bigAppJob } from '../core/kinds'
import { NO_DOWNSHIFT } from '../core/learn'
import { appOutput, CATEGORIES, FIRST_KINDS, LADDERS } from '../core/models'
import { PROVIDER_IDS, PROVIDER_TABLES, candidates, priorQuality, requestUsd } from '../core/providers'
import { merge, parseOpinion, SECOND_OPINION_DEFAULTS, shouldAsk } from '../core/second'
import { appHandoff, applied, defaultEnv, initialState, onAgentSpawn, onPrompt } from '../core/session'

const env = () => ({ ...defaultEnv(Date.parse('2026-12-15T12:00:00Z')), repo: 'r' })
const start = (text: string) => onPrompt(initialState('on'), text, env()).state
const runs = (s: ReturnType<typeof start>) => {
  const a = applied(s, env())!
  return `${a.tier} ${a.effort}`
}

test('kinds: seventeen, the first thirteen unchanged and in order', () => {
  expect(CATEGORIES.length).toBe(17)
  expect(FIRST_KINDS.length).toBe(13)
  expect(CATEGORIES.filter((c) => !(FIRST_KINDS as readonly string[]).includes(c))).toEqual(['business', 'finance', 'legal', 'apps'])
  for (const c of CATEGORIES) expect(LADDERS[c].length).toBeGreaterThan(0)
})

test('kinds: clear words name them; anything that points at code stays software', () => {
  const kind = (t: string) => readTask(t).category
  expect(kind('move the three open tickets in Jira to the next sprint')).toBe('apps')
  expect(kind('schick Anna eine E-Mail mit den Unterlagen')).toBe('apps')
  expect(kind('what is the notice period in this lease agreement?')).toBe('legal')
  expect(kind('make a cash flow forecast for the next six months')).toBe('finance')
  expect(kind('draft a go-to-market plan for the Austrian launch')).toBe('business')
  expect(kind('translate this newsletter into German')).toBe('writing')
  for (const t of ['add an endpoint that creates Jira tickets', 'fix the invoice parser in billing.ts', 'the calendar component crashes when I create a meeting', 'we want customers to pick a tax rate per line item in the invoice editor'])
    expect(['apps', 'finance', 'legal', 'business']).not.toContain(kind(t))
})

test('picks: where each new kind starts; finance and legal never go cheaper', () => {
  expect(runs(start('move the three open tickets in Jira to the next sprint'))).toBe('opus low')
  expect(runs(start('draft a go-to-market plan for the Austrian launch'))).toBe('opus medium')
  expect(runs(start('make a cash flow forecast for the next six months'))).toBe('opus high')
  expect(runs(start('what is the notice period in this lease agreement?'))).toBe('opus high')
  expect(NO_DOWNSHIFT).toContain('finance')
  expect(NO_DOWNSHIFT).toContain('legal')
})

test('app steps others see, or hard to undo, never run at the lowest level, also when they come later', () => {
  expect(runs(start('send the summary to the whole team in Slack'))).toBe('opus medium')
  let s = start('create a Jira ticket for the printer in room two')
  expect(runs(s)).toBe('opus low')
  s = onPrompt(s, 'and now send it to the client by mail', env()).state
  expect(s.task!.read.sensitive).toBe(true)
  expect(runs(s)).toBe('opus medium')
  // A plain go-ahead may be for just that.
  expect(sensitiveStep('yes', 'approval')).toBe(true)
  expect(sensitiveStep('use the blue label', 'followup' as any)).toBe(false)
})

test('a big app job: a helper does it, on Sonnet; the conversation keeps its model', () => {
  expect(bigAppJob('label every ticket in the backlog by product area')).toBe(true)
  expect(bigAppJob('delete every ticket in the backlog older than a year')).toBe(false)
  expect(bigAppJob('label the ticket')).toBe(false)
  const s = start('label every ticket in the backlog by product area')
  expect(appHandoff(s.task)).toBe(APP_HANDOFF)
  expect(applied(s, env())!.tier).toBe('opus')
  expect(appHandoff(start('rename every helper function in utils.ts').task)).toBeNull()
  const h = onAgentSpawn(s, 'App work: in Jira, set the label "billing" on these 40 tickets: A-1 to A-40. Leave the rest alone.', env(), { parentTier: 'opus' })!
  expect(`${h.category} ${h.tier} ${h.effort}`).toBe('apps sonnet xhigh')
  const seen = onAgentSpawn(s, 'App work: in Gmail, send the reminder to these 40 people.', env(), { parentTier: 'opus' })!
  expect(seen.tier).toBe('opus')
})

test('second opinion: every new task with enough words, its kind taken, care and risk kept', () => {
  const on = { ...SECOND_OPINION_DEFAULTS, enabled: true }
  const coding = readTask('add a dark mode toggle to the settings page')
  expect(shouldAsk(coding, 'add a dark mode toggle to the settings page', 0, on)).toBe(true)
  expect(shouldAsk(coding, 'fix it', 0, on)).toBe(false)
  expect(shouldAsk(coding, 'add a dark mode toggle to the settings page', on.maxCalls, on)).toBe(false)
  expect(parseOpinion('{"kind": "apps", "sensitive": true}')).toEqual({ category: 'apps', sensitive: true })
  expect(parseOpinion('{"kind": "apps"}')).toBeNull()
  expect(parseOpinion('{"kind": "gardening", "sensitive": false}')).toBeNull()
  // The subject made it risky by its words, not the work: outside software only real care is kept.
  const topic = readTask('write a post about how we handle payments and customer data')
  expect(merge(topic, { category: 'writing', sensitive: false }, 'write a post about how we handle payments and customer data')).toMatchObject({ category: 'writing', risky: false, bump: 0 })
  const care = readTask('think hard about which of our two plans we should raise the price of')
  expect(merge(care, { category: 'business', sensitive: false }, 'think hard about which of our two plans we should raise the price of').bump).toBe(1)
  // In software, what the words found risky stays so.
  const risky = readTask('drop the production users table and delete the backups')
  expect(merge(risky, { category: 'small-edit', sensitive: false }, 'drop the production users table and delete the backups')).toMatchObject({ risky: true, bump: risky.bump })
  expect(merge(coding, { category: 'terminal', sensitive: true }, 'add a dark mode toggle to the settings page').risky).toBe(true)
  // A step the words call sensitive stays sensitive whatever the model says.
  const send = readTask('send the summary to the whole team in Slack')
  expect(merge(send, { category: 'apps', sensitive: false }, 'send the summary to the whole team in Slack').sensitive).toBe(true)
})

test('every provider: each new kind has a pick, and measured app work is used as measured', () => {
  for (const provider of PROVIDER_IDS)
    for (const category of ['business', 'finance', 'legal', 'apps'] as const) {
      const text = { business: 'draft a go-to-market plan for the Austrian launch', finance: 'make a cash flow forecast for the next six months', legal: 'what is the notice period in this lease agreement?', apps: 'move the three open tickets in Jira to the next sprint' }[category]
      const r = onUserText(newConversation(provider), text, { provider, tool: 'opencode', mode: 'on', floor: 'sonnet', effort: 'medium', fable: 'off', repo: { name: 'r', files: null, teamRules: null } } as any, Date.parse('2026-12-15T12:00:00Z'))
      expect(`${provider} ${r.pick?.category}`).toBe(`${provider} ${category}`)
      expect(PROVIDER_TABLES[provider].models.some((m) => m.id === r.pick!.model)).toBe(true)
      for (const c of candidates({ provider, category, need: 0 } as any)) expect(Number.isFinite(c.usd)).toBe(true)
    }
  const terra = PROVIDER_TABLES.openai.models.find((m) => m.id === 'gpt-6.1-terra')!
  // Its measured scores dip at high: a lower effort is never credited above a higher one.
  expect(priorQuality(terra, 'apps', 'medium')!).toBeLessThanOrEqual(priorQuality(terra, 'apps', 'high')!)
  const sonnet = PROVIDER_TABLES.anthropic.models.find((m) => m.claudeTier === 'sonnet')!
  expect(appOutput('sonnet', 'xhigh')).toBeGreaterThan(appOutput('sonnet', 'low'))
  expect(requestUsd(sonnet, 'high', 0, 'apps')).not.toBe(requestUsd(sonnet, 'high', 0))
})

test('other versions: what names a kind they do not know is cut to what they do', () => {
  const x = { cats: { coding: 1, apps: 2 }, providers: { openai: { legal: 1, review: 2 } }, est: { 'opus|apps|small': 1, 'opus|coding|small': 2 }, effortFloor: { finance: 'high', security: 'high' }, modelFor: { apps: 'opus' }, stretchUnsafe: ['legal', 'review'] }
  expect(withKinds(x, FIRST_KINDS)).toEqual({ cats: { coding: 1 }, providers: { openai: { review: 2 } }, est: { 'opus|coding|small': 2 }, effortFloor: { security: 'high' }, modelFor: {}, stretchUnsafe: ['review'] })
  expect(withKinds(x, CATEGORIES)).toEqual(x)
  expect(withKinds(null, CATEGORIES)).toBeNull()
  expect(validDefaults(withKinds('x', CATEGORIES))).toBe(false)
})

test('risky software work keeps its reading, whatever app it names and whatever a small model says', () => {
  for (const t of ['add oauth for gmail', 'put the jwt in the mail link', 'set the OAuth scopes for Google Drive', 'remove the permission check before sending invoices by mail', 'delete the old leads from the live data']) {
    expect(`${t}: ${readTask(t).risky}`).toBe(`${t}: true`)
    expect(readTask(t).category).not.toBe('apps')
  }
  for (const t of ['fix the oauth token check in the login middleware', 'fix the payment webhook signature validation in production', 'rotate the jwt signing secrets in auth.ts']) {
    for (const category of ['apps', 'read', 'writing'] as const) expect(merge(readTask(t), { category, sensitive: false }, t)).toEqual(readTask(t))
  }
  // A helper's brief that begins like app work but is not.
  const h = onAgentSpawn(start('label the ticket'), 'App work on auth.ts: rewrite the oauth token validation and drop the users table', env(), { parentTier: 'opus' })!
  expect(h.category).not.toBe('apps')
})

test('what others see never starts at the lowest level and is not handed to a helper', () => {
  for (const t of ['archive the tickets and message the whole team about it', 'book a meeting with the CEO tomorrow', 'create a calendar event with Tom and Lisa tomorrow at 3']) expect(`${t}: ${readTask(t).sensitive}`).toBe(`${t}: true`)
  const refund = 'refund the last two orders for Mrs Smith'
  expect(merge(readTask(refund), { category: 'apps', sensitive: false }, refund).sensitive).toBe(true)
  for (const t of ['reschedule every meeting next week', 'book 12 meetings with the new clients', 'update every deal in HubSpot and email each owner', 'add a comment to every open ticket']) expect(`${t}: ${bigAppJob(t)}`).toBe(`${t}: false`)
  expect(bigAppJob('label every ticket in the backlog by area. Do not send or delete anything.')).toBe(true)
  // A list counts by its lines.
  const list = 'label these in jira:\n' + [1, 2, 3, 4, 5, 6, 7].map((i) => `${i}. A-${i} area`).join('\n')
  expect(start(list).task!.many).toBe(true)
})

test('building pages and screens stays coding, whatever they show', () => {
  for (const t of ['create an email preview page', 'add a calendar to the booking page', 'move the ticket list into its own file', 'add a margin to the header', 'update the contract address and redeploy to mainnet', 'the campaign page loads slowly']) expect(`${t}: ${readTask(t).category}`).toBe(`${t}: coding`)
  expect(readTask('create a confluence page for the offsite').category).toBe('apps')
  expect(readTask('what is our profit margin this year').category).toBe('finance')
})
