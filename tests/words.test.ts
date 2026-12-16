// The shared wording (core/words.ts): one way to count, name a pick, show money, ranges and times,
// and answer a mistyped word, in the plugin, the command-line tools and ModelMancer Pro.

import { expect, test } from 'claude-code/testing'
import { AT_API_PRICES, cap, didYouMean, kindLabel, localDate, localTime, notOneOf, OUTCOME_WORDS, pctWords, pickLabel, plural, range, SUPPORT_EMAIL, usd, welcomeNote } from '../core/words'
import { CONSENT_TEXT, SHARE_LEAD, SHARE_LEAD_SHORT } from '../core/community'

test('counts, picks, money and ranges read the same everywhere', () => {
  expect(plural(1, 'task')).toBe('1 task')
  expect(plural(0, 'task')).toBe('0 tasks')
  expect(plural(3, 'correction')).toBe('3 corrections')
  expect(plural(2, 'reply', 'replies')).toBe('2 replies')
  expect(cap('opus')).toBe('Opus')
  expect(pickLabel('opus', 'high')).toBe('Opus high')
  expect(pickLabel('GPT-6.2 Sol', 'medium')).toBe('GPT-6.2 Sol medium')
  expect(pickLabel('sonnet')).toBe('Sonnet')
  expect(usd(0.004)).toBe('<$0.01')
  expect(usd(1.234)).toBe('$1.23')
  expect(range('$0.42', '$1.40')).toBe('$0.42–$1.40')
  expect(range('10', '10')).toBe('10')
  expect(AT_API_PRICES).toBe('at API prices')
  expect(OUTCOME_WORDS.bad).toBe('went badly')
  expect(SUPPORT_EMAIL).toContain('@modelmancer.dev')
})

test('times are local, to the minute', () => {
  const at = new Date(2026, 11, 14, 13, 5).getTime()
  expect(localDate(at)).toBe('2026-12-14')
  expect(localTime(at)).toBe('2026-12-14 13:05')
})

test('a mistyped word gets the likely command, a wild one gets none', () => {
  const cmds = ['status', 'receipt', 'week', 'forecast', 'forget', 'share', 'stretch']
  expect(didYouMean('staus', cmds)).toBe('status')
  expect(didYouMean('Status', cmds)).toBe('status')
  expect(didYouMean('rec', cmds)).toBe('receipt')
  expect(didYouMean('wek', cmds)).toBe('week')
  expect(didYouMean('fo', cmds)).toBeNull()
  expect(didYouMean('banana', cmds)).toBeNull()
  expect(didYouMean('', cmds)).toBeNull()
  expect(notOneOf('staus', 'a /mancer command', cmds, '/mancer help lists them all.')).toBe('"staus" is not a /mancer command. Did you mean status? /mancer help lists them all.')
  expect(notOneOf('xyz', 'a /mancer command', cmds, '/mancer help lists them all.')).toBe('"xyz" is not a /mancer command. /mancer help lists them all.')
})

test('the welcome note says what it does and how to let it pick (on: how to override); the sharing lead summarises the consent', () => {
  const w = welcomeNote('observe', '/mancer on', '/mancer status')
  expect(w).toContain('changes nothing yet')
  expect(w).toContain('/mancer on lets it pick')
  expect(w).not.toContain('m:auto')
  expect(welcomeNote('on', 'MODELMANCER_MODE=on', 'modelmancer receipt')).toContain('modelmancer receipt shows why')
  expect(welcomeNote('on', 'MODELMANCER_MODE=on', 'modelmancer receipt')).toContain('that stays until m:auto')
  // Every point of the consent of record is in the lead: what is sent, what it is not, who uses it, deletion, never sold.
  for (const point of ['anonymous weekly counts', 'never', 'research', 'published reports', 'paid insights', '26 weeks', 'never sold']) {
    expect(SHARE_LEAD).toContain(point)
    expect(CONSENT_TEXT).toContain(point === 'never' ? 'never' : point)
  }
  expect(SHARE_LEAD_SHORT.split(' ').length).toBeLessThan(18)
})

test('words people read: the kind of work, and a cost against another', () => {
  expect(kindLabel('security', ['data migration'])).toBe('risky work')
  expect(kindLabel('security', ['money or trading logic', 'large'])).toBe('risky work')
  expect(kindLabel('security', ['security', 'data migration'])).toBe('security')
  expect(kindLabel('coding', ['money or trading logic'])).toBe('coding')
  expect(pctWords(3, 4)).toBe('25% less')
  expect(pctWords(5, 4.5)).toBe('11% more')
  expect(pctWords(1.002, 1)).toBe('about the same')
  expect(pctWords(1, 0)).toBe('about the same')
})
