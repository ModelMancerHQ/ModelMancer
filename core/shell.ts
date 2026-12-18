// What a shell command line really runs: its commands, how they are joined, which of them are checks
// (tests, builds, linters), which files they write. Words inside quotes, notes and messages
// ("git commit -m 'fix mypy errors'") run nothing. Pure, and a reading, not a shell: what it cannot
// follow it leaves out rather than guess.

/** One command of a line. `joint`: what joins it to the next one (the last: ''). */
export interface ShellCommand {
  words: string[]
  joint: '' | ';' | '&&' | '||' | '|' | '&'
  /** Files its output goes to. */
  writes: string[]
  /** Its standard output does not reach the screen: the files it goes to (its own, a later command's in the pipe, the group's), and whether its error output is gone too. */
  away?: Away
}

export interface Away {
  files: string[]
  errors: boolean
}

const MAX_CHARS = 20_000

/** Takes out here-documents: what they hold is input, not commands. */
function withoutHeredocs(line: string): string {
  const lines = line.split('\n')
  const out: string[] = []
  for (let i = 0; i < lines.length; i++) {
    out.push(lines[i]!)
    const ends = [...lines[i]!.matchAll(/(?<!<)<<(-?)\s*(["']?)([A-Za-z_][\w-]*)\2/g)].map((m) => ({ dash: !!m[1], word: m[3]! }))
    for (const e of ends) while (++i < lines.length && (e.dash ? lines[i]!.trim() : lines[i]) !== e.word);
  }
  return out.join('\n')
}

/** What opens a group, with the word that closes it; several may stand before one command (`do if [ -f x ]`). */
const CLOSER: Readonly<Record<string, string>> = { '{': '}', for: 'done', while: 'done', until: 'done', if: 'fi', case: 'esac' }
const LEADS = /^(?:do|then|else|elif|!|\{|if|while|until)$/

/** A command as read, before it is known where its output ends up. */
interface Parsed {
  words: string[]
  joint: ShellCommand['joint']
  writes: string[]
  stdout?: string
  /** Its error output: to a file, or along with the standard output into the pipe. */
  errors?: 'file' | 'pipe'
}

/** The commands of a line, in order. */
export function shellCommands(raw: string): ShellCommand[] {
  const s = withoutHeredocs(raw.slice(0, MAX_CHARS)).replace(/\\\r?\n/g, ' ')
  const out: Parsed[] = []
  // Groups (`( … )`, `{ …; }`, loops): their commands, and the command that holds their redirect or comes next in the pipe.
  const open: { from: number; closer: string }[] = []
  const groups: { from: number; to: number; away?: Away; errors: boolean; next: number }[] = []
  let closed: { from: number; to: number } | null = null
  const close = (closer: string) => {
    const k = open.map((x) => x.closer).lastIndexOf(closer)
    if (k < 0) return null
    const from = open[k]!.from
    open.length = k
    return { from, to: out.length }
  }
  let words: string[] = []
  let writes: string[] = []
  let word = ''
  let inWord = false
  let target = false
  let stdout: string | undefined
  let errors: Parsed['errors']
  let errorsOnly = false
  let both = false
  const endWord = () => {
    if (!inWord) return
    if (target) {
      if (word === '&1' && errorsOnly) errors = stdout ? 'file' : 'pipe'
      else if (word && !word.startsWith('&')) {
        if (errorsOnly || both) errors = 'file'
        if (!errorsOnly) stdout = word
      }
      if (word && !word.startsWith('&') && !word.startsWith('/dev/')) writes.push(word)
    } else words.push(word)
    word = ''
    inWord = false
    target = false
  }
  const endCommand = (joint: ShellCommand['joint']) => {
    endWord()
    for (const w of words) {
      if (CLOSER[w]) open.push({ from: out.length, closer: CLOSER[w]! })
      if (!LEADS.test(w)) break
    }
    const first = words[0] ?? ''
    // A `( … )` or `{ … }` is its last command as far as the rest of the line goes: what joins it, and its redirect. A loop or an `if` is not.
    const whole = !words.length ? closed : first === '}' && words.length === 1 ? close('}') : null
    const group = whole ?? (/^(?:done|fi|esac)$/.test(first) ? close(first) : null)
    if (group) groups.push({ ...group, ...(stdout ? { away: { files: [stdout], errors: errors === 'file' } } : {}), errors: !!errors, next: joint === '|' ? (whole ? out.length : out.length + 1) : -1 })
    closed = null
    const last = whole && whole.to > whole.from ? out[whole.to - 1] : undefined
    if (last) {
      last.joint = joint
      last.writes.push(...writes)
    } else if (words.length || writes.length || stdout) out.push({ words, joint, writes, ...(stdout ? { stdout } : {}), ...(errors ? { errors } : {}) })
    words = []
    writes = []
    stdout = undefined
    errors = undefined
  }
  for (let i = 0; i < s.length; i++) {
    const ch = s[i]!
    const two = s.slice(i, i + 2)
    if (ch === "'") {
      const end = s.indexOf("'", i + 1)
      word += s.slice(i + 1, end < 0 ? s.length : end)
      inWord = true
      i = end < 0 ? s.length : end
    } else if (ch === '"') {
      inWord = true
      for (i++; i < s.length && s[i] !== '"'; i++) {
        if (s[i] === '\\' && i + 1 < s.length) i++
        word += s[i]
      }
    } else if (ch === '\\') {
      word += s[++i] ?? ''
      inWord = true
    } else if (two === '$(' || ch === '`') {
      // What a substitution runs is an argument here.
      let depth = 0
      const open = i
      if (ch === '`') i = Math.max(i, s.indexOf('`', i + 1) < 0 ? s.length : s.indexOf('`', i + 1))
      else for (i++; i < s.length; i++) if (s[i] === '(') depth++; else if (s[i] === ')' && --depth === 0) break
      word += s.slice(open, i + 1)
      inWord = true
    } else if (ch === '#' && !inWord) {
      while (i + 1 < s.length && s[i + 1] !== '\n') i++
    } else if (ch === '\n' || ch === ';') endCommand(';')
    else if (two === '&&' || two === '||') {
      endCommand(two)
      i++
    } else if (two === '&>' || ch === '>') {
      // `2>` and `1>`: the number is no argument. `2>&1` writes no file.
      errorsOnly = two !== '&>' && inWord && word === '2'
      both = two === '&>'
      if (inWord && /^\d$/.test(word)) {
        word = ''
        inWord = false
      }
      endWord()
      if (two === '&>') i++
      if (s[i + 1] === '>' || s[i + 1] === '|') i++
      target = true
      if (s[i + 1] === '&') {
        i++
        // `>&2`, `>& 2` and `>&-` name no file; `>& out.log` is `&> out.log`.
        const gap = /^[ \t]*(?=(?:\d+|-)(?:[\s;|&)]|$))/.exec(s.slice(i + 1, i + 40))
        if (gap) {
          i += gap[0].length
          word = '&'
          inWord = true
        } else both = true
      }
    } else if (ch === '<') {
      endWord()
      while (s[i + 1] === '<') i++
    } else if (ch === '|') {
      endWord()
      if (s[i + 1] === '&') {
        i++
        errors ??= 'pipe'
      }
      endCommand('|')
    } else if (ch === '&') endCommand('&')
    else if (ch === '(') {
      endCommand(';')
      open.push({ from: out.length, closer: ')' })
    } else if (ch === ')') {
      endCommand(';')
      if (open.at(-1)?.closer === ')') closed = close(')')
    }
    else if (/\s/.test(ch)) {
      if (!target || inWord) endWord()
    } else {
      word += ch
      inWord = true
    }
  }
  endCommand('')
  // From the end: a command in a pipe ends up where the next one does, else in its own redirect.
  const away: (Away | undefined)[] = []
  for (let i = out.length - 1; i >= 0; i--) {
    const c = out[i]!
    away[i] = c.stdout ? { files: [c.stdout], errors: c.errors === 'file' } : c.joint === '|' ? through(out[i + 1], away[i + 1], !!c.errors) : undefined
  }
  // A group's redirect or pipe takes what its commands would have printed.
  for (const g of groups) {
    const to = g.away ?? (g.next < 0 ? undefined : through(out[g.next], away[g.next], g.errors))
    if (to) for (let i = g.from; i < g.to; i++) away[i] ??= { files: to.files, errors: to.errors || !!out[i]!.errors }
  }
  return out.map(({ words, joint, writes }, i) => ({ words, joint, writes, ...(away[i] ? { away: away[i] } : {}) }))
}

/** Where what is piped into a command ends up, when that is not the screen; `tee` writes it to its files as well. */
const through = (c: Parsed | undefined, to: Away | undefined, errors: boolean): Away | undefined =>
  c && to ? { files: [...(c.words[0] === 'tee' ? c.words.slice(1).filter((w) => !w.startsWith('-')) : []), ...to.files], errors } : undefined

const RUNNERS = new Set(['npx', 'bunx', 'pnpx', 'uvx', 'sudo', 'time', 'nice', 'nohup', 'env', 'command', 'exec', 'builtin', 'timeout', 'gtimeout', 'stdbuf', 'caffeinate', 'xvfb-run', 'dotenv', 'cross-env', 'then', 'do', 'else', 'if', 'while', 'until', '!', '{'])
const RUN_PAIRS: Readonly<Record<string, readonly string[]>> = { uv: ['run'], poetry: ['run'], pipenv: ['run'], pdm: ['run'], hatch: ['run'], rye: ['run'], bundle: ['exec'], pnpm: ['exec', 'dlx'], yarn: ['exec', 'dlx'], npm: ['exec'], bun: ['x'], dotenvx: ['run'], direnv: ['exec'] }
/** Options of those that take a value of their own. */
const VALUED = /^(-u|-n|-k|-s|-p|-w|-C|--prefix|--filter|--workspace|--package|--with|--python|--project|--directory|--cwd|--signal|--kill-after)$/

/** How many words after a wrapper are searched for the check it runs. */
const LOOK_AHEAD = 40

const base = (w: string) => w.replace(/^.*[\\/]/, '').replace(/\.(cmd|exe|bat)$/i, '')

/** The command itself, without what only starts it (`sudo`, `npx`, `CI=1`, `timeout 60`, `uv run`, `docker exec app`). */
export function bareWords(words: readonly string[]): string[] {
  let w = [...words]
  for (let n = 0; n < 12 && w.length; n++) {
    const first = base(w[0]!)
    if (/^[A-Za-z_]\w*\+?=/.test(w[0]!)) w = w.slice(1)
    else if (RUNNERS.has(first) || RUN_PAIRS[first]?.includes(w[1] ?? '')) {
      w = w.slice(RUNNERS.has(first) ? 1 : 2)
      while (w[0]?.startsWith('-') && w[0] !== '-') w = w.slice(VALUED.test(w[0]) ? 2 : 1)
      if (/timeout$/.test(first) && /^\d/.test(w[0] ?? '')) w = w.slice(1)
      if (first === 'direnv') w = w.slice(1)
    } else if (/\.sh$/.test(first) || (/^python(\d(\.\d+)?)?$/.test(first) && w[1] === '-m' && !checkName(w))) {
      // A script of the project's that runs what it is given (`with-lock.sh unit python -m pytest`).
      const inner = w.slice(0, LOOK_AHEAD).findIndex((_, i) => i > 0 && !!checkName(w.slice(i, i + LOOK_AHEAD)))
      return inner < 0 ? w : w.slice(inner)
    } else if (/^(docker|podman)(-compose)?$/.test(first)) {
      const at = w.findIndex((x, i) => i > 0 && (x === 'exec' || x === 'run'))
      // The service or image comes first; what runs in it is the first word after that names a program we know.
      const inner = at < 0 ? -1 : w.slice(0, at + LOOK_AHEAD).findIndex((_, i) => i > at + 1 && !!checkName(w.slice(i, i + LOOK_AHEAD)))
      return inner < 0 ? w : w.slice(inner)
    } else break
  }
  return w
}

const CHECK_SCRIPT = /^(test|tests|build|lint|check|checks|typecheck|type-check|types|tsc|e2e|unit|verify|validate)([:._-].*)?$/i
const ALONE = new Set(['pytest', 'py.test', 'jest', 'vitest', 'mocha', 'ava', 'tsc', 'vue-tsc', 'mypy', 'pyright', 'basedpyright', 'eslint', 'oxlint', 'stylelint', 'rubocop', 'rspec', 'phpunit', 'pest', 'phpstan', 'psalm', 'xcodebuild', 'flake8', 'pylint', 'shellcheck', 'golangci-lint', 'staticcheck', 'ctest', 'tox', 'nox', 'bats', 'swiftlint', 'ktlint', 'hadolint', 'actionlint', 'nextest'])
/** Programs whose second word says what they do. */
const SECOND: Readonly<Record<string, RegExp>> = {
  go: /^(test|vet|build)$/,
  cargo: /^(test|build|check|clippy|nextest)$/,
  deno: /^(test|check|lint)$/,
  dotnet: /^(test|build)$/,
  swift: /^(test|build)$/,
  zig: /^(test|build)$/,
  mix: /^(test|compile|credo|dialyzer)$/,
  flutter: /^(test|analyze)$/,
  dart: /^(test|analyze)$/,
  playwright: /^test$/,
  cypress: /^run$/,
  claude: /^plugin$/,
  ruff: /^check$/,
  biome: /^(check|lint|ci)$/,
  next: /^(build|lint)$/,
  vite: /^build$/,
  nx: /^(test|build|lint|e2e|run|run-many|affected)$/,
  turbo: /^(test|build|lint|run|check|typecheck)$/,
  rails: /^test/,
  rake: /^(test|spec)/,
  artisan: /^test$/,
}
const ANYWHERE: Readonly<Record<string, RegExp>> = { mvn: /^(test|verify|package|install|compile)$/, mvnw: /^(test|verify|package|install|compile)$/, gradle: /(^|:)(test|build|check|lint)\w*$/i, gradlew: /(^|:)(test|build|check|lint)\w*$/i, make: CHECK_SCRIPT, gmake: CHECK_SCRIPT, just: CHECK_SCRIPT, task: CHECK_SCRIPT, bazel: /^(test|build)$/ }
/** Asking a tool about itself, or only listing, checks nothing. */
const ASKS = /^(--version|-V|--help|-h|help|--init|--print-config|--showConfig|--listTests|--collect-only|--list|--list-tests|--showconfig|--fixtures|--markers)$/

/** What a check is called in notes ("npm test"), or null when these words run none. */
function checkName(words: readonly string[]): string | null {
  const w = [...words]
  if (!w.length || w.some((x) => ASKS.test(x))) return null
  // `$PY -m pytest`: a variable that can only be Python.
  const p = /^\$\{?\w+\}?$/.test(w[0]!) && w[1] === '-m' ? 'python' : base(w[0]!)
  const args = w.slice(1)
  const plain = args.filter((x) => !x.startsWith('-'))
  if (ALONE.has(p)) return p
  if (/^python(\d(\.\d+)?)?$/.test(p) || p === 'py') {
    const m = args.indexOf('-m')
    if (m >= 0) return args[m + 1] === 'unittest' ? `${p} -m unittest` : checkName(args.slice(m + 1)) ? `${p} -m ${args[m + 1]}` : null
    return base(args[0] ?? '') === 'manage.py' && args[1] === 'test' ? `${p} manage.py test` : null
  }
  if (p === 'node') {
    // A tool run by its file: `node node_modules/eslint/bin/eslint.js src`.
    const file = base(plain[0] ?? '').replace(/\.[cm]?js$/, '')
    return args.includes('--test') ? 'node --test' : /[\\/]/.test(plain[0] ?? '') && (ALONE.has(file) || file === 'prettier') ? checkName([file, ...args.slice(args.indexOf(plain[0]!) + 1)]) : null
  }
  if (p === 'php') return base(args[0] ?? '') === 'artisan' && args[1] === 'test' ? 'php artisan test' : ALONE.has(base(args[0] ?? '')) ? base(args[0]!) : null
  if (p === 'prettier' || p === 'black' || p === 'isort') return args.some((x) => x === '--check' || x === '-c' || x === '-l') ? `${p} --check` : null
  if (/^(npm|pnpm|yarn|bun)$/.test(p)) {
    // `--prefix web`, `-C web`, `--filter api`, `-r`: where it runs, not what.
    const rest: string[] = []
    for (let i = 0; i < args.length; i++) {
      if (args[i] === '--') break
      if (args[i]!.startsWith('-')) i += VALUED.test(args[i]!) && !args[i]!.includes('=') ? 1 : 0
      else rest.push(args[i]!)
    }
    if (p === 'yarn' && rest[0] === 'workspace') rest.splice(0, 2)
    const run = rest[0] === 'run' || rest[0] === 'run-script'
    const script = run ? rest[1] : rest[0]
    if (!script) return null
    if (script === 't' && !run) return `${p} test`
    // Bun runs a script only with `run`, but has its own test and build.
    return CHECK_SCRIPT.test(script) ? `${p} ${run ? 'run ' : ''}${script}` : !run && ALONE.has(script) ? script : null
  }
  if (p === 'claude') return plain[0] === 'plugin' && /^(test|validate)$/.test(plain[1] ?? '') ? `claude plugin ${plain[1]}` : null
  if (SECOND[p]) return plain[0] && SECOND[p]!.test(plain[0]) ? `${p} ${plain[0]}` : null
  if (ANYWHERE[p]) {
    const goal = plain.find((x) => ANYWHERE[p]!.test(x))
    return goal ? `${p} ${goal}` : null
  }
  return null
}

/** The check a command runs, or null. */
export const checkOf = (c: ShellCommand): string | null => {
  const w = bareWords(c.words)
  // `bash run.sh python -m pytest`, as `run.sh python -m pytest`.
  return checkName(w) ?? (/^(ba|z)?sh$/.test(base(w[0] ?? '')) && /\.sh$/.test(w[1] ?? '') ? checkName(bareWords(w.slice(1))) : null)
}

/** The commands of a line with those a shell inside it runs (`bash -lc "npm test"`). */
export function allCommands(line: string, depth = 0): ShellCommand[] {
  return shellCommands(line).flatMap((c) => {
    const w = bareWords(c.words)
    const at = /^(ba|z|da|k)?sh$/.test(base(w[0] ?? '')) ? w.findIndex((x) => /^-[a-z]*c$/.test(x)) : -1
    const inner = at > 0 && depth < 2 && w[at + 1] ? allCommands(w[at + 1]!, depth + 1) : []
    if (!inner.length) return [c]
    const shown = inner.map((x) => (c.away && !x.away ? { ...x, away: c.away } : x))
    const last = shown.at(-1)!
    return [...shown.slice(0, -1), { ...last, joint: c.joint, writes: [...last.writes, ...c.writes] }]
  })
}

/** What git is asked to do ("commit", "push"), with its arguments; null when this is no git command. */
export function gitVerb(c: ShellCommand): { verb: string; args: string[] } | null {
  const w = bareWords(c.words)
  if (base(w[0] ?? '') !== 'git') return null
  let i = 1
  while (w[i]?.startsWith('-')) i += /^(-C|-c|--git-dir|--work-tree|--namespace)$/.test(w[i]!) ? 2 : 1
  return w[i] ? { verb: w[i]!, args: w.slice(i + 1) } : null
}

export interface ShellWrites {
  /** Files it writes, where the line names them. */
  files: string[]
  /** It changes files, named or not (a patch applied, a script that writes). */
  changes: boolean
}

/** What a run leaves behind, not work: logs and the like. */
const OUTPUT = /\.(log|out|err|tmp|pid|coverage)$|(^|\/)(coverage|node_modules|dist|build|target|\.cache)(\/|$)/i
const isFile = (w: string) => !OUTPUT.test(w) && !!w && !/[*?$`{}]/.test(w) && !w.startsWith('-') && !/^(\/tmp\/|\/private\/tmp\/|\/var\/folders\/|\/dev\/)/.test(w)

const SCRIPT_WRITES = /\b(write_text|write_bytes|writeFile(Sync)?|File\.write)\b|\bopen\([^()\n]{0,200}['"][wa]b?\+?['"]/

/** A file named in a folder, with `..` and `.` worked out. */
function inFolder(dir: string, file: string): string {
  if (!dir || /^([~/]|[A-Za-z]:[\\/])/.test(file)) return file
  const out: string[] = []
  for (const part of `${dir}/${file}`.split('/')) {
    if (part === '.' || (part === '' && out.length)) continue
    if (part === '..' && out.length && out.at(-1) !== '..' && out.at(-1) !== '') out.pop()
    else out.push(part)
  }
  return out.join('/')
}

/** Which files a line changes. Work in temporary folders is left out. */
export function shellWrites(line: string): ShellWrites {
  const files: string[] = []
  let changes = false
  // Where a `cd` before it went: the files are named from there.
  let dir = ''
  const add = (...names: string[]) => files.push(...names.map((f) => inFolder(dir, f)).filter(isFile))
  const scripted = SCRIPT_WRITES.test(line.slice(0, MAX_CHARS))
  for (const c of allCommands(line)) {
    const w = bareWords(c.words)
    const p = base(w[0] ?? '')
    if (p === 'cd' || p === 'pushd') {
      const to = w.slice(1).find((x) => !x.startsWith('-'))
      if (to && c.joint !== '|' && c.joint !== '||') dir = inFolder(dir, to)
      continue
    }
    // In a test, `>` compares.
    if (/^(\[\[?|\(\(|test)$/.test(p)) continue
    // What a check prints into a file is its output.
    if (!checkOf(c)) add(...c.writes.filter(isFile))
    const args = w.slice(1)
    const plain = args.filter((x) => !x.startsWith('-'))
    if (/^g?sed$/.test(p) && args.some((x) => /^(-[a-zA-Z]*i|--in-place)/.test(x))) {
      // The first word that is no option is the script, unless -e or -f gave it (its value is no file either). BSD's `-i ''` leaves an empty word.
      const value = /^(-[a-zA-Z]*[ef]|--expression|--file)$/
      const given = args.some((x) => value.test(x) || /^(--expression|--file)=/.test(x))
      const names = args.filter((x, i) => x && !x.startsWith('-') && !value.test(args[i - 1] ?? ''))
      add(...names.slice(given ? 0 : 1).filter(isFile))
      changes = true
    } else if (p === 'perl' && args.some((x) => /^-[a-zA-Z]*i/.test(x))) {
      add(...plain.slice(1).filter(isFile))
      changes = true
    } else if (p === 'tee') add(...plain.filter(isFile))
    else if (p === 'patch') changes = true
    else if (p === 'mv' || p === 'cp' || p === 'rm') {
      const named = plain.filter(isFile)
      add(...(p === 'cp' ? named.slice(-1) : named))
    } else if (/^(python(\d(\.\d+)?)?|node|ruby|perl)$/.test(p) && scripted) changes = true
    else {
      const g = gitVerb(c)
      if (g && (/^(apply|am|cherry-pick|merge|rebase|revert|restore|pull)$/.test(g.verb) || (g.verb === 'stash' && /^(pop|apply)$/.test(g.args[0] ?? '')) || (g.verb === 'checkout' && g.args.includes('--')) || (g.verb === 'reset' && g.args.includes('--hard')))) changes = true
      else if ((p === 'prettier' && args.some((x) => x === '--write' || x === '-w')) || (/^(eslint|ruff|biome|rubocop|stylelint)$/.test(p) && args.some((x) => /^(--fix|--write|-a|-A|--apply)$/.test(x))) || (p === 'ruff' && plain[0] === 'format') || (/^(gofmt|goimports)$/.test(p) && args.includes('-w'))) changes = true
    }
  }
  const own = [...new Set(files.map((f) => f.replace(/^\.\//, '')))]
  return { files: own, changes: changes || own.length > 0 }
}
