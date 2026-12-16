// How likely the weekly limit runs out before it resets (core/ledger.ts weeklyRisk). Made-up readings only.

import { expect, test } from 'claude-code/testing'
import { addReading, dailyUse, emptyLedger, type Ledger, riskWords, weeklyRisk } from '../core/ledger'
import { forecastText } from '../core/report'

const DAY = 86400_000
const NOW = Date.UTC(2026, 11, 10, 12)

/** Readings at the end of each day that used `days` (oldest first), in a window that resets `left` days from now and every 7 before. */
function readings(days: readonly number[], left: number, now = NOW): Ledger {
  const reset = (t: number) => now + left * DAY - 7 * DAY * Math.floor((now + left * DAY - t) / (7 * DAY))
  const start = now - days.length * DAY
  let weekly = 0
  const points = [{ at: start, weekly, five: null, spend: 0, tiers: {}, wReset: reset(start) }]
  days.forEach((use, i) => {
    // Four readings a day, so a reset falls between two of them.
    for (let q = 1; q <= 4; q++) {
      const at = start + (i + q / 4) * DAY
      const wReset = reset(at)
      if (Math.abs(wReset - points[points.length - 1]!.wReset) > 3600_000) weekly = 0
      weekly = Math.min(100, weekly + use / 4)
      points.push({ at, weekly, five: null, spend: 0, tiers: {}, wReset })
    }
  })
  return { ...emptyLedger(), points }
}

test('weekly risk: only with a week of readings in a window still open', () => {
  expect(weeklyRisk(emptyLedger(), NOW)).toBe(null)
  expect(weeklyRisk(readings([10, 10, 10], 3.5), NOW)).toBe(null)
  const l = readings(Array(10).fill(10), 3.5)
  expect(weeklyRisk(l, NOW)).not.toBe(null)
  expect(weeklyRisk(l, NOW + 5 * DAY)).toBe(null) // that window is over
  expect(weeklyRisk({ ...l, points: l.points.map(({ wReset: _, ...p }) => p) }, NOW)).toBe(null)
})

test('weekly risk: the use of each day is counted across a reset', () => {
  const { days, covered } = dailyUse(readings([2, 4, 6, 8, 10, 12, 14, 16, 18, 20], 3.5), NOW)
  expect(covered).toBe(10)
  expect(days.length).toBe(10)
  expect(Math.round(days[0]!)).toBe(20)
  expect(Math.round(days[9]!)).toBe(2)
  const total = days.reduce((a, b) => a + b, 0)
  expect(total).toBeGreaterThan(104)
  expect(total).toBeLessThan(111)
  // A long gap between two readings is spread over the days it covers.
  const gap: Ledger = { ...emptyLedger(), points: [0, 40].map((weekly, i) => ({ at: NOW - (4 - 4 * i) * DAY, weekly, five: null, spend: 0, tiers: {}, wReset: NOW + DAY })) }
  expect(dailyUse(gap, NOW).days.map(Math.round)).toEqual([10, 10, 10, 10])
})

test('weekly risk: low for calm use, high for heavy use, in between when it is open', () => {
  expect(weeklyRisk(readings(Array(12).fill(5), 3.5), NOW)!).toBeLessThan(0.05)
  expect(weeklyRisk(readings(Array(12).fill(25), 3.5), NOW)!).toBeGreaterThan(0.9)
  const open = weeklyRisk(readings([0, 30, 5, 28, 0, 22, 8, 30, 2, 25, 10, 12], 3.5), NOW)!
  expect(open).toBeGreaterThan(0.1)
  expect(open).toBeLessThan(0.9)
  expect(weeklyRisk(readings(Array(12).fill(0), 3.5), NOW)).toBe(0)
})

test('weekly risk: said in steps of 5%, and only where it is known', () => {
  expect([0, 0.01, 0.31, 0.5, 0.99, 1].map(riskWords)).toEqual(['under 5%', 'under 5%', 'about 30%', 'about 50%', 'over 95%', '100%'])
  const f = { window: 'weekly' as const, used: 60, perHour: 0.5, runsOutAt: null, resetsAt: NOW + 3 * DAY }
  expect(forecastText(f, NOW, 0.31)).toContain('Risk of running out before it resets, going by your last days: about 30%.')
  expect(forecastText(f, NOW)).not.toContain('Risk')
  expect(forecastText({ ...f, used: 100 }, NOW, 1)).not.toContain('Risk')
})

// Made-up people whose later days are known: of the weeks given about so much risk, about as many run out.
test('weekly risk: the percentages come true', () => {
  let seed = 11
  const rnd = () => (seed = (seed * 48271) % 2147483647) / 2147483647
  const bins = [0, 1, 2].map(() => ({ n: 0, said: 0, ran: 0 }))
  for (let person = 0; person < 1500; person++) {
    const mean = 4 + 22 * rnd()
    const day = () => (rnd() < 0.2 ? 0 : -Math.log(1 - rnd()) * mean * 0.5 + mean * 0.6)
    const left = 1.5 + 4 * rnd()
    const l = readings(Array.from({ length: 13 }, day), left)
    const used = l.points[l.points.length - 1]!.weekly
    const risk = weeklyRisk(l, NOW)
    if (risk === null || used === null || used >= 100) continue
    let more = 0
    for (let d = 0; d < left; d++) more += day() * Math.min(1, left - d)
    const b = bins[risk < 0.2 ? 0 : risk < 0.8 ? 1 : 2]!
    b.n++
    b.said += risk
    b.ran += used + more >= 100 ? 1 : 0
  }
  for (const b of bins) {
    expect(b.n).toBeGreaterThan(60)
    expect(Math.abs(b.said / b.n - b.ran / b.n)).toBeLessThan(0.1)
  }
})

test('weekly risk: days spent at the limit are no days of rest', () => {
  // 25 points a day: the limit is reached on the fourth day, and the rest of each window is blocked.
  const l = readings(Array(17).fill(25), 5)
  expect(l.points.some((p) => p.weekly === 100)).toBe(true)
  const { days, covered } = dailyUse(l, NOW)
  expect(covered).toBeGreaterThan(days.length)
  for (const d of days) expect(d).toBeGreaterThan(15)
  expect(weeklyRisk(l, NOW)!).toBeGreaterThan(0.9)
})

test('weekly risk: many five-hour readings do not push the week out', () => {
  let l = emptyLedger()
  const start = NOW - 12 * DAY
  // A reading every ten minutes; the five-hour window moves each time.
  for (let at = start; at <= NOW; at += 600_000) {
    const wReset = NOW + 3 * DAY - 7 * DAY * Math.floor((NOW + 3 * DAY - at) / (7 * DAY))
    const fReset = (Math.floor(at / (5 * 3600_000)) + 1) * 5 * 3600_000
    l = addReading(l, at, { weekly: ((at - (wReset - 7 * DAY)) / DAY) * 8, five: 100 - (fReset - at) / 180_000, wReset, fReset })
  }
  expect(l.points.length).toBeLessThan(501)
  expect(dailyUse(l, NOW).covered).toBeGreaterThan(6)
  expect(weeklyRisk(l, NOW)).not.toBe(null)
})

test('weekly risk: someone who uses up the week in a day, or in hours, is told so', () => {
  // All of it on the first day of each window, then nothing is possible until the next.
  const burst = (hours: number): Ledger => {
    const points: Ledger['points'] = []
    for (let w = 3; w >= 0; w--) {
      const start = NOW - DAY / 4 - w * 7 * DAY
      for (let h = 0; h <= 7 * 24; h += 2) if (start + h * 3600_000 <= NOW) points.push({ at: start + h * 3600_000, weekly: Math.min(100, (h / hours) * 100), five: null, spend: 0, tiers: {}, wReset: start + 7 * DAY })
    }
    const last = points.at(-1)!
    return { ...emptyLedger(), points: [...points.slice(0, -1), { ...last, weekly: Math.min(last.weekly!, 25) }] }
  }
  for (const hours of [24, 4]) expect(weeklyRisk(burst(hours), NOW)!).toBeGreaterThan(0.95)
})

test('weekly risk: someone who always runs out is not told it is safe early in a new week', () => {
  for (const [since, weekly] of [[0.1, 0], [1, 0], [2, 2], [3, 3]] as const) {
    const points: Ledger['points'] = []
    for (let w = 3; w >= 0; w--) {
      const start = NOW - since * DAY - w * 7 * DAY
      for (let h = 0; h < 7 * 24 && start + h * 3600_000 <= NOW; h++) points.push({ at: start + h * 3600_000, weekly: w ? Math.min(100, h * 25) : (weekly * h) / (since * 24), five: null, spend: 0, tiers: {}, wReset: start + 7 * DAY })
    }
    const risk = weeklyRisk({ ...emptyLedger(), points }, NOW)!
    expect(`${since}: ${risk > 0.5 && risk < 1}`).toBe(`${since}: true`)
  }
})

test('weekly risk: one quiet day among blocked ones gives no figure', () => {
  const at = (days: number, weekly: number) => ({ at: NOW - days * DAY, weekly, five: null, spend: 0, tiers: {}, wReset: NOW + 6 * DAY - (days >= 1 ? 7 * DAY : 0) })
  expect(weeklyRisk({ ...emptyLedger(), points: [at(8, 100), at(5, 100), at(2, 100), at(0.9, 0), at(0, 0)] }, NOW)).toBe(null)
})
