// What a shell command really runs, and how its checks went.

import { expect, test } from 'claude-code/testing'

import { checkKey, checkRuns, isFlaky, nextStep, outputVerdict } from '../core/failures'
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
  expect(shellCommands('a "b c" && d | e; f & g').map((c) => [c.words, c.then])).toEqual([[['a', 'b c'], '&&'], [['d'], '|'], [['e'], ';'], [['f'], '&'], [['g'], '']])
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
  for (const said of ['FAIL safe mode on', '3 errors', 'cancelled 3 orders']) expect(`${said}: ${outputVerdict(`${said}\nTest Suites: 4 passed, 4 total\nTests:       9 passed, 9 total`)}`).toBe(`${said}: true`)
})
