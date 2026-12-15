// The steps that take no thought: an allowlist of fixed forms, each matched from beginning to end. A
// question is none of them: which ones are quick cannot be told from their words ("which endpoints lack
// auth checks", "can I get a CSV export"), and work at too little effort costs more than it saves.

import { any, maybe, opening, POLITE, whole } from './classify-words'

const LENGTHS = ['k?m', 'miles?', 'met(?:er|re)s?', '[cm]m', 'inch(?:es)?', 'feet', 'foot', 'ft', 'yards?']
const WEIGHTS = ['k?g', 'grams?', 'kilos?', 'pounds?', 'lbs?', 'ounces?', 'oz']
const VOLUMES = ['lit(?:er|re)s?', 'gallons?']
const SPEEDS = [String.raw`km\/h`, 'mph']
const TEMPERATURES = ['°? ?[cfk]', 'celsius', 'fahrenheit', 'kelvin']
const MONEY = ['dollars?', 'euros?', 'usd', 'eur', 'gbp', 'chf']
const DATA = ['bytes?', '[kmgt]i?b', 'bits?']
const TIMES = ['ms', 'seconds?', 'minutes?', 'hours?', 'days?']
const SCREEN = ['px', 'r?em', 'pt']
const UNIT = any(...LENGTHS, ...WEIGHTS, ...VOLUMES, ...SPEEDS, ...TEMPERATURES, ...MONEY, ...DATA, ...TIMES, ...SCREEN)

/** "convert 5 miles to km" */
const CONVERSION = whole(opening('please', 'can you', 'could you'), String.raw`convert\s+-?[\d.,]+ ?${UNIT}\s+(?:to|into|in)\s+${UNIT}`)

/** Git's everyday steps and the formatter. */
const STEP = any(
  `${any('write', 'draft', 'suggest', 'give me', 'make')} ${maybe('a ', 'the ', 'me a ')}${maybe('short ', 'good ')}commit message`,
  `commit${maybe(` ${any('it', 'this', 'that', 'these', 'everything', 'all', 'the changes?', 'my changes?')}`)}(?: and push(?: it)?)?`,
  `push${maybe(' it', ` to ${any('origin', 'main', 'remote')}`)}`,
  `run (?:the )?${any('lint(?:er)?', 'formatter', 'prettier', 'type ?check')}`,
  'format (?:it|the (?:file|code))',
  'git (?:status|log|diff)',
  String.raw`show (?:me )?(?:the )?(?:git )?${any('status', 'diff', 'log', String.raw`(?:last|latest|recent) (?:\d+ )?commits?`)}`,
)
const ROUTINE = whole(POLITE, STEP, `(?: ${any(`for ${any('this', 'that', 'it', '(?:these|the|my)(?: staged)? changes')}`, 'again', 'now', 'please')})*`)

/** Which tests: "unit", "npm", "frontend". */
const TEST_KIND = any('unit', 'integration', 'e2e', 'end-to-end', 'smoke', 'regression', 'full', 'whole', 'entire', 'npm', 'yarn', 'pnpm', 'bun', 'go', 'cargo', 'jest', 'vitest', 'type', 'frontend', 'backend', 'api', 'web')
const CHECK = any('tests?', 'test suite', 'suite', 'lint(?:er)?', 'type ?check', 'checks', 'build', 'pytest', 'jest', 'vitest')
const FLAG = String.raw`--?[\w-][\w=.\/-]*`
/** A path, and no document: "run the checks in PLAN.md" is work. */
const PATH = String.raw`(?:in |for )?(?!\S*\.(?:md|mdx|txt|rst|adoc|docx?|pdf|html?)\b)[\w@-]*[.\/][\w@.\/:-]*`
const THE_RESULT = any(
  ' (?:the |all |any )?(?:results?|output|failures?|errors?|summary|status)',
  ' what (?:fails?|failed|breaks?|broke)',
  ' how (?:it|they) went',
  ' (?:if|whether) (?:it|they|everything|all(?: of them)?) pass(?:es|ed)?',
)
/** Runs the checks and says how they went, nothing more: a path or a flag may follow, no other words. */
const RUN_AND_TELL = whole(
  POLITE,
  String.raw`(?:run|re-?run|execute)\s+(?:the |all |my |our )*(?:${TEST_KIND}[ -]){0,3}${CHECK}`,
  `(?: ${any(FLAG, PATH)})*(?: (?:again|now|please|once more))*`,
  `(?:,? and (?:then )?(?:(?:tell|show|give) me|report|say)${THE_RESULT}?)?`,
)

const GREETING = whole(any('hi', 'hello', 'hey', 'hallo', 'hi there', 'hey there', 'good (?:morning|evening|afternoon)', 'guten (?:morgen|tag|abend)', 'servus', 'moin'), '(?: (?:claude|there))?')
export const greets = (own: string): boolean => GREETING.test(own)

export const quickAsk = (t: string, length: number): boolean => length <= 120 && !/\n/.test(t) && (ROUTINE.test(t) || RUN_AND_TELL.test(t) || CONVERSION.test(t))
