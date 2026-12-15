// Word lists the message patterns share, and how a pattern is put together from them. A form is a
// piece of a regular expression; a list of forms reads better than one line of eight hundred characters.

/** Any one of these forms. */
export const any = (...forms: readonly string[]): string => `(?:${forms.join('|')})`
/** One of these, or none. */
export const maybe = (...forms: readonly string[]): string => `${any(...forms)}?`
/** Words people open with, as many as they like, each followed by a space or comma. */
export const opening = (...words: readonly string[]): string => String.raw`(?:${any(...words)}[\s,]+)*`
/** The message from beginning to end, with any closing . ! or ? */
export const whole = (...parts: readonly string[]): RegExp => new RegExp(String.raw`^\s*${parts.join('')}\s*[.!?]*\s*$`, 'i')
/** Anywhere in the message, as words of their own. */
export const says = (...forms: readonly string[]): RegExp => new RegExp(String.raw`\b${any(...forms)}\b`, 'i')

/** How a request for something small is opened. */
export const POLITE = opening('please', 'pls', 'now', 'then', 'ok', 'can you', 'could you')
/** Where a clause starts. */
export const CLAUSE = String.raw`^|[,.;:!?]\s*`

/** Texts people ask for or about. */
export const DOCUMENTS = ['text', 'email', 'doc', 'docs', 'documentation', 'readme', 'guide', 'post', 'blog post', 'report', 'proposal', 'spec', 'letter', 'summary', 'changelog', 'release notes']

/** Verbs that start work of their own. */
const BUILDS = ['add', 'fix', 'implement', 'build', 'create', 'write', 'migrate', 'refactor', 'remove', 'rename', 'move', 'replace', 'rewrite', 'set ?up', 'debug', 'investigate', 'review', 'upgrade']
/** Verbs that change what is there. */
const CHANGES = ['change', 'update', 'delete', 'drop', 'deploy', 'release', 'make', 'handle', 'support', 'bump', 'rotate']
export const STARTING_VERBS = [...BUILDS, 'port', 'convert']
export const ASKING_VERBS = [...BUILDS, ...CHANGES, 'run', 'check']
export const ORDERING_VERBS = [
  ...STARTING_VERBS, ...CHANGES,
  'install', 'integrate', 'generate', 'redesign', 'restructure', 'clean', 'split', 'merge', 'extend', 'finish', 'put', 'turn', 'hook', 'wire', 'adjust', 'test', 'translate',
]
