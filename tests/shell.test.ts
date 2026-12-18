// What a shell command really runs, and how its checks went.

import { expect, test } from 'claude-code/testing'

import { checkKey, checkRuns, isFlaky, nextStep, outputVerdict } from '../core/failures'
import { commandSignals } from '../core/session'
import { allCommands, bareWords, gitVerb, shellCommands, shellWrites } from '../core/shell'

const verdicts = (cmd: string, failed: boolean, out = '') => checkRuns(cmd, failed, out).map((r) => `${r.key}:${r.passed}`)

test('a check is a command that runs, not a word in the line', () => {
  for (const c of ['pip install pytest', 'grep -rn pytest .', 'cat jest.config.js', 'echo "tsc done"', 'git commit -m "fix mypy errors"', 'eslint --version', 'npx jest --listTests', 'npm ci', 'npm install eslint', 'pytest --collect-only -q', 'ruff format .', "cat <<'EOF' > notes.md\nnpm test\nEOF", '# npm test', 'cargo run', 'git log --grep "go test"']) expect(`${c}: ${checkKey(c)}`).toBe(`${c}: null`)
  const keys: [string, string][] = [
    ['cd app && npm run test -- --watch=false', 'npm run test'],
    ['npm --prefix web test', 'npm test'],
    ['pnpm --filter api test', 'pnpm test'],
    ['pnpm -r run typecheck', 'pnpm run typecheck'],
    ['yarn workspace web build', 'yarn build'],
    ['python3 manage.py test shop', 'python3 manage.py test'],
    ['.venv/bin/python -m pytest -q', 'python -m pytest'],
    ['$PY -m pytest', 'python -m pytest'],
    ['node --test tests/', 'node --test'],
    ['node node_modules/eslint/bin/eslint.js src', 'eslint'],
    ['CI=1 timeout 60 npx --yes vitest run', 'vitest'],
    ['uv run pytest', 'pytest'],
    ['docker compose exec -T app pytest -q', 'pytest'],
    ['bash -lc "cd web && npm test"', 'npm test'],
    ['./scripts/with-lock.sh unit python3 -m pytest', 'python3 -m pytest'],
    ['./gradlew :app:testDebug', 'gradlew :app:testDebug'],
    ['make -C api test-unit', 'make test-unit'],
    ['./node_modules/.bin/tsc --noEmit', 'tsc'],
    ['(cd web; go test ./...)', 'go test'],
    ['claude plugin test .', 'claude plugin test'],
  ]
  for (const [c, k] of keys) expect(`${c}: ${checkKey(c)}`).toBe(`${c}: ${k}`)
})

test('commands, joins, quotes and substitutions', () => {
  expect(shellCommands('a "b c" && d | e; f & g').map((c) => [c.words, c.joint])).toEqual([[['a', 'b c'], '&&'], [['d'], '|'], [['e'], ';'], [['f'], '&'], [['g'], '']])
  expect(shellCommands('echo "$(npm test; x)" `pytest` 2>&1').map((c) => c.words.length)).toEqual([3])
  expect(shellCommands('')).toEqual([])
  expect(shellCommands('echo "open').map((c) => c.words)).toEqual([['echo', 'open']])
  expect(bareWords(['sudo', '-u', 'bob', 'npm', 'test'])).toEqual(['npm', 'test'])
  expect(allCommands('sh -c "sed -i s/a/b/ x.ts && npm test" | tail').map((c) => c.words[0])).toEqual(['sed', 'npm', 'tail'])
  expect(gitVerb(shellCommands('git -C app commit -m x')[0]!)?.verb).toBe('commit')
  expect(gitVerb(shellCommands('echo git commit')[0]!)).toBe(null)
})

test('a long or odd line is read quickly', () => {
  const at = performance.now()
  for (const c of ['('.repeat(50_000), '"'.repeat(50_001), '$('.repeat(30_000), '<<A\n'.repeat(10_000), 'sudo '.repeat(20_000)]) checkRuns(c, false, '\n'.repeat(60_000))
  expect(performance.now() - at).toBeLessThan(1500)
})

test('the exit code speaks for a check only where nothing hides it; else its output does', () => {
  expect(verdicts('npm test', false)).toEqual(['npm test:true'])
  expect(verdicts('npm test', true, 'x')).toEqual(['npm test:false'])
  expect(verdicts('npm test 2>&1 | tail -20', false, 'Tests: 2 failed, 10 passed')).toEqual(['npm test:false'])
  expect(verdicts('npm test 2>&1 | tail -20', false, '12 passed')).toEqual(['npm test:true'])
  expect(verdicts('npm test | tail -3', false, 'something')).toEqual(['npm test:null'])
  expect(verdicts('set -o pipefail; npm test | tail -3', false, 'something')).toEqual(['npm test:true'])
  expect(verdicts('npm test || true', false, '1 failing')).toEqual(['npm test:false'])
  expect(verdicts('npm test; echo done', false, 'done')).toEqual(['npm test:null'])
  expect(verdicts('npm test && git push', false)).toEqual(['npm test:true'])
  // The push failed, not the test.
  expect(verdicts('npm test && git push', true, '12 passed\nrejected')).toEqual(['npm test:true'])
  expect(verdicts('npm test && git push', true, 'rejected')).toEqual(['npm test:null'])
  expect(verdicts('tsc && npm test', true, 'src/a.ts(1,2): error TS2322: x')).toEqual(['tsc:false', 'npm test:null'])
  expect(verdicts('tsc && npm test', true, 'AssertionError: 1')).toEqual(['tsc:true', 'npm test:false'])
  expect(verdicts('npm test', false, 'Command running in background with ID: b1')).toEqual([])
  expect(verdicts('npm test &', false)).toEqual([])
  expect(outputVerdict('# pass 3\nℹ fail 0')).toBe(true)
  expect(outputVerdict('613 pass\n 1 fail')).toBe(false)
  expect(outputVerdict('0 errors, 4 passed')).toBe(true)
})

test('files written from the shell', () => {
  expect(shellWrites("sed -i '' 's/a/b/' src/a.ts src/b.ts").files).toEqual(['src/a.ts', 'src/b.ts'])
  expect(shellWrites('sed -i -e s/a/b/ src/a.ts').files).toEqual(['src/a.ts'])
  expect(shellWrites("cat > db/migrations/1.sql <<'EOF'\nrm x.ts\nEOF").files).toEqual(['db/migrations/1.sql'])
  expect(shellWrites('mv a.ts b.ts; cp b.ts c.ts; echo x | tee -a d.ts').files).toEqual(['a.ts', 'b.ts', 'c.ts', 'd.ts'])
  expect(shellWrites('git apply fix.patch')).toEqual({ files: [], changes: true })
  expect(shellWrites("python3 - <<'E'\nopen('x.ts','w').write('')\nE").changes).toBe(true)
  for (const c of ['sed -n 1,5p a.ts', 'npm test > out.txt 2>&1', 'ls > /dev/null', 'make > build.log', 'cat a.ts > /tmp/x.ts', 'git status', 'grep x a.ts 2>/dev/null']) expect(`${c}: ${shellWrites(c).changes}`).toBe(`${c}: false`)
})

test('one file passing and the whole suite failing is not flaky; the same check is', () => {
  const r = (passed: boolean, scope: string) => ({ passed, scope, changedSince: false })
  expect(isFlaky({ runs: [r(true, 'a'), r(false, 'b')] })).toBe(false)
  expect(isFlaky({ runs: [r(true, 'a'), r(false, 'a')] })).toBe(true)
  expect(isFlaky({ runs: [{ ...r(false, 'a'), kind: 'environment' }, r(true, 'a')] })).toBe(false)
})

test('what failed before the first change is where the task began', () => {
  const f = { passed: false, fingerprint: 'x', kind: 'logic' as const, changedSince: false }
  expect(nextStep({ runs: [{ ...f, before: true, changedSince: true }, f] }, 0)).toBe('retry')
  expect(nextStep({ runs: [{ ...f, before: true, changedSince: true }, { ...f, changedSince: true }, f] }, 0)).toBe('effort')
  // No change was ever seen: an edit may have gone unseen.
  expect(nextStep({ runs: [{ ...f, before: true }, { ...f, before: true }] }, 0)).toBe('effort')
})

test('a filter that finds nothing, and tests named after failures, are no failures', () => {
  const one = (cmd: string, failed: boolean, out: string) => checkRuns(cmd, failed, out)[0]!.passed
  expect(one('npm test 2>&1 | grep -i fail', true, '')).toBe(null)
  expect(one('npm test 2>&1 | grep -i fail', false, '2 tests failed')).toBe(false)
  expect(one('npm test | tail -5', false, '\u2714 shows 2 errors in the list (1ms)\n\u2139 tests 12\n\u2139 pass 12\n\u2139 fail 0')).toBe(true)
  expect(one('npm test | tail -5', false, '\u2716 adds prices\n\u2139 pass 11\n\u2139 fail 1')).toBe(false)
  expect(outputVerdict('tests/test_a.py::test_reports_2_failures PASSED [50%]\n2 passed in 0.1s')).toBe(true)
  expect(outputVerdict('Tests:       3 passed, 3 total\nnpm ERR! code ELIFECYCLE')).toBe(false)
})

test('a folder changed on the way counts, and a comparison writes nothing', () => {
  expect(shellWrites('cd db/migrations && cat > 001.sql').files).toEqual(['db/migrations/001.sql'])
  expect(shellWrites('cd web && cd ../api && echo x > a.txt; echo y > /srv/b.txt').files).toEqual(['api/a.txt', '/srv/b.txt'])
  expect(shellWrites('cd /tmp/x && echo y > a.txt').files).toEqual([])
  for (const c of ['[[ a > b ]]', '[ "$a" > 3 ]', 'if [[ $x > 2 ]]; then echo hi; fi']) expect(`${c}: ${shellWrites(c).files.join()}`).toBe(`${c}: `)
})

test('very long commands are read in no time', () => {
  const t = Date.now()
  shellWrites(`./run.sh ${'word '.repeat(9900)}`)
  checkRuns(`docker exec app ${'word '.repeat(9900)}`, false, '')
  shellWrites(`python3 -c "${'open('.repeat(40_000)}"`)
  expect(Date.now() - t).toBeLessThan(1000)
})

test('a run with one failing part is no pass, whatever its count of tests says', () => {
  for (const out of [
    'FAIL src/a.test.ts\n  Cannot find module\nTest Suites: 1 failed, 3 passed, 4 total\nTests:       9 passed, 9 total',
    'Test Suites: 1 failed, 3 passed, 4 total\nTests:       9 passed, 9 total',
    '\u2139 tests 12\n\u2139 pass 11\n\u2139 fail 0\n\u2139 cancelled 1',
    ' 12 pass\n 0 fail\n 1 error\nRan 12 tests',
    'Tests:       9 passed, 9 total\nJest: "global" coverage threshold for lines (80%) not met: 71%',
    'Tests:       9 passed, 9 total\nFailed to compile.',
    'Tests: 10, Assertions: 12, Failures: 1.', '** TEST FAILED **',
    'Tests:       9 passed, 9 total\nerror Command failed with exit code 1.', 'Tests:       9 passed, 9 total\nSegmentation fault: 11',
    '\u2716 Failed to compile.\nError: x', '[!] RollupError: x',
    'Tests:       9 passed, 9 total\n ERR_PNPM_RECURSIVE_RUN_FIRST_FAIL  web@1.0.0 test', 'Tests:       9 passed, 9 total\n Failed:    web#test', 'Tests:       9 passed, 9 total\n   \u2716  1/2 failed', 'Tests:       9 passed, 9 total\nKilled',
    '\u001b[31mTests:       1 failed\u001b[0m, 8 passed, 9 total',
  ]) {
    expect(`${out}: ${outputVerdict(out)}`).toBe(`${out}: false`)
    expect(checkRuns('npm test 2>&1 | tail -20', false, out)[0]!.passed).toBe(false)
    expect(checkRuns('npm test && node deploy.js', true, out)[0]!.passed).toBe(false)
  }
  expect(outputVerdict('Test Suites: 4 passed, 4 total\nTests:       9 passed, 9 total')).toBe(true)
  expect(outputVerdict('\u2139 pass 12\n\u2139 fail 0\n\u2139 cancelled 0')).toBe(true)
})

test('words a passing program prints do not make its run a failed one', () => {
  const read = (said: string) => outputVerdict(`${said}\nTest Suites: 4 passed, 4 total\nTests:       9 passed, 9 total`)
  for (const said of ['FAIL safe mode on', 'found 3 errors in the form', 'cancelled 3 orders']) expect(`${said}: ${read(said)}`).toBe(`${said}: true`)
  // A compiler sums up like this too: not a failure, and not a success either.
  expect(read('3 errors')).toBeNull()
})

test('more ways a check says how it went', () => {
  const passed = (command: string, failed: boolean, out: string) => checkRuns(command, failed, out).at(-1)!.passed
  for (const [command, failed, out, want] of [
    ['dotnet test | tail', false, 'Passed!  - Failed:     0, Passed:     5, Skipped:     0, Total:     5', true],
    ['dotnet test | tail', false, 'Failed!  - Failed:     2, Passed:     3, Skipped:     0, Total:     5', false],
    ['! npm test', false, 'Tests: 1 failed, 2 passed, 3 total', false],
    ['! npm test', false, '', false],
    ['! npm test', true, '', true],
    ['if ! npm test; then echo broken; fi', false, 'Tests: 1 failed, 2 passed, 3 total\nbroken', false],
    ['npm test; echo "exit: $?"', false, 'exit: 1', false],
    ['npx tsc --noEmit; echo "exit: $?"', false, 'exit: 0', true],
    ['npm test | tail; echo "exit: $?"', false, 'exit: 0', null],
    ['cd nope && npm test', true, 'cd: no such file or directory: nope', null],
    ['go vet ./... | tail', false, '# example.com/a\n./a.go:5:2: undefined: foo', false],
    ['npx vitest run | tail', false, 'No test files found, exiting with code 1', false],
    ['npm test | tail', false, 'Tests:       9 passed, 9 total\nzsh: segmentation fault  npm test', false],
    ['vendor/bin/phpunit | tail', false, 'OK, but there were issues!\nTests: 5, Assertions: 10, Warnings: 1.', true],
    ['npm run build | tail', false, '\u2713 built in 1.2s', true],
    ['npm run build | tail', false, '\u2713 Compiled successfully', true],
    ['npm run build | tail', false, '\u2713 Compiled successfully\nFailed to compile.', false],
  ] as const) expect(`${command} ${out}: ${passed(command, failed, out)}`).toBe(`${command} ${out}: ${want}`)
  for (const said of ['    FAIL ./cache.json stale', '   2 problems (1 fixed)']) expect(`${said}: ${outputVerdict(`${said}\nTest Suites: 4 passed, 4 total\nTests:       9 passed, 9 total`)}`).toBe(`${said}: true`)
})

test('each printed exit code goes to its own check', () => {
  const runs = (command: string, out: string) => checkRuns(command, false, out).map((r) => r.passed)
  expect(runs('npx tsc --noEmit; echo "tsc exit: $?"; npx eslint src; echo "eslint exit: $?"', 'src/a.ts(1,1): error TS2322: x\ntsc exit: 2\neslint exit: 0')).toEqual([false, true])
  expect(runs('npm test; echo "exit: $?"; npm run lint; echo "exit: $?"', 'Tests: 2 failed, 10 passed, 12 total\nexit: 1\nexit: 0')).toEqual([false, true])
  expect(runs('npm test; echo "a exit: $?"; npm run lint; echo "b exit: $?"', 'a exit: 0\nb exit: 1')).toEqual([true, false])
  expect(runs('npm test; echo "exit: $?"; node run.js', '1 failed\nexit: 1\nprocess finished with exit code 0')).toEqual([false])
  for (const line of ['echo "EXIT_CODE: $?"', 'echo "exit_code=$?"', 'echo "result: $?"']) expect(runs(`npm test; ${line}`, `12 passed\n${line.slice(6, -1).replace('$?', '1')}`)).toEqual([false])
  expect(runs('npm test | tail -5; echo "exit: ${PIPESTATUS[0]}"', '12 passed\nexit: 1')).toEqual([false])
  expect(runs('npm test; code=$?; echo "exit: $code"', '12 passed\nexit: 1')).toEqual([null])
})

test('a good count or a good first step does not hide a failure behind it', () => {
  for (const after of ['=== 1 failed, 3 passed in 0.1s ===', 'Found 1 error in 1 file (checked 3 source files)', '  1 failed\n    [chromium] a.spec.ts:3', 'Abort trap: 6', 'Terminated', 'FATAL ERROR: Reached heap limit', '/bin/sh: line 1: 12345 Killed: 9', 'exit status 1', 'error: script "test" exited with code 1', 'gmake: *** [test] Error 1', 'lerna ERR! x', 'INTERNALERROR> x', 'ERROR: Coverage failure: total of 70 is less than fail-under=90', '  py311: FAIL code 1', 'error: doctest failed', 'ESLint found too many warnings (maximum: 0).', '1 uncaught exception', 'error: Uncaught (in promise) x', '2 interrupted', '3 did not run', '\u2714 10 passed, 2 failed', 'not ok 2 b'])
    for (const before of ['\u2139 fail 0', 'Tests:       9 passed, 9 total', ' 0 fail', '12 passed']) expect(`${before} / ${after}: ${outputVerdict(`${before}\n${after}`)}`).toBe(`${before} / ${after}: false`)
  expect(outputVerdict('12 pass\r\n 0 fail\r\n 1 error\r\n')).toBe(false)
  expect(outputVerdict('FAIL src/b.test.ts (5.123 s, 120 MB heap size)\nTests:       12 passed, 12 total')).toBe(false)
  for (const after of ['Linting and checking validity of types ...\n./a.tsx:3:5\nType error: x', 'Error occurred prerendering page "/x".', '> Build error occurred', 'Next.js build worker exited with code: 1', '5:3  Error: x is unused', 'Error: ENOENT\nNode.js v22.1.0', 'RollupError: Could not resolve'])
    for (const before of ['\u2713 Compiled successfully in 2s', '\u2713 built in 1.2s']) expect(`${after}: ${outputVerdict(`${before}\n${after}`) === true}`).toBe(`${after}: false`)
  for (const good of ['b ... ok (5ms)\nprints 1 failed\nok | 2 passed | 0 failed (10ms)', 'Error: 3 failed\n Test Files  2 passed (2)\n      Tests  9 passed (9)', 'ok 1 a\nnot ok 2 b # TODO later\n# pass 1\n# fail 0']) expect(`${good}: ${outputVerdict(good)}`).toBe(`${good}: true`)
})

test('a check that passes does not make good one that failed in the same line', () => {
  const ended = (command: string, out: string) => commandSignals({ checksPassedAtEnd: null } as never, command, false, out).checksPassedAtEnd
  expect(ended('npx tsc --noEmit; echo "tsc exit: $?"; npx eslint src; echo "eslint exit: $?"', 'error TS2322: x\ntsc exit: 2\neslint exit: 0')).toBe(false)
  expect(ended('npm test; echo "exit: $?"; npm test; echo "exit: $?"', 'exit: 1\nexit: 0')).toBe(true)
})

test('a check whose output went to a file is not judged by what another command prints', () => {
  const one = (command: string, out: string, failed = false) => checkRuns(command, failed, out).at(-1)!.passed
  for (const [command, out] of [
    ['npm test > out.log 2>&1; git log --oneline -3', 'abc make 3 tests pass'], ['npm test > out.log 2>&1; git log --oneline -3', 'abc fix 2 failing tests'], ['npm test &> out.log; tail -3 other.log', 'Tests: 12 passed'],
    ['npm test > /dev/null; cat README.md', '12 passed'], ['bash -c "npm test" > out.log; git log', '3 passed'],
  ] as const) expect(`${command} ${out}: ${one(command, out)}`).toBe(`${command} ${out}: null`)
  expect(one('npm test > out.log 2>&1; tail -3 out.log', 'Tests:       9 passed, 9 total')).toBe(true)
  expect(one('npm test > out.log 2>&1; tail -3 out.log', 'Tests:       1 failed, 9 total')).toBe(false)
  expect(one('npm test > out.log 2>&1 && echo OK || echo FAILED', 'FAILED')).toBe(false)
  expect(one('npm test 2> err.log; echo done', '2 failed')).toBe(false)
  expect(one('npm test > out.log 2>&1', '')).toBe(true)
  expect(one('npm test > out.log 2>&1', '', true)).toBe(false)
})

test("errors in a passing run's log are not its result; another check's are", () => {
  for (const good of ['handled 2 errors in the queue\nok  \tx\t0.1s', 'ERROR:root:1 failed\nRan 1 test in 0.1s\n\nOK', 'ERROR:root:2 failed to connect\n=== 3 passed in 0.1s ===', 'warning: 2 errors suppressed\ntest result: ok. 3 passed; 0 failed', 'Warning: 2 errors suppressed\n  12 passing (30ms)']) {
    expect(`${good}: ${outputVerdict(good)}`).toBe(`${good}: true`)
    expect(checkRuns('make lint | tail; make test | tail', false, good).some((r) => r.passed === true)).toBe(false)
  }
  for (const bad of ['ok  \tx\t0.1s\n3 errors found', 'ok  \tx\t0.1s\nFAIL\ty\t0.2s', 'Ran 2 tests in 0.1s\n\nFAILED (failures=1)', '=== 1 failed, 2 passed in 0.1s ===', '  12 passing (30ms)\n  1 failing', 'Found 2 errors.\n=== 3 passed in 0.1s ===', 'panic: x\nFAIL\tx\t0.1s\nok  \ty\t0.1s']) expect(`${bad}: ${outputVerdict(bad)}`).toBe(`${bad}: false`)
})

test('what the tests of a run that ended well print is not read as its failure', () => {
  const go = (log: string) => `=== RUN   TestX\n${log}\n--- PASS: TestX (0.00s)\nPASS\nok  \texample.com/p\t0.1s`
  // Another program may write into the same output at the same time (make -j), so it is unclear, never a pass.
  for (const log of ['exit status 1', 'FAILED to send mail', "main.go:41:7: expected ';'", 'request failed with status: 500']) expect(`${log}: ${outputVerdict(go(log))}`).toBe(`${log}: null`)
  expect(outputVerdict('=== RUN   TestX\nexit status 1\n--- FAIL: TestX (0.00s)\nFAIL\nFAIL\tx\t0.1s\nok  \ty\t0.1s')).toBe(false)
  expect(outputVerdict(`=== RUN   TestA\nexit status 1\n=== RUN   TestB\n--- PASS: TestB (0.00s)\n--- FAIL: TestA (0.00s)\nFAIL\tx\t0.1s\nok  \ty\t0.1s`)).toBe(false)
  // The others do not say which: unclear, and never a pass.
  const trace = 'Traceback (most recent call last):\n  File "x.py", line 3\nValueError: bad'
  const unclear = [
    `${trace}\n...\nRan 3 tests in 0.001s\n\nOK`, `FAILED to open\n...\nRan 3 tests in 0.001s\n\nOK\nDestroying test database for alias 'default'...`,
    `\n  Cart\nFAILED to open\n    \u2714 a\n\n\n  2 passing (14ms)\n`, `\n  Cart\n1 failing check found\n    \u2714 a\n\n  2 passing (14ms)\n  1 pending\n`,
    'running 2 tests\ntest a ... ok\nerror[E0308]: mismatched\n\ntest result: ok. 2 passed; 0 failed; 0 ignored',
    `===== test session starts =====\ntests/a.py exit status 1\n===== 3 passed in 0.12s =====`,
  ]
  for (const out of unclear) {
    expect(`${out}: ${outputVerdict(out)}`).toBe(`${out}: null`)
    expect(checkRuns('make test | tail -40', false, out)[0]!.passed).toBeNull()
    // Where the check's own exit code is seen, it decides.
    expect(checkRuns('npm test', true, out)[0]!.passed).toBe(false)
  }
  // Before the tests began, after they ended, or in the runner's own words it is a failure as before.
  for (const out of [
    'error TS2304: x\n\n  Cart\n    \u2714 a\n\n  2 passing (14ms)\n', '\n  Cart\n    1) a\n\n  2 passing (14ms)\n  1 failing\n', `${trace}\n===== test session starts =====\n===== 3 passed in 0.12s =====`,
    // A linter beside the tests, coverage that is too low, a package or a build between two that passed.
    go('main.go:12:2: undefined: foo\nmake: *** [lint] Error 1'), go('Tests:       1 failed, 4 passed, 5 total'),
    '===== test session starts =====\nFAIL Required test coverage of 80% not reached. Total coverage: 61.00%\n===== 3 passed in 0.12s =====',
    '\n  A\n    \u2714 a\n\n  1 passing (3ms)\n\nsrc/b.ts(1,1): error TS2304: x\nnpm error code 2\n\n  C\n    \u2714 c\n\n  1 passing (3ms)\n',
    'running 1 test\ntest a ... ok\n\ntest result: ok. 1 passed; 0 failed\nerror[E0425]: no x\nerror: could not compile `b`\nrunning 1 test\ntest b ... ok\n\ntest result: ok. 1 passed; 0 failed',
    '...\nRan 3 tests in 0.1s\n\nOK\nmake: *** [lint] Error 1\n...\nRan 2 tests in 0.1s\n\nOK',
    'Ran 3 tests in 0.1s\n\nOK\nmake: *** [x] Error 1', 'running 1 test\ntest a ... FAILED\ntest result: FAILED. 0 passed; 1 failed\nrunning 1 test\ntest result: ok. 1 passed; 0 failed',
    '===== test session starts =====\nE   assert 1 == 2\n===== 1 failed in 0.1s =====\n===== test session starts =====\n===== 3 passed in 0.12s =====',
  ]) expect(`${out}: ${outputVerdict(out)}`).toBe(`${out}: false`)
})

test('a step that failed before the tests passed is not hidden by their good last word', () => {
  const one = (command: string, out: string) => checkRuns(command, false, out)[0]!.passed
  const pytest = '============================== 12 passed in 0.31s =============================='
  for (const [command, out] of [
    ['nox 2>&1 | tail -40', `nox > black --check .\nwould reformat src/a.py\nnox > Session format failed.\n${pytest}`],
    ['npm run check | tail', '[warn] Code style issues found in the above file. Run Prettier with --write to fix.\n\n  10 passing (20ms)\n'],
    ['make test | tail', 'error: could not compile `a` (lib)\ntest result: ok. 5 passed; 0 failed; 0 ignored'],
    ['make check | tail', 'BUILD FAILED\ntest result: ok. 5 passed; 0 failed; 0 ignored'],
    ['make test | tail', 'Failed!  - Failed:     1, Passed:     4\n=== 3 passed in 0.1s ==='],
  ] as const) expect(`${out}: ${one(command, out)}`).toBe(`${out}: false`)
  // What may be a log's or a wrapper's word is never read as passed.
  for (const [command, out] of [
    ['npm run check | tail', '1 failed, 4 passed in 0.10s\n============ 3 passed in 0.11s ============='],
    ['make check | tail', '2 errors\nok  \tx\t0.1s'], ['make check | tail', '3 errors, 0 warnings, 0 informations\n=== 3 passed in 0.1s ==='],
    ['npm run check | tail', '  10 passing (20ms)\n\nERROR: "format" exited with 1.'],
    ['just test | tail', `${pytest}\nerror: Recipe \`check\` failed on line 4 with exit code 1`],
    ['task test | tail', `${pytest}\ntask: Failed to run task "test": exit status 1`],
    ['go test ./... | tail', 'panic: boom\nok  \tx\t0.1s'],
  ] as const) expect(`${out}: ${one(command, out)}`).toBe(`${out}: null`)
})

test('output that ends in a file is not read off the screen, however it gets there', () => {
  const said = (command: string, out = 'All checks passed!\n') => checkRuns(command, false, out).map((r) => r.passed)
  for (const c of [
    'pytest -q 2>&1 | tail -40 > test.log; ruff check .', 'pytest -q 2>&1 | tee test.log > /dev/null; ruff check .', 'pytest -q >& test.log; ruff check .', 'pytest -q |& tail > test.log; ruff check .',
    '(pytest -q) > test.log 2>&1; ruff check .', '{ pytest -q; } > test.log 2>&1; ruff check .', '(cd web; pytest -q) 2>&1 | tail > t.log; ruff check .', 'for d in a b; do pytest $d; done > t.log 2>&1; ruff check .',
    'bash -c "pytest -q" > test.log 2>&1; ruff check .',
  ]) expect(`${c}: ${said(c).join()}`).toBe(`${c}: ,true`)
  // Read back, under any spelling of its name.
  for (const c of ['npm test > ./out.log 2>&1; tail out.log', 'npm test > "$LOG" 2>&1; tail "${LOG}"', 'npm test 2>&1 | tee out.log > /dev/null; tail out.log', 'npm test 2>&1 | tee out.log', '(npm test 2>&1) | tail']) {
    expect(`${c}: ${said(c, 'Tests:       9 passed, 9 total')}`).toBe(`${c}: true`)
    expect(`${c}: ${said(c, 'Tests:       1 failed, 9 total')}`).toBe(`${c}: false`)
  }
  // Jest writes to standard error: with only the standard output gone, its failure is on the screen.
  expect(said('npx jest > /dev/null; echo done', 'Tests:       1 failed, 5 passed, 6 total\ndone')).toEqual([false])
  expect(said('npx jest > /dev/null 2>&1; echo done', 'Tests:       1 failed, 5 passed, 6 total\ndone')).toEqual([null])
  expect(said('npx jest > /dev/null; ruff check .; echo', 'Found 2 errors.')[0]).toBe(null)
  expect(shellCommands('npm test 2>&1 | tail').map((c) => c.away)).toEqual([undefined, undefined])
  expect(shellCommands('npm test 2>&1 > out.log')[0]!.away).toEqual({ files: ['out.log'], errors: false })
  expect(shellCommands('echo no >&2')[0]!.away).toBeUndefined()
})

test('a clean count of tests does not hide what failed around them', () => {
  const one = (out: string) => checkRuns('npm run check 2>&1 | tail -30', false, out)[0]!.passed
  const good = {
    jest: 'Test Suites: 1 passed, 1 total\nTests:       5 passed, 5 total\nTime:        0.5 s\nRan all test suites.',
    vitest: ' Test Files  1 passed (1)\n      Tests  3 passed (3)\n   Duration  300ms',
    node: 'ℹ tests 12\nℹ pass 12\nℹ fail 0\nℹ cancelled 0\nℹ duration_ms 40',
    pytest: '=== 12 passed in 0.31s ===', go: 'ok  \tx\t0.1s\n?   \texample.com/failure\t[no test files]',
  }
  for (const [name, t] of Object.entries(good)) {
    expect(`${name}: ${one(t)}`).toBe(`${name}: true`)
    for (const bad of ['[warn] Code style issues found in 2 files. Run Prettier with --write to fix.', 'would reformat src/a.py', 'Would reformat: a.py', 'error: could not compile `a` (lib)', 'BUILD FAILED']) expect(`${name}, ${bad}: ${one(`${bad}\n\n${t}`)}`).toBe(`${name}, ${bad}: false`)
    for (const bad of [
      '2 errors, 0 warnings, 0 informations', '1 error in 0.10s', 'src/a.py:1:1: F401 `os` imported but unused', 'ERROR: /r/a.py Imports are incorrectly sorted and/or formatted.', 'cc1: error: unrecognized option', 'sh: ruff: command not found',
      'ruff.....................................................................Failed\n- hook id: ruff\n- exit code: 1',
    ]) expect(`${name}, ${bad}: ${one(`${bad}\n\n${t}`)}`).toBe(`${name}, ${bad}: null`)
    for (const bad of ['error: Recipe `check` failed on line 4 with exit code 1', 'task: Failed to run task "test": exit status 1', 'ERROR: "lint" exited with 1.', 'src/a.py:1:1: F401 `os` imported but unused']) expect(`${name}, then ${bad}: ${one(`${t}\n${bad}`)}`).toBe(`${name}, then ${bad}: null`)
    // A log's own words are no result.
    for (const log of ['Failed to load cache, using defaults', '  Failed to connect, retrying in 1s', '  failed login is refused', 'Failed: 0']) expect(`${name}, ${log}: ${one(`${log}\n\n${t}`)}`).toBe(`${name}, ${log}: true`)
  }
  expect(one(`${good.jest}\n✖  1/3 targets failed`)).not.toBe(true)
  // Two checks in one output: the clean count is the tests', not the linter's.
  expect(checkRuns('npm run lint | tail; npm test | tail', false, `[warn] Code style issues found in 2 files.\n${good.jest}`).some((r) => r.passed)).toBe(false)
})

test('a group counts as its last command: its exit code, its redirect, what follows it', () => {
  const run = (command: string, failed: boolean, out = '') => checkRuns(command, failed, out).map((r) => r.passed)
  for (const c of ['(cd web && npm test) > /dev/null', '(cd web && npm test) > /dev/null 2>&1', '{ npm test; } > /dev/null', '(npm test)', '(npm test) > t.log && echo ok']) expect(`${c}: ${run(c, false)}`).toBe(`${c}: true`)
  expect(run('(cd web && npm test) > /dev/null 2>&1', true)).toEqual([false])
  for (const [out, passed] of [['exit 0', true], ['exit 1', false]] as const) expect(run('(pytest -q) > /dev/null 2>&1; echo "exit $?"', false, out)).toEqual([passed])
  for (const c of ['(pytest -q) > t.log 2>&1', '{ pytest -q; } > t.log 2>&1', '(cd web && npm test) > /dev/null 2>&1']) for (const [out, passed] of [['OK', true], ['FAILED', false]] as const) expect(`${c} ${out}: ${run(`${c} && echo OK || echo FAILED`, false, out)}`).toBe(`${c} ${out}: ${passed}`)
  expect(run('(npm test) || true', false, '')).toEqual([null])
  // Groups inside loops and the other way round.
  for (const c of [
    'for x in a b; do if [ -d $x ]; then pytest $x; fi; done > t.log 2>&1; ruff check .', '(for x in a; do pytest $x; done) > t.log 2>&1; ruff check .', '{ if true; then pytest; fi; } > t.log 2>&1; ruff check .',
    'case $x in a) pytest;; esac > t.log 2>&1; ruff check .', '((pytest)) > t.log 2>&1; ruff check .',
  ]) expect(`${c}: ${run(c, false, 'All checks passed!')}`).toBe(`${c}: ,true`)
  expect(shellWrites('echo hi >& 2').files).toEqual([])
  expect(shellWrites('(echo hi) > a.txt').files).toEqual(['a.txt'])
  expect(shellWrites('{ echo a; echo b; } > b.txt; echo c').files).toEqual(['b.txt'])
})

test('a crash of another program in the same line is not the check failing', () => {
  const run = (command: string, out: string) => checkRuns(command, false, out).map((r) => r.passed)
  const crash = 'TypeError: x is not a function\n    at a.mjs:3:1\n\nNode.js v26.15.0'
  expect(run('claude plugin validate . 2>&1 | grep passed; node tool.mjs 2>&1 | tail -1', '\u2714 Validation passed\nNode.js v26.15.0')).toEqual([null])
  expect(run('python3 edit.py; npm test | tail -3', 'Traceback (most recent call last):\n  File "edit.py", line 3\nKeyError: 1\n 12 pass\n 0 fail')).toEqual([null])
  // With no other program, the crash is the check's own; and a failure it names itself stays one.
  expect(run('npm test | tail -20', `12 passing (20ms)\n${crash}`)).toEqual([false])
  expect(run('npm test | tail -20; node tool.mjs', `Tests: 1 failed, 2 passed, 3 total\n${crash}`)).toEqual([false])
  expect(run('npm test | tail -20; node tool.mjs', crash)).toEqual([false])
})
