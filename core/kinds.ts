// Work outside software: steps in connected apps, business, finance, legal and texts for people.
//
// The words alone name these kinds only where a phrase is clear and nothing points at code: the words
// people use for them are too many to list, and a guess would cost the coding requests their reading.
// The second opinion (second.ts) reads the rest, for those who said yes to it. Pure functions.

import type { Category } from './models'

const words = (list: string, flags = 'i') => new RegExp(String.raw`(?<![\p{L}\p{N}_])(?:${list})(?![\p{L}\p{N}_])`, flags + 'u')

/** Anything that points at software: then the request is never taken for other work by its words. */
export const CODE = words(
  String.raw`apis?|sdk|endpoints?|webhooks?|components?|functions?|class(?:es)?|methods?|modules?|schemas?|columns?|quer(?:y|ies)|sql|migrations?|code|codebase|refactor\p{L}*|tests?|typescript|javascript|python|react|vue|svelte|next\.?js|node|backend|frontend|front-end|back-end|server|database|db|cron|cli|parser|regex|script|integrations?|librar(?:y|ies)|packages?|implement\p{L}*|buttons?|forms?|css|html|modal|sidebar|dropdown|fields?|validation|checkbox|toggle|dashboard|widget|middleware|cache|queue|worker|docker|deploy\p{L}*|crash\p{L}*|exceptions?|stack ?trace|throws?|null|undefined|render\p{L}*|bugs?|errors?|fail(?:s|ing|ed)?|broken|build|feature|app|plugin|service|handler|template|sync\p{L}*|import(?:er)?|export(?:er)?|connector|bot|config\p{L}*|login|auth\p{L}*|branch|commits?|diff|tables?|editor|admins?|datagrid|users? (?:can|should|need)|able to (?:see|edit)|line item|existing \p{L}+|(?<!confluence |notion )pages?|sites?|website|header|footer|layout|preview|mobile|checkout|smart contracts?|contract address|mainnet|redeploy|own (?:file|module)|mail links?|loads? (?:slow\p{L}*|forever|twice)|wrong totals?|email verification|verify emails?`,
)
/** Words for software risk: whatever else the request names, it keeps the reading and the floor of risky software work. */
export const SOFTWARE_RISK = words(
  String.raw`authenticat\p{L}*|authori[sz]ation|oauth|jwt|sso|2fa|mfa|cryptograph\p{L}*|encrypt\p{L}*|(?<!trade )secrets?|credentials?|passwords?|api keys?|access tokens?|tokens?|permission (?:model|checks?)|permissions? in|xss|csrf|sql injection|vulnerab\p{L}*|exploit\p{L}*|migrat\p{L}*|backfill|data loss|production|prod|live (?:data|system|users)|race condition|deadlock|memory leak|root[- ]cause|terraform|kubernetes|k8s`,
)
export const FILE = /[\w/-]+\.(tsx?|jsx?|py|go|rs|rb|java|kt|swift|cs|cpp|php|css|scss|sql|vue|svelte|ya?ml|toml|json)\b/i

const APP = String.raw`jira|tickets?|epics?|backlog|gmail|inbox|e-?mails?|mails?|calendar|meetings?|invites?|appointments?|slack|crm|hubspot|salesforce|pipedrive|google (?:docs?|sheets?|drive)|drive|confluence|notion|trello|asana|zendesk|intercom|reminders?|pull requests?|prs|github issues?|contacts|leads|termine?|kalender\p{L}*|postfach|posteingang|erinnerung(?:en)?`
const DO = String.raw`create|open|close|reopen|move|assign|reassign|label|archive|delete|remove|merge|schedule|reschedule|book|invite|send|forward|reply|post|share|add|update|mark|set|put|log|snooze|cancel|link|unsubscribe|accept|decline|empty|star|tag|block|turn|erstell\p{L}*|leg|verschieb\p{L}*|schick\p{L}*|sende?|l(?:ö|oe)sch\p{L}*|archivier\p{L}*|setz\p{L}*|trag\p{L}*|antwort\p{L}*`
/** A step in an app: the request starts with what to do, and names the app or one of its things. */
const APP_STEP = new RegExp(String.raw`^\s*(?:please |pls |bitte |can you |could you |kannst du )?(?:${DO})(?![\p{L}\p{N}_]).{0,90}(?<![\p{L}\p{N}_])(?:${APP})(?![\p{L}\p{N}_])`, 'iu')

const LEGAL = words(String.raw`ndas?|terms (?:of (?:service|use)|and conditions)|agbs?|privacy policy|dpas?|data processing agreement|(?:lease|employment|contractor|service|licen[cs]e|framework) (?:contract|agreement)|contract|clauses?|liabilit(?:y|ies)|trademarks?|copyright|non-?compete|notice period|imprint|impressum|datenschutz\p{L}*|vertr(?:a|ä)g\p{L}*|k(?:ü|ue)ndigungsfrist|haftung\p{L}*|markenrecht\p{L}*|widerruf\p{L}*|legally|lawyers?`)
const FINANCE = words(String.raw`cash ?flow|break-?even|runway|bookkeep\p{L}*|p&l|profit and loss|unit economics|balance sheet|depreciation|expense report|expenses|invoices?|vat|tax (?:return|deductible)|revenue forecast|(?:profit|gross|net|operating|contribution|our|the) margins?(?! (?:to|of|on|between|around|for) )|payroll|umsatz\p{L}*|ausgaben|rechnung(?:en)?|buchhalt\p{L}*|liquidit\p{L}*|steuer(?:n|erkl\p{L}*)?|abschreibung\p{L}*`)
const BUSINESS = words(String.raw`pricing (?:strategy|model|page copy|plan)|go-?to-?market|market(?:ing)? (?:plan|strategy|entry)|business (?:plan|model)|launch plan|pitch deck|investors?|target (?:audience|market)|zielgruppe|positioning|sales (?:plan|strategy|pitch)|content (?:calendar|plan)|campaign|kampagne|first hire|upsell|partnerships?|marketing|gesch(?:ä|ae)ftsmodell|preismodell|vertriebs\p{L}*`)
const TEXT = words(String.raw`translate|(?:ü|ue)bersetz\p{L}*|newsletter|press release|pressemitteilung|cold e-?mail|cover letter|job (?:post|ad|description)|stellenanzeige|tagline|slogan|(?:linkedin|blog|social|reddit|twitter|instagram) posts?|tweets?|captions?|speech|alt texts?`)

/** Writing to someone or fixing a time with them, in verb form: "archive the mails" writes to nobody. */
const REACHES = String.raw`(?:and|then|to|please|^\s*)\s*(?:e-?mail|mail|message|text|ping) (?:the|them|him|her|all|each|every(?:one)?|\p{L}+)|messages? (?:to|the (?:whole )?(?:team|channel|group))|book|schedule|(?:event|meeting|call|appointment|termin)s? (?:with|mit)|comment|inform`
/** Seen by others, or hard to undo: such a step in an app never starts at the lowest level. */
export const SENSITIVE = words(
  String.raw`${REACHES}|send|reply|respond|forward|post|publish|tell|notify|announce|thank|delete|remove|merge|cancel|reschedule|refund|pay|transfer|sign|unsubscribe|invite|share|accept|decline|approve|reject|empty|close|wipe|bulk|all|every(?:one|body|thing)?|each|customers?|clients?|access|both of them|permission|hundreds?|dozens?|sixty|fifty|forty|thirty|twenty|\d{2,} (?:of them|\p{L}+s)|rename the files|schick\p{L}*|sende?|antwort\p{L}*|l(?:ö|oe)sch\p{L}*|alle[nrs]?|jede[nrs]?|ver(?:ö|oe)ffentlich\p{L}*|kund\p{L}*|absag\p{L}*|bescheid|verschieb\p{L}*|einlad\p{L}*|teil\p{L}* mit|bezahl\p{L}*|k(?:ü|ue)ndig\p{L}*`,
)
/** What others see or what cannot be taken back: the main conversation does it, whatever its size. */
const VISIBLE = words(String.raw`${REACHES}|reschedule|approve|reject|send|reply|respond|forward|post|publish|tell|notify|announce|delete|remove|merge|cancel|refund|pay|transfer|sign|unsubscribe|invite|share|accept|decline|empty|wipe|close|schick\p{L}*|sende?|antwort\p{L}*|l(?:ö|oe)sch\p{L}*|ver(?:ö|oe)ffentlich\p{L}*|absag\p{L}*|bezahl\p{L}*`)
/** What the request says not to do: "do not send or delete anything" sends nothing. */
const NOT_TO_DO = /\b(?:do not|don'?t|never|without|nicht|ohne)\b(?! (?:forget|hesitate|wait|worry|vergessen))[^.,;:!?\n]*/gi
export const othersSee = (t: string): boolean => VISIBLE.test(t.replace(NOT_TO_DO, ' '))
const MANY = words(String.raw`all|every|each|alle[nrs]?|jede[nrs]?|bulk|dozens?|hundreds?|(?:[6-9]|\d{2,}) (?:of them|\p{L}+s|\p{L}+en)|twenty|thirty|forty|fifty|sixty`)

export interface Beyond {
  category: Category
  label: string
  sensitive?: true
}

/** Work outside software, where the person's words say so clearly; null otherwise. `english`: the same words as german.ts reads them. */
export function beyondCode(own: string, english = own): Beyond | null {
  const t = own.slice(0, 2000)
  if (CODE.test(t) || CODE.test(english.slice(0, 2000)) || FILE.test(t) || SOFTWARE_RISK.test(t)) return null
  if (APP_STEP.test(t)) return { category: 'apps', label: 'a step in an app', ...(SENSITIVE.test(t) ? { sensitive: true as const } : {}) }
  if (TEXT.test(t)) return { category: 'writing', label: 'writing' }
  if (LEGAL.test(t)) return { category: 'legal', label: 'contracts and law' }
  if (FINANCE.test(t)) return { category: 'finance', label: 'money figures' }
  if (BUSINESS.test(t)) return { category: 'business', label: 'business planning' }
  return null
}

/** Many items to go through in an app, none of it seen by others or hard to undo: a helper's job. `raw` still has its lines, for a list of items. */
export const bigAppJob = (own: string, raw = own): boolean => {
  const t = own.slice(0, 2000)
  return !othersSee(t) && (MANY.test(t) || (raw.slice(0, 20_000).match(/^[ \t]*(\d+[.)]|[-*•])[ \t]+\S/gm)?.length ?? 0) >= 6)
}

/** How a helper's brief for app work begins, so its model is picked for that (classify.ts agentCategory). */
export const APP_BRIEF = /^\s*App work:/i

/** The note beside a big app job: the conversation keeps its model, a helper does the many steps. */
export const APP_HANDOFF =
  'ModelMancer: this is many steps in a connected app. Hand them to one helper agent and keep the conversation here: begin its brief with "App work:", name the app, every item or how to find them, exactly what to change, and what to leave alone; ask it to report what it changed and what it could not. ' +
  'ModelMancer picks its model. If it reports that it may not use the app\'s tools, do the steps here. Anything that others will see or that cannot be undone stays here. Skip this if the steps turn out to be few.'
