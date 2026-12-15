// Short messages, read for what they ask: routine steps at low effort, go-aheads
// and hand-offs with the care of the work they start. All examples are our own.

import { expect, test } from 'claude-code/testing'

import { goAhead, kindOf, readTask } from '../core/classify'
import { applied, defaultEnv, initialState, onFileChange, onPrompt, type State } from '../core/session'

const T = 1_000_000
const env = (now = T) => ({ ...defaultEnv(now), rand: () => 1 })
const say = (msgs: string[], gap = 200_000, s: State = { ...initialState('on'), baseTier: 'opus', baseEffort: null }) => msgs.reduce((x, m, i) => onPrompt(x, m, env(T + i * gap)).state, s)
const effort = (s: State) => applied(s, env())!.effort
const rank = (e: string) => ['low', 'medium', 'high', 'xhigh', 'max'].indexOf(e)

test('only known routine steps run at low effort', () => {
  for (const m of ['write a commit message', 'commit and push', 'git status', 'run the linter', 'run npm test', 'run the tests in src/cart.test.ts', 'run the unit tests and tell me what fails', 'run the tests and show me the results', 'convert 20 C to F', 'convert 5 miles to km']) {
    expect(`${m}: ${readTask(m).quick}`).toBe(`${m}: true`)
    expect(`${m}: ${effort(say([m]))}`).toBe(`${m}: low`)
  }
  // A question may be work, or need the code read: none is taken for a routine step.
  for (const m of ['what port does redis listen on?', 'which endpoints lack auth checks', 'can I get a CSV export of orders', 'how do i build a rate limiter in Go', 'is there any way users could bypass login', 'build the app', 'build the app described in SPEC.md', 'build the project from scratch', 'run the tests fix failures', 'run the tests in docs/manual-test-plan.md', 'run the tests - solve failures', 'run the tests (resolve failures)', 'run the tests and tell me how to solve the failures', 'run the tests and show me what to refactor', 'translate it into idiomatic Rust', 'convert 20 C to Rust', 'wo verlieren wir Daten beim Neustart']) {
    expect(`${m}: ${readTask(m).quick}`).toBe(`${m}: undefined`)
    expect(`${m}: ${rank(effort(say([m]))) > 0}`).toBe(`${m}: true`)
  }
})

test('what needs thought, touches this code or is risky is no quick question', () => {
  for (const m of ['why is the build slower than last week?', 'what should we use for the queue?', 'what does our retry helper do', 'how do I rotate the production keys', 'run the tests and fix what fails', 'run the production migration', 'which approach is best for caching here?', 'write an email validation function', 'push --force to main', 'what does src/queue.ts do?']) expect(`${m}: ${rank(effort(say([m]))) >= 1}`).toBe(`${m}: true`)
})

test('a routine step stops being one when files change, or the person objects or says go', () => {
  const q = say(['run the linter'])
  expect(rank(effort(onFileChange(q, 'src/cache.ts', env()).state))).toBeGreaterThan(0)
  expect(rank(effort(say(['no, that is wrong'], 0, q)))).toBeGreaterThan(0)
})

test('the go-ahead for work laid out', () => {
  for (const [m, many] of [['do all four', true], ['yes, fix 1 to 4', true], ['implement the first two', false], ['ok, do it', false], ['go with your plan', true], ['yes 1, 2 and 5', true], ['great, build all of them', true], ['mach alle vier', null]] as const) {
    const g = goAhead(m)
    if (many !== null) expect(`${m}: ${g?.many}`).toBe(`${m}: ${many}`)
  }
  for (const m of ['do all users get this email?', 'fix the login bug', 'what do you think', 'build the settings page', 'add 3 tests for the parser']) expect(goAhead(m)).toBeNull()
  for (const m of ['do all four', 'great, go ahead', 'perfect, now continue', 'yes, 1 to 3']) expect(`${m}: ${kindOf(m)}`).toBe(`${m}: approval`)
  for (const m of ['thanks', 'ok perfect, thank you so much', 'great work!']) expect(`${m}: ${kindOf(m)}`).toBe(`${m}: positive`)
})

test('a go-ahead after an answer starts the building, with more care for several things', () => {
  const asked = say(['what could be improved in the checkout page layout'])
  const go = say(['do all five'], 5000, asked)
  expect(go.task!.category).toBe('coding')
  expect(rank(effort(go))).toBeGreaterThanOrEqual(rank('high'))
  // Never below what the task had.
  const design = say(['Design the architecture for our event pipeline and compare the options'])
  expect(rank(effort(say(['go with your plan'], 5000, design)))).toBeGreaterThanOrEqual(rank('high'))
})

test('quick replies keep the effort of the work they continue', () => {
  const s = say(['Add an export button to the customers list page'])
  for (const m of ['do it', 'continue', 'no, that is wrong', 'go']) expect(`${m}: ${effort(say(['x', m].slice(1), 0, { ...s, lastPromptAt: T - 5000 }))}`).toBe(`${m}: ${effort(s)}`)
  expect(effort(say(['thanks'], 0, s))).toBe('low')
  // A raise that waited for the next message is not taken back by its quick reply.
  const raised: State = { ...s, lastPromptAt: T - 5000, task: { ...s.task!, escalations: 1 } }
  expect(effort(say(['green please'], 0, raised))).toBe(effort(raised))
})

test('faults that come and go, causes, and work left alone for hours get their care', () => {
  const at = (m: string) => readTask(m)
  for (const m of ['sometimes the upload hangs', 'figure out why the cart total is off', 'the import randomly loses rows', "why doesn't the menu close"]) expect(`${m}: ${at(m).category}`).toBe(`${m}: debugging`)
  expect(at('I am off until tomorrow, work through the open issues').category).toBe('orchestration')
  expect(at('think really hard about this layout').bump).toBeGreaterThan(0)
  expect(at('clear the old rows, this can\'t be undone').risky || at('clear the old rows, this can\'t be undone').bump > 0).toBe(true)
  // Words alone are no fault.
  expect(at('sometimes I like a blue header, make it blue').category).not.toBe('debugging')
})

test('a few words that name their own work start a task', () => {
  expect(kindOf('rewrite the api in Rust')).toBe('new-task')
  expect(kindOf('make it blue')).toBe('follow-up')
  expect(kindOf('add it to the list')).toBe('follow-up')
})

test('work asked for as a question, or after praise, is work', () => {
  for (const m of ['can you build a login page for the app', 'can you rewrite the importer in Rust', 'do the refactor of the parser', 'convert the app to TypeScript', 'can you delete the old user accounts', 'build a todo app', 'can you translate the settings page to German']) {
    expect(`${m}: ${readTask(m).quick}`).toBe(`${m}: undefined`)
    expect(`${m}: ${rank(effort(say([m]))) > 0}`).toBe(`${m}: true`)
  }
  const s = say(['Add an export button to the customers list page'])
  for (const m of ['perfect, now add pagination to the table', 'great but the totals are wrong', 'works now, but the list is empty on reload', 'super slow on reload', 'nice, add a dark mode toggle to the header', 'great, but make it blue']) {
    expect(`${m}: ${kindOf(m) === 'positive'}`).toBe(`${m}: false`)
    // Ten minutes later, so the pace of the conversation plays no part.
    expect(`${m}: ${rank(effort(say([m], 0, { ...s, lastPromptAt: T - 600_000 }))) > 0}`).toBe(`${m}: true`)
  }
  for (const m of ['thanks, the crash is gone', 'great, no errors any more', 'perfect', 'nice, works now', 'thanks, that fixed it']) expect(`${m}: ${kindOf(m)}`).toBe(`${m}: positive`)
})

test('only what is sure to be quick runs at low effort: anything that may be work does not', () => {
  for (const m of [
    'can you allow users to upload avatars', 'can you speed up the dashboard', 'can you get the login working on mobile?', 'can you do the settings page', 'can you convert 5 components to TypeScript',
    'what would it take to support multiple tenants', 'how can I scale postgres to 10 TB', 'are there any race windows in the queue', 'can we make it faster',
    'run the tests and resolve any failures', 'run the tests and refactor the parser', 'run the tests and debug failures', 'run the tests and get them green', 'run the build and solve the type errors', 'run the build and release it',
    'build the app and show a dashboard with charts of sales per region', 'run the tests, then tidy the parser', 'run the tests and tell me the failures and then solve them',
  ]) {
    expect(`${m}: ${readTask(m).quick}`).toBe(`${m}: undefined`)
    expect(`${m}: ${rank(effort(say([m]))) > 0}`).toBe(`${m}: true`)
  }
})

test('a short order after a routine step gets the effort of work', () => {
  for (const m of ['build it like that', 'then set it up', 'put it in', 'use that instead', 'try it']) {
    expect(`${m}: ${rank(effort(say([m], 0, { ...say(['run the linter']), lastPromptAt: T - 600_000 }))) > 0}`).toBe(`${m}: true`)
  }
})

test('what follows praise decides', () => {
  const s = { ...say(['Add an export button to the customers list page']), lastPromptAt: T - 600_000 }
  for (const m of ['awesome, could we get live updates through websockets', 'thanks. I also need an export to Excel', 'great, now nothing loads', 'works, only not on Safari', 'thanks, crash is fixed but the list is still wrong']) {
    expect(`${m}: ${kindOf(m) === 'positive'}`).toBe(`${m}: false`)
    expect(`${m}: ${rank(effort(say([m], 0, s))) > 0}`).toBe(`${m}: true`)
  }
  for (const m of ['great, now nothing loads', 'works, only not on Safari', 'thanks, crash is fixed but the list is still wrong']) expect(`${m}: ${kindOf(m)}`).toBe(`${m}: negative`)
  for (const m of ['nice, the error message is clear', 'great, error handling looks good']) expect(`${m}: ${kindOf(m)}`).toBe(`${m}: positive`)
})

test('thanks alone needs no thought; whatever else a thank-you carries keeps the effort of the task', () => {
  const s = { ...say(['Add an export button to the customers list page']), lastPromptAt: T - 600_000 }
  for (const m of ['thanks', 'thank you so much!', 'great, that works', 'perfect, looks good', 'danke', 'thanks \u{1F44D}', 'nice work', 'super, sieht gut aus']) expect(`${m}: ${effort(say([m], 0, s))}`).toBe(`${m}: low`)
  for (const m of ["great, now I can't log in", 'thanks, the page is blank', 'nice, error on save', 'works once, then hangs', 'thanks, my changes are gone', 'ok great, now the backend', 'nice, same for orders', 'great \u{1F44E}', 'great, dark mode next', 'super, der Button fehlt', 'super, aber der Button fehlt noch', 'danke, es h\u00e4ngt beim Speichern', 'passt nicht']) expect(`${m}: ${rank(effort(say([m], 0, s))) > 0}`).toBe(`${m}: true`)
  // Praise that names trouble which is none.
  for (const m of ['great, it still works', 'thanks, it still looks good', 'great, nothing to add', 'nice, nothing broke', "great, it doesn't crash now", 'thanks, I like it', 'great, I really like it', 'perfect, I would like to thank you', 'thanks, only took a minute']) expect(`${m}: ${kindOf(m)}`).toBe(`${m}: positive`)
})
