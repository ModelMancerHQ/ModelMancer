// Words that name a kind of work, read from the person's own prose, and how hard to undo or vague it is.

import { any, DOCUMENTS, says } from './classify-words'
import type { Category } from './models'

// The person's own words: pasted logs, code and quotes carry words like "security" or "migration"
// that say nothing about the task, so classification reads only the prose around them.

const FENCED = /```[\s\S]*?(```|$)/g

const PASTED = /<pasted_content[\s\S]*?(<\/pasted_content[^>]*>|$)/g

const QUOTED_LINE = /^[ \t]*>.*$/gm

const LOG_LINE = /^.*(\bat [\w.$<>]+\(|Traceback \(most recent|^[ \t]*File ".*", line \d+|\b(ERROR|WARN|INFO|DEBUG)\b[\s:\]]|^[ \t]*\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}).*$/gm

export function ownWords(text: string): string {
  return text.replace(FENCED, ' ').replace(PASTED, ' ').replace(QUOTED_LINE, ' ').replace(LOG_LINE, ' ').replace(/\s+/g, ' ').trim()
}

export interface Signal {
  id: string
  label: string
  category: Category
  /** Strength: 3 decisive, 2 strong, 1 hint. */
  weight: number
  /** Risky work: effort at least one rung up. */
  risky?: boolean
  re: RegExp
}

const HOW_OFTEN = '(?:sometimes|occasionally|randomly|at random|every so often|once in a while|now and then|from time to time|every few (?:runs|hours|days|requests)|not always|comes and goes)'

const GOES_WRONG = "(?:fail\\w*|hang\\w*|crash\\w*|freez\\w*|stuck|stall\\w*|tim(?:es?|ing) out|wrong|missing|empty|blank|null|undefined|twice|duplicat\\w*|los(?:es?|ing|t)|drop(?:s|ped)?|disappear\\w*|stops?|slow|error\\w*|break\\w*|(?:does|do|is|are)(?: not|n'?t))"

export const SIGNALS: Signal[] = [
  { id: 'prod-review', label: 'review before release', category: 'review', weight: 3, risky: true, re: /\b(senior review(er)?|review(ing)? (this|the|my|a)? ?(diff|branch|pr|pull request|change|changes|code)?.{0,60}before (it is |it's |we |they are )?(deploy|merg|releas|ship|go(ing)? live)|pre-?(deploy|release|merge) review|production readiness|go[- ]live (check|review)|sign[- ]?off)/i },
  { id: 'review', label: 'code review', category: 'review', weight: 2, re: /\b(review (this|the|my|our)? ?(diff|pr|pull request|change|changes|code|branch|commit)|code review|look over (the|my) (code|changes))\b/i },
  { id: 'security', label: 'security', category: 'security', weight: 3, risky: true, re: /\b(security|vulnerab\w*|exploit\w*|authenticat\w*|authori[sz]ation|oauth|jwt|cryptograph\w*|encrypt\w*|secrets?|credentials?|permission model|xss|csrf|sql injection|kyc|pii|gdpr|dsgvo|sicherheit)\b/i },
  { id: 'migration', label: 'data migration', category: 'security', weight: 3, risky: true, re: /\b(migrat(e|ion|ions|ing)|schema change|backfill|data loss|drop (table|column)|irreversible|rollback plan)\b/i },
  { id: 'architecture', label: 'architecture', category: 'architecture', weight: 3, re: /\b(adr[- ]?\d*|architecture|architectural|system design|design (the|a|our) (system|service|schema|api|data model)|architektur)\b/i },
  { id: 'decision', label: 'choosing between options', category: 'architecture', weight: 2, re: /\b(trade-?offs?|which (approach|option|design|stack|model|library) (is|should|would)|should (we|i) (use|build|buy|go with|choose|switch|pick)|build (vs\.?|or) buy|pros and cons|compare (the )?(options|approaches|alternatives)|entscheid\w*)\b/i },
  { id: 'strategy', label: 'strategy', category: 'business', weight: 2, re: /\b(strategy|strategic|roadmap|business case|go-to-market|pricing model|strategie)\b/i },
  { id: 'reasoning', label: 'hard analysis', category: 'reasoning', weight: 3, re: /\b(prove|proof|statistical(ly)?|significan(t|ce)|enough data|(numbers|data) (support|show)|validate (the |our )?(hypothesis|findings)|methodolog\w*|research paper|publish (a |our |the )?(paper|findings|study|results)|is (it|this) (worth|significant|real)|backtest\w*|regression analysis|probabilit\w*|expected value)\b/i },
  { id: 'debug-hard', label: 'hard debugging', category: 'debugging', weight: 3, risky: true, re: /\b(root[- ]cause|race condition|deadlock|memory leak|heisenbug|flaky|intermittent\w*|still (fails|failing|broken|not working)|tried everything|can'?t figure out|cannot figure out|no idea why|outage|incident)\b/i },
  // A fault that comes and goes, in the words people use for it: how often, near what goes wrong.
  { id: 'debug-rare', label: 'a fault that comes and goes', category: 'debugging', weight: 3, re: new RegExp(String.raw`\b${HOW_OFTEN}\b[^.!?\n]{0,80}\b${GOES_WRONG}|\b${GOES_WRONG}\b[^.!?\n]{0,80}\b${HOW_OFTEN}\b`, 'i') },
  { id: 'debug-why', label: 'finding a cause', category: 'debugging', weight: 2, re: /\b(figure|find|work) out (why|what'?s (wrong|causing|going on|happening))\b|\bwhat'?s causing\b|\bwhy (is|are|does|do|did|was|were|would|has|have)(n'?t)?\b[^.!?\n]{0,80}\b(not|never|no longer|stop(ped|s)?|suddenly|twice|wrong|missing|empty|null|undefined|slower|different|fail\w*|break\w*|hang\w*)\b|\bwhy (is|are|does|do|did|was|were|has|have)n'?t\b/i },
  { id: 'debug', label: 'debugging', category: 'debugging', weight: 2, re: /\b(debug\w*|bug|crash\w*|exception|stack ?trace|error|fails?|failing|broken|doesn'?t work|not working|regression)\b/i },
  { id: 'money', label: 'money or trading logic', category: 'security', weight: 2, risky: true, re: /\b(payments?|billing|invoic\w*|arbitrage|trading|order[- ]?book|pnl|p&l|risk model|refunds?|apple pay|google pay|paypal|stripe|checkout (flow|total|logic)|account balances?|vat|sales tax)\b/i },
  { id: 'research', label: 'research', category: 'research', weight: 2, re: /\b(research|investigate|compare|comparison|survey|literature|market (analysis|research)|find out|look into|recherch\w*)\b/i },
  { id: 'writing', label: 'writing', category: 'writing', weight: 2, re: says('write (?:a|an|the) (?:doc|document|report|email|post|readme|proposal|summary|spec|guide|letter)', 'draft', `rewrite (?:this|the|our) ${any(...DOCUMENTS)}`, 'business case', 'documentation', 'release notes', 'changelog', 'blog post') },
  { id: 'orchestration', label: 'long multi-agent work', category: 'orchestration', weight: 2, re: says('end[- ]to[- ]end', '(?:whole|entire) (?:system|codebase|repo|app)', 'across (?:all|every) (?:services|modules|repos|files)', '(?:big|major) refactor', String.raw`rewrite (?:the|our)(?! ${any(...DOCUMENTS)}\b)`, String.raw`orchestrat\w*`, 'multiple agents', 'fan out') },
  // Handed over for hours with nobody there to ask.
  { id: 'alone', label: 'long work on its own', category: 'orchestration', weight: 3, re: says(
    'overnight', 'over night', 'over the weekend', 'unattended',
    "while (?:i(?:'| a)?m|we(?:'| a)?re) (?:asleep|sleeping|away|out|gone|offline|on holiday)",
    "i(?:'| wi)ll (?:be (?:asleep|away|offline|back (?:tomorrow|on monday|in the morning))|check (?:in|back) (?:tomorrow|in the morning))",
    String.raw`i(?:'| a)?m (?:off|away|offline|out|gone|leaving|going to bed)\b.{0,30}\b(?:night|day|weekend|week|until|till|tomorrow)`,
    "(?:don'?t|do not) (?:stop|come back|ask me) (?:until|till|anything|before)",
    'keep (?:going|working) (?:until|till)',
  ) },
  { id: 'terminal', label: 'terminal work', category: 'terminal', weight: 1, re: /\b(run (the )?(tests?|build|script|command|migration)|deploy|ci\b|pipeline|docker|kubectl|terraform|install|bash|shell|cron)\b/i },
  { id: 'read', label: 'read-only', category: 'read', weight: 1, re: /^\s*(what|where|which|how (does|do|is)|explain|summari[sz]e|find|show me|list|is there|does (it|this|the))\b/i },
  { id: 'small', label: 'small edit', category: 'small-edit', weight: 2, re: /\b(rename|typos?|spelling|misspell\w*|punctuation|formatting|reformat|lint fix|bump (the )?version|one[- ]liner|one[- ]line (fix|change|edit)|small (fix|change|tweak)|reword\w*|rephrase|wording)\b/i },
  { id: 'production', label: 'production', category: 'coding', weight: 1, risky: true, re: /\b(production|prod|live (system|data|users)|customer (data|records|accounts)|produktion)\b/i },
  // Topics: specific kinds of work mapped onto the categories that carry benchmark data.
  { id: 't-concurrency', label: 'concurrency', category: 'debugging', weight: 2, risky: true, re: /\b(concurren\w*|async\w*|await|thread(s|ing)?|mutex|locks?|atomic|parallelism|event loop|goroutines?|channels?)\b/i },
  { id: 't-sync', label: 'keeping copies in step', category: 'architecture', weight: 2, re: /\b(offline[- ]first|offline (sync\w*|mode|support|editing)|sync (protocol|engine|layer)|conflict resolution|multi[- ]device|distributed (system|lock|transaction)s?|eventual(ly)? consisten\w*|crdts?|consensus)\b/i },
  { id: 't-signin', label: 'sign-in', category: 'security', weight: 2, risky: true, re: /\b((refresh|access|session|login|auth) tokens?|log(s|ged|ging)? (users?|people|me|them|everyone) out|password reset|session (handling|expiry|hijack\w*)|breach(ed)?)\b/i },
  { id: 't-performance', label: 'performance', category: 'debugging', weight: 2, re: /\b(performance|optimi[sz]e|slow|latency|throughput|profiling|profiler|bottleneck|memory usage|n\+1|benchmark)\b/i },
  { id: 't-sql-opt', label: 'query optimization', category: 'reasoning', weight: 2, re: /\b(query plan|explain analyze|slow quer(y|ies)|optimi[sz]e (the |this |our )?(query|queries|sql)|missing index|index(es)? (for|on) )/i },
  { id: 't-sql', label: 'SQL', category: 'coding', weight: 1, re: /\b(sql|postgres(ql)?|mysql|sqlite|clickhouse|bigquery|snowflake)\b/i },
  { id: 't-data', label: 'data and ML', category: 'reasoning', weight: 2, re: /\b(numpy|dataframes?|pandas (df|dataframe|groupby|merge)|jupyter|machine learning|model training|feature engineering|linear regression|logistic regression|classifier|etl|data pipeline)\b/i },
  { id: 't-api', label: 'API design', category: 'architecture', weight: 2, re: /\b(api design|design (the|an|our) api|rest(ful)? api|graphql schema|openapi|endpoint design|versioning|(api|interface|data|type|consumer) contracts?|contract tests?)\b/i },
  { id: 't-infra', label: 'infrastructure', category: 'terminal', weight: 2, risky: true, re: /\b(terraform|kubernetes|k8s|helm|ansible|cloudformation|infra(structure)?|devops|load balancer|dns|vpc|iam)\b/i },
  { id: 't-deps', label: 'dependency upgrade', category: 'coding', weight: 2, risky: true, re: /\b(upgrade|bump|update) (the )?(dependenc\w*|packages?|framework|react|next(\.js)?|django|rails|node|python|java|spring|angular|vue)\b|\bmajor version\b/i },
  { id: 't-tests', label: 'writing tests', category: 'coding', weight: 1, re: /\b(write|add|improve) (unit |integration |e2e )?tests?\b|\btest coverage\b/i },
  { id: 't-refactor', label: 'refactoring', category: 'coding', weight: 1, re: /\b(refactor\w*|clean ?up|restructure|extract (a |the )?(function|class|module)|dedupe|simplify)\b/i },
  { id: 't-frontend', label: 'frontend', category: 'coding', weight: 1, re: /\b(css|tailwind|react|vue|svelte|component|layout|responsive|ui|ux|frontend|front-end)\b/i },
  { id: 't-regex', label: 'regex and parsing', category: 'coding', weight: 1, re: /\b(regex|regular expression|parser|parsing|tokeni[sz]er|grammar)\b/i },
  { id: 't-docs', label: 'docs', category: 'writing', weight: 2, re: /\b(readme|docstring|api docs|documentation|comments?)\b/i },
  { id: 'build', label: 'building', category: 'coding', weight: 1, re: /\b(implement|build|add|create|refactor|feature|endpoint|component|integrat\w*|fix)\b/i },
]

export const THINK_HARD = /\b(think (?:(?:really|very|extra|super|so|long and) )?(hard|harder|deeply|carefully)|(double|triple)[- ]check (everything|all)|take your time|(can'?t|cannot|must not) (afford to )?(get|go) (this |it )?wrong|be (very |extra )?thorough|get this right|high[- ]stakes|best possible|very careful(ly)?)\b/i

export const THINK_MAX = /\b(ultrathink|max(imum)? effort|think as hard as (you can|possible))\b/i

export function signalsIn(text: string): Signal[] {
  return SIGNALS.filter((s) => s.re.test(text))
}

export const riskyWords = (t: string) => IRREVERSIBLE.test(t) || signalsIn(t).some((s) => s.risky && s.weight >= 2)

// Difficulty signals beyond the topic: how hard to undo, how vague.
export const IRREVERSIBLE = /\b(force[- ]push|push --force|rm -rf|delete (all|the) (\w+ ){0,2}(data|records|users|rows|bucket|backups?)|drop (the )?(\w+ ){0,2}(database|table|schema|collection)s?|truncate|purge|wipe|prod(uction)? deploy|deploy (to )?prod(uction)?|rotate (the )?(keys?|secrets?)|irreversible|(cannot|can'?t|can not|could not|couldn'?t) be (undone|reversed|recovered|rolled back)|no (way back|undo))\b/i

const AMBIGUOUS = /^\s*(make it (better|work|nicer|faster)|fix it|something'?s (off|wrong)|it'?s (broken|weird)|clean (this|it) up|improve (this|it)|do (the|your) (thing|magic))\s*[.!?]*\s*$/i

export function difficultyOf(text: string): { irreversible: boolean; ambiguous: boolean } {
  return { irreversible: IRREVERSIBLE.test(text), ambiguous: AMBIGUOUS.test(text) }
}
