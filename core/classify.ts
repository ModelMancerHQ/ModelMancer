// Reads text and decides what kind of work it is. Pure functions, no I/O.

import type { Category } from './models'
import { inEnglish } from './german'
import { APP_BRIEF, beyondCode, CODE, FILE, othersSee, SENSITIVE, SOFTWARE_RISK } from './kinds'
import { type FeedbackReason, REASONS_FOR } from './learn'

// ---------------------------------------------------------------------------------------------
// The person's own words: pasted logs, code and quotes carry words like "security" or "migration"
// that say nothing about the task, so classification reads only the prose around them.

const FENCED = /```[\s\S]*?(```|$)/g
const PASTED = /<pasted_content[\s\S]*?(<\/pasted_content[^>]*>|$)/g
const QUOTED_LINE = /^[ \t]*>.*$/gm
const LOG_LINE = /^.*(\bat [\w.$<>]+\(|Traceback \(most recent|^[ \t]*File ".*", line \d+|\b(ERROR|WARN|INFO|DEBUG)\b[\s:\]]|^[ \t]*\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}).*$/gm

export function ownWords(text: string): string {
  return text.replace(FENCED, ' ').replace(PASTED, ' ').replace(QUOTED_LINE, ' ').replace(LOG_LINE, ' ').replace(/\s+/g, ' ').trim()
}

// ---------------------------------------------------------------------------------------------
// Signals, in English; German requests are read through german.ts.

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
  { id: 'writing', label: 'writing', category: 'writing', weight: 2, re: /\b(write (a|an|the) (doc|document|report|email|post|readme|proposal|summary|spec|guide|letter)|draft|rewrite (this|the|our) (text|email|doc|docs|documentation|readme|guide|post|blog post|report|proposal|spec|letter|summary|changelog|release notes)|business case|documentation|release notes|changelog|blog post)\b/i },
  { id: 'orchestration', label: 'long multi-agent work', category: 'orchestration', weight: 2, re: /\b(end[- ]to[- ]end|whole (system|codebase|repo|app)|entire (system|codebase|repo|app)|across (all|every) (services|modules|repos|files)|big refactor|major refactor|rewrite (the|our)(?! (text|email|doc|docs|documentation|readme|guide|post|blog post|report|proposal|spec|letter|summary|changelog|release notes)\b)|orchestrat\w*|multiple agents|fan out)\b/i },
  // Handed over for hours with nobody there to ask.
  { id: 'alone', label: 'long work on its own', category: 'orchestration', weight: 3, re: /\b(overnight|over night|over the weekend|while (i('| a)?m|we('| a)?re) (asleep|sleeping|away|out|gone|offline|on holiday)|i('| wi)ll (be (asleep|away|offline|back (tomorrow|on monday|in the morning))|check (in|back) (tomorrow|in the morning))|i('| a)?m (off|away|offline|out|gone|leaving|going to bed)\b.{0,30}\b(night|day|weekend|week|until|till|tomorrow)|unattended|(don'?t|do not) (stop|come back|ask me) (until|till|anything|before)|keep (going|working) (until|till))\b/i },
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

// ---------------------------------------------------------------------------------------------
// Message kinds

export type MessageKind = 'new-task' | 'follow-up' | 'approval' | 'progress' | 'negative' | 'positive'

/** A resumed or compacted session opens with a summary of the earlier conversation: not a new task. */
const RESUMED = /^\s*(This session is being continued from a previous conversation|Summary:|<summary>)/i
/** Claude Code's own notice that background work finished: part of the task that started it, nobody's request. */
const AUTOMATIC = /^\s*(\[SYSTEM NOTIFICATION|<task-notification>)/
const APPROVAL = /^\s*(y(es|ep|eah|up)?|ok(ay)?|sure|go( ahead| on)?|proceed|do it|ship it|approved?|lgtm|sounds good|looks good|start( it| step \d+)?|ja|passt|mach( weiter)?(?=[\s.!]*$))\b/i
const GOES_ON = /^[\s,.!:;-]*(?:(?:now|then|and|so|please|pls|let'?s|you can|we can)[\s,]+)*(?:go|do|proceed|continue|start|ship|next|keep|build|run|deploy|release|commit|push|merge|send|finish|move on|apply|use)\b/i
/** The go-ahead for work just laid out: "do all four", "yes, 1 to 4", "implement the first two". */
const DO_IT = /^\s*(?:(?:yes|yep|yeah|ok(?:ay)?|sure|great|perfect|good|please|pls|then|now|and|let'?s|go ahead and|just)[\s,.!:]+){0,3}(?:do|implement|build|fix|add|make|apply|start|go (?:for|with)|take|execute|run with|tackle)\s+(?:(?:it|this|that|them|these|those|everything|both)(?: all)?|all(?: of (?:it|them|these|those|the above))?|(?:the |all )?(?:first |last |other )?(?:the )?(?:\d{1,2}|two|three|four|five|six|seven|eight|nine|ten)(?:\s*(?:-|to|through|and|,|&|\+)\s*\d{1,2})*|(?:your|the) (?:plan|list|suggestions?|proposals?|recommendations?|whole (?:thing|list|lot)))(?:\s+(?:please|now|then|too|as well|fixes|points|items|steps|tasks|things|of them|one by one|in order))*\s*[.!]*\s*$/i
const YES_NUMBERS = /^\s*(?:(?:yes|yep|ok(?:ay)?|sure|please)[\s,.!:]+)?(?:#?\d{1,2}\s*(?:-|to|through|and|,|&|\+)\s*)+#?\d{1,2}\s*(?:please)?[.!]*\s*$/i
const MANY_OF_THEM = /\b(all|everything|three|four|five|six|seven|eight|nine|ten|list|plan|suggestions|proposals|recommendations|whole)\b/i

/** Whether a short reply gives the go-ahead for work just laid out, and whether that is much of it (three things or more); null: no such reply. */
export function goAhead(raw: string): { many: boolean } | null {
  const t = inEnglish(ownWords(raw))
  if (t.length > 120 || !(DO_IT.test(t) || YES_NUMBERS.test(t))) return null
  const n = (t.match(/\d{1,2}/g) ?? []).map(Number)
  const range = /\d\s*(-|to|through)\s*\d/i.test(t) && n.length >= 2 ? n.at(-1)! - n[0]! + 1 : n.length
  return { many: MANY_OF_THEM.test(t) || range >= 3 || (n.length === 1 && n[0]! >= 3 && /\b(first|last|all)\b/i.test(t)) }
}

const CONTINUE = /^\s*(continue|next|retry|again|keep going|weiter|and\??|then\??|wait|stop|hold on)\b/i
const PROGRESS = /\b(status|progress|how long|eta|is it (done|running|finished|working)|what'?s (the )?status|whats (the )?status|where (are we|does it stand)|still running|any update)\b/i
const NEGATIVE = /^\s*(no\b|nope|wrong|that'?s (wrong|not (it|right))|doesn'?t work|didn'?t work|still (broken|failing|wrong)|revert|undo|that broke|you broke|falsch|geht nicht)/i
const POSITIVE = /^\s*(?:(?:ok(?:ay)?|yes|yep|ah|oh|cool)[\s,.!]+)?(perfect|great|thanks?|thank you|works( now)?|nice|awesome|excellent|well done|super|danke|passt)\b/i

/** "continue", "keep going": the task goes on as it was. */
export const resumes = (own: string): boolean => /^\s*(continue|next|retry|again|keep going|go on|weiter)\b/i.test(own)

/** What a message is, read from the person's own words. */
export function kindOf(raw: string): MessageKind {
  if (RESUMED.test(raw) || AUTOMATIC.test(raw)) return 'follow-up'
  const own = ownWords(raw)
  if (!own) return raw.trim() ? 'new-task' : 'follow-up' // a bare paste is new material
  const t = inEnglish(own)
  const strong = signalsIn(t).some((s) => s.weight >= 3)
  if (own.length <= 120 && NEGATIVE.test(t)) return 'negative'
  if (own.length <= 80 && PROGRESS.test(t) && !strong && !ORDERS_WORK.test(t)) return 'progress'
  // Risky or hard-to-undo work ("fix the payment bug", "drop the users table") always starts a task,
  // however short, so it gets its own risk reading and is not taken as praise or approval. Praise that
  // only names risky work ("thanks, the async fix works") asks for nothing and stays praise.
  if (IRREVERSIBLE.test(t) || (riskyWords(t) && ASKS_FOR_WORK.test(t))) return 'new-task'
  // Praise that goes on to say what comes next ("great, go ahead") is the go-ahead, not a thank-you.
  if (goAhead(own)) return 'approval'
  if (own.length <= 120 && POSITIVE.test(t)) {
    const after = afterPraise(t)
    // Praise may be only the opening: what follows is a complaint, or work of its own.
    const turn = after.split(/\b(?:but|however|except|although|though|only)\b/i).slice(1).join(' ').trim()
    if (turn ? COMPLAINT.test(turn) && !SETTLED.test(turn) : COMPLAINS_AT_ONCE.test(after) && !SETTLED.test(after)) return 'negative'
    if (WANTS.test(after)) return 'new-task'
    if (own.length <= 60 && !strong) {
      if (ORDERS_WORK.test(after)) return STARTS_WORK.test(after) && after.split(/\s+/).length >= 4 ? 'new-task' : GOES_ON.test(after) ? 'approval' : 'follow-up'
      if (GOES_ON.test(after)) return 'approval'
      // "ok great, now the backend": the yes comes first, and then what is next.
      if (/^\s*(?:ok(?:ay)?|yes|yep)\b/i.test(t) && !justThanks(own) && !turn && !COMPLAINT.test(after)) return 'approval'
      return /\?|\b(?:but|however|except|although|though)\b/i.test(after) ? 'follow-up' : 'positive'
    }
  }
  // "ok, now write the migration" starts new work: approve only when what follows adds no task signal.
  if (own.length <= 60 && APPROVAL.test(t) && !signalsIn(t.replace(APPROVAL, '')).some((s) => s.weight >= 2)) return 'approval'
  if (own.length <= 60 && CONTINUE.test(t)) return 'follow-up'
  // A few words that name their own work ("rewrite the backend in Go"), not a change to what is there ("make it blue").
  if (own.length <= 25 && !strong && !(STARTS_WORK.test(t) && t.split(/\s+/).length >= 4)) return 'follow-up'
  return 'new-task'
}

/** What is left of a message after its opening praise. */
const afterPraise = (t: string): string => t.replace(POSITIVE, '').replace(/^[\s,.!:;-]*(?:(?:now|then|and|so|please|pls|also|next)[\s,]+)*/i, '').trim()
const COMPLAINT = /\b(wrong|slow|empty|broken|breaks|missing|nothing|fail(s|ed|ing)?|crash(es|ed|ing)?|doesn'?t|does not|didn'?t|isn'?t|is not|aren'?t|still|not (working|right|there|what|on|in|for|with|when)|ugly|off by)\b/i
/** A fault named at once, with nothing that could make it praise ("still works", "nothing to add"). */
const COMPLAINS_AT_ONCE = /^(?:it |it'?s |this |that |is |are |all )*(?:still )?(?:wrong|slow|empty|broken|missing|ugly|fails\b|failing|crashes|crashing|still (?:not|doesn'?t|does not|isn'?t|the same)|nothing (?:loads|works|happens|shows|appears|changed|renders)|(?:doesn'?t|does not|won'?t) (?:work|load|start|show|run|build|compile|open|save|fit)|not (?:working|right|there|on|in|for|with|when)|(?:not|nicht)[\s.!]*$)\b/i
/** Something else is wanted, said as a wish or a question. */
const WANTS = /\b(?:i|we)(?: also| still| now| really)* (?:need|want)\b(?! to (?:thank|say))|\b(?:i|we)(?:'d| would)(?: also| really)* like (?:an?|the|to (?:have|add|see|get|change|use)|more|some|another)\b|\b(?:can|could|would|will) (?:we|you|it|i) (?!be\b)|\b(?:how|what) about\b/i
/** Nothing but thanks, from beginning to end. */
const THANKS_ONLY = /^(?:(?:so|very) much|a lot|again|for (?:now|today|that|the help|your help)|(?:that|it|this|everything)(?:'?s| is| was)?(?: all| it| good| great| perfect| fine)|(?:that|it|this|everything) (?:works|helps|helped|did it|fixed it|looks (?:good|great|perfect|fine|right))(?: now| well| great| fine| perfectly)?|works(?: now| well| great| fine| perfectly)?|looks (?:good|great|perfect|fine|right)|(?:good|great|nice|excellent) (?:job|work)|(?:job|work)|well done|all good|sieht gut aus|das war'?s|thank you|thanks|perfect|great|nice|awesome|super|danke|sch(?:ö|oe)n|sehr|vielen dank|claude|you|and|[\s,.!:;)]|👍|🙏|🎉|🚀|🙌|👏|💯|✅|🔥|😀|😃|😄|😊|😍|🥳|❤|[\u{1F3FB}-\u{1F3FF}]|\uFE0F)*$/iu
/** The trouble named is over ("thanks, the crash is gone"). */
const SETTLED = /\b(gone|fixed|no longer|no more|any ?more|resolved|solved|no (errors?|crash(es)?|fail\w*)|not (wrong|broken|slow))\b/i

/** Praise and nothing to act on: no thought is needed. */
export const justThanks = (own: string): boolean => {
  // "super, aber …" says more in the person's words than its translation may keep.
  const t = inEnglish(own)
  return THANKS_ONLY.test(t.replace(POSITIVE, '').trim()) && own.length <= 60
}

const riskyWords = (t: string) => IRREVERSIBLE.test(t) || signalsIn(t).some((s) => s.risky && s.weight >= 2)
// A request for work: an action word that starts the message or a clause ("thanks, now add refunds").
const ASKS_FOR_WORK = /(^|[,.;:!?]\s*|\b(now|then|also|and|next|please|pls|can you|could you)\s+)(add|fix|implement|build|create|write|change|update|migrate|refactor|remove|delete|drop|rename|move|replace|rewrite|deploy|release|run|make|set ?up|handle|support|debug|investigate|check|review|upgrade|bump|rotate)\b/i

/** Work asked for in the form of a question, or after one ("can you build …", "is it done? then add …"). */
const ORDERS_WORK = /(^|[,.;:!?]\s*|\b(now|then|also|and|next|please|pls|just|(can|could|would|will) (you|we|i))\s+)(please |just |also |now )*(add|fix|implement|build|create|write|change|update|migrate|refactor|remove|delete|drop|rename|move|replace|rewrite|deploy|release|make|set ?up|handle|support|debug|investigate|review|upgrade|bump|rotate|install|integrate|port|convert|generate|redesign|restructure|clean|split|merge|extend|finish|put|turn|hook|wire|adjust|test|translate)\b/i

const STARTS_WORK = /^\s*(?:(?:please|pls|now|ok|can you|could you)[\s,]+)*(add|fix|implement|build|create|write|migrate|refactor|remove|rename|move|replace|rewrite|set ?up|debug|investigate|review|upgrade|port|convert)\s+(?!(?:it|this|that|them|these|those|one|another|more)\b)/i

// ---------------------------------------------------------------------------------------------
// Task classification

// Difficulty signals beyond the topic: how hard to undo, how vague.
const IRREVERSIBLE = /\b(force[- ]push|push --force|rm -rf|delete (all|the) (\w+ ){0,2}(data|records|users|rows|bucket|backups?)|drop (the )?(\w+ ){0,2}(database|table|schema|collection)s?|truncate|purge|wipe|prod(uction)? deploy|deploy (to )?prod(uction)?|rotate (the )?(keys?|secrets?)|irreversible|(cannot|can'?t|can not|could not|couldn'?t) be (undone|reversed|recovered|rolled back)|no (way back|undo))\b/i
const AMBIGUOUS = /^\s*(make it (better|work|nicer|faster)|fix it|something'?s (off|wrong)|it'?s (broken|weird)|clean (this|it) up|improve (this|it)|do (the|your) (thing|magic))\s*[.!?]*\s*$/i

export function difficultyOf(text: string): { irreversible: boolean; ambiguous: boolean } {
  return { irreversible: IRREVERSIBLE.test(text), ambiguous: AMBIGUOUS.test(text) }
}

export interface TaskRead {
  category: Category
  /** Rungs above the ladder's default asked for by the text (0-2). */
  bump: number
  risky: boolean
  reasons: string[]
  thinkMax: boolean
  /** A step in an app that others see or that is hard to undo: never at the lowest level. */
  sensitive?: boolean
  /** The part of `bump` that the subject of the work does not explain (asked to think hard, hard to undo, vague): it holds whatever kind of work it turns out to be. */
  care?: number
  /** A routine step: low effort is enough while nothing else comes up (core/session.ts applied). */
  quick?: true
  /** The message asks for a plan before building ("plan", "design first", "propose"). */
  planFirst: boolean
  /**
   * How sure the rules are, 0-1: high when one category clearly wins on strong signals, low when
   * nothing matched or two categories tie. Low-confidence reads are what a second opinion is for.
   */
  confidence: number
}

const PLAN_FIRST = /\b(plan (it|this|out)?|make a plan|give me a plan|propose|proposal|design first|before (you )?(implement|start|code)|outline|approach)\b/i

export function readTask(raw: string): TaskRead {
  const own = ownWords(raw)
  // Only pasted material, no words of the person's own: keep their model and effort.
  if (!own) return { category: 'coding', bump: 0, risky: false, reasons: ['pasted material'], thinkMax: false, planFirst: false, confidence: 1 }
  const t = inEnglish(own)
  const found = signalsIn(t)
  const beyond = beyondCode(own, t)
  if (beyond) {
    return readBeyond(t, beyond.category, beyond.label, !!beyond.sensitive)
  }
  const byCategory = new Map<Category, number>()
  for (const s of found) byCategory.set(s.category, (byCategory.get(s.category) ?? 0) + s.weight)
  // The category with the most weight wins; ties go to the riskier, more demanding categories.
  const PRIORITY: Category[] = ['security', 'reasoning', 'architecture', 'debugging', 'review', 'orchestration', 'coding', 'research', 'writing', 'terminal', 'small-edit', 'read', 'business', 'long-context']
  let category: Category = 'coding'
  let best = 0
  for (const c of PRIORITY) {
    const w = byCategory.get(c) ?? 0
    if (w > best) {
      best = w
      category = c
    }
  }
  const second = Math.max(0, ...[...byCategory.entries()].filter(([c]) => c !== category).map(([, w]) => w))
  // Clear winner on strong signals → sure; nothing matched or a near tie → unsure.
  const confidence = best === 0 ? (own.length < 80 ? 0.6 : 0.3) : Math.min(1, (best - second) / best * 0.7 + Math.min(best, 3) / 3 * 0.3)
  // A single weak hint does not make terminal work: deploy or merge questions stay everyday work.
  if (category === 'terminal' && best < 2) category = 'coding'
  // A small edit to documentation is a small edit. "readme", "docstring" or "comment" only say
  // where the edit is; writing a document is asked for with the writing signal ("write the README",
  // "draft", "business case"). Without this, "fix the typo in the README heading" tied writing
  // with small-edit and went to the writing ladder (Opus medium) for a one-word change. MM-22.
  if (category === 'writing' && found.some((s) => s.id === 'small') && !found.some((s) => s.id === 'writing')) category = 'small-edit'
  // A read-only question with building words is building.
  if (category === 'read' && found.some((s) => s.id === 'build')) category = 'coding'
  if (raw.length > 60_000 && (category === 'read' || category === 'research')) category = 'long-context'

  const risky = found.some((s) => s.risky)
  const thinkHard = THINK_HARD.test(t)
  const thinkMax = THINK_MAX.test(t)
  const total = found.reduce((n, s) => n + s.weight, 0)
  const diff = difficultyOf(t)
  let bump = 0
  if (risky && !['security', 'debugging'].includes(category)) bump++ // those ladders already start high
  if (thinkHard || total >= 7) bump++
  if (diff.irreversible) bump++
  if (diff.ambiguous && category !== 'read') bump++
  bump = Math.min(bump, 2)
  const care = careOf(t) + (diff.ambiguous && category !== 'read' ? 1 : 0)

  const quick = quickAsk(t, own.length) && raw.length < 2000 && !risky && !bump && !thinkMax
  const reasons = found.filter((s) => s.weight >= 2).map((s) => s.label)
  if (quick) reasons.unshift('routine step')
  if (thinkHard || thinkMax) reasons.push('asked for extra care')
  if (diff.irreversible) reasons.push('hard to undo')
  if (diff.ambiguous) reasons.push('vague request')
  if (!reasons.length) reasons.push(category === 'coding' ? (found.length || CODE.test(t) ? 'everyday coding' : 'everyday work') : found[0]?.label ?? 'everyday work')
  return { category, bump, risky, ...(quick ? { quick: true as const } : {}), ...(care ? { care: Math.min(care, 2) } : {}), reasons: [...new Set(reasons)], thinkMax, confidence: Math.round(confidence * 100) / 100, planFirst: PLAN_FIRST.test(t) && ['coding', 'orchestration', 'architecture', 'debugging'].includes(category) }
}

// Steps that take no thought, each a known form from beginning to end. A question is none of them: which
// ones are quick cannot be told from their words ("which endpoints lack auth checks", "can I get a CSV
// export"), and work at too little effort costs more than it saves.
const CONVERSION = /^\s*(?:(?:please|can you|could you)[\s,]+)*convert\s+-?[\d.,]+ ?(?:k?m|km\/h|mph|miles?|met(?:er|re)s?|[cm]m|inch(?:es)?|feet|foot|ft|yards?|k?g|grams?|kilos?|pounds?|lbs?|ounces?|oz|lit(?:er|re)s?|gallons?|°? ?[cfk]|celsius|fahrenheit|kelvin|dollars?|euros?|usd|eur|gbp|chf|bytes?|[kmgt]i?b|bits?|ms|seconds?|minutes?|hours?|days?|px|r?em|pt)\s+(?:to|into|in)\s+(?:k?m|km\/h|mph|miles?|met(?:er|re)s?|[cm]m|inch(?:es)?|feet|foot|ft|yards?|k?g|grams?|kilos?|pounds?|lbs?|ounces?|oz|lit(?:er|re)s?|gallons?|°? ?[cfk]|celsius|fahrenheit|kelvin|dollars?|euros?|usd|eur|gbp|chf|bytes?|[kmgt]i?b|bits?|ms|seconds?|minutes?|hours?|days?|px|r?em|pt)\s*[?.!]*\s*$/i
const ROUTINE = /^\s*(?:(?:please|pls|now|then|ok|can you|could you)[\s,]+)*(?:(?:write|draft|suggest|give me|make) (?:a |the |me a )?(?:short |good )?commit message|commit(?: (?:it|this|that|these|everything|all|the changes?|my changes?))?(?: and push(?: it)?)?|push(?: it| to (?:origin|main|remote))?|run (?:the )?(?:lint(?:er)?|formatter|prettier|type ?check)|format (?:it|the (?:file|code))|git (?:status|log|diff)|show (?:me )?(?:the )?(?:git )?(?:status|diff|log|(?:last|latest|recent) (?:\d+ )?commits?))(?: (?:for (?:this|that|it|(?:these|the|my)(?: staged)? changes)|again|now|please))*\s*[.!?]*\s*$/i

/** Runs the checks and says how they went, nothing more: a path or a flag may follow, no other words. */
const RUN_AND_TELL = /^\s*(?:(?:please|pls|now|then|ok|can you|could you)[\s,]+)*(?:run|re-?run|execute)\s+(?:the |all |my |our )*(?:(?:unit|integration|e2e|end-to-end|smoke|regression|full|whole|entire|npm|yarn|pnpm|bun|go|cargo|jest|vitest|type|frontend|backend|api|web)[ -]){0,3}(?:tests?|test suite|suite|lint(?:er)?|type ?check|checks|build|pytest|jest|vitest)(?: (?:--?[\w-][\w=.\/-]*|(?:in |for )?(?!\S*\.(?:md|mdx|txt|rst|adoc|docx?|pdf|html?)\b)[\w@-]*[.\/][\w@.\/:-]*))*(?: (?:again|now|please|once more))*(?:,? and (?:then )?(?:(?:tell|show|give) me|report|say)(?: (?:the |all |any )?(?:results?|output|failures?|errors?|summary|status)| what (?:fails?|failed|breaks?|broke)| how (?:it|they) went| (?:if|whether) (?:it|they|everything|all(?: of them)?) pass(?:es|ed)?)?)?\s*[.!?]*\s*$/i
const GREETING = /^\s*(?:hi|hello|hey|hallo|hi there|hey there|good (?:morning|evening|afternoon)|guten (?:morgen|tag|abend)|servus|moin)(?: (?:claude|there))?\s*[!.?]*\s*$/i
export const greets = (own: string): boolean => GREETING.test(own)

const quickAsk = (t: string, length: number): boolean => length <= 120 && !/\n/.test(t) && (ROUTINE.test(t) || RUN_AND_TELL.test(t) || CONVERSION.test(t))

const careOf = (t: string): number => (THINK_HARD.test(t) ? 1 : 0) + (IRREVERSIBLE.test(t) ? 1 : 0)

/** Work outside software: what its subject is ("payments", "customers") says nothing about risk here. */
function readBeyond(t: string, category: Category, label: string, sensitive: boolean): TaskRead {
  const care = careOf(t)
  const reasons = [label]
  if (sensitive) reasons.push('others see it or it is hard to undo')
  if (THINK_HARD.test(t) || THINK_MAX.test(t)) reasons.push('asked for extra care')
  if (IRREVERSIBLE.test(t)) reasons.push('hard to undo')
  return { category, bump: Math.min(2, care + (sensitive ? 1 : 0)), risky: IRREVERSIBLE.test(t), ...(sensitive ? { sensitive } : {}), ...(care ? { care } : {}), reasons, thinkMax: THINK_MAX.test(t), confidence: 0.8, planFirst: false }
}

/** Whether a message in an app task asks for something others see or that is hard to undo; a plain "yes" may be the go-ahead for just that. */
export const sensitiveStep = (raw: string, kind: MessageKind): boolean => kind === 'approval' || SENSITIVE.test(ownWords(raw))

// ---------------------------------------------------------------------------------------------
// Helper agents

export type AgentJob = 'read' | 'review' | 'decide' | 'build' | 'terminal'

const READ_ONLY_MARK = /\b(read[- ]only|no edits|nur lesen)\b/i
// "Do not commit" or "do not edit tests" limit a job; they make it read-only only when nothing else in it writes.
const NEGATED_EDIT = /\b(do not (edit|change|modify|commit|write)|don'?t (edit|change|modify|commit)|without (editing|changing))\b/gi
const READ_ONLY_JOB = /^\s*(find|search|list|locate|map|trace|read|summari[sz]e|explain|inventory|collect|gather|look (up|for|at)|check (whether|if|what)|what|where|which|how (does|do|is)|count)\b/i
const WRITES = /\b(implement|fix|edit|change|write|add|remove|delete|update|refactor|rename|create|modify|replace|apply|commit|push|migrate|patch|install|build|generate|deploy)\b/i
const REVIEW_JOB = /\b(review|audit|assess|evaluate|critique|verify|judge|second opinion|sign[- ]?off)\b/i
const TERMINAL_JOB = /^\s*(run|execute|triage|check the (ci|build|logs?)|collect (the )?logs?)\b/i

/** Classifies a helper agent's brief. When unsure, an agent counts as one that writes. */
export function agentJob(prompt: string): AgentJob {
  const head = prompt.slice(0, 600)
  const rest = prompt.replace(NEGATED_EDIT, ' ')
  const readOnly = READ_ONLY_MARK.test(prompt) || (rest !== prompt && !WRITES.test(rest)) || (READ_ONLY_JOB.test(prompt) && !WRITES.test(rest))
  if (REVIEW_JOB.test(head) && (readOnly || !WRITES.test(head))) return 'review'
  const found = signalsIn(head)
  if (found.some((s) => s.category === 'architecture' || s.category === 'reasoning') && !WRITES.test(head) && !/\binventory\b/i.test(head)) return 'decide'
  if (readOnly) return 'read'
  if (TERMINAL_JOB.test(prompt) && !/\b(fix|implement|edit|change|refactor)\b/i.test(head)) return 'terminal'
  return 'build'
}

/** Maps a helper agent's job and brief onto a task category. */
export function agentCategory(prompt: string): { job: AgentJob; read: TaskRead } {
  // A brief that names a source file or risky software work is read as any other.
  if (APP_BRIEF.test(prompt) && !FILE.test(prompt) && !SOFTWARE_RISK.test(prompt)) {
    // At the level of a normal app task, not of a quick step: a helper gets the long ones.
    const sensitive = othersSee(prompt.slice(0, 4000))
    return { job: 'build', read: { ...readBeyond('', 'apps', 'steps in an app', sensitive), bump: 1 } }
  }
  const job = agentJob(prompt)
  const read = readTask(prompt)
  switch (job) {
    case 'read':
      return { job, read: { ...read, category: prompt.length > 60_000 ? 'long-context' : 'read', bump: 0 } }
    case 'terminal':
      return { job, read: { ...read, category: 'terminal' } }
    case 'review':
      return { job, read: { ...read, category: read.category === 'security' ? 'security' : 'review' } }
    case 'decide':
      return { job, read: { ...read, category: read.category === 'reasoning' ? 'reasoning' : 'architecture' } }
    default:
      return { job, read: ['read', 'research', 'writing', 'long-context', 'business', 'apps'].includes(read.category) ? { ...read, category: 'coding' } : read }
  }
}

// ---------------------------------------------------------------------------------------------
// Overrides typed at the start of a prompt: "m:fable m:xhigh fix this", "m:wrong too weak".

export type Override =
  | { kind: 'tier'; tier: 'haiku' | 'sonnet' | 'opus' | 'fable' }
  | { kind: 'effort'; effort: 'low' | 'medium' | 'high' | 'xhigh' | 'max' }
  | { kind: 'auto' | 'off' | 'on' | 'observe' }
  | { kind: 'wrong'; note: string }
  | { kind: 'feedback'; value: 'up' | 'down'; why: FeedbackReason | null }

const OVERRIDE = /^\s*m:(fable|opus|sonnet|haiku|low|medium|high|xhigh|max|auto|off|on|observe|wrong|good|bad)\b[ \t]*/i

const FEEDBACK_WHY = /^(too weak|quality too low|low quality|too costly|too expensive|cost too much|cost more than needed|overkill|misunderstood|wrong|broke something|broke it|broke|great quality|quality|good value|value)\b[ \t,.:-]*/i

/** The fixed reason a typed phrase names, if it fits the verdict. */
function whyOf(phrase: string, value: 'up' | 'down'): FeedbackReason | null {
  const r: FeedbackReason = /weak|low/.test(phrase) ? 'too-weak' : /costly|expensive|cost|overkill/.test(phrase) ? 'too-costly' : /misunderstood|wrong/.test(phrase) ? 'wrong' : /broke/.test(phrase) ? 'broke' : /value/.test(phrase) ? 'value' : 'quality'
  return REASONS_FOR[value].includes(r) ? r : null
}

export function parseOverrides(text: string): { overrides: Override[]; rest: string } {
  const overrides: Override[] = []
  let t = text
  for (let m = t.match(OVERRIDE); m; m = t.match(OVERRIDE)) {
    const k = (m[1] ?? '').toLowerCase()
    t = t.slice(m[0].length)
    if (k === 'wrong') {
      overrides.push({ kind: 'wrong', note: t.trim().slice(0, 300) })
      t = ''
      break
    }
    if (k === 'good' || k === 'bad') {
      // An optional reason right after: "m:bad too weak", "m:bad cost too much", "m:good value".
      const m2 = t.match(FEEDBACK_WHY)
      const why = m2 ? whyOf(m2[1]!.toLowerCase(), k === 'good' ? 'up' : 'down') : null
      if (m2 && why) t = t.slice(m2[0].length)
      overrides.push({ kind: 'feedback', value: k === 'good' ? 'up' : 'down', why })
    }
    else if (['fable', 'opus', 'sonnet', 'haiku'].includes(k)) overrides.push({ kind: 'tier', tier: k as 'fable' })
    else if (['low', 'medium', 'high', 'xhigh', 'max'].includes(k)) overrides.push({ kind: 'effort', effort: k as 'low' })
    else overrides.push({ kind: k as 'auto' })
  }
  return { overrides, rest: t }
}
